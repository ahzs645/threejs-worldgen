/**
 * Pure TypeScript data structures for Merrell's grid-free example-based graph grammars
 * (SIGGRAPH 2023 "Example-Based Procedural Modeling Using Graph Grammars", EPC 2024).
 *
 * Zero three.js imports: safe for Node, Web Workers, and headless synthesis pipelines.
 */
import type { BaseSynthesisOptions, SynthesisConstraint, Vec3 } from '../core/base.ts'

/** Readonly 2D vector `[x, y]` in the horizontal synthesis plane (metres). */
export type Vec2 = readonly [number, number]

/** Canonical angle quantization resolution: 100 units per degree (0.01° precision). */
export const ANGLE_UNITS_PER_DEG = 100
/** Full circle in quantized angle units (360° × 100 = 36000). */
export const FULL_CIRCLE_UNITS = 360 * ANGLE_UNITS_PER_DEG
/** Half circle in quantized angle units (180° × 100 = 18000). */
export const HALF_CIRCLE_UNITS = 180 * ANGLE_UNITS_PER_DEG

/** Built-in architectural 2D planar example presets. */
export type ArchitecturalExamplePreset =
  | 'courtyard-house'
  | 'chamfered-manor'
  | 'hex-pavilion'
  | 'stepped-tower'
  | 'floor-plan'

/** Face label used for the unbounded outside region of a planar building graph. */
export const EXTERIOR_FACE_LABEL = 'exterior'

/** Optional semantic metadata attached to a labeled polygon face in an example graph. */
export interface FaceStyleSpec {
  /** Minimum extruded floor count (`0` for plazas/courtyards). */
  readonly minFloors: number
  /** Maximum extruded floor count. */
  readonly maxFloors: number
  /** Whether this face is an open plaza/courtyard rather than an enclosed building volume. */
  readonly isOpen?: boolean
  /** Optional roof style hint (`'flat' | 'gable' | 'hip' | 'mansard'`). */
  readonly roofStyle?: 'flat' | 'gable' | 'hip' | 'mansard'
}

/** Input polygon describing one bounded labeled face of an example planar graph. */
export interface PlanarPolygonInput {
  /** Face semantic label / color (e.g. `'main'`, `'wing'`, `'courtyard'`, `'core'`). */
  readonly label: string
  /** Counter-clockwise ordered 2D vertices `[x, y]` in metres (automatically normalized to CCW if CW). */
  readonly vertices: readonly Vec2[]
  /** Optional per-edge semantic tags parallel to `vertices` (edge `i` connects `vertices[i] -> vertices[i+1]`). */
  readonly edgeTags?: readonly string[]
}

/**
 * Half-edge descriptor used both in example planar graphs and derived graphs.
 * Represents a directed half-edge leaving `origin` toward `twin.origin` at quantized angle `angleUnits`.
 */
export interface PlanarHalfEdge {
  /** Unique half-edge ID within its graph. */
  readonly id: number
  /** Origin vertex ID. */
  readonly origin: number
  /** Opposite half-edge ID (`-1` only for open stubs inside grammar subgraphs). */
  readonly twin: number
  /** Next half-edge ID around `face` (CCW for bounded faces, CW around outer boundary for exterior). */
  readonly next: number
  /** Previous half-edge ID around `face`. */
  readonly prev: number
  /** Incident face ID to the left of this directed half-edge. */
  readonly face: number
  /** Semantic label of the face on the left of this half-edge. */
  readonly leftFace: string
  /** Semantic label of the face on the right of this half-edge. */
  readonly rightFace: string
  /** Quantized direction angle in `[0, FULL_CIRCLE_UNITS)` (0 = +X, 9000 = +Y CCW). */
  readonly angleUnits: number
  /** Direction angle in radians `[0, 2π)`. */
  readonly angleRad: number
  /** Signed turning angle in quantized units at `origin` entering from `prev` and exiting via this half-edge. */
  readonly turningUnits: number
  /** Nominal edge length in metres inherited from the example primitive. */
  readonly nominalLength: number
  /** Optional semantic tag (e.g. `'facade'`, `'interior'`, `'courtyard'`, `'curved'`). */
  readonly edgeTag: string
}

