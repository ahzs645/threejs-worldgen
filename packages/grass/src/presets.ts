/** The look of a grass field. Every {@link presets} entry is a complete GrassStyle. */
export interface GrassStyle {
  /** Blades per square metre at full density (LOD 0). */
  density: number
  /** Blade height in metres. Any height works (lawns ~0.1, meadows ~0.5, tall grass 1–3). */
  bladeHeight: number
  /** 0..1 random height spread per blade. */
  heightVariation: number
  /** Blade width at the base in metres. */
  bladeWidth: number
  /** 0..1 random width spread per blade. */
  widthVariation: number
  /** 0..1 natural droop of blades when there is no wind. */
  curvature: number
  /** Higher = less wind/interaction bending. */
  stiffness: number
  /** 0..1 how strongly blades gather into tufts that splay outwards. */
  clumping: number
  /** Tuft diameter in metres. */
  clumpSize: number
  /** Blade colour at the root (any CSS colour). */
  baseColor: string
  /** Blade colour at the tip (any CSS colour). */
  tipColor: string
  /** 0..1 per-blade brightness variation. */
  colorVariation: number
  /** 0..1 field-scale light/dark and dry patches. */
  patchiness: number
  /** 0..1 how much sunlight shines through blades when back-lit. */
  translucency: number
  /** Base surface roughness (0..1; modulated across veins and dry blades). Defaults to 0.5. */
  roughness?: number
}

const preset = (s: GrassStyle) => s

/**
 * Fifteen ready-made looks: eleven inspired by real species/ecosystems and four stylized ones. Pass a name as
 * `preset`, then override any {@link GrassStyle} field you like.
 */
