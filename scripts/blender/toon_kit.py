"""Shared GLB-safe PBR material system and metric-UV mesh primitives for scripts/blender/.

Every building module, prop, RV, and farm structure goes through `mat()` and `Part`:
  - `mat()` returns a glTF-exportable Principled BSDF backed strictly by baked PNG image textures
    (sRGB Base Color, Non-Color ORM [R=Occlusion, G=Roughness, B=Metallic], Non-Color OpenGL Normal,
    and optional sRGB Emissive) combined from scanned CC0 textures (`cc0-assets.json`) and
    deterministic procedural architectural detail (`bake.py`). Zero unbaked procedural shader nodes.
  - Albedos are physically calibrated (R4) and daytime emissions are suppressed on unlit bulbs,
    windows, clocks, and posters while active signs use emissive textures at realistic strength (R3).
  - `material_variants()` / `mat(..., variant=...)` bake distinct variant materials for R64 without
    object-info shader randomness.
  - `Part` writes box-projected UVs in metres on every primitive so texel density is consistent
    across modules and survives glTF/GLB export.
"""

import hashlib
import json
import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bake as BAKE  # noqa: E402

# ---- materials ------------------------------------------------------------------------------------------------------

_mats = {}

# Global daytime toggle (R3): when True, bulbs / shop windows / clocks / posters do not emit;
# active signs use emissive textures at realistic daytime strength.
DAYLIGHT = True


def set_daylight(day=True):
    """Switch between daytime (unlit bulbs/windows) and night emission mode."""
    global DAYLIGHT
    DAYLIGHT = bool(day)


# Cell (width, floor_height) in metres for unit-cell building modules so Part.obj() emits true metric UVs
# without requiring edits to building_types.py / suburban_types.py / rural_types.py.
CELL_SIZES = {
    # City
    "Brownstone": (3.0, 3.1),
    "Diner": (3.2, 3.8),
    "Bakery": (3.0, 3.0),
    "Fire Station": (4.2, 4.2),
    "Library": (3.6, 4.4),
    "Office Tower": (3.2, 3.4),
    "Apartments": (3.2, 3.0),
    "Town Hall": (3.6, 4.2),
    "Cinema": (3.4, 4.2),
    "School": (3.6, 3.7),
    # Suburban
    "Ranch House": (3.4, 3.0),
    "Colonial": (3.3, 3.0),
    "Craftsman": (3.4, 3.0),
    "Cape Cod": (3.3, 3.0),
    "Modern Farmhouse": (3.5, 3.1),
    "Mid-Century": (3.6, 3.0),
    "Supermarket": (5.0, 6.5),
    "RV Park Office": (3.2, 3.0),
    # Rural
    "Farmhouse": (3.4, 3.0),
    "Barn": (4.2, 4.0),
    "Machine Shed": (5.0, 5.0),
    "Chicken Coop": (2.0, 2.15),
}
_CELL_PREFIXES = sorted(CELL_SIZES.keys(), key=len, reverse=True)

# Deterministic R64 variant presets: (hue_delta, sat_mult, val_mult, rough_delta, weathering_delta).
VARIANT_PRESETS = {
    "default": (0.0, 1.0, 1.0, 0.0, 0.0),
    "aged": (0.005, 0.85, 0.88, 0.06, 0.25),
    "weathered": (-0.008, 0.78, 0.84, 0.09, 0.35),
    "warm": (0.015, 1.05, 0.96, 0.0, 0.05),
    "cool": (-0.018, 0.92, 0.94, 0.02, 0.05),
    "sun_faded": (0.006, 0.72, 1.08, 0.05, 0.20),
    # Brick tone variants
    "brick_terracotta": (0.012, 1.08, 1.06, 0.0, 0.05),
    "brick_brownstone": (-0.010, 0.85, 0.76, 0.04, 0.20),
    "brick_buff": (0.055, 0.65, 1.45, 0.02, 0.10),
    # Siding / paint colour variants
    "paint_slate": (-0.04, 0.75, 0.82, 0.03, 0.10),
    "paint_sage": (0.18, 0.68, 0.90, 0.03, 0.10),
    "paint_cream": (0.03, 0.35, 1.15, 0.0, 0.05),
    "paint_crimson": (-0.01, 1.05, 0.78, -0.04, 0.05),
    "paint_navy": (-0.08, 0.90, 0.65, -0.03, 0.05),
}

# Normal map strengths tuned per archetype so detail reads cleanly without aliasing/sparkle.
_NORMAL_STRENGTH = {
    "brick": 0.95,
    "ashlar": 0.85,
    "stone": 1.0,
    "lap_siding": 0.90,
    "board_and_batten": 0.90,
    "shingles": 0.95,
    "standing_seam": 0.90,
    "corrugated_metal": 0.95,
    "concrete": 0.65,
    "concrete_panel": 0.70,
    "asphalt": 0.75,
    "gravel": 0.95,
    "wood": 0.80,
    "wood_batten": 0.85,
    "bark": 1.0,
    "soil": 0.90,
    "stucco": 0.45,
    "grass": 0.75,
    "metal": 0.40,
    "gelcoat": 0.14,
    "painted_metal": 0.22,
    "brushed_metal": 0.30,
    "rubber": 0.28,
    "glass": 0.04,
    "bulb": 0.05,
    "sign": 0.25,
    "poster": 0.20,
}


def _infer_archetype(name, rough, metal, emit, brick, ashlar, paving, siding, batten):
    """Infer the real-world PBR archetype from explicit pattern tuples and material name."""
    lo = name.lower()
    if brick:
        return "wood" if "plank" in lo else "brick"
    if ashlar:
        if any(k in lo for k in ("concrete", "silo", "tilt-up", "panel")):
            return "concrete_panel"
        if any(k in lo for k in ("fieldstone", "river stone", "stacked stone")):
            return "stone"
        return "ashlar"
    if siding:
        if "shingle" in lo:
            return "shingles"
        if "log" in lo:
            return "wood"
        return "lap_siding"
    if batten:
        return "wood_batten" if any(k in lo for k in ("walnut", "slat", "wood", "oak")) else "board_and_batten"
    if paving:
        if any(k in lo for k in ("shingle", "roof tile", "coop roof", "slate")):
            return "shingles"
        if any(k in lo for k in ("standing seam", "farmhouse roof")):
            return "standing_seam"
        if any(k in lo for k in ("tin", "shed roof", "corrugat")):
            return "corrugated_metal"
        return "concrete"

    # Name-based archetype inference for non-patterned calls
    if "bulb" in lo:
        return "bulb"
    if "glass" in lo or "water" in lo:
        return "glass"
    if "poster" in lo:
        return "poster"
    if any(k in lo for k in ("neon", "sign glow", "beacon")):
        return "sign"
    if "rubber" in lo:
        return "rubber"
    if "gelcoat" in lo:
        return "gelcoat"
    if any(k in lo for k in ("asphalt", "roof tar")):
        return "asphalt"
    if "gravel" in lo:
        return "gravel"
    if any(k in lo for k in ("concrete", "sidewalk", "driveway", "walkway", "panel joint")):
        return "concrete"
    if any(k in lo for k in ("soil", "mud", "dirt", "stubble")):
        return "soil"
    if "bark" in lo:
        return "bark"
    if any(k in lo for k in ("lawn", "grass")):
        return "grass"
    if any(k in lo for k in ("shed steel", "roll door", "corrugat")):
        return "corrugated_metal"
    if "barn red" in lo:
        return "board_and_batten"
    if any(k in lo for k in ("farmhouse white", "clapboard")):
        return "lap_siding"
    if any(k in lo for k in ("roof slate", "mansard slate")):
        return "shingles"
    if any(k in lo for k in ("wood", "oak", "porch boards", "plank", "shutter", "door ", "hay", "wheat")):
        return "wood"
    if any(k in lo for k in ("stone", "granite", "marble", "limestone")):
        return "ashlar"
    if metal >= 0.4 or any(k in lo for k in ("copper", "bronze", "chrome", "gold", "steel", "aluminium", "iron",
                                              "fire escape", "cupola green", "ac grey", "silo band", "silo dome",
                                              "silo blue")):
        return "metal"
    return "stucco"


def _tune_surface_params(name, archetype, rough, metal, emit, coat, transmission, ior, emissive_active, day):
    """Apply physical surface adjustments (R3 daytime emission, metallic copper patina, glass IOR)."""
    lo = name.lower()
    if "copper patina" in lo:
        metal = max(metal, 0.65)
        rough = 0.48
    elif "cupola green" in lo:
        metal = max(metal, 0.50)
        rough = 0.45
    elif "diner teal" in lo:
        rough = 0.34
        coat = max(coat, 0.35)
    elif archetype == "brick":
        rough = max(rough, 0.72)
    elif archetype == "ashlar" or archetype == "stone":
        rough = max(rough, 0.70)
    elif archetype == "shingles":
        rough = max(rough, 0.80)
    elif archetype == "lap_siding" or archetype == "board_and_batten":
        rough = max(0.45, min(rough, 0.75))
    elif archetype == "standing_seam":
        metal = max(metal, 0.68)
        rough = 0.38
    elif archetype == "corrugated_metal":
        metal = max(metal, 0.72)
        rough = 0.42
    elif archetype == "gelcoat":
        coat = max(coat, 0.72)
        if abs(rough - 0.55) < 1e-4:
            rough = 0.20
        rough = min(rough, 0.34)
    elif archetype == "painted_metal":
        if abs(rough - 0.55) < 1e-4:
            rough = 0.38
    elif archetype == "brushed_metal":
        if abs(rough - 0.55) < 1e-4:
            rough = 0.28
        if metal < 0.01:
            metal = 0.85
    elif archetype == "rubber":
        metal = 0.0
        rough = max(rough, 0.65)
    elif archetype == "glass":
        rough = min(rough, 0.03)
        ior = 1.5 if ior in (1.45, 1.52) else ior
        if "water" in lo:
            coat = max(coat, 0.35)
            transmission = max(transmission, 0.90)
        elif "curtain" in lo:
            coat = max(coat, 0.85)
            transmission = max(transmission, 1.0)
        elif "warm" in lo:
            coat = max(coat, 0.60)
            transmission = max(transmission, 1.0)
        else:
            coat = max(coat, 0.72)
            transmission = max(transmission, 1.0)
    elif archetype == "bulb":
        rough = 0.25
        ior = 1.48

    # R3: Emission control in daytime
    emit_out = 0.0
    if emissive_active is True:
        emit_out = max(float(emit), 1.5)
    elif emissive_active is False:
        emit_out = 0.0
    elif emit > 0.0:
        if not day:
            # Night mode: allow lights/windows/signs at realistic capped strength
            emit_out = min(float(emit), 3.5)
        else:
            # Daytime mode (R3): bulbs, windows, clocks, posters are OFF; active signs & beacons use realistic strength
            if archetype == "bulb":
                emit_out = 0.0
                if transmission == 0.0:
                    transmission = 0.65
            elif archetype in ("glass", "poster") or "clock" in lo:
                emit_out = 0.0
            elif "beacon" in lo:
                emit_out = 2.2
            elif archetype == "sign":
                emit_out = 1.05 if "neon" in lo else 0.85
            else:
                emit_out = 0.0

    return rough, metal, emit_out, coat, transmission, ior


def _get_gltf_output_group():
    """Return the `glTF Material Output` node group recognized 1:1 by Blender's glTF exporter for Occlusion."""
    ng = bpy.data.node_groups.get("glTF Material Output")
    if ng is None:
        ng = bpy.data.node_groups.new("glTF Material Output", "ShaderNodeTree")
        ng.interface.new_socket("Occlusion", in_out="INPUT", socket_type="NodeSocketFloat")
    return ng


def _load_baked_image(path, colorspace):
    """Load a baked PNG into bpy.data.images (deduplicated by absolute path)."""
    abspath = os.path.abspath(path)
    for img in bpy.data.images:
        if img.filepath == abspath:
            if img.colorspace_settings.name != colorspace:
                img.colorspace_settings.name = colorspace
            return img
    img = bpy.data.images.load(abspath, check_existing=True)
    img.colorspace_settings.name = colorspace
    return img


