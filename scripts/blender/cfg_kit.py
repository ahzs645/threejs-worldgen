"""Photoreal PBR material library and linked architectural component kit for the dual-grid tileset.

All materials go through `toon_kit.mat()` (baked CC0 + procedural PNG PBR textures, 1:1 glTF 2.0
compatible, zero unbaked procedural shader nodes). Never edits or imports `building_types.py`,
`suburban_types.py`, `rural_types.py`, `rural.py`, or `city_street.py`.

Coordinate convention (Blender Z-up, converted to glTF +Y-up on export via `export_yup=True`):
  - Spot bounds: `X in [-1.50, +1.50]`, `Y in [-1.50, +1.50]`, `Z in [0.00, 3.20]`
  - Shell thickness: `SHELL_T = 0.28 m`
  - Half-edge components span `X in [-0.75, +0.75]` with exterior face at `Y = 0.0` (facing `-Y`)
    and solid backing in `Y in [0.0, +SHELL_T]`, so all 4 orientations use pure rigid Z-rotations
    (`0, pi/2, pi, -pi/2`) with `scale = (1, 1, 1)` and zero winding inversions.
  - Corner components are authored in canonical quadrant `(cx=0, cz=0)` -> `X < 0, Y > 0`
    (exterior facing `+X` and `-Y`), rotated rigidly for all 4 quadrants.
"""

import hashlib
import json
import math
import os
import re
import sys

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bake as BAKE  # noqa: E402
import cfg_math as CM  # noqa: E402
import toon_kit as K  # noqa: E402

HALF_W = CM.HALF_W          # 1.50 m
HALF_H = CM.HALF_H          # 1.60 m
CELL_W = CM.CELL_W          # 3.00 m
CELL_H = CM.CELL_H          # 3.20 m
T = CM.SHELL_T              # 0.28 m
BAND_Z_EPS = CM.BAND_Z_EPS  # 0.015 m

# Architectural trim constants (strictly face-local on spot boundaries!)
# Note: STRING_Z0 = 0.002 m sits strictly above SLICE_INSET = 0.0005 m so ny border profile
# stays invariant while eliminating the 3 cm brick sliver visible below the belt course!
STRING_Z0 = 0.002
STRING_Z1 = 0.12
STRING_PROJ = 0.048

CORNICE_Z0 = 1.38
CORNICE_Z1 = HALF_H         # 1.60
CORNICE_PROJ = 0.16

PARAPET_TOP_Z = 2.26
COPING_TOP_Z = 2.34
COPING_OUT = 0.06
COPING_IN = 0.04
FLASH_H = 0.12
FLASH_W = 0.05

CURB_H = 0.20               # Setback water-table curb height above Z=1.60
CURB_PROJ = 0.075

DRIP_H = 0.16               # Overhang soffit fascia height above Z=1.60
DRIP_PROJ = 0.06

# Half-span of an octant along X or Y
OCT_HALF = HALF_W * 0.5     # 0.75 m


# ---- Dark, low-contrast, angular 1-3 cm crushed roof ballast membrane (zero 30 m sparkle) -------------------------

