/**
 * Seeded, weighted 2D planar graph grammar derivation engine.
 *
 * Starts from empty state `∅` (selecting a weighted start rule `∅ -> G_seed`) or a user-provided
 * initial closed graph, and iteratively applies boundary-preserving production rules `A -> B`.
 * Because every rule matches exact cyclic boundary strings (open stubs + turning angles), every
 * intermediate and final derived graph is guaranteed to remain closed and topologically valid.
 *
 * Pure TypeScript (zero three.js imports).
 */
import type { SynthesisConstraint } from '../core/base.ts'
import type { SeededRng } from '../core/rng.ts'
import {
  buildPlanarGraphFromDirectedEdges,
  normalizeAngleUnits,
  oppositeAngleUnits,
  subgraphToPlanarGraph,
  validatePlanarGraph
} from './half-edge.ts'
import type {
  CompiledGraphGrammar,
  DerivationStep,
  GrammarRule,
  GraphGrammarConstraintContext,
  GraphSubgraph,
  PlanarGraph
} from './types.ts'

/** One concrete match of a non-start rule `lhs` inside a closed host {@link PlanarGraph}. */
export interface RuleMatch {
  /** Matched rule. */
  readonly rule: GrammarRule
  /**
   * Internal host vertex IDs matched by `lhs.vertices[0..k-1]` (empty for bare-edge LHS).
   */
  readonly matchedVertices: readonly number[]
  /**
   * Host boundary incoming half-edge IDs aligned with `rule.lhsStubOrder[0..m-1]`.
   * Each `hostInHalfEdges[p]` leaves an external host vertex `w` and points INTO the removed patch
   * (its twin leaves the removed patch at `lhs.stubs[lhsStubOrder[p]]`).
   */
  readonly hostInHalfEdges: readonly number[]
}

/**
 * Find all valid occurrences of a bare-edge LHS inside `graph`.
 */
function findBareEdgeMatches(graph: PlanarGraph, rule: GrammarRule): RuleMatch[] {
  const lhs = rule.lhs
  if (!lhs?.isBareEdge || rule.lhsStubOrder.length !== 2) return []

  const s0 = lhs.stubs[rule.lhsStubOrder[0]]
  const s1 = lhs.stubs[rule.lhsStubOrder[1]]
  const matches: RuleMatch[] = []

  // Each undirected edge `(he, twin)` is visited once (he.id < he.twin).
  for (const he of graph.halfEdges) {
    if (he.id > he.twin) continue
    const tw = graph.halfEdges[he.twin]

    // Orientation 1: `tw` is complementary to `s0` and `he` is complementary to `s1`.
    if (
      he.angleUnits === s0.angleUnits &&
      he.leftFace === s0.leftFace &&
      he.rightFace === s0.rightFace &&
      he.edgeTag === s0.edgeTag
    ) {
      matches.push({
        rule,
        matchedVertices: [],
        hostInHalfEdges: [tw.id, he.id]
      })
    } else if (
      tw.angleUnits === s0.angleUnits &&
      tw.leftFace === s0.leftFace &&
      tw.rightFace === s0.rightFace &&
      tw.edgeTag === s0.edgeTag &&
      he.angleUnits === s1.angleUnits
    ) {
      matches.push({
        rule,
        matchedVertices: [],
        hostInHalfEdges: [he.id, tw.id]
      })
    }
  }

  return matches
}

/**
 * Check whether host vertex `hostV` matches the outgoing slot signature of `lhsVertex`.
 */
function vertexMatchesSlots(graph: PlanarGraph, hostVId: number, lhs: GraphSubgraph, lhsVIdx: number): boolean {
  const hostV = graph.vertices[hostVId]
  const subV = lhs.vertices[lhsVIdx]
  if (!hostV || !subV || hostV.outgoing.length !== subV.slots.length) return false
  for (let i = 0; i < subV.slots.length; i++) {
    const he = graph.halfEdges[hostV.outgoing[i]]
    const slot = subV.slots[i]
    if (
      he.angleUnits !== slot.angleUnits ||
      he.leftFace !== slot.leftFace ||
      he.rightFace !== slot.rightFace ||
      he.edgeTag !== slot.edgeTag
    ) {
      return false
    }
  }
  return true
}

