import { noise3, smoothstep } from './noise.ts'

/** Distances (× `detailDistance`) between which the mid detail band fades out. */
export const MID_DETAIL_BAND = { fadeStart: 3, fadeEnd: 14 } as const

/** Pixel footprint (fraction of a wavelength) below which a noise octave is drawn at full strength. */
export const OCTAVE_FULL = 0.25

/** Pixel footprint (fraction of a wavelength) at which a noise octave has faded to zero (Nyquist). */
export const OCTAVE_ZERO = 0.5

/** Far-detail octaves: wavelength in metres and relative amplitude (amplitudes sum to 1). */
export const FAR_DETAIL_OCTAVES = [
  { wavelength: 2400, amplitude: 0.5 },
  { wavelength: 760, amplitude: 0.3 },
  { wavelength: 240, amplitude: 0.2 }
] as const

/**
 * Formation-scale rock bedding: wavelength in metres of height and relative amplitude. The shader's strata beds
 * (24 m and finer) are gone once a pixel covers 12 m, which left mountains seen from 5-50 km as flat rock; these
 * beds are each band-limited by {@link octaveWeight} on the pixel footprint, so one of them is always resolved.
 */
export const FORMATION_BEDS = [
  { wavelength: 62, amplitude: 0.4 },
  { wavelength: 170, amplitude: 0.35 },
  { wavelength: 440, amplitude: 0.25 }
] as const

/** Wavelength in metres of the broadest hill-break octave (the mid band's slope-scale relief). */
export const HILL_BREAK_WAVELENGTH = 1 / 0.036

/**
 * Hill-break relief octaves: wavelength in metres, relative amplitude, noise-space offset, and whether the octave is
 * ridged (`1 - |n|`). Each is weighted by {@link bumpOctaveWeight} on the pixel footprint, so a crest seen edge-on
 * (metres per pixel) drops the relief it cannot resolve instead of shading it as a dotted line through the bump.
 */
export const HILL_BREAK_OCTAVES = [
  { wavelength: HILL_BREAK_WAVELENGTH, amplitude: 0.4, offset: 0, ridged: false },
  { wavelength: HILL_BREAK_WAVELENGTH / 2.7, amplitude: 0.35, offset: 7.1, ridged: false },
  { wavelength: HILL_BREAK_WAVELENGTH / 1.85, amplitude: 0.58, offset: 11.3, ridged: true },
  { wavelength: HILL_BREAK_WAVELENGTH / 4.8, amplitude: 0.42, offset: 3.3, ridged: false }
] as const

/**
 * Period in metres of the far-detail coordinates. Chunk centres are reduced modulo it to stay in
 * float32 range (see {@link farDetailOffset}); 256 km keeps the wrap out of an aerial frame and is 64× the
 * old 4 km detail period (which would have seamed every 4 km).
 */
export const FAR_DETAIL_PERIOD = 262_144

/**
 * A chunk's far-detail offset: its centre (one axis, metres) wrapped into [−period/2, period/2). The shader's
 * noise is not periodic, so the wrap is a seam; centring it puts that seam ±131 km out instead of through the
 * plane origin and a planet's axes, where `centre mod period` drew a straight tone line (biomes #90).
 */
export function farDetailOffset(center: number): number {
  const half = FAR_DETAIL_PERIOD / 2
  return ((((center + half) % FAR_DETAIL_PERIOD) + FAR_DETAIL_PERIOD) % FAR_DETAIL_PERIOD) - half
}

/**
 * Period in metres of the near and mid detail coordinates: a chunk's centre is reduced modulo it (see
 * {@link detailOffset}), which keeps the 8 cm octaves precise in float32 anywhere on a world. Every octave and detail
 * texture tiles on it ({@link detailCycles}), so the jump where a centre crosses a multiple of it lands on the same
 * noise and draws no line (biomes #93).
 */
export const DETAIL_PERIOD = 4096

/** A chunk's near-detail offset: its centre (one axis, metres) modulo {@link DETAIL_PERIOD}, in [0, period). */
export function detailOffset(center: number): number {
  return ((center % DETAIL_PERIOD) + DETAIL_PERIOD) % DETAIL_PERIOD
}

