import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useFrame, useThree } from '@react-three/fiber'
import { useControls } from 'leva'
import * as THREE from 'three/webgpu'
import {
  abs,
  bumpMap,
  cameraPosition,
  distance,
  dot,
  float,
  floor,
  fract,
  mix,
  mrt,
  mx_noise_float,
  nodeObject,
  normalView,
  normalize,
  pass,
  positionLocal,
  positionWorld,
  sin,
  smoothstep,
  uniform,
  vec2,
  vec3,
  vec4
} from 'three/tsl'
import { SkyMesh } from 'three/addons/objects/SkyMesh.js'
import { ao } from 'three/addons/tsl/display/GTAONode.js'
import { denoise } from 'three/addons/tsl/display/DenoiseNode.js'
import {
  createGdAssetCache,
  GD_FOOTPRINTS,
  GD_ROOF_STYLES,
  loadGdAssetManifest,
  loadGdBuildingAssets,
  type GdAnisotropyRendererLike,
  type GdAssetManifest,
  type GdBuildingAssets,
  type GdFootprint,
  type GdRoofStyle
} from 'threejs-city'
import { GdBuilding, type GdBuildingImpl } from '../../../packages/city/src/gd-building-react.tsx'
import { getDemoLoader } from '../../shared/loading'
import { mount, useHud, View } from '../../shared/r3f-shared'

// Page-relative: root-absolute /assets/ 404s under the /demo/ base (common 103).
const GLB_BASE = new URL('../../assets/glb/', location.href).href

const BUILDING_TYPES = [
  'brownstone',
  'diner',
  'bakery',
  'fire-station',
  'library',
  'office-tower',
  'apartments',
  'town-hall',
  'cinema',
  'school',
  'ranch-house',
  'colonial',
  'craftsman',
  'cape-cod',
  'modern-farmhouse',
  'mid-century',
  'supermarket',
  'rv-park-office',
  'farmhouse',
  'barn',
  'machine-shed',
  'chicken-coop'
] as const

const params = new URLSearchParams(location.search)
const hideUi = params.get('hideui') === '1'
if (hideUi) document.body.classList.add('hide-ui')

const requestedType = params.get('type')
const initialType =
  requestedType && (BUILDING_TYPES as readonly string[]).includes(requestedType) ? requestedType : 'brownstone'

const SUN_ELEVATION_DEG = 38
const SUN_AZIMUTH_DEG = 42
const SUN_DIR = new THREE.Vector3().setFromSphericalCoords(
  1,
  THREE.MathUtils.degToRad(90 - SUN_ELEVATION_DEG),
  THREE.MathUtils.degToRad(SUN_AZIMUTH_DEG)
)

function fitSunShadow(sun: THREE.DirectionalLight, box: THREE.Box3): void {
  if (box.isEmpty()) return
  const center = new THREE.Vector3()
  const size = new THREE.Vector3()
  box.getCenter(center)
  box.getSize(size)
  const radius = Math.max(size.length() * 0.5, 4)

  const sunDist = Math.max(radius * 3.5, 36)
  sun.target.position.set(center.x, 0, center.z)
  sun.position.copy(sun.target.position).addScaledVector(SUN_DIR, sunDist)
  sun.target.updateMatrixWorld()
  sun.updateMatrixWorld()

  const shadowCam = sun.shadow.camera
  shadowCam.position.copy(sun.position)
  shadowCam.up.set(0, 1, 0)
  shadowCam.lookAt(sun.target.position)
  shadowCam.updateMatrixWorld(true)
  const invView = shadowCam.matrixWorldInverse

  const pts: THREE.Vector3[] = []
  const xs = [box.min.x, box.max.x]
  const ys = [box.min.y, box.max.y]
  const zs = [box.min.z, box.max.z]
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        pts.push(new THREE.Vector3(x, y, z))
      }
    }
  }
  const projScale = Math.max(box.max.y, 0) / Math.max(SUN_DIR.y, 0.15)
  for (const x of xs) {
    for (const z of zs) {
      pts.push(new THREE.Vector3(x - SUN_DIR.x * projScale, 0, z - SUN_DIR.z * projScale))
    }
  }

  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  let minZ = Infinity
  let maxZ = -Infinity
  for (const pt of pts) {
    pt.applyMatrix4(invView)
    if (pt.x < minX) minX = pt.x
    if (pt.x > maxX) maxX = pt.x
    if (pt.y < minY) minY = pt.y
    if (pt.y > maxY) maxY = pt.y
    if (pt.z < minZ) minZ = pt.z
    if (pt.z > maxZ) maxZ = pt.z
  }

  const pad = Math.max(radius * 0.12, 1.8)
  shadowCam.left = minX - pad
  shadowCam.right = maxX + pad
  shadowCam.bottom = minY - pad
  shadowCam.top = maxY + pad
  shadowCam.near = Math.max(0.5, -maxZ - pad * 2)
  shadowCam.far = -minZ + pad * 2
  shadowCam.updateProjectionMatrix()
}

