/**
 * Streets a crowd walks: nodes on X and Z joined by edges. A `threejs-city` `RoadGraphJSON` (or `RoadGraph`) fits as
 * it is; only these fields are read.
 */
export interface RoadNetwork {
  nodes: { id: number; x: number; z: number }[]
  edges: { a: number; b: number }[]
}

interface Index {
  at: Map<number, { x: number; z: number }>
  next: Map<number, { to: number; length: number }[]>
}

const indexes = new WeakMap<RoadNetwork, Index>()

/** Node lookup and adjacency of a network, built on first use (rebuilt only for a new network object). */
function index(roads: RoadNetwork): Index {
  let i = indexes.get(roads)
  if (i) return i
  i = { at: new Map(roads.nodes.map((n) => [n.id, n])), next: new Map() }
  for (const { a, b } of roads.edges) {
    const p = i.at.get(a)
    const q = i.at.get(b)
    if (!p || !q) continue
    const length = Math.hypot(q.x - p.x, q.z - p.z)
    for (const [from, to] of [
      [a, b],
      [b, a]
    ]) {
      const list = i.next.get(from) ?? []
      list.push({ to, length })
      i.next.set(from, list)
    }
  }
  indexes.set(roads, i)
  return i
}

/** The node with this id. */
export function roadNode(roads: RoadNetwork, id: number): { x: number; z: number } | undefined {
  return index(roads).at.get(id)
}

/** Id of the node nearest `(x, z)` (−1 for an empty network). */
export function nearestNode(roads: RoadNetwork, x: number, z: number): number {
  let best = -1
  let d = Infinity
  for (const n of roads.nodes) {
    const e = (n.x - x) ** 2 + (n.z - z) ** 2
    if (e < d) {
      d = e
      best = n.id
    }
  }
  return best
}

/**
 * The shortest route from node `from` to node `to` along the edges (Dijkstra), as the node ids after `from`, ending
 * with `to`; empty when `to` is `from` or can't be reached.
 */
export function findRoute(roads: RoadNetwork, from: number, to: number): number[] {
  const { next } = index(roads)
  const dist = new Map<number, number>([[from, 0]])
  const prev = new Map<number, number>()
  // A binary heap of [distance, node].
  const heap: [number, number][] = [[0, from]]
  const push = (item: [number, number]) => {
    heap.push(item)
    for (let i = heap.length - 1; i > 0; ) {
      const p = (i - 1) >> 1
      if (heap[p][0] <= heap[i][0]) break
      ;[heap[p], heap[i]] = [heap[i], heap[p]]
      i = p
    }
  }
  const pop = () => {
    const top = heap[0]
    const last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      for (let i = 0; ; ) {
        const l = 2 * i + 1
        const m = l + 1 < heap.length && heap[l + 1][0] < heap[l][0] ? l + 1 : l
        if (l >= heap.length || heap[i][0] <= heap[m][0]) break
        ;[heap[m], heap[i]] = [heap[i], heap[m]]
        i = m
      }
    }
    return top
  }
  while (heap.length) {
    const [d, n] = pop()
    if (n === to) break
    if (d > (dist.get(n) ?? Infinity)) continue
    for (const { to: m, length } of next.get(n) ?? []) {
      const e = d + length
      if (e >= (dist.get(m) ?? Infinity)) continue
      dist.set(m, e)
      prev.set(m, n)
      push([e, m])
    }
  }
  if (from === to || !prev.has(to)) return []
  const route = [to]
  for (let n = prev.get(to)!; n !== from; n = prev.get(n)!) route.unshift(n)
  return route
}
