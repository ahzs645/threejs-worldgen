import { PerspectiveCamera, Scene } from 'three/webgpu'
import { DEFAULT_TERRAIN } from 'threejs-biomes'
import { DEFAULT_BIRD_FLOCKS, DEFAULT_FISH_SCHOOLS } from 'threejs-fauna'
import { Grass } from 'threejs-grass'
import { Scatter } from 'threejs-scatter'
import { DEFAULT_SKY } from 'threejs-sky'
import { DEFAULT_OCEAN, DEFAULT_RIVERS } from 'threejs-water'
import {
  DEFAULT_LIGHTNING,
  DEFAULT_PRECIPITATION,
  DEFAULT_STATE_LOOK,
  DEFAULT_WEATHER,
  DEFAULT_WEATHER_CLOUDS
} from 'threejs-weathering'
import type { PanelSpec } from '../../shared/panel'

// Panel manifest of the combined world demo (world.ts and world-r3f.tsx); checked by scripts/options-coverage.mjs.
// The panel edits scalars only (no `arrays`), so tuples and colour lists are listed here; their own sandboxes edit them.
const tuple = 'a tuple: this panel edits scalars only (its package sandbox edits it)'
const tuples = (...paths: string[]) => Object.fromEntries(paths.map((p) => [p, tuple]))
const fauna = {
  origin: 'floating origin, set by the demo',
  predators: 'objects the animals flee from, not JSON',
  species: 'the species list the demo picks for the biome'
}

const voxel: Record<string, [number, number, number]> = { voxel: [0, 1, 0.01], voxelSize: [0.25, 8, 0.25] }

