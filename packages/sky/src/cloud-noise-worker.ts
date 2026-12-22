/**
 * Web Worker entry that bakes one z-slab of the cloud-noise volume for `ensureCloudVolumeAsync`.
 * @module
 */
import { bakeCloudNoiseSlab } from './cloud-noise.ts'

/** Bakes the requested slab; the reply carries `zStart` so the caller can place it. */
export function handleCloudNoiseMessage(msg: { size: number; seed: number; zStart: number; zEnd: number }) {
  return { zStart: msg.zStart, data: bakeCloudNoiseSlab(msg.size, msg.seed, msg.zStart, msg.zEnd) }
}

// Only inside a worker (tests import the handler on the main thread).
if ('WorkerGlobalScope' in globalThis) {
  self.onmessage = (e: MessageEvent) => {
    const out = handleCloudNoiseMessage(e.data)
    ;(self as unknown as Worker).postMessage(out, [out.data.buffer])
  }
}