def make_roof_ballast_material(name, tile=(3.0, 3.0), size=1024):
    """Build a GLB-safe baked PBR dark built-up tar-and-gravel roof ballast material.

    Uses irregular angular crushed mineral aggregate (~1-3 cm chips at 2.93 mm/px over a 3.0 m tile)
    with flat cleaved fracture facets (not rounded cobbles) and a dark, neutral, low-contrast
    charcoal-slate albedo (zero sub-pixel sparkle or moire at 30 m, stays neutral grey in shadow).
    Exports 1:1 to glTF 2.0 PBR (Base Color + ORM + OpenGL Normal + KHR_texture_transform).
    """
    if name in K._mats:
        cached = K._mats[name]
        try:
            if cached.name in bpy.data.materials:
                return cached
        except ReferenceError:
            pass
        K._mats.pop(name, None)

    tile_u, tile_v = float(tile[0]), float(tile[1])
    spec = {
        "v": 6,
        "kind": "roof_ballast_v4_angular_ballast",
        "name": name,
        "tile": [round(tile_u, 3), round(tile_v, 3)],
        "size": int(size),
    }
    digest = hashlib.sha256(json.dumps(spec, sort_keys=True).encode("utf-8")).hexdigest()[:12]
    slug = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_") or "roof_ballast"
    stem = f"{slug}_{digest}"
    os.makedirs(BAKE.BAKED_DIR, exist_ok=True)
    p_base = os.path.join(BAKE.BAKED_DIR, f"{stem}_basecolor.png")
    p_orm = os.path.join(BAKE.BAKED_DIR, f"{stem}_orm.png")
    p_norm = os.path.join(BAKE.BAKED_DIR, f"{stem}_normal.png")

    if not (os.path.exists(p_base) and os.path.exists(p_orm) and os.path.exists(p_norm)):
        seed = int(digest[:8], 16)
        u = (np.arange(size, dtype=np.float32) + 0.5) / size
        v = (np.arange(size, dtype=np.float32) + 0.5) / size
        U, V = np.meshgrid(u, v)

        # Gentle tileable domain warp breaks grid regularity so crushed chips have irregular angular outlines
        warp_u = (BAKE._tileable_fbm(size, base_freq=28, octaves=2, seed=seed + 13) - 0.5) * 0.0045
        warp_v = (BAKE._tileable_fbm(size, base_freq=28, octaves=2, seed=seed + 29) - 0.5) * 0.0045
        Uw = (U + warp_u) % 1.0
        Vw = (V + warp_v) % 1.0

        def _tileable_angular_chips(ncells, p_seed):
            """Vectorized seamlessly tileable angular crushed-stone ballast (cleaved flat facets, irregular chips)."""
            gx = Uw * ncells
            gy = Vw * ncells
            ix = np.floor(gx).astype(np.int32)
            iy = np.floor(gy).astype(np.int32)
            fx = gx - ix
            fy = gy - iy
            d1 = np.full((size, size), 10.0, dtype=np.float32)
            d2 = np.full((size, size), 10.0, dtype=np.float32)
            tone = np.zeros((size, size), dtype=np.float32)
            facet_h = np.zeros((size, size), dtype=np.float32)
            for oy in (-1, 0, 1):
                ny = (iy + oy) % ncells
                for ox in (-1, 0, 1):
                    nx = (ix + ox) % ncells
                    jx = 0.08 + 0.84 * BAKE._cell_hash(nx, ny, p_seed)
                    jy = 0.08 + 0.84 * BAKE._cell_hash(nx, ny, p_seed + 17)
                    dx = (ox + jx) - fx
                    dy = (oy + jy) - fy
                    # Per-chip random orientation & elongation -> angular elongated crushed stone chips
                    ang = BAKE._cell_hash(nx, ny, p_seed + 53) * math.pi
                    ca, sa = np.cos(ang), np.sin(ang)
                    aspect = 1.0 + 0.52 * BAKE._cell_hash(nx, ny, p_seed + 71)
                    rx = dx * ca + dy * sa
                    ry = (-dx * sa + dy * ca) * aspect
                    # Slightly faceted Minkowski-like metric (mix of Euclidean + L1) for crisp polygonal corners
                    d_euc = np.sqrt(rx * rx + ry * ry)
                    d_oct = np.maximum(np.abs(rx), np.abs(ry)) * 0.72 + (np.abs(rx) + np.abs(ry)) * 0.28
                    d = 0.65 * d_euc + 0.35 * d_oct
                    closer = d < d1
                    d2 = np.where(closer, d1, np.minimum(d2, d))
                    d1 = np.where(closer, d, d1)
                    ct = BAKE._cell_hash(nx, ny, p_seed + 41)
                    # Flat tilted fracture plane per crushed stone chip
                    sx = (BAKE._cell_hash(nx, ny, p_seed + 89) - 0.5) * 0.55
                    sy = (BAKE._cell_hash(nx, ny, p_seed + 103) - 0.5) * 0.55
                    base_elev = 0.64 + 0.26 * BAKE._cell_hash(nx, ny, p_seed + 127)
                    plane = np.clip(base_elev + sx * dx + sy * dy, 0.32, 1.0)
                    tone = np.where(closer, ct, tone)
                    facet_h = np.where(closer, plane, facet_h)
            # Crisp angular ridge drop-off between neighboring crushed chips (no smooth puffy domes!)
            edge = np.clip((d2 - d1) / 0.16, 0.0, 1.0)
            chip_h = facet_h * (0.18 + 0.82 * np.power(edge, 0.55))
            return chip_h, edge, tone

        # Crushed roof ballast: primary ~2.2 cm angular chips (136/3m) + secondary ~1.4 cm fine aggregate bed (216/3m)
        h_pri, edge_pri, tone_pri = _tileable_angular_chips(136, seed + 101)
        h_sec, _edge_sec, tone_sec = _tileable_angular_chips(216, seed + 211)
        macro = BAKE._tileable_fbm(size, base_freq=2, octaves=2, seed=seed + 1) - 0.5
        broad = BAKE._tileable_fbm(size, base_freq=6, octaves=2, seed=seed + 7) - 0.5
        grit = BAKE._tileable_fbm(size, base_freq=96, octaves=2, seed=seed + 37) - 0.5

        use_pri = h_pri >= 0.72 * h_sec
        ballast_h = np.where(use_pri, h_pri, 0.72 * h_sec)
        ballast_tone = np.where(use_pri, tone_pri, tone_sec)
        crevice = 1.0 - np.clip(ballast_h * 1.38, 0.0, 1.0)

        # Calibrated dark, neutral charcoal-slate roof ballast (tight low contrast -> calm & zero sparkle at 30 m,
        # neutral hue -> never turns blue-black in cool sky shadow!).
        target = np.array((0.124, 0.123, 0.122), dtype=np.float32).reshape(1, 1, 3)
        stone_mod = (
            (0.89 + 0.22 * ballast_tone)
            * (1.0 - 0.20 * crevice)
            * (1.0 + 0.08 * macro + 0.06 * broad + 0.05 * grit)
        )
        # Subtle muted basalt/granite mineral tint variation across crushed chips
        warm = 1.0 + 0.038 * (ballast_tone - 0.5)
        cool = 1.0 - 0.032 * (ballast_tone - 0.5)
        chroma = np.stack([warm, np.ones_like(warm), cool], axis=-1)

        ao = np.clip(1.0 - 0.26 * crevice + 0.03 * broad, 0.72, 1.0).astype(np.float32)
        base_lin = np.clip(target * stone_mod[:, :, None] * chroma * (0.82 + 0.18 * ao[:, :, None]), 0.052, 0.195)
        rough_map = np.clip(0.93 + 0.04 * crevice - 0.03 * (ballast_tone - 0.5) + 0.03 * macro, 0.87, 0.98).astype(np.float32)
        metal_map = np.zeros((size, size), dtype=np.float32)

        height = (0.0022 * ballast_h + 0.00055 * broad + 0.00025 * grit).astype(np.float32)
        normal = BAKE._height_to_normal(height, tile_u, tile_v, strength=1.0)

        base_u8 = np.clip(np.round(BAKE._linear_to_srgb(base_lin) * 255.0), 0, 255).astype(np.uint8)
        orm_u8 = np.clip(np.round(np.stack([ao, rough_map, metal_map], axis=-1) * 255.0), 0, 255).astype(np.uint8)
        norm_u8 = np.clip(np.round((normal * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
        BAKE._write_png_rgb(p_base, base_u8)
        BAKE._write_png_rgb(p_orm, orm_u8)
        BAKE._write_png_rgb(p_norm, norm_u8)

    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (620, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (300, 0)
    bsdf.inputs["IOR"].default_value = 1.45
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    tc.location = (-760, 0)
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.location = (-540, 0)
    mp.inputs["Scale"].default_value = (1.0 / tile_u, 1.0 / tile_v, 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    tex_col = nt.nodes.new("ShaderNodeTexImage")
    tex_col.name = "BaseColorTex"
    tex_col.location = (-240, 260)
    tex_col.image = K._load_baked_image(p_base, "sRGB")
    nt.links.new(mp.outputs["Vector"], tex_col.inputs["Vector"])
    nt.links.new(tex_col.outputs["Color"], bsdf.inputs["Base Color"])

    tex_orm = nt.nodes.new("ShaderNodeTexImage")
    tex_orm.name = "ORMTex"
    tex_orm.location = (-240, -20)
    tex_orm.image = K._load_baked_image(p_orm, "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_orm.inputs["Vector"])
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    sep.mode = "RGB"
    sep.location = (40, -20)
    nt.links.new(tex_orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    gltf_out = nt.nodes.new("ShaderNodeGroup")
    gltf_out.node_tree = K._get_gltf_output_group()
    gltf_out.location = (300, -340)
    nt.links.new(sep.outputs["Red"], gltf_out.inputs["Occlusion"])

    tex_nor = nt.nodes.new("ShaderNodeTexImage")
    tex_nor.name = "NormalTex"
    tex_nor.location = (-240, -300)
    tex_nor.image = K._load_baked_image(p_norm, "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_nor.inputs["Vector"])
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.space = "TANGENT"
    nmap.location = (40, -300)
    nmap.inputs["Strength"].default_value = 0.55
    nt.links.new(tex_nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    K._mats[name] = m
    return m


# ---- Dressed Triassic brownstone sandstone PBR material (sandstone grain + running-bond block joints) -------------

def make_brownstone_sandstone_material(
    name,
    base_rgb=(0.245, 0.138, 0.088),
    mortar_rgb=(0.125, 0.082, 0.058),
    blocks=True,
    rusticated=False,
    tile=(1.5, 1.6),
    size=512,
):
    """Build a GLB-safe baked PBR brownstone sandstone material with real sedimentary grain & block joints.

    Uses cell-periodic running-bond ashlar blocks (`tile=(1.5, 1.6)` -> 0.75 m wide x 0.40 m courses,
    dividing 3.0 m x 3.2 m cleanly with zero tile-border UV seams), horizontal sandstone bedding,
    fine quartz sandpaper grain, recessed mortar joints with drafted edge bevels, and matte roughness
    (zero plastic sheen, zero camo noise).
    """
    if name in K._mats:
        cached = K._mats[name]
        try:
            if cached.name in bpy.data.materials:
                return cached
        except ReferenceError:
            pass
        K._mats.pop(name, None)

    tile_u, tile_v = float(tile[0]), float(tile[1])
    spec = {
        "v": 1,
        "kind": "brownstone_sandstone_v1",
        "name": name,
        "base": [round(float(c), 4) for c in base_rgb],
        "mortar": [round(float(c), 4) for c in mortar_rgb] if mortar_rgb else None,
        "blocks": bool(blocks),
        "rusticated": bool(rusticated),
        "tile": [round(tile_u, 3), round(tile_v, 3)],
        "size": int(size),
    }
    digest = hashlib.sha256(json.dumps(spec, sort_keys=True).encode("utf-8")).hexdigest()[:12]
    slug = re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_") or "brownstone"
    stem = f"{slug}_{digest}"
    os.makedirs(BAKE.BAKED_DIR, exist_ok=True)
    p_base = os.path.join(BAKE.BAKED_DIR, f"{stem}_basecolor.png")
    p_orm = os.path.join(BAKE.BAKED_DIR, f"{stem}_orm.png")
    p_norm = os.path.join(BAKE.BAKED_DIR, f"{stem}_normal.png")

    if not (os.path.exists(p_base) and os.path.exists(p_orm) and os.path.exists(p_norm)):
        seed = int(digest[:8], 16)
        u = (np.arange(size, dtype=np.float32) + 0.5) / size
        v = (np.arange(size, dtype=np.float32) + 0.5) / size
        U, V = np.meshgrid(u, v)

        # Authentic arkosic brownstone sandstone texture:
        # 1. Fine horizontal sedimentary bedding strata (stretched horizontally)
        bedding = BAKE._tileable_fbm(size, base_freq=10, octaves=3, seed=seed + 11, stretch=(0.35, 3.2)) - 0.5
        # 2. Fine mineral quartz/sandstone sandpaper micro-grain (tactile matte stone, never smooth plastic)
        sand_med = BAKE._tileable_fbm(size, base_freq=36, octaves=2, seed=seed + 23) - 0.5
        sand_fine = BAKE._tileable_fbm(size, base_freq=84, octaves=2, seed=seed + 41) - 0.5
        # Subtle pixel-scale mineral sparkle-free speckle (very low amplitude +/-2.5%)
        rng = np.random.default_rng(seed + 59)
        micro_grit = rng.uniform(-0.5, 0.5, size=(size, size)).astype(np.float32)
        # Gentle vertical architectural rain-wash (strictly restrained, zero camo blotches!)
        wash = BAKE._tileable_fbm(size, base_freq=4, octaves=2, seed=seed + 73, stretch=(2.0, 0.5)) - 0.5

        joint_mask = np.zeros((size, size), dtype=np.float32)
        block_tone = np.ones((size, size), dtype=np.float32)
        block_warm = np.zeros((size, size), dtype=np.float32)
        block_h = np.zeros((size, size), dtype=np.float32)
        ao_joint = np.ones((size, size), dtype=np.float32)

        if blocks:
            # Dressed brownstone ashlar: 4 courses per 1.6 m (0.40 m tall) x 2 blocks per 1.5 m (0.75 m wide)
            rows = max(2, int(round(tile_v / 0.40)))
            cols = max(2, int(round(tile_u / 0.75)))
            rv = V * rows
            iy = np.floor(rv).astype(np.int32) % rows
            # Half-block running-bond stagger with subtle per-course phase offset (strictly tile-periodic!)
            row_shift = (iy % 2) * 0.5 + (BAKE._cell_hash(np.zeros_like(iy), iy, seed + 5) - 0.5) * 0.10
            ru = U * cols + row_shift
            ix = np.floor(ru).astype(np.int32) % cols
            fu = ru - np.floor(ru)
            fv = rv - np.floor(rv)

            # Recessed mortar joints (~10 mm on upper dressed ashlar, ~14 mm deeper V-channel on rusticated base)
            jt_m = 0.0075 if rusticated else 0.0052
            mw_u = jt_m / max(tile_u / cols, 0.25)
            mw_v = jt_m / max(tile_v / rows, 0.20)
            edge_u = np.minimum(fu, 1.0 - fu)
            edge_v = np.minimum(fv, 1.0 - fv)

            # Slight organic stone-edge chip irregularity along joints (~1.5 mm)
            chip_n = (sand_med * 0.65 + sand_fine * 0.35) * (0.0030 / max(tile_v / rows, 0.20))
            mu = np.clip((mw_u - (edge_u + chip_n * 0.5)) / max(mw_u * 0.42, 1e-4), 0.0, 1.0)
            mv = np.clip((mw_v - (edge_v + chip_n)) / max(mw_v * 0.42, 1e-4), 0.0, 1.0)
            joint_mask = np.maximum(mu, mv)

            # Drafted stone bevel around every ashlar block (catches raking sunlight cleanly!)
            bev_m = 0.026 if rusticated else 0.015
            bw_u = bev_m / max(tile_u / cols, 0.25)
            bw_v = bev_m / max(tile_v / rows, 0.20)
            bu = np.clip((edge_u - mw_u) / max(bw_u, 1e-4), 0.0, 1.0)
            bv = np.clip((edge_v - mw_v) / max(bw_v, 1e-4), 0.0, 1.0)
            bevel_face = np.minimum(bu, bv)

            # Per-block iron-oxide sandstone mineral variation (+/-10% value, subtle warm/cool russet shift)
            bh = BAKE._cell_hash(ix, iy, seed + 17)
            bh2 = BAKE._cell_hash(ix, iy, seed + 31)
            block_tone = 0.90 + 0.20 * bh
            block_warm = (bh2 - 0.5) * 0.09
            # Subtle per-block horizontal bedding phase variation so strata don't run unbroken across joints
            bed_phase = BAKE._cell_hash(ix, iy, seed + 47)
            bedding_blk = BAKE._tileable_fbm(size, base_freq=14, octaves=2, seed=seed + 91, stretch=(0.40, 2.8)) - 0.5
            bedding = np.where(bed_phase > 0.5, bedding, bedding_blk)

            # Subtle quarry-faced pillowing on rusticated ground-floor brownstone base
            if rusticated:
                pillow = np.sin(np.clip(bu, 0.0, 1.0) * math.pi * 0.5) * np.sin(np.clip(bv, 0.0, 1.0) * math.pi * 0.5)
                quarry = (BAKE._tileable_fbm(size, base_freq=18, octaves=3, seed=seed + 109) - 0.5) * 0.0024
                block_h = (1.0 - joint_mask) * (0.0038 + 0.0052 * pillow + quarry * bevel_face)
                ao_joint = 1.0 - joint_mask * 0.44 - (1.0 - bevel_face) * (1.0 - joint_mask) * 0.10
            else:
                block_h = (1.0 - joint_mask) * (0.0028 + 0.0028 * bevel_face)
                ao_joint = 1.0 - joint_mask * 0.36 - (1.0 - bevel_face) * (1.0 - joint_mask) * 0.06
            # Subtle soot/drip darkening right under each horizontal course joint
            under_lip = np.clip((0.08 - fv) / 0.08, 0.0, 1.0) * (1.0 - joint_mask)
            block_tone = block_tone * (1.0 - under_lip * 0.045)

        stone_rgb = np.array(base_rgb, dtype=np.float32).reshape(1, 1, 3)
        mort_rgb = np.array(mortar_rgb if mortar_rgb is not None else tuple(c * 0.56 for c in base_rgb), dtype=np.float32).reshape(1, 1, 3)

        # Combine sandstone grain + bedding + per-block tone
        grain_mod = 1.0 + 0.095 * bedding + 0.075 * sand_med + 0.055 * sand_fine + 0.030 * micro_grit - 0.055 * wash
        chroma = np.stack([
            1.0 + block_warm + 0.035 * bedding,
            1.0 + 0.25 * block_warm,
            1.0 - block_warm - 0.035 * bedding,
        ], axis=-1)
        stone_col = stone_rgb * (block_tone * grain_mod)[:, :, None] * chroma
        mort_col = mort_rgb * (1.0 + 0.08 * sand_fine + 0.05 * micro_grit)[:, :, None]

        jm = joint_mask[:, :, None]
        base_lin = np.clip(stone_col * (1.0 - jm) + mort_col * jm, 0.035, 0.65)
        ao = np.clip(ao_joint * (1.0 - 0.05 * np.maximum(0.0, -sand_med)), 0.52, 1.0).astype(np.float32)
        base_lin = base_lin * (0.86 + 0.14 * ao[:, :, None])

        # Matte natural sandstone roughness (0.80..0.95 — completely eliminates plastic specular sheen!)
        base_rough = 0.87 if rusticated else 0.85
        rough_map = np.clip(
            base_rough + 0.09 * joint_mask - 0.04 * bedding + 0.04 * sand_med + 0.03 * wash,
            0.78, 0.96,
        ).astype(np.float32)
        metal_map = np.zeros((size, size), dtype=np.float32)

        # Tactile sandstone normal relief: block joints + horizontal bedding + fine quartz sand grain
        grain_h = (0.00045 * bedding + 0.00050 * sand_med + 0.00032 * sand_fine + 0.00016 * micro_grit) * (1.0 - 0.7 * joint_mask)
        height = (block_h + grain_h).astype(np.float32)
        normal = BAKE._height_to_normal(height, tile_u, tile_v, strength=1.0)

        base_u8 = np.clip(np.round(BAKE._linear_to_srgb(base_lin) * 255.0), 0, 255).astype(np.uint8)
        orm_u8 = np.clip(np.round(np.stack([ao, rough_map, metal_map], axis=-1) * 255.0), 0, 255).astype(np.uint8)
        norm_u8 = np.clip(np.round((normal * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)
        BAKE._write_png_rgb(p_base, base_u8)
        BAKE._write_png_rgb(p_orm, orm_u8)
        BAKE._write_png_rgb(p_norm, norm_u8)

    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (620, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (300, 0)
    bsdf.inputs["IOR"].default_value = 1.46
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    tc.location = (-760, 0)
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.location = (-540, 0)
    mp.inputs["Scale"].default_value = (1.0 / tile_u, 1.0 / tile_v, 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    tex_col = nt.nodes.new("ShaderNodeTexImage")
    tex_col.name = "BaseColorTex"
    tex_col.location = (-240, 260)
    tex_col.image = K._load_baked_image(p_base, "sRGB")
    nt.links.new(mp.outputs["Vector"], tex_col.inputs["Vector"])
    nt.links.new(tex_col.outputs["Color"], bsdf.inputs["Base Color"])

    tex_orm = nt.nodes.new("ShaderNodeTexImage")
    tex_orm.name = "ORMTex"
    tex_orm.location = (-240, -20)
    tex_orm.image = K._load_baked_image(p_orm, "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_orm.inputs["Vector"])
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    sep.mode = "RGB"
    sep.location = (40, -20)
    nt.links.new(tex_orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    gltf_out = nt.nodes.new("ShaderNodeGroup")
    gltf_out.node_tree = K._get_gltf_output_group()
    gltf_out.location = (300, -340)
    nt.links.new(sep.outputs["Red"], gltf_out.inputs["Occlusion"])

    tex_nor = nt.nodes.new("ShaderNodeTexImage")
    tex_nor.name = "NormalTex"
    tex_nor.location = (-240, -300)
    tex_nor.image = K._load_baked_image(p_norm, "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_nor.inputs["Vector"])
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.space = "TANGENT"
    nmap.location = (40, -300)
    nmap.inputs["Strength"].default_value = 0.82 if blocks else 0.65
    nt.links.new(tex_nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    K._mats[name] = m
    return m


# ---- Shared cell-periodic PBR material library (deduped reference library) -----------------------------------------

def make_cfg_materials():
    """Return the canonical shared PBR material library for the corner-configuration tileset.

    Every material uses cell-commensurate metric tile periods (dividing 3.0 m x 3.2 m cleanly)
    and calibrated daytime photoreal albedos/roughnesses (no camo noise, no unbaked nodes).
    """
    K.set_daylight(True)
    P = K.palette()
    IP = K.interior_palette()
    M = {}

    # Primary structural masonry & architectural surfaces (tile periods divide 3.0 m x 3.2 m cleanly!)
    # Dressed limestone/granite use `concrete_panel` / `concrete` (brushed mineral grain, zero small-brick
    # double-scale masonry from castle_brick_02_white!).
    M["brick"] = K.mat(
        "CFG Historic Brick", (0.29, 0.12, 0.078), rough=0.82,
        brick=((0.55, 0.51, 0.45), 6.0), tile=(1.5, 1.6), weathering=0.34,
    )
    M["limestone"] = K.mat(
        "CFG Civic Limestone", (0.63, 0.58, 0.48), rough=0.76,
        ashlar=((0.49, 0.45, 0.38), 1.0), archetype="concrete_panel", tile=(0.75, 0.533333), weathering=0.28,
    )
    M["trim_stone"] = K.mat(
        "CFG Carved Limestone", (0.67, 0.63, 0.54), rough=0.74,
        archetype="concrete", tile=(1.5, 1.6), weathering=0.22,
    )
    M["lintel_stone"] = K.mat(
        "CFG Window Lintel Stone", (0.65, 0.61, 0.52), rough=0.74,
        archetype="concrete", tile=(1.5, 1.6), weathering=0.24,
    )
    M["plinth_granite"] = K.mat(
        "CFG Granite Plinth", (0.37, 0.36, 0.34), rough=0.78,
        archetype="concrete", tile=(1.5, 1.6), weathering=0.30,
    )
    M["soffit_concrete"] = K.mat(
        "CFG Architectural Concrete", (0.56, 0.54, 0.50), rough=0.82,
        archetype="concrete_panel", tile=(1.5, 1.5), weathering=0.26,
    )
    M["roof_membrane"] = make_roof_ballast_material("CFG Roof Gravel Deck", tile=(3.0, 3.0))
    M["interior_core"] = K.mat(
        "CFG Solid Core", (0.14, 0.135, 0.13), rough=0.92,
        archetype="concrete", tile=(1.5, 1.6), weathering=0.10, tex_size=256,
    )

    # Metals & roofing
    M["zinc_flash"] = K.mat(
        "CFG Zinc Flashing", (0.30, 0.32, 0.35), rough=0.42, metal=0.78,
        archetype="metal", tile=(1.5, 1.5), weathering=0.30,
    )
    M["iron"] = K.mat(
        "CFG Wrought Iron", (0.062, 0.066, 0.072), rough=0.46, metal=0.78,
        archetype="metal", tile=(1.5, 1.5), weathering=0.28,
    )
    M["galv_steel"] = K.mat(
        "CFG Galvanized Steel", (0.52, 0.54, 0.56), rough=0.40, metal=0.82,
        archetype="metal", tile=(1.5, 1.5), weathering=0.35,
    )
    M["galv_dark"] = K.mat(
        "CFG Dark Steel", (0.24, 0.26, 0.29), rough=0.46, metal=0.78,
        archetype="metal", tile=(1.5, 1.5), weathering=0.35,
    )
    M["copper"] = K.mat(
        "CFG Copper Patina", (0.22, 0.39, 0.32), rough=0.46, metal=0.68,
        archetype="metal", tile=(1.5, 1.5), weathering=0.32,
    )
    M["bronze"] = K.mat(
        "CFG Architectural Bronze", (0.28, 0.21, 0.12), rough=0.36, metal=0.86,
        archetype="metal", tile=(1.5, 1.5), weathering=0.22,
    )
    M["corrugated"] = K.mat(
        "CFG Corrugated Door Steel", (0.44, 0.46, 0.48), rough=0.44, metal=0.74,
        archetype="corrugated_metal", tile=(1.5, 1.6), weathering=0.32,
    )
    M["slate"] = K.mat(
        "CFG Mansard Slate", (0.17, 0.185, 0.215), rough=0.82,
        paving=((0.11, 0.12, 0.14), 1.5), archetype="shingles", tile=(1.5, 1.5), weathering=0.34,
    )

    # Wood, paint, trim, fabric
    M["trim_white"] = K.mat(
        "CFG Window Trim", (0.72, 0.70, 0.65), rough=0.48,
        archetype="stucco", tile=(1.5, 1.6), weathering=0.16, tex_size=256,
    )
    M["door_wood"] = K.mat(
        "CFG Mahogany Door", (0.23, 0.115, 0.062), rough=0.44, coat=0.22,
        archetype="wood", tile=(1.2, 1.2), weathering=0.20,
    )
    M["cedar_wood"] = K.mat(
        "CFG Cedar Stave Wood", (0.32, 0.20, 0.115), rough=0.74,
        archetype="wood", tile=(1.5, 1.5), weathering=0.38,
    )
    M["shutter_green"] = K.mat(
        "CFG Heritage Green", (0.095, 0.21, 0.145), rough=0.56,
        archetype="wood", tile=(1.2, 1.2), weathering=0.22, tex_size=256,
    )
    M["awning_red"] = K.mat(
        "CFG Awning Burgundy", (0.31, 0.082, 0.082), rough=0.86, sheen=0.35,
        archetype="stucco", tile=(1.2, 1.2), weathering=0.42, tex_size=256,
    )
    M["awning_cream"] = K.mat(
        "CFG Awning Canvas", (0.66, 0.61, 0.52), rough=0.88, sheen=0.35,
        archetype="stucco", tile=(1.2, 1.2), weathering=0.38, tex_size=256,
    )
    M["awning_green"] = K.mat(
        "CFG Awning Forest", (0.085, 0.20, 0.135), rough=0.86, sheen=0.35,
        archetype="stucco", tile=(1.2, 1.2), weathering=0.42, tex_size=256,
    )
    M["awning_navy"] = K.mat(
        "CFG Awning Navy", (0.09, 0.135, 0.215), rough=0.86, sheen=0.35,
        archetype="stucco", tile=(1.2, 1.2), weathering=0.42, tex_size=256,
    )
    M["awning_trim"] = K.mat(
        "CFG Awning Hem Dark", (0.14, 0.11, 0.095), rough=0.90, sheen=0.28,
        archetype="stucco", tile=(1.0, 1.0), weathering=0.45, tex_size=256,
    )
    M["safety_yellow"] = K.mat(
        "CFG Safety Yellow", (0.64, 0.46, 0.07), rough=0.42, coat=0.18,
        archetype="stucco", tile=(1.0, 1.0), weathering=0.22, tex_size=256,
    )

    # Glazing & solar
    M["glass"] = P["glass"]
    M["solar_cell"] = K.mat(
        "CFG Solar Photovoltaic", (0.045, 0.068, 0.125), rough=0.08, metal=0.25, coat=0.75,
        archetype="metal", tile=(0.6, 0.6), weathering=0.08, tex_size=256,
    )

    # Ground deck & landscaping
    M["pavers"] = K.mat(
        "CFG Plaza Stone Pavers", (0.50, 0.48, 0.44), rough=0.82,
        paving=((0.36, 0.34, 0.31), 1.5), archetype="concrete", tile=(1.5, 1.5), weathering=0.30,
    )
    M["asphalt"] = K.mat(
        "CFG Street Asphalt", (0.14, 0.145, 0.155), rough=0.88,
        archetype="asphalt", tile=(1.5, 1.5), weathering=0.35,
    )
    M["grass"] = K.mat(
        "CFG Urban Turf Grass", (0.14, 0.24, 0.085), rough=0.88,
        archetype="grass", tile=(1.5, 1.5), weathering=0.22,
    )
    M["soil"] = K.mat(
        "CFG Planter Soil", (0.13, 0.095, 0.068), rough=0.95,
        archetype="soil", tile=(1.5, 1.5), weathering=0.20, tex_size=256,
    )
    M["foliage"] = P["leaf"]
    M["foliage_dark"] = P["leaf_dark"]
    M["foliage_olive"] = K.mat(
        "CFG Sedum Olive", (0.14, 0.20, 0.075), rough=0.72,
        archetype="grass", tile=(1.2, 1.2), weathering=0.20, tex_size=256,
    )
    M["bark"] = K.mat(
        "CFG Shrub Bark", (0.16, 0.11, 0.075), rough=0.88,
        archetype="bark", tile=(1.0, 1.0), weathering=0.25, tex_size=256,
    )
    M["rubber"] = P["rubber"]
    M["gold"] = P["gold"]
    M["paint_line"] = K.mat(
        "CFG Road Stripe White", (0.74, 0.73, 0.68), rough=0.72,
        archetype="stucco", tile=(1.0, 1.0), weathering=0.32, tex_size=256,
    )

    # Shaded interior room materials (reuse toon_kit's calibrated interior palette)
    M["int_wall_warm"] = IP["walls"][0]
    M["int_wall_cool"] = IP["walls"][1]
    M["int_floor_wood"] = IP["floor_wood"]
    M["int_floor_tile"] = IP["floor_tile"]
    M["int_ceiling"] = IP["ceiling"]
    M["int_dark"] = IP["slab_dark"]
    M["int_blind"] = IP["blinds"][0]
    M["int_curtain"] = IP["curtains"][0]
    M["int_shelf"] = IP["shelf_wood"]
    M["int_goods_warm"] = IP["goods_warm"]
    M["int_goods_green"] = IP["goods_green"]
    M["int_frame_dark"] = IP["frame_dark"]

    return M


# ---- Geometry utilities ---------------------------------------------------------------------------------------------

def clear_boundary_bevel(p, eps=0.008, half_x=HALF_W, half_y=HALF_W, z_min=0.0, z_max=CELL_H):
    """Force sharp unbevelled edges on any edge touching a spot boundary plane."""
    bw = p.bw
    for e in p.bm.edges:
        v0, v1 = e.verts[0].co, e.verts[1].co
        on_x = (abs(abs(v0.x) - half_x) < eps) and (abs(abs(v1.x) - half_x) < eps)
        on_y = (abs(abs(v0.y) - half_y) < eps) and (abs(abs(v1.y) - half_y) < eps)
        on_z0 = (abs(v0.z - z_min) < eps) and (abs(v1.z - z_min) < eps)
        on_z1 = (abs(v0.z - z_max) < eps) and (abs(v1.z - z_max) < eps)
        if on_x or on_y or on_z0 or on_z1:
            e[bw] = 0.0
            e.smooth = False


def apply_world_metric_uvs(p):
    """Write box-projected metric UVs (1 UV unit = 1 metre) on every face of `Part` `p`."""
    uv_layer = p.uv
    for f in p.bm.faces:
        f.normal_update()
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        if az >= ax and az >= ay:
            for loop in f.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.x, co.y)
        elif ay >= ax:
            sign = 1.0 if n.y <= 0.0 else -1.0
            for loop in f.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.x * sign, co.z)
        else:
            sign = 1.0 if n.x >= 0.0 else -1.0
            for loop in f.loops:
                co = loop.vert.co
                loop[uv_layer].uv = (co.y * sign, co.z)


def add_tube(p, a, b, r, m, seg=10, r2=None, bevel=False):
    """Cylinder/strut between 3D points `a` and `b`."""
    va, vb = Vector(a), Vector(b)
    d = vb - va
    h = d.length
    if h < 1e-5:
        return
    verts = bmesh.ops.create_cone(
        p.bm, cap_ends=True, segments=seg, radius1=r, radius2=r if r2 is None else r2, depth=h
    )["verts"]
    quat = Vector((0.0, 0.0, 1.0)).rotation_difference(d.normalized())
    mtx = Matrix.Translation((va + vb) * 0.5) @ quat.to_matrix().to_4x4()
    bmesh.ops.transform(p.bm, matrix=mtx, verts=verts)
    p._finish(verts, m, bevel)


def add_angled_box(p, center, size, euler, m, bevel=False):
    """Rotated box centered at `center` with `size` and XYZ `euler` radians."""
    verts = bmesh.ops.create_cube(p.bm, size=1.0)["verts"]
    bmesh.ops.scale(p.bm, vec=size, verts=verts)
    mtx = (
        Matrix.Translation(center)
        @ Matrix.Rotation(euler[2], 4, "Z")
        @ Matrix.Rotation(euler[1], 4, "Y")
        @ Matrix.Rotation(euler[0], 4, "X")
    )
    bmesh.ops.transform(p.bm, matrix=mtx, verts=verts)
    p._finish(verts, m, bevel)


def _part_to_mesh(p, name):
    """Convert a `toon_kit.Part` into a standalone `bpy.types.Mesh` with metric UVs."""
    p._build_slabs()
    p._build_interiors(name)
    p.bm.normal_update()
    apply_world_metric_uvs(p)
    me = bpy.data.meshes.new(name)
    p.bm.to_mesh(me)
    p.bm.free()
    for m in p.mats:
        me.materials.append(m)
    return me


# ---- Reusable Linked Architectural Component Kit (~20 shared meshes) -----------------------------------------------

def build_kit_meshes(M):
    """Build and return dict `{comp_id: bpy.types.Mesh}` of reusable linked architectural components.

    Every base configuration in `cfg_tiles.py` instances these shared meshes via a pure rule table,
    so editing any component updates all 55 configurations automatically (Phantom Brigade Part 1).
    """
    kit = {}

    # 1. Bottom half-wall panel (X in [-0.75, +0.75], Y in [0.0, +T], Z in [0.0, 1.60])
    #    Includes continuous stone stringcourse at Z in [STRING_Z0, STRING_Z1] (stays clear of Z=0.0!).
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-OCT_HALF, 0.0, 0.0), (OCT_HALF, T, HALF_H), M["brick"], bevel=False)
    p.box((-OCT_HALF, -STRING_PROJ, STRING_Z0), (OCT_HALF, 0.01, STRING_Z1), M["trim_stone"], bevel=False)
    kit["wall_half_bot"] = _part_to_mesh(p, "Kit_WallHalfBot")

    # 1b. Bottom half-wall under an exposed checkerboard roof deck (no parapet): stops 6 mm below HALF_H
    #     so the roof gravel slab (`Z in [1.594, 1.600]`) covers Z = 1.60 cleanly with zero coplanar Z-fighting!
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-OCT_HALF, 0.0, 0.0), (OCT_HALF, 0.04, HALF_H - 0.006), M["brick"], bevel=False)
    p.box((-OCT_HALF, 0.04, 0.0), (OCT_HALF, T, HALF_H - 0.04), M["brick"], bevel=False)
    p.box((-OCT_HALF, -STRING_PROJ, STRING_Z0), (OCT_HALF, 0.01, STRING_Z1), M["trim_stone"], bevel=False)
    kit["wall_half_bot_roof"] = _part_to_mesh(p, "Kit_WallHalfBotRoof")

    # 2. Top half-wall panel (X in [-0.75, +0.75], Y in [0.0, +T], Z in [1.60, 3.20])
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-OCT_HALF, 0.0, HALF_H), (OCT_HALF, T, CELL_H), M["brick"], bevel=False)
    kit["wall_half_top"] = _part_to_mesh(p, "Kit_WallHalfTop")

    # 2b. Top half-wall over an overhang soffit quadrant: outer 4 cm brick veneer runs cleanly down to HALF_H
    #     while inner backing starts at HALF_H + T (1.88 m) so soffit_quad NEVER Z-fights with brick on Y=0 or Z=1.60!
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-OCT_HALF, 0.0, HALF_H), (OCT_HALF, 0.04, CELL_H), M["brick"], bevel=False)
    p.box((-OCT_HALF, 0.04, HALF_H + T), (OCT_HALF, T, CELL_H), M["brick"], bevel=False)
    kit["wall_half_top_soffit"] = _part_to_mesh(p, "Kit_WallHalfTopSoffit")

    # 3. Roof deck quadrants (canonical X, Y in [-0.75, +0.75], Z in [1.32, 1.60])
    #    Inset internal X/Y edges when adjacent to wall_half_bot (zero coplanar brick/gravel Z-fighting!).
    #    Modes per inner edge (-X/+X, -Y/+Y): "full" (no wall), "inset" (parapet covers 0..T), "checker" (exposed deck).
    def _build_roof_quad_mesh(mesh_name, x0, x1, y0, y1, top_x0, top_x1, top_y0, top_y1):
        pp = K.Part(uv_scale=(1.0, 1.0, 1.0))
        pp.box((x0, y0, HALF_H - T), (x1, y1, HALF_H - 0.04), M["interior_core"], bevel=False)
        pp.box((x0, y0, HALF_H - 0.04), (x1, y1, HALF_H - 0.006), M["roof_membrane"], bevel=False)
        pp.box((top_x0, top_y0, HALF_H - 0.006), (top_x1, top_y1, HALF_H), M["roof_membrane"], bevel=False)
        return _part_to_mesh(pp, mesh_name)

    kit["roof_quad"] = _build_roof_quad_mesh(
        "Kit_RoofQuad", -OCT_HALF, OCT_HALF, -OCT_HALF, OCT_HALF, -OCT_HALF, OCT_HALF, -OCT_HALF, OCT_HALF
    )
    # Build trim variants for every inner-edge combination (sx_lo, sx_hi, sy_lo, sy_hi in {"f", "i", "c"})
    # Only the 2 inner edges of a quadrant ever need trimming; encode by 4-char key (xlo, xhi, ylo, yhi).
    for cx in (0, 1):
        for cz in (0, 1):
            for mx in ("f", "i", "c"):
                for my in ("f", "i", "c"):
                    if mx == "f" and my == "f":
                        continue
                    # Quadrant (cx=0) has inner edge at +OCT_HALF; (cx=1) has inner edge at -OCT_HALF.
                    # Quadrant (cz=0 -> Y>0) has inner edge at -OCT_HALF; (cz=1 -> Y<0) has inner edge at +OCT_HALF.
                    x0, x1 = -OCT_HALF, OCT_HALF
                    tx0, tx1 = -OCT_HALF, OCT_HALF
                    y0, y1 = -OCT_HALF, OCT_HALF
                    ty0, ty1 = -OCT_HALF, OCT_HALF
                    if mx != "f":
                        if cx == 0:
                            x1 = OCT_HALF - 0.04
                            tx1 = OCT_HALF - 0.04 if mx == "i" else OCT_HALF
                        else:
                            x0 = -OCT_HALF + 0.04
                            tx0 = -OCT_HALF + 0.04 if mx == "i" else -OCT_HALF
                    if my != "f":
                        if cz == 0:
                            y0 = -OCT_HALF + 0.04
                            ty0 = -OCT_HALF + 0.04 if my == "i" else -OCT_HALF
                        else:
                            y1 = OCT_HALF - 0.04
                            ty1 = OCT_HALF - 0.04 if my == "i" else OCT_HALF
                    key = f"roof_quad_{cx}{cz}_{mx}{my}"
                    kit[key] = _build_roof_quad_mesh(f"Kit_RoofQuad_{cx}{cz}_{mx}{my}", x0, x1, y0, y1, tx0, tx1, ty0, ty1)

    # 4. Ceiling soffit quadrants (X, Y in [-0.75, +0.75], Z in [1.60, 1.88])
    #    Inset any internal edge abutting wall_half_top_soffit by 0.04 m so concrete NEVER Z-fights with brick!
    def _build_soffit_quad_mesh(mesh_name, x0, x1, y0, y1):
        pp = K.Part(uv_scale=(1.0, 1.0, 1.0))
        pp.box((x0, y0, HALF_H + 0.05), (x1, y1, HALF_H + T), M["soffit_concrete"], bevel=False)
        # Perimeter coffer ribs flush at Z = 1.60, clipped cleanly inside [x0, x1] x [y0, y1]
        c_x0, c_x1 = max(x0, -0.55), min(x1, 0.55)
        c_y0, c_y1 = max(y0, -0.55), min(y1, 0.55)
        if c_y0 > y0 + 1e-4:
            pp.box((x0, y0, HALF_H), (x1, c_y0, HALF_H + 0.05), M["soffit_concrete"], bevel=False)
        if y1 > c_y1 + 1e-4:
            pp.box((x0, c_y1, HALF_H), (x1, y1, HALF_H + 0.05), M["soffit_concrete"], bevel=False)
        if c_x0 > x0 + 1e-4 and c_y1 > c_y0 + 1e-4:
            pp.box((x0, c_y0, HALF_H), (c_x0, c_y1, HALF_H + 0.05), M["soffit_concrete"], bevel=False)
        if x1 > c_x1 + 1e-4 and c_y1 > c_y0 + 1e-4:
            pp.box((c_x1, c_y0, HALF_H), (x1, c_y1, HALF_H + 0.05), M["soffit_concrete"], bevel=False)
        return _part_to_mesh(pp, mesh_name)

    kit["soffit_quad"] = _build_soffit_quad_mesh("Kit_SoffitQuad", -OCT_HALF, OCT_HALF, -OCT_HALF, OCT_HALF)
    for cx in (0, 1):
        for cz in (0, 1):
            for tx in (0, 1):
                for ty in (0, 1):
                    if tx == 0 and ty == 0:
                        continue
                    x0 = -OCT_HALF + (0.04 if (tx and cx == 1) else 0.0)
                    x1 = OCT_HALF - (0.04 if (tx and cx == 0) else 0.0)
                    y0 = -OCT_HALF + (0.04 if (ty and cz == 0) else 0.0)
                    y1 = OCT_HALF - (0.04 if (ty and cz == 1) else 0.0)
                    key = f"soffit_quad_{cx}{cz}_{tx}{ty}"
                    kit[key] = _build_soffit_quad_mesh(f"Kit_SoffitQuad_{cx}{cz}_{tx}{ty}", x0, x1, y0, y1)

    # 5. Parapet & clean moulded belt-course cornice run (X in [-0.75, +0.75], exterior facing -Y)
    #    Base parapet uses a clean stepped stone belt-course cornice WITHOUT corbels (for low courtyard
    #    decks and intermediate setback terraces); classical sculpted corbels live in `cornice_corbels`
    #    and are attached ONLY under the top crown cornice subtypes!
    def _build_parapet_run_mesh(mesh_name, flash_x0=-OCT_HALF, flash_x1=OCT_HALF):
        pp = K.Part(uv_scale=(1.0, 1.0, 1.0))
        pp.box((-OCT_HALF, -0.075, CORNICE_Z0), (OCT_HALF, 0.01, 1.47), M["trim_stone"], bevel=False)
        pp.box((-OCT_HALF, -CORNICE_PROJ, 1.47), (OCT_HALF, 0.01, CORNICE_Z1), M["trim_stone"], bevel=False)
        pp.box((-OCT_HALF, 0.0, HALF_H), (OCT_HALF, T, PARAPET_TOP_Z), M["brick"], bevel=False)
        pp.box((-OCT_HALF, -COPING_OUT, PARAPET_TOP_Z), (OCT_HALF, T + COPING_IN, COPING_TOP_Z), M["trim_stone"], bevel=False)
        pp.box((flash_x0, T, HALF_H), (flash_x1, T + FLASH_W, HALF_H + FLASH_H), M["zinc_flash"], bevel=False)
        return _part_to_mesh(pp, mesh_name)

    kit["parapet_run"] = _build_parapet_run_mesh("Kit_ParapetRun", -OCT_HALF, OCT_HALF)
    kit["parapet_run_trim_hi"] = _build_parapet_run_mesh("Kit_ParapetRunTrimHi", -OCT_HALF, OCT_HALF - 0.03)
    kit["parapet_run_trim_lo"] = _build_parapet_run_mesh("Kit_ParapetRunTrimLo", -OCT_HALF + 0.03, OCT_HALF)

    # 5b. Sculpted classical crown-cornice modillion corbels (strictly interior to X in [-0.75, +0.75],
    #     attached ONLY to top-tier crown parapet subtypes — zero impact on border profiles!).
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    for bx in (-0.375, 0.375):
        # Stepped classical modillion bracket (upper scroll head + tapered lower console)
        p.box((bx - 0.052, -0.145, 1.31), (bx + 0.052, 0.01, 1.47), M["trim_stone"], bevel=True)
        p.box((bx - 0.044, -0.105, 1.22), (bx + 0.044, 0.01, 1.32), M["trim_stone"], bevel=True)
        p.box((bx - 0.036, -0.065, 1.16), (bx + 0.036, 0.01, 1.23), M["trim_stone"], bevel=True)
    # Subtle continuous dentil block band tucked right under cornice soffit (strictly inside X in [-0.70, +0.70])
    for dx in (-0.62, -0.18, 0.18, 0.62):
        p.box((dx - 0.035, -0.095, 1.40), (dx + 0.035, -0.05, 1.47), M["trim_stone"], bevel=False)
    kit["cornice_corbels"] = _part_to_mesh(p, "Kit_CorniceCorbels")

    # 6. Parapet outer corner miter (canonical quadrant X<0, Y>0 -> corner protrudes into X>0, Y<0)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Mitered cornice & frieze corner block
    p.box((-0.01, -0.075, CORNICE_Z0), (0.075, 0.01, 1.47), M["trim_stone"], bevel=False)
    p.box((-0.01, -CORNICE_PROJ, 1.47), (CORNICE_PROJ, 0.01, CORNICE_Z1), M["trim_stone"], bevel=False)
    # Mitered coping outer corner cap
    p.box((-0.01, -COPING_OUT, PARAPET_TOP_Z), (COPING_OUT, 0.01, COPING_TOP_Z), M["trim_stone"], bevel=False)
    kit["parapet_outer_corner"] = _part_to_mesh(p, "Kit_ParapetOuterCorner")

    # 7. Parapet inner corner miter (canonical solid quadrant X<0, Y>0; empty notch at X>0, Y<0)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Solid T x T brick inner parapet corner post
    p.box((-T, 0.0, HALF_H), (0.0, T, PARAPET_TOP_Z), M["brick"], bevel=False)
    # Limestone coping inner corner cap
    p.box((-T - COPING_IN, 0.0, PARAPET_TOP_Z), (0.0, T + COPING_IN, COPING_TOP_Z), M["trim_stone"], bevel=False)
    # Inner zinc flashing corner square
    p.box((-T - FLASH_W, T, HALF_H), (0.0, T + FLASH_W, HALF_H + FLASH_H), M["zinc_flash"], bevel=False)
    p.box((-T - FLASH_W, 0.0, HALF_H), (-T, T, HALF_H + FLASH_H), M["zinc_flash"], bevel=False)
    kit["parapet_inner_corner"] = _part_to_mesh(p, "Kit_ParapetInnerCorner")

    # 8. Setback / terrace water-table flashing curb run (X in [-0.75, +0.75], exterior facing -Y)
    #    Placed where an upper wall rises above an exposed lower roof deck (b0=1, b1=1, t0=1, t1=0).
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # T x T interior slab-wall tie beam inside octant b0 (Y in [0, T], Z in [1.32, 1.60])
    p.box((-OCT_HALF, 0.0, HALF_H - T), (OCT_HALF, T, HALF_H), M["interior_core"], bevel=False)
    # Carved limestone water-table & zinc cant flashing at foot of upper wall
    p.box((-OCT_HALF, -CURB_PROJ, HALF_H), (OCT_HALF, 0.01, HALF_H + CURB_H), M["trim_stone"], bevel=False)
    p.box((-OCT_HALF, -CURB_PROJ - 0.025, HALF_H), (OCT_HALF, -CURB_PROJ, HALF_H + 0.07), M["zinc_flash"], bevel=False)
    kit["setback_curb_run"] = _part_to_mesh(p, "Kit_SetbackCurbRun")

    # 9. Setback outer corner miter (canonical solid top quadrant X<0, Y>0 -> protrudes into X>0, Y<0)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-0.01, -CURB_PROJ, HALF_H), (CURB_PROJ, 0.01, HALF_H + CURB_H), M["trim_stone"], bevel=False)
    p.box((-0.01, -CURB_PROJ - 0.025, HALF_H), (CURB_PROJ + 0.025, 0.01, HALF_H + 0.07), M["zinc_flash"], bevel=False)
    kit["setback_outer_corner"] = _part_to_mesh(p, "Kit_SetbackOuterCorner")

    # 10. Overhang soffit drip-edge fascia run (X in [-0.75, +0.75], exterior facing -Y)
    #     Placed where an upper wall terminates over empty space below (b0=0, b1=0, t0=1, t1=0).
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-OCT_HALF, -DRIP_PROJ, HALF_H), (OCT_HALF, 0.01, HALF_H + DRIP_H), M["trim_stone"], bevel=False)
    # Thin zinc drip lip along bottom edge
    p.box((-OCT_HALF, -DRIP_PROJ - 0.015, HALF_H), (OCT_HALF, 0.01, HALF_H + 0.028), M["zinc_flash"], bevel=False)
    kit["soffit_drip_run"] = _part_to_mesh(p, "Kit_SoffitDripRun")

    # 11. Overhang soffit drip-edge outer corner miter (canonical X<0, Y>0 -> X>0, Y<0)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-0.01, -DRIP_PROJ, HALF_H), (DRIP_PROJ, 0.01, HALF_H + DRIP_H), M["trim_stone"], bevel=False)
    p.box((-0.01, -DRIP_PROJ - 0.015, HALF_H), (DRIP_PROJ + 0.015, 0.01, HALF_H + 0.028), M["zinc_flash"], bevel=False)
    kit["soffit_drip_outer_corner"] = _part_to_mesh(p, "Kit_SoffitDripOuterCorner")

    # 12. Overhang soffit-wall inner tie beam run (X in [-0.75, +0.75], facing -Y)
    #     Placed where an upper soffit extends over a lower wall (b0=1, b1=0, t0=1, t1=1).
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # T x T interior tie beam inside octant t0 (Y in [0, T], Z in [1.60, 1.88])
    p.box((-OCT_HALF, 0.0, HALF_H), (OCT_HALF, T, HALF_H + T), M["interior_core"], bevel=False)
    # Recessed cove shadow molding along wall-soffit junction
    p.box((-OCT_HALF, -0.06, HALF_H - 0.08), (OCT_HALF, 0.01, HALF_H), M["trim_stone"], bevel=False)
    kit["soffit_inner_run"] = _part_to_mesh(p, "Kit_SoffitInnerRun")

    # 13. Outer corner column - bottom half (canonical quadrant X<0, Y>0, Z in [0.0, 1.60])
    #     Mitered stringcourse + alternating carved limestone quoins!
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Mitered stringcourse corner square (matches STRING_PROJ on both faces!)
    p.box((-0.01, -STRING_PROJ, STRING_Z0), (STRING_PROJ, 0.01, STRING_Z1), M["trim_stone"], bevel=False)
    # Carved limestone quoins (stay cleanly inside Z in [0.18, 1.34] so they never clash with cornice or Z=0)
    z0_q, z1_q, nq = 0.18, 1.34, 4
    step_q = (z1_q - z0_q) / nq
    for i in range(nq):
        zb = z0_q + i * step_q + 0.012
        zt = z0_q + (i + 1) * step_q - 0.012
        lx = 0.34 if i % 2 == 0 else 0.21
        ly = 0.21 if i % 2 == 0 else 0.34
        p.box((-lx, -0.032, zb), (0.032, 0.02, zt), M["trim_stone"], bevel=True)
        p.box((-0.02, -0.032, zb), (0.032, ly, zt), M["trim_stone"], bevel=True)
    kit["outer_corner_bot"] = _part_to_mesh(p, "Kit_OuterCornerBot")

    # 14. Outer corner column - top half (canonical quadrant X<0, Y>0, Z in [1.60, 3.20])
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    z0_q, z1_q, nq = 1.68, 3.12, 4
    step_q = (z1_q - z0_q) / nq
    for i in range(nq):
        zb = z0_q + i * step_q + 0.012
        zt = z0_q + (i + 1) * step_q - 0.012
        lx = 0.21 if i % 2 == 0 else 0.34
        ly = 0.34 if i % 2 == 0 else 0.21
        p.box((-lx, -0.032, zb), (0.032, 0.02, zt), M["trim_stone"], bevel=True)
        p.box((-0.02, -0.032, zb), (0.032, ly, zt), M["trim_stone"], bevel=True)
    kit["outer_corner_top"] = _part_to_mesh(p, "Kit_OuterCornerTop")

    # 15. Inner corner column - bottom half (canonical solid quadrant X<0, Y>0; empty notch at X>0, Y<0)
    #     Solid T x T masonry corner post + continuous zinc downspout with cast-iron pipe collars
    #     running 0.002 .. HALF_H so there is ZERO visible vertical gap at Z=1.60 or Z=3.20!
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-T, 0.0, 0.0), (0.0, T, HALF_H), M["brick"], bevel=False)
    add_tube(p, (0.075, -0.075, 0.002), (0.075, -0.075, HALF_H), 0.042, M["zinc_flash"], seg=10)
    # Cast-iron pipe coupling collars near floor seam & mid-height (eliminates seam gap visually)
    add_tube(p, (0.075, -0.075, 0.002), (0.075, -0.075, 0.052), 0.050, M["iron"], seg=10)
    add_tube(p, (0.075, -0.075, HALF_H - 0.035), (0.075, -0.075, HALF_H), 0.050, M["iron"], seg=10)
    for bz in (0.35, 1.15):
        p.box((-0.01, -0.095, bz - 0.018), (0.095, -0.055, bz + 0.018), M["iron"], bevel=False)
        p.box((0.055, -0.095, bz - 0.018), (0.095, 0.01, bz + 0.018), M["iron"], bevel=False)
    kit["inner_corner_bot"] = _part_to_mesh(p, "Kit_InnerCornerBot")

    # 15b. Inner corner column - bottom half under an exposed roof deck (stops 6 mm below HALF_H so zero brick pokes through!)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-T, 0.0, 0.0), (0.0, T, HALF_H - 0.006), M["brick"], bevel=False)
    add_tube(p, (0.075, -0.075, 0.002), (0.075, -0.075, HALF_H), 0.042, M["zinc_flash"], seg=10)
    add_tube(p, (0.075, -0.075, 0.002), (0.075, -0.075, 0.052), 0.050, M["iron"], seg=10)
    add_tube(p, (0.075, -0.075, HALF_H - 0.035), (0.075, -0.075, HALF_H), 0.050, M["iron"], seg=10)
    for bz in (0.35, 1.15):
        p.box((-0.01, -0.095, bz - 0.018), (0.095, -0.055, bz + 0.018), M["iron"], bevel=False)
        p.box((0.055, -0.095, bz - 0.018), (0.095, 0.01, bz + 0.018), M["iron"], bevel=False)
    kit["inner_corner_bot_roof"] = _part_to_mesh(p, "Kit_InnerCornerBotRoof")

    # 16. Inner corner column - top half (canonical solid quadrant X<0, Y>0, Z in [1.60, 3.20])
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-T, 0.0, HALF_H), (0.0, T, CELL_H), M["brick"], bevel=False)
    add_tube(p, (0.075, -0.075, HALF_H), (0.075, -0.075, CELL_H - 0.002), 0.042, M["zinc_flash"], seg=10)
    add_tube(p, (0.075, -0.075, HALF_H), (0.075, -0.075, HALF_H + 0.035), 0.050, M["iron"], seg=10)
    add_tube(p, (0.075, -0.075, CELL_H - 0.052), (0.075, -0.075, CELL_H - 0.002), 0.050, M["iron"], seg=10)
    for bz in (2.05, 2.85):
        p.box((-0.01, -0.095, bz - 0.018), (0.095, -0.055, bz + 0.018), M["iron"], bevel=False)
        p.box((0.055, -0.095, bz - 0.018), (0.095, 0.01, bz + 0.018), M["iron"], bevel=False)
    kit["inner_corner_top"] = _part_to_mesh(p, "Kit_InnerCornerTop")

    # 17. Central 3-way structural tie block (canonical quadrant X<0, Y>0, bottom Z in [1.32, 1.60])
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-T, 0.0, HALF_H - T), (0.0, T, HALF_H), M["interior_core"], bevel=False)
    kit["center_tie_bot"] = _part_to_mesh(p, "Kit_CenterTieBot")

    # 18. Central 3-way structural tie block - top (canonical quadrant X<0, Y>0, Z in [1.60, 1.88])
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-T, 0.0, HALF_H), (0.0, T, HALF_H + T), M["interior_core"], bevel=False)
    kit["center_tie_top"] = _part_to_mesh(p, "Kit_CenterTieTop")

    # 19. Parapet scupper/gutter accent (sits cleanly ABOVE the Z=1.60 cornice with zero intersection!)
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    # Through-parapet zinc scupper sleeve (Z in [1.66, 1.88]) + recessed dark spout throat + outer drip hood
    p.box((-0.14, -0.09, HALF_H + 0.06), (0.14, T + 0.04, HALF_H + 0.26), M["zinc_flash"], bevel=True)
    p.box((-0.10, -0.10, HALF_H + 0.09), (0.10, -0.04, HALF_H + 0.22), M["int_dark"], bevel=False)
    p.box((-0.16, -0.13, HALF_H + 0.05), (0.16, -0.04, HALF_H + 0.08), M["zinc_flash"], bevel=False)
    kit["gutter_scupper"] = _part_to_mesh(p, "Kit_GutterScupper")

    # 20. Ground plinth strip (X in [-0.75, +0.75], Y in [-0.04, +0.01], Z in [0.13, 0.62])
    p = K.Part(uv_scale=(1.0, 1.0, 1.0))
    p.box((-OCT_HALF, -0.04, STRING_Z1), (OCT_HALF, 0.01, 0.62), M["plinth_granite"], bevel=False)
    kit["plinth_half"] = _part_to_mesh(p, "Kit_PlinthHalf")

    return kit


