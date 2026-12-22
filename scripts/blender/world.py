"""The whole world, from the city centre outward: downtown street (city_street.py), a four-lane avenue east through
the suburbs (subdivisions with cul-de-sacs, supermarkets, an RV park; suburbs.py), then a country road through farms
(rural.py).

    blender -b --python scripts/blender/world.py -- --seed 3 --check --render /tmp/world --save /tmp/world.blend
"""

import argparse
import hashlib
import json
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bake as BAKE  # noqa: E402
import city_street as C  # noqa: E402
import roads as R  # noqa: E402
import rural  # noqa: E402
import suburbs  # noqa: E402
import toon_kit as K  # noqa: E402

AVENUE_END, RURAL_END = 900.0, 1500.0
LAWN_BAKE_VERSION = 2
_lawn_mat_cache = {}

SHOTS = {
    "overview": dict(eye=(150, -560, 420), target=(620, 40, 0), lens=26),
    "cul-de-sac": dict(eye=(200, 120, 70), target=(160, 175, 0), lens=30),
    "subdivision": dict(eye=(110, 30, 14), target=(160, 90, 4), lens=26),
    "avenue": dict(eye=(560, -16, 7), target=(650, 30, 6), lens=26),
    "rv-park": dict(eye=(730, -30, 45), target=(815, 70, 0), lens=28),
}


def road_materials():
    return R.road_materials()


# ---- GLB-safe non-repeating world lawn ---------------------------------------------------------------------------------

