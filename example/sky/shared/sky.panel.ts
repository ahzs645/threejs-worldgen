import { DEFAULT_SKY, DEFAULT_SOLAR_SYSTEM } from 'threejs-sky'
import type { PanelSpec } from '../../shared/panel'

// Panel manifest of the sky sandboxes (sky.ts and sky-r3f.tsx); checked by scripts/options-coverage.mjs. Every Sky and
// SolarSystem option, grouped by package then class; the sandboxes start them at the demo's settings (sky-scene.ts).
// Vectors, ranges and colour pairs: the panel edits scalars only.
const ARRAY = 'an array (vector, range or list): the panel edits scalars'

export const panels: PanelSpec = {
  'threejs-sky': {
    Sky: {
      defaults: DEFAULT_SKY,
      skip: {
        system: 'the star system: the World sets the home planet',
        frame: 'observer frame, set by the World',
        'observer.planetCenter': ARRAY,
        'atmosphere.rayleigh': ARRAY,
        'atmosphere.ozone': ARRAY,
        'atmosphere.airglow': ARRAY,
        'atmosphere.airglowBandColor': ARRAY,
        'stars.milkyWay.pole': ARRAY,
        'stars.milkyWay.center': ARRAY,
        'shootingStars.radiant': ARRAY,
        'shootingStars.duration': ARRAY,
        'shootingStars.length': ARRAY,
        'lighting.nightAmbientColors': ARRAY,
        'lighting.twilight': ARRAY,
        'lighting.exposureRange': ARRAY,
        'clouds.cumulus.altitude': ARRAY,
        'clouds.cumulus.size': ARRAY,
        'clouds.stratus.altitude': ARRAY,
        'clouds.stratus.size': ARRAY,
        'clouds.cirrus.altitude': ARRAY,
        'clouds.cirrus.size': ARRAY,
        'clouds.wind': ARRAY,
        'nightLights.twilight': ARRAY,
        'nightLights.resolution': ARRAY,
        'shells.shells': ARRAY
      },
      ranges: {
        seed: [1, 100, 1],
        latitude: [-89, 89, 0.5],
        longitude: [-180, 180, 0.5],
        timeScale: [0, 100_000, 1],
        dayLength: [0, 3600, 10],
        maxStep: [0, 1, 0.01],
        height: [10_000, 300_000, 1000],
        rayleighScaleHeight: [1000, 30_000, 100],
        mieScaleHeight: [200, 5000, 50],
        mie: [0, 4e-5, 1e-7],
        mieAbsorption: [0, 4e-6, 1e-8],
        mieG: [0, 0.99, 0.01],
        ozoneCenter: [0, 60_000, 500],
        ozoneWidth: [1000, 40_000, 500],
        density: [0, 4, 0.01],
        sunIntensity: [0, 60, 0.1],
        airglowBand: [0, 5, 0.05],
        steps: [1, 64, 1],
        lightSteps: [1, 16, 1],
        discIntensity: [0, 200, 1],
        discScale: [0.2, 20, 0.1],
        skyGlow: [0, 0.2, 0.001],
        magnitudeLimit: [2, 9, 0.1],
        darkSky: [1e-6, 1e-3, 1e-6],
        rate: [0, 600, 1],
        shower: [0, 2000, 10],
        minElevation: [0, 90, 1],
        fogDensity: [0, 0.005, 0.00005],
        environmentResolution: [16, 256, 16],
        exposureKey: [0.05, 1, 0.01],
        coverage: [0, 1, 0.01],
        amount: [0, 2, 0.01],
        featureSize: [1000, 100_000, 500],
        systemSize: [0, 400_000, 1000],
        haze: [1000, 300_000, 1000],
        depth: [500, 8000, 100],
        opacity: [0, 1, 0.01],
        labelSize: [0.005, 0.1, 0.001]
      }
    },
    SolarSystem: {
      defaults: DEFAULT_SOLAR_SYSTEM,
      skip: {
        system: 'the sky’s star system is shown',
        origin: 'set by the demo (the sun)',
        hidden: 'body names, set by the demo',
        originOffset: ARRAY,
        apsisColors: ARRAY
      },
      ranges: {
        scale: [1e-7, 1e-5, 1e-7],
        exaggerateSizes: [1, 2000, 1],
        exaggerateStar: [1, 100, 1],
        apsisSize: [0.001, 0.03, 0.001],
        maxDistance: [1e5, 1e8, 1e5],
        segments: [8, 128, 8],
        orbitOpacity: [0, 1, 0.01]
      }
    }
  }
}

/** The classes sky-r3f.tsx shows (with `useSpec`, from this manifest); checked the same way. */
export const r3f = { 'sky/react/sky-r3f.tsx': ['Sky', 'SolarSystem'] }
