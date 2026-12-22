/** Metres in world space. The stair rises toward +Z. Its top tread meets the roof exactly at z = -1. */
export interface RooftopSolid {
  center: [number, number, number]
  size: [number, number, number]
  tag: 'stair' | 'roof' | 'floor' | 'facade' | 'wall'
}

export const solids: RooftopSolid[] = [
  { tag: 'facade', center: [0, -67, -3.5], size: [18, 126, 19] },
  { tag: 'floor', center: [0, -3.8, -7], size: [18, 0.4, 12] },
  { tag: 'roof', center: [0, -0.18, 2.5], size: [18, 0.36, 7] },
  { tag: 'wall', center: [0, -1.98, 2.5], size: [18, 3.24, 7] },
  { tag: 'floor', center: [0, -3.8, 2.5], size: [18, 0.4, 7] },
  { tag: 'roof', center: [-6.9, -0.18, -7], size: [4.2, 0.36, 12] },
  { tag: 'wall', center: [-4.92, -1.425, -7], size: [0.24, 4.35, 12] },
  { tag: 'wall', center: [2.1, -1.425, -12.88], size: [13.8, 4.35, 0.24] },
  ...Array.from({ length: 20 }, (_, i): RooftopSolid => {
    const height = (i + 1) * 0.18
    return { tag: 'stair', center: [0, -3.6 + height / 2, -7 + (i + 0.5) * 0.3], size: [3.6, height, 0.3] }
  })
]