def _bake_world_lawn():
    """Bake 28m x 28m seamless grass/soil turf PBR set for the world ground plane.

    Uses variance-preserving toroidal patch synthesis from 1024px CC0 grass_ground & brown_mud_dry
    so zero 2.5m scan grid ever appears, keeping low-frequency contrast flat inside the tile so
    world-space non-repeating COLOR_0 vertex colours carry all 18-400m macro variation without any
    repeating landmarks.
    """
    h = w = 2048
    tile_u = tile_v = 28.0
    spec = {"v": LAWN_BAKE_VERSION, "kind": "world_lawn_turf", "h": h, "w": w, "tile": [tile_u, tile_v]}
    digest = hashlib.sha256(json.dumps(spec, sort_keys=True).encode("utf-8")).hexdigest()[:12]
    stem = f"world_lawn_{digest}"
    paths = {
        "basecolor": os.path.join(BAKE.BAKED_DIR, f"{stem}_basecolor.png"),
        "orm": os.path.join(BAKE.BAKED_DIR, f"{stem}_orm.png"),
        "normal": os.path.join(BAKE.BAKED_DIR, f"{stem}_normal.png"),
    }
    if all(os.path.exists(p) for p in paths.values()):
        return paths, (tile_u, tile_v)

    raw_grass = BAKE._load_cc0_set("grass", 1024)
    grass_cc0 = None
    if raw_grass is not None:
        g_crop = {k: R._downsample_array(raw_grass[k], 256, 256) if raw_grass.get(k) is not None else None
                  for k in ("color", "normal", "ao", "rough")}
        if g_crop["normal"] is not None:
            g_crop["normal"] /= np.maximum(np.linalg.norm(g_crop["normal"], axis=-1, keepdims=True), 1e-5)
        grass_cc0 = R._synthesize_seamless_cc0(g_crop, h, w, patch_px=128, seed=601)

    raw_soil = BAKE._load_cc0_set("soil", 1024)
    soil_cc0 = None
    if raw_soil is not None:
        s_crop = {k: R._downsample_array(raw_soil[k], 224, 224) if raw_soil.get(k) is not None else None
                  for k in ("color", "normal", "ao", "rough")}
        if s_crop["normal"] is not None:
            s_crop["normal"] /= np.maximum(np.linalg.norm(s_crop["normal"], axis=-1, keepdims=True), 1e-5)
        soil_cc0 = R._synthesize_seamless_cc0(s_crop, h, w, patch_px=112, seed=607)

    # Calibrated olive-meadow grass tones (slightly lifted for ~0.88 vertex-colour multiply -> 0.06-0.14 reflectance)
    lush_rgb = np.array((0.064, 0.128, 0.036), dtype=np.float32).reshape(1, 1, 3)
    mid_rgb = np.array((0.106, 0.148, 0.050), dtype=np.float32).reshape(1, 1, 3)
    dry_rgb = np.array((0.194, 0.162, 0.072), dtype=np.float32).reshape(1, 1, 3)

    # Medium & fine stationary organic fields (no low-freq blobs so zero 28m landmark ever repeats at 50-400m)
    meso_dry = R._tileable_fbm_rect(h, w, 9, 9, 3, seed=613)
    clumps = R._tileable_fbm_rect(h, w, 34, 34, 3, seed=617)
    blades = R._tileable_fbm_rect(h, w, 300, 300, 3, seed=619)

    dry_mix = np.clip(0.36 * meso_dry + 0.48 * clumps, 0.0, 1.0)
    lush_mix = R._smoothstep(0.28, 0.72, (1.0 - meso_dry) * 0.48 + (1.0 - clumps) * 0.52)

    grass_tint = mid_rgb * (1.0 - lush_mix[:, :, None] * 0.54) + lush_rgb * (lush_mix[:, :, None] * 0.54)
    grass_tint = grass_tint * (1.0 - dry_mix[:, :, None] * 0.54) + dry_rgb * (dry_mix[:, :, None] * 0.54)

    if grass_cc0 is not None and grass_cc0["color"] is not None:
        gs = grass_cc0["color"]
        glum = 0.2126 * gs[:, :, 0] + 0.7152 * gs[:, :, 1] + 0.0722 * gs[:, :, 2]
        gmean = float(np.maximum(np.mean(glum), 1e-4))
        gval = np.clip(1.0 + (glum / gmean - 1.0) * 1.14, 0.40, 1.66)[:, :, None]
        gnorm = gs / np.maximum(glum[:, :, None], 1e-4)
        gchroma = np.clip(1.0 + (gnorm - np.mean(gnorm, axis=(0, 1), keepdims=True)) * 0.82, 0.64, 1.44)
        grass_lin = grass_tint * gval * gchroma
        grass_thin = R._smoothstep(0.86, 0.60, glum / gmean)
    else:
        grass_lin = grass_tint * (0.76 + 0.48 * blades)[:, :, None]
        grass_thin = R._smoothstep(0.30, 0.12, clumps)
    grass_lin = grass_lin * (0.82 + 0.36 * blades)[:, :, None]

    # Rich dark loam/soil layer from CC0 brown_mud_dry peeking organically through thin turf pockets
    soil_rgb = np.array((0.118, 0.083, 0.052), dtype=np.float32).reshape(1, 1, 3)
    if soil_cc0 is not None and soil_cc0["color"] is not None:
        ss = soil_cc0["color"]
        slum = 0.2126 * ss[:, :, 0] + 0.7152 * ss[:, :, 1] + 0.0722 * ss[:, :, 2]
        smean = float(np.maximum(np.mean(slum), 1e-4))
        sval = np.clip(1.0 + (slum / smean - 1.0) * 0.96, 0.44, 1.56)[:, :, None]
        snorm = ss / np.maximum(slum[:, :, None], 1e-4)
        schroma = np.clip(1.0 + (snorm - np.mean(snorm, axis=(0, 1), keepdims=True)) * 0.60, 0.70, 1.35)
        soil_lin = soil_rgb * sval * schroma
    else:
        soil_lin = soil_rgb * (0.76 + 0.48 * clumps)[:, :, None]

    # Fine-to-medium scattered thin-turf soil peeks (no large periodic blobs)
    soil_field = R._tileable_fbm_rect(h, w, 13, 13, 3, seed=631) * 0.50 + clumps * 0.28 + grass_thin * 0.22
    soil_mask = R._smoothstep(0.61, 0.78, soil_field) * 0.80

    turf_fringe = np.clip(soil_mask * (1.0 - soil_mask) * 3.8, 0.0, 1.0)
    grass_lin = grass_lin * (1.0 - turf_fringe[:, :, None] * 0.38) + dry_rgb * (turf_fringe[:, :, None] * 0.38)
    base_lin = grass_lin * (1.0 - soil_mask[:, :, None]) + soil_lin * soil_mask[:, :, None]

    g_ao = grass_cc0["ao"] if (grass_cc0 is not None and grass_cc0["ao"] is not None) else np.ones((h, w), dtype=np.float32)
    s_ao = soil_cc0["ao"] if (soil_cc0 is not None and soil_cc0["ao"] is not None) else np.ones((h, w), dtype=np.float32)
    ao = np.clip((g_ao * (1.0 - soil_mask) + s_ao * soil_mask) * (0.84 + 0.16 * blades), 0.34, 1.0)

    g_r = 0.89 + ((grass_cc0["rough"] - float(np.mean(grass_cc0["rough"]))) * 0.48
                  if (grass_cc0 is not None and grass_cc0["rough"] is not None) else (blades - 0.5) * 0.08)
    s_r = 0.95 + ((soil_cc0["rough"] - float(np.mean(soil_cc0["rough"]))) * 0.40
                  if (soil_cc0 is not None and soil_cc0["rough"] is not None) else (clumps - 0.5) * 0.06)
    rough = np.clip(g_r * (1.0 - soil_mask) + s_r * soil_mask + dry_mix * 0.04, 0.80, 0.98)
    metal = np.zeros((h, w), dtype=np.float32)

    base_lin = np.clip(base_lin * (0.76 + 0.24 * ao[:, :, None]), 0.032, 0.87)

    turf_h = (1.0 - soil_mask) * (0.015 + 0.007 * (clumps - 0.5) + 0.0045 * (blades - 0.5))
    proc_n = BAKE._height_to_normal(turf_h, tile_u, tile_v, strength=1.18)
    g_n = (grass_cc0["normal"] if (grass_cc0 is not None and grass_cc0["normal"] is not None)
           else np.dstack([np.zeros((h, w)), np.zeros((h, w)), np.ones((h, w))]).astype(np.float32))
    s_n = soil_cc0["normal"] if (soil_cc0 is not None and soil_cc0["normal"] is not None) else g_n
    scan_n = g_n * (1.0 - soil_mask[:, :, None]) + s_n * soil_mask[:, :, None]
    scan_n /= np.maximum(np.linalg.norm(scan_n, axis=-1, keepdims=True), 1e-5)
    normal = BAKE._blend_normals_rnm(scan_n, proc_n)

    BAKE._write_png_rgb(paths["basecolor"], np.clip(np.round(BAKE._linear_to_srgb(base_lin) * 255.0), 0, 255).astype(np.uint8))
    BAKE._write_png_rgb(paths["orm"], np.clip(np.round(np.stack([ao, rough, metal], axis=-1) * 255.0), 0, 255).astype(np.uint8))
    BAKE._write_png_rgb(paths["normal"], np.clip(np.round((normal * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8))
    return paths, (tile_u, tile_v)


def _world_lawn_material():
    """Build a 1:1 glTF-exportable Principled BSDF material for the world ground plane with COLOR_0 macro modulation."""
    mat_name = "World Lawn"
    cached = _lawn_mat_cache.get(mat_name)
    if cached is not None:
        try:
            if cached.name in bpy.data.materials:
                return cached
        except ReferenceError:
            pass
        _lawn_mat_cache.pop(mat_name, None)

    existing = bpy.data.materials.get(mat_name)
    if existing is not None:
        _lawn_mat_cache[mat_name] = existing
        return existing

    paths, (tile_u, tile_v) = _bake_world_lawn()
    m = bpy.data.materials.new(mat_name)
    if m.node_tree is None:
        m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (620, 0)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.location = (300, 0)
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
    tex_col.image = K._load_baked_image(paths["basecolor"], "sRGB")
    nt.links.new(mp.outputs["Vector"], tex_col.inputs["Vector"])

    vc = nt.nodes.new("ShaderNodeVertexColor")
    vc.layer_name = "Color"
    vc.location = (-240, 460)
    mix = nt.nodes.new("ShaderNodeMix")
    mix.data_type = "RGBA"
    mix.blend_type = "MULTIPLY"
    mix.inputs["Factor"].default_value = 1.0
    mix.location = (40, 260)
    nt.links.new(tex_col.outputs["Color"], mix.inputs[6])
    nt.links.new(vc.outputs["Color"], mix.inputs[7])
    nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])

    tex_orm = nt.nodes.new("ShaderNodeTexImage")
    tex_orm.name = "ORMTex"
    tex_orm.location = (-240, -20)
    tex_orm.image = K._load_baked_image(paths["orm"], "Non-Color")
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
    tex_nor.image = K._load_baked_image(paths["normal"], "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_nor.inputs["Vector"])

    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.space = "TANGENT"
    nmap.location = (40, -300)
    nmap.inputs["Strength"].default_value = 0.88
    nt.links.new(tex_nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    bsdf.inputs["IOR"].default_value = 1.45
    bsdf.inputs["Emission Strength"].default_value = 0.0

    _lawn_mat_cache[mat_name] = m
    return m


def _value_noise_2d(x, y, seed):
    """Non-periodic C2 quintic 2D value noise in [0, 1] evaluated over NumPy coordinate arrays."""
    ix = np.floor(x).astype(np.int64)
    iy = np.floor(y).astype(np.int64)
    fx = (x - ix).astype(np.float32)
    fy = (y - iy).astype(np.float32)
    ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0)
    uy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0)

    def h2(a, b):
        n = (a * np.int64(374761393) + b * np.int64(668265263) + np.int64(seed) * np.int64(1442695041)) & np.int64(0xFFFFFFFF)
        n = ((n ^ (n >> np.int64(13))) * np.int64(1274126177)) & np.int64(0xFFFFFFFF)
        n = n ^ (n >> np.int64(16))
        return (n & np.int64(0xFFFFFF)).astype(np.float32) / float(0x1000000)

    v00 = h2(ix, iy)
    v10 = h2(ix + 1, iy)
    v01 = h2(ix, iy + 1)
    v11 = h2(ix + 1, iy + 1)
    return (v00 * (1.0 - ux) + v10 * ux) * (1.0 - uy) + (v01 * (1.0 - ux) + v11 * ux) * uy