/**
 * Find all exact induced occurrences of a multi-vertex LHS subgraph inside `graph`.
 */
function findSubgraphMatches(graph: PlanarGraph, rule: GrammarRule): RuleMatch[] {
  const lhs = rule.lhs
  if (!lhs) return []
  if (lhs.isBareEdge) return findBareEdgeMatches(graph, rule)

  const k = lhs.vertices.length
  if (k === 0 || k >= graph.vertices.length) return []

  // Build adjacency list of internal edges on `lhs` for deterministic BFS propagation from vertex 0.
  const adj: { to: number; fromSlot: number; toSlot: number }[][] = lhs.vertices.map(() => [])
  for (const e of lhs.internalEdges) {
    adj[e.fromVertex].push({ to: e.toVertex, fromSlot: e.fromSlot, toSlot: e.toSlot })
    adj[e.toVertex].push({ to: e.fromVertex, fromSlot: e.toSlot, toSlot: e.fromSlot })
  }

  // Locate each stub's `(vertexIndex, slotIndex)` in `lhs`.
  const stubLoc: { vIdx: number; slotIdx: number }[] = new Array(lhs.stubs.length)
  for (let vIdx = 0; vIdx < k; vIdx++) {
    const slots = lhs.vertices[vIdx].slots
    for (let sIdx = 0; sIdx < slots.length; sIdx++) {
      if (slots[sIdx].kind === 'stub') {
        stubLoc[slots[sIdx].ref] = { vIdx, slotIdx: sIdx }
      }
    }
  }

  const matches: RuleMatch[] = []

  // Try anchoring `lhs.vertices[0]` at each compatible host vertex.
  for (let startHostV = 0; startHostV < graph.vertices.length; startHostV++) {
    if (!vertexMatchesSlots(graph, startHostV, lhs, 0)) continue

    const vMap = new Int32Array(k).fill(-1)
    const usedHost = new Set<number>()
    vMap[0] = startHostV
    usedHost.add(startHostV)

    const queue: number[] = [0]
    let ok = true

    while (queue.length > 0 && ok) {
      const uSub = queue.shift() as number
      const uHost = vMap[uSub]
      const hostOut = graph.vertices[uHost].outgoing

      for (const edge of adj[uSub]) {
        const outHe = graph.halfEdges[hostOut[edge.fromSlot]]
        const twHe = graph.halfEdges[outHe.twin]
        const vHost = twHe.origin
        const expected = vMap[edge.to]
        if (expected >= 0) {
          if (expected !== vHost) {
            ok = false
            break
          }
        } else {
          if (usedHost.has(vHost) || !vertexMatchesSlots(graph, vHost, lhs, edge.to)) {
            ok = false
            break
          }
          vMap[edge.to] = vHost
          usedHost.add(vHost)
          queue.push(edge.to)
        }
        // Verify reciprocal slot index on `vHost`.
        if (graph.vertices[vHost].outgoing[edge.toSlot] !== twHe.id) {
          ok = false
          break
        }
      }
    }

    if (!ok) continue
    // Verify all vertices were reached (connected LHS).
    for (let i = 0; i < k; i++) {
      if (vMap[i] < 0) {
        ok = false
        break
      }
    }
    if (!ok) continue

    // Verify all open stubs exit to vertices OUTSIDE `usedHost` and map to distinct host boundary half-edges.
    const hostInHalfEdges: number[] = []
    const seenHostIn = new Set<number>()
    for (let p = 0; p < rule.lhsStubOrder.length; p++) {
      const stubIdx = rule.lhsStubOrder[p]
      const loc = stubLoc[stubIdx]
      if (!loc) {
        ok = false
        break
      }
      const outHeId = graph.vertices[vMap[loc.vIdx]].outgoing[loc.slotIdx]
      const outHe = graph.halfEdges[outHeId]
      const inHe = graph.halfEdges[outHe.twin]
      if (usedHost.has(inHe.origin) || seenHostIn.has(inHe.id)) {
        ok = false
        break
      }
      seenHostIn.add(inHe.id)
      hostInHalfEdges.push(inHe.id)
    }

    if (!ok) continue
    matches.push({
      rule,
      matchedVertices: Array.from(vMap),
      hostInHalfEdges
    })
  }

  return matches
}