function createTexturedGroundMaterial(uGroundMode: THREE.UniformNode<'float', number>): THREE.MeshStandardNodeMaterial {
  const p = positionWorld.xz
  const camDist = distance(positionWorld, cameraPosition)
  const detailFade = float(1).sub(smoothstep(16, 85, camDist))
  const jointFade = float(1).sub(smoothstep(16, 62, camDist))

  const tileScale = float(3.6)
  const gridPos = p.div(tileScale)
  const cell = floor(gridPos)
  const local = fract(gridPos)
  const edgeDist = abs(local.sub(0.5)).mul(2)
  const jointX = smoothstep(0.986, 0.996, edgeDist.x)
  const jointZ = smoothstep(0.986, 0.996, edgeDist.y)
  const jointMask = jointX.add(jointZ).clamp(0, 1).mul(jointFade)

  const cellHash = fract(sin(dot(cell, vec2(127.1, 311.7))).mul(43758.5453))
  const macroPatch = mx_noise_float(p.mul(0.06)).mul(0.5).add(0.5)
  const midWear = mx_noise_float(p.mul(0.24)).mul(0.5).add(0.5)
  const fineGrain = mx_noise_float(p.mul(3.4)).mul(0.5).add(0.5)
  const microGrain = mx_noise_float(p.mul(11.0)).mul(0.5).add(0.5)

  const slabBase = mix(
    vec3(0.222, 0.217, 0.208),
    mix(vec3(0.214, 0.209, 0.2), vec3(0.232, 0.226, 0.216), cellHash),
    jointFade
  )
  const weathered = slabBase.mul(mix(float(0.86), float(1.12), macroPatch.mul(0.6).add(midWear.mul(0.4))))
  const grained = weathered.mul(
    mix(float(1), mix(float(0.91), float(1.08), fineGrain.mul(0.6).add(microGrain.mul(0.4))), detailFade)
  )
  const paveColor = mix(grained, vec3(0.14, 0.136, 0.13), jointMask.mul(0.32))
  const paveRough = mix(float(0.84), float(0.95), midWear.mul(0.55).add(fineGrain.mul(0.45)))
    .add(jointMask.mul(0.05))
    .clamp(0, 1)
  const paveBump = fineGrain.mul(0.45).add(microGrain.mul(0.35)).mul(detailFade).sub(jointMask.mul(0.45))

  const grassMacro = mx_noise_float(p.mul(0.065)).mul(0.5).add(0.5)
  const grassClump = mx_noise_float(p.mul(0.36)).mul(0.5).add(0.5)
  const grassBlade = mx_noise_float(p.mul(4.5)).mul(0.5).add(0.5)
  const grassMicro = mx_noise_float(p.mul(14.0)).mul(0.5).add(0.5)

  const turfDark = vec3(0.068, 0.118, 0.04)
  const turfLight = vec3(0.125, 0.178, 0.064)
  const turfDry = vec3(0.148, 0.138, 0.072)
  const grassBase = mix(turfDark, turfLight, grassMacro.mul(0.6).add(grassClump.mul(0.4)))
  const grassTinted = mix(grassBase, turfDry, smoothstep(0.62, 0.88, grassClump).mul(0.3))
  const grassColor = grassTinted.mul(
    mix(float(1), mix(float(0.85), float(1.14), grassBlade.mul(0.6).add(grassMicro.mul(0.4))), detailFade)
  )
  const grassRough = mix(float(0.89), float(0.97), grassClump.mul(0.5).add(grassBlade.mul(0.5)))
  const grassBump = grassBlade.mul(0.55).add(grassMicro.mul(0.45)).mul(detailFade)

  const mat = new THREE.MeshStandardNodeMaterial({ metalness: 0.0 })
  mat.colorNode = mix(paveColor, grassColor, uGroundMode)
  mat.roughnessNode = mix(paveRough, grassRough, uGroundMode)
  mat.normalNode = bumpMap(mix(paveBump, grassBump, uGroundMode), mix(float(0.16), float(0.26), uGroundMode))
  return mat
}