def _lawn_macro_color(x, y, seed):
    """Non-repeating multi-scale landscape macro colour (linear RGBA) across 18-380m wavelengths."""
    # Domain warp breaks axis alignment and produces organic drainage/moisture swales (no polka-dot camo)
    wx = (_value_noise_2d(x / 185.0, y / 185.0, seed + 101) - 0.5) * 52.0 + (_value_noise_2d(x / 62.0, y / 62.0, seed + 107) - 0.5) * 14.0
    wy = (_value_noise_2d(x / 185.0, y / 185.0, seed + 113) - 0.5) * 52.0 + (_value_noise_2d(x / 62.0, y / 62.0, seed + 127) - 0.5) * 14.0
    xw, yw = x + wx, y + wy

    # Slight anisotropic stretch along gently rotated coordinates for natural topographic moisture bands
    xr = xw * 0.88 + yw * 0.47
    yr = -xw * 0.47 + yw * 0.88

    # Normalized zero-mean octaves (bilinear value noise lives mostly in [-0.3, +0.3], so *2 restores unit scale)
    m_broad = (_value_noise_2d(xr / 380.0, yr / 240.0, seed + 211) - 0.5) * 2.0
    m_swale = (_value_noise_2d(xr / 145.0, yr / 95.0, seed + 223) - 0.5) * 2.0
    m_sub = (_value_noise_2d(xw / 54.0, yw / 54.0, seed + 227) - 0.5) * 2.0
    m_yard = (_value_noise_2d(x / 34.0, y / 34.0, seed + 229) - 0.5) * 2.0

    d_broad = (_value_noise_2d(xw / 300.0, yw / 220.0, seed + 307) - 0.5) * 2.0
    d_med = (_value_noise_2d(xr / 92.0, yr / 68.0, seed + 311) - 0.5) * 2.0
    d_sub = (_value_noise_2d(x / 38.0, y / 38.0, seed + 313) - 0.5) * 2.0

    # Continuous transition from slightly richer irrigated suburban lawns to warmer open prairie/rural perimeter
    rural_drift = R._smoothstep(740.0, 1180.0, x) * 0.055 + R._smoothstep(230.0, 560.0, np.abs(y)) * 0.040

    val = 0.870 + 0.095 * m_broad + 0.090 * m_swale + 0.055 * m_sub + 0.032 * m_yard
    warm = 0.110 * d_broad + 0.095 * d_med + 0.048 * d_sub + rural_drift

    r = np.clip(val * (1.0 + warm * 1.25), 0.62, 1.0).astype(np.float32)
    g = np.clip(val * (1.0 + warm * 0.16 - m_swale * 0.025), 0.66, 1.0).astype(np.float32)
    b = np.clip(val * (1.0 - warm * 1.35), 0.54, 1.0).astype(np.float32)
    a = np.ones_like(r, dtype=np.float32)
    return np.stack([r, g, b, a], axis=-1)