/** Vertex in a 2D planar graph (with optional 2D coordinates). */
export interface PlanarVertex {
  /** Unique vertex ID within its graph. */
  readonly id: number
  /** 2D position `[x, y]` in metres (exact in examples and after continuous null-space solve). */
  readonly position: Vec2
  /** Incident outgoing half-edge IDs ordered strictly counter-clockwise by `angleUnits`. */
  readonly outgoing: readonly number[]
  /** Source primitive ID from which this vertex was instantiated (when derived). */
  readonly primitiveId?: string
}

/** Face (bounded polygon or unbounded exterior) in a 2D planar graph. */
export interface PlanarFace {
  /** Unique face ID within its graph. */
  readonly id: number
  /** Semantic face label / color. */
  readonly label: string
  /** Whether this face is the unbounded exterior face. */
  readonly isExterior: boolean
  /**
   * Boundary half-edge cycle(s) bounding this face.
   * For a simple bounded face there is 1 cycle (CCW, turning sum = `+360°`).
   * A face containing courtyard holes has 1 outer CCW cycle (`+360°`) plus inner CW cycles (`-360°`).
   * The unbounded exterior face has CW cycle(s) (`-360°`).
   */
  readonly cycles: readonly (readonly number[])[]
}

/** Complete closed 2D planar graph represented as a half-edge (DCEL) structure. */
export interface PlanarGraph {
  /** Graph vertices. */
  readonly vertices: readonly PlanarVertex[]
  /** Directed half-edges (every half-edge has a reciprocal `twin >= 0`). */
  readonly halfEdges: readonly PlanarHalfEdge[]
  /** Planar faces (bounded faces + exterior face). */
  readonly faces: readonly PlanarFace[]
  /** Optional face-style metadata keyed by face label. */
  readonly faceStyles?: Readonly<Record<string, FaceStyleSpec>>
}

/**
 * Label of an open half-edge stub leaving a primitive or open subgraph.
 * Two stubs `a` and `b` are complementary (can be glued) iff:
 * - `b.angleUnits === (a.angleUnits + HALF_CIRCLE_UNITS) % FULL_CIRCLE_UNITS`
 * - `a.leftFace === b.rightFace` and `a.rightFace === b.leftFace`
 * - `a.edgeTag === b.edgeTag`
 */
export interface HalfEdgeStub {
  /** Stable local stub index within its subgraph (`0..stubs.length-1`). */
  readonly stubIndex: number
  /** Origin vertex index inside the subgraph (`-1` for a 0-vertex bare edge primitive). */
  readonly vertexIndex: number
  /** Quantized direction angle in `[0, FULL_CIRCLE_UNITS)`. */
  readonly angleUnits: number
  /** Face label on the left of this outgoing stub. */
  readonly leftFace: string
  /** Face label on the right of this outgoing stub. */
  readonly rightFace: string
  /** Nominal edge length in metres from the example graph. */
  readonly nominalLength: number
  /** Semantic edge tag. */
  readonly edgeTag: string
}

/**
 * Atomic vertex-centered half-edge primitive extracted by slicing an example graph at edge midpoints.
 * Merrell [12:03, 15:25]: each vertex star stores its CCW outgoing stubs, adjacent face labels,
 * and turning angles between consecutive stubs.
 */
export interface VertexPrimitive {
  /** Canonical deterministic primitive identifier. */
  readonly id: string
  /** Outgoing open half-edge stubs in strictly CCW order. */
  readonly stubs: readonly HalfEdgeStub[]
  /**
   * Turning angles in quantized units for each sector between consecutive stubs:
   * `sectorTurningUnits[i]` is the signed turn entering along `twin(stubs[(i+1)%d])` and exiting `stubs[i]`
   * through face `stubs[i].leftFace` (`π - interiorSectorAngle`).
   */
  readonly sectorTurningUnits: readonly number[]
  /** Frequency weight observed in the example graph(s). */
  readonly weight: number
  /** Rotation offset (in quantized angle units) relative to the base example vertex (`0` for unrotated). */
  readonly rotationUnits: number
}

