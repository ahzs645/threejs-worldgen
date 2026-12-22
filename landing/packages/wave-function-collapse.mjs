// Lander data for threejs-wave-function-collapse. Schema and conventions: see landing/build.mjs and landing/packages/city.mjs.
export default {
  short: 'wave-function-collapse',
  name: 'threejs-wave-function-collapse',
  status: 'live',
  accent: '#5a4a3a',
  icon: '<path d="M4 28V12l12-7 12 7v16H4z" fill="currentColor" opacity=".88"/><path d="M9 15h4v4H9zm10 0h4v4h-4zm-5 6h4v7h-4z" fill="#f4f1e8"/>',
  title: 'threejs-wave-function-collapse · 3D WFC, dual-grid volume & graph-grammar buildings for three.js',
  description:
    'Socket-based 3D Wave Function Collapse, 55-class dual-grid volume buildings with incremental editing, Merrell graph grammars, KHR_materials_variants and merged draw calls for three.js and React Three Fiber.',
  pitch:
    'Modular 3D buildings without visual seams: socket WFC, editable dual-grid volumes, grid-free graph grammars and KHR_materials_variants palettes.',
  label: 'WebGPU · three.js · React Three Fiber',
  headline: 'Assemble <em>real architecture</em> from modules.',
  lede: 'Three procedural synthesis layers sharing one batched instanced renderer: 3D socket-based Wave Function Collapse with facade coherence, a dual-grid volume-configuration pipeline that edits interactively in under 2 ms, and grid-free Merrell graph grammars for angled bays and manors.',
  hero: {
    img: 'wave-function-collapse/hero.jpg',
    alt: 'L-shaped multi-storey brick and limestone WFC building with coherent storefronts, aligned upper windows and pitched roof'
  },
  thumb: 'wave-function-collapse/thumb.jpg',
  thumbAlt:
    'Modular 3D Wave Function Collapse building with coherent facade windows, storefronts and pitched roof tiles',
  demos: [
    { label: 'three.js socket WFC demo', href: 'wave-function-collapse/vanilla/wfc.html' },
    { label: 'React Three Fiber socket WFC demo', href: 'wave-function-collapse/react/wfc-r3f.html' },
    { label: 'three.js volume editor', href: 'wave-function-collapse/vanilla/volume-editor.html' },
    { label: 'React Three Fiber volume editor', href: 'wave-function-collapse/react/volume-editor-r3f.html' },
    { label: 'three.js graph grammar demo', href: 'wave-function-collapse/vanilla/grammar.html' }
  ],
  stats: [
    ['55', 'canonical volume classes'],
    ['71', 'socket GLB modules'],
    ['4', 'KHR_materials_variants palettes'],
    ['< 2 ms', 'incremental volume edit']
  ],
  install: 'npm i threejs-wave-function-collapse three',
  code: {
    heading: 'Synthesize a building in <em>a few lines.</em>',
    intro:
      'Run the socket solver or the dual-grid volume pipeline with automatic fallback from real Blender <code>GLB</code> sets to built-in synthetic meshes. Every GPU batch merges placements by material per spatial chunk while keeping exact face picking.',
    three: {
      src: `
import {
  WFCModel,
  VolumeBuildingModel,
  VolumeGrid,
  createSyntheticBuildingTileset,
  createSyntheticConfigSet
} from 'threejs-wave-function-collapse'

// Socket-based 3D WFC with facade coherence & seed palette:
const { model } = await WFCModel.createWithFallback(
  '/assets/wfc/tileset.json',
  createSyntheticBuildingTileset(),
  { seed: 7, size: [10, 5, 10], materialVariant: 'auto' }
)
scene.add(model.object)

// Or editable dual-grid volume massing:
const grid = new VolumeGrid([16, 10, 16])
grid.fillBox([3, 0, 3], [12, 4, 12])
const { model: volumeModel } = await VolumeBuildingModel.createWithFallback(
  grid, '/assets/cfg/configset.json', createSyntheticConfigSet(), { seed: 7 }
)
scene.add(volumeModel.object)
volumeModel.setPoint(6, 5, 6, 1) // < 2 ms incremental re-solve`
    },
    r3f: {
      file: 'React Three Fiber (<Volume> + <WFCBuilding>)',
      src: `
import { Suspense } from 'react'
import {
  BuildingColliders,
  Carve,
  ConfigSet,
  Fill,
  Volume,
  WFCBuilding,
  useVolume
} from 'threejs-wave-function-collapse/react'

function EditableBuilding() {
  const volume = useVolume()
  return (
    <>
      <WFCBuilding variant="brownstone" onPointPick={(p) => volume.toggle(p)} />
      <BuildingColliders />
    </>
  )
}

export function Scene() {
  return (
    <Suspense fallback={null}>
      <ConfigSet src="/assets/cfg/configset.json">
        <Volume seed={7}>
          <Fill box={[[3, 0, 3], [12, 4, 12]]} />
          <Carve box={[[6, 0, 6], [9, 4, 9]]} />
          <EditableBuilding />
        </Volume>
      </ConfigSet>
    </Suspense>
  )
}`
    }
  },
  features: {
    heading: 'Three synthesis pipelines, <em>one batched renderer.</em>',
    intro:
      'Pure TypeScript core solvers run identically in Node, Web Workers, plain three.js, and React Three Fiber with StrictMode-safe resource disposal.',
    rows: [
      {
        title: 'Coherent 3D socket WFC',
        sub: 'Adjacency with architectural discipline.',
        body: 'The bitset AC-3 solver pairs deterministic min-entropy collapse and undo-trail backtracking with facade coherence constraints: one wall material family per building, aligned piano-nobile and upper-shaft windows, continuous ground storefronts, closed roofs, and zero floating tiles.',
        media: {
          img: 'wave-function-collapse/courtyard.jpg',
          alt: 'Courtyard building synthesized with 3D socket Wave Function Collapse showing aligned windows and continuous roofs'
        }
      },
      {
        title: 'Dual-grid volume editing',
        sub: 'Watertight massing by construction.',
        body: 'Paint or carve corner occupancy in a <code>VolumeGrid</code> and resolve only local <code>2×2×2</code> dual configurations across 55 D4 canonical classes. Edits recompute at most 8 configuration spots and re-solve locally in under 2 ms, with greedy-merged 3D box colliders.',
        media: {
          stack: [
            {
              img: 'wave-function-collapse/volume-hero.jpg',
              alt: 'Interactive courtyard dual-grid building',
              tag: 'courtyard'
            },
            { img: 'wave-function-collapse/stepped.jpg', alt: 'Stepped podium-and-tower volume preset', tag: 'stepped' }
          ]
        }
      },
      {
        title: 'KHR_materials_variants palettes',
        sub: 'Four architectural skins per asset set.',
        body: 'GLBs embed distinct PBR material variants — <code>default</code> warm red brick, dressed <code>brownstone</code>, buff <code>limestone</code>, and dark <code>industrial</code> steel &amp; brick — selected deterministically from <code>seed</code> or switched live without re-solving.',
        chips: ['default', 'brownstone', 'limestone', 'industrial']
      },
      {
        title: 'Grid-free Merrell graph grammars',
        sub: '45° chamfers, hexagons & curved walls.',
        body: 'Extract cyclic half-edge boundary rules from non-orthogonal planar blueprints, derive closed graphs, solve vertex null-space constraints with rejection sampling, and extrude watertight 3D buildings decorated through the shared <code>InstancedSynthesisView</code>.',
        media: {
          img: 'wave-function-collapse/grammar-thumb.jpg',
          alt: 'Grid-free graph-grammar 45-degree chamfered manor building extruded into 3D'
        }
      },
      {
        title: 'Per-material merged draw calls',
        sub: '280 calls compressed to material count.',
        body: 'Both <code>InstancedSynthesisView</code> and <code>VolumeInstancedView</code> merge tile sub-parts by resolved material per <code>48 m</code> chunk while keeping <code>O(log N)</code> <code>faceIndex</code> picking, mirrored-winding safety, and per-placement <code>aTint</code>/<code>aWear</code>/<code>aEmission</code> attributes.',
        media: {
          img: 'wave-function-collapse/r3f.jpg',
          alt: 'React Three Fiber WFCBuilding sandbox running with WebGPU lighting'
        }
      },
      {
        title: 'Declarative React Three Fiber API',
        sub: 'Worker solves + Suspense loading.',
        body: 'Compose volumes declaratively with <code>&lt;Volume&gt;</code>, <code>&lt;Fill&gt;</code>, <code>&lt;Carve&gt;</code>, <code>&lt;Footprint&gt;</code>, <code>&lt;ConfigSet&gt;</code>, <code>&lt;WFCBuilding&gt;</code>, and <code>&lt;Building&gt;</code>; hover highlighting runs via instance attributes with zero material swaps.',
        media: {
          img: 'wave-function-collapse/volume-r3f.jpg',
          alt: 'React Three Fiber volume editor with editable courtyard block and neighboring limestone building'
        }
      }
    ]
  },
  final: {
    heading: 'Stack some <em>modules.</em>',
    text: 'Try the socket WFC sandbox, sculpt a building in the live volume editor, or inspect the graph-grammar synthesizer.'
  }
}