def _build_world_ground(x0, x1, y0, y1, z_top, z_bot, seed, step=16.0):
    """Build subdivided world ground slab with metric UVs and non-repeating world-space COLOR_0."""
    nx = max(2, int(round((x1 - x0) / step)) + 1)
    ny = max(2, int(round((y1 - y0) / step)) + 1)
    xs = np.linspace(x0, x1, nx, dtype=np.float32)
    ys = np.linspace(y0, y1, ny, dtype=np.float32)
    gx, gy = np.meshgrid(xs, ys)  # shape (ny, nx)
    n_top = nx * ny

    top_x = gx.ravel()
    top_y = gy.ravel()
    top_z = np.full(n_top, z_top, dtype=np.float32)

    # 4 corner vertices at z_bot to close the slab perimeter
    bot_co = np.array([
        [x0, y0, z_bot],
        [x1, y0, z_bot],
        [x1, y1, z_bot],
        [x0, y1, z_bot],
    ], dtype=np.float32)
    top_co = np.stack([top_x, top_y, top_z], axis=-1)
    verts_co = np.concatenate([top_co, bot_co], axis=0)

    # Top grid quads (CCW facing +Z)
    iy_idx = np.arange(ny - 1, dtype=np.int32)[:, None]
    ix_idx = np.arange(nx - 1, dtype=np.int32)[None, :]
    v00 = iy_idx * nx + ix_idx
    v10 = v00 + 1
    v11 = v00 + nx + 1
    v01 = v00 + nx
    top_quads = np.stack([v00, v10, v11, v01], axis=-1).reshape(-1, 4)

    # Perimeter skirts (south, east, north, west) + bottom cap
    b0, b1, b2, b3 = n_top, n_top + 1, n_top + 2, n_top + 3
    skirt = [
        [0, b0, b1, nx - 1],
        [nx - 1, b1, b2, n_top - 1],
        [n_top - 1, b2, b3, (ny - 1) * nx],
        [(ny - 1) * nx, b3, b0, 0],
        [b0, b3, b2, b1],
    ]
    all_quads = np.concatenate([top_quads, np.array(skirt, dtype=np.int32)], axis=0)
    n_polys = len(all_quads)
    loop_verts = all_quads.ravel()

    mesh = bpy.data.meshes.new("Ground")
    mesh.vertices.add(len(verts_co))
    mesh.vertices.foreach_set("co", verts_co.ravel())
    mesh.loops.add(len(loop_verts))
    mesh.loops.foreach_set("vertex_index", loop_verts)
    mesh.polygons.add(n_polys)
    mesh.polygons.foreach_set("loop_start", np.arange(0, n_polys * 4, 4, dtype=np.int32))
    mesh.polygons.foreach_set("loop_total", np.full(n_polys, 4, dtype=np.int32))
    mesh.polygons.foreach_set("use_smooth", np.zeros(n_polys, dtype=bool))
    mesh.update()

    # Exact 1:1 metre UVMap on CORNER domain
    uv_layer = mesh.uv_layers.new(name="UVMap")
    lv_co = verts_co[loop_verts]
    uv_data = lv_co[:, :2].astype(np.float32)
    uv_layer.data.foreach_set("uv", uv_data.ravel())

    # Non-repeating world-space macro colour on CORNER domain (glTF COLOR_0)
    vert_rgba = _lawn_macro_color(verts_co[:, 0], verts_co[:, 1], seed)
    loop_rgba = vert_rgba[loop_verts]
    col_attr = mesh.color_attributes.new(name="Color", type="BYTE_COLOR", domain="CORNER")
    col_attr.data.foreach_set("color", loop_rgba.ravel())

    mesh.materials.append(_world_lawn_material())
    ground = bpy.data.objects.new("Ground", mesh)
    bpy.context.scene.collection.objects.link(ground)
    return ground