/**
 * One boundary arc along the perimeter of an open subgraph, connecting the incoming side
 * of one open stub to the outgoing side of the next open stub along a single face.
 */
export interface BoundaryArc {
  /** Open stub index whose missing twin enters the subgraph at the start of this arc. */
  readonly fromStub: number
  /** Open stub index exiting the subgraph at the end of this arc. */
  readonly toStub: number
  /** Face label along this open boundary segment (`stubs[fromStub].rightFace === stubs[toStub].leftFace`). */
  readonly face: string
  /** Cumulative signed turning angle in quantized units along all internal corners on this arc. */
  readonly turningUnits: number
}

/** One cyclic boundary component of an open subgraph. */
export interface BoundaryCycle {
  /** Ordered sequence of arcs around this open boundary component. */
  readonly arcs: readonly BoundaryArc[]
  /** Canonical lexicographically-minimal serialized string encoding this cyclic boundary. */
  readonly canonicalKey: string
  /** Rotation index within `arcs` where `canonicalKey` begins (for exact stub alignment in rules). */
  readonly canonicalStart: number
}

/** Internal vertex inside a grammar subgraph (patch). */
export interface SubgraphVertex {
  /** Local vertex index `0..vertices.length-1`. */
  readonly index: number
  /** Source primitive ID. */
  readonly primitiveId: string
  /** Cyclic CCW list of incident half-edge slots (either internal edge ID or open stub index). */
  readonly slots: readonly SubgraphSlot[]
}

/** One incident half-edge slot on a {@link SubgraphVertex}. */
export interface SubgraphSlot {
  /** Whether this slot is glued internally or left open as a boundary stub. */
  readonly kind: 'internal' | 'stub'
  /** Internal half-edge ID (when `kind === 'internal'`) or stub index (when `kind === 'stub'`). */
  readonly ref: number
  /** Quantized outgoing direction angle in `[0, FULL_CIRCLE_UNITS)`. */
  readonly angleUnits: number
  /** Face label on the left of this outgoing half-edge. */
  readonly leftFace: string
  /** Face label on the right of this outgoing half-edge. */
  readonly rightFace: string
  /** Nominal edge length in metres. */
  readonly nominalLength: number
  /** Semantic edge tag. */
  readonly edgeTag: string
}

/** Internal glued edge inside a grammar subgraph connecting two internal vertices. */
export interface SubgraphInternalEdge {
  /** Local internal edge ID. */
  readonly id: number
  /** Origin vertex index (`u`). */
  readonly fromVertex: number
  /** Destination vertex index (`v`). */
  readonly toVertex: number
  /** Slot index on `fromVertex`. */
  readonly fromSlot: number
  /** Slot index on `toVertex`. */
  readonly toSlot: number
  /** Quantized direction angle from `u` to `v`. */
  readonly angleUnits: number
  /** Left face label when going `u -> v`. */
  readonly leftFace: string
  /** Right face label when going `u -> v`. */
  readonly rightFace: string
  /** Nominal length in metres. */
  readonly nominalLength: number
  /** Semantic edge tag. */
  readonly edgeTag: string
}

/** Closed internal face cycle already completed inside a grammar subgraph. */
export interface SubgraphClosedCycle {
  /** Face label of this closed cycle. */
  readonly face: string
  /** Total turning angle in quantized units (`+36000` for bounded CCW face, `-36000` for CW hole/exterior). */
  readonly turningUnits: number
  /** Number of edges around the closed cycle. */
  readonly edgeCount: number
}

/**
 * Connected open (or complete closed) planar subgraph constructed during Merrell's
 * multi-generation gluing hierarchy.
 */