# ---- Photoreal architectural detail helpers for subtypes & multi-blocks --------------------------------------------
# All helpers author real recessed openings, transmissive glass + dark 3D interior rooms, and
# strictly preserve the canonical spot boundary cross-section (0.000 mm border match!).

def add_wall_shell_with_openings(p, M, openings, wall_mat=None, has_stringcourse=True, skip_string_x=None):
    """Build the canonical `00110011` wall shell (`X in [-1.5, 1.5], Y in [0.0, T], Z in [0.0, 3.2]`)
    with real cut-through openings `openings = [(x0, x1, z0, z1), ...]`.

    Leaves unbroken solid masonry piers along `X in [-1.5, -1.32]` and `[+1.32, +1.5]` and
    top/bottom headers `Z in [0.0, 0.04]` / `[3.16, 3.20]` so all 6 spot boundary cross-sections
    match `cfg_00110011__base_0` to 0.000 mm!
    """
    wm = wall_mat or M["brick"]
    # Clamp openings safely away from the 4 wall boundary edges so border profiles are 100% invariant
    safe_ops = []
    for ox0, ox1, oz0, oz1 in openings:
        sx0 = max(-HALF_W + 0.16, ox0)
        sx1 = min(HALF_W - 0.16, ox1)
        sz0 = max(0.04, oz0)
        sz1 = min(CELL_H - 0.10, oz1)
        if sx1 - sx0 > 0.05 and sz1 - sz0 > 0.05:
            safe_ops.append((sx0, sx1, sz0, sz1))

    xs = sorted({-HALF_W, HALF_W, *[v for op in safe_ops for v in op[:2]]})
    zs = sorted({0.0, CELL_H, *[v for op in safe_ops for v in op[2:]]})
    for i in range(len(xs) - 1):
        for j in range(len(zs) - 1):
            mx = 0.5 * (xs[i] + xs[i + 1])
            mz = 0.5 * (zs[j] + zs[j + 1])
            if not any(a < mx < b and c < mz < d for a, b, c, d in safe_ops):
                p.box((xs[i], 0.0, zs[j]), (xs[i + 1], T, zs[j + 1]), wm, bevel=False)

    # Canonical continuous bottom stringcourse (exact match at X = +-1.50!)
    if has_stringcourse:
        if skip_string_x is not None:
            gx0, gx1 = skip_string_x
            if gx0 > -HALF_W + 0.05:
                p.box((-HALF_W, -STRING_PROJ, STRING_Z0), (gx0, 0.01, STRING_Z1), M["trim_stone"], bevel=False)
            if HALF_W > gx1 + 0.05:
                p.box((gx1, -STRING_PROJ, STRING_Z0), (HALF_W, 0.01, STRING_Z1), M["trim_stone"], bevel=False)
        else:
            p.box((-HALF_W, -STRING_PROJ, STRING_Z0), (HALF_W, 0.01, STRING_Z1), M["trim_stone"], bevel=False)


