/**
 * Merrell's automatic multi-generation graph grammar construction [14:20, 15:39, 16:27].
 *
 * Algorithm:
 * 1. Extract vertex-centered half-edge primitives (and optional bare-edge primitives) from
 *    one or more example planar graphs.
 * 2. Build a multi-generation gluing hierarchy via branch-gluing (joining a subgraph with a
 *    primitive along complementary half-edges) and loop-gluing (closing open loops within a
 *    subgraph while enforcing exact ±360° turning-angle sums).
 * 3. Group all single-boundary subgraphs by their canonical cyclic boundary string `∂G`.
 * 4. Whenever two distinct subgraphs `A` and `B` share an identical boundary string `∂A === ∂B`,
 *    emit a production rule `A -> B` with aligned boundary stub orderings.
 *    Complete 0-stub closed graphs emit start / axiom rules `∅ -> G_seed`.
 *
 * Pure TypeScript (zero three.js imports).
 */
import {
  areStubsComplementary,
  branchGlueSubgraphs,
  extractVertexPrimitives,
  loopGlueSubgraph,
  oppositeAngleUnits,
  planarGraphToClosedSubgraph,
  subgraphFromBareEdge,
  subgraphFromPrimitive
} from './half-edge.ts'
import type {
  CompiledGraphGrammar,
  FaceStyleSpec,
  GrammarBuildOptions,
  GrammarRule,
  GraphSubgraph,
  PlanarGraph
} from './types.ts'

const DEFAULT_BUILD_OPTIONS: Required<GrammarBuildOptions> = {
  rotationSymmetry: 'auto',
  maxGenerations: 4,
  maxSubgraphVertices: 6,
  maxOpenStubs: 4,
  maxSubgraphsPerGeneration: 260,
  maxRules: 160,
  includeBareEdges: true,
  includeShrinkingRules: false
}

/**
 * Extract the canonical ordered list of stub indices around a single-boundary subgraph's
 * perimeter starting at `boundaryCycles[0].canonicalStart`.
 */
export function getCanonicalStubOrder(sub: GraphSubgraph): number[] {
  if (sub.stubs.length === 0 || sub.boundaryCycles.length !== 1) return []
  const cyc = sub.boundaryCycles[0]
  const n = cyc.arcs.length
  const order: number[] = []
  for (let k = 0; k < n; k++) {
    order.push(cyc.arcs[(cyc.canonicalStart + k) % n].fromStub)
  }
  return order
}

/**
 * Verify that an aligned stub ordering between `lhs` and `rhs` preserves every stub's exact
 * angle, left/right face labels, edge tag, and outgoing boundary arc turning angle.
 */
function verifyRuleBoundaryAlignment(
  lhs: GraphSubgraph,
  rhs: GraphSubgraph,
  lhsOrder: readonly number[],
  rhsOrder: readonly number[]
): boolean {
  if (lhsOrder.length !== rhsOrder.length || lhsOrder.length === 0) return false
  if (lhs.boundaryCycles.length !== 1 || rhs.boundaryCycles.length !== 1) return false
  const lCyc = lhs.boundaryCycles[0]
  const rCyc = rhs.boundaryCycles[0]
  const n = lhsOrder.length
  for (let k = 0; k < n; k++) {
    const ls = lhs.stubs[lhsOrder[k]]
    const rs = rhs.stubs[rhsOrder[k]]
    if (
      ls.angleUnits !== rs.angleUnits ||
      ls.leftFace !== rs.leftFace ||
      ls.rightFace !== rs.rightFace ||
      ls.edgeTag !== rs.edgeTag
    ) {
      return false
    }
    const lArc = lCyc.arcs[(lCyc.canonicalStart + k) % n]
    const rArc = rCyc.arcs[(rCyc.canonicalStart + k) % n]
    if (lArc.face !== rArc.face || lArc.turningUnits !== rArc.turningUnits) {
      return false
    }
  }
  return true
}

/**
 * Automatically construct a compiled 2D planar graph grammar from one or more example planar graphs.
 */
