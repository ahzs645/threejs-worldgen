import {
  PLANET_BAKE_VERSION,
  type PlanetMapData,
  type PlanetTextures,
  type World,
  bakePlanetMapsAsync,
  createPlanetTextures
} from 'threejs-biomes'
import { cacheGet, cachedBake, settingsHash } from './bake-cache.ts'
import { worldWorkers } from './world-workers.ts'

type Size = { width: number; height: number }
const PREVIEW: Size = { width: 512, height: 256 }
const FULL: Size = { width: 2048, height: 1024 }

const keyOf = (world: World, s: Size) =>
  `planet-maps:v${PLANET_BAKE_VERSION}:${s.width}x${s.height}:${settingsHash(world.options)}`

const bakeCached = (world: World, size: Size, onProgress?: (f: number, d: string) => void) =>
  cachedBake<PlanetMapData>(keyOf(world, size), () =>
    bakePlanetMapsAsync(world, { ...size, pool: worldWorkers(), onProgress })
  )

/**
 * Planet maps without holding the first frame for the 2048×1024 bake: bakes 512×256 in the terrain workers and
 * hands it to `apply`, then bakes 2048×1024 in the background and hands that to `apply` too. Both sizes are cached
 * in IndexedDB by the world settings, so a repeat visit applies the full maps at once. Resolves after the first
 * `apply`; `final` resolves after the full-size one (never rejects). Await `final` before reporting the page ready, so
 * captures never record the preview maps. Results are dropped once `stale()` is true. `apply` owns the
 * textures it is given, so dispose the previous ones there.
 */
export async function bakePlanetTextures(
  world: World,
  {
    apply,
    stale = () => false,
    onProgress
  }: {
    apply: (textures: PlanetTextures, final: boolean) => void
    stale?: () => boolean
    onProgress?: (fraction: number, detail: string) => void
  }
): Promise<{ final: Promise<void> }> {
  const deliver = (data: PlanetMapData, final: boolean) => {
    if (!stale()) apply(createPlanetTextures(data), final)
  }
  const cached = await cacheGet<PlanetMapData>(keyOf(world, FULL))
  if (cached) {
    deliver(cached, true)
    return { final: Promise.resolve() }
  }
  deliver(await bakeCached(world, PREVIEW, onProgress), false)
  const final = stale()
    ? Promise.resolve()
    : bakeCached(world, FULL)
        .then((d) => deliver(d, true))
        .catch((e) => console.warn('Full-size planet bake failed; keeping the preview maps.', e))
  return { final }
}