def _resolve_variant(variant):
    """Resolve a variant name or tuple into (label, (dh, ds, dv), rough_delta, weather_delta)."""
    if not variant or variant == "default":
        return None, None, 0.0, 0.0
    if isinstance(variant, str):
        dh, ds, dv, dr, dw = VARIANT_PRESETS.get(variant, (0.0, 1.0, 1.0, 0.0, 0.0))
        return variant, (dh, ds, dv), dr, dw
    if isinstance(variant, int):
        keys = ["default", "aged", "warm", "cool", "weathered", "sun_faded"]
        k = keys[variant % len(keys)]
        dh, ds, dv, dr, dw = VARIANT_PRESETS[k]
        return f"v{variant}", (dh, ds, dv), dr, dw
    if isinstance(variant, (tuple, list)) and len(variant) >= 2:
        label = str(variant[0])
        vals = variant[1]
        dh, ds, dv = vals[0], vals[1], vals[2]
        dr = vals[3] if len(vals) > 3 else 0.0
        dw = vals[4] if len(vals) > 4 else 0.0
        return label, (dh, ds, dv), dr, dw
    return str(variant), None, 0.0, 0.0


def mat(
    name,
    rgb,
    rough=0.55,
    metal=0.0,
    emit=0.0,
    coat=0.0,
    brick=None,
    ashlar=None,
    paving=None,
    siding=None,
    batten=None,
    *,
    archetype=None,
    tile=None,
    weathering=0.35,
    emissive_active=None,
    transmission=0.0,
    ior=1.45,
    sheen=0.0,
    variant=None,
    tex_size=None,
    day=None,
):
    """One glTF-exportable PBR Principled BSDF material per name (and optional variant).

    Backward-compatible with existing call sites (`brick`, `ashlar`, `paving`, `siding`, `batten`
    tuples). All procedural and CC0 scanned detail is baked to cached PNGs under
    `scripts/blender/assets/baked/` so the Blender node tree maps 1:1 to glTF 2.0 PBR.
    """
    is_day = DAYLIGHT if day is None else bool(day)
    v_label, v_shift, v_dr, v_dw = _resolve_variant(variant)
    mat_name = f"{name} [{v_label}]" if v_label else name

    if mat_name in _mats:
        cached = _mats[mat_name]
        try:
            if cached.name in bpy.data.materials:
                return cached
        except ReferenceError:
            pass
        _mats.pop(mat_name, None)

    arch = archetype or _infer_archetype(name, rough, metal, emit, brick, ashlar, paving, siding, batten)
    joint_rgb = None
    for pat in (brick, ashlar, paving, siding, batten):
        if pat:
            joint_rgb = pat[0]
            break

    eff_rough, eff_metal, eff_emit, eff_coat, eff_trans, eff_ior = _tune_surface_params(
        name, arch, rough, metal, emit, coat, transmission, ior, emissive_active, is_day
    )
    eff_rough = max(0.02, min(0.98, eff_rough + v_dr))
    eff_weather = max(0.0, min(1.0, weathering + v_dw))

    # Adjust glass_lit / glass transmittance tint: in Principled BSDF & KHR_materials_transmission,
    # Base Color filters transmitted rays, while Transmission = 1.0 eliminates milky diffuse haze and
    # Fresnel IOR 1.5 + clearcoat provides crisp exterior sky reflection over the dark interior box.
    eff_rgb = rgb
    eff_alpha = 1.0
    if name == "Window Glass":
        eff_rgb = (0.58, 0.68, 0.74)
        eff_alpha = 0.40
    elif name == "Window Glass Warm":
        eff_rgb = (0.72, 0.72, 0.68) if is_day else (0.82, 0.68, 0.42)
        eff_alpha = 0.34
    elif name == "Curtain Glass":
        eff_rgb = (0.40, 0.56, 0.70)
        eff_alpha = 0.52
    elif arch == "glass" and "water" not in name.lower():
        eff_alpha = 0.40
    elif name == "Bulb Glow" and is_day and emissive_active is not True:
        eff_rgb = (0.74, 0.70, 0.60)

    # Use 512px for patterned/hero surfaces, 256px for simple smooth/glass/bulb surfaces for fast bakes & slim GLBs.
    if tex_size is None:
        tex_size = 256 if arch in ("glass", "bulb", "sign", "gelcoat", "painted_metal", "rubber") else 512

    emit_rgb = None
    if eff_emit > 0.0:
        if "neon" in name.lower() or "beacon" in name.lower():
            emit_rgb = (0.88, 0.10, 0.08)
        elif "sign glow" in name.lower():
            emit_rgb = (0.95, 0.90, 0.78)
        else:
            emit_rgb = tuple(min(1.0, max(0.0, float(c))) for c in rgb)

    baked = BAKE.bake_material_textures(
        name=mat_name if v_label else name,
        archetype=arch,
        rgb=eff_rgb,
        rough=eff_rough,
        metal=eff_metal,
        joint_rgb=joint_rgb,
        weathering=eff_weather,
        emit_rgb=emit_rgb,
        emit_strength=eff_emit,
        variant_shift=v_shift,
        size=tex_size,
        tile=tile,
    )
    tile_u, tile_v = baked["tile"]

    m = bpy.data.materials.new(mat_name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (620, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (300, 0)
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    # UV -> Mapping (maps 1:1 to KHR_texture_transform in glTF 2.0)
    tc = nt.nodes.new("ShaderNodeTexCoord")
    tc.location = (-760, 0)
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.location = (-540, 0)
    mp.inputs["Scale"].default_value = (1.0 / max(tile_u, 1e-3), 1.0 / max(tile_v, 1e-3), 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    # Base Color texture (sRGB) -> Principled BSDF Base Color
    tex_col = nt.nodes.new("ShaderNodeTexImage")
    tex_col.name = "BaseColorTex"
    tex_col.location = (-240, 260)
    tex_col.image = _load_baked_image(baked["basecolor"], "sRGB")
    nt.links.new(mp.outputs["Vector"], tex_col.inputs["Vector"])
    nt.links.new(tex_col.outputs["Color"], bsdf.inputs["Base Color"])

    # Packed ORM texture (Non-Color: R=Occlusion, G=Roughness, B=Metallic).
    # Note: Blender 5.3's glTF exporter (`io_scene_gltf2/blender/exp/material/texture.py:__gather_sampler`)
    # logs "More than one shader node tex image used for a texture" whenever multiple PBR sockets
    # (Occlusion, Roughness, Metallic) share one ORM image, because it checks `len(shader_nodes) > 1`
    # without deduplicating identical `ShaderNodeTexImage` references. All 3 channels come from this
    # single `ORMTex` node with identical sampler/UV settings, so the exported glTF ORM texture and
    # sampler are exact and the warning is harmless.
    tex_orm = nt.nodes.new("ShaderNodeTexImage")
    tex_orm.name = "ORMTex"
    tex_orm.location = (-240, -20)
    tex_orm.image = _load_baked_image(baked["orm"], "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_orm.inputs["Vector"])

    sep = nt.nodes.new("ShaderNodeSeparateColor")
    sep.mode = "RGB"
    sep.location = (40, -20)
    nt.links.new(tex_orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    # glTF Material Output (Occlusion channel from ORM Red -> glTF occlusionTexture sharing ORM image)
    gltf_out = nt.nodes.new("ShaderNodeGroup")
    gltf_out.node_tree = _get_gltf_output_group()
    gltf_out.location = (300, -340)
    nt.links.new(sep.outputs["Red"], gltf_out.inputs["Occlusion"])

    # OpenGL Tangent-Space Normal Map (Non-Color)
    tex_nor = nt.nodes.new("ShaderNodeTexImage")
    tex_nor.name = "NormalTex"
    tex_nor.location = (-240, -300)
    tex_nor.image = _load_baked_image(baked["normal"], "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_nor.inputs["Vector"])

    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.space = "TANGENT"
    nmap.location = (40, -300)
    nmap.inputs["Strength"].default_value = _NORMAL_STRENGTH.get(arch, 0.65)
    nt.links.new(tex_nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    # Scalar glTF / KHR PBR inputs
    bsdf.inputs["IOR"].default_value = eff_ior
    if eff_coat > 0.0:
        bsdf.inputs["Coat Weight"].default_value = eff_coat
        bsdf.inputs["Coat Roughness"].default_value = 0.02 if arch == "glass" else (0.04 if arch in ("gelcoat", "painted_metal") else 0.06)
    if eff_trans > 0.0:
        bsdf.inputs["Transmission Weight"].default_value = eff_trans
        if hasattr(m, "use_raytrace_refraction"):
            m.use_raytrace_refraction = True
        if hasattr(m, "use_transparent_shadow"):
            m.use_transparent_shadow = True
    if eff_alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = eff_alpha
        if hasattr(m, "surface_render_method"):
            m.surface_render_method = "BLENDED"
    if sheen > 0.0 and "Sheen Weight" in bsdf.inputs:
        # Canonical glTF KHR_materials_sheen: Weight=1.0 with Sheen Tint=(s, s, s, 1.0) so Blender's
        # glTF exporter emits sheenColorFactor=[s, s, s] and round-trips identically (Weight=s with
        # default white tint exports [1, 1, 1] and re-imports as full sheen).
        if "Sheen Tint" in bsdf.inputs:
            bsdf.inputs["Sheen Weight"].default_value = 1.0
            bsdf.inputs["Sheen Tint"].default_value = (float(sheen), float(sheen), float(sheen), 1.0)
        else:
            bsdf.inputs["Sheen Weight"].default_value = float(sheen)

    # Emissive texture (only when active, R3)
    if baked["emissive"] and eff_emit > 0.0:
        tex_em = nt.nodes.new("ShaderNodeTexImage")
        tex_em.name = "EmissiveTex"
        tex_em.location = (-240, -560)
        tex_em.image = _load_baked_image(baked["emissive"], "sRGB")
        nt.links.new(mp.outputs["Vector"], tex_em.inputs["Vector"])
        nt.links.new(tex_em.outputs["Color"], bsdf.inputs["Emission Color"])
        bsdf.inputs["Emission Strength"].default_value = eff_emit
    else:
        bsdf.inputs["Emission Strength"].default_value = 0.0

    # Store original spec so material_variants() can derive variants from any mat() material
    m["_pbr_spec"] = json.dumps({
        "name": name,
        "rgb": [float(c) for c in rgb],
        "rough": float(rough),
        "metal": float(metal),
        "emit": float(emit),
        "coat": float(coat),
        "archetype": arch,
        "joint_rgb": [float(c) for c in joint_rgb] if joint_rgb is not None else None,
        "tile": [tile_u, tile_v],
        "weathering": float(weathering),
        "transmission": float(transmission),
        "ior": float(ior),
        "sheen": float(sheen),
        "tex_size": int(tex_size),
        "day": is_day,
    })

    _mats[mat_name] = m
    return m


def material_variants(base_mat, variants=("default", "aged", "warm", "cool")):
    """Build a dict `{variant_name: Material}` of GLB-safe baked PBR variants from `base_mat` (R64).

    Each variant is a separate baked material (no Object Info shader randomness). Pass the resulting
    names to `bake.embed_gltf_material_variants()` when exporting a GLB with KHR_materials_variants,
    or assign them directly to separate asset instances.
    """
    raw = base_mat.get("_pbr_spec")
    if not raw:
        return {"default": base_mat}
    spec = json.loads(raw)
    out = {}
    for v in variants:
        if v == "default":
            out["default"] = base_mat
            continue
        joint = tuple(spec["joint_rgb"]) if spec.get("joint_rgb") else None
        kw = dict(
            rough=spec["rough"],
            metal=spec["metal"],
            emit=spec["emit"],
            coat=spec["coat"],
            archetype=spec["archetype"],
            tile=tuple(spec["tile"]),
            weathering=spec["weathering"],
            transmission=spec["transmission"],
            ior=spec["ior"],
            sheen=spec["sheen"],
            tex_size=spec["tex_size"],
            day=spec["day"],
            variant=v,
        )
        if joint is not None:
            if spec["archetype"] == "brick":
                kw["brick"] = (joint, 1.0)
            elif spec["archetype"] in ("ashlar", "stone", "concrete_panel"):
                kw["ashlar"] = (joint, 1.0)
            elif spec["archetype"] == "lap_siding":
                kw["siding"] = (joint, 1.0)
            elif spec["archetype"] in ("board_and_batten", "wood_batten"):
                kw["batten"] = (joint, 1.0)
            else:
                kw["paving"] = (joint, 1.0)
        label = v[0] if isinstance(v, (tuple, list)) else str(v)
        out[label] = mat(spec["name"], tuple(spec["rgb"]), **kw)
    return out


def rescaled(m, factor, force=False):
    """Copy of a material with its UV mapping scale multiplied by `factor` (KHR_texture_transform).

    Legacy call sites (e.g. building_types.py:866) call `rescaled(walls, 1.0 / cell_w)` to convert
    unit-cell Object-coordinate patterns to metres for gable walls. Metric-UV PBR materials already
    share 1 UV unit = 1 metre across both Part modules and metre-space gables, so they return `m`
    unchanged unless `force=True`.
    """
    if not force and "_pbr_spec" in m:
        return m
    name = f"{m.name} x{factor:.3f}"
    if name in bpy.data.materials:
        return bpy.data.materials[name]
    c = m.copy()
    c.name = name
    for n in c.node_tree.nodes:
        if n.bl_idname == "ShaderNodeMapping":
            s = n.inputs["Scale"].default_value
            n.inputs["Scale"].default_value = (s[0] * factor, s[1] * factor, s[2])
        elif n.bl_idname == "ShaderNodeTexBrick":
            n.inputs["Scale"].default_value *= factor
    return c


def palette():
    """Shared physically calibrated PBR materials every theme draws from."""
    return {
        "white": mat("Trim White", (0.68, 0.66, 0.61), rough=0.52),
        "cream": mat("Stone Cream", (0.62, 0.56, 0.45), rough=0.75, archetype="ashlar"),
        "glass": mat("Window Glass", (0.58, 0.68, 0.74), rough=0.025, coat=0.72, archetype="glass", transmission=1.0, ior=1.5),
        "glass_lit": mat("Window Glass Warm", (0.72, 0.72, 0.68), rough=0.025, coat=0.60, emit=0.6, archetype="glass", transmission=1.0, ior=1.5),
        "charcoal": mat("Charcoal", (0.055, 0.058, 0.064), rough=0.55, metal=0.25, archetype="painted_metal"),
        "chrome": mat("Chrome", (0.82, 0.84, 0.86), rough=0.18, metal=0.95, archetype="brushed_metal"),
        "gold": mat("Gold", (0.76, 0.58, 0.24), rough=0.28, metal=0.90, coat=0.2, archetype="brushed_metal"),
        "gravel": mat("Roof Gravel", (0.28, 0.27, 0.25), rough=0.92, archetype="gravel"),
        "tar": mat("Roof Tar", (0.075, 0.078, 0.084), rough=0.86, archetype="asphalt"),
        "leaf": mat("Leaf Green", (0.085, 0.165, 0.055), rough=0.65, archetype="grass"),
        "leaf_dark": mat("Leaf Dark", (0.048, 0.105, 0.042), rough=0.68, archetype="grass"),
        "flower_red": mat("Flower Red", (0.42, 0.09, 0.10), rough=0.65),
        "flower_yellow": mat("Flower Yellow", (0.58, 0.44, 0.11), rough=0.65),
        "wood": mat("Wood Brown", (0.24, 0.14, 0.075), rough=0.72, archetype="wood"),
        "bulb": mat("Bulb Glow", (0.74, 0.70, 0.60), rough=0.25, emit=6.0, archetype="bulb", transmission=0.65, ior=1.48),
        "red": mat("Signal Red", (0.38, 0.065, 0.055), rough=0.42, coat=0.25, archetype="painted_metal"),
        "rubber": mat("Rubber", (0.042, 0.043, 0.045), rough=0.86, archetype="rubber"),
    }


def _is_glass_mat(m):
    """True if `m` is an architectural glass material (not opaque door wood, niche shadow, or wire)."""
    if m is None:
        return False
    raw = m.get("_pbr_spec")
    if raw:
        try:
            if json.loads(raw).get("archetype") == "glass":
                return True
        except Exception:
            pass
    lo = m.name.lower()
    return "glass" in lo


def interior_palette():
    """Shared GLB-safe baked PBR materials for recessed room boxes, blinds, curtains, and storefront fixtures.

    Albedos are calibrated for shaded indoor spaces seen through daylight glazing (~3 stops darker than
    sunlit exteriors so rooms read as deep dark interiors while blinds, curtains, and shop fixtures remain legible).
    """
    return {
        "walls": (
            mat("Interior Wall Warm", (0.095, 0.082, 0.068), rough=0.90, archetype="stucco", weathering=0.15, tex_size=256),
            mat("Interior Wall Cool", (0.078, 0.086, 0.098), rough=0.90, archetype="stucco", weathering=0.15, tex_size=256),
            mat("Interior Wall Sage", (0.076, 0.092, 0.082), rough=0.90, archetype="stucco", weathering=0.15, tex_size=256),
            mat("Interior Wall Brick", (0.098, 0.064, 0.052), rough=0.88, archetype="brick", weathering=0.20, tex_size=256),
        ),
        "floor_wood": mat("Interior Floor Wood", (0.075, 0.048, 0.032), rough=0.74, archetype="wood", weathering=0.15, tex_size=256),
        "floor_tile": mat("Interior Floor Tile", (0.105, 0.100, 0.092), rough=0.64, archetype="concrete_panel", weathering=0.10, tex_size=256),
        "ceiling": mat("Interior Ceiling", (0.135, 0.128, 0.120), rough=0.90, archetype="stucco", weathering=0.10, tex_size=256),
        "ceiling_office": mat("Interior Ceiling Office", (0.175, 0.180, 0.185), rough=0.84, archetype="concrete_panel", weathering=0.05, tex_size=256),
        "ceiling_light": mat("Interior Ceiling Panel", (0.42, 0.41, 0.38), rough=0.75, archetype="stucco", weathering=0.0, tex_size=256),
        "slab_dark": mat("Interior Dark Backing", (0.040, 0.044, 0.052), rough=0.86, archetype="stucco", weathering=0.05, tex_size=256),
        "blinds": (
            mat("Interior Blinds Cream", (0.38, 0.36, 0.31), rough=0.58, archetype="lap_siding", weathering=0.05, tex_size=256),
            mat("Interior Blinds Wood", (0.24, 0.16, 0.10), rough=0.62, archetype="wood", weathering=0.08, tex_size=256),
            mat("Interior Blinds Slate", (0.27, 0.29, 0.31), rough=0.56, archetype="lap_siding", weathering=0.05, tex_size=256),
        ),
        "curtains": (
            mat("Interior Curtain Linen", (0.36, 0.33, 0.29), rough=0.88, sheen=0.35, archetype="stucco", weathering=0.05, tex_size=256),
            mat("Interior Curtain Slate", (0.20, 0.23, 0.27), rough=0.88, sheen=0.35, archetype="stucco", weathering=0.05, tex_size=256),
            mat("Interior Curtain Warm", (0.28, 0.16, 0.13), rough=0.88, sheen=0.35, archetype="stucco", weathering=0.05, tex_size=256),
        ),
        "shelf_wood": mat("Interior Shelf Wood", (0.18, 0.11, 0.062), rough=0.62, archetype="wood", weathering=0.10, tex_size=256),
        "shelf_metal": mat("Interior Shelf Metal", (0.34, 0.36, 0.38), rough=0.42, metal=0.65, archetype="brushed_metal", weathering=0.10, tex_size=256),
        "goods_warm": mat("Interior Goods Warm", (0.34, 0.21, 0.11), rough=0.72, archetype="brick", weathering=0.15, tex_size=256),
        "goods_green": mat("Interior Goods Green", (0.12, 0.24, 0.13), rough=0.72, archetype="brick", weathering=0.15, tex_size=256),
        "booth_red": mat("Interior Booth Red", (0.28, 0.068, 0.060), rough=0.48, archetype="stucco", weathering=0.10, tex_size=256),
        "frame_dark": mat("Interior Accent Dark", (0.052, 0.050, 0.048), rough=0.66, archetype="wood", weathering=0.10, tex_size=256),
    }


def _interior_seed(module_name, cx, z0, extra=0):
    """Deterministic integer seed from module name and opening position."""
    key = f"{module_name}:{cx:.3f}:{z0:.3f}:{extra}".encode("utf-8")
    return int(hashlib.sha256(key).hexdigest()[:8], 16)


# ---- geometry -------------------------------------------------------------------------------------------------------

def shape(kind, cx, z0, w, h, n=14):
    """Closed CCW outline in the XZ plane: rect, arch (semicircular top) or round (ellipse in the w*h box)."""
    if kind == "rect":
        return [(cx - w / 2, z0), (cx + w / 2, z0), (cx + w / 2, z0 + h), (cx - w / 2, z0 + h)]
    if kind == "arch":
        r = w / 2
        spring = z0 + max(h - r, 0.0)
        top = [(cx + r * math.cos(math.pi * i / n), spring + r * math.sin(math.pi * i / n)) for i in range(n + 1)]
        if spring > z0 + 1e-6:
            return [(cx - r, z0), (cx + r, z0)] + top
        return [(cx - r, z0), (cx + r, z0)] + top[1:-1]
    if kind == "round":
        return [(cx + w / 2 * math.cos(2 * math.pi * i / (2 * n)), z0 + h / 2 + h / 2 * math.sin(2 * math.pi * i / (2 * n)))
                for i in range(2 * n)]
    raise ValueError(kind)


def shape_fill(kind, cx, z0, w, h, n=14):
    """Pieces of the bounding box that lie outside the outline (filled with wall around arches and portholes)."""
    if kind == "arch":
        r = w / 2
        spring, top = z0 + max(h - r, 0.0), z0 + max(h - r, 0.0) + r
        arc = lambda a0, a1: [(cx + r * math.cos(a0 + (a1 - a0) * i / n), spring + r * math.sin(a0 + (a1 - a0) * i / n))
                              for i in range(n + 1)]
        return [arc(math.pi, math.pi / 2) + [(cx - r, top)], arc(math.pi / 2, 0.0) + [(cx + r, top)]]
    if kind == "round":
        a, b, cz = w / 2, h / 2, z0 + h / 2
        pieces = []
        for q in range(4):
            a0 = q * math.pi / 2
            arc = [(cx + a * math.cos(a0 + math.pi / 2 * i / n), cz + b * math.sin(a0 + math.pi / 2 * i / n)) for i in range(n + 1)]
            sx, sz = (1 if q in (0, 3) else -1), (1 if q in (0, 1) else -1)
            pieces.append(arc + [(cx + sx * a, cz + sz * b)])
        return pieces
    return []


def _infer_metric_uv_scale(name):
    """Return (sx, sy, sz) metres-per-local-unit for known unit-cell building module names, else (1, 1, 1)."""
    for prefix in _CELL_PREFIXES:
        if name.startswith(prefix + " ") or name == prefix:
            w, h = CELL_SIZES[prefix]
            return (w, w, h)
    return (1.0, 1.0, 1.0)


class Part:
    """bmesh accumulator. Every primitive takes a material, bevel flag, and receives box-projected metric UVs."""

    def __init__(self, uv_scale=None, *, auto_glaze=True, building_module=None):
        self.bm = bmesh.new()
        self.bw = self.bm.edges.layers.float.new("bevel_weight_edge")
        self.uv = self.bm.loops.layers.uv.new("UVMap")
        self.uv_scale = tuple(uv_scale) if uv_scale is not None else None
        self.auto_glaze = bool(auto_glaze)
        self.building_module = building_module
        self.mats = []
        self.slabs, self.holes = [], []  # walls are built at the end, with every registered opening cut through
        self._interiors = []
        self._building_interior = False

    def _mi(self, m):
        if m not in self.mats:
            self.mats.append(m)
        return self.mats.index(m)

    def _project_uvs(self, faces, scale=None):
        """Write box-projected UVs in metres (1 UV unit = 1 metre) onto `faces`."""
        sx, sy, sz = scale if scale is not None else (self.uv_scale or (1.0, 1.0, 1.0))
        uv_layer = self.uv
        for f in faces:
            f.normal_update()
            n = f.normal
            ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
            if az >= ax and az >= ay:
                # Top / bottom horizontal surface
                for loop in f.loops:
                    co = loop.vert.co
                    loop[uv_layer].uv = (co.x * sx, co.y * sy)
            elif ay >= ax:
                # Front (-Y) / back (+Y) vertical facade
                sign = 1.0 if n.y <= 0.0 else -1.0
                for loop in f.loops:
                    co = loop.vert.co
                    loop[uv_layer].uv = (co.x * sx * sign, co.z * sz)
            else:
                # Side (-X / +X) vertical facade
                sign = 1.0 if n.x >= 0.0 else -1.0
                for loop in f.loops:
                    co = loop.vert.co
                    loop[uv_layer].uv = (co.y * sy * sign, co.z * sz)

    def _finish(self, verts, m, bevel):
        mi = self._mi(m)
        faces = {f for v in verts for f in v.link_faces}
        for f in faces:
            f.material_index = mi
            f.smooth = True
        for e in {e for f in faces for e in f.edges}:
            if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > 0.6:
                e[self.bw] = 1.0 if bevel else 0.0
                e.smooth = bool(bevel)  # unbevelled hard edges stay sharp
        self._project_uvs(faces)

    def quad(self, coords, m):
        """Single unbevelled planar polygon with explicit winding order (2 tris for a quad)."""
        verts = [self.bm.verts.new(c) for c in coords]
        f = self.bm.faces.new(verts)
        mi = self._mi(m)
        f.material_index = mi
        f.smooth = False
        for e in f.edges:
            e[self.bw] = 0.0
            e.smooth = False
        self._project_uvs([f])
        return f

    def sheet(self, pts, y, m):
        """Single planar XZ glazing sheet at depth `y` facing outward (-Y). Saves tris and avoids thick-pane refraction."""
        verts = [self.bm.verts.new((x, y, z)) for x, z in pts]
        f = self.bm.faces.new(verts)
        f.normal_update()
        if f.normal.y > 0.0:
            f.normal_flip()
        mi = self._mi(m)
        f.material_index = mi
        f.smooth = False
        for e in f.edges:
            e[self.bw] = 0.0
            e.smooth = False
        self._project_uvs([f])
        return f

    def box(self, lo, hi, m, bevel=True, *, auto_glaze=None):
        do_glaze = self.auto_glaze if auto_glaze is None else bool(auto_glaze)
        if do_glaze and self.building_module is not False and not self._building_interior and _is_glass_mat(m):
            x0, y0, z0 = lo
            x1, y1, z1 = hi
            dx, dy, dz = x1 - x0, y1 - y0, z1 - z0
            # Case A: Full-depth curtain wall glazing block (e.g., Office Tower wall/lobby)
            if abs(y0 - FACE) < 0.025 and dy >= 0.05 and dx >= 0.4 and dz >= 0.4:
                yg = FACE + 0.012
                self.quad([(x0, yg, z0), (x1, yg, z0), (x1, yg, z1), (x0, yg, z1)], m)
                self._interiors.append(dict(
                    mode="curtain_wall", x0=x0, x1=x1, z0=z0, z1=z1,
                    y_glass=yg, y_front=yg + 0.012, glass=m,
                ))
                return
            # Case B: Full-width recessed storefront or floor-to-ceiling glass wall (Supermarket, Mid-Century)
            if abs(y0 - (FACE + REVEAL)) < 0.025 and dy <= 0.04 and dx >= 0.45 and dz >= 0.35:
                self.quad([(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)], m)
                self._interiors.append(dict(
                    mode="glass_wall", x0=x0, x1=x1, z0=z0, z1=z1,
                    y_glass=y0, y_front=y0 + 0.008, glass=m,
                ))
                return
            # Case C: Thin surface-mounted glazing pane in front of an opaque building-module wall/door/tower
            # (Supermarket sliding doors, Fire Station garage strip, School stair tower, carriage garage lights, dormers).
            # Scoped strictly to building modules so props placed at negative Y (e.g. RV windows) are never intercepted.
            is_building_mod = (
                self.building_module is True
                or (
                    self.building_module is None
                    and (bool(self.slabs) or (self.uv_scale is not None and self.uv_scale != (1.0, 1.0, 1.0)))
                    and -0.65 <= x0 and x1 <= 0.65 and y0 >= FACE - 0.45
                )
            )
            if is_building_mod and dy <= 0.04 and (y0 < FACE + REVEAL + 0.01 or (z0 > 0.95 and y0 < FACE + 0.15)) and dx >= 0.05 and dz >= 0.05:
                self.quad([(x0, y0, z0), (x1, y0, z0), (x1, y0, z1), (x0, y0, z1)], m)
                yb = y0 + min(dy * 0.42, 0.006)
                self.quad([(x0, yb, z0), (x1, yb, z0), (x1, yb, z1), (x0, yb, z1)], interior_palette()["slab_dark"])
                return
        verts = bmesh.ops.create_cube(self.bm, size=1.0)["verts"]
        size = [max(h - l, 1e-4) for l, h in zip(lo, hi)]
        bmesh.ops.scale(self.bm, vec=size, verts=verts)
        bmesh.ops.translate(self.bm, vec=[(l + h) / 2 for l, h in zip(lo, hi)], verts=verts)
        self._finish(verts, m, bevel)

    def prism(self, pts, y0, y1, m, bevel=True, plane="XZ"):
        """Extrude a closed outline. plane XZ: pts are (x, z), extruded along y. plane XY: pts are (x, y), along z."""
        # Projecting bay/bow window glazing prism: emit outer glass facets, cut wall hole, and register bay room interior.
        if (self.auto_glaze and self.building_module is not False and not self._building_interior
                and plane == "XY" and _is_glass_mat(m)
                and len(pts) >= 4 and min(y for _, y in pts) < FACE - 0.05 and (y1 - y0) >= 0.25):
            n = len(pts)
            xs = [x for x, _ in pts]
            ys = [y for _, y in pts]
            cx = (min(xs) + max(xs)) * 0.5
            bw = (max(xs) - min(xs)) * 0.86
            cy_mid = (min(ys) + max(ys)) * 0.5
            # Build only exterior glazed facets (skip the rear wall-plane closing edge pts[-1] -> pts[0]).
            for i in range(n - 1):
                ax, ay = pts[i]
                bx, by = pts[i + 1]
                f = self.quad([(ax, ay, y0), (bx, by, y0), (bx, by, y1), (ax, ay, y1)], m)
                f.normal_update()
                # Ensure normal points outward away from interior center (cx, FACE + 0.05)
                mx, my = (ax + bx) * 0.5 - cx, (ay + by) * 0.5 - (FACE + 0.05)
                if f.normal.x * mx + f.normal.y * my < 0.0:
                    f.normal_flip()
            # Add slim transom mullion rail across bay facets for realistic architectural depth
            zt = y0 + (y1 - y0) * 0.68
            bar_m = interior_palette()["frame_dark"]
            self._building_interior = True
            try:
                for i in range(n - 1):
                    ax, ay = pts[i]
                    bx, by = pts[i + 1]
                    # Inset slightly toward bay center so mullion sits flush behind/on the glass
                    iax, iay = ax * 0.992, FACE + (ay - FACE) * 0.992
                    ibx, iby = bx * 0.992, FACE + (by - FACE) * 0.992
                    f = self.quad([(iax, iay, zt - 0.008), (ibx, iby, zt - 0.008),
                                   (ibx, iby, zt + 0.008), (iax, iay, zt + 0.008)], bar_m)
                    f.normal_update()
                    mx, my = (iax + ibx) * 0.5 - cx, (iay + iby) * 0.5 - (FACE + 0.05)
                    if f.normal.x * mx + f.normal.y * my < 0.0:
                        f.normal_flip()
            finally:
                self._building_interior = False
            self.holes.append(("rect", cx, y0, bw, y1 - y0))
            self._interiors.append(dict(
                mode="bay", kind="rect", cx=cx, z0=y0, w=bw, h=y1 - y0,
                y_glass=cy_mid, y_front=FACE + 0.005, glass=m,
            ))
            return
        def p3(a, b, d):
            return (a, d, b) if plane == "XZ" else (a, b, d)
        front = [self.bm.verts.new(p3(a, b, y0)) for a, b in pts]
        back = [self.bm.verts.new(p3(a, b, y1)) for a, b in pts]
        n = len(pts)
        self.bm.faces.new(front[::-1])
        self.bm.faces.new(back)
        for i in range(n):
            j = (i + 1) % n
            self.bm.faces.new((front[i], front[j], back[j], back[i]))
        bmesh.ops.recalc_face_normals(self.bm, faces=list({f for v in front for f in v.link_faces}))
        self._finish(front + back, m, bevel)

    def reveal_liner(self, pts, y0, y1, m):
        """Inward-facing single-sided reveal liner along `pts` from `y0` to `y1` (low-poly, bevel=False)."""
        n = len(pts)
        # Subsample dense round outlines slightly to keep triangle count well under 60 tris.
        step = 2 if n > 20 else 1
        pts_s = pts[::step]
        m_n = len(pts_s)
        front = [self.bm.verts.new((x, y0, z)) for x, z in pts_s]
        back = [self.bm.verts.new((x, y1, z)) for x, z in pts_s]
        mi = self._mi(m)
        faces = []
        for i in range(m_n):
            j = (i + 1) % m_n
            f = self.bm.faces.new((front[i], front[j], back[j], back[i]))
            f.material_index = mi
            f.smooth = False
            for e in f.edges:
                e[self.bw] = 0.0
                e.smooth = False
            faces.append(f)
        self._project_uvs(faces)

    def ring(self, outer, inner, y0, y1, m, bevel=True):
        """Frame between two outlines with matching point counts (window frames, arches, portholes)."""
        n = len(outer)
        L = [[self.bm.verts.new((x, y, z)) for x, z in loop] for loop in (outer, inner) for y in (y0, y1)]
        of, ob, inf, inb = L
        faces = []
        for i in range(n):
            j = (i + 1) % n
            faces += [self.bm.faces.new((of[i], of[j], inf[j], inf[i])), self.bm.faces.new((ob[i], inb[i], inb[j], ob[j])),
                      self.bm.faces.new((of[i], ob[i], ob[j], of[j])), self.bm.faces.new((inf[i], inf[j], inb[j], inb[i]))]
        bmesh.ops.recalc_face_normals(self.bm, faces=faces)
        self._finish(of + ob + inf + inb, m, bevel)

    def cyl(self, c, r, h, m, seg=16, axis="Z", r2=None, bevel=True, rot=0.0):
        """Cylinder or cone (r2) starting at c and extending h along +axis."""
        verts = bmesh.ops.create_cone(self.bm, cap_ends=True, segments=seg, radius1=r,
                                      radius2=r if r2 is None else r2, depth=h)["verts"]
        mtx = Matrix.Rotation(rot, 4, "Z") @ Matrix.Translation((0, 0, h / 2))
        if axis == "X":
            mtx = Matrix.Rotation(math.pi / 2, 4, "Y") @ mtx
        elif axis == "Y":
            mtx = Matrix.Rotation(-math.pi / 2, 4, "X") @ mtx
        bmesh.ops.transform(self.bm, matrix=Matrix.Translation(c) @ mtx, verts=verts)
        self._finish(verts, m, bevel)
        # Add low-poly interior wings/core inside cylindrical glass revolving doors & ticket booths.
        if (self.auto_glaze and self.building_module is not False and not self._building_interior
                and _is_glass_mat(m)
                and axis == "Z" and r2 is None and c[1] < FACE - 0.01 and r >= 0.08):
            IP = interior_palette()
            cx, cy, cz = c
            self._building_interior = True
            try:
                if r >= 0.14:
                    # Revolving door: 4-wing crossed door leaves + central shaft (6 tris)
                    rw = r * 0.86
                    self.quad([(cx - rw, cy, cz + 0.02), (cx + rw, cy, cz + 0.02),
                               (cx + rw, cy, cz + h - 0.02), (cx - rw, cy, cz + h - 0.02)], IP["frame_dark"])
                    self.quad([(cx, cy - rw, cz + 0.02), (cx, cy + rw, cz + 0.02),
                               (cx, cy + rw, cz + h - 0.02), (cx, cy - rw, cz + h - 0.02)], IP["shelf_metal"])
                else:
                    # Glazed kiosk / ticket booth: recessed dark counter + back partition (14 tris)
                    cw = r * 0.62
                    self.box((cx - cw, cy - cw * 0.6, cz), (cx + cw, cy + cw * 0.6, cz + h * 0.44),
                             IP["shelf_wood"], bevel=False)
                    self.quad([(cx - cw, cy + cw * 0.45, cz + h * 0.44), (cx + cw, cy + cw * 0.45, cz + h * 0.44),
                               (cx + cw, cy + cw * 0.45, cz + h * 0.94), (cx - cw, cy + cw * 0.45, cz + h * 0.94)],
                              IP["slab_dark"])
            finally:
                self._building_interior = False

    def sphere(self, c, r, m, sub=2, scale=(1, 1, 1)):
        verts = bmesh.ops.create_icosphere(self.bm, subdivisions=sub, radius=r)["verts"]
        bmesh.ops.scale(self.bm, vec=scale, verts=verts)
        bmesh.ops.translate(self.bm, vec=c, verts=verts)
        self._finish(verts, m, False)

    def text(self, s, c, size, depth, m, facing="-Y", resolution=3):
        """Extruded text centred at c, reading left to right when seen from `facing`."""
        cu = bpy.data.curves.new("txt", "FONT")
        cu.body, cu.size, cu.extrude = s, size, depth / 2
        cu.resolution_u = resolution
        cu.align_x, cu.align_y = "CENTER", "CENTER"
        ob = bpy.data.objects.new("txt", cu)
        bpy.context.scene.collection.objects.link(ob)
        me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        bpy.data.objects.remove(ob)
        bpy.data.curves.remove(cu)
        before = set(self.bm.verts)
        self.bm.from_mesh(me)
        bpy.data.meshes.remove(me)
        verts = [v for v in self.bm.verts if v not in before]
        rot = {"-Y": Matrix.Rotation(math.pi / 2, 4, "X"),
               "+Y": Matrix.Rotation(math.pi, 4, "Z") @ Matrix.Rotation(math.pi / 2, 4, "X"),
               "-X": Matrix.Rotation(-math.pi / 2, 4, "Z") @ Matrix.Rotation(math.pi / 2, 4, "X"),
               "+X": Matrix.Rotation(math.pi / 2, 4, "Z") @ Matrix.Rotation(math.pi / 2, 4, "X")}[facing]
        bmesh.ops.transform(self.bm, matrix=Matrix.Translation(c) @ rot, verts=verts)
        self._finish(verts, m, False)

    def _build_slabs(self):
        """Wall slabs with real openings: boxes fill the grid between holes, arch and porthole corners are filled."""
        for x0, x1, z0, z1, y0, y1, m in self.slabs:
            holes = []
            for kind, cx, hz0, w, h in self.holes:
                bx0, bx1, bz0, bz1 = max(cx - w / 2, x0), min(cx + w / 2, x1), max(hz0, z0), min(hz0 + h, z1)
                if bx1 - bx0 > 1e-4 and bz1 - bz0 > 1e-4:
                    holes.append((bx0, bx1, bz0, bz1))
                    if (bx0, bx1, bz0, bz1) == (cx - w / 2, cx + w / 2, hz0, hz0 + h):
                        for piece in shape_fill(kind, cx, hz0, w, h):
                            self.prism(piece, y0, y1, m, bevel=False)
            xs = sorted({x0, x1, *[v for hb in holes for v in hb[:2]]})
            zs = sorted({z0, z1, *[v for hb in holes for v in hb[2:]]})
            for i in range(len(xs) - 1):
                for j in range(len(zs) - 1):
                    mx, mz = (xs[i] + xs[i + 1]) / 2, (zs[j] + zs[j + 1]) / 2
                    if not any(a < mx < b and c < mz < d for a, b, c, d in holes):
                        self.box((xs[i], y0, zs[j]), (xs[i + 1], y1, zs[j + 1]), m, bevel=False)

    def _build_interiors(self, module_name):
        """Realize low-poly GLB-safe room boxes, blinds/curtains, and storefront/lobby fixtures behind openings."""
        if not self._interiors:
            return
        # Deduplicate overlapping openings on the same module (e.g., Library/Town Hall Entrance calling ground() then door()).
        kept = []
        for spec in reversed(self._interiors):
            if spec["mode"] in ("curtain_wall", "glass_wall"):
                ax0, ax1, az0, az1 = spec["x0"], spec["x1"], spec["z0"], spec["z1"]
            else:
                ax0, ax1 = spec["cx"] - spec["w"] * 0.5, spec["cx"] + spec["w"] * 0.5
                az0, az1 = spec["z0"], spec["z0"] + spec["h"]
            ayg = spec["y_glass"]
            overlaps = False
            for prev, (bx0, bx1, bz0, bz1, byg) in kept:
                if (min(ax1, bx1) - max(ax0, bx0) > 0.06 and min(az1, bz1) - max(az0, bz0) > 0.06
                        and abs(ayg - byg) < 0.08):
                    overlaps = True
                    break
            if not overlaps:
                kept.append((spec, (ax0, ax1, az0, az1, ayg)))
        kept.reverse()

        IP = interior_palette()
        lo = module_name.lower()
        self._building_interior = True
        try:
            for spec, (ox0, ox1, oz0, oz1, _) in kept:
                mode = spec["mode"]
                glass_m = spec.get("glass")
                is_warm = glass_m is not None and "warm" in glass_m.name.lower()
                if mode == "curtain_wall":
                    if "ground" in lo or "entrance" in lo:
                        _build_lobby_interior(self, IP, ox0, ox1, spec["y_front"], oz0, oz1, module_name)
                    else:
                        _build_office_interior(self, IP, ox0, ox1, spec["y_front"], oz0, oz1, module_name)
                elif mode == "glass_wall":
                    if "supermarket" in lo:
                        _build_storefront_interior(self, IP, ox0, ox1, spec["y_front"], oz0, oz1, module_name, style="supermarket")
                    elif "ground" in lo or "entrance" in lo or is_warm:
                        _build_storefront_interior(self, IP, ox0, ox1, spec["y_front"], oz0, oz1, module_name, style="shop")
                    else:
                        _build_window_interior(self, IP, (ox0 + ox1) * 0.5, oz0, ox1 - ox0, oz1 - oz0,
                                               spec["y_glass"], spec["y_front"], module_name, kind="rect")
                elif mode == "door":
                    commercial = any(k in lo for k in ("diner", "cinema", "bakery", "apartments", "library", "town hall", "office", "supermarket"))
                    _build_door_interior(self, IP, spec["cx"], spec["z0"], spec["w"], spec["h"],
                                         spec["y_front"], module_name, commercial=commercial)
                else:  # "window" or "bay"
                    w = spec["w"]
                    if "diner" in lo and w >= 0.34:
                        _build_storefront_interior(self, IP, ox0, ox1, spec["y_front"], oz0, oz1, module_name, style="diner")
                    elif (any(k in lo for k in ("bakery", "apartments", "shop"))
                          and ("ground" in lo or (is_warm and w >= 0.55))):
                        _build_storefront_interior(self, IP, ox0, ox1, spec["y_front"], oz0, oz1, module_name, style="shop")
                    else:
                        _build_window_interior(self, IP, spec["cx"], spec["z0"], spec["w"], spec["h"],
                                               spec["y_glass"], spec["y_front"], module_name,
                                               kind=spec.get("kind", "rect"), is_bay=(mode == "bay"))
        finally:
            self._building_interior = False

    def obj(self, name, coll, bevel=0.012, segments=3, uv_scale=None, preserve_uvs=False, harden_normals=True):
        self._build_slabs()
        self._build_interiors(name)
        self.bm.normal_update()
        if not preserve_uvs:
            # Resolve real-world metric UV scale (explicit > instance uv_scale > known unit-cell building module > 1m)
            final_scale = tuple(uv_scale) if uv_scale is not None else (
                self.uv_scale if self.uv_scale is not None else _infer_metric_uv_scale(name)
            )
            self._project_uvs(self.bm.faces, scale=final_scale)
        me = bpy.data.meshes.new(name)
        self.bm.to_mesh(me)
        self.bm.free()
        for m in self.mats:
            me.materials.append(m)
        ob = bpy.data.objects.new(name, me)
        coll.objects.link(ob)
        bv = ob.modifiers.new("Bevel", "BEVEL")
        bv.limit_method, bv.width, bv.segments, bv.harden_normals = "WEIGHT", bevel, segments, bool(harden_normals)
        bv.use_clamp_overlap = True
        return ob


# ---- interior geometry helpers (all <= 60 tris, strictly inside unit cell, GLB-safe) --------------------------------

def _clamp_room(x0, x1, y_front, y_back, z0, z1):
    """Clamp interior box strictly inside the unit cell (below flat_roof at z=0.96, clear of side/back walls)."""
    cx0 = max(-0.475, min(x0, 0.455))
    cx1 = min(0.475, max(x1, cx0 + 0.02))
    cz0 = max(0.012, min(z0, 0.925))
    cz1 = min(0.955, max(z1, cz0 + 0.02))
    cy0 = max(FACE + 0.005, min(y_front, -0.22))
    cy1 = min(-0.15, max(cy0 + 0.12, y_back))
    return cx0, cx1, cy0, cy1, cz0, cz1


def _build_room_box(p, x0, x1, y_front, y_back, z0, z1, wall_m, floor_m, ceil_m):
    """5 inward-facing textured quads forming an open-front shallow room box (10 triangles)."""
    x0, x1, y0, y1, z0, z1 = _clamp_room(x0, x1, y_front, y_back, z0, z1)
    # Back wall (-Y normal)
    p.quad([(x0, y1, z0), (x1, y1, z0), (x1, y1, z1), (x0, y1, z1)], wall_m)
    # Floor (+Z normal)
    p.quad([(x0, y0, z0), (x1, y0, z0), (x1, y1, z0), (x0, y1, z0)], floor_m)
    # Ceiling (-Z normal)
    p.quad([(x0, y0, z1), (x0, y1, z1), (x1, y1, z1), (x1, y0, z1)], ceil_m)
    # Left interior wall (+X normal)
    p.quad([(x0, y0, z0), (x0, y1, z0), (x0, y1, z1), (x0, y0, z1)], wall_m)
    # Right interior wall (-X normal)
    p.quad([(x1, y1, z0), (x1, y0, z0), (x1, y0, z1), (x1, y1, z1)], wall_m)
    return x0, x1, y0, y1, z0, z1


def _add_blind_slats(p, x0, x1, y_treat, z_bot, z_top, n_slats, blind_m):
    """Tilted Venetian blind slats catching sky light on their upper faces (2*n + 2 tris)."""
    span = z_top - z_bot
    if span < 0.02 or (x1 - x0) < 0.03:
        return
    # Slim headrail bar at top (2 tris)
    hr = min(0.016, span * 0.18)
    p.quad([(x0, y_treat, z_top - hr), (x1, y_treat, z_top - hr),
            (x1, y_treat, z_top), (x0, y_treat, z_top)], blind_m)
    step = (span - hr) / max(n_slats, 1)
    sh = step * 0.56
    sd = min(0.018, step * 0.55)
    for i in range(n_slats):
        zm = z_bot + (i + 0.5) * step
        p.quad([(x0, y_treat, zm - sh * 0.5), (x1, y_treat, zm - sh * 0.5),
                (x1, y_treat + sd, zm + sh * 0.5), (x0, y_treat + sd, zm + sh * 0.5)], blind_m)


def _add_curtains(p, x0, x1, y_treat, z0, z1, curtain_m, rod_m, mode="pair"):
    """Pleated vertical drapery panels right behind glass (6-10 tris)."""
    w, h = x1 - x0, z1 - z0
    if w < 0.05 or h < 0.05:
        return
    # Slim rod at top (2 tris)
    rh = min(0.012, h * 0.05)
    p.quad([(x0, y_treat, z1 - rh), (x1, y_treat, z1 - rh),
            (x1, y_treat, z1), (x0, y_treat, z1)], rod_m)
    cw = w * (0.28 if mode == "pair" else 0.36)
    z_top = z1 - rh * 0.5
    # Left draped panel (2 angled pleat quads = 4 tris)
    xm = x0 + cw * 0.52
    xi = x0 + cw
    p.quad([(x0, y_treat + 0.014, z0), (xm, y_treat, z0), (xm, y_treat, z_top), (x0, y_treat + 0.014, z_top)], curtain_m)
    p.quad([(xm, y_treat, z0), (xi, y_treat + 0.020, z0), (xi, y_treat + 0.020, z_top), (xm, y_treat, z_top)], curtain_m)
    if mode == "pair":
        # Right draped panel (2 angled pleat quads = 4 tris)
        rxm = x1 - cw * 0.52
        rxi = x1 - cw
        p.quad([(rxi, y_treat + 0.020, z0), (rxm, y_treat, z0), (rxm, y_treat, z_top), (rxi, y_treat + 0.020, z_top)], curtain_m)
        p.quad([(rxm, y_treat, z0), (x1, y_treat + 0.014, z0), (x1, y_treat + 0.014, z_top), (rxm, y_treat, z_top)], curtain_m)
    else:
        # Top valance across window (2 tris)
        zv = z_top - h * 0.16
        p.quad([(x0, y_treat - 0.002, zv), (x1, y_treat - 0.002, zv),
                (x1, y_treat - 0.002, z_top), (x0, y_treat - 0.002, z_top)], curtain_m)


def _build_window_interior(p, IP, cx, z0, w, h, y_glass, y_front, module_name, kind="rect", is_bay=False):
    """Shallow dark room box + deterministic blinds/curtains per window instance (16-24 triangles)."""
    seed = _interior_seed(module_name, cx, z0)
    wall_m = IP["walls"][seed % len(IP["walls"])]
    floor_m = IP["floor_wood"] if (seed >> 3) % 3 != 0 else IP["floor_tile"]
    ceil_m = IP["ceiling"]
    blind_m = IP["blinds"][(seed >> 5) % len(IP["blinds"])]
    curtain_m = IP["curtains"][(seed >> 7) % len(IP["curtains"])]

    pad_x = 0.015 if is_bay else 0.008
    pad_z = 0.015 if is_bay else 0.006
    room_depth = 0.26 if is_bay else (0.12 if kind in ("arch", "round") else 0.16)
    rx0, rx1, ry0, ry1, rz0, rz1 = _build_room_box(
        p, cx - w * 0.5 - pad_x, cx + w * 0.5 + pad_x,
        y_front, y_front + room_depth,
        z0 - pad_z, z0 + h + pad_z, wall_m, floor_m, ceil_m,
    )

    # Skip blinds/curtains on tiny portholes or very narrow sidelights; keep the dark room depth.
    if w < 0.10 or h < 0.12 or kind == "round":
        return

    tx0 = max(rx0 + 0.004, cx - w * 0.48)
    tx1 = min(rx1 - 0.004, cx + w * 0.48)
    tz0 = max(rz0 + 0.004, z0 + 0.005)
    # Keep treatment below semicircular arch springline so slats never poke outside the arch curve
    arch_cap = z0 + max(h - w * 0.5, h * 0.55) if kind == "arch" else z0 + h
    tz1 = min(rz1 - 0.004, arch_cap - 0.005)
    if tz1 - tz0 < 0.08 or tx1 - tx0 < 0.06:
        return

    # Place treatment directly behind the glass pane (even on arched windows, clear of the deeper reveal_liner
    # tunnel and distinct from per-module window_backing at y_glass + 0.015 so slats/curtains stay visible).
    y_treat = (FACE + 0.025) if is_bay else (y_glass + 0.020)
    y_treat = min(y_treat, ry1 - 0.04)

    variant = (seed >> 9) % 5
    if variant == 0:
        # Half-drawn Venetian blinds (top 46%) — 10 tris
        _add_blind_slats(p, tx0, tx1, y_treat, tz1 - (tz1 - tz0) * 0.46, tz1, 4, blind_m)
    elif variant == 1:
        # Mostly-drawn Venetian blinds (top 68%) — 14 tris
        _add_blind_slats(p, tx0, tx1, y_treat, tz1 - (tz1 - tz0) * 0.68, tz1, 6, blind_m)
    elif variant == 2:
        # Draped side curtains pair — 10 tris
        _add_curtains(p, tx0, tx1, y_treat, tz0, tz1, curtain_m, IP["frame_dark"], mode="pair")
    elif variant == 3:
        # One-side curtain + valance — 8 tris
        _add_curtains(p, tx0, tx1, y_treat, tz0, tz1, curtain_m, IP["frame_dark"], mode="single")
    else:
        # Lowered roller shade (top 38%) + subtle framed wall panel on back wall — 6 tris
        zb = tz1 - (tz1 - tz0) * 0.38
        p.quad([(tx0, y_treat, zb), (tx1, y_treat, zb), (tx1, y_treat, tz1), (tx0, y_treat, tz1)], blind_m)
        p.quad([(tx0, y_treat - 0.003, zb - 0.010), (tx1, y_treat - 0.003, zb - 0.010),
                (tx1, y_treat - 0.003, zb), (tx0, y_treat - 0.003, zb)], IP["frame_dark"])
        # Back-wall framed artwork / room detail (2 tris)
        pw = min((rx1 - rx0) * 0.48, 0.18)
        ph = min((rz1 - rz0) * 0.36, 0.18)
        pmx = (rx0 + rx1) * 0.5
        pmz = rz0 + (rz1 - rz0) * 0.46
        p.quad([(pmx - pw * 0.5, ry1 - 0.005, pmz - ph * 0.5), (pmx + pw * 0.5, ry1 - 0.005, pmz - ph * 0.5),
                (pmx + pw * 0.5, ry1 - 0.005, pmz + ph * 0.5), (pmx - pw * 0.5, ry1 - 0.005, pmz + ph * 0.5)],
               IP["shelf_wood"])


def _build_office_interior(p, IP, x0, x1, y_front, z0, z1, module_name):
    """Curtain-wall office bay: floor slab, acoustic ceiling, staggered per-bay blinds, desk silhouette (~30 tris)."""
    seed = _interior_seed(module_name, (x0 + x1) * 0.5, z0)
    wall_m = IP["walls"][1 + (seed % 2)]  # cool or sage office plaster
    rx0, rx1, ry0, ry1, rz0, rz1 = _build_room_box(
        p, x0 + 0.025, x1 - 0.025,
        y_front + 0.01, FACE + 0.30,
        max(z0 + 0.162, 0.16), min(z1 - 0.045, 0.945),
        wall_m, IP["floor_tile"], IP["ceiling_office"],
    )
    # Recessed acoustic ceiling light panel (unlit matte bright diffuser, 2 tris)
    p.quad([(rx0 + 0.08, ry0 + 0.05, rz1 - 0.004), (rx0 + 0.08, ry1 - 0.04, rz1 - 0.004),
            (rx1 - 0.08, ry1 - 0.04, rz1 - 0.004), (rx1 - 0.08, ry0 + 0.05, rz1 - 0.004)], IP["ceiling_light"])

    # Two independent vertical bays matching the curtain-wall center mullion at x=0
    mid = (rx0 + rx1) * 0.5
    bays = [(rx0 + 0.015, mid - 0.025), (mid + 0.025, rx1 - 0.015)] if (rx1 - rx0) > 0.55 else [(rx0 + 0.015, rx1 - 0.015)]
    y_blind = ry0 + 0.016
    for bi, (bx0, bx1) in enumerate(bays):
        bs = _interior_seed(module_name, bx0, z0, extra=bi + 17)
        blind_m = IP["blinds"][(bs >> 2) % len(IP["blinds"])]
        mode = bs % 4
        if mode == 0:
            _add_blind_slats(p, bx0, bx1, y_blind, rz1 - (rz1 - rz0) * 0.30, rz1 - 0.005, 3, blind_m)
        elif mode == 1:
            _add_blind_slats(p, bx0, bx1, y_blind, rz1 - (rz1 - rz0) * 0.56, rz1 - 0.005, 4, blind_m)
        elif mode == 2:
            # Top roller shade band (2 tris)
            zb = rz1 - (rz1 - rz0) * 0.18
            p.quad([(bx0, y_blind, zb), (bx1, y_blind, zb), (bx1, y_blind, rz1 - 0.005), (bx0, y_blind, rz1 - 0.005)], blind_m)
        # mode 3: open clear glazing showing office desk/wall depth

    # Low office desk / workstation partition silhouette (4 tris)
    dz = rz0 + (rz1 - rz0) * 0.28
    dy0, dy1 = ry0 + 0.07, ry1 - 0.05
    dx0, dx1 = rx0 + 0.06, rx1 - 0.06
    p.quad([(dx0, dy0, rz0), (dx1, dy0, rz0), (dx1, dy0, dz), (dx0, dy0, dz)], IP["shelf_wood"])
    p.quad([(dx0, dy0, dz), (dx1, dy0, dz), (dx1, dy1, dz), (dx0, dy1, dz)], IP["shelf_metal"])


def _build_lobby_interior(p, IP, x0, x1, y_front, z0, z1, module_name):
    """Commercial lobby interior: stone tile floor, structural columns, reception counter, elevator wall (~28 tris)."""
    rx0, rx1, ry0, ry1, rz0, rz1 = _build_room_box(
        p, x0 + 0.025, x1 - 0.025,
        y_front + 0.01, FACE + 0.32,
        max(z0 + 0.062, 0.05), min(z1 - 0.18, 0.815),
        IP["walls"][0], IP["floor_tile"], IP["ceiling_office"],
    )
    # Ceiling soffit diffuser panel (2 tris)
    p.quad([(rx0 + 0.08, ry0 + 0.05, rz1 - 0.004), (rx0 + 0.08, ry1 - 0.04, rz1 - 0.004),
            (rx1 - 0.08, ry1 - 0.04, rz1 - 0.004), (rx1 - 0.08, ry0 + 0.05, rz1 - 0.004)], IP["ceiling_light"])
    # Two interior structural columns (front + side face = 4 tris each -> 8 tris)
    cy_c = ry0 + 0.08
    for sx in (-0.30, 0.30):
        if rx0 + 0.04 < sx < rx1 - 0.04:
            p.quad([(sx - 0.032, cy_c, rz0), (sx + 0.032, cy_c, rz0),
                    (sx + 0.032, cy_c, rz1), (sx - 0.032, cy_c, rz1)], IP["floor_tile"])
            side_x = sx + (0.032 if sx < 0 else -0.032)
            if sx < 0:
                p.quad([(side_x, cy_c, rz0), (side_x, cy_c + 0.06, rz0),
                        (side_x, cy_c + 0.06, rz1), (side_x, cy_c, rz1)], IP["shelf_metal"])
            else:
                p.quad([(side_x, cy_c + 0.06, rz0), (side_x, cy_c, rz0),
                        (side_x, cy_c, rz1), (side_x, cy_c + 0.06, rz1)], IP["shelf_metal"])
    # Reception desk / lobby counter (front + top = 4 tris)
    dz = rz0 + (rz1 - rz0) * 0.28
    dy0, dy1 = ry0 + 0.11, min(ry0 + 0.19, ry1 - 0.03)
    p.quad([(-0.22, dy0, rz0), (0.22, dy0, rz0), (0.22, dy0, dz), (-0.22, dy0, dz)], IP["shelf_wood"])
    p.quad([(-0.23, dy0 - 0.008, dz), (0.23, dy0 - 0.008, dz), (0.23, dy1, dz), (-0.23, dy1, dz)], IP["floor_tile"])
    # Back-wall dark elevator portal / architectural accent (4 tris)
    ez = rz0 + (rz1 - rz0) * 0.72
    p.quad([(-0.15, ry1 - 0.005, rz0), (0.15, ry1 - 0.005, rz0),
            (0.15, ry1 - 0.005, ez), (-0.15, ry1 - 0.005, ez)], IP["frame_dark"])
    p.quad([(-0.12, ry1 - 0.009, rz0), (0.12, ry1 - 0.009, rz0),
            (0.12, ry1 - 0.009, ez - 0.02), (-0.12, ry1 - 0.009, ez - 0.02)], IP["shelf_metal"])


def _build_storefront_interior(p, IP, x0, x1, y_front, z0, z1, module_name, style="shop"):
    """Storefront interior room box + shelves, counters, or diner booths (26-38 triangles)."""
    seed = _interior_seed(module_name, (x0 + x1) * 0.5, z0)
    if style == "supermarket":
        rx0, rx1, ry0, ry1, rz0, rz1 = _build_room_box(
            p, x0 + 0.025, x1 - 0.025,
            y_front + 0.01, FACE + 0.34,
            max(z0 + 0.052, 0.05), min(z1 - 0.01, 0.61),
            IP["walls"][1], IP["floor_tile"], IP["ceiling_office"],
        )
        # Ceiling light strip (2 tris)
        p.quad([(rx0 + 0.06, ry0 + 0.04, rz1 - 0.004), (rx0 + 0.06, ry1 - 0.04, rz1 - 0.004),
                (rx1 - 0.06, ry1 - 0.04, rz1 - 0.004), (rx1 - 0.06, ry0 + 0.04, rz1 - 0.004)], IP["ceiling_light"])
        # Two grocery gondola shelving racks with stocked goods tiers (24 tris)
        h = rz1 - rz0
        gy0, gy1 = ry0 + 0.07, ry1 - 0.04
        for gi, (gx0, gx1) in enumerate(((rx0 + 0.06, -0.05), (0.05, rx1 - 0.06))):
            # Base metal kick/counter (front + top = 4 tris)
            z_base = rz0 + h * 0.22
            p.quad([(gx0, gy0, rz0), (gx1, gy0, rz0), (gx1, gy0, z_base), (gx0, gy0, z_base)], IP["shelf_metal"])
            p.quad([(gx0, gy0, z_base), (gx1, gy0, z_base), (gx1, gy1, z_base), (gx0, gy1, z_base)], IP["shelf_metal"])
            # Two stocked product tiers (front + top = 4 tris each -> 8 tris per gondola)
            for ti, (f0, f1) in enumerate(((0.24, 0.44), (0.48, 0.66))):
                gm = IP["goods_warm"] if (gi + ti + seed) % 2 == 0 else IP["goods_green"]
                zs0, zs1 = rz0 + h * f0, rz0 + h * f1
                ty0 = gy0 + 0.02 * ti
                p.quad([(gx0 + 0.01, ty0, zs0), (gx1 - 0.01, ty0, zs0),
                        (gx1 - 0.01, ty0, zs1), (gx0 + 0.01, ty0, zs1)], gm)
                p.quad([(gx0 + 0.01, ty0, zs1), (gx1 - 0.01, ty0, zs1),
                        (gx1 - 0.01, gy1, zs1), (gx0 + 0.01, gy1, zs1)], gm)
        # Hanging aisle banner near ceiling (2 tris)
        p.quad([(rx0 + 0.16, ry0 + 0.06, rz1 - h * 0.18), (rx1 - 0.16, ry0 + 0.06, rz1 - h * 0.18),
                (rx1 - 0.16, ry0 + 0.06, rz1 - h * 0.05), (rx0 + 0.16, ry0 + 0.06, rz1 - h * 0.05)], IP["goods_green"])
    elif style == "diner":
        rx0, rx1, ry0, ry1, rz0, rz1 = _build_room_box(
            p, x0 + 0.01, x1 - 0.01,
            y_front, FACE + 0.32,
            z0 - 0.01, z1 + 0.01,
            IP["walls"][3], IP["floor_tile"], IP["ceiling"],
        )
        h = rz1 - rz0
        w = rx1 - rx0
        by0 = ry0 + 0.04
        by1 = min(ry0 + 0.15, ry1 - 0.03)
        # Classic red vinyl diner booth backrests on left & right (front + top = 8 tris)
        zb = rz0 + h * 0.46
        bw = min(w * 0.22, 0.17)
        for bx0, bx1 in ((rx0 + 0.02, rx0 + 0.02 + bw), (rx1 - 0.02 - bw, rx1 - 0.02)):
            p.quad([(bx0, by0, rz0), (bx1, by0, rz0), (bx1, by0, zb), (bx0, by0, zb)], IP["booth_red"])
            p.quad([(bx0, by0, zb), (bx1, by0, zb), (bx1, by1, zb), (bx0, by1, zb)], IP["booth_red"])
        # Center booth table / chrome-rimmed counter (front + top = 4 tris)
        zt = rz0 + h * 0.30
        tx0, tx1 = rx0 + 0.04 + bw, rx1 - 0.04 - bw
        if tx1 - tx0 > 0.06:
            p.quad([(tx0, by0 + 0.01, rz0), (tx1, by0 + 0.01, rz0),
                    (tx1, by0 + 0.01, zt), (tx0, by0 + 0.01, zt)], IP["shelf_metal"])
            p.quad([(tx0, by0 + 0.01, zt), (tx1, by0 + 0.01, zt),
                    (tx1, by1, zt), (tx0, by1, zt)], IP["shelf_wood"])
        # Back-wall counter mirror / stainless menu rail (4 tris)
        p.quad([(rx0 + 0.05, ry1 - 0.006, rz0 + h * 0.56), (rx1 - 0.05, ry1 - 0.006, rz0 + h * 0.56),
                (rx1 - 0.05, ry1 - 0.006, rz0 + h * 0.84), (rx0 + 0.05, ry1 - 0.006, rz0 + h * 0.84)], IP["shelf_metal"])
        p.quad([(rx0 + 0.07, ry1 - 0.010, rz0 + h * 0.60), (rx1 - 0.07, ry1 - 0.010, rz0 + h * 0.60),
                (rx1 - 0.07, ry1 - 0.010, rz0 + h * 0.80), (rx0 + 0.07, ry1 - 0.010, rz0 + h * 0.80)], IP["frame_dark"])
    else:  # "shop" (Bakery, Apartment Corner Shop, general storefront)
        rx0, rx1, ry0, ry1, rz0, rz1 = _build_room_box(
            p, x0 + 0.01, x1 - 0.01,
            y_front, FACE + 0.32,
            z0 - 0.01, z1 + 0.01,
            IP["walls"][0], IP["floor_wood"], IP["ceiling"],
        )
        h = rz1 - rz0
        # Front display counter (front + top = 4 tris)
        cy0, cy1 = ry0 + 0.04, min(ry0 + 0.12, ry1 - 0.05)
        zc = rz0 + h * 0.32
        p.quad([(rx0 + 0.03, cy0, rz0), (rx1 - 0.03, cy0, rz0),
                (rx1 - 0.03, cy0, zc), (rx0 + 0.03, cy0, zc)], IP["shelf_wood"])
        p.quad([(rx0 + 0.03, cy0, zc), (rx1 - 0.03, cy0, zc),
                (rx1 - 0.03, cy1, zc), (rx0 + 0.03, cy1, zc)], IP["floor_tile"])
        # Back-wall stepped display shelving with goods silhouettes (12 tris)
        sy0 = max(cy1 + 0.02, ry1 - 0.07)
        for ti, (f0, f1) in enumerate(((0.22, 0.44), (0.50, 0.72))):
            zs0, zs1 = rz0 + h * f0, rz0 + h * f1
            gm = IP["goods_warm"] if (ti + seed) % 2 == 0 else IP["goods_green"]
            # Shelf ledge (2 tris)
            p.quad([(rx0 + 0.04, sy0, zs0), (rx1 - 0.04, sy0, zs0),
                    (rx1 - 0.04, ry1 - 0.004, zs0), (rx0 + 0.04, ry1 - 0.004, zs0)], IP["shelf_wood"])
            # Goods row (front + top = 4 tris)
            p.quad([(rx0 + 0.06, sy0 + 0.01, zs0 + 0.004), (rx1 - 0.06, sy0 + 0.01, zs0 + 0.004),
                    (rx1 - 0.06, sy0 + 0.01, zs1), (rx0 + 0.06, sy0 + 0.01, zs1)], gm)
            p.quad([(rx0 + 0.06, sy0 + 0.01, zs1), (rx1 - 0.06, sy0 + 0.01, zs1),
                    (rx1 - 0.06, ry1 - 0.004, zs1), (rx0 + 0.06, ry1 - 0.004, zs1)], gm)


def _build_door_interior(p, IP, cx, z0, w, h, y_front, module_name, commercial=False):
    """Recessed dark foyer / vestibule room box behind glazed doors and door lights (12-16 triangles)."""
    seed = _interior_seed(module_name, cx, z0, extra=99)
    wall_m = IP["walls"][seed % 2]
    floor_m = IP["floor_tile"] if commercial else IP["floor_wood"]
    rx0, rx1, ry0, ry1, rz0, rz1 = _build_room_box(
        p, cx - w * 0.5 - 0.01, cx + w * 0.5 + 0.01,
        y_front, FACE + 0.32,
        z0 - 0.01, z0 + h + 0.01, wall_m, floor_m, IP["ceiling"],
    )
    rh = rz1 - rz0
    if commercial and rh > 0.25:
        # Simple lobby counter / vestibule divider silhouette (4 tris)
        zc = rz0 + rh * 0.34
        dy0, dy1 = ry0 + 0.07, ry1 - 0.03
        p.quad([(rx0 + 0.02, dy0, rz0), (rx1 - 0.02, dy0, rz0),
                (rx1 - 0.02, dy0, zc), (rx0 + 0.02, dy0, zc)], IP["shelf_wood"])
        p.quad([(rx0 + 0.02, dy0, zc), (rx1 - 0.02, dy0, zc),
                (rx1 - 0.02, dy1, zc), (rx0 + 0.02, dy1, zc)], IP["floor_tile"])
    else:
        # Subtle interior doorway / wainscot panel on back foyer wall (2 tris)
        p.quad([(rx0 + 0.02, ry1 - 0.005, rz0), (rx1 - 0.02, ry1 - 0.005, rz0),
                (rx1 - 0.02, ry1 - 0.005, rz0 + rh * 0.48), (rx0 + 0.02, ry1 - 0.005, rz0 + rh * 0.48)],
               IP["frame_dark"])


# ---- facade vocabulary (unit cell: x in [-0.5, 0.5], wall face at y = -0.5, outward is -y, z in [0, 1]) ----------

FACE = -0.5
REVEAL = 0.07  # how far glass and doors sit behind the wall face


def slab(p, m, z0=0.0, z1=1.0, depth=0.14, x0=-0.5, x1=0.5):
    """The wall itself, built last with every window and door cut through it. No bevel, so neighbouring modules
    read as one continuous wall."""
    p.slabs.append((x0, x1, z0, z1, FACE, FACE + depth, m))


def band(p, m, z0, z1, out=0.03, x0=-0.52, x1=0.52):
    """Horizontal course (belt, cornice layer). Overlaps the neighbours a little so joints disappear."""
    p.box((x0, FACE - out, z0), (x1, FACE + 0.02, z1), m)


def window(p, P, cx, z0, w, h, kind="rect", frame=None, glass=None, sill=True, muntins=(1, 1), ft=0.035,
           lintel=None, keystone=None, pediment=None, shutters=None, flowerbox=False, frame_depth=0.035):
    """A framed, slightly recessed window with transmissive glass, mullion depth, interior room, and optional dressings."""
    frame, glass = frame or P["white"], glass or P["glass"]
    is_glass = _is_glass_mat(glass)
    inner = shape(kind, cx, z0, w, h)
    outer = shape(kind, cx, z0 - ft, w + 2 * ft, h + 2 * ft)
    if kind == "arch" and len(outer) != len(inner):
        outer = shape(kind, cx, z0 - ft * 0.25, w + 2 * ft, (w + 2 * ft) * 0.5)
    p.holes.append((kind, cx, z0 - ft, w + 2 * ft, h + 2 * ft))
    # Exterior frame stops right at the glass pane; dark interior room starts immediately behind the glass
    # (prevents bright white exterior trim tunnels from reflecting behind recessed windows at grazing angles).
    p.ring(outer, inner, FACE - frame_depth, FACE + REVEAL + 0.008, frame)
    if is_glass:
        p.sheet(inner, FACE + REVEAL, glass)
        if kind in ("arch", "round"):
            # Line curved interior reveal behind glass in dark shaded interior tone (low-poly single-sided strip)
            p.reveal_liner(inner, FACE + REVEAL + 0.006, FACE + 0.142, interior_palette()["frame_dark"])
        p._interiors.append(dict(
            mode="window", kind=kind, cx=cx, z0=z0, w=w, h=h,
            y_glass=FACE + REVEAL, y_front=FACE + (0.140 if kind in ("arch", "round") else REVEAL + 0.006),
            glass=glass,
        ))
    else:
        p.prism(inner, FACE + REVEAL, FACE + REVEAL + 0.012, glass, bevel=False)
    vx, hz = muntins
    top = z0 + (h - w / 2 if kind == "arch" else h)
    my1 = FACE + REVEAL + (0.008 if is_glass else 0.0)
    for i in range(1, vx + 1):
        x = cx - w / 2 + w * i / (vx + 1)
        p.box((x - 0.008, FACE + REVEAL - 0.02, z0), (x + 0.008, my1, top if kind == "arch" else z0 + h), frame)
    for i in range(1, hz + 1):
        z = z0 + (top - z0) * i / (hz + 1)
        p.box((cx - w / 2, FACE + REVEAL - 0.02, z - 0.008), (cx + w / 2, my1, z + 0.008), frame)
    if sill:
        fd_scale = frame_depth / 0.035
        sill_pad = 0.025 * fd_scale
        sill_out = 0.075 * fd_scale
        sill_h = 0.03 * fd_scale
        p.box((cx - w / 2 - ft - sill_pad, FACE - sill_out, z0 - ft - sill_h), (cx + w / 2 + ft + sill_pad, FACE + 0.01, z0 - ft),
              sill if isinstance(sill, bpy.types.Material) else frame)
    if lintel:
        p.box((cx - w / 2 - ft - 0.03, FACE - 0.06, z0 + h + ft), (cx + w / 2 + ft + 0.03, FACE + 0.01, z0 + h + ft + 0.06), lintel)
    if keystone:
        zt = z0 + h + ft
        p.prism([(cx - 0.035, zt - 0.03), (cx + 0.035, zt - 0.03), (cx + 0.05, zt + 0.06), (cx - 0.05, zt + 0.06)],
                FACE - 0.06, FACE + 0.01, keystone)
    if pediment:
        zt = z0 + h + ft + 0.02
        p.box((cx - w / 2 - 0.06, FACE - 0.06, zt), (cx + w / 2 + 0.06, FACE + 0.01, zt + 0.04), pediment)
        p.prism([(cx - w / 2 - 0.07, zt + 0.04), (cx + w / 2 + 0.07, zt + 0.04), (cx, zt + 0.16)], FACE - 0.06, FACE + 0.01, pediment)
    if shutters:
        for s in (-1, 1):
            x0 = cx + s * (w / 2 + ft + 0.015)
            x1 = x0 + s * w * 0.42
            p.box((min(x0, x1), FACE - 0.03, z0), (max(x0, x1), FACE + 0.01, z0 + h), shutters)
            for k in range(4):
                z = z0 + h * (k + 0.5) / 4
                p.box((min(x0, x1) + 0.012, FACE - 0.04, z - 0.006), (max(x0, x1) - 0.012, FACE - 0.03, z + 0.006), shutters)
    if flowerbox:
        zb = z0 - ft - 0.03
        p.box((cx - w / 2, FACE - 0.13, zb - 0.07), (cx + w / 2, FACE + 0.01, zb), flowerbox if isinstance(flowerbox, bpy.types.Material) else P["wood"])
        for i in range(5):
            x = cx - w / 2 + w * (i + 0.5) / 5
            p.sphere((x, FACE - 0.07, zb + 0.015), 0.045, P["leaf"], sub=1)
            p.sphere((x + 0.02, FACE - 0.1, zb + 0.04), 0.02, P["flower_red"] if i % 2 else P["flower_yellow"], sub=1)


def door(p, P, cx, z0, w, h, m, glass=True, double=False, kind="rect"):
    """Recessed door with real glazed openings (when `glass` or glass leaf `m`) and dark interior foyer."""
    frame = P["white"]
    ft = 0.035
    is_glass_leaf = _is_glass_mat(m)

    if not is_glass_leaf and not glass:
        # Solid unglazed door (e.g., Chicken Coop): no glass pane or interior box.
        window(p, P, cx, z0, w, h, kind=kind, frame=frame, glass=m, sill=False, muntins=(1 if double else 0, 0))
        p.sphere((cx + (0.03 if double else w * 0.32), FACE + REVEAL - 0.02, z0 + h * 0.45), 0.012, P["gold"], sub=1)
        return

    inner = shape(kind, cx, z0, w, h)
    outer = shape(kind, cx, z0 - ft, w + 2 * ft, h + 2 * ft)
    p.holes.append((kind, cx, z0 - ft, w + 2 * ft, h + 2 * ft))
    p.ring(outer, inner, FACE - 0.035, FACE + REVEAL + 0.008, frame)

    if is_glass_leaf:
        # Full glazed French/commercial door: kickplate rail + stiles + transmissive glass + interior.
        kick = h * 0.14
        p.box((cx - w / 2, FACE + REVEAL - 0.012, z0), (cx + w / 2, FACE + REVEAL + 0.012, z0 + kick), frame, bevel=False)
        if double:
            top = z0 + (h - w / 2 if kind == "arch" else h)
            p.box((cx - 0.010, FACE + REVEAL - 0.018, z0), (cx + 0.010, FACE + REVEAL + 0.010, top), frame)
        gl_outline = shape(kind, cx, z0 + kick, w, max(h - kick, 0.05))
        p.sheet(gl_outline, FACE + REVEAL, m)
        if kind in ("arch", "round"):
            p.reveal_liner(inner, FACE + REVEAL + 0.006, FACE + 0.142, interior_palette()["frame_dark"])
        p._interiors.append(dict(
            mode="door", kind=kind, cx=cx, z0=z0 + kick, w=w, h=max(h - kick, 0.05),
            y_glass=FACE + REVEAL, y_front=FACE + (0.140 if kind in ("arch", "round") else REVEAL + 0.008),
            glass=m, double=double,
        ))
    else:
        # Opaque door leaf with REAL cut-out upper glass light(s) so interior foyer is visible through the glass.
        z_gl0 = z0 + h * 0.45
        if kind == "arch":
            spring = z0 + max(h - w * 0.5, h * 0.58)
            z_gl1 = min(z0 + h * 0.84, spring)
        else:
            z_gl1 = z0 + h * 0.85
        y0_leaf, y1_leaf = FACE + REVEAL, FACE + REVEAL + 0.016
        # Bottom solid door panel
        p.box((cx - w / 2, y0_leaf, z0), (cx + w / 2, y1_leaf, z_gl0), m, bevel=False)
        # Top solid rail (or semicircular arch head above springline)
        if kind == "arch":
            top_pts = [(cx - w / 2, z_gl1), (cx + w / 2, z_gl1)] + [pt for pt in inner if pt[1] > z_gl1 + 1e-4]
            if len(top_pts) >= 3:
                p.prism(top_pts, y0_leaf, y1_leaf, m, bevel=False)
        else:
            p.box((cx - w / 2, y0_leaf, z_gl1), (cx + w / 2, y1_leaf, z0 + h), m, bevel=False)
        # Vertical stiles and real transmissive glass light(s) between z_gl0 and z_gl1
        if double:
            gw = w * 0.30
            l0, l1 = cx - w * 0.25 - gw * 0.5, cx - w * 0.25 + gw * 0.5
            r0, r1 = cx + w * 0.25 - gw * 0.5, cx + w * 0.25 + gw * 0.5
            p.box((cx - w / 2, y0_leaf, z_gl0), (l0, y1_leaf, z_gl1), m, bevel=False)
            p.box((l1, y0_leaf, z_gl0), (r0, y1_leaf, z_gl1), m, bevel=False)
            p.box((r1, y0_leaf, z_gl0), (cx + w / 2, y1_leaf, z_gl1), m, bevel=False)
            p.box((cx - 0.008, FACE + REVEAL - 0.016, z0), (cx + 0.008, y1_leaf, z0 + (h - w / 2 if kind == "arch" else h)), frame)
            for gx0, gx1 in ((l0, l1), (r0, r1)):
                p.quad([(gx0, y0_leaf + 0.006, z_gl0), (gx1, y0_leaf + 0.006, z_gl0),
                        (gx1, y0_leaf + 0.006, z_gl1), (gx0, y0_leaf + 0.006, z_gl1)], P["glass"])
        else:
            gw = w * 0.54
            gx0, gx1 = cx - gw * 0.5, cx + gw * 0.5
            p.box((cx - w / 2, y0_leaf, z_gl0), (gx0, y1_leaf, z_gl1), m, bevel=False)
            p.box((gx1, y0_leaf, z_gl0), (cx + w / 2, y1_leaf, z_gl1), m, bevel=False)
            p.quad([(gx0, y0_leaf + 0.006, z_gl0), (gx1, y0_leaf + 0.006, z_gl0),
                    (gx1, y0_leaf + 0.006, z_gl1), (gx0, y0_leaf + 0.006, z_gl1)], P["glass"])
        p._interiors.append(dict(
            mode="door", kind="rect", cx=cx, z0=z_gl0, w=w * 0.90, h=max(z_gl1 - z_gl0, 0.05),
            y_glass=y0_leaf + 0.006, y_front=y1_leaf + 0.002, glass=P["glass"], double=double,
        ))

    p.sphere((cx + (0.03 if double else w * 0.32), FACE + REVEAL - 0.02, z0 + h * 0.45), 0.012, P["gold"], sub=1)


def awning(p, m1, m2, x0, x1, z, drop=0.14, out=0.24, stripes=8):
    """Striped sloped awning with a scalloped front edge."""
    for i in range(stripes):
        a = x0 + (x1 - x0) * i / stripes
        b = x0 + (x1 - x0) * (i + 1) / stripes
        _awning_strip(p, a, b, z, drop, out, m1 if i % 2 == 0 else m2)


def _awning_strip(p, a, b, z, drop, out, m):
    """Sloped profile in YZ, extruded along x from a to b."""
    prof = [(FACE + 0.01, z), (FACE - out, z - drop), (FACE - out, z - drop - 0.06), (FACE - out + 0.02, z - drop - 0.06),
            (FACE + 0.01, z - 0.025)]
    front = [p.bm.verts.new((a, y, zz)) for y, zz in prof]
    back = [p.bm.verts.new((b, y, zz)) for y, zz in prof]
    faces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
    n = len(prof)
    for i in range(n):
        j = (i + 1) % n
        faces.append(p.bm.faces.new((front[i], back[i], back[j], front[j])))
    bmesh.ops.recalc_face_normals(p.bm, faces=faces)
    p._finish(front + back, m, True)
