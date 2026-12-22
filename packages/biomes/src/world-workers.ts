/**
 * One pool of Web Workers shared by every world system on a page (terrain chunks, cover lattices and planet map bands
 * today; scatter and creek tiles later), so work is never duplicated and cores are never oversubscribed.
 *
 * The protocol is generic: a job is a kind (a string naming a worker-side handler), a request (plain data) and an
 * optional key and priority. Waiting jobs run lowest priority first (camera distance, or a system's own urgency);
 * `cancel(key)` drops a job that has not started; a result comes back with its buffers transferred, not copied.
 * Data every job of a system needs (a world's settings) is sent once to every worker with `share`.
 *
 * Main thread: `new WorldWorkers({ createWorker })`. Worker: `serveJobs(handlers, self)` (see `threejs-biomes/worker`).
 *
 * @module
 */

/** A job kind: the name of a worker-side handler, typed with its request and result. Make one with {@link jobKind}. */
export type JobKind<Req, Res> = string & { readonly __job?: (request: Req) => Res }

/** Names a job kind and fixes its request and result types for {@link WorldWorkers.run}. */
export function jobKind<Req, Res>(name: string): JobKind<Req, Res> {
  return name as JobKind<Req, Res>
}

/** One end of a message channel: a worker's `self`, a `Worker`, or a `MessagePort`. */
export interface JobPort {
  postMessage(message: unknown, transfer?: Transferable[]): void
  onmessage: ((e: MessageEvent) => void) | null
}

/** The part of `Worker` the pool uses. */
export interface WorkerLike extends JobPort {
  onerror?: ((e: ErrorEvent) => void) | null
  terminate(): void
}

/** Worker-side handler: the result, and the buffers in it to transfer back instead of copying. */
export type JobHandler<Req = any, Res = any> = (
  request: Req,
  shared: ReadonlyMap<string, unknown>
) => { result: Res; transfer?: Transferable[] }

/** Worker side of the protocol: answers the pool's jobs with `handlers` (by job kind) on `port` (the worker's `self`). */
export function serveJobs(handlers: Record<string, JobHandler>, port: JobPort): void {
  const shared = new Map<string, unknown>()
  port.onmessage = ({ data: m }) => {
    if (m.t === 'share') {
      if (m.value === undefined) shared.delete(m.key)
      else shared.set(m.key, m.value)
      return
    }
    if (m.t !== 'job') return
    try {
      const handler = handlers[m.kind]
      if (!handler) throw new Error(`no handler for job kind '${m.kind}'`)
      const { result, transfer = [] } = handler(m.request, shared)
      port.postMessage({ t: 'done', id: m.id, result }, transfer)
    } catch (err) {
      port.postMessage({ t: 'fail', id: m.id, error: err instanceof Error ? (err.stack ?? err.message) : String(err) })
    }
  }
}

/** Options for {@link WorldWorkers}. */
export interface WorldWorkersOptions {
  /** Creates one worker that runs {@link serveJobs}, e.g. Vite: `() => new TerrainWorker()` from `threejs-biomes/worker?worker`. */
  createWorker: () => WorkerLike
  /** Worker count. Default: `navigator.hardwareConcurrency − 1`, from 1 to 8. */
  count?: number
  /** Jobs handed to each worker at once; the rest wait in the pool's priority queue. Default 2. */
  jobsPerWorker?: number
}

/** Options for {@link WorldWorkers.run}. */
export interface JobOptions {
  /**
   * Names the job (and so its result). While a job with this key waits or runs, `run` returns that job's promise
   * instead of queueing the work twice, and a waiting one takes the new priority. {@link WorldWorkers.cancel} drops it.
   */
  key?: string
  /** Lower runs first (camera distance, or a system's own urgency). Equal priorities run in order. Default 0. */
  priority?: number
}

/** Default worker count: one core left for the main thread, at most 8. */
export function defaultWorkerCount(): number {
  return Math.max(1, Math.min(8, (globalThis.navigator?.hardwareConcurrency ?? 4) - 1))
}

/** True for the error a cancelled or disposed job rejects with. */
export function isJobCancelled(err: unknown): boolean {
  return (err as Error | undefined)?.name === 'AbortError'
}

interface Slot {
  port: WorkerLike
  load: number
}

interface Job {
  id: number
  kind: string
  request: unknown
  key?: string
  priority: number
  promise: Promise<unknown>
  resolve: (result: unknown) => void
  reject: (err: unknown) => void
  slot: Slot | null
}

/**
 * A page-wide pool of world workers with a priority queue. Create one per page and pass it to every system
 * (`WorldTerrain`'s `pool`, `bakePlanetMapsAsync`'s `pool`).
 *
 * @example
 * ```ts
 * import TerrainWorker from 'threejs-biomes/worker?worker'
 * const pool = new WorldWorkers({ createWorker: () => new TerrainWorker() })
 * const terrain = await WorldTerrain.create({ world, camera, scene, pool })
 * ```
 */
export class WorldWorkers {
  /** Jobs handed to each worker at once. */
  jobsPerWorker: number
  private slots: Slot[] = []
  private waiting: Job[] = []
  private running = new Map<number, Job>()
  private byKey = new Map<string, Job>()
  private nextId = 1
  private scheduled = false

