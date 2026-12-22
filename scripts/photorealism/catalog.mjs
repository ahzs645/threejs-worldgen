// Catalog of all threejs-worldgen packages, demo HTML pages, and photorealism survey shots
// covering every environment and foreground object across all example scenes.

export const PACKAGES = [
  'biomes',
  'city',
  'fauna',
  'grass',
  'heightfield',
  'particles',
  'props',
  'scatter',
  'sky',
  'trees',
  'vehicles',
  'water',
  'wave-function-collapse',
  'weathering',
  'worldgen'
]

/** All 36 live HTML demo pages under example/ paired with their owning package short name. */
export const DEMO_PAGES = [
  { page: 'biomes/vanilla/terrain.html', pkg: 'biomes', variant: 'vanilla', scene: 'terrain' },
  { page: 'city/vanilla/city.html', pkg: 'city', variant: 'vanilla', scene: 'city' },
  { page: 'city/react/city-r3f.html', pkg: 'city', variant: 'react', scene: 'city' },
  { page: 'fauna/vanilla/fauna.html', pkg: 'fauna', variant: 'vanilla', scene: 'fauna' },
  { page: 'fauna/react/fauna-r3f.html', pkg: 'fauna', variant: 'react', scene: 'fauna' },
  { page: 'grass/vanilla/index.html', pkg: 'grass', variant: 'vanilla', scene: 'grass' },
  { page: 'grass/react/r3f.html', pkg: 'grass', variant: 'react', scene: 'grass' },
  { page: 'grass/vanilla/corn.html', pkg: 'grass', variant: 'vanilla', scene: 'corn' },
  { page: 'grass/react/corn-r3f.html', pkg: 'grass', variant: 'react', scene: 'corn' },
  { page: 'heightfield/vanilla/heightfield.html', pkg: 'heightfield', variant: 'vanilla', scene: 'heightfield' },
  { page: 'heightfield/react/heightfield-r3f.html', pkg: 'heightfield', variant: 'react', scene: 'heightfield' },
  { page: 'particles/vanilla/particles.html', pkg: 'particles', variant: 'vanilla', scene: 'particles' },
  { page: 'particles/react/particles-r3f.html', pkg: 'particles', variant: 'react', scene: 'particles' },
  { page: 'particles/vanilla/mpm.html', pkg: 'particles', variant: 'vanilla', scene: 'mpm' },
  { page: 'particles/react/mpm-r3f.html', pkg: 'particles', variant: 'react', scene: 'mpm' },
  { page: 'particles/vanilla/mpm-snow.html', pkg: 'particles', variant: 'vanilla', scene: 'mpm-snow' },
  { page: 'particles/react/mpm-snow-r3f.html', pkg: 'particles', variant: 'react', scene: 'mpm-snow' },
  { page: 'particles/vanilla/mpm-water.html', pkg: 'particles', variant: 'vanilla', scene: 'mpm-water' },
  { page: 'particles/react/mpm-water-r3f.html', pkg: 'particles', variant: 'react', scene: 'mpm-water' },
  { page: 'particles/vanilla/mpm-lava.html', pkg: 'particles', variant: 'vanilla', scene: 'mpm-lava' },
  { page: 'particles/react/mpm-lava-r3f.html', pkg: 'particles', variant: 'react', scene: 'mpm-lava' },
  { page: 'props/vanilla/props.html', pkg: 'props', variant: 'vanilla', scene: 'props' },
  { page: 'props/react/props-r3f.html', pkg: 'props', variant: 'react', scene: 'props' },
  { page: 'scatter/vanilla/scatter.html', pkg: 'scatter', variant: 'vanilla', scene: 'scatter' },
  { page: 'sky/vanilla/sky.html', pkg: 'sky', variant: 'vanilla', scene: 'sky' },
  { page: 'vehicles/vanilla/vehicles.html', pkg: 'vehicles', variant: 'vanilla', scene: 'vehicles' },
  { page: 'vehicles/react/vehicles-r3f.html', pkg: 'vehicles', variant: 'react', scene: 'vehicles' },
  { page: 'water/vanilla/water.html', pkg: 'water', variant: 'vanilla', scene: 'water' },
  { page: 'wave-function-collapse/vanilla/wfc.html', pkg: 'wave-function-collapse', variant: 'vanilla', scene: 'wfc' },
  { page: 'wave-function-collapse/react/wfc-r3f.html', pkg: 'wave-function-collapse', variant: 'react', scene: 'wfc' },
  {
    page: 'wave-function-collapse/vanilla/volume-editor.html',
    pkg: 'wave-function-collapse',
    variant: 'vanilla',
    scene: 'volume-editor'
  },
  {
    page: 'wave-function-collapse/react/volume-editor-r3f.html',
    pkg: 'wave-function-collapse',
    variant: 'react',
    scene: 'volume-editor'
  },
  {
    page: 'wave-function-collapse/vanilla/grammar.html',
    pkg: 'wave-function-collapse',
    variant: 'vanilla',
    scene: 'grammar'
  },
  { page: 'weathering/vanilla/weathering.html', pkg: 'weathering', variant: 'vanilla', scene: 'weathering' },
  { page: 'world.html', pkg: 'worldgen', variant: 'vanilla', scene: 'world' },
  { page: 'worldgen/vanilla/gallery.html', pkg: 'worldgen', variant: 'vanilla', scene: 'gallery' }
]

const REDIRECT_PAGES = {
  'index.html': 'grass/vanilla/index.html',
  'population.html': 'city/vanilla/city.html',
  'population-r3f.html': 'city/react/city-r3f.html'
}

const panelHash = (obj) => `#${Buffer.from(encodeURIComponent(JSON.stringify(obj))).toString('base64')}`

