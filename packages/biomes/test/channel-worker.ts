import { serveJobs, type JobHandler, type WorkerLike } from '../src/world-workers.ts'

/**
 * A worker for Node tests: `serveJobs(handlers)` on the far end of a real `MessageChannel`, so messages are
 * asynchronous and transfer lists detach buffers exactly as `postMessage` to a Web Worker does.
 */
export function channelWorker(handlers: Record<string, JobHandler>): WorkerLike {
  const { port1, port2 } = new MessageChannel()
  serveJobs(handlers, port2)
  return {
    postMessage: (message, transfer = []) => port1.postMessage(message, transfer),
    get onmessage() {
      return port1.onmessage
    },
    set onmessage(handler) {
      port1.onmessage = handler
    },
    onerror: null,
    terminate: () => port1.close()
  }
}