/**
 * Whole cycles per {@link DETAIL_PERIOD} of a near-detail octave of `frequency` cycles per metre, rounded to a
 * multiple of `step` (at least one step). The shader scales its coordinate to this many cycles and wraps the noise
 * lattice (or the texture repeat) at it, so the octave tiles on the period and a wrapped coordinate is continuous.
 */
export function detailCycles(frequency: number, step = 1): number {
  return Math.max(1, Math.round((frequency * DETAIL_PERIOD) / step)) * step
}

/**
 * A chunk's voxel-grid offset: its centre (one axis, metres) modulo a whole number of `size` voxels close to
 * {@link DETAIL_PERIOD}. The shader snaps chunk-local position + this offset to the voxel lattice, so every chunk
 * snaps a shared world point to the same world lattice point (no cracks at chunk seams) and the coordinate stays
 * small enough for float32.
 */
export function voxelOffset(center: number, size: number): number {
  const period = size * Math.max(1, Math.round(DETAIL_PERIOD / size))
  return ((center % period) + period) % period
}

/** Seed of the CPU mirror of the far-detail field; the shader uses `mx_noise_float` instead. */
const FAR_DETAIL_SEED = 5171

/**
 * Weight of a noise octave of `wavelength` metres when one pixel covers `footprint` metres. Full
 * while the footprint is under a quarter wavelength, zero by half a wavelength, so octaves finer
 * than the pixels fade out instead of aliasing.
 */
export function octaveWeight(wavelength: number, footprint: number): number {
  return 1 - smoothstep(wavelength * OCTAVE_FULL, wavelength * OCTAVE_ZERO, footprint)
}

/**
 * Footprint multiplier for octaves that feed the terrain's screen-space bump. The bump differentiates the height
 * across a pixel quad, which needs several samples per wavelength where colour needs two, so a bump octave is full
 * up to 1/16 of its wavelength per pixel and gone by 1/8 (see {@link bumpOctaveWeight}).
 */
export const BUMP_OVERSAMPLE = 4

/** {@link octaveWeight} for an octave that feeds the screen-space bump: band-limited {@link BUMP_OVERSAMPLE}× sooner. */
export function bumpOctaveWeight(wavelength: number, footprint: number): number {
  return octaveWeight(wavelength, footprint * BUMP_OVERSAMPLE)
}

/** Opacity of the near (metre-scale) detail layer at `distance` metres from the camera. */
export function nearWeight(distance: number, detailDistance: number): number {
  return smoothstep(detailDistance, detailDistance * 0.25, distance)
}

/** Opacity of the mid (tens-to-hundreds of metres) detail layer at `distance` metres. */
export function midWeight(distance: number, detailDistance: number): number {
  return smoothstep(detailDistance * MID_DETAIL_BAND.fadeEnd, detailDistance * MID_DETAIL_BAND.fadeStart, distance)
}

/**
 * Opacity of the far (kilometre-scale) detail layer at `distance` metres: the complement of
 * {@link midWeight}, so the mid and far layers hand over without a gap or a double-strength overlap.
 */
export function farWeight(distance: number, detailDistance: number): number {
  return 1 - midWeight(distance, detailDistance)
}

/**
 * CPU mirror of the shader's far-detail field: the {@link FAR_DETAIL_OCTAVES} sum at a **world**
 * position, each octave attenuated by {@link octaveWeight} for the local pixel footprint. Takes
 * world coordinates only (never chunk-local ones), so the same point gives the same value from any
 * chunk. Returns roughly [-1, 1].
 */
export function farDetailAt(x: number, y: number, z: number, footprint: number): number {
  let sum = 0
  for (const o of FAR_DETAIL_OCTAVES) {
    const w = o.amplitude * octaveWeight(o.wavelength, footprint)
    if (w === 0) continue
    sum += w * noise3(FAR_DETAIL_SEED, x / o.wavelength, y / o.wavelength, z / o.wavelength)
  }
  return sum
}