export const presets = {
  // Real species (unmown, natural-looking)
  /** Kentucky Bluegrass: dense, fine, rich meadow green grass. The default. */
  kentuckyBluegrass: preset({
    density: 80,
    bladeHeight: 0.5,
    heightVariation: 0.45,
    bladeWidth: 0.038,
    widthVariation: 0.35,
    curvature: 0.5,
    stiffness: 1,
    clumping: 0.35,
    clumpSize: 0.5,
    baseColor: '#214216',
    tipColor: '#60933e',
    colorVariation: 0.16,
    patchiness: 0.45,
    translucency: 0.75,
    roughness: 0.48
  }),
  /** Perennial Ryegrass: glossy, deep green, slightly taller tufts. */
  perennialRyegrass: preset({
    density: 46,
    bladeHeight: 0.55,
    heightVariation: 0.4,
    bladeWidth: 0.055,
    widthVariation: 0.3,
    curvature: 0.3,
    stiffness: 0.9,
    clumping: 0.55,
    clumpSize: 0.5,
    baseColor: '#1f3f13',
    tipColor: '#5f9435',
    colorVariation: 0.13,
    patchiness: 0.35,
    translucency: 0.64,
    roughness: 0.44
  }),
  /** Tall Fescue: coarse, wide blades in strong clumps, up to knee height. */
  tallFescue: preset({
    density: 30,
    bladeHeight: 0.85,
    heightVariation: 0.45,
    bladeWidth: 0.075,
    widthVariation: 0.35,
    curvature: 0.45,
    stiffness: 1.1,
    clumping: 0.7,
    clumpSize: 0.6,
    baseColor: '#274117',
    tipColor: '#849e46',
    colorVariation: 0.16,
    patchiness: 0.5,
    translucency: 0.6,
    roughness: 0.52
  }),
  /** Bermuda Grass: very dense, short, fine-bladed turf. */
  bermudaGrass: preset({
    density: 90,
    bladeHeight: 0.24,
    heightVariation: 0.3,
    bladeWidth: 0.03,
    widthVariation: 0.25,
    curvature: 0.25,
    stiffness: 1.4,
    clumping: 0.2,
    clumpSize: 0.3,
    baseColor: '#284c17',
    tipColor: '#7ca845',
    colorVariation: 0.11,
    patchiness: 0.4,
    translucency: 0.5,
    roughness: 0.5
  }),
  /** Zoysia Grass: short, stiff, carpet-like lawn grass. */
  zoysiaGrass: preset({
    density: 95,
    bladeHeight: 0.18,
    heightVariation: 0.25,
    bladeWidth: 0.032,
    widthVariation: 0.2,
    curvature: 0.2,
    stiffness: 1.8,
    clumping: 0.15,
    clumpSize: 0.25,
    baseColor: '#2a4d1b',
    tipColor: '#75a346',
    colorVariation: 0.09,
    patchiness: 0.3,
    translucency: 0.4,
    roughness: 0.54
  }),
  /** St. Augustine Grass: broad, arching, deep subtropical green blades. */
  stAugustineGrass: preset({
    density: 34,
    bladeHeight: 0.32,
    heightVariation: 0.3,
    bladeWidth: 0.064,
    widthVariation: 0.25,
    curvature: 0.38,
    stiffness: 1.4,
    clumping: 0.35,
    clumpSize: 0.4,
    baseColor: '#214516',
    tipColor: '#588f35',
    colorVariation: 0.11,
    patchiness: 0.35,
    translucency: 0.5,
    roughness: 0.6
  }),
  /** Buffalo Grass: short, curly, sage-green prairie grass. */
  buffaloGrass: preset({
    density: 60,
    bladeHeight: 0.28,
    heightVariation: 0.4,
    bladeWidth: 0.03,
    widthVariation: 0.25,
    curvature: 0.7,
    stiffness: 1.1,
    clumping: 0.5,
    clumpSize: 0.35,
    baseColor: '#475237',
    tipColor: '#a2aa76',
    colorVariation: 0.15,
    patchiness: 0.5,
    translucency: 0.4,
    roughness: 0.58
  }),
  /** Fine Fescue: very thin, floppy, muted sage-green blades. */
  fineFescue: preset({
    density: 72,
    bladeHeight: 0.6,
    heightVariation: 0.5,
    bladeWidth: 0.026,
    widthVariation: 0.2,
    curvature: 0.75,
    stiffness: 0.7,
    clumping: 0.65,
    clumpSize: 0.4,
    baseColor: '#2b421f',
    tipColor: '#759055',
    colorVariation: 0.15,
    patchiness: 0.4,
    translucency: 0.56,
    roughness: 0.54
  }),
  /** Utah Steppe: sparse, clumpy warm olive-sage to straw-ochre desert steppe bunchgrass. */
  utahSteppe: preset({
    density: 64,
    bladeHeight: 0.34,
    heightVariation: 0.5,
    bladeWidth: 0.052,
    widthVariation: 0.32,
    curvature: 0.85,
    stiffness: 1.05,
    clumping: 0.86,
    clumpSize: 0.65,
    baseColor: '#7b7f4c',
    tipColor: '#dfc87d',
    colorVariation: 0.16,
    patchiness: 0.45,
    translucency: 0.62,
    roughness: 0.56
  }),
  /** Plains Prairie: sweeping Great Plains mixed prairie grass with a golden-green seasonal gradient. */
  plainsPrairie: preset({
    density: 42,
    bladeHeight: 0.65,
    heightVariation: 0.45,
    bladeWidth: 0.042,
    widthVariation: 0.3,
    curvature: 0.55,
    stiffness: 0.85,
    clumping: 0.52,
    clumpSize: 0.5,
    baseColor: '#354c1e',
    tipColor: '#b7a84f',
    colorVariation: 0.17,
    patchiness: 0.48,
    translucency: 0.76,
    roughness: 0.52
  }),
  /** Ground Cover: short, soft, low-contrast universal turf that preserves paths, buildings and vistas. */
  groundCover: preset({
    density: 45,
    bladeHeight: 0.16,
    heightVariation: 0.28,
    bladeWidth: 0.032,
    widthVariation: 0.22,
    curvature: 0.35,
    stiffness: 1.3,
    clumping: 0.25,
    clumpSize: 0.35,
    baseColor: '#394f26',
    tipColor: '#627d42',
    colorVariation: 0.1,
    patchiness: 0.28,
    translucency: 0.42,
    roughness: 0.56
  }),
  // Stylized
  /** Toon Meadow (stylized): wide, saturated, bright green blades. */
  toonMeadow: preset({
    density: 32,
    bladeHeight: 0.55,
    heightVariation: 0.3,
    bladeWidth: 0.09,
    widthVariation: 0.2,
    curvature: 0.3,
    stiffness: 0.8,
    clumping: 0.3,
    clumpSize: 0.5,
    baseColor: '#1f8a2a',
    tipColor: '#a6f25c',
    colorVariation: 0.12,
    patchiness: 0.2,
    translucency: 0.9,
    roughness: 0.52
  }),
  /** Golden Savanna (stylized): tall, dry, golden grass. */
  goldenSavanna: preset({
    density: 32,
    bladeHeight: 1.0,
    heightVariation: 0.45,
    bladeWidth: 0.045,
    widthVariation: 0.3,
    curvature: 0.5,
    stiffness: 0.7,
    clumping: 0.6,
    clumpSize: 0.6,
    baseColor: '#6b5022',
    tipColor: '#dfc06c',
    colorVariation: 0.18,
    patchiness: 0.35,
    translucency: 0.85,
    roughness: 0.56
  }),
  /** Autumn Haze (stylized): olive-to-ochre autumn field. */
  autumnHaze: preset({
    density: 34,
    bladeHeight: 0.5,
    heightVariation: 0.4,
    bladeWidth: 0.05,
    widthVariation: 0.3,
    curvature: 0.45,
    stiffness: 0.9,
    clumping: 0.5,
    clumpSize: 0.5,
    baseColor: '#4a3214',
    tipColor: '#b39143',
    colorVariation: 0.22,
    patchiness: 0.5,
    translucency: 0.7,
    roughness: 0.56
  }),
  /** Frostbite (stylized): pale, frosted silver-white grass. */
  frostbite: preset({
    density: 38,
    bladeHeight: 0.45,
    heightVariation: 0.4,
    bladeWidth: 0.04,
    widthVariation: 0.3,
    curvature: 0.35,
    stiffness: 1.5,
    clumping: 0.6,
    clumpSize: 0.45,
    baseColor: '#3e5462',
    tipColor: '#e4eef0',
    colorVariation: 0.1,
    patchiness: 0.25,
    translucency: 0.5,
    roughness: 0.46
  })
}

/** Name of one of the built-in {@link presets}. */
export type PresetName = keyof typeof presets
