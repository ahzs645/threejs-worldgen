import { detectWebGPU } from '../../shared/demo-world-config'
import * as T from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { CrowdHumanoidRenderer, Ragdoll, RagdollCloth } from 'threejs-ragdoll'
import { createArchitecture } from '../shared/rooftop-architecture'
import { RooftopSimulation, DURATION, LENGTH, PIVOT, RADIUS, STEP } from '../shared/rooftop-sim'

const renderer = new T.WebGPURenderer({ antialias: true, forceWebGL: !(await detectWebGPU(location.search)) })
await renderer.init()
document.body.append(renderer.domElement)
renderer.shadowMap.enabled = true
renderer.shadowMap.type = T.PCFShadowMap
renderer.toneMapping = T.ACESFilmicToneMapping
const scene = new T.Scene()
const camera = new T.PerspectiveCamera(43, 1, 0.15, 900)
const controls = new OrbitControls(camera, renderer.domElement)
controls.enabled = false
const architecture = createArchitecture(scene)
const player = new Ragdoll({ appearance: { outfit: 'courier', seed: 7, hair: 'cropped' } })
const sim = new RooftopSimulation(player.sim)
const crowd = new CrowdHumanoidRenderer(sim.crowd.length, 32, { outfit: 'courier', seed: 18, hair: 'random' })
scene.add(player.object, crowd.object)
const coat =
  'isWebGPUBackend' in renderer.backend && renderer.backend.isWebGPUBackend
    ? new RagdollCloth(renderer, player, { garment: 'coat', color: 0xcc4a22, maxSubsteps: 4 })
    : null
if (coat) scene.add(coat.object)
const iron = new T.MeshStandardMaterial({ color: 0x3d474e, metalness: 0.48, roughness: 0.55 })
const ball = new T.Mesh(new T.SphereGeometry(RADIUS, 48, 32), iron)
const cable = new T.Mesh(new T.CylinderGeometry(0.038, 0.038, LENGTH, 12), iron)
const collar = new T.Mesh(new T.CylinderGeometry(0.23, 0.32, 0.24, 24), iron)
const pivot = new T.Mesh(new T.BoxGeometry(0.5, 0.52, 0.5), iron)
pivot.position.copy(PIVOT)
const boom = new T.Mesh(new T.BoxGeometry(16, 0.45, 0.55), new T.MeshStandardMaterial({ color: 0xf2a83c }))
boom.position.copy(PIVOT).add(new T.Vector3(-8, 0.28, 0))
for (const m of [ball, cable, collar, pivot, boom]) {
  m.castShadow = true
  scene.add(m)
}
const up = new T.Vector3(0, 1, 0),
  dir = new T.Vector3(),
  offset = new T.Vector3()
let needsDraw = true
controls.addEventListener('change', () => {
  needsDraw = true
})
function resize() {
  needsDraw = true
  camera.aspect = innerWidth / innerHeight
  camera.updateProjectionMatrix()
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5, Math.sqrt(2200000 / (innerWidth * innerHeight))))
  renderer.setSize(innerWidth, innerHeight)
}
resize()
addEventListener('resize', resize)
const hud = document.querySelector('output')!
const play = document.querySelector<HTMLButtonElement>('#play')!,
  speed = document.querySelector('#speed')!,
  view = document.querySelector('#view')!
let paused = false,
  rate = 1,
  mode = 0,
  remainder = 0
function replay() {
  needsDraw = true
  sim.reset()
  coat?.redress()
  remainder = 0
}
play.addEventListener('click', () => {
  paused = !paused
  play.textContent = paused ? 'Play' : 'Pause'
})
document.querySelector('#reset')!.addEventListener('click', () => {
  replay()
  if (paused) play.click()
})
speed.addEventListener('click', () => {
  rate = rate === 1 ? 0.25 : 1
  speed.textContent = rate + '× speed'
})
view.addEventListener('click', () => {
  needsDraw = true
  mode = (mode + 1) % 3
  controls.enabled = mode === 2
  view.textContent = ['Follow', 'Wide', 'Orbit'][mode]
})
addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !(e.target instanceof HTMLButtonElement)) {
    e.preventDefault()
    play.click()
  }
  if (e.code === 'KeyR') replay()
})
function draw(dt: number) {
  player.update(0)
  crowd.update(sim.crowd)
  if (dt > 0) coat?.update(dt)
  ball.position.copy(sim.sphere.position)
  ball.quaternion.copy(sim.sphere.quaternion)
  dir.subVectors(PIVOT, ball.position).normalize()
  cable.position.lerpVectors(PIVOT, ball.position, 0.5)
  cable.quaternion.setFromUnitVectors(up, dir)
  collar.quaternion.copy(cable.quaternion)
  collar.position.copy(ball.position).addScaledVector(dir, RADIUS)
  const hips = sim.hero.bodies[0].position
  if (mode === 0) {
    const wide = T.MathUtils.smoothstep(sim.time, 6, 10.5)
    const falling = T.MathUtils.smoothstep(hips.z, 5, 12)
    controls.target.copy(hips).add(offset.set(0, 0.18 + wide * 0.6 - falling * 0.78, -0.55))
    camera.position
      .copy(controls.target)
      .add(offset.set(4.5 + wide * 4, 1.55 + wide * 1.8 + falling * 2, 2.3 + wide * 1.2 + falling * 2))
    camera.lookAt(controls.target)
  } else if (mode === 1) {
    controls.target.set(0, 0, -2.6)
    camera.position.set(19, 8.5, 6)
    camera.lookAt(controls.target)
  } else controls.update()
  hud.textContent =
    hips.z > 6
      ? 'Beyond the edge'
      : sim.impactTime !== null
        ? 'Impact · ' + sim.impactSpeed.toFixed(1) + ' m/s'
        : hips.z >= -1
          ? 'Rooftop'
          : 'Top floor · ' + Math.max(0, Math.min(20, Math.floor((hips.z + 7) / 0.3) + 1)) + ' / 20 steps'
  renderer.render(scene, camera)
}
const seek = Number(new URLSearchParams(location.search).get('time'))
if (seek > 0) {
  while (sim.time < Math.min(seek, DURATION)) sim.step()
  coat?.redress()
  play.click()
}
let last = performance.now()
renderer.setAnimationLoop(() => {
  const now = performance.now()
  if (!paused) remainder += Math.min(0.067, (now - last) / 1000) * rate
  last = now
  let dt = 0
  while (remainder >= STEP) {
    sim.step()
    remainder -= STEP
    dt += STEP
  }
  if (!paused && sim.time >= DURATION) replay()
  // Display refresh can outpace the fixed step, especially at quarter speed.
  if (dt > 0 || needsDraw) {
    draw(dt)
    needsDraw = false
  }
})
addEventListener(
  'pagehide',
  () => {
    renderer.setAnimationLoop(null)
    controls.dispose()
    coat?.dispose()
    crowd.dispose()
    player.dispose()
    architecture.dispose()
    for (const m of [ball, cable, collar, pivot, boom]) m.geometry.dispose()
    iron.dispose()
    boom.material.dispose()
    renderer.dispose()
  },
  { once: true }
)
