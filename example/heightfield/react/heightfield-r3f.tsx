import * as THREE from 'three/webgpu'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useControls } from 'leva'
import { raycastHeight, slopeAt, useHeightSampler } from 'threejs-heightfield/react'
import { panels } from '../shared/heightfield.panel'
import {
  CAMERA_POSITION,
  CAMERA_TARGET,
  PATCH_SIZE,
  SIZE,
  countSurveyHits,
  createHeightfieldFlora,
  createHorizonSkirt,
  createReticle,
  createRockOutcrop,
  createStoneArchBridge,
  createSurveyMeshGeometry,
  createSurveyOverlayMaterial,
  createSurveyState,
  createTerrainMaterial,
  hills,
  slopeColor,
  surface,
  type HeightfieldFlora
} from '../shared/heightfield-scene'
import { DemoWorld, View, mount, useDemoWorld, useHud, useSpec } from '../../shared/r3f-shared'

// threejs-heightfield in React Three Fiber: the sandbox of heightfield.ts with useHeightSampler. The two sources the
// package supports, a height function (used as-is) and meshes baked into a heightfield (a 140 m highland patch, a
// stratified rock outcrop and a weathered stone masonry arch bridge: the highest surface wins), visualised with
// terrain-projected elevation contours, translucent slope heatmap, surface-aligned raycastHeight reticle, and optional
// instanced slope markers. Every parameter default of the package is a control, from the same panel manifest
// (heightfield.panel.ts).
const spec = panels['threejs-heightfield']

function createSandboxAssets() {
  const survey = createSurveyState()
  const terrainMat = createTerrainMaterial(survey)
  const fnGeo = surface(SIZE, 160)
  const patchGeo = surface(PATCH_SIZE, 112)
  const skirt = createHorizonSkirt()
  const outcrop = createRockOutcrop(survey)
  const bridge = createStoneArchBridge(survey)
  const surveyGhostMat = createSurveyOverlayMaterial(survey)
  const reticle = createReticle()
  const markerGeo = new THREE.SphereGeometry(0.45, 8, 6)
  const markerMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.5 })
  return {
    survey,
    terrainMat,
    fnGeo,
    patchGeo,
    skirt,
    outcrop,
    bridge,
    surveyGhostMat,
    reticle,
    markerGeo,
    markerMat,
    dispose() {
      fnGeo.dispose()
      patchGeo.dispose()
      terrainMat.dispose()
      skirt.dispose()
      outcrop.dispose()
      bridge.dispose()
      surveyGhostMat.dispose()
      reticle.dispose()
      markerGeo.dispose()
      markerMat.dispose()
      survey.dispose()
    }
  }
}

type SandboxAssets = ReturnType<typeof createSandboxAssets>