/** Find all valid matches for `rule` inside `graph`. */
export function findRuleMatches(graph: PlanarGraph, rule: GrammarRule): RuleMatch[] {
  if (rule.isStartRule || !rule.lhs) return []
  return findSubgraphMatches(graph, rule)
}

/**
 * Apply a matched boundary-preserving production rule to `graph`, returning the new closed
 * {@link PlanarGraph}, or `null` if splicing would create parallel edges or violate topological invariants.
 */
export function applyRuleMatch(graph: PlanarGraph, match: RuleMatch): PlanarGraph | null {
  const { rule, matchedVertices, hostInHalfEdges } = match
  const rhs = rule.rhs
  if (rule.isStartRule || !rule.lhs) return null
  if (hostInHalfEdges.length !== rule.rhsStubOrder.length) return null

  const removedVerts = new Set<number>(matchedVertices)
  const removedHostEdges = new Set<number>()

  if (rule.lhs.isBareEdge) {
    // Bare-edge match removes the single undirected host edge `(hostInHalfEdges[0], hostInHalfEdges[1])`.
    removedHostEdges.add(hostInHalfEdges[0])
    removedHostEdges.add(hostInHalfEdges[1])
  } else {
    // Multi-vertex match removes every half-edge incident to any removed vertex.
    for (const he of graph.halfEdges) {
      const tw = graph.halfEdges[he.twin]
      if (removedVerts.has(he.origin) || removedVerts.has(tw.origin)) {
        removedHostEdges.add(he.id)
      }
    }
  }

  // Remap surviving host vertices to compact indices `0..keptCount-1`.
  const oldToNewV = new Int32Array(graph.vertices.length).fill(-1)
  const newVertexSpecs: { position: readonly [number, number]; primitiveId?: string }[] = []

  for (let vid = 0; vid < graph.vertices.length; vid++) {
    if (removedVerts.has(vid)) continue
    oldToNewV[vid] = newVertexSpecs.length
    newVertexSpecs.push({
      position: graph.vertices[vid].position,
      primitiveId: graph.vertices[vid].primitiveId
    })
  }

  const rhsOffset = newVertexSpecs.length
  for (const v of rhs.vertices) {
    newVertexSpecs.push({
      position: [0, 0],
      primitiveId: v.primitiveId
    })
  }

  // Collect surviving undirected host edges, RHS internal edges, and spliced boundary edges.
  const directedPairs: {
    u: number
    v: number
    angleUnits: number
    leftFace: string
    rightFace: string
    nominalLength: number
    edgeTag: string
  }[] = []
  const edgePairKeys = new Set<string>()
  const addUndirectedEdge = (
    u: number,
    v: number,
    angleUnits: number,
    leftFace: string,
    rightFace: string,
    nominalLength: number,
    edgeTag: string
  ): boolean => {
    if (u === v || u < 0 || v < 0) return false
    const key = u < v ? `${u}:${v}` : `${v}:${u}`
    if (edgePairKeys.has(key)) return false // Reject duplicate parallel edges.
    edgePairKeys.add(key)
    const a0 = normalizeAngleUnits(angleUnits)
    const a1 = oppositeAngleUnits(a0)
    directedPairs.push({ u, v, angleUnits: a0, leftFace, rightFace, nominalLength, edgeTag })
    directedPairs.push({ u: v, v: u, angleUnits: a1, leftFace: rightFace, rightFace: leftFace, nominalLength, edgeTag })
    return true
  }

  // 1. Copy surviving host edges.
  for (const he of graph.halfEdges) {
    if (he.id > he.twin) continue
    if (removedHostEdges.has(he.id) || removedHostEdges.has(he.twin)) continue
    const tw = graph.halfEdges[he.twin]
    const nu = oldToNewV[he.origin]
    const nv = oldToNewV[tw.origin]
    if (!addUndirectedEdge(nu, nv, he.angleUnits, he.leftFace, he.rightFace, he.nominalLength, he.edgeTag)) {
      return null
    }
  }

  // 2. Copy RHS internal edges.
  for (const e of rhs.internalEdges) {
    if (
      !addUndirectedEdge(
        rhsOffset + e.fromVertex,
        rhsOffset + e.toVertex,
        e.angleUnits,
        e.leftFace,
        e.rightFace,
        e.nominalLength,
        e.edgeTag
      )
    ) {
      return null
    }
  }

  // 3. Splice RHS open stubs onto the aligned host boundary incoming half-edges.
  for (let p = 0; p < hostInHalfEdges.length; p++) {
    const hostInHe = graph.halfEdges[hostInHalfEdges[p]]
    const rStub = rhs.stubs[rule.rhsStubOrder[p]]
    const extHostV = oldToNewV[hostInHe.origin]
    const rhsTargetV = rhsOffset + rStub.vertexIndex
    if (
      !addUndirectedEdge(
        extHostV,
        rhsTargetV,
        hostInHe.angleUnits,
        hostInHe.leftFace,
        hostInHe.rightFace,
        (hostInHe.nominalLength + rStub.nominalLength) * 0.5,
        hostInHe.edgeTag
      )
    ) {
      return null
    }
  }

  try {
    const nextGraph = buildPlanarGraphFromDirectedEdges(newVertexSpecs, directedPairs, graph.faceStyles)
    if (validatePlanarGraph(nextGraph).length > 0) return null
    return nextGraph
  } catch {
    return null
  }
}

