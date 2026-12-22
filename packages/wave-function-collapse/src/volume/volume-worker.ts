/**
 * Standalone Web Worker entry for volume detail WFC solving with transferable typed arrays.
 *
 * Instantiate with Vite / ESM bundlers:
 * ```ts
 * const client = new VolumeSolverClient({
 *   createWorker: () => new Worker(new URL('./volume-worker.ts', import.meta.url), { type: 'module' })
 * })
 * ```
 *
 * Zero three.js imports.
 */
import { createVolumeWorkerState, executeVolumeWorkerRequest, type VolumeWorkerRequest } from './worker-protocol.ts'

const workerState = createVolumeWorkerState()

interface DedicatedWorkerScopeLike {
  onmessage: ((event: MessageEvent<VolumeWorkerRequest>) => void) | null
  postMessage(message: unknown, transfer?: Transferable[]): void
}

if (typeof self !== 'undefined' && typeof (self as unknown as DedicatedWorkerScopeLike).postMessage === 'function') {
  const scope = self as unknown as DedicatedWorkerScopeLike
  scope.onmessage = (event: MessageEvent<VolumeWorkerRequest>) => {
    const { response, transfer } = executeVolumeWorkerRequest(event.data, workerState)
    scope.postMessage(response, transfer)
  }
}
