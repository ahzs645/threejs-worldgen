import {
  BackSide,
  BoxGeometry,
  Color,
  DataTexture,
  DirectionalLight,
  Float32BufferAttribute,
  FogExp2,
  Group,
  Vector3,
  HemisphereLight,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  RepeatWrapping,
  type Scene,
  SphereGeometry,
  SRGBColorSpace
} from 'three/webgpu'
import { mulberry32 } from 'threejs-biomes'
import { solids } from './rooftop-solids.ts'

/** A mipmapped curtain wall. Reflections get brighter toward the sky; only some panes are lit. */
function curtainWall() {
  const random = mulberry32(1984)
  const width = 256,
    height = 1024
  const bytes = new Uint8Array(width * height * 4)
  for (let floor = 0; floor < 32; floor++) {
    const blinds = random() * 0.3
    for (let pane = 0; pane < 16; pane++) {
      const lit = random() < 0.08
      const reflection = 0.45 + floor / 38 + random() * 0.15 + blinds
      for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 16; x++) {
          const offset = 4 * ((floor * 32 + y) * width + pane * 16 + x)
          const sill = y < 7
          const tint = sill ? [82, 91, 100] : lit ? [247, 195, 128] : [75, 110, 134]
          const exposure = x === 0 || y === 7 ? 0.38 : y === 6 || x === 1 ? 1.45 : sill || lit ? 1 : reflection
          for (let c = 0; c < 3; c++) bytes[offset + c] = Math.min(255, tint[c] * exposure)
          bytes[offset + 3] = 255
        }
      }
    }
  }
  const texture = new DataTexture(bytes, width, height)
  texture.colorSpace = SRGBColorSpace
  texture.minFilter = LinearMipmapLinearFilter
  texture.magFilter = LinearFilter
  texture.generateMipmaps = true
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.anisotropy = 4
  texture.needsUpdate = true
  return texture
}