def add_recessed_room_box(p, M, x0, x1, z0, z1, y_front=0.22, y_back=0.88, style="residential", seed=0):
    """Build a shaded 3D interior room box + blinds/curtains or shop fixtures behind a window/storefront.

    Stays strictly inside `X in [-1.34, +1.34], Y in [0.18, 0.96], Z in [0.06, 3.12]` (zero boundary impact!).
    """
    rx0 = max(-HALF_W + 0.14, x0 - 0.04)
    rx1 = min(HALF_W - 0.14, x1 + 0.04)
    rz0 = max(0.05, z0 - 0.04)
    rz1 = min(CELL_H - 0.08, z1 + 0.04)
    ry0 = max(0.18, y_front)
    ry1 = min(0.95, max(ry0 + 0.35, y_back))

    wall_m = M["int_wall_warm"] if (seed % 2 == 0) else M["int_wall_cool"]
    floor_m = M["int_floor_wood"] if style == "residential" else M["int_floor_tile"]
    ceil_m = M["int_ceiling"]

    # 5 inward-facing quads (back, floor, ceiling, left, right)
    p.quad([(rx0, ry1, rz0), (rx1, ry1, rz0), (rx1, ry1, rz1), (rx0, ry1, rz1)], wall_m)
    p.quad([(rx0, ry0, rz0), (rx1, ry0, rz0), (rx1, ry1, rz0), (rx0, ry1, rz0)], floor_m)
    p.quad([(rx0, ry0, rz1), (rx0, ry1, rz1), (rx1, ry1, rz1), (rx1, ry0, rz1)], ceil_m)
    p.quad([(rx0, ry0, rz0), (rx0, ry1, rz0), (rx0, ry1, rz1), (rx0, ry0, rz1)], wall_m)
    p.quad([(rx1, ry1, rz0), (rx1, ry0, rz0), (rx1, ry0, rz1), (rx1, ry1, rz1)], wall_m)

    if style == "shop":
        # Storefront display counter + rear stocked shelving
        h = rz1 - rz0
        zc = rz0 + h * 0.34
        cy0, cy1 = ry0 + 0.12, min(ry0 + 0.36, ry1 - 0.16)
        p.quad([(rx0 + 0.08, cy0, rz0), (rx1 - 0.08, cy0, rz0),
                (rx1 - 0.08, cy0, zc), (rx0 + 0.08, cy0, zc)], M["int_shelf"])
        p.quad([(rx0 + 0.08, cy0, zc), (rx1 - 0.08, cy0, zc),
                (rx1 - 0.08, cy1, zc), (rx0 + 0.08, cy1, zc)], M["int_floor_tile"])
        sy0 = max(cy1 + 0.08, ry1 - 0.20)
        for ti, (f0, f1) in enumerate(((0.24, 0.46), (0.52, 0.74))):
            zs0, zs1 = rz0 + h * f0, rz0 + h * f1
            gm = M["int_goods_warm"] if (ti + seed) % 2 == 0 else M["int_goods_green"]
            p.quad([(rx0 + 0.10, sy0, zs0), (rx1 - 0.10, sy0, zs0),
                    (rx1 - 0.10, ry1 - 0.02, zs0), (rx0 + 0.10, ry1 - 0.02, zs0)], M["int_shelf"])
            p.quad([(rx0 + 0.12, sy0 + 0.02, zs0 + 0.01), (rx1 - 0.12, sy0 + 0.02, zs0 + 0.01),
                    (rx1 - 0.12, sy0 + 0.02, zs1), (rx0 + 0.12, sy0 + 0.02, zs1)], gm)
    elif style == "blinds":
        # Half-drawn Venetian blinds right behind glazing
        yt = ry0 + 0.04
        n_slats = 5
        zb = rz1 - (rz1 - rz0) * 0.48
        step = (rz1 - zb) / n_slats
        for i in range(n_slats):
            zm = zb + (i + 0.5) * step
            p.quad([(rx0 + 0.05, yt, zm - step * 0.25), (rx1 - 0.05, yt, zm - step * 0.25),
                    (rx1 - 0.05, yt + 0.035, zm + step * 0.25), (rx0 + 0.05, yt + 0.035, zm + step * 0.25)], M["int_blind"])
    elif style == "curtains":
        # Draped linen curtains on left & right sides
        yt = ry0 + 0.04
        cw = (rx1 - rx0) * 0.26
        p.quad([(rx0 + 0.03, yt + 0.03, rz0 + 0.02), (rx0 + cw, yt, rz0 + 0.02),
                (rx0 + cw, yt, rz1 - 0.02), (rx0 + 0.03, yt + 0.03, rz1 - 0.02)], M["int_curtain"])
        p.quad([(rx1 - cw, yt, rz0 + 0.02), (rx1 - 0.03, yt + 0.03, rz0 + 0.02),
                (rx1 - 0.03, yt + 0.03, rz1 - 0.02), (rx1 - cw, yt, rz1 - 0.02)], M["int_curtain"])