export interface GraphSubgraph {
  /** Unique deterministic subgraph identifier. */
  readonly id: string
  /** Hierarchy generation index (`0` = bare edge / primitive, `1..N` = glued patches). */
  readonly generation: number
  /** Whether this is the 0-vertex bare edge primitive. */
  readonly isBareEdge: boolean
  /** Internal vertices inside this subgraph. */
  readonly vertices: readonly SubgraphVertex[]
  /** Internal closed edges connecting internal vertices. */
  readonly internalEdges: readonly SubgraphInternalEdge[]
  /** Open half-edge stubs along the boundary (empty iff complete closed graph). */
  readonly stubs: readonly HalfEdgeStub[]
  /** Open boundary cycle(s) around the perimeter. */
  readonly boundaryCycles: readonly BoundaryCycle[]
  /** Already-closed face cycles completely inside this subgraph (each verified `±360°`). */
  readonly closedCycles: readonly SubgraphClosedCycle[]
  /** Canonical boundary string key (`''` for complete closed graphs, `null` if >1 boundary component). */
  readonly boundaryKey: string | null
  /** Canonical structural fingerprint used to deduplicate isomorphic subgraphs. */
  readonly structureKey: string
  /** Combined sampling weight inherited from constituent primitives. */
  readonly weight: number
}

/**
 * Automatically extracted graph grammar production rule `lhs -> rhs`.
 * Both `lhs` and `rhs` share an identical cyclic boundary string `boundaryKey`
 * (or both have empty boundary when `isStartRule === true` for `∅ -> G_seed`).
 */
export interface GrammarRule {
  /** Unique rule identifier. */
  readonly id: string
  /** Canonical boundary string shared by `lhs` and `rhs` (`''` for start rules). */
  readonly boundaryKey: string
  /** True for `∅ -> G_seed` axiom rules that initialize a closed graph from empty state. */
  readonly isStartRule: boolean
  /** Pattern subgraph replaced by this rule (`null` when `isStartRule === true`). */
  readonly lhs: GraphSubgraph | null
  /** Replacement subgraph spliced in by this rule. */
  readonly rhs: GraphSubgraph
  /**
   * Alignment mapping from `lhs` canonical boundary arc index `i` to `rhs` stub index.
   * For each boundary position `i`, `lhsStubOrder[i]` maps to `rhsStubOrder[i]`.
   */
  readonly lhsStubOrder: readonly number[]
  /** Corresponding `rhs` stub indices aligned with `lhsStubOrder`. */
  readonly rhsStubOrder: readonly number[]
  /** Relative rule sampling weight (positive finite number). */
  readonly weight: number
  /** Net change in vertex count (`rhs.vertices.length - (lhs?.vertices.length ?? 0)`). */
  readonly vertexDelta: number
}

/** Options controlling automatic multi-generation grammar construction from an example graph. */
export interface GrammarBuildOptions {
  /**
   * Rotational symmetry fold for extracted primitives (`1` = exact angles only, `4` = 90° steps,
   * `6` = 60° steps, `8` = 45° steps, `'auto'` = infer from example turning angles). Default `'auto'`.
   */
  readonly rotationSymmetry?: number | 'auto'
  /** Maximum gluing hierarchy generations to explore (default `4`). */
  readonly maxGenerations?: number
  /** Maximum internal vertices in a generated rule patch (default `6`). */
  readonly maxSubgraphVertices?: number
  /** Maximum open boundary stubs allowed on an intermediate subgraph (default `4`). */
  readonly maxOpenStubs?: number
  /** Maximum subgraphs kept per generation to bound build time (default `96`). */
  readonly maxSubgraphsPerGeneration?: number
  /** Maximum total production rules emitted (default `128`). */
  readonly maxRules?: number
  /** Whether to include the 0-vertex bare edge primitive so wall bump-outs/notches are discovered (default `true`). */
  readonly includeBareEdges?: boolean
  /** Whether to include shrinking rules (`vertexDelta < 0`) in addition to growing/neutral rules (default `false`). */
  readonly includeShrinkingRules?: boolean
}

/** Compiled graph grammar automatically constructed from one or more example planar graphs. */
export interface CompiledGraphGrammar {
  /** Grammar name. */
  readonly name: string
  /** Source example graph(s) used to extract primitives. */
  readonly examples: readonly PlanarGraph[]
  /** Extracted unique vertex primitives (including rotational symmetries). */
  readonly primitives: readonly VertexPrimitive[]
  /** Start / axiom rules (`∅ -> G_seed`) producing closed valid graphs. */
  readonly startRules: readonly GrammarRule[]
  /** Boundary-preserving rewriting rules (`A -> B` with `∂A === ∂B`). */
  readonly rules: readonly GrammarRule[]
  /** All subgraphs retained across generations, grouped by generation index. */
  readonly generationCounts: readonly number[]
  /** Rotational symmetry fold used during extraction. */
  readonly rotationSymmetry: number
  /** Merged face styles inherited from the example graph(s). */
  readonly faceStyles: Readonly<Record<string, FaceStyleSpec>>
}