/** Cutaway office tower and surrounding downtown. All playable surfaces use the simulation's actual boxes. */
export function createArchitecture(scene: Scene) {
  const group = new Group()
  group.name = 'Exchange tower'
  scene.add(group)
  const previousFog = scene.fog
  const fog = new FogExp2(0xc4d0d5, 0.0045)
  scene.fog = fog
  const skyGeometry = new SphereGeometry(535, 48, 32)
  const vertices = skyGeometry.attributes.position
  const colors: number[] = []
  const zenith = new Color(0x4f8ec4)
  const horizon = new Color(0xffe1b9)
  for (let i = 0; i < vertices.count; i++) {
    const height = Math.min(1, Math.max(0, vertices.getY(i) / 350))
    colors.push(...horizon.clone().lerp(zenith, Math.sqrt(height)).toArray())
  }
  skyGeometry.setAttribute('color', new Float32BufferAttribute(colors, 3))
  const sky = new Mesh(skyGeometry, new MeshBasicMaterial({ side: BackSide, vertexColors: true, fog: false }))
  group.add(sky)
  const sun = new DirectionalLight(0xffdfb0, 3.1)
  sun.position.set(12, 15, -9)
  sun.castShadow = true
  sun.shadow.mapSize.set(2048, 2048)
  Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 0.1, far: 65 })
  sun.shadow.camera.updateProjectionMatrix()
  sun.shadow.bias = -0.00015
  sun.shadow.normalBias = 0.015
  group.add(sun, new HemisphereLight(0xdaebff, 0xb69f8e, 1.45))

  const texture = curtainWall()
  const cube = new BoxGeometry()
  const batches: InstancedMesh[] = []
  function batch(material: MeshStandardMaterial, shadows: boolean) {
    const matrices: Matrix4[] = []
    const tints: Color[] = []
    function box(x: number, y: number, z: number, w: number, h: number, d: number, color: number, slope = 0) {
      matrices.push(
        new Matrix4()
          .makeRotationX(slope)
          .scale(new Vector3(w, h, d))
          .setPosition(x, y, z)
      )
      tints.push(new Color(color))
    }
    function finish() {
      const mesh = new InstancedMesh(cube, material, matrices.length)
      matrices.forEach((m, i) => {
        mesh.setMatrixAt(i, m)
        mesh.setColorAt(i, tints[i])
      })
      mesh.castShadow = mesh.receiveShadow = shadows
      group.add(mesh)
      batches.push(mesh)
    }
    return { box, finish }
  }
  const stone = batch(new MeshStandardMaterial({ roughness: 0.92 }), true)
  const metal = batch(new MeshStandardMaterial({ roughness: 0.48, metalness: 0.38 }), true)
  const glass = batch(new MeshStandardMaterial({ map: texture, roughness: 0.4 }), false)
  const city = batch(new MeshStandardMaterial({ roughness: 0.7 }), false)
  const dark = 0x27323c,
    safety = 0xf8af34
  for (const {
    center: [x, y, z],
    size: [w, h, d],
    tag
  } of solids) {
    if (tag === 'facade') glass.box(x, y, z, w, h, d, 0xf8fdff)
    else stone.box(x, y, z, w, h, d, tag === 'stair' ? 0xafb1ad : tag === 'wall' ? 0x61717b : 0x999898)
    if (tag === 'stair') {
      const top = y + h / 2
      metal.box(x, top - 0.02, z - 0.152, w, 0.04, 0.005, dark)
      metal.box(x, top + 0.001, z - 0.12, w, 0.002, 0.046, safety)
    }
  }
  // Recessed expansion joints and edge warning paint, outside the character's foot contacts.
  for (let x = -8; x <= 8; x += 2) stone.box(x, 0.001, 2.5, 0.015, 0.002, 7, 0x535859)
  for (let z = 0; z <= 4; z += 2) stone.box(0, 0.001, z, 18, 0.002, 0.015, 0x535859)
  metal.box(0, 0.002, 5.8, 18, 0.004, 0.37, dark)
  for (let x = -8.85; x < 9; x += 0.6) metal.box(x, 0.005, 5.8, 0.3, 0.002, 0.36, safety)
  for (let i = 0; i < 6; i++) {
    const z = -6.85 + i * 1.14
    metal.box(-1.83, -3.42 + (z + 6.85) * 0.6 + 0.43, z, 0.065, 1.05, 0.065, dark)
  }
  for (const h of [0.46, 0.94])
    metal.box(-1.83, -1.71 + h, -4, 0.07, 0.065, 6.85, h > 0.5 ? safety : dark, -Math.atan(0.6))

  // Dense rectangular street grid with varying setbacks, mechanical penthouses and aerials.
  const random = mulberry32(96)
  city.box(0, -130.2, 0, 850, 0.4, 850, 0x49515b)
  for (let i = -8; i <= 8; i++)
    for (let j = -8; j <= 8; j++) {
      if (!i && !j) continue
      const x = i * 41,
        z = j * 43
      const w = 18 + random() * 12,
        d = 18 + random() * 13
      const h = 25 + 135 * random() ** 1.6 + (random() < 0.13 ? 50 : 0)
      const roof = h - 130
      const tint = [0xbed0db, 0xddcebb, 0xa2bbc8, 0xf0faff][Math.floor(random() * 4)]
      glass.box(x, roof - h / 2, z, w, h, d, tint)
      city.box(x, roof, z, w + 0.3, 0.8, d + 0.3, 0x959b9c)
      city.box(x + 2, roof + 2, z - 2, w * 0.52, 4, d * 0.44, 0x808789)
      if (random() < 0.4) city.box(x + 2, roof + 9, z - 2, 0.35, 16, 0.35, dark)
      if (random() < 0.4)
        for (let k = 1; k <= 3; k++) city.box(x, roof - (h * k) / 4, z, w + 0.5, 1.4, d + 0.5, 0x818b93)
    }
  for (const item of [stone, metal, glass, city]) item.finish()

  return Object.assign(group, {
    dispose() {
      group.removeFromParent()
      if (scene.fog === fog) scene.fog = previousFog
      sun.shadow.dispose()
      skyGeometry.dispose()
      sky.material.dispose()
      for (const mesh of batches) {
        mesh.dispose()
        ;(mesh.material as MeshStandardMaterial).dispose()
      }
      texture.dispose()
      cube.dispose()
    }
  })
}