/** Options controlling {@link derivePlanarGraph}. */
export interface DeriveGraphOptions {
  /** Number of rewriting steps to attempt after initialization. */
  readonly targetSteps: number
  /** Soft upper bound on vertex count. */
  readonly maxVertices: number
  /** Soft upper bound on bounded face count. */
  readonly maxFaces: number
  /** Optional custom rule-weight multipliers keyed by rule ID. */
  readonly ruleWeights?: Readonly<Record<string, number>>
  /** Optional pluggable constraints evaluated on candidate transitions. */
  readonly constraints?: readonly SynthesisConstraint<GraphGrammarConstraintContext>[]
  /** Optional pre-seeded start graph (when omitted, selects a weighted `∅ -> G_seed` start rule). */
  readonly initialGraph?: PlanarGraph
}

/** Result of a topological graph grammar derivation run. */
export interface DerivationResult {
  /** Final closed valid planar graph. */
  readonly graph: PlanarGraph
  /** Ordered log of applied derivation steps (starting with the axiom step if started from empty). */
  readonly steps: readonly DerivationStep[]
  /** Number of candidate transitions rejected by constraints or parallel-edge guards. */
  readonly rejectedCandidates: number
}

/**
 * Derive a closed, valid 2D planar graph from a compiled {@link CompiledGraphGrammar} using
 * deterministic seeded weighted rule selection.
 *
 * Invariant: every intermediate graph at every step `0..steps.length-1` is a valid closed
 * planar graph with exact `±360°` turning angle loops.
 */