/** Telemetry record for one step in a graph grammar derivation. */
export interface DerivationStep {
  /** 0-based step index. */
  readonly stepIndex: number
  /** Rule ID applied at this step. */
  readonly ruleId: string
  /** Resulting vertex count after substitution. */
  readonly vertexCount: number
  /** Resulting half-edge count after substitution. */
  readonly halfEdgeCount: number
  /** Resulting bounded face count after substitution. */
  readonly boundedFaceCount: number
}

/** Validation issue detected on a planar graph or geometric embedding. */
export interface GraphValidationIssue {
  /** Machine-readable issue code. */
  readonly code:
    | 'missing-twin'
    | 'asymmetric-twin'
    | 'broken-cycle'
    | 'invalid-turning-sum'
    | 'angle-mismatch'
    | 'label-mismatch'
    | 'dangling-vertex'
    | 'self-intersection'
    | 'inverted-face'
    | 'zero-length-edge'
    | 'hole-outside-parent'
  /** Human-readable diagnostic message. */
  readonly message: string
}

/**
 * Orthonormal basis of the continuous null space `ker(A)` for the edge-length
 * closure system `A · s = 0` of a derived planar graph.
 */
export interface NullSpaceBasis {
  /** Number of undirected edges `E`. */
  readonly edgeCount: number
  /** Undirected edge list `[u, v, halfEdgeId]` matching column indices `0..E-1`. */
  readonly edges: readonly (readonly [number, number, number])[]
  /** Null-space dimension `k = dim(ker(A))`. */
  readonly dimension: number
  /** Orthonormal basis vectors `basis[j]` of length `E` (`j = 0..k-1`). */
  readonly basis: readonly Float64Array[]
  /** Strictly positive feasible base edge-length vector `s* ∈ ker(A)`. */
  readonly baseLengths: Float64Array
  /** Residual norm `‖A · s*‖_∞` measuring closure accuracy. */
  readonly maxClosureResidual: number
}

/** Curved-edge geometry derived by bending a straight graph edge into a quadratic Bézier arc. */
export interface CurvedEdgeGeometry {
  /** Half-edge ID (canonical directed representative of the undirected edge). */
  readonly halfEdgeId: number
  /** Start vertex position `[x, y]`. */
  readonly start: Vec2
  /** Quadratic Bézier control point `[x, y]` offset along edge normal. */
  readonly control: Vec2
  /** End vertex position `[x, y]`. */
  readonly end: Vec2
  /** Signed normal bulge offset in metres (`0` for straight edges). */
  readonly bulge: number
  /** Sampled polyline points from `start` to `end` inclusive. */
  readonly points: readonly Vec2[]
}

/** Curved-edge configuration for continuous geometry realization. */
export interface CurvedEdgeOptions {
  /** Which edges to bend (`'none'` = straight, `'exterior'` = exterior facade edges only, `'all'` = all edges). */
  readonly mode: 'none' | 'exterior' | 'all'
  /** Curvature strength relative to edge length (typical range `0.05..0.28`, default `0.16`). */
  readonly curvature: number
  /** Number of polyline subdivisions per curved edge (default `6`). */
  readonly segments: number
  /** Optional signed bias (`-1` concave, `0` seeded alternating, `+1` convex outward; default `1`). */
  readonly directionBias?: number
}