const PACKAGE_SOURCE_FILES = {
  biomes: [
    'packages/biomes/src/world.ts',
    'packages/biomes/src/terrain.ts',
    'packages/biomes/src/terrain-material.ts',
    'packages/biomes/src/planet-maps.ts',
    'example/biomes/vanilla/terrain.ts'
  ],
  city: [
    'packages/city/src/city.ts',
    'packages/city/src/buildings.ts',
    'packages/city/src/wfc-buildings.ts',
    'packages/city/src/blender-assets.ts',
    'packages/city/src/materials.ts',
    'packages/city/src/roads.ts',
    'example/city/vanilla/city.ts'
  ],
  fauna: [
    'packages/fauna/src/fish.ts',
    'packages/fauna/src/birds.ts',
    'packages/fauna/src/fauna.ts',
    'example/fauna/vanilla/fauna.ts'
  ],
  grass: [
    'packages/grass/src/grass.ts',
    'packages/grass/src/corn.ts',
    'packages/grass/src/materials.ts',
    'example/grass/vanilla/vanilla.ts',
    'example/grass/vanilla/corn.ts',
    'example/shared/shared.ts'
  ],
  heightfield: [
    'packages/heightfield/src/heightfield.ts',
    'example/heightfield/shared/heightfield-scene.ts',
    'example/heightfield/vanilla/heightfield.ts'
  ],
  particles: [
    'packages/particles/src/system.ts',
    'packages/particles/src/fluid-surface.ts',
    'packages/particles/src/mpm-snow.ts',
    'packages/particles/src/mpm-water.ts',
    'packages/particles/src/mpm-lava.ts',
    'example/particles/shared/mpm-scene.ts',
    'example/particles/shared/mpm-snow-scene.ts',
    'example/particles/shared/mpm-water-scene.ts',
    'example/particles/shared/mpm-lava-scene.ts',
    'example/particles/vanilla/particles.ts'
  ],
  props: [
    'packages/props/src/props.ts',
    'packages/props/src/roads.ts',
    'packages/props/src/geometry.ts',
    'example/props/vanilla/props.ts'
  ],
  scatter: ['packages/scatter/src/scatter.ts', 'example/scatter/vanilla/scatter.ts', 'example/shared/shared.ts'],
  trees: [
    'packages/trees/src/tree.ts',
    'packages/trees/src/materials.ts',
    'packages/trees/src/rocks.ts',
    'packages/trees/src/impostors.ts',
    'example/scatter/vanilla/scatter.ts'
  ],
  sky: [
    'packages/sky/src/sky.ts',
    'packages/sky/src/atmosphere.ts',
    'packages/sky/src/clouds.ts',
    'example/sky/vanilla/sky.ts'
  ],
  vehicles: [
    'packages/vehicles/src/vehicle.ts',
    'packages/vehicles/src/meshes.ts',
    'packages/vehicles/src/exhaust.ts',
    'example/vehicles/vanilla/vehicles.ts'
  ],
  water: [
    'packages/water/src/ocean.ts',
    'packages/water/src/rivers.ts',
    'packages/water/src/lakes.ts',
    'packages/water/src/prepass.ts',
    'example/water/vanilla/water.ts'
  ],
  'wave-function-collapse': [
    'packages/wave-function-collapse/src/core/socket-coherence.ts',
    'packages/wave-function-collapse/src/three/instancing.ts',
    'packages/wave-function-collapse/src/three/assets.ts',
    'packages/wave-function-collapse/src/volume/rendering.ts',
    'packages/wave-function-collapse/src/grammar/model.ts',
    'example/wave-function-collapse/vanilla/wfc.ts',
    'example/wave-function-collapse/vanilla/volume-editor.ts',
    'example/wave-function-collapse/vanilla/grammar.ts'
  ],
  weathering: [
    'packages/weathering/src/weather.ts',
    'packages/weathering/src/clouds.ts',
    'packages/weathering/src/atmosphere.ts',
    'packages/weathering/src/precipitation.ts',
    'packages/weathering/src/wildfire.ts',
    'example/weathering/vanilla/weathering.ts'
  ],
  worldgen: [
    'packages/worldgen/src/index.ts',
    'packages/worldgen/src/blender.ts',
    'example/worldgen/vanilla/world.ts',
    'example/worldgen/vanilla/gallery.ts',
    'example/shared/demo-world.ts'
  ]
}

/**
 * Exhaustive environment + foreground object catalog spanning all 22 distinct scenes across 15 packages.
 * `renderer: 'webgl'` uses ANGLE Vulkan RTX 3070 (`?webgl`), while `renderer: 'webgpu'` uses WebGPU Dawn
 * where compute shaders require WebGPU.
 */