def add_framed_window(
    p, M, cx, z0, w, h, *,
    frame_m=None, sill_m=None, lintel_m=None,
    muntins=(1, 1), arch=False, shutters=False, room_style="blinds", seed=0,
):
    """Build a photoreal recessed window assembly inside an already-cut wall opening at Y in [0.0, T]."""
    fm = frame_m or M["trim_white"]
    sm = sill_m or M["trim_stone"]
    lm = lintel_m or M["lintel_stone"]
    x0, x1 = cx - w * 0.5, cx + w * 0.5
    z1 = z0 + h
    ft = 0.075
    y_gl = 0.16

    # Exterior jamb/head/sill frame surround recessed into masonry reveal
    p.box((x0, 0.02, z0), (x0 + ft, y_gl + 0.04, z1), fm, bevel=True)
    p.box((x1 - ft, 0.02, z0), (x1, y_gl + 0.04, z1), fm, bevel=True)
    p.box((x0 + ft, 0.02, z0), (x1 - ft, y_gl + 0.04, z0 + ft), fm, bevel=True)
    p.box((x0 + ft, 0.02, z1 - ft), (x1 - ft, y_gl + 0.04, z1), fm, bevel=True)

    # Transmissive glazing sheet facing -Y
    p.quad([(x0 + ft, y_gl, z0 + ft), (x1 - ft, y_gl, z0 + ft),
            (x1 - ft, y_gl, z1 - ft), (x0 + ft, y_gl, z1 - ft)], M["glass"])

    # Sash meeting rail & muntins
    vx, hz = muntins
    iw, ih = w - 2 * ft, h - 2 * ft
    for i in range(1, vx + 1):
        mx = (x0 + ft) + iw * i / (vx + 1)
        p.box((mx - 0.018, y_gl - 0.035, z0 + ft), (mx + 0.018, y_gl + 0.015, z1 - ft), fm, bevel=False)
    for j in range(1, hz + 1):
        mz = (z0 + ft) + ih * j / (hz + 1)
        p.box((x0 + ft, y_gl - 0.04, mz - 0.024), (x1 - ft, y_gl + 0.015, mz + 0.024), fm, bevel=False)

    # Carved limestone projecting sill & lintel / arch keystone
    p.box((x0 - 0.09, -0.11, z0 - 0.09), (x1 + 0.09, 0.04, z0 + 0.01), sm, bevel=True)
    if arch:
        # Carved arched stone hood & central keystone
        r = w * 0.5 + 0.06
        zc = z1 - 0.02
        n_seg = 10
        for k in range(n_seg):
            a0 = math.pi * k / n_seg
            a1 = math.pi * (k + 1) / n_seg
            am = 0.5 * (a0 + a1)
            px = cx + (r - 0.05) * math.cos(am)
            pz = zc + (r - 0.05) * math.sin(am) * 0.42
            add_angled_box(p, (px, -0.04, pz), (0.14, 0.12, 0.14), (0.0, am - math.pi * 0.5, 0.0), lm, bevel=True)
        # Keystone
        p.prism(
            [(cx - 0.07, zc + r * 0.30), (cx + 0.07, zc + r * 0.30),
             (cx + 0.10, zc + r * 0.56), (cx - 0.10, zc + r * 0.56)],
            -0.11, 0.02, lm, bevel=True, plane="XZ",
        )
    else:
        p.box((x0 - 0.09, -0.09, z1 - 0.01), (x1 + 0.09, 0.04, z1 + 0.14), lm, bevel=True)

    # Optional heritage louvered shutters
    if shutters:
        sw = min(0.38, w * 0.36)
        for side in (-1, 1):
            sx0 = (x0 - sw - 0.03) if side < 0 else (x1 + 0.03)
            sx1 = sx0 + sw
            p.box((sx0, -0.055, z0 + 0.02), (sx1, 0.005, z1 - 0.02), M["shutter_green"], bevel=True)
            for k in range(6):
                lz = z0 + 0.10 + (h - 0.20) * (k + 0.5) / 6.0
                p.box((sx0 + 0.03, -0.07, lz - 0.012), (sx1 - 0.03, -0.045, lz + 0.012), M["shutter_green"], bevel=False)

    # Recessed dark 3D interior room box
    add_recessed_room_box(p, M, x0 + 0.02, x1 - 0.02, z0 + 0.02, z1 - 0.02, y_front=y_gl + 0.02, style=room_style, seed=seed)