/** Fully embedded 2D planar graph with continuous vertex positions, null space, and optional curves. */
export interface EmbeddedPlanarGraph {
  /** Topological planar graph with solved continuous vertex coordinates. */
  readonly graph: PlanarGraph
  /** Null-space basis enabling continuous parallel morphs (sliding edges). */
  readonly nullSpace: NullSpaceBasis
  /** Active edge lengths `s` used to place vertices. */
  readonly edgeLengths: Float64Array
  /** Null-space morph coefficients applied relative to `nullSpace.baseLengths`. */
  readonly morphCoefficients: Float64Array
  /** Per-undirected-edge curve geometry keyed by canonical half-edge ID (straight or bent). */
  readonly edgeCurves: ReadonlyMap<number, CurvedEdgeGeometry>
  /** Number of rejection-sampling trials needed to obtain an intersection-free embedding. */
  readonly geometrySamples: number
  /** 2D bounding box `[minX, minY, maxX, maxY]` in metres. */
  readonly bounds2D: readonly [number, number, number, number]
}

/** Constraint context passed to pluggable {@link SynthesisConstraint} instances during graph derivation. */
export interface GraphGrammarConstraintContext {
  /** Current closed planar graph before applying a candidate step. */
  readonly graph: PlanarGraph
  /** Current 0-based derivation step index. */
  readonly stepIndex: number
  /** Candidate rule being evaluated (`null` during post-derivation checks). */
  readonly candidateRule: GrammarRule | null
  /** Resulting graph if the candidate step is applied (or final graph during post-check). */
  readonly nextGraph: PlanarGraph
}

/** Architectural extrusion and decoration options for 2D planar graphs. */
export interface BuildingExtrusionOptions {
  /** Floor-to-floor height in metres (default `3.2`, matching WFC/CFG `cellSize[1]`). */
  readonly floorHeight: number
  /** Target facade bay width in metres for decorative tile modules (default `3.0`, matching `cellSize[0]`). */
  readonly bayWidth: number
  /** Roof parapet height in metres (default `0.75`). */
  readonly parapetHeight: number
  /** Ground plinth height in metres (default `0.35`). */
  readonly plinthHeight: number
  /** Default minimum floors for unlabeled bounded faces (default `2`). */
  readonly defaultMinFloors: number
  /** Default maximum floors for unlabeled bounded faces (default `5`). */
  readonly defaultMaxFloors: number
  /** Whether to emit rooftop mechanical/skylight/solar prop placements (default `true`). */
  readonly includeRoofProps: boolean
  /** Whether to emit corner pilaster placements at exterior vertices (default `true`). */
  readonly includeCornerPilasters: boolean
  /** Depth scale factor applied to mounted WFC facade modules so they sit cleanly on non-orthogonal walls (default `0.24`). */
  readonly facadeDepthScale: number
}

/**
 * Semantic mapping from architectural roles to asset IDs in an {@link AssetLibrary}
 * (works with `/assets/wfc/tileset.json`, `/assets/cfg/configset.json`, or the built-in synthetic library).
 */
export interface DecorationCatalogMapping {
  readonly groundPlain: readonly string[]
  readonly groundWindow: readonly string[]
  readonly groundStorefront: readonly string[]
  readonly groundEntrance: readonly string[]
  readonly upperPlain: readonly string[]
  readonly upperWindow: readonly string[]
  readonly upperBalcony: readonly string[]
  readonly cornice: readonly string[]
  readonly roofEdge: readonly string[]
  readonly roofProps: readonly string[]
  readonly cornerPilaster: readonly string[]
}

/** One extruded building volume corresponding to a single bounded face of the 2D planar graph. */
export interface ExtrudedBuildingVolume {
  /** Source face ID in the 2D planar graph. */
  readonly faceId: number
  /** Semantic face label. */
  readonly label: string
  /** Whether this face is an open plaza/courtyard (`floors === 0`). */
  readonly isOpen: boolean
  /** Extruded storey count (`0` for open courtyards/plazas). */
  readonly floors: number
  /** Total height in metres (`floors * floorHeight`). */
  readonly height: number
  /** Outer CCW 2D polygon contour (with curved edge subdivisions baked in). */
  readonly outerContour: readonly Vec2[]
  /** Optional inner CW hole contours (e.g. courtyards enclosed by this face). */
  readonly holeContours: readonly (readonly Vec2[])[]
  /** Roof style (`'flat' | 'gable' | 'hip' | 'mansard'`). */
  readonly roofStyle: 'flat' | 'gable' | 'hip' | 'mansard'
}