export function buildGraphGrammar(
  examples: PlanarGraph | readonly PlanarGraph[],
  options?: GrammarBuildOptions,
  name = 'auto-graph-grammar'
): CompiledGraphGrammar {
  const exampleList = Array.isArray(examples) ? (examples as readonly PlanarGraph[]) : [examples as PlanarGraph]
  if (exampleList.length === 0) {
    throw new Error('buildGraphGrammar requires at least one example PlanarGraph')
  }

  const cfg: Required<GrammarBuildOptions> = {
    ...DEFAULT_BUILD_OPTIONS,
    ...options
  }

  // Merge face styles from all examples.
  const mergedFaceStyles: Record<string, FaceStyleSpec> = {}
  for (const ex of exampleList) {
    if (ex.faceStyles) {
      Object.assign(mergedFaceStyles, ex.faceStyles)
    }
  }

  // 1. Extract vertex-centered half-edge primitives (with rotational symmetry).
  const { primitives, rotationSymmetry } = extractVertexPrimitives(exampleList, cfg.rotationSymmetry)

  let nextSubId = 0
  const seenStructures = new Set<string>()
  const allSubgraphs: GraphSubgraph[] = []
  const closedSubgraphs: GraphSubgraph[] = []
  const generations: GraphSubgraph[][] = []

  const registerSubgraph = (sub: GraphSubgraph, bucket: GraphSubgraph[]): boolean => {
    if (seenStructures.has(sub.structureKey)) return false
    seenStructures.add(sub.structureKey)
    allSubgraphs.push(sub)
    if (sub.stubs.length === 0) {
      closedSubgraphs.push(sub)
    } else {
      bucket.push(sub)
    }
    return true
  }

  // Generation 0: 1-vertex primitives + optional 0-vertex bare-edge primitives.
  const gen0: GraphSubgraph[] = []
  const primitiveSubgraphs: GraphSubgraph[] = []
  for (const prim of primitives) {
    const sub = subgraphFromPrimitive(prim, `sub_${nextSubId++}`)
    primitiveSubgraphs.push(sub)
    registerSubgraph(sub, gen0)
  }

  if (cfg.includeBareEdges) {
    // Emit one bare-edge subgraph per distinct undirected edge type observed in the primitives.
    const seenBare = new Set<string>()
    for (const prim of primitives) {
      for (const s of prim.stubs) {
        const opp = oppositeAngleUnits(s.angleUnits)
        const k1 = `${s.angleUnits}:${s.leftFace}:${s.rightFace}:${s.edgeTag}`
        const k2 = `${opp}:${s.rightFace}:${s.leftFace}:${s.edgeTag}`
        const canonicalBare = k1 < k2 ? k1 : k2
        if (seenBare.has(canonicalBare)) continue
        seenBare.add(canonicalBare)
        const bare = subgraphFromBareEdge(
          `sub_${nextSubId++}`,
          s.angleUnits,
          s.leftFace,
          s.rightFace,
          s.nominalLength,
          s.edgeTag,
          prim.weight
        )
        registerSubgraph(bare, gen0)
      }
    }
  }

  generations.push(gen0)

  // Always register the input example graph(s) themselves as guaranteed valid closed seeds.
  for (let i = 0; i < exampleList.length; i++) {
    const exClosed = planarGraphToClosedSubgraph(exampleList[i], `sub_example_${i}`, primitives)
    if (!seenStructures.has(exClosed.structureKey)) {
      seenStructures.add(exClosed.structureKey)
      allSubgraphs.push(exClosed)
      closedSubgraphs.push(exClosed)
    }
  }

  // 2. Multi-generation gluing hierarchy (branch-gluing + loop-gluing).
  // Prioritize compact 2-stub boundary chains (corners, chamfers, bump-outs) before higher-degree
  // trees, and budget children per parent so every primitive family gets explored fairly.
  const branchCandidates = (list: readonly GraphSubgraph[]): GraphSubgraph[] =>
    [...list]
      .filter((s) => !s.isBareEdge && s.stubs.length > 0 && s.vertices.length < cfg.maxSubgraphVertices)
      .sort((a, b) => a.stubs.length - b.stubs.length || a.vertices.length - b.vertices.length)

  const sortedPrimSubgraphs = [...primitiveSubgraphs].sort((a, b) => a.stubs.length - b.stubs.length)

  for (let gen = 1; gen <= cfg.maxGenerations; gen++) {
    const prevGen = generations[gen - 1]
    if (!prevGen || prevGen.length === 0) break

    const nextGen: GraphSubgraph[] = []
    const parents = branchCandidates(prevGen)

    // 2a. Loop-gluing on previous generation (closing loops reduces open stub count and finds seeds!).
    for (const sub of prevGen) {
      if (sub.isBareEdge || sub.stubs.length < 2) continue
      for (let i = 0; i < sub.stubs.length; i++) {
        for (let j = i + 1; j < sub.stubs.length; j++) {
          if (!areStubsComplementary(sub.stubs[i], sub.stubs[j])) continue
          const glued = loopGlueSubgraph(sub, i, j, `sub_${nextSubId++}`, gen)
          if (!glued) continue
          if (glued.stubs.length <= cfg.maxOpenStubs) {
            registerSubgraph(glued, nextGen)
          }
          if (nextGen.length >= cfg.maxSubgraphsPerGeneration) break
        }
        if (nextGen.length >= cfg.maxSubgraphsPerGeneration) break
      }
      if (nextGen.length >= cfg.maxSubgraphsPerGeneration) break
    }

    // 2b. Branch-gluing previous generation with 1-vertex primitives (plus immediate loop-closures).
    // Two passes: pass 0 prioritizes low-stub chains (`projectedStubs <= 2`), pass 1 expands wider patches.
    const perParentCap = Math.max(4, Math.ceil((cfg.maxSubgraphsPerGeneration * 1.5) / Math.max(1, parents.length)))

    for (let pass = 0; pass < 2 && nextGen.length < cfg.maxSubgraphsPerGeneration; pass++) {
      const stubCap = pass === 0 ? 2 : cfg.maxOpenStubs
      for (const parent of parents) {
        if (nextGen.length >= cfg.maxSubgraphsPerGeneration) break
        let addedForParent = 0
        for (let sa = 0; sa < parent.stubs.length; sa++) {
          if (nextGen.length >= cfg.maxSubgraphsPerGeneration || addedForParent >= perParentCap) break
          const stubA = parent.stubs[sa]
          for (const primSub of sortedPrimSubgraphs) {
            if (nextGen.length >= cfg.maxSubgraphsPerGeneration || addedForParent >= perParentCap) break
            const projectedStubs = parent.stubs.length + primSub.stubs.length - 2
            if (projectedStubs > stubCap + (pass === 0 ? 0 : 2)) continue

            for (let sb = 0; sb < primSub.stubs.length; sb++) {
              if (!areStubsComplementary(stubA, primSub.stubs[sb])) continue
              const branched = branchGlueSubgraphs(parent, sa, primSub, sb, `sub_${nextSubId++}`, gen)
              if (!branched) continue

              if (branched.stubs.length <= stubCap && registerSubgraph(branched, nextGen)) {
                addedForParent++
              }

              // Immediately attempt single-step loop-gluing on newly adjacent stubs (discovers
              // closed 4-vertex rectangles, 6-vertex hexagons, and compact 2-stub wall bump-outs!).
              if (branched.stubs.length >= 2) {
                for (let i = 0; i < branched.stubs.length; i++) {
                  for (let j = i + 1; j < branched.stubs.length; j++) {
                    if (!areStubsComplementary(branched.stubs[i], branched.stubs[j])) continue
                    const closed = loopGlueSubgraph(branched, i, j, `sub_${nextSubId++}`, gen)
                    if (closed && closed.stubs.length <= cfg.maxOpenStubs && registerSubgraph(closed, nextGen)) {
                      addedForParent++
                    }
                  }
                }
              }

              if (nextGen.length >= cfg.maxSubgraphsPerGeneration || addedForParent >= perParentCap) break
            }
          }
        }
      }
    }

    generations.push(nextGen)
  }

  // 3. Emit start / axiom rules `∅ -> G_seed` for complete closed 0-stub graphs that contain at
  //    least one enclosed (non-open courtyard/plaza) building face. When the input example(s)
  //    include an open courtyard/plaza face, retain closed seeds that preserve an open courtyard
  //    so courtyard presets never collapse to plain solid boxes.
  const isOpenFaceLabel = (label: string): boolean => {
    if (label === 'exterior') return false
    const st = mergedFaceStyles[label]
    return Boolean(st?.isOpen || label === 'courtyard' || label === 'plaza')
  }

  const hasEnclosedFace = (sub: GraphSubgraph): boolean =>
    sub.closedCycles.some((c) => c.face !== 'exterior' && c.turningUnits > 0 && !isOpenFaceLabel(c.face))

  const hasOpenFace = (sub: GraphSubgraph): boolean =>
    sub.closedCycles.some((c) => c.turningUnits > 0 && isOpenFaceLabel(c.face))

  const exampleHasOpenFace = exampleList.some((ex) => ex.faces.some((f) => !f.isExterior && isOpenFaceLabel(f.label)))

  const filteredClosed = closedSubgraphs.filter(hasEnclosedFace)
  const openPreservingClosed = exampleHasOpenFace ? filteredClosed.filter(hasOpenFace) : []
  const effectiveClosed =
    openPreservingClosed.length > 0
      ? openPreservingClosed
      : filteredClosed.length > 0
        ? filteredClosed
        : closedSubgraphs

  const startRules: GrammarRule[] = effectiveClosed
    .sort((a, b) => a.vertices.length - b.vertices.length || a.id.localeCompare(b.id))
    .map((sub, idx) => {
      const boundedCount = sub.closedCycles.filter((c) => c.face !== 'exterior' && c.turningUnits > 0).length
      const richness = 1 + 0.55 * Math.max(0, boundedCount - 1) + 0.08 * Math.max(0, sub.vertices.length - 4)
      return {
        id: `start_${idx}`,
        boundaryKey: '',
        isStartRule: true,
        lhs: null,
        rhs: sub,
        lhsStubOrder: [],
        rhsStubOrder: [],
        weight: Math.max(0.1, sub.weight * richness),
        vertexDelta: sub.vertices.length
      }
    })

  // 4. Group single-boundary open subgraphs by exact canonical boundary string `∂G`
  //    and emit production rules `A -> B` whenever `∂A === ∂B` and `A !== B`!
  const byBoundary = new Map<string, GraphSubgraph[]>()
  for (const sub of allSubgraphs) {
    if (sub.stubs.length === 0 || sub.boundaryKey === null) continue
    let list = byBoundary.get(sub.boundaryKey)
    if (!list) {
      list = []
      byBoundary.set(sub.boundaryKey, list)
    }
    list.push(sub)
  }

  const rules: GrammarRule[] = []
  let ruleCounter = 0

  for (const [boundaryKey, group] of byBoundary.entries()) {
    if (group.length < 2) continue
    // Sort by vertex count ascending so smaller LHS patterns rewrite into larger/richer RHS patterns.
    group.sort((a, b) => a.vertices.length - b.vertices.length || a.id.localeCompare(b.id))

    for (let i = 0; i < group.length; i++) {
      const lhs = group[i]
      // Prefer compact LHS patterns (0..3 vertices) so matching is fast and rules generalize well.
      if (lhs.vertices.length > 3) continue
      const lhsOrder = getCanonicalStubOrder(lhs)

      for (let j = 0; j < group.length; j++) {
        if (i === j) continue
        const rhs = group[j]
        if (lhs.structureKey === rhs.structureKey) continue
        const delta = rhs.vertices.length - lhs.vertices.length
        if (!cfg.includeShrinkingRules && delta < 0) continue
        if (rhs.isBareEdge) continue

        const rhsOrder = getCanonicalStubOrder(rhs)
        if (!verifyRuleBoundaryAlignment(lhs, rhs, lhsOrder, rhsOrder)) continue

        // Weight favors clean architectural growth (bare-edge -> bump-out/chamfer, corner -> stepped corner).
        const complexityFactor = 1 / (1 + 0.18 * Math.max(0, rhs.vertices.length - 2))
        const ruleWeight = Math.max(0.05, Math.sqrt(lhs.weight * rhs.weight) * complexityFactor)

        rules.push({
          id: `rule_${ruleCounter++}`,
          boundaryKey,
          isStartRule: false,
          lhs,
          rhs,
          lhsStubOrder: lhsOrder,
          rhsStubOrder: rhsOrder,
          weight: ruleWeight,
          vertexDelta: delta
        })

        if (rules.length >= cfg.maxRules) break
      }
      if (rules.length >= cfg.maxRules) break
    }
    if (rules.length >= cfg.maxRules) break
  }

  return {
    name,
    examples: exampleList,
    primitives,
    startRules,
    rules,
    generationCounts: generations.map((g) => g.length),
    rotationSymmetry,
    faceStyles: mergedFaceStyles
  }
}