def add_striped_awning(p, M, x0, x1, z_top, drop=0.44, out=0.72, stripes=8, primary_mat=None, secondary_mat=None):
    """Sculpted fabric storefront awning with catenary rib sag, scalloped draped valance,
    enclosed side gussets, stitched hem piping, wall headbox flashing, and wrought-iron arms.
    """
    m_pri = primary_mat or M["awning_red"]
    m_sec = secondary_mat or M["awning_cream"]
    m_hem = M["awning_trim"]
    width = x1 - x0

    # Wall mounting headbox & zinc drip flashing along the top edge (hides wall-canvas joint)
    p.box((x0 - 0.02, -0.045, z_top - 0.01), (x1 + 0.02, 0.02, z_top + 0.055), M["iron"], bevel=True)

    # Subtle curved canvas roof sheet subdivided along slope (nv=6) and width (nu=2 per stripe)
    # with realistic catenary sag between 4 structural iron rafter ribs!
    n_ribs = 3  # 3 bays across width
    nv = 6
    thick = 0.014

    def slope_pt(x, t):
        # Normalized bay coordinate for catenary sag strictly BETWEEN rafters (zero at rafters!)
        u_total = (x - x0) / max(width, 1e-4)
        bay_u = (u_total * n_ribs) % 1.0
        rib_sag = -0.022 * math.sin(math.pi * bay_u) * math.sin(math.pi * t)
        # Gentle overall fabric sag along slope (rafters sit tucked 4 cm underneath canvas!)
        long_sag = -0.016 * math.sin(math.pi * t)
        # Subtle micro-wrinkle wave across fabric
        wrinkle = 0.003 * math.sin(u_total * math.pi * 10.0) * math.sin(math.pi * t)
        y = 0.01 - (out + 0.01) * t
        z = z_top - drop * t + rib_sag + long_sag + wrinkle
        return y, z

    def valance_pt(x, v):
        # Hanging scalloped valance skirt from z_top - drop down by valance_h(x)
        u_total = (x - x0) / max(width, 1e-4)
        # Scallop arc per stripe (0.13 m at valleys, 0.19 m at lobe centers)
        stripe_u = (u_total * stripes) % 1.0
        scallop = 0.13 + 0.058 * math.sin(math.pi * stripe_u)
        # Gentle fabric ripple / wind sway in Y along lower hem
        sway = -0.014 * math.sin(u_total * math.pi * stripes * 2.0) * (v ** 1.4)
        y = -out + sway
        z = (z_top - drop) - scallop * v
        return y, z

    for i in range(stripes):
        xa = x0 + width * i / stripes
        xb = x0 + width * (i + 1) / stripes
        xm = 0.5 * (xa + xb)
        m = m_pri if i % 2 == 0 else m_sec
        xs_s = (xa, xm, xb)

        # Build thick top-and-bottom canvas slope strip (2 x nv quads, smooth shaded across slope!)
        top_grid = []
        bot_grid = []
        for ix, xx in enumerate(xs_s):
            t_col, b_col = [], []
            for j in range(nv + 1):
                tt = j / nv
                yy, zz = slope_pt(xx, tt)
                t_col.append(p.bm.verts.new((xx, yy, zz)))
                b_col.append(p.bm.verts.new((xx, yy + thick * 0.4, zz - thick)))
            top_grid.append(t_col)
            bot_grid.append(b_col)

        s_faces = []
        for ix in range(2):
            for j in range(nv):
                s_faces.append(p.bm.faces.new((top_grid[ix][j], top_grid[ix + 1][j], top_grid[ix + 1][j + 1], top_grid[ix][j + 1])))
                s_faces.append(p.bm.faces.new((bot_grid[ix][j], bot_grid[ix][j + 1], bot_grid[ix + 1][j + 1], bot_grid[ix + 1][j])))
        # Cap top and front seam of slope
        for ix in range(2):
            s_faces.append(p.bm.faces.new((top_grid[ix][0], bot_grid[ix][0], bot_grid[ix + 1][0], top_grid[ix + 1][0])))
            s_faces.append(p.bm.faces.new((top_grid[ix][nv], top_grid[ix + 1][nv], bot_grid[ix + 1][nv], bot_grid[ix][nv])))
        bmesh.ops.recalc_face_normals(p.bm, faces=s_faces)
        mi = p._mi(m)
        for f in s_faces:
            f.material_index = mi
            f.smooth = True
        p._project_uvs(s_faces)

        # Build draped scalloped valance skirt (4 sub-segments across each stripe so scallops curve cleanly!)
        n_sc = 4
        xs_v = [xa + (xb - xa) * k / n_sc for k in range(n_sc + 1)]
        v_top_f, v_bot_f = [], []
        v_top_b, v_bot_b = [], []
        for xx in xs_v:
            y0, z0 = valance_pt(xx, 0.0)
            y1, z1 = valance_pt(xx, 1.0)
            v_top_f.append(p.bm.verts.new((xx, y0, z0)))
            v_bot_f.append(p.bm.verts.new((xx, y1, z1)))
            v_top_b.append(p.bm.verts.new((xx, y0 + thick, z0)))
            v_bot_b.append(p.bm.verts.new((xx, y1 + thick, z1)))
        v_faces = []
        for k in range(n_sc):
            v_faces.append(p.bm.faces.new((v_top_f[k], v_top_f[k + 1], v_bot_f[k + 1], v_bot_f[k])))
            v_faces.append(p.bm.faces.new((v_top_b[k], v_bot_b[k], v_bot_b[k + 1], v_top_b[k + 1])))
            v_faces.append(p.bm.faces.new((v_bot_f[k], v_bot_f[k + 1], v_bot_b[k + 1], v_bot_b[k])))
        bmesh.ops.recalc_face_normals(p.bm, faces=v_faces)
        for f in v_faces:
            f.material_index = mi
            f.smooth = True
        p._project_uvs(v_faces)

        # Dark stitched hem braid / weathered piping along bottom edge of each scallop
        for k in range(n_sc):
            y1a, z1a = valance_pt(xs_v[k], 1.0)
            y1b, z1b = valance_pt(xs_v[k + 1], 1.0)
            add_tube(p, (xs_v[k], y1a + thick * 0.5, z1a), (xs_v[k + 1], y1b + thick * 0.5, z1b), 0.009, m_hem, seg=6)

    # Triangular canvas end gussets (left & right closed awning sides)
    for side_idx, sx in enumerate((x0, x1)):
        m_side = m_pri if side_idx == 0 else m_sec
        x_in = sx + (0.016 if side_idx == 0 else -0.016)
        xa_g, xb_g = (sx, x_in) if side_idx == 0 else (x_in, sx)
        # Side triangle from wall top -> outer eave lip -> wall eave height
        pts_yz = [(0.01, z_top), (-out, z_top - drop), (0.01, z_top - drop)]
        f_v = [p.bm.verts.new((xa_g, y, z)) for y, z in pts_yz]
        b_v = [p.bm.verts.new((xb_g, y, z)) for y, z in pts_yz]
        g_faces = [p.bm.faces.new(f_v), p.bm.faces.new(b_v[::-1])]
        for k in range(3):
            j = (k + 1) % 3
            g_faces.append(p.bm.faces.new((f_v[k], b_v[k], b_v[j], f_v[j])))
        bmesh.ops.recalc_face_normals(p.bm, faces=g_faces)
        p._finish(f_v + b_v, m_side, False)

    # Structural wrought-iron front roller bar, interior rafter ribs (tucked cleanly UNDER canvas) & wall arms
    add_tube(p, (x0 + 0.02, -out + 0.035, z_top - drop - 0.028), (x1 - 0.02, -out + 0.035, z_top - drop - 0.028), 0.014, M["iron"], seg=8)
    for r_i in range(n_ribs + 1):
        rx = x0 + width * r_i / n_ribs
        if 0 < r_i < n_ribs:
            add_tube(p, (rx, 0.0, z_top - 0.048), (rx, -out + 0.035, z_top - drop - 0.035), 0.011, M["iron"], seg=6)
    for sx in (x0 + 0.04, x1 - 0.04):
        add_tube(p, (sx, 0.0, z_top - drop - 0.24), (sx, -out + 0.04, z_top - drop - 0.03), 0.017, M["iron"], seg=8)
        # Wall mounting escutcheon plate
        p.box((sx - 0.035, -0.025, z_top - drop - 0.29), (sx + 0.035, 0.01, z_top - drop - 0.19), M["iron"], bevel=False)


