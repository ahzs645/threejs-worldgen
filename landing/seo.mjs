// Shared <head> SEO tags for every page on the site: the landing pages (landing/build.mjs), the built demo pages
// (post-processed by landing/build.mjs) and the TypeDoc pages (scripts/typedoc-seo.mjs).
export const SITE = 'https://askalice.github.io/threejs-worldgen/'
export const GITHUB = 'https://github.com/AskAlice/threejs-worldgen'
export const SITE_NAME = 'threejs-worldgen'
export const OG = { width: 1200, height: 630 } // every card in landing/media/og/ (see landing/og.mjs)

// Package order on the homepage (landing/build.mjs) and in the README cards (landing/readme-cards.mjs) follows the
// pipeline: ground, then what grows on it, then people, then the sky. threejs-heightfield sits under all of them and
// threejs-worldgen composes them.
export const ORDER = [
  'heightfield',
  'biomes',
  'water',
  'scatter',
  'trees',
  'grass',
  'city',
  'wave-function-collapse',
  'props',
  'vehicles',
  'fauna',
  'ragdoll',
  'character',
  'crowd',
  'weathering',
  'sky',
  'worldgen'
]

// Search titles and descriptions for the built demo pages (post-processed by landing/build.mjs): file -> [package short,
// title, description]. The short also places a demo in the docs map (landing/readme-cards.mjs) when no lander lists it.
export const DEMOS = {
  'demos.html': [
    null,
    'Live demos · threejs-worldgen procedural worlds for three.js',
    'Every threejs-worldgen live demo in one place: WebGPU sandboxes for procedural terrain, biomes, water, forests, grass, cities, traffic, wildlife, weather and sky.'
  ],
  'viewer.html': [
    null,
    'Demo viewer with source · threejs-worldgen',
    'Run any threejs-worldgen demo in three.js or React Three Fiber beside its source: a file tree of the demo and package code, with ctrl+click go-to-definition.'
  ],
  // The old flat grass URL, now a redirect stub to the grass demo (kept so published links keep working).
  'index.html': [
    null,
    'threejs-grass demo · moved',
    'This demo moved to the grass demo page. Follow the redirect to the threejs-grass WebGPU grass sandbox.'
  ],
  'grass/vanilla/index.html': [
    'grass',
    'threejs-grass demo · Infinite WebGPU grass for three.js',
    'Live three.js WebGPU demo of threejs-grass: infinite, terrain-aware grass with wind, interaction, 12 presets, LOD tiles and a terrain painter.'
  ],
  'grass/react/r3f.html': [
    'grass',
    'threejs-grass React Three Fiber demo · WebGPU grass in R3F',
    'The threejs-grass <Grass /> component in React Three Fiber: infinite WebGPU grass on procedural terrain with wind, presets and a live control panel.'
  ],
  'grass/vanilla/corn.html': [
    'grass',
    'threejs-grass corn demo · Row-planted cornfields a tractor drives through',
    'Live WebGPU sandbox for threejs-grass corn: row-planted fields with growth stages, tassels and ears, harvested stubble, a far-field canopy, and a tractor flattening a track through the stalks.'
  ],
  'grass/react/corn-r3f.html': [
    'grass',
    'threejs-grass corn React Three Fiber demo · The <Corn /> component',
    'The threejs-grass <Corn /> component in React Three Fiber: row-planted WebGPU cornfields with growth stages and stubble, flattened by a tractor driving through them.'
  ],
  'biomes/vanilla/terrain.html': [
    'biomes',
    'threejs-biomes demo · Procedural terrain, biomes and planets in three.js',
    'Live WebGPU sandbox for threejs-biomes: seeded climate, 20 blended biomes, mountains and rivers, and streaming LOD terrain from the ground to a planet.'
  ],
  'scatter/vanilla/scatter.html': [
    'scatter',
    'Procedural forest demo · threejs-scatter and threejs-trees for three.js',
    'Stream a procedural forest over terrain in three.js: blue-noise placement of trees, rocks and plants with LODs and impostors, and 29 tree species.'
  ],
  'water/vanilla/water.html': [
    'water',
    'threejs-water demo · Oceans, lakes and rivers in three.js WebGPU',
    'Live WebGPU sandbox for threejs-water: ocean waves, foam and shallows, lakes and carved rivers with drainage-basin hydrology on procedural terrain.'
  ],
  'city/vanilla/city.html': [
    'city',
    'threejs-city demo · Procedural cities and road networks in three.js',
    'Live sandbox for threejs-city: procedural settlements with road networks, blocks, lots and buildings that flatten the terrain beneath them.'
  ],
  'city/vanilla/gd-building.html': [
    'city',
    'threejs-city gradient-descent building demo · Parametric architecture in three.js',
    'Live sandbox for threejs-city procedural gradient-descent buildings with sky IBL, soft shadows, GTAO and material palettes.'
  ],
  'city/react/gd-building-r3f.html': [
    'city',
    'threejs-city gradient-descent building React Three Fiber demo',
    'The threejs-city gradient-descent building showcase in React Three Fiber with interactive controls, soft shadows, sky IBL and GTAO.'
  ],
  'population.html': [
    'city',
    'threejs-city · settlement planner (now part of the city demo)',
    'The settlement planner moved into the threejs-city city demo, which shows its H3 population map beside the city. This page redirects there.'
  ],
  'props/vanilla/props.html': [
    'props',
    'threejs-props demo · Procedural street and countryside props for three.js',
    'Live sandbox for threejs-props: procedural street lights, traffic lights, power lines, fences, signs and mailboxes placed along generated roads.'
  ],
  'vehicles/vanilla/vehicles.html': [
    'vehicles',
    'threejs-vehicles demo · Procedural traffic, trains and boats in three.js',
    'Live sandbox for threejs-vehicles: procedural animated cars, bicycles, trains, boats and aircraft on generated road, rail and water networks.'
  ],
  'fauna/vanilla/fauna.html': [
    'fauna',
    'threejs-fauna demo · Procedural fish schools and bird flocks in three.js',
    'Live sandbox for threejs-fauna: procedural fish schools, bird flocks and wildlife that live in the biomes and waters that suit them.'
  ],
  'weathering/vanilla/weathering.html': [
    'weathering',
    'threejs-weathering demo · Rain, snow, lightning and wildfire in three.js',
    'Live WebGPU sandbox for threejs-weathering: rain, snow, wind and lightning, wildfires that spread and regrow, and wet, snowy and burnt materials.'
  ],
  'world.html': [
    'worldgen',
    'Combined world demo · threejs-worldgen procedural world in three.js',
    'Every threejs-worldgen package in one WebGPU scene: procedural terrain and biomes, water, forests, grass, cities, traffic, wildlife, weather and sky.'
  ],
  'worldgen/vanilla/gallery.html': [
    'worldgen',
    'Asset gallery · threejs-worldgen procedural assets for three.js',
    'Browse the procedural assets of threejs-worldgen side by side: trees, plants, rocks, buildings, props, vehicles and animals, generated in three.js.'
  ],
  'ragdoll/vanilla/rooftop.html': [
    'ragdoll',
    'Rooftop evacuation · threejs-ragdoll',
    'Follow a courier and crowd up a skyscraper stairwell. Inspect foot planting, animated poses and the ragdoll response to a swinging wrecking ball.'
  ],
  'ragdoll/vanilla/ragdoll.html': [
    'ragdoll',
    'threejs-ragdoll demo · Powered ragdolls with joint limits for three.js',
    'Live sandbox for threejs-ragdoll: a humanoid ragdoll falls and settles on terrain, with anatomical joint limits and motors whose strength you tune live.'
  ],
  'character/vanilla/character.html': [
    'character',
    'threejs-character demo · Animation states, triggers and ragdoll blending for three.js',
    'Live sandbox for threejs-character: a character runs a blend tree of idle, walk and run, gets knocked into a powered ragdoll by thrown balls, and gets up again.'
  ],
  'crowd/vanilla/crowd.html': [
    'crowd',
    'threejs-crowd demo · Crowds of animated agents with ORCA avoidance for three.js',
    'Live sandbox for threejs-crowd: 120 animated agents steer around each other and the props, and a ball knocks them into writhing ragdolls that get up again.'
  ],
  'particles/vanilla/particles.html': [
    'particles',
    'threejs-particles demo · GPU particle systems for three.js WebGPU',
    'Live sandbox for threejs-particles: compute-shader particle pools with seeded emitters, forces and lifetime curves, plus lit smoke, flames and sparks.'
  ],
  'particles/vanilla/mpm.html': [
    'particles',
    'threejs-particles MPM sandbox · Real-time material point method on WebGPU',
    'Live sandbox for the threejs-particles MLS-MPM solver: a soft block dropped onto procedural terrain, simulated entirely in WebGPU compute with terrain collision and pluggable materials.'
  ],
  'particles/vanilla/mpm-snow.html': [
    'particles',
    'threejs-particles MPM snow sandbox · Footprints and avalanches on WebGPU',
    'Live sandbox for the threejs-particles MPM snow model: boots and wheels pressing tracks into fresh powder, and a slab avalanche breaking away down a gully, simulated in WebGPU compute.'
  ],
  'particles/vanilla/mpm-water.html': [
    'particles',
    'threejs-particles MPM water sandbox · Dam break, waterfall and rain on WebGPU',
    'Live sandbox for the threejs-particles MPM fluid: a dam break, a stream falling into a plunge pool and rain filling puddles on terrain, drawn as a screen-space water surface.'
  ],
  'particles/vanilla/mpm-lava.html': [
    'particles',
    'threejs-particles MPM lava sandbox · Cooling, crusting lava flows on WebGPU',
    'Live sandbox for the threejs-particles MPM lava: basalt pouring down a volcano flank, cooling, thickening and crusting over, glowing by blackbody colour from its temperature.'
  ],
  'heightfield/vanilla/heightfield.html': [
    'heightfield',
    'threejs-heightfield sandbox · Height lookup, slope and ray-marching',
    'Live WebGPU sandbox for threejs-heightfield: a height function and meshes baked into heightfields, sampled on a grid coloured by slope, with ray-marching under the pointer.'
  ],
  'heightfield/react/heightfield-r3f.html': [
    'heightfield',
    'threejs-heightfield React Three Fiber sandbox · useHeightSampler in R3F',
    'The threejs-heightfield sandbox in React Three Fiber: bake any mesh into a fast height, slope and ray-march lookup with the useHeightSampler hook.'
  ],
  'ragdoll/react/ragdoll-r3f.html': [
    'ragdoll',
    'threejs-ragdoll React Three Fiber demo · Powered ragdolls in R3F',
    'The threejs-ragdoll <Ragdoll> component in React Three Fiber: a humanoid ragdoll with joint limits and motors falling onto terrain, with live controls.'
  ],
  'character/react/character-r3f.html': [
    'character',
    'threejs-character React Three Fiber demo · Character states and triggers in R3F',
    'The threejs-character <Character> component in React Three Fiber: a state machine, JSON triggers and ragdoll get-up blending, with live controls.'
  ],
  'crowd/react/crowd-r3f.html': [
    'crowd',
    'threejs-crowd React Three Fiber demo · Agent crowds in R3F',
    'The threejs-crowd <Crowd> component in React Three Fiber: seeded agents, ORCA avoidance, a ragdoll cap and instanced drawing, with live controls.'
  ],
  'particles/react/particles-r3f.html': [
    'particles',
    'threejs-particles React Three Fiber demo · GPU particles in R3F',
    'The threejs-particles components in React Three Fiber: compute-shader particle pools with seeded emitters, forces and lifetime curves, plus lit smoke, flames and sparks.'
  ],
  'particles/react/mpm-r3f.html': [
    'particles',
    'threejs-particles MPM React Three Fiber sandbox · The <MPM> solver in R3F',
    'The threejs-particles <MPM> component in React Three Fiber: a real-time material point method solver on WebGPU compute, with terrain collision.'
  ],
  'particles/react/mpm-snow-r3f.html': [
    'particles',
    'threejs-particles MPM snow in React Three Fiber · Footprints and avalanches',
    'Snow footprints and a slab avalanche in React Three Fiber, using the threejs-particles <MPM> and <MPMSnowSurface> components on WebGPU compute.'
  ],
  'particles/react/mpm-water-r3f.html': [
    'particles',
    'threejs-particles MPM water in React Three Fiber · Rain, puddles and waterfalls',
    'Rain splashes, puddles, a waterfall and a dam break in React Three Fiber, using the threejs-particles <MPM> and <FluidSurface> components on WebGPU.'
  ],
  'particles/react/mpm-lava-r3f.html': [
    'particles',
    'threejs-particles MPM lava in React Three Fiber · Cooling, crusting lava flows',
    'A lava flow cooling and crusting over on a volcano flank in React Three Fiber, using the threejs-particles <MPM> and <MPMLava> components on WebGPU.'
  ],
  'city/react/city-r3f.html': [
    'city',
    'threejs-city React Three Fiber demo · Procedural cities in R3F',
    'The threejs-city <City> component in React Three Fiber: a procedural settlement on a threejs-biomes world, with every option as a live leva control.'
  ],
  'props/react/props-r3f.html': [
    'props',
    'threejs-props React Three Fiber demo · Street and road props in R3F',
    'The threejs-props <Props> and <RoadPath> components in React Three Fiber: instanced street lights, fences, signs and power lines along roads, with live controls.'
  ],
  'vehicles/react/vehicles-r3f.html': [
    'vehicles',
    'threejs-vehicles React Three Fiber demo · Procedural traffic in R3F',
    'The threejs-vehicles <Vehicle> and <Fleet> components in React Three Fiber: a gallery of every vehicle type and live traffic on a street grid, with planes overhead.'
  ],
  'population-r3f.html': [
    'city',
    'threejs-city · settlement planner R3F (now part of the city demo)',
    'The settlement planner moved into the threejs-city React Three Fiber city demo, which shows its H3 population map beside the city. This page redirects there.'
  ],
  'fauna/react/fauna-r3f.html': [
    'fauna',
    'threejs-fauna React Three Fiber demo · Fish schools and bird flocks in R3F',
    'The threejs-fauna <Fish> and <Fauna> components in React Three Fiber: all 12 fish species side by side, then fish schools and bird flocks at a river mouth.'
  ],
  'sky/vanilla/sky.html': [
    'sky',
    'threejs-sky demo · Day/night cycle, clouds and stars in three.js',
    'Live sandbox for threejs-sky: a day/night cycle with sun and moon phases, clouds, the Milky Way, shooting stars and a Keplerian solar system.'
  ],
  'wave-function-collapse/vanilla/wfc.html': [
    'wave-function-collapse',
    'threejs-wave-function-collapse demo · 3D socket-based WFC buildings in three.js',
    'Live sandbox for threejs-wave-function-collapse: seeded 3D tile-based Wave Function Collapse building synthesis with socket matching, footprint masks and instanced meshes.'
  ],
  'wave-function-collapse/react/wfc-r3f.html': [
    'wave-function-collapse',
    'threejs-wave-function-collapse React Three Fiber demo · <WFCBuilding /> in R3F',
    'The threejs-wave-function-collapse <WFCBuilding /> component in React Three Fiber: seeded 3D Wave Function Collapse synthesis with live controls.'
  ],
  'wave-function-collapse/vanilla/volume-editor.html': [
    'wave-function-collapse',
    'threejs-wave-function-collapse volume editor · Dual-grid 3D WFC building sculptor',
    'Interactive dual-grid VolumeGrid -> ConfigurationLayer -> detail WFC editor with incremental < 2 ms solves, multi-blocks, KHR_materials_variants and greedy colliders.'
  ],
  'wave-function-collapse/react/volume-editor-r3f.html': [
    'wave-function-collapse',
    'threejs-wave-function-collapse React Three Fiber volume editor · <Volume /> & <WFCBuilding />',
    'Declarative CSG <Volume>, <Fill>, <Carve>, <ConfigSet>, <WFCBuilding> and <BuildingColliders> in React Three Fiber with worker WFC solves and pointer picking.'
  ],
  'wave-function-collapse/vanilla/grammar.html': [
    'wave-function-collapse',
    'threejs-wave-function-collapse graph grammar · Grid-free Merrell procedural buildings',
    'Example-based grid-free Merrell graph grammar synthesis in three.js: half-edge rule extraction, null-space constraint solver, angled walls and 3D building extrusion.'
  ],
  'biomes/react/terrain-r3f.html': [
    'biomes',
    'threejs-biomes React Three Fiber demo · Procedural terrain and planets in R3F',
    'The threejs-biomes <WorldTerrain> component in React Three Fiber: seeded climate, blended biomes, rivers and streaming LOD terrain from the ground to a planet.'
  ],
  'scatter/react/scatter-r3f.html': [
    'scatter',
    'Procedural forest React Three Fiber demo · threejs-scatter and threejs-trees',
    'Stream a procedural forest over terrain in React Three Fiber: blue-noise placement of trees, rocks and plants with LODs, impostors and a live control panel.'
  ],
  'sky/react/sky-r3f.html': [
    'sky',
    'threejs-sky React Three Fiber demo · Physical sky, clouds and solar system in R3F',
    'The threejs-sky <Sky>, <SolarSystem> and <Stars> components in React Three Fiber: atmosphere and clouds from the ground to orbit, with a time-of-day slider.'
  ],
  'water/react/water-r3f.html': [
    'water',
    'threejs-water React Three Fiber demo · Ocean, rivers and lakes in R3F',
    'The threejs-water <Ocean>, <Rivers> and <Lakes> components in React Three Fiber: waves, weather presets and hydrology on a procedural coast.'
  ],
  'weathering/react/weathering-r3f.html': [
    'weathering',
    'threejs-weathering React Three Fiber demo · Rain, snow, lightning and wildfire in R3F',
    'The threejs-weathering components in React Three Fiber: rain, snow, lightning and spreading wildfire over a procedural planet, with weather presets.'
  ],
  'wave-function-collapse/react/grammar-r3f.html': [
    'wave-function-collapse',
    'threejs-wave-function-collapse graph grammar React Three Fiber demo',
    'Grid-free graph grammar buildings in React Three Fiber: example-based procedural architecture with chamfered and hexagonal plans, morphing and live presets.'
  ],
  'worldgen/react/world-r3f.html': [
    'worldgen',
    'threejs-worldgen React Three Fiber demo · A whole procedural world in R3F',
    'Every threejs-worldgen package in one React Three Fiber world on one seed: terrain, water, forests, grass, wildlife, weather and sky, from the ground to orbit.'
  ],
  'worldgen/react/gallery-r3f.html': [
    'worldgen',
    'threejs-worldgen asset gallery React Three Fiber demo',
    'Browse, place and tune every threejs-worldgen asset in React Three Fiber: a searchable registry of procedural props, plants and buildings on live terrain.'
  ]
}