export const SHOT_CATALOG = [
  // ---- biomes ----
  {
    shotId: 'biomes/env-coast',
    pkg: 'biomes',
    scene: 'biomes/vanilla/terrain.html',
    url: 'biomes/vanilla/terrain.html?view=coast',
    kind: 'environment',
    subject: 'Sunlit spherical biome coastline with streaming WorldTerrain, ocean, river, and alpine ridges',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.biomes,
    setup: { waitMs: 1400, settleFrames: 14 }
  },
  {
    shotId: 'biomes/env-aerial',
    pkg: 'biomes',
    scene: 'biomes/vanilla/terrain.html',
    url: 'biomes/vanilla/terrain.html?view=aerial',
    kind: 'environment',
    subject: '9 km aerial relief view showing blended biome provinces, river valleys, and cloud deck',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.biomes,
    setup: { waitMs: 1400, settleFrames: 14 }
  },
  {
    shotId: 'biomes/env-orbit',
    pkg: 'biomes',
    scene: 'biomes/vanilla/terrain.html',
    url: 'biomes/vanilla/terrain.html?view=orbit',
    kind: 'environment',
    subject: '270 km orbital full-planet view with Rayleigh limb, global WeatherClouds, and ocean glint',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.biomes,
    setup: { waitMs: 1600, settleFrames: 14 }
  },
  {
    shotId: 'biomes/env-terminator',
    pkg: 'biomes',
    scene: 'biomes/vanilla/terrain.html',
    url: 'biomes/vanilla/terrain.html?view=terminator',
    kind: 'environment',
    subject: 'Planetary day/night terminator showing atmospheric scatter gradient and night city lights',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.biomes,
    setup: { waitMs: 1600, settleFrames: 14 }
  },

  // ---- city ----
  {
    shotId: 'city/env-town-aerial',
    pkg: 'city',
    scene: 'city/vanilla/city.html',
    url: 'city/vanilla/city.html',
    kind: 'environment',
    subject: 'Procedural town settlement with road network, bridges, waterfront, trees, and traffic',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.city,
    setup: { waitMs: 1800, settleFrames: 14 }
  },
  {
    shotId: 'city/fg-town-street',
    pkg: 'city',
    scene: 'city/vanilla/city.html',
    url: 'city/vanilla/city.html',
    kind: 'foreground',
    subject: 'Street-level view of Blender/WFC buildings, storefronts, sidewalks, street furniture, and traffic',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.city,
    setup: {
      waitMs: 1800,
      settleFrames: 14,
      evalJs:
        'const s = window.city.options.center; const y = window.world.height(s[0], s[1]); window.__DEMO_SHOT__.setCamera([s[0]+28, y+12, s[1]+36], [s[0], y+2, s[1]]);'
    }
  },
  {
    shotId: 'city/env-metropolis-night',
    pkg: 'city',
    scene: 'city/vanilla/city.html',
    url: `city/vanilla/city.html${panelHash({ 'threejs-city/City': { size: 'metropolis', 'facade.night': 1 } })}`,
    kind: 'environment',
    subject: 'Dusk/night metropolis towers with emissive window grids, streetlamps, and vehicle headlights',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.city,
    setup: { waitMs: 2200, settleFrames: 14 }
  },
  {
    shotId: 'city/fg-farmstead',
    pkg: 'city',
    scene: 'city/vanilla/city.html',
    url: `city/vanilla/city.html${panelHash({ 'threejs-city/City': { size: 'farmstead' } })}`,
    kind: 'foreground',
    subject: 'Rural farmstead buildings, crop fields, silos/RVs/livestock props, and gravel access lanes',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.city,
    setup: { waitMs: 1600, settleFrames: 12 }
  },
  {
    shotId: 'city/env-town-snow',
    pkg: 'city',
    scene: 'city/vanilla/city.html',
    url: `city/vanilla/city.html${panelHash({
      'threejs-city/City': {
        'weather.walls.snow': 1,
        'weather.roofs.snow': 1,
        'weather.roads.snow': 1
      }
    })}`,
    kind: 'environment',
    subject: 'Snow-covered town showing tire tracks on snowy streets, white roofs, and winter lighting',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.city,
    setup: { waitMs: 1800, settleFrames: 12 }
  },

  // ---- fauna ----
  {
    shotId: 'fauna/fg-fish-gallery',
    pkg: 'fauna',
    scene: 'fauna/vanilla/fauna.html',
    url: 'fauna/vanilla/fauna.html',
    kind: 'foreground',
    subject: 'All 12 procedural fish species underwater with caustic seabed, sunbeams, and marine snow',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.fauna,
    setup: { waitMs: 1000, settleFrames: 12 }
  },
  {
    shotId: 'fauna/fg-fish-closeup',
    pkg: 'fauna',
    scene: 'fauna/vanilla/fauna.html',
    url: 'fauna/vanilla/fauna.html',
    kind: 'foreground',
    subject: 'Close-up on procedural fish geometry, fins, scales/patterns, eye highlights, and water attenuation',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.fauna,
    setup: { waitMs: 900, settleFrames: 10, camera: [-0.9, 0.72, 1.3], target: [-0.9, 0.7, 0] }
  },
  {
    shotId: 'fauna/env-world-coast',
    pkg: 'fauna',
    scene: 'fauna/vanilla/fauna.html',
    url: 'fauna/vanilla/fauna.html?world',
    kind: 'environment',
    subject: 'Coastal river-mouth habitat with bird flocks, translucent water, gravel banks, and forest',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.fauna,
    setup: { waitMs: 1800, settleFrames: 12 }
  },
  {
    shotId: 'fauna/fg-world-livestock',
    pkg: 'fauna',
    scene: 'fauna/vanilla/fauna.html',
    url: 'fauna/vanilla/fauna.html?world',
    kind: 'foreground',
    subject: 'Blender livestock herd (Holstein/brown cows, sheep, pig, chickens) grazing on coastal pasture',
    renderer: 'webgl',
    sourceFiles: ['packages/city/src/blender-assets.ts', ...PACKAGE_SOURCE_FILES.fauna],
    setup: {
      waitMs: 2000,
      settleFrames: 12,
      evalJs:
        'const grp = window.livestockGroup; if (grp && grp.children.length) { const first = grp.children[0].position; window.__DEMO_SHOT__.setCamera([first.x + 11, first.y + 4.2, first.z + 11], [first.x, first.y + 0.8, first.z]); }'
    }
  },

  // ---- grass ----
  {
    shotId: 'grass/fg-meadow-hero',
    pkg: 'grass',
    scene: 'grass/vanilla/index.html',
    url: 'grass/vanilla/index.html',
    kind: 'foreground',
    subject: 'Close meadow grass blades, winding eroded dirt/gravel path, rolling spheres, and sunlit sky',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.grass,
    setup: { waitMs: 1400, settleFrames: 12 }
  },
  {
    shotId: 'grass/fg-meadow-closeup',
    pkg: 'grass',
    scene: 'grass/vanilla/index.html',
    url: 'grass/vanilla/index.html',
    kind: 'foreground',
    subject: 'Ground-level macro view of grass blade translucency, humus thatch soil, and path shoulder',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.grass,
    setup: {
      waitMs: 1200,
      settleFrames: 12,
      evalJs:
        'const h = window.demo.env.height(0, 0); window.__DEMO_SHOT__.setCamera([0, h + 0.65, 3.2], [2.2, h + 0.28, -2.4]);'
    }
  },
  {
    shotId: 'grass/env-golden-savanna',
    pkg: 'grass',
    scene: 'grass/vanilla/index.html',
    url: 'grass/vanilla/index.html',
    kind: 'environment',
    subject: 'Golden savanna grass preset under low 10° warm sunlight showing subsurface scattering',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.grass,
    setup: {
      waitMs: 1400,
      settleFrames: 12,
      evalJs: "window.demo.grass.set({ preset: 'goldenSavanna' }); window.demo.env.setSun(10, 225);"
    }
  },
  {
    shotId: 'grass/fg-corn-overview',
    pkg: 'grass',
    scene: 'grass/vanilla/corn.html',
    url: 'grass/vanilla/corn.html?view=20&t=40',
    kind: 'foreground',
    subject: 'Row-planted farmland corn fields with mature, harvested stubble, and young growth plots',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.grass,
    setup: { waitMs: 1400, settleFrames: 12 }
  },
  {
    shotId: 'grass/fg-corn-closeup',
    pkg: 'grass',
    scene: 'grass/vanilla/corn.html',
    url: 'grass/vanilla/corn.html?view=2&t=40',
    kind: 'foreground',
    subject: 'Eye-level 1.7 m closeup inside corn rows showing stalks, leaves, ears, tassels, and soil',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.grass,
    setup: { waitMs: 1400, settleFrames: 12 }
  },
  {
    shotId: 'grass/fg-corn-tractor-track',
    pkg: 'grass',
    scene: 'grass/vanilla/corn.html',
    url: 'grass/vanilla/corn.html?view=path&t=55',
    kind: 'foreground',
    subject: 'Red cabbed tractor driving through mature cornfield leaving a flattened wheel swath',
    renderer: 'webgl',
    sourceFiles: [...PACKAGE_SOURCE_FILES.grass, 'packages/vehicles/src/meshes.ts'],
    setup: { waitMs: 1400, settleFrames: 12 }
  },

  // ---- heightfield ----
  {
    shotId: 'heightfield/env-valley-overview',
    pkg: 'heightfield',
    scene: 'heightfield/vanilla/heightfield.html',
    url: 'heightfield/vanilla/heightfield.html',
    kind: 'environment',
    subject: 'Highland ridged valley with baked heightfield contours, slope heatmap, outcrop, and stone bridge',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.heightfield,
    setup: { waitMs: 1200, settleFrames: 10 }
  },
  {
    shotId: 'heightfield/fg-stone-bridge',
    pkg: 'heightfield',
    scene: 'heightfield/vanilla/heightfield.html',
    url: 'heightfield/vanilla/heightfield.html',
    kind: 'foreground',
    subject: 'Weathered packhorse stone masonry arch bridge with voussoirs, piers, and cobbled deck',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.heightfield,
    setup: { waitMs: 1000, settleFrames: 10, camera: [-25, 11, -16], target: [-7, 4, -40] }
  },
  {
    shotId: 'heightfield/fg-rock-outcrop',
    pkg: 'heightfield',
    scene: 'heightfield/vanilla/heightfield.html',
    url: 'heightfield/vanilla/heightfield.html',
    kind: 'foreground',
    subject: 'Stratified rock outcrop mesh and talus boulders baked into heightfield grid',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.heightfield,
    setup: { waitMs: 1000, settleFrames: 10, camera: [-56, 15, 29], target: [-35, 6, 10] }
  },

  // ---- particles (WebGPU compute required) ----
  {
    shotId: 'particles/fg-bonfire-hero',
    pkg: 'particles',
    scene: 'particles/vanilla/particles.html',
    url: 'particles/vanilla/particles.html',
    kind: 'foreground',
    subject: 'Dusk bonfire with charred logs, glowing ember coals, flames, sparks, and lit volumetric smoke',
    renderer: 'webgpu',
    sourceFiles: PACKAGE_SOURCE_FILES.particles,
    setup: { waitMs: 2200, settleFrames: 16 }
  },
  {
    shotId: 'particles/fg-bonfire-embers',
    pkg: 'particles',
    scene: 'particles/vanilla/particles.html',
    url: 'particles/vanilla/particles.html',
    kind: 'foreground',
    subject: 'Macro view of bonfire stone ring, blackbody glowing charcoal bed, crossed logs, and flame root',
    renderer: 'webgpu',
    sourceFiles: PACKAGE_SOURCE_FILES.particles,
    setup: { waitMs: 1800, settleFrames: 14, camera: [2.7, 1.05, 3.0], target: [0, 0.45, 0] }
  },
  {
    shotId: 'particles/fg-mpm-jelly',
    pkg: 'particles',
    scene: 'particles/vanilla/mpm.html',
    url: 'particles/vanilla/mpm.html',
    kind: 'foreground',
    subject: 'Refractive translucent MLS-MPM soft jelly cube deforming onto procedural gravel/soil slope',
    renderer: 'webgpu',
    sourceFiles: PACKAGE_SOURCE_FILES.particles,
    setup: { waitMs: 2000, settleFrames: 14 }
  },
  {
    shotId: 'particles/fg-mpm-snow-footprints',
    pkg: 'particles',
    scene: 'particles/vanilla/mpm-snow.html',
    url: 'particles/vanilla/mpm-snow.html?scene=footprints',
    kind: 'foreground',
    subject: 'Elastoplastic MPM snow surface with crisp compressed footprints and alpine mountain backdrop',
    renderer: 'webgpu',
    sourceFiles: PACKAGE_SOURCE_FILES.particles,
    setup: { waitMs: 1200, settleFrames: 10, evalJs: 'await window.__ADVANCE_WALK__?.(3.75);' }
  },
  {
    shotId: 'particles/fg-mpm-snow-avalanche',
    pkg: 'particles',
    scene: 'particles/vanilla/mpm-snow.html',
    url: 'particles/vanilla/mpm-snow.html?scene=avalanche',
    kind: 'foreground',
    subject: 'Snowpack slab avalanche fracturing down an alpine gully with airborne spindrift powder plume',
    renderer: 'webgpu',
    sourceFiles: PACKAGE_SOURCE_FILES.particles,
    setup: { waitMs: 1200, settleFrames: 10, evalJs: 'await window.__ADVANCE_AVALANCHE__?.(1.8);' }
  },
  {
    shotId: 'particles/fg-mpm-water-waterfall',
    pkg: 'particles',
    scene: 'particles/vanilla/mpm-water.html',
    url: 'particles/vanilla/mpm-water.html?view=fall&pause=2.8',
    kind: 'foreground',
    subject: 'MPM fluid waterfall plunging over earth ledge with screen-space refraction, foam, rocks, and twigs',
    renderer: 'webgpu',
    sourceFiles: PACKAGE_SOURCE_FILES.particles,
    setup: { waitMs: 2800, settleFrames: 14 }
  },
  {
    shotId: 'particles/fg-mpm-water-rain-puddles',
    pkg: 'particles',
    scene: 'particles/vanilla/mpm-water.html',
    url: 'particles/vanilla/mpm-water.html?view=rain&soak=3',
    kind: 'foreground',
    subject: 'Raindrop splashes and rippled reflective soil puddles among mossy pebbles and fallen twigs',
    renderer: 'webgpu',
    sourceFiles: PACKAGE_SOURCE_FILES.particles,
    setup: { waitMs: 2600, settleFrames: 14 }
  },
  {
    shotId: 'particles/fg-mpm-lava-day',
    pkg: 'particles',
    scene: 'particles/vanilla/mpm-lava.html',
    url: 'particles/vanilla/mpm-lava.html?preset=pahoehoe',
    kind: 'foreground',
    subject: 'Volcanic flank basalt lava fissure with cooling ropy pahoehoe crust, blackbody cracks, and fume',
    renderer: 'webgpu',
    sourceFiles: PACKAGE_SOURCE_FILES.particles,
    setup: { waitMs: 5500, settleFrames: 14 }
  },
  {
    shotId: 'particles/fg-mpm-lava-night',
    pkg: 'particles',
    scene: 'particles/vanilla/mpm-lava.html',
    url: 'particles/vanilla/mpm-lava.html?night',
    kind: 'foreground',
    subject: 'Night lava flow illuminating volcanic fissure walls via dynamic magma point lights and sparks',
    renderer: 'webgpu',
    sourceFiles: PACKAGE_SOURCE_FILES.particles,
    setup: { waitMs: 5500, settleFrames: 14 }
  },

  // ---- props ----
  {
    shotId: 'props/fg-street-junction',
    pkg: 'props',
    scene: 'props/vanilla/props.html',
    url: 'props/vanilla/props.html',
    kind: 'foreground',
    subject: 'Decorated urban street junction with curbs, crosswalks, streetlights, signals, hydrants, and bus stop',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.props,
    setup: { waitMs: 1600, settleFrames: 12 }
  },
  {
    shotId: 'props/env-street-night-wet',
    pkg: 'props',
    scene: 'props/vanilla/props.html',
    url: 'props/vanilla/props.html',
    kind: 'environment',
    subject: 'Night rain-wet urban intersection with glowing lamp pools, traffic signals, and wet road reflections',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.props,
    setup: {
      waitMs: 1600,
      settleFrames: 12,
      evalJs: "window.go?.('street'); window.weather.night = 1; window.weather.wetness = 0.85; window.applyWeather?.();"
    }
  },
  {
    shotId: 'props/fg-props-gallery',
    pkg: 'props',
    scene: 'props/vanilla/props.html',
    url: 'props/vanilla/props.html',
    kind: 'foreground',
    subject: 'Side-by-side lineup of all 21 procedural street/countryside props plus 12 Blender GLB showcase props',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.props,
    setup: { waitMs: 1600, settleFrames: 12, evalJs: "window.go?.('gallery');" }
  },
  {
    shotId: 'props/env-rural-road',
    pkg: 'props',
    scene: 'props/vanilla/props.html',
    url: 'props/vanilla/props.html',
    kind: 'environment',
    subject: 'Rural gravel road with timber power poles, catenary wires, stone well, mailboxes, and pasture fence',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.props,
    setup: { waitMs: 1400, settleFrames: 12, evalJs: "window.go?.('rural');" }
  },
  {
    shotId: 'props/fg-power-pylons',
    pkg: 'props',
    scene: 'props/vanilla/props.html',
    url: 'props/vanilla/props.html',
    kind: 'foreground',
    subject: 'High-voltage steel lattice transmission pylons and sagging conductors spanning rolling meadow',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.props,
    setup: { waitMs: 1400, settleFrames: 12, evalJs: "window.go?.('pylons');" }
  },

  // ---- scatter & trees ----
  {
    shotId: 'scatter/env-mixed-forest',
    pkg: 'scatter',
    scene: 'scatter/vanilla/scatter.html',
    url: 'scatter/vanilla/scatter.html',
    kind: 'environment',
    subject: 'Blue-noise streamed multi-LOD mixed woodland with distant octahedral impostors over moss/litter floor',
    renderer: 'webgl',
    sourceFiles: [...PACKAGE_SOURCE_FILES.scatter, ...PACKAGE_SOURCE_FILES.trees],
    setup: { waitMs: 2200, settleFrames: 12 }
  },
  {
    shotId: 'trees/fg-forest-understory',
    pkg: 'trees',
    scene: 'scatter/vanilla/scatter.html',
    url: 'scatter/vanilla/scatter.html?cam=14,3.4,24,0,4,0',
    kind: 'foreground',
    subject:
      'Low-angle forest interior showing bark relief, branch fork geometry, ferns, shrubs, boulders, and needle litter',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.trees,
    setup: { waitMs: 2200, settleFrames: 12 }
  },
  {
    shotId: 'trees/fg-species-lineup',
    pkg: 'trees',
    scene: 'scatter/vanilla/scatter.html',
    url: 'scatter/vanilla/scatter.html?lineup',
    kind: 'foreground',
    subject: 'Complete lineup of all 29 procedural tree/plant species and 5 geological rock presets side by side',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.trees,
    setup: { waitMs: 1600, settleFrames: 10 }
  },
  {
    shotId: 'trees/fg-species-closeup',
    pkg: 'trees',
    scene: 'scatter/vanilla/scatter.html',
    url: 'scatter/vanilla/scatter.html?lineup&cam=42,8.5,30,42,6,0',
    kind: 'foreground',
    subject: 'Mid-distance inspection of procedural deciduous & conifer silhouettes, foliage alpha cards, and boulders',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.trees,
    setup: { waitMs: 1600, settleFrames: 10 }
  },

  // ---- sky ----
  {
    shotId: 'sky/env-ground-day',
    pkg: 'sky',
    scene: 'sky/vanilla/sky.html',
    url: 'sky/vanilla/sky.html',
    kind: 'environment',
    subject: 'Daytime physical Rayleigh/Mie atmosphere with volumetric clouds over coastal ocean and hills',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.sky,
    setup: { waitMs: 1600, settleFrames: 12 }
  },
  {
    shotId: 'sky/env-ground-sunset',
    pkg: 'sky',
    scene: 'sky/vanilla/sky.html',
    url: 'sky/vanilla/sky.html',
    kind: 'environment',
    subject: 'Golden-hour sunset atmospheric scattering, lit cloud bottoms, and solar ocean glint',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.sky,
    setup: {
      waitMs: 1600,
      settleFrames: 12,
      evalJs: 'window.demo.sky.setTimeOfDay(19.3); window.demo.sky.update(0);'
    }
  },
  {
    shotId: 'sky/env-ground-night',
    pkg: 'sky',
    scene: 'sky/vanilla/sky.html',
    url: 'sky/vanilla/sky.html',
    kind: 'environment',
    subject: 'Night sky showing Milky Way band, phased moon, starfield, shooting stars, and airglow horizon',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.sky,
    setup: {
      waitMs: 1600,
      settleFrames: 12,
      evalJs: 'window.demo.sky.setTimeOfDay(1.5); window.demo.sky.update(0);'
    }
  },
  {
    shotId: 'sky/env-orbit-limb',
    pkg: 'sky',
    scene: 'sky/vanilla/sky.html',
    url: 'sky/vanilla/sky.html',
    kind: 'environment',
    subject: '220 km orbital view looking across planetary curvature, luminous atmospheric limb, and shells',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.sky,
    setup: { waitMs: 1600, settleFrames: 12, evalJs: "window.demo.setView('orbit');" }
  },

  // ---- vehicles ----
  {
    shotId: 'vehicles/fg-gallery-overview',
    pkg: 'vehicles',
    scene: 'vehicles/vanilla/vehicles.html',
    url: 'vehicles/vanilla/vehicles.html',
    kind: 'foreground',
    subject: 'Studio tarmac overview displaying all 14 procedural vehicle classes at real & comparative scale',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.vehicles,
    setup: { waitMs: 1600, settleFrames: 12 }
  },
  {
    shotId: 'vehicles/fg-gallery-cars',
    pkg: 'vehicles',
    scene: 'vehicles/vanilla/vehicles.html',
    url: 'vehicles/vanilla/vehicles.html?row=cars',
    kind: 'foreground',
    subject: 'Real-scale car body variants (sedan, hatchback, coupe, wagon, SUV, van) with glass, wheels, and trim',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.vehicles,
    setup: { waitMs: 1400, settleFrames: 12 }
  },
  {
    shotId: 'vehicles/fg-gallery-trucks',
    pkg: 'vehicles',
    scene: 'vehicles/vanilla/vehicles.html',
    url: 'vehicles/vanilla/vehicles.html?row=trucks',
    kind: 'foreground',
    subject: 'Heavy trucks row including dump trucks, semi-trailers, tankers, B-double, and 3-trailer road train',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.vehicles,
    setup: { waitMs: 1400, settleFrames: 12 }
  },
  {
    shotId: 'vehicles/fg-gallery-rvs',
    pkg: 'vehicles',
    scene: 'vehicles/vanilla/vehicles.html',
    url: 'vehicles/vanilla/vehicles.html',
    kind: 'foreground',
    subject: 'Four Blender GLB recreational vehicles (sand/white motorhomes, travel trailer, Airstream caravan)',
    renderer: 'webgl',
    sourceFiles: ['scripts/blender/suburbs.py', ...PACKAGE_SOURCE_FILES.vehicles],
    setup: { waitMs: 2200, settleFrames: 12, camera: [-8, 5.2, -24], target: [0, 2, -46] }
  },
  {
    shotId: 'vehicles/env-live-town',
    pkg: 'vehicles',
    scene: 'vehicles/vanilla/vehicles.html',
    url: 'vehicles/vanilla/vehicles.html?scene',
    kind: 'environment',
    subject: 'Live coastal town scene with road traffic, rail oval, windowed city blocks, ocean, and weather',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.vehicles,
    setup: { waitMs: 1800, settleFrames: 12 }
  },
  {
    shotId: 'vehicles/fg-live-harbour-carrier',
    pkg: 'vehicles',
    scene: 'vehicles/vanilla/vehicles.html',
    url: 'vehicles/vanilla/vehicles.html?scene',
    kind: 'foreground',
    subject: 'Aircraft carrier with parked fighter jets, harbour vessels, and wake-synced ocean waves',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.vehicles,
    setup: { waitMs: 1800, settleFrames: 12, evalJs: "window.goTo?.('carrier');" }
  },

  // ---- water ----
  {
    shotId: 'water/env-coast-breeze',
    pkg: 'water',
    scene: 'water/vanilla/water.html',
    url: 'water/vanilla/water.html?preset=breeze',
    kind: 'environment',
    subject: 'Coastal bay under breeze waves showing Gerstner swells, shallow-water absorption, foam, and sailboat',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.water,
    setup: { waitMs: 1800, settleFrames: 12 }
  },
  {
    shotId: 'water/env-coast-storm',
    pkg: 'water',
    scene: 'water/vanilla/water.html',
    url: 'water/vanilla/water.html?preset=storm',
    kind: 'environment',
    subject: 'Stormy ocean state with steep whitecap breaking waves, surf spray, and dark storm cloud deck',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.water,
    setup: { waitMs: 1800, settleFrames: 12 }
  },
  {
    shotId: 'water/fg-sailboat-calm',
    pkg: 'water',
    scene: 'water/vanilla/water.html',
    url: 'water/vanilla/water.html?preset=calm',
    kind: 'foreground',
    subject: 'Glassy calm sea highlighting sailboat SSR/sky reflections and coastal shallow reef transparency',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.water,
    setup: { waitMs: 1800, settleFrames: 12 }
  },
  {
    shotId: 'water/env-plane-lakes',
    pkg: 'water',
    scene: 'water/vanilla/water.html',
    url: 'water/vanilla/water.html?surface=plane',
    kind: 'environment',
    subject: 'Flat terrain coastal watershed with drainage-basin carved rivers and highland lakes',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.water,
    setup: { waitMs: 1400, settleFrames: 12, evalJs: 'await window.runHydrology?.();' }
  },

  // ---- wave-function-collapse ----
  {
    shotId: 'wave-function-collapse/fg-socket-lshape',
    pkg: 'wave-function-collapse',
    scene: 'wave-function-collapse/vanilla/wfc.html',
    url: 'wave-function-collapse/vanilla/wfc.html?footprint=l-shape',
    kind: 'foreground',
    subject: '3D socket-WFC L-shaped building using coherent facades, pitched/mansard roofs, and GLB palette',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES['wave-function-collapse'],
    setup: { waitMs: 1400, settleFrames: 12 }
  },
  {
    shotId: 'wave-function-collapse/fg-socket-courtyard',
    pkg: 'wave-function-collapse',
    scene: 'wave-function-collapse/vanilla/wfc.html',
    url: 'wave-function-collapse/vanilla/wfc.html?footprint=courtyard&seed=11',
    kind: 'foreground',
    subject: 'Socket-WFC courtyard building testing inner-corner roof stitching and perimeter storefront coherence',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES['wave-function-collapse'],
    setup: { waitMs: 1400, settleFrames: 12 }
  },
  {
    shotId: 'wave-function-collapse/fg-socket-closeup',
    pkg: 'wave-function-collapse',
    scene: 'wave-function-collapse/vanilla/wfc.html',
    url: 'wave-function-collapse/vanilla/wfc.html?footprint=l-shape',
    kind: 'foreground',
    subject: 'Close-up on socket-WFC facade masonry, cornice seams, window frames, awnings, and ground plinths',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES['wave-function-collapse'],
    setup: { waitMs: 1400, settleFrames: 12, camera: [15, 7.5, 16], target: [0, 4.5, 0] }
  },
  {
    shotId: 'wave-function-collapse/fg-volume-courtyard',
    pkg: 'wave-function-collapse',
    scene: 'wave-function-collapse/vanilla/volume-editor.html',
    url: 'wave-function-collapse/vanilla/volume-editor.html?preset=courtyard',
    kind: 'foreground',
    subject: 'Dual-grid Volume WFC courtyard block with multi-block entrances, detail WFC facades, and roof membrane',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES['wave-function-collapse'],
    setup: { waitMs: 1400, settleFrames: 12 }
  },
  {
    shotId: 'wave-function-collapse/fg-volume-stepped',
    pkg: 'wave-function-collapse',
    scene: 'wave-function-collapse/vanilla/volume-editor.html',
    url: 'wave-function-collapse/vanilla/volume-editor.html?preset=stepped&seed=9',
    kind: 'foreground',
    subject: 'Dual-grid stepped podium-and-tower building showcasing setbacks, terraces, parapets, and variants',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES['wave-function-collapse'],
    setup: { waitMs: 1400, settleFrames: 12 }
  },
  {
    shotId: 'wave-function-collapse/fg-volume-storefront-closeup',
    pkg: 'wave-function-collapse',
    scene: 'wave-function-collapse/vanilla/volume-editor.html',
    url: 'wave-function-collapse/vanilla/volume-editor.html?preset=courtyard',
    kind: 'foreground',
    subject:
      'Close-up on dual-grid street-level storefronts, sagged striped awnings, recessed windows, and stringcourse seams',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES['wave-function-collapse'],
    setup: { waitMs: 1400, settleFrames: 12, camera: [12, 5.8, 27], target: [0, 4.5, 8] }
  },
  {
    shotId: 'wave-function-collapse/fg-volume-r3f',
    pkg: 'wave-function-collapse',
    scene: 'wave-function-collapse/react/volume-editor-r3f.html',
    url: 'wave-function-collapse/react/volume-editor-r3f.html',
    kind: 'foreground',
    subject: 'R3F Volume Editor scene with editable courtyard building plus neighboring limestone architectural block',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES['wave-function-collapse'],
    setup: { waitMs: 2000, settleFrames: 14 }
  },
  {
    shotId: 'wave-function-collapse/fg-grammar-building',
    pkg: 'wave-function-collapse',
    scene: 'wave-function-collapse/vanilla/grammar.html',
    url: 'wave-function-collapse/vanilla/grammar.html?preset=chamfered-manor',
    kind: 'foreground',
    subject: 'Grid-free Merrell graph-grammar 45°-chamfered manor building with continuous walls and tile trim',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES['wave-function-collapse'],
    setup: { waitMs: 1400, settleFrames: 12 }
  },

  // ---- weathering ----
  {
    shotId: 'weathering/env-planet-clouds',
    pkg: 'weathering',
    scene: 'weathering/vanilla/weathering.html',
    url: 'weathering/vanilla/weathering.html',
    kind: 'environment',
    subject: 'Planetary weather fronts with cloud deck, cloud shadows, atmosphere limb, and night lights',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.weathering,
    setup: { waitMs: 1800, settleFrames: 12 }
  },
  {
    shotId: 'weathering/env-plane-rain-storm',
    pkg: 'weathering',
    scene: 'weathering/vanilla/weathering.html',
    url: 'weathering/vanilla/weathering.html?surface=plane',
    kind: 'environment',
    subject: 'Flat terrain under thunderstorm front with wet reflective rock/soil, falling rain streaks, and lightning',
    renderer: 'webgpu',
    sourceFiles: PACKAGE_SOURCE_FILES.weathering,
    setup: {
      waitMs: 2400,
      settleFrames: 12,
      evalJs: 'window.weather?.set({ fronts: { coverage: 0.9 }, temperatureOffset: 0, storms: { chance: 1 } });'
    }
  },
  {
    shotId: 'weathering/fg-plane-wildfire',
    pkg: 'weathering',
    scene: 'weathering/vanilla/weathering.html',
    url: 'weathering/vanilla/weathering.html?surface=plane',
    kind: 'foreground',
    subject: 'Spreading forest wildfire showing flame/ember plumes, scorched charred trunks/soil, and smoke haze',
    renderer: 'webgpu',
    sourceFiles: PACKAGE_SOURCE_FILES.weathering,
    setup: {
      waitMs: 2600,
      settleFrames: 14,
      evalJs:
        'window.weather?.set({ fronts: { coverage: -0.9 }, temperatureOffset: 16 }); window.fire?.ignite(0, 0, 12);'
    }
  },

  // ---- worldgen ----
  {
    shotId: 'worldgen/env-world-coastal',
    pkg: 'worldgen',
    scene: 'world.html',
    url: 'world.html',
    kind: 'environment',
    subject: 'Combined world coastal overlook integrating terrain, ocean, rivers, forests, grass, fauna, and sky',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.worldgen,
    setup: { waitMs: 2200, settleFrames: 14 }
  },
  {
    shotId: 'worldgen/env-world-forest',
    pkg: 'worldgen',
    scene: 'world.html',
    url: 'world.html',
    kind: 'environment',
    subject: 'Combined world woodland vista showing biome trees, meadow undergrowth, birds, sky, and weather',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.worldgen,
    setup: { waitMs: 2000, settleFrames: 14, evalJs: "await window.setView?.('forest');" }
  },
  {
    shotId: 'worldgen/env-world-river',
    pkg: 'worldgen',
    scene: 'world.html',
    url: 'world.html',
    kind: 'environment',
    subject: 'Combined world carved river corridor with fish schools, bank vegetation, and reflective water',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.worldgen,
    setup: { waitMs: 2000, settleFrames: 14, evalJs: "await window.setView?.('river');" }
  },
  {
    shotId: 'worldgen/fg-asset-gallery',
    pkg: 'worldgen',
    scene: 'worldgen/vanilla/gallery.html',
    url: 'worldgen/vanilla/gallery.html',
    kind: 'foreground',
    subject: 'Interactive worldgen asset browser spawning props, vehicles, and Blender GLBs across coastal terrain',
    renderer: 'webgl',
    sourceFiles: PACKAGE_SOURCE_FILES.worldgen,
    setup: {
      waitMs: 1800,
      settleFrames: 12,
      evalJs: "document.getElementById('scatter')?.click();"
    }
  }
]