export const panels: PanelSpec = {
  'threejs-biomes': {
    WorldTerrain: {
      defaults: DEFAULT_TERRAIN,
      skip: {
        origin: 'floating origin, moved by the demo every frame',
        jobsPerWorker: 'worker pool tuning, fixed at creation',
        keepAlive: 'worker pool tuning, fixed at creation',
        ...tuples('canopy.levels')
      },
      choices: { debug: ['none', 'biomes', 'lod', 'splat'] },
      ranges: {
        resolution: [9, 65, 8],
        lodFactor: [0.5, 6, 0.1],
        minChunkSize: [0.5, 64, 0.5],
        viewDistance: [2000, 48_000, 500],
        buildBudget: [1, 24, 1],
        ...voxel
      }
    }
  },
  'threejs-sky': {
    Sky: {
      defaults: DEFAULT_SKY,
      skip: {
        system: 'the solar system: a nested object tree the sky demo edits',
        frame: 'observer frame, set by the demo',
        clouds: 'clouds come from threejs-weathering here (WeatherClouds)',
        shells: 'cloud shells, owned by WeatherClouds',
        'shootingStars.radiant': 'null (random radiants); a direction when set',
        ...tuples(
          'observer.planetCenter',
          'atmosphere.rayleigh',
          'atmosphere.ozone',
          'atmosphere.airglow',
          'atmosphere.airglowBandColor',
          'stars.milkyWay.pole',
          'stars.milkyWay.center',
          'shootingStars.duration',
          'shootingStars.length',
          'lighting.nightAmbientColors',
          'lighting.twilight',
          'lighting.exposureRange',
          'nightLights.twilight',
          'nightLights.resolution'
        )
      },
      ranges: {
        exposureKey: [0.1, 1, 0.01],
        fogDensity: [0, 0.002, 0.00002],
        environmentIntensity: [0, 1.5, 0.02],
        sunIntensity: [0.5, 10, 0.1]
      }
    }
  },
  'threejs-weathering': {
    Weather: {
      defaults: DEFAULT_WEATHER,
      skip: { seed: 'the world seed (showcase folder)', direction: 'prevailing wind, a vector' },
      ranges: { coverage: [-1, 1, 0.01], temperatureOffset: [-30, 30, 0.5], chance: [0, 1, 0.01] }
    },
    WeatherClouds: {
      defaults: DEFAULT_WEATHER_CLOUDS,
      skip: {
        surface: 'follows the view (plane or sphere)',
        radius: 'the planet radius, read from the world',
        mapWidth: 'cloud map size, fixed at creation',
        mapHeight: 'cloud map size, fixed at creation'
      }
    },
    Precipitation: {
      defaults: DEFAULT_PRECIPITATION,
      skip: { override: 'driven by the weather preset', seed: 'the world seed (showcase folder)' }
    },
    Lightning: { defaults: DEFAULT_LIGHTNING },
    StateLook: { defaults: DEFAULT_STATE_LOOK }
  },
  'threejs-water': {
    Ocean: {
      defaults: DEFAULT_OCEAN,
      skip: {
        origin: 'floating origin, moved by the demo',
        sun: "the scene's DirectionalLight (an Object input)",
        environment: 'a texture (an Object input)',
        seaLevel: 'read from the world',
        radius: 'read from the world',
        ...tuples('absorption', 'waves.wavelength', 'waves.direction')
      },
      ranges: { whitecaps: [0, 1, 0.01], roughness: [0.01, 0.6, 0.01], foam: [0, 2, 0.05], ...voxel }
    },
    Rivers: {
      defaults: DEFAULT_RIVERS,
      skip: {
        origin: 'floating origin, moved by the demo',
        sun: "the scene's DirectionalLight (an Object input)",
        environment: 'a texture (an Object input)',
        ...tuples('absorption')
      },
      ranges: { maxDistance: [400, 5000, 100], rapids: [0.5, 6, 0.1], flowSpeed: [0.2, 4, 0.05], ...voxel }
    }
  },
  'threejs-grass': {
    Grass: {
      // Grass doesn't export its defaults as one object: build one (Node-safe, no renderer) for the check.
      defaults: () => new Grass({ camera: new PerspectiveCamera(), terrain: () => 0 }).settings,
      skip: {
        grassMap: 'a GrassMap texture (an Object input)',
        interactors: 'objects that push the grass, not JSON',
        lods: 'LOD table, picked by the detail tier',
        sun: "the scene's DirectionalLight (an Object input)",
        densityFn: 'a function: biome density, set by the demo',
        sampleColor: 'a function: biome tint, set by the demo',
        frame: 'tangent frame, set by the demo',
        origin: 'floating origin, moved by the demo',
        ...tuples('wind.direction')
      },
      ranges: {
        maxDistance: [30, 300, 10],
        bladeHeight: [0.05, 2, 0.01],
        density: [10, 150, 1],
        interactionStrength: [0, 3, 0.1]
      }
    }
  },
  'threejs-scatter': {
    Scatter: {
      // Scatter doesn't export its defaults as one object; `layers` is the demo's forest, built from the biome.
      defaults: () => {
        const { layers: _layers, ...settings } = new Scatter({
          camera: new PerspectiveCamera(),
          scene: new Scene(),
          terrain: () => 0
        }).settings
        return settings
      },
      skip: {
        seed: 'the world seed (showcase folder)',
        frame: 'tangent frame, set by the demo',
        origin: 'floating origin, moved by the demo',
        ...tuples('tileReach')
      },
      ranges: { maxDistance: [200, 2000, 20], tileSize: [24, 192, 8], buildBudget: [1, 16, 0.5], ...voxel }
    }
  },
  'threejs-fauna': {
    FishSchools: { defaults: DEFAULT_FISH_SCHOOLS, skip: fauna },
    BirdFlocks: { defaults: DEFAULT_BIRD_FLOCKS, skip: fauna }
  }
}

/** The classes world-r3f.tsx shows (with `useSpec`, from this manifest); checked the same way. */
export const r3f = {
  'worldgen/react/world-r3f.tsx': [
    'WorldTerrain',
    'Sky',
    'Weather',
    'WeatherClouds',
    'Precipitation',
    'Lightning',
    'StateLook',
    'Ocean',
    'Rivers',
    'Grass',
    'Scatter',
    'FishSchools',
    'BirdFlocks'
  ]
}