function Sandbox({ assets }: { assets: SandboxAssets }) {
  const { maxResolution } = useSpec('createHeightSampler', spec.createHeightSampler)
  const { e } = useSpec('slopeAt', spec.slopeAt)
  const { maxDistance, step } = useSpec('raycastHeight', spec.raycastHeight)
  const view = useControls('view', {
    source: { value: 'mesh', options: ['function', 'mesh'] },
    contours: true,
    slopeHeatmap: true,
    markers: false,
    markerGrid: { value: 96, min: 8, max: 256, step: 1 },
    showSource: true
  })

  // Re-bakes only when the source or maxResolution changes (timed for the HUD).
  const [meshSource, setMeshSource] = useState<THREE.Group | null>(null)
  const t0 = performance.now()
  const sample = useHeightSampler(view.source === 'mesh' ? meshSource : hills, maxResolution)
  const bake = useRef({ sample, ms: 0 })
  if (bake.current.sample !== sample) bake.current = { sample, ms: performance.now() - t0 }

  // slopeAt is NaN where one of its probes falls off the baked patch (near its edge): no slope there, not a guess.
  const slope = (x: number, z: number) => {
    const s = slopeAt(sample, x, z, e)
    return Number.isFinite(s) ? s : null
  }

  useEffect(() => {
    assets.survey.showContours.value = view.contours ? 1 : 0
    assets.survey.showHeatmap.value = view.slopeHeatmap ? 1 : 0
  }, [assets, view.contours, view.slopeHeatmap])

  const ghostGeo = useMemo(() => createSurveyMeshGeometry(sample, SIZE, 160), [sample])
  useEffect(() => () => ghostGeo.dispose(), [ghostGeo])

  // Survey texture + optional instanced sphere markers: hidden where the sampler gives NaN.
  const n = view.markerGrid
  const markersRef = useRef<THREE.InstancedMesh>(null)
  const hits = useRef(0)
  useLayoutEffect(() => {
    assets.survey.updateSurvey(sample, e)
    if (!view.markers) {
      hits.current = countSurveyHits(sample, n, SIZE)
      return
    }
    const mesh = markersRef.current
    if (!mesh) return
    const m = new THREE.Matrix4()
    const c = new THREE.Color()
    hits.current = 0
    for (let j = 0, k = 0; j < n; j++) {
      for (let i = 0; i < n; i++, k++) {
        const x = (i / (n - 1) - 0.5) * SIZE
        const z = (j / (n - 1) - 0.5) * SIZE
        const y = sample(x, z)
        if (y !== y) {
          mesh.setMatrixAt(k, m.makeScale(0, 0, 0))
          continue
        }
        hits.current++
        mesh.setMatrixAt(k, m.makeTranslation(x, y + 0.3, z))
        mesh.setColorAt(k, slopeColor(slope(x, z), c))
      }
    }
    mesh.instanceMatrix.needsUpdate = true
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
    mesh.computeBoundingSphere()
  }, [assets, sample, e, n, view.markers])

  const demo = useDemoWorld()
  const { camera, gl } = useThree()
  const [flora, setFlora] = useState<HeightfieldFlora | null>(null)
  const [terrainReady, setTerrainReady] = useState(false)

  useEffect(() => {
    let cancelled = false
    let owned: HeightfieldFlora | null = null
    void createHeightfieldFlora({
      camera,
      renderer: gl as unknown as THREE.WebGPURenderer,
      sun: demo?.sun ?? null
    }).then((created) => {
      if (cancelled) {
        created.dispose()
        return
      }
      owned = created
      setFlora(created)
    })
    return () => {
      cancelled = true
      owned?.dispose()
      setFlora(null)
    }
  }, [camera, gl])

  useEffect(() => {
    if (!demo || !flora) return
    let cancelled = false
    let settled = 0
    const deadline = performance.now() + 5000
    const flush = () => {
      if (cancelled) return false
      const t = demo.terrain
      t?.update(14)
      if (t && t.stats.queued + t.stats.building > 0) {
        settled = 0
        if (performance.now() < deadline) return false
      } else {
        settled++
        if (settled < 3 && performance.now() < deadline) return false
      }
      t?.update(14)
      flora.scatter.update(14)
      flora.grass.update(14)
      demo.grass?.update(14)
      demo.scatter?.update(14)
      setTerrainReady(true)
      return true
    }
    if (flush()) return
    const timer = setInterval(() => {
      if (flush()) clearInterval(timer)
    }, 80)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [demo, flora])

  const pointerMoved = useRef(false)
  useEffect(() => {
    const el = gl.domElement
    const onMove = () => {
      pointerMoved.current = true
    }
    el.addEventListener('pointermove', onMove)
    return () => el.removeEventListener('pointermove', onMove)
  }, [gl])

  // raycastHeight under the pointer, every frame.
  const raycaster = useMemo(() => new THREE.Raycaster(), [])
  const ray = useRef<{ hit: THREE.Vector3 | null; us: number }>({ hit: null, us: 0 })
  useFrame(({ camera: activeCam, pointer }) => {
    raycaster.setFromCamera(pointer, activeCam)
    const t = performance.now()
    const hit = raycastHeight(sample, raycaster.ray.origin, raycaster.ray.direction, maxDistance, step)
    ray.current = { hit, us: (performance.now() - t) * 1000 }
    const visibleHit = pointerMoved.current ? hit : null
    assets.survey.updateHit(visibleHit)
    assets.reticle.update(visibleHit, sample, e)
    flora?.update(demo?.sun ?? null)
  })
  useEffect(() => void Object.assign(window, { sample }), [sample]) // for the console

  useHud(() => {
    if (!terrainReady) return 'streaming valley terrain…'
    const source =
      view.source === 'mesh'
        ? `mesh baked at maxResolution ${maxResolution} in ${bake.current.ms.toFixed(1)} ms`
        : 'height function (used as-is; maxResolution only applies to meshes)'
    const { hit, us } = ray.current
    const s = hit ? slope(hit.x, hit.z) : null
    const at = hit
      ? `hit (${hit.x.toFixed(1)}, ${hit.y.toFixed(2)}, ${hit.z.toFixed(1)}) · slope ${s?.toFixed(2) ?? '—'}`
      : 'no hit'
    return `threejs-heightfield · useHeightSampler — ${source}\n${hits.current.toLocaleString()} / ${(n ** 2).toLocaleString()} samples on terrain (NaN elsewhere)\nraycastHeight: ${at} · ${us.toFixed(0)} µs`
  })

  const showFn = view.showSource && view.source === 'function'
  const showMesh = view.showSource && view.source === 'mesh'

  return (
    <>
      <primitive object={assets.skirt.outerSkirt} visible={view.showSource} />
      <primitive object={assets.skirt.meshApron} visible={showMesh} />
      {/* Function source: drawn as a 200 m terrain mesh, sampled straight from `hills`. */}
      <mesh geometry={assets.fnGeo} material={assets.terrainMat} visible={showFn} receiveShadow />
      {/* Mesh source: a 140 m patch (NaN outside it), a stratified rock outcrop and a stone masonry arch bridge. */}
      <group ref={setMeshSource} visible={showMesh}>
        <mesh geometry={assets.patchGeo} material={assets.terrainMat} receiveShadow />
        <primitive object={assets.outcrop.mesh} />
        <primitive object={assets.bridge.group} />
      </group>
      <mesh
        geometry={ghostGeo}
        material={assets.surveyGhostMat}
        visible={!view.showSource && (view.contours || view.slopeHeatmap)}
      />
      {flora && <primitive object={flora.group} visible={view.showSource} />}
      <instancedMesh
        key={n}
        ref={markersRef}
        args={[assets.markerGeo, assets.markerMat, n * n]}
        visible={view.markers}
      />
      <primitive object={assets.reticle.object} />
    </>
  )
}

function Scene() {
  const [assets, setAssets] = useState<SandboxAssets | null>(null)
  useEffect(() => {
    const a = createSandboxAssets()
    setAssets(a)
    return () => {
      a.dispose()
      setAssets(null)
    }
  }, [])

  return (
    <>
      <DemoWorld
        omit={['grass']}
        flatPad={{ radius: 185, falloff: 140, elevation: -7.0 }}
        clearRadius={145}
        target={CAMERA_TARGET}
        extent={135}
        sunElevation={26}
        sunAzimuth={252}
        exposure={0.72}
        clouds={{ coverage: 0.42 }}
        terrain={{ castShadow: false, buildBudget: 48, jobsPerWorker: 8 }}
        sky={{
          shadowDistance: 260,
          shadowMapSize: 2048,
          lighting: { sunIntensity: 3.8, environmentIntensity: 0.56, fogDensity: 0.00032 },
          skyFog: true
        }}
      >
        {assets && <Sandbox assets={assets} />}
      </DemoWorld>
      <View position={CAMERA_POSITION} target={CAMERA_TARGET} />
    </>
  )
}

mount(
  <Scene />,
  { fov: 50, near: 0.5, far: 350_000 },
  { toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 0.72 }
)