export function derivePlanarGraph(
  grammar: CompiledGraphGrammar,
  rng: SeededRng,
  options: DeriveGraphOptions
): DerivationResult {
  if (grammar.startRules.length === 0 && !options.initialGraph) {
    throw new Error(`CompiledGraphGrammar "${grammar.name}" has no start rules`)
  }

  const steps: DerivationStep[] = []
  let rejectedCandidates = 0
  let current: PlanarGraph

  if (options.initialGraph) {
    current = options.initialGraph
  } else {
    // Select a weighted `∅ -> G_seed` axiom rule.
    const startWeights = grammar.startRules.map((r) => {
      const mult = options.ruleWeights?.[r.id] ?? 1
      return Math.max(0, r.weight * mult)
    })
    const pickIdx = rng.pickWeighted(startWeights)
    const startRule = grammar.startRules[Math.max(pickIdx, 0)]
    current = subgraphToPlanarGraph(startRule.rhs, grammar.faceStyles)
    steps.push({
      stepIndex: 0,
      ruleId: startRule.id,
      vertexCount: current.vertices.length,
      halfEdgeCount: current.halfEdges.length,
      boundedFaceCount: current.faces.filter((f) => !f.isExterior).length
    })
  }

  const constraints = options.constraints ?? []

  for (let step = 0; step < options.targetSteps; step++) {
    const boundedCount = current.faces.filter((f) => !f.isExterior).length
    if (current.vertices.length >= options.maxVertices || boundedCount >= options.maxFaces) {
      break
    }

    // Collect all feasible `(rule, match)` pairs respecting vertex/face soft caps.
    const candidates: { match: RuleMatch; weight: number }[] = []
    for (const rule of grammar.rules) {
      if (current.vertices.length + rule.vertexDelta > options.maxVertices + 4) continue
      const mult = options.ruleWeights?.[rule.id] ?? 1
      const w = rule.weight * mult
      if (w <= 0) continue

      const ruleMatches = findRuleMatches(current, rule)
      if (ruleMatches.length === 0) continue
      // Normalize per-match weight slightly so rules with many edges don't drown out corner rules.
      const perMatchWeight = w / Math.sqrt(ruleMatches.length)
      for (const m of ruleMatches) {
        candidates.push({ match: m, weight: perMatchWeight })
      }
    }

    if (candidates.length === 0) break

    // Weighted trial loop (without replacement) until a valid constraint-satisfying substitution succeeds.
    let applied = false
    const pool = [...candidates]
    const maxTries = Math.min(pool.length, 24)

    for (let attempt = 0; attempt < maxTries && pool.length > 0; attempt++) {
      const weights = pool.map((c) => c.weight)
      const idx = rng.pickWeighted(weights)
      const safeIdx = Math.max(idx, 0)
      const chosen = pool[safeIdx]
      pool.splice(safeIdx, 1)

      const nextGraph = applyRuleMatch(current, chosen.match)
      if (!nextGraph) {
        rejectedCandidates++
        continue
      }

      const nextBounded = nextGraph.faces.filter((f) => !f.isExterior).length
      if (nextBounded > options.maxFaces + 2) {
        rejectedCandidates++
        continue
      }

      // Check pluggable constraints.
      let constraintsOk = true
      if (constraints.length > 0) {
        const ctx: GraphGrammarConstraintContext = {
          graph: current,
          stepIndex: steps.length,
          candidateRule: chosen.match.rule,
          nextGraph
        }
        for (const c of constraints) {
          if (!c.apply(ctx)) {
            constraintsOk = false
            break
          }
        }
      }
      if (!constraintsOk) {
        rejectedCandidates++
        continue
      }

      current = nextGraph
      steps.push({
        stepIndex: steps.length,
        ruleId: chosen.match.rule.id,
        vertexCount: current.vertices.length,
        halfEdgeCount: current.halfEdges.length,
        boundedFaceCount: nextBounded
      })
      applied = true
      break
    }

    if (!applied) break
  }

  return { graph: current, steps, rejectedCandidates }
}