def build_world(seed, with_rural=True):
    street, buildings = C.build_city(seed)
    P = K.palette()
    lib = bpy.data.collections["Toy Town Library"]
    # One ground for the whole world.
    bpy.data.objects.remove(bpy.data.objects["Ground"])
    _build_world_ground(-500.0, RURAL_END + 200.0, -700.0, 700.0, -0.03, -0.4, seed=seed)

    mats = road_materials()
    roads = bpy.data.collections.new("Arterials")
    bpy.context.scene.collection.children.link(roads)
    R.make_road("Avenue", [(85.0, 0.0), (AVENUE_END, 0.0)], roads, mats, **{
        "Width": 18.0, "Lanes Per Side": 2, "Median Width": 4.0, "Sidewalk Width": 0.0, "Edge Lines": True})
    R.make_road("Country Road", R.smooth([(AVENUE_END - 5, 0.0), (AVENUE_END + 200, 0.0), (RURAL_END + 150, 0.0)], 4.0), roads, mats, **{
        "Width": 7.2, "Sidewalk Width": 0.0, "Shoulder Width": 1.6, "Edge Lines": True, "Centre Line": 1})
    sub_counts, house_types = suburbs.build_suburbs(P, seed, mats, lib)
    rural_counts = rural.build_rural(P, (AVENUE_END + 20, RURAL_END, -260.0, 260.0), seed) if with_rural else None
    return street, buildings, sub_counts, house_types, rural_counts


def main():
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--seed", type=int, default=3)
    ap.add_argument("--save")
    ap.add_argument("--render", help="output prefix; writes <prefix>-<shot>.png")
    ap.add_argument("--shots", default="overview,cul-de-sac,subdivision,avenue,rv-park,farm-aerial,farmyard,corn")
    ap.add_argument("--no-rural", action="store_true")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args(argv)
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob)
    street, buildings, sub_counts, house_types, rural_counts = build_world(a.seed, not a.no_rural)
    cam = C.setup_scene()
    if a.check:
        C.check(street, buildings)
        suburbs.check_suburbs(sub_counts, house_types)
        if rural_counts is not None:
            rural.check_rural(rural_counts)
            print("rural:", rural_counts)
    if a.render:
        shots = {**C.SHOTS, **SHOTS, **rural.RURAL_SHOTS}
        C.render(cam, a.render, {k: shots[k] for k in a.shots.split(",") if k in shots})
    if a.save:
        bpy.ops.wm.save_as_mainfile(filepath=a.save)


if __name__ == "__main__":
    main()