/** Normalize an arbitrary demo URL or relative path into `<demo-page>[?<query>]` relative to `example/`. */
export function normalizeDemoHref(input) {
  const raw = String(input ?? '').trim()
  if (!raw) return ''
  let pathAndQuery = raw
  if (/^https?:\/\//i.test(raw)) {
    const u = new URL(raw)
    pathAndQuery = `${u.pathname}${u.search}${u.hash}`
  }
  pathAndQuery = pathAndQuery.replace(/^\/+/, '')
  const demoIdx = pathAndQuery.indexOf('demo/')
  if (demoIdx === 0 || (demoIdx > 0 && pathAndQuery[demoIdx - 1] === '/')) {
    pathAndQuery = pathAndQuery.slice(demoIdx + 'demo/'.length)
  }
  if (pathAndQuery.startsWith('example/')) pathAndQuery = pathAndQuery.slice('example/'.length)
  const [pagePart, rest = ''] = pathAndQuery.split(/(?=[?#])/)
  const cleanPage = REDIRECT_PAGES[pagePart] ?? pagePart
  // Support old flat filenames such as `city.html` or `volume-editor.html`
  const pageMatch =
    DEMO_PAGES.find((d) => d.page === cleanPage) ?? DEMO_PAGES.find((d) => d.page.split('/').pop() === cleanPage)
  if (!pageMatch) return `${cleanPage}${rest}`
  return `${pageMatch.page}${rest}`
}

/**
 * Resolve either a package name (`city`, `threejs-city`, `wave-function-collapse`, `all`) OR any demo URL
 * belonging to a package in this repo into the owning package and matching capture shot definitions.
 */
export function resolveTarget(input) {
  const raw = String(input ?? '').trim()
  if (!raw || raw.toLowerCase() === 'all') {
    return { matchedBy: 'all', pkg: 'all', shots: SHOT_CATALOG }
  }

  // 1. Check package name match (`city`, `threejs-city`, `wfc`)
  const normalizedPkg = raw
    .toLowerCase()
    .replace(/^threejs-/, '')
    .replace(/^packages\//, '')
    .replace(/\/$/, '')
  const aliasMap = { wfc: 'wave-function-collapse' }
  const pkgCandidate = aliasMap[normalizedPkg] ?? normalizedPkg
  if (PACKAGES.includes(pkgCandidate) && !raw.includes('.html')) {
    const shots = SHOT_CATALOG.filter((s) => s.pkg === pkgCandidate)
    return { matchedBy: 'package', pkg: pkgCandidate, shots }
  }

  // 2. Check demo URL / path match
  const href = normalizeDemoHref(raw)
  const [pageOnly, queryAndHash = ''] = href.split(/(?=[?#])/)
  const demo = DEMO_PAGES.find((d) => d.page === pageOnly)
  if (!demo) {
    throw new Error(
      `Unknown target "${raw}". Pass one of [${PACKAGES.join(', ')}], "all", or a valid demo HTML path/URL.`
    )
  }

  // Exact URL match in catalog (if caller passed specific query/hash)
  if (queryAndHash) {
    const exact = SHOT_CATALOG.filter((s) => s.url === href)
    if (exact.length > 0) {
      return { matchedBy: 'url', pkg: demo.pkg, page: demo.page, shots: exact }
    }
    const slugBase =
      pageOnly
        .replace(/\.html$/, '')
        .split('/')
        .pop() ?? demo.scene
    const slugQuery = queryAndHash
      .replace(/[^a-z0-9]+/gi, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48)
    const adHocShot = {
      shotId: `${demo.pkg}/url-${slugBase}${slugQuery ? `-${slugQuery}` : ''}`,
      pkg: demo.pkg,
      scene: demo.page,
      url: href,
      kind: 'foreground',
      subject: `Custom target URL ${href} (${demo.pkg} ${demo.variant} demo)`,
      renderer: demo.pkg === 'particles' ? 'webgpu' : 'webgl',
      sourceFiles: PACKAGE_SOURCE_FILES[demo.pkg] ?? [`example/${demo.page}`],
      setup: { waitMs: 1800, settleFrames: 12 }
    }
    return { matchedBy: 'url', pkg: demo.pkg, page: demo.page, shots: [adHocShot] }
  }

  // Base HTML URL passed without query string -> return all catalog shots for that page (or synthesize one for R3F twins)
  const matchingScene = SHOT_CATALOG.filter((s) => s.scene === demo.page)
  if (matchingScene.length > 0) {
    return { matchedBy: 'url', pkg: demo.pkg, page: demo.page, shots: matchingScene }
  }
  const r3fTwin = SHOT_CATALOG.filter((s) => s.pkg === demo.pkg && s.scene.includes(`/${demo.scene}.html`))
  return {
    matchedBy: 'url',
    pkg: demo.pkg,
    page: demo.page,
    shots: [
      {
        shotId: `${demo.pkg}/url-${demo.variant}-${demo.scene}`,
        pkg: demo.pkg,
        scene: demo.page,
        url: demo.page,
        kind: r3fTwin[0]?.kind ?? 'foreground',
        subject: `${demo.pkg} (${demo.variant}) ${demo.scene} scene`,
        renderer: demo.pkg === 'particles' ? 'webgpu' : 'webgl',
        sourceFiles: PACKAGE_SOURCE_FILES[demo.pkg] ?? [`example/${demo.page}`],
        setup: { waitMs: 2000, settleFrames: 14 }
      }
    ]
  }
}