/** Alt text for a lander image that is either the hero (`hero.alt`) or the thumbnail (`thumbAlt`); undefined if unset. */
export const imgAlt = (p, img) => (img === p.hero?.img ? p.hero.alt : p.thumbAlt)

export const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
export const plain = (html) =>
  String(html)
    .replace(/<[^>]*>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')

/** Canonical, robots, Open Graph and Twitter tags. `url` and `image` are absolute; `themeColor` is optional. */
export function seoTags({ title, description, url, image, imageAlt, type = 'website', themeColor }) {
  const m = (attr, k, v) => `<meta ${attr}="${k}" content="${esc(v)}" />`
  return [
    m('name', 'description', description),
    `<link rel="canonical" href="${esc(url)}" />`,
    m('name', 'robots', 'index, follow, max-image-preview:large'),
    themeColor && m('name', 'theme-color', themeColor),
    m('property', 'og:type', type),
    m('property', 'og:site_name', SITE_NAME),
    m('property', 'og:locale', 'en_US'),
    m('property', 'og:title', title),
    m('property', 'og:description', description),
    m('property', 'og:url', url),
    m('property', 'og:image', image),
    m('property', 'og:image:width', OG.width),
    m('property', 'og:image:height', OG.height),
    m('property', 'og:image:alt', imageAlt),
    m('name', 'twitter:card', 'summary_large_image'),
    m('name', 'twitter:title', title),
    m('name', 'twitter:description', description),
    m('name', 'twitter:image', image),
    m('name', 'twitter:image:alt', imageAlt)
  ]
    .filter(Boolean)
    .join('\n  ')
}

/** A JSON-LD <script>; `<` is escaped so text can never close the tag. */
export const jsonLd = (data) =>
  `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...data }).replace(/</g, '\\u003c')}</script>`
