import { existsSync, readFileSync } from 'node:fs'

/**
 * True when a Blender pipeline JSON under scripts/blender/assets/ is really on disk. Those files are tracked through
 * Git LFS, so a clone without `git lfs pull` (CI included) has a text pointer at the path instead of the asset.
 */
export const hasRealAsset = (path: string): boolean =>
  existsSync(path) && !readFileSync(path, 'utf8').startsWith('version https://git-lfs')