  constructor({ createWorker, count = defaultWorkerCount(), jobsPerWorker = 2 }: WorldWorkersOptions) {
    this.jobsPerWorker = jobsPerWorker
    try {
      for (let i = 0; i < count; i++) {
        const slot: Slot = { port: createWorker(), load: 0 }
        slot.port.onmessage = (e) => this.onMessage(slot, e.data)
        slot.port.onerror = (e) => this.lose(slot, e)
        this.slots.push(slot)
      }
    } catch (err) {
      this.dispose()
      throw err
    }
  }

  /** Live workers (a worker that fails to load is dropped). */
  get size(): number {
    return this.slots.length
  }

  /** Jobs waiting or running. */
  get pending(): number {
    return this.waiting.length + this.running.size
  }

  /**
   * Queues a job and resolves with its result (rejects with the handler's error, or an `AbortError` if cancelled; see
   * {@link isJobCancelled}). Jobs start on the next microtask, so a frame's worth of `run` calls is ordered by priority.
   */
  run<Req, Res>(kind: JobKind<Req, Res>, request: Req, { key, priority = 0 }: JobOptions = {}): Promise<Res> {
    const same = key === undefined ? undefined : this.byKey.get(key)
    if (same) {
      if (!same.slot) same.priority = priority
      return same.promise as Promise<Res>
    }
    let resolve!: (result: unknown) => void
    let reject!: (err: unknown) => void
    const promise = new Promise<unknown>((res, rej) => {
      resolve = res
      reject = rej
    })
    if (!this.slots.length) {
      reject(new Error('WorldWorkers: no live workers'))
      return promise as Promise<Res>
    }
    const job: Job = { id: this.nextId++, kind, request, key, priority, promise, resolve, reject, slot: null }
    this.waiting.push(job)
    if (key !== undefined) this.byKey.set(key, job)
    this.schedule()
    return promise as Promise<Res>
  }

  /** Drops the waiting job with this key; its promise rejects with an `AbortError`. False if none waits (it may run). */
  cancel(key: string): boolean {
    const job = this.byKey.get(key)
    if (!job || job.slot) return false
    this.waiting.splice(this.waiting.indexOf(job), 1)
    this.byKey.delete(key)
    job.reject(cancelled())
    return true
  }

  /** Sends `value` to every worker under `key`, where handlers read it from `shared`; `undefined` deletes it. */
  share(key: string, value: unknown): void {
    for (const s of this.slots) s.port.postMessage({ t: 'share', key, value })
  }

  /** Stops every worker; waiting and running jobs reject with an `AbortError`. */
  dispose(): void {
    for (const s of this.slots) s.port.terminate()
    this.slots = []
    this.fail([...this.waiting, ...this.running.values()], cancelled())
  }

  private schedule() {
    if (this.scheduled) return
    this.scheduled = true
    queueMicrotask(() => {
      this.scheduled = false
      this.pump()
    })
  }

  private pump() {
    while (this.waiting.length) {
      let slot: Slot | null = null
      for (const s of this.slots) if (s.load < this.jobsPerWorker && (!slot || s.load < slot.load)) slot = s
      if (!slot) return
      // ponytail: linear scan for the most urgent job (fine for hundreds waiting); a heap if queues reach thousands.
      let best = 0
      for (let i = 1; i < this.waiting.length; i++) if (this.waiting[i].priority < this.waiting[best].priority) best = i
      const job = this.waiting.splice(best, 1)[0]
      job.slot = slot
      slot.load++
      this.running.set(job.id, job)
      slot.port.postMessage({ t: 'job', id: job.id, kind: job.kind, request: job.request })
    }
  }

  private onMessage(slot: Slot, m: { t: string; id: number; result?: unknown; error?: string }) {
    const job = this.running.get(m.id)
    if (!job) return
    this.running.delete(m.id)
    if (job.key !== undefined) this.byKey.delete(job.key)
    slot.load--
    if (m.t === 'done') job.resolve(m.result)
    else job.reject(new Error(m.error))
    this.schedule()
  }

  // A worker that errors outside a job (it failed to load or crashed) is dropped with the jobs it held.
  private lose(slot: Slot, e: ErrorEvent) {
    const i = this.slots.indexOf(slot)
    if (i < 0) return
    this.slots.splice(i, 1)
    slot.port.terminate()
    const err = e.error ?? new Error(`WorldWorkers: worker failed (${e.message ?? 'unknown error'})`)
    this.fail(
      [...this.running.values()].filter((j) => j.slot === slot),
      err
    )
    if (!this.slots.length) this.fail([...this.waiting], err)
    else this.schedule()
  }

  private fail(jobs: Job[], err: unknown) {
    for (const job of jobs) {
      this.running.delete(job.id)
      const w = this.waiting.indexOf(job)
      if (w >= 0) this.waiting.splice(w, 1)
      if (job.key !== undefined) this.byKey.delete(job.key)
      job.reject(err)
    }
  }
}

function cancelled(): Error {
  return new DOMException('World worker job cancelled', 'AbortError')
}