def add_rooftop_hvac_unit(p, M, cx=0.0, cy=0.0, z0=HALF_H):
    """Commercial galvanized HVAC condensing unit on rubber isolation rails (photoreal detail)."""
    # Rubber rails & steel curb
    for dy in (-0.42, 0.42):
        p.box((cx - 0.68, cy + dy - 0.05, z0), (cx + 0.68, cy + dy + 0.05, z0 + 0.06), M["rubber"], bevel=False)
    p.box((cx - 0.64, cy - 0.48, z0 + 0.06), (cx + 0.64, cy + 0.48, z0 + 0.14), M["galv_dark"], bevel=False)
    # Dark interior fan well
    p.box((cx - 0.58, cy - 0.42, z0 + 0.14), (cx + 0.58, cy + 0.42, z0 + 0.72), M["int_dark"], bevel=False)
    # Corner structural posts
    for sx in (-1, 1):
        for sy in (-1, 1):
            p.box((cx + sx * 0.56 - 0.05, cy + sy * 0.40 - 0.05, z0 + 0.14),
                  (cx + sx * 0.56 + 0.05, cy + sy * 0.40 + 0.05, z0 + 0.88), M["galv_steel"], bevel=True)
    # Top collar framing fan well & horizontal louvers on front/back
    for sy in (-1, 1):
        y0 = cy + (0.40 if sy > 0 else -0.45)
        y1 = y0 + 0.05
        p.box((cx - 0.60, y0, z0 + 0.14), (cx + 0.60, y1, z0 + 0.24), M["galv_steel"], bevel=False)
        p.box((cx - 0.60, y0, z0 + 0.78), (cx + 0.60, y1, z0 + 0.88), M["galv_steel"], bevel=False)
        for k in range(6):
            lz = z0 + 0.28 + k * 0.08
            add_angled_box(p, (cx, cy + sy * 0.44, lz), (1.02, 0.04, 0.016), (sy * math.radians(30), 0.0, 0.0), M["galv_dark"])
    # Left/right service panels
    p.box((cx - 0.61, cy - 0.43, z0 + 0.14), (cx - 0.55, cy + 0.43, z0 + 0.88), M["galv_steel"], bevel=False)
    p.box((cx + 0.55, cy - 0.43, z0 + 0.14), (cx + 0.61, cy + 0.43, z0 + 0.88), M["galv_steel"], bevel=False)
    # Top fan shroud ring + fan hub + 4 angled blades + safety grille bars
    p.cyl((cx, cy, z0 + 0.72), 0.34, 0.18, M["galv_dark"], seg=16)
    p.cyl((cx, cy, z0 + 0.74), 0.075, 0.12, M["iron"], seg=10)
    for bi in range(4):
        ang = bi * math.pi * 0.5
        add_angled_box(
            p, (cx + 0.16 * math.cos(ang), cy + 0.16 * math.sin(ang), z0 + 0.80),
            (0.24, 0.08, 0.015), (math.radians(20), 0.0, ang), M["galv_steel"],
        )
    for gx in (-0.22, -0.11, 0.0, 0.11, 0.22):
        add_tube(p, (cx + gx, cy - 0.34, z0 + 0.90), (cx + gx, cy + 0.34, z0 + 0.90), 0.008, M["iron"], seg=6)
    # Insulated copper refrigerant line & disconnect box
    p.box((cx + 0.61, cy - 0.14, z0 + 0.36), (cx + 0.72, cy + 0.14, z0 + 0.64), M["galv_dark"], bevel=True)
    add_tube(p, (cx + 0.66, cy + 0.24, z0 + 0.40), (cx + 0.66, cy + 0.24, z0), 0.025, M["copper"], seg=8)
    add_tube(p, (cx + 0.66, cy + 0.32, z0 + 0.32), (cx + 0.66, cy + 0.32, z0), 0.018, M["copper"], seg=8)
