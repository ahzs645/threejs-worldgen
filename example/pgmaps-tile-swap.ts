// The host sends at most two tiles per message. Keep rendering the resident
// set while a burst catches up, including the trees about to be evicted.
// A continuous drive or interrupted stream must still publish bounded work.
export const MAX_TILE_HOLD_MS = 750

export function tileSwap<T>(
  resident: Map<string, T>,
  show: (item: T) => void,
  drop: (item: T) => void,
  refreshMask: () => void
) {
  const pending = new Map<string, T | null>()
  let started = 0
  function replace(key: string, value: T | null) {
    const previous = pending.get(key)
    if (previous) drop(previous)
    pending.set(key, value)
  }
  function publish(now: number, force = false) {
    if (!pending.size || (!force && now - started < MAX_TILE_HOLD_MS)) return
    for (const [key, value] of pending) {
      const old = resident.get(key)
      if (old) drop(old)
      if (value) {
        resident.set(key, value)
        show(value)
      } else resident.delete(key)
    }
    pending.clear()
    refreshMask()
  }
  return {
    stage(remove: readonly string[], add: readonly (readonly [string, T])[], more: boolean, now: number) {
      if (!pending.size) started = now
      for (const key of remove) replace(key, null)
      for (const [key, value] of add) replace(key, value)
      // Show the first cold tile immediately. Legacy hosts commit every message.
      publish(now, !more || !resident.size)
    },
    publish,
    dispose() {
      for (const value of pending.values()) if (value) drop(value)
      pending.clear()
    }
  }
}