function createDaylightSkyDome(): THREE.Mesh {
  const mat = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false, fog: false })
  const dir = normalize(positionLocal)
  const h = dir.y.clamp(-0.2, 1)
  const zenith = vec3(0.22, 0.42, 0.72)
  const midSky = vec3(0.46, 0.64, 0.84)
  const horizon = vec3(0.66, 0.75, 0.84)
  const lower = vec3(0.44, 0.46, 0.47)
  const upperGrad = mix(horizon, midSky, smoothstep(0.0, 0.24, h))
  const skyGrad = mix(upperGrad, zenith, smoothstep(0.18, 0.75, h))
  const sunGlow = dot(dir, vec3(SUN_DIR.x, SUN_DIR.y, SUN_DIR.z))
    .clamp(0, 1)
    .pow(10)
    .mul(0.18)
  const finalSky = mix(lower, skyGrad.add(vec3(1.0, 0.94, 0.82).mul(sunGlow)), smoothstep(-0.04, 0.03, h))
  mat.colorNode = finalSky
  const dome = new THREE.Mesh(new THREE.SphereGeometry(900, 32, 20), mat)
  dome.frustumCulled = false
  return dome
}

/** Physical SkyMesh PMREM IBL, calibrated sky dome, VSM soft shadows, ACES tone mapping, and GTAO + denoise RenderPipeline. */
function PhotorealEnvironment() {
  const { gl, scene, camera } = useThree()

  useEffect(() => {
    const renderer = gl as unknown as THREE.WebGPURenderer
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.toneMappingExposure = 0.84
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.VSMShadowMap

    const horizonColor = new THREE.Color('#c2d3e2')
    scene.background = horizonColor
    scene.fog = new THREE.Fog(horizonColor, 75, 250)

    const pmremSky = new SkyMesh()
    pmremSky.scale.setScalar(900)
    pmremSky.turbidity.value = 3.0
    pmremSky.rayleigh.value = 1.45
    pmremSky.mieCoefficient.value = 0.003
    pmremSky.mieDirectionalG.value = 0.78
    pmremSky.cloudCoverage.value = 0.25
    pmremSky.cloudDensity.value = 0.4
    pmremSky.sunPosition.value.copy(SUN_DIR)
    pmremSky.showSunDisc.value = false

    const pmrem = new THREE.PMREMGenerator(renderer)
    const envScene = new THREE.Scene()
    const envGround = new THREE.Mesh(
      new THREE.CircleGeometry(1500, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#4c4740' })
    )
    envGround.position.y = -4
    envScene.add(pmremSky, envGround)
    const envTarget = pmrem.fromScene(envScene, 0.02, 0.1, 2000)
    scene.environment = envTarget.texture
    scene.environmentIntensity = 0.32
    pmremSky.geometry.dispose()
    pmremSky.material.dispose()
    envGround.geometry.dispose()
    envGround.material.dispose()
    pmrem.dispose()

    const skyDome = createDaylightSkyDome()
    scene.add(skyDome)

    return () => {
      scene.remove(skyDome)
      scene.environment = null
      scene.fog = null
      skyDome.geometry.dispose()
      ;(skyDome.material as THREE.Material).dispose()
      envTarget.dispose()
    }
  }, [gl, scene])

  const pipeline = useMemo(() => {
    const renderer = gl as unknown as THREE.WebGPURenderer
    const p = new THREE.RenderPipeline(renderer)
    const prePass = pass(scene, camera, { samples: 0 })
    prePass.setMRT(mrt({ output: normalView }))
    const prePassNormal = prePass.getTextureNode()
    const prePassDepth = prePass.getTextureNode('depth')

    const scenePass = pass(scene, camera)
    const scenePassColor = scenePass.getTextureNode('output')

    const aoPass = ao(prePassDepth, prePassNormal, camera)
    aoPass.resolutionScale = 0.5
    aoPass.radius.value = 0.9
    aoPass.thickness.value = 1.4
    aoPass.scale.value = 1.5
    aoPass.samples.value = 12
    aoPass.useTemporalFiltering = false

    const aoDenoised = denoise(aoPass.getTextureNode(), prePassDepth, prePassNormal, camera)
    aoDenoised.radius.value = 4
    aoDenoised.lumaPhi.value = 5
    aoDenoised.depthPhi.value = 5
    aoDenoised.normalPhi.value = 5

    const aoFactor = mix(float(1), nodeObject(aoDenoised as unknown as THREE.Node<'vec4'>).r, float(0.78))
    p.outputNode = vec4(scenePassColor.rgb.mul(aoFactor), scenePassColor.a)
    return p
  }, [gl, scene, camera])

  useEffect(() => () => pipeline.dispose(), [pipeline])
  useFrame(() => pipeline.render(), 1)
  return null
}

function Scene() {
  const gl = useThree((s) => s.gl) as unknown as GdAnisotropyRendererLike
  const cache = useMemo(() => createGdAssetCache(), [])
  const [manifest, setManifest] = useState<GdAssetManifest | null>(null)
  const [loadedAssets, setLoadedAssets] = useState<GdBuildingAssets | null>(null)
  const [impl, setImpl] = useState<GdBuildingImpl | null>(null)
  const [camPos, setCamPos] = useState<[number, number, number]>([-16, 13, 18])
  const [camTarget, setCamTarget] = useState<[number, number, number]>([0, 5, -4])
  const sunRef = useRef<THREE.DirectionalLight>(null)
  const [sunTarget] = useState(() => new THREE.Object3D())
  const uGroundMode = useMemo(() => uniform(0), [])
  const groundMaterial = useMemo(() => createTexturedGroundMaterial(uGroundMode), [uGroundMode])
  const initialLoadRef = useRef(true)

  useEffect(() => () => groundMaterial.dispose(), [groundMaterial])

  const controls = useControls('GD Building', {
    type: { value: initialType, options: [...BUILDING_TYPES] },
    seed: { value: 7, min: 0, max: 500, step: 1 },
    overrideForm: { value: false, label: 'Override Form' },
    footprint: { value: 'rect', options: [...GD_FOOTPRINTS] },
    roofStyle: { value: 'flat', options: [...GD_ROOF_STYLES] },
    setback: { value: 0, min: 0, max: 1, step: 0.05 },
    heightNoise: { value: 0, min: 0, max: 1, step: 0.05 },
    clutterDensity: { value: 0.3, min: 0, max: 1, step: 0.05 }
  })

  useEffect(() => {
    let cancelled = false
    const loader = getDemoLoader()
    const assetsTask = loader.task('assets', 75, 'Fetching GD asset manifest…')
    void loadGdAssetManifest(`${GLB_BASE}manifest.json`)
      .then((m) => {
        if (!cancelled) {
          assetsTask.update(0.15, 'Catalog loaded')
          setManifest(m)
        }
      })
      .catch((err) => {
        if (!cancelled) {
          loader.fail(
            new Error(
              `Building module GLBs not found under ${GLB_BASE} (scripts/blender/assets/glb/ is in Git LFS: run git lfs pull -I 'scripts/blender/assets/glb/**'). ${err}`
            )
          )
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    if (!manifest) return
    let cancelled = false
    const loader = getDemoLoader()
    const typeName = manifest.buildingTypes[controls.type]?.name ?? controls.type
    if (!initialLoadRef.current && !loader.visible) {
      loader.show(`Loading ${typeName}…`)
    }
    const assetsTask = loader.task('assets', 75, `Loading ${typeName} assets…`)
    const buildTask = loader.task('build', 10, `Waiting for ${typeName} meshes…`)
    void loadGdBuildingAssets(manifest, controls.type, {
      baseUrl: GLB_BASE,
      cache,
      anisotropy: gl,
      onProgress: (done, total, detail) => {
        if (!cancelled) {
          assetsTask.update(
            0.15 + 0.85 * (total > 0 ? done / total : 1),
            detail ?? `Loading ${typeName} (${done}/${total})…`
          )
        }
      }
    })
      .then((loaded) => {
        if (cancelled) return
        assetsTask.done('Building assets ready')
        buildTask.update(0.5, `Assembling ${typeName}…`)
        setLoadedAssets(loaded)
      })
      .catch((err) => {
        if (!cancelled) loader.fail(err)
      })
    return () => {
      cancelled = true
    }
  }, [manifest, controls.type, cache, gl])

  const handleBuild = useCallback(
    (b: GdBuildingImpl) => {
      setImpl(b)
      const spec = b.assets.typeSpec
      uGroundMode.value = spec.group === 'city' || controls.type === 'supermarket' ? 0 : 1
      const box = b.stats.bounds
      if (!box.isEmpty()) {
        const c = new THREE.Vector3()
        const s = new THREE.Vector3()
        box.getCenter(c)
        box.getSize(s)
        const r = Math.max(s.length() * 0.5, 4)
        const dist = (r / Math.sin(THREE.MathUtils.degToRad(42) * 0.5)) * 0.88
        const az = THREE.MathUtils.degToRad(-36)
        const el = THREE.MathUtils.degToRad(21)
        setCamTarget([c.x, c.y * 0.92, c.z])
        setCamPos([
          c.x + Math.sin(az) * Math.cos(el) * dist,
          c.y * 0.92 + Math.sin(el) * dist,
          c.z + Math.cos(az) * Math.cos(el) * dist
        ])
        if (sunRef.current) {
          fitSunShadow(sunRef.current, box)
        }
      }
      initialLoadRef.current = false
    },
    [controls.type, uGroundMode]
  )

  useEffect(() => {
    if (!impl) return
    if (sunRef.current) {
      fitSunShadow(sunRef.current, impl.stats.bounds)
    }
    getDemoLoader().task('build', 10).done('Building ready')
  }, [impl])

  useHud(() => {
    if (!impl) return 'loading…'
    const s = impl.stats
    const o = impl.options
    return (
      `threejs-city · <GdBuilding> · ${impl.assets.typeSpec.name}\n` +
      `seed ${o.seed} · ${o.sizeX}x${o.sizeY}x${o.sizeZ} · ${o.footprint} · ${o.roofStyle}\n` +
      `${s.solidCells} cells · ${s.moduleInstances} modules + ${s.clutterInstances} clutter (${s.instancedMeshCount} InstancedMeshes)\n` +
      `${s.roofTriangles.toLocaleString()} roof tris · ${s.totalTriangles.toLocaleString()} total tris`
    )
  })

  const extraProps = controls.overrideForm
    ? {
        footprint: controls.footprint as GdFootprint,
        roofStyle: controls.roofStyle as GdRoofStyle,
        setback: controls.setback,
        heightNoise: controls.heightNoise,
        clutterDensity: controls.clutterDensity
      }
    : {}

  return (
    <>
      <PhotorealEnvironment />
      <hemisphereLight args={['#c6d7eb', '#564d42', 0.38]} />
      <primitive object={sunTarget} />
      <directionalLight
        ref={sunRef}
        target={sunTarget}
        position={[24, 34, 20]}
        intensity={4.6}
        color="#ffeed4"
        castShadow
        shadow-mapSize={[2048, 2048]}
        shadow-radius={4.0}
        shadow-blurSamples={20}
        shadow-bias={-0.0004}
        shadow-normalBias={0.015}
      />
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.004, 0]} receiveShadow material={groundMaterial}>
        <circleGeometry args={[420, 64]} />
      </mesh>
      {loadedAssets && (
        <GdBuilding assets={loadedAssets} seed={controls.seed} cache={cache} onBuild={handleBuild} {...extraProps} />
      )}
      <View position={camPos} target={camTarget} />
    </>
  )
}

const startupLoader = getDemoLoader()
startupLoader.task('assets', 75, 'Fetching GD asset manifest…')
startupLoader.task('build', 10, 'Preparing building solver…')

mount(
  <Scene />,
  { fov: 42, near: 0.2, far: 1200 },
  { toneMapping: THREE.ACESFilmicToneMapping, toneMappingExposure: 0.84 }
)
