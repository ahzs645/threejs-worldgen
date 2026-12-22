import * as THREE from 'three/webgpu'
import { useEffect, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { OrbitControls } from '@react-three/drei'
import { defaults, type AssetDef } from 'threejs-worldgen/react'
import { getDemoLoader } from '../../shared/loading'
import { DemoWorld, mount, useDemoWorld, useOptions } from '../../shared/r3f-shared'
import {
  GALLERY_OMIT,
  GALLERY_SKY,
  GALLERY_TERRAIN,
  GALLERY_WATER,
  Gallery,
  bindGalleryPanel,
  createGalleryWorld,
  paramSchema,
  type GalleryControls
} from '../shared/gallery-scene'

// threejs-worldgen gallery in React Three Fiber: the asset gallery of gallery.ts (gallery-scene.ts) on <DemoWorld>.
// Every registered asset in a fuzzy-searchable list; click the ground (or sea) to place the selected one, "spawn"
// scatters the matches, F / O focus an asset or step back. The selected asset's JSON parameters are leva controls.
// It stands in <DemoWorld>'s shared world; each exhibit clears its patch of the vegetation (common 127).
const url = new URLSearchParams(location.search)
const seed = Number(url.get('seed') ?? 7)
const { world, surfaceHeight, position, target } = createGalleryWorld(seed)
const demoLoader = getDemoLoader()
const exhibitsTask = demoLoader.task('exhibits', 30, 'Waiting for world to place exhibits…')
/** The mounted gallery, whose exhibits' clearings <DemoWorld>'s vegetation keeps out of. */
let mounted: Gallery | null = null
const clears = (x: number, z: number, tall: boolean) => mounted?.clears(x, z, tall) ?? false

/** The selected asset's parameters as leva controls, written into `gallery.overrides` for the next placement. */
function AssetParams({ gallery, asset }: { gallery: Gallery; asset: AssetDef }) {
  Object.assign(gallery.overrides, useOptions(`${asset.name} parameters`, defaults(asset), paramSchema(asset)))
  return null
}

function GalleryScene() {
  const env = useDemoWorld()
  const controls = useThree((s) => s.controls) as unknown as GalleryControls | null
  const gl = useThree((s) => s.gl)
  const [gallery, setGallery] = useState<Gallery | null>(null)
  const [selection, setSelection] = useState<{ asset: AssetDef; n: number } | null>(null)

  useEffect(() => {
    if (!env || !controls) return
    const g = new Gallery(env, controls, seed, surfaceHeight, exhibitsTask)
    // A new key per selection: reselecting an asset resets its controls to the defaults, as in gallery.ts.
    g.onSelect = (asset) => setSelection((s) => ({ asset, n: (s?.n ?? 0) + 1 }))
    const unbind = bindGalleryPanel(g)
    const detach = g.attachPointer(gl.domElement)
    mounted = g
    setGallery(g)
    Object.assign(window, {
      env,
      world,
      scene: env.scene,
      camera: env.camera,
      controls,
      gallery: g,
      registry: g.registry,
      placed: g.placed,
      entries: g.entries,
      focusAsset: (...args: Parameters<Gallery['focusAsset']>) => g.focusAsset(...args),
      frameOverview: (instant?: boolean) => g.frameOverview(instant)
    })
    void g.start(url.get('focus'))
    return () => {
      unbind()
      detach()
      g.clear()
      mounted = null
      setGallery(null)
      setSelection(null)
    }
  }, [env, controls, gl])

  // Before <DemoWorld>'s update, which follows the orbit target with the sky and sun.
  useFrame((_, delta) => gallery?.tick(Math.min(0.1, delta), false), -1)

  if (!gallery || !selection || Object.keys(selection.asset.params).length === 0) return null
  return <AssetParams key={selection.n} gallery={gallery} asset={selection.asset} />
}

function Scene() {
  return (
    <>
      <DemoWorld
        omit={GALLERY_OMIT}
        world={world}
        seed={seed}
        exclude={clears}
        terrainWarmupMs={250}
        terrain={GALLERY_TERRAIN}
        sky={GALLERY_SKY}
        sunElevation={GALLERY_SKY.elevation}
        sunAzimuth={GALLERY_SKY.azimuth}
        extent={GALLERY_SKY.shadowRange}
        water={GALLERY_WATER}
        exposure={1.0}
      >
        <GalleryScene />
      </DemoWorld>
      <OrbitControls makeDefault enableDamping minDistance={0.8} maxDistance={350_000} target={target} />
    </>
  )
}

mount(
  <Scene />,
  { fov: 50, near: 0.25, far: 350_000, position },
  { toneMapping: THREE.AgXToneMapping, toneMappingExposure: 1.0 }
)