/** One exposed exterior wall segment between two faces of different height (or building vs exterior). */
export interface ExtrudedFacadeSegment {
  /** Source half-edge ID facing outward (left face is taller than right face). */
  readonly halfEdgeId: number
  /** Start 2D point `[x, y]`. */
  readonly start: Vec2
  /** End 2D point `[x, y]`. */
  readonly end: Vec2
  /** Segment length in metres. */
  readonly length: number
  /** Outward unit normal `[nx, ny]` in the 2D plane. */
  readonly outwardNormal: Vec2
  /** Edge direction angle in radians in the 2D plane. */
  readonly angleRad: number
  /** Starting storey index (usually `0`, or lower neighbor's floor count for setback walls). */
  readonly startFloor: number
  /** Ending storey count (exclusive). */
  readonly endFloor: number
  /** Building face label behind this wall. */
  readonly faceLabel: string
  /** Neighbor face label outside this wall (`'exterior'` or `'courtyard'` or lower terrace). */
  readonly outsideLabel: string
  /** Whether this segment came from subdividing a curved edge. */
  readonly isCurvedSubsegment: boolean
}

/** Complete 3D architectural massing specification extruded from a 2D embedded planar graph. */
export interface ExtrudedBuildingSpec {
  /** Per-face extruded volumes (building wings, towers, podiums, courtyards). */
  readonly volumes: readonly ExtrudedBuildingVolume[]
  /** All exposed exterior facade segments (including curved subdivisions and setback walls). */
  readonly facadeSegments: readonly ExtrudedFacadeSegment[]
  /** Exterior corner positions `[x, y, maxHeight, exteriorTurnRad]` for corner pilasters. */
  readonly corners: readonly {
    readonly position: Vec2
    readonly height: number
    readonly angleRad: number
  }[]
  /** Floor-to-floor height in metres. */
  readonly floorHeight: number
  /** Parapet height in metres. */
  readonly parapetHeight: number
  /** Plinth height in metres. */
  readonly plinthHeight: number
}

/** Complete options for {@link GraphGrammarGenerator}. Plain JSON (except optional custom constraints). */
export interface GraphGrammarOptions extends BaseSynthesisOptions {
  /** Number of grammar derivation steps to attempt after the start rule (default `8`). */
  targetSteps: number
  /** Stop derivation early once vertex count reaches or exceeds this soft cap (default `32`). */
  maxVertices: number
  /** Soft cap on bounded faces (default `16`). */
  maxFaces: number
  /** Minimum continuous edge length in metres (default `3.0`). */
  minEdgeLength: number
  /** Maximum continuous edge length in metres (default `16.0`). */
  maxEdgeLength: number
  /** Continuous variation amplitude when sampling inside the null space (`0..1`, default `0.45`). */
  lengthVariation: number
  /** Optional deterministic morph scalar applied along the primary null-space modes (`-1..1`, default `0`). */
  parallelMorph: number
  /** Minimum clearance in metres between non-adjacent edges during rejection sampling (default `1.2`). */
  minClearance: number
  /** Maximum rejection-sampling attempts per derived graph topology (default `48`). */
  maxGeometrySamples: number
  /** Curved-edge bending options (`mode: 'none'` by default). */
  curvedEdges: CurvedEdgeOptions
  /** Building extrusion and facade decoration options. */
  extrusion: BuildingExtrusionOptions
  /** Optional custom rule-weight multipliers keyed by rule ID. */
  ruleWeights?: Readonly<Record<string, number>>
  /** Optional custom asset catalog mapping for decorative placements. */
  decorationCatalog?: DecorationCatalogMapping
  /** Optional pluggable constraints evaluated during derivation. */
  constraints?: readonly SynthesisConstraint<GraphGrammarConstraintContext>[]
}

/** Structured payload returned inside `SynthesisResult<GraphGrammarPayload>`. */
export interface GraphGrammarPayload {
  /** Final embedded 2D planar graph with continuous vertex positions and null space. */
  readonly embedded: EmbeddedPlanarGraph
  /** Ordered sequence of applied grammar derivation steps. */
  readonly derivation: readonly DerivationStep[]
  /** Extruded 3D architectural massing volumes and facade segments. */
  readonly building: ExtrudedBuildingSpec
  /** Total number of rules available in the compiled grammar. */
  readonly grammarRuleCount: number
  /** Total number of extracted vertex primitives. */
  readonly primitiveCount: number
}

// ---------------------------------------------------------------------------
// 3D Extension Types (stacked multi-storey + polyhedral half-face primitives)
// ---------------------------------------------------------------------------

/** One planar polygonal face in a 3D polyhedral mesh / building volume. */
export interface PolyhedralFace3D {
  /** Unique face ID. */
  readonly id: number
  /** Semantic face label (e.g. `'wall'`, `'roof_slope'`, `'roof_flat'`, `'base'`, `'gable'`). */
  readonly label: string
  /** Ordered vertex indices around this face (CCW when viewed from outside). */
  readonly vertexIndices: readonly number[]
  /** Outward unit face normal `[nx, ny, nz]`. */
  readonly normal: Vec3
}

/** A 3D polyhedral mesh with labeled planar faces (input to 3D primitive extraction & null-space solve). */
export interface PolyhedralExample3D {
  /** 3D vertex positions `[x, y, z]` in metres. */
  readonly vertices: readonly Vec3[]
  /** Planar faces with outward normals and labels. */
  readonly faces: readonly PolyhedralFace3D[]
}

/**
 * 3D half-face edge primitive capturing the dihedral angle and adjacent face normals
 * around an oriented 3D edge.
 */
export interface HalfFacePrimitive3D {
  /** Canonical identifier. */
  readonly id: string
  /** Direction vector `[dx, dy, dz]` of the directed edge. */
  readonly direction: Vec3
  /** Face label on the left of the directed edge. */
  readonly leftFace: string
  /** Face label on the right of the directed edge. */
  readonly rightFace: string
  /** Outward normal of the left face. */
  readonly leftNormal: Vec3
  /** Outward normal of the right face. */
  readonly rightNormal: Vec3
  /** Dihedral angle in radians between left and right faces (`0` = coplanar, `π/2` = 90° ridge). */
  readonly dihedralRad: number
  /** Nominal edge length in metres. */
  readonly nominalLength: number
}

/** Result of solving the 3D plane-coplanarity + edge-direction null space for a polyhedron. */
export interface PolyhedralNullSpaceResult3D {
  /** Number of 3D vertices `V`. */
  readonly vertexCount: number
  /** Null-space dimension (excluding 3 rigid global translation DOFs). */
  readonly shapeDofCount: number
  /** Orthonormal basis vectors in `ℝ^{3V}` preserving all face normals and edge directions. */
  readonly basis: readonly Float64Array[]
  /** Solved continuous 3D vertex positions. */
  readonly vertices: readonly Vec3[]
  /** Maximum plane-coplanarity and edge-direction constraint residual. */
  readonly maxResidual: number
}

/** One storey layer in a coupled multi-level 3D graph grammar derivation. */
export interface StackedLevelGraph {
  /** 0-based level index (0 = ground floor). */
  readonly level: number
  /** Base Y elevation in metres. */
  readonly baseY: number
  /** Continuous level height in metres (solved in the coupled 3D null space). */
  readonly levelHeight: number
  /** 2D planar graph active on this storey. */
  readonly embedded: EmbeddedPlanarGraph
}

/** Complete result from the 3D stacked / polyhedral extension. */
export interface GraphGrammar3DResult {
  /** Coupled vertical stack of storey graphs with verified support overlap. */
  readonly levels: readonly StackedLevelGraph[]
  /** Combined 3D polyhedral shell (walls, setbacks, and optional pitched/mansard roof polyhedra). */
  readonly polyhedron: PolyhedralExample3D
  /** Extracted 3D half-face dihedral primitives from the resulting polyhedron. */
  readonly primitives3D: readonly HalfFacePrimitive3D[]
  /** 3D null-space solve verifying exact plane coplanarity and continuous 3D shape DOFs. */
  readonly nullSpace3D: PolyhedralNullSpaceResult3D
}
