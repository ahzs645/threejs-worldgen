"""Suburbs east of the city: a four-lane avenue, winding subdivisions ending in cul-de-sacs, single-family homes,
supermarkets set back behind parking lots, and an RV park.

Everything is seeded. Roads are curve objects with the "GD Road" node group (roads.py); houses, supermarkets and the RV
office are "GD Building" objects (gd_building.py) with suburban_types modules. Repeated props (trees, cars, mailboxes,
lamps, RVs, stall stripes) are linked copies sharing one mesh.
"""

import math
import random

import bpy

import building_types as B
import gd_building as G
import roads as R
import suburban_types as S
from toon_kit import Part, mat

AVENUE_HALF = 9.0  # 2 x 2 lanes of 3.5 m plus a 4 m median
STREET = dict(width=7.6, sidewalk=1.5, curb=0.15)
SETBACK = 7.0


# ---- small helpers -----------------------------------------------------------------------------------------------------

def place(src, coll, at, rot=0.0, scale=1.0):
    """Linked copy of a template object (shares mesh data)."""
    ob = src.copy()
    coll.objects.link(ob)
    ob.location = (at[0], at[1], at[2] if len(at) > 2 else 0.0)
    ob.rotation_euler = (0.0, 0.0, rot)
    ob.scale = (scale, scale, scale)
    return ob


def facing(n):
    """Rotation that turns a building's local -Y front toward direction n (unit 2D vector)."""
    return math.atan2(n[0], -n[1])


def obb(origin, rot, w, d):
    """Corners of a footprint whose front-edge centre is origin and which extends depth d behind it."""
    c, s = math.cos(rot), math.sin(rot)
    pts = []
    for lx, ly in ((-w / 2, 0), (w / 2, 0), (w / 2, d), (-w / 2, d)):
        pts.append((origin[0] + c * lx - s * ly, origin[1] + s * lx + c * ly))
    return pts


def overlap(a, b):
    """Separating-axis test for two convex quads."""
    for poly in (a, b):
        for i in range(4):
            (x0, y0), (x1, y1) = poly[i], poly[(i + 1) % 4]
            ax, ay = y1 - y0, x0 - x1
            pa = [ax * x + ay * y for x, y in a]
            pb = [ax * x + ay * y for x, y in b]
            if max(pa) < min(pb) or max(pb) < min(pa):
                return False
    return True


def _rv_baked_mat(
    name,
    bake_key,
    bake_fn,
    *,
    tile=(1.0, 1.0),
    normal_strength=0.35,
    coat=0.0,
    coat_rough=0.04,
    ior=1.50,
    transmission=0.0,
    alpha=1.0,
):
    """Build or fetch a cached 100% GLB-safe PBR material for RVs backed by baked PNG textures."""
    import hashlib
    import json
    import os

    import bake as BAKE
    import toon_kit as K

    if name in K._mats:
        cached = K._mats[name]
        try:
            if cached.name in bpy.data.materials:
                return cached
        except ReferenceError:
            pass
        K._mats.pop(name, None)

    digest = hashlib.sha256(json.dumps(bake_key, sort_keys=True).encode("utf-8")).hexdigest()[:12]
    stem = f"rv_{BAKE._slug(name)}_{digest}"
    p_base = os.path.join(BAKE.BAKED_DIR, f"{stem}_basecolor.png")
    p_orm = os.path.join(BAKE.BAKED_DIR, f"{stem}_orm.png")
    p_norm = os.path.join(BAKE.BAKED_DIR, f"{stem}_normal.png")

    if not (os.path.exists(p_base) and os.path.exists(p_orm) and os.path.exists(p_norm)):
        base_lin, ao, rough_map, metal_map, normal = bake_fn()
        import numpy as np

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
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    tc.location = (-760, 0)
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.location = (-540, 0)
    mp.inputs["Scale"].default_value = (1.0 / max(tile[0], 1e-4), 1.0 / max(tile[1], 1e-4), 1.0)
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
    nmap.inputs["Strength"].default_value = float(normal_strength)
    nt.links.new(tex_nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    bsdf.inputs["IOR"].default_value = float(ior)
    if coat > 0.0:
        bsdf.inputs["Coat Weight"].default_value = float(coat)
        bsdf.inputs["Coat Roughness"].default_value = float(coat_rough)
    if transmission > 0.0:
        bsdf.inputs["Transmission Weight"].default_value = float(transmission)
        if hasattr(m, "use_raytrace_refraction"):
            m.use_raytrace_refraction = True
        if hasattr(m, "use_transparent_shadow"):
            m.use_transparent_shadow = True
    if alpha < 1.0:
        bsdf.inputs["Alpha"].default_value = float(alpha)
        if hasattr(m, "surface_render_method"):
            m.surface_render_method = "BLENDED"
    bsdf.inputs["Emission Strength"].default_value = 0.0

    K._mats[name] = m
    return m


def _rv_smooth_mat(
    name,
    rgb,
    *,
    rough=0.22,
    metal=0.0,
    coat=0.0,
    coat_rough=0.04,
    ior=1.50,
    transmission=0.0,
    alpha=1.0,
    grain=0.012,
    brushed=False,
    seed=11,
    tile=(2.0, 2.0),
):
    """Clean, blotch-free RV PBR material (smooth gelcoat, enamel, EPDM rubber, satin/brushed metal, or glass)."""
    import bake as BAKE
    import numpy as np

    cal = BAKE.calibrate_albedo(rgb, metal=metal, is_glass=(transmission > 0.0 or alpha < 1.0 or coat >= 0.95), name="")

    def _bake():
        size = 256
        rng = np.random.default_rng(seed)
        if brushed:
            streak = BAKE._tileable_fbm(size, base_freq=4, octaves=3, seed=seed + 3, stretch=(0.25, 6.0))
            fine = BAKE._tileable_fbm(size, base_freq=18, octaves=2, seed=seed + 9, stretch=(0.35, 8.0))
            pat = 0.65 * (streak - 0.5) + 0.35 * (fine - 0.5)
            h_map = pat * 0.00012
        else:
            pat = BAKE._tileable_fbm(size, base_freq=3, octaves=2, seed=seed + 5) - 0.5
            micro = rng.normal(0.0, 0.004, size=(size, size)).astype(np.float32)
            pat = pat + micro
            h_map = pat * (0.00004 if (transmission > 0.0 or alpha < 1.0) else 0.00010)
        target = np.array(cal, dtype=np.float32).reshape(1, 1, 3)
        base_lin = np.clip(target * (1.0 + pat[:, :, None] * grain * 2.0), 0.015, 0.94)
        ao = np.clip(1.0 - np.abs(pat) * (0.06 if brushed else 0.03), 0.88, 1.0).astype(np.float32)
        r_var = 0.045 if brushed else (0.006 if rough < 0.05 else 0.025)
        rough_map = np.clip(float(rough) + pat * r_var, 0.012, 0.98).astype(np.float32)
        metal_map = np.full((size, size), float(metal), dtype=np.float32)
        normal = BAKE._height_to_normal(h_map, tile[0], tile[1], strength=1.0)
        return base_lin, ao, rough_map, metal_map, normal

    key = {
        "kind": "rv_smooth_v2",
        "rgb": cal,
        "rough": round(rough, 3),
        "metal": round(metal, 3),
        "coat": round(coat, 3),
        "coat_rough": round(coat_rough, 3),
        "ior": round(ior, 3),
        "trans": round(transmission, 3),
        "alpha": round(alpha, 3),
        "grain": round(grain, 4),
        "brushed": bool(brushed),
        "seed": int(seed),
        "tile": [round(tile[0], 3), round(tile[1], 3)],
    }
    return _rv_baked_mat(
        name,
        key,
        _bake,
        tile=tile,
        normal_strength=0.14 if brushed else (0.02 if rough < 0.05 else 0.08),
        coat=coat,
        coat_rough=coat_rough,
        ior=ior,
        transmission=transmission,
        alpha=alpha,
    )


def _rv_gelcoat_atlas_mat(name, rgb, x_bounds, z_bounds, curb_windows, driver_windows, drip_z, seed=101):
    """Non-tiling 1024x1024 glossy RV gelcoat side-wall atlas with soft rain-wash streaks under roof edge & windows.

    UV layout:
      - Upper half v in [0.5, 1.0]: curb side (-Y), u = (x - x0) / (x1 - x0), v = 0.5 + 0.5 * (z - z0) / (z1 - z0)
      - Lower half v in [0.0, 0.5]: driver side (+Y), u = (x - x0) / (x1 - x0), v = 0.5 * (z - z0) / (z1 - z0)
    Roof / non-side faces map to clean smooth gelcoat in the mid-band.
    """
    import bake as BAKE
    import numpy as np

    cal = BAKE.calibrate_albedo(rgb, metal=0.0, is_glass=False, name="")
    x0, x1 = float(x_bounds[0]), float(x_bounds[1])
    z0, z1 = float(z_bounds[0]), float(z_bounds[1])
    span_x = max(x1 - x0, 1.0)
    span_z = max(z1 - z0, 1.0)

    def _bake():
        W, H = 1024, 1024
        half_h = H // 2
        rng = np.random.default_rng(seed)

        # Very broad smooth fiberglass tonal variation (zero tiling, zero blotches at 3 m)
        broad = BAKE._tileable_fbm(W, base_freq=2, octaves=2, seed=seed + 1) - 0.5
        base_lin = np.array(cal, dtype=np.float32).reshape(1, 1, 3) * (1.0 + broad[:, :, None] * 0.022)
        rough_map = np.full((H, W), 0.165, dtype=np.float32) + broad * 0.016
        ao = np.ones((H, W), dtype=np.float32)
        h_map = broad * 0.00018

        # Render one side-wall strip (half_h x W) where row 0 is z=z1 (top) and row half_h-1 is z=z0 (bottom)
        # Note: PNG row 0 corresponds to UV v=1.0, PNG row H-1 corresponds to UV v=0.0.
        # So upper UV half v in [0.5, 1.0] is rows [0 : half_h], lower UV half v in [0.0, 0.5] is rows [half_h : H].
        u_vals = (np.arange(W, dtype=np.float32) + 0.5) / W
        x_grid = x0 + u_vals * span_x  # shape (W,)
        v_sub = 1.0 - (np.arange(half_h, dtype=np.float32) + 0.5) / half_h  # 1 at top row, 0 at bottom row
        z_grid = z0 + v_sub * span_z  # shape (half_h,)
        X = x_grid[None, :]
        Z = z_grid[:, None]

        def _apply_side(row_start, windows, side_seed):
            srng = np.random.default_rng(side_seed)
            streak = np.zeros((half_h, W), dtype=np.float32)
            # 1) Soft vertical rain-wash streaks starting cleanly at roof drip rail (z = drip_z) and fading down
            below_drip = np.maximum(0.0, drip_z - Z)
            in_drip = (Z <= drip_z).astype(np.float32)
            n_roof_streaks = 52
            sx_centers = srng.uniform(x0 + 0.20, x1 - 0.20, size=n_roof_streaks)
            sx_widths = srng.uniform(0.04, 0.13, size=n_roof_streaks)
            sx_lengths = srng.uniform(0.28, 0.90, size=n_roof_streaks)
            sx_amps = srng.uniform(0.045, 0.13, size=n_roof_streaks)
            for cx, cw, cl, ca in zip(sx_centers, sx_widths, sx_lengths, sx_amps):
                horiz = np.exp(-0.5 * ((X - cx) / cw) ** 2)
                vert = np.exp(-below_drip / cl) * in_drip * np.clip(below_drip / 0.025, 0.0, 1.0)
                streak += ca * horiz * vert
            # Subtle continuous soft drip shadow right beneath the drip rail (first 6 cm)
            streak += 0.075 * np.exp(-below_drip / 0.065) * in_drip

            # 2) Soft vertical runoff streaks under EVERY window's bottom corners and sill
            for wx0, wx1, wz0, wz1 in windows:
                for cx_w in (wx0 + 0.02, wx1 - 0.02):
                    below_w = np.maximum(0.0, wz0 - Z)
                    in_w = (Z <= wz0).astype(np.float32)
                    cw = float(srng.uniform(0.05, 0.095))
                    cl = float(srng.uniform(0.30, 0.58))
                    ca = float(srng.uniform(0.095, 0.155))
                    horiz = np.exp(-0.5 * ((X - cx_w) / cw) ** 2)
                    vert = np.exp(-below_w / cl) * in_w
                    streak += ca * horiz * vert
                mid_x = 0.5 * (wx0 + wx1)
                hw = 0.5 * (wx1 - wx0)
                dx_in = np.maximum(0.0, np.abs(X - mid_x) - hw)
                sill_h = np.exp(-0.5 * (dx_in / 0.045) ** 2)
                below_s = np.maximum(0.0, wz0 - Z)
                streak += 0.055 * sill_h * np.exp(-below_s / 0.18) * (Z <= wz0).astype(np.float32)
                above_w = np.maximum(0.0, Z - wz1)
                streak += 0.032 * sill_h * np.exp(-above_w / 0.07) * (Z >= wz1).astype(np.float32)

            # 3) Very gentle lower road-film haze along the bottom 25 cm of skirt
            above_bot = np.maximum(0.0, Z - z0)
            road_film = 0.085 * np.exp(-above_bot / 0.22)

            # Combine softly — capped so gelcoat always reads clean and glossy with subtle real-world streaks
            streak = np.clip(streak, 0.0, 0.24)
            row_end = row_start + half_h
            streak_col = np.array([0.34, 0.33, 0.31], dtype=np.float32).reshape(1, 1, 3)
            dust_col = np.array([0.48, 0.43, 0.36], dtype=np.float32).reshape(1, 1, 3)
            sub_base = base_lin[row_start:row_end]
            sub_base = sub_base * (1.0 - streak[:, :, None] * 0.78) + streak_col * (streak[:, :, None] * 0.22)
            sub_base = sub_base * (1.0 - road_film[:, :, None] * 0.55) + dust_col * (road_film[:, :, None] * 0.30)
            base_lin[row_start:row_end] = np.clip(sub_base, 0.032, 0.87)
            rough_map[row_start:row_end] = np.clip(
                rough_map[row_start:row_end] + streak * 0.95 + road_film * 1.15, 0.13, 0.48
            )
            ao[row_start:row_end] = np.clip(ao[row_start:row_end] - streak * 0.55 - road_film * 0.28, 0.76, 1.0)

        _apply_side(0, curb_windows, seed + 17)
        _apply_side(half_h, driver_windows, seed + 53)

        metal_map = np.zeros((H, W), dtype=np.float32)
        normal = BAKE._height_to_normal(h_map, span_x, span_z * 2.0, strength=1.0)
        return base_lin, ao, rough_map, metal_map, normal

    key = {
        "kind": "rv_gelcoat_atlas_v2",
        "rgb": cal,
        "x": [round(x0, 3), round(x1, 3)],
        "z": [round(z0, 3), round(z1, 3)],
        "drip_z": round(float(drip_z), 3),
        "cw": [[round(v, 3) for v in w] for w in curb_windows],
        "dw": [[round(v, 3) for v in w] for w in driver_windows],
        "seed": int(seed),
    }
    return _rv_baked_mat(
        name,
        key,
        _bake,
        tile=(1.0, 1.0),
        normal_strength=0.06,
        coat=0.90,
        coat_rough=0.035,
        ior=1.50,
    )


def _rv_diamond_plate_mat(name="RV Diamond Plate"):
    """Clean stamped aluminium diamond-plate tread material (zero blotchy metal_plate_02)."""
    import bake as BAKE
    import numpy as np

    cal = (0.72, 0.74, 0.77)

    def _bake():
        size = 512
        u = (np.arange(size, dtype=np.float32) + 0.5) / size
        v = (np.arange(size, dtype=np.float32) + 0.5) / size
        U, V = np.meshgrid(u, v)
        # Checkerboard of alternating +45 deg / -45 deg raised diamond lugs (4x4 cells per 0.28 m tile)
        n = 4
        ru, rv = U * n, V * n
        ix = np.floor(ru).astype(np.int32)
        iy = np.floor(rv).astype(np.int32)
        fu = ru - ix - 0.5
        fv = rv - iy - 0.5
        parity = ((ix + iy) % 2 == 0)
        inv_s2 = 0.70710678
        lx = np.where(parity, (fu + fv) * inv_s2, (fu - fv) * inv_s2)
        ly = np.where(parity, (-fu + fv) * inv_s2, (fu + fv) * inv_s2)
        d = np.sqrt((lx / 0.30) ** 2 + (ly / 0.10) ** 2)
        lug = np.clip((1.0 - d) / 0.25, 0.0, 1.0)
        lug_h = np.sqrt(np.clip(1.0 - np.minimum(d, 1.0) ** 2, 0.0, 1.0)) * (d < 1.0)
        h_map = lug_h * 0.0028

        brushed = BAKE._tileable_fbm(size, base_freq=8, octaves=2, seed=77, stretch=(0.5, 4.0)) - 0.5
        target = np.array(cal, dtype=np.float32).reshape(1, 1, 3)
        base_lin = np.clip(target * (0.86 + lug[:, :, None] * 0.26 + brushed[:, :, None] * 0.04), 0.04, 0.94)
        ao = np.clip(0.76 + lug * 0.24, 0.65, 1.0).astype(np.float32)
        rough_map = np.clip(0.34 - lug * 0.18 + brushed * 0.03, 0.12, 0.52).astype(np.float32)
        metal_map = np.full((size, size), 0.91, dtype=np.float32)
        normal = BAKE._height_to_normal(h_map, 0.28, 0.28, strength=1.0)
        return base_lin, ao, rough_map, metal_map, normal

    return _rv_baked_mat(
        name,
        {"kind": "rv_diamond_v2", "rgb": cal},
        _bake,
        tile=(0.28, 0.28),
        normal_strength=0.92,
        ior=1.50,
    )


def _rv_airstream_alu_mat(name="Airstream Riveted Alclad", seed=303):
    """1024x1024 brushed/polished Alclad aircraft aluminium sheet grid with crisp lap seams & double rivet rows.

    Mapped in cylindrical (panel_u, arch_v) coordinates:
      - U covers 4 circumferential panels (3.40 m -> 0.85 m per panel)
      - V covers the full cross-section arch perimeter (6 longitudinal sheet courses)
    """
    import bake as BAKE
    import numpy as np

    cal = (0.81, 0.83, 0.86)

    def _bake():
        size = 1024
        u = (np.arange(size, dtype=np.float32) + 0.5) / size
        v = (np.arange(size, dtype=np.float32) + 0.5) / size
        U, V = np.meshgrid(u, v)

        n_u = 4  # 4 circumferential sheet bays along U (0.85 m each)
        # Longitudinal sheet course boundaries around the Airstream arch perimeter (V in [0, 1]):
        # belly -> lower skirt -> beltline -> window shoulder -> roof crown -> right shoulder -> right beltline -> belly
        v_seams = np.array([0.0, 0.14, 0.27, 0.43, 0.57, 0.73, 0.86, 1.0], dtype=np.float32)
        iu = np.floor(U * n_u).astype(np.int32) % n_u
        iv = np.clip(np.searchsorted(v_seams, V, side="right") - 1, 0, len(v_seams) - 2).astype(np.int32)

        # Deterministic per-panel subtle polish/tone & roughness variation (authentic riveted Alclad sheet look!)
        ph = BAKE._cell_hash(iu, iv, seed + 11)
        ph2 = BAKE._cell_hash(iu, iv, seed + 29)
        panel_tone = 0.90 + ph * 0.16
        panel_rough = 0.115 + ph2 * 0.085

        # Fine directional brushed aircraft aluminium grain (NO blotches, NO dents!)
        brush_long = BAKE._tileable_fbm(size, base_freq=6, octaves=3, seed=seed + 3, stretch=(0.18, 9.0)) - 0.5
        brush_fine = BAKE._tileable_fbm(size, base_freq=24, octaves=2, seed=seed + 7, stretch=(0.22, 12.0)) - 0.5
        grain = 0.58 * brush_long + 0.42 * brush_fine

        height = grain * 0.00010
        ao = np.ones((size, size), dtype=np.float32)
        tone = panel_tone * (1.0 + grain * 0.042)
        rough_map = panel_rough + grain * 0.036

        # 1) Circumferential lap-seam lines (vertical seams at U = k / n_u, spacing 0.85 m)
        fu = (U * n_u) % 1.0
        du_m = np.minimum(fu, 1.0 - fu) * 0.85
        lap_step_u = np.clip((fu - 0.003) / 0.009, 0.0, 1.0) * 0.0020
        crease_u = np.exp(-0.5 * (du_m / 0.0052) ** 2)
        height = height + lap_step_u - crease_u * 0.0014
        ao = ao * (1.0 - crease_u * 0.54)
        tone = tone * (1.0 - crease_u * 0.34)
        rough_map = rough_map + crease_u * 0.22

        # 2) Longitudinal lap-seam lines (horizontal seams at v_seams, arch perimeter ~5.6 m)
        arch_len = 5.6
        dv_m = np.full_like(V, 10.0)
        v_step = np.zeros_like(V)
        for vs in v_seams[1:-1]:
            d_here = np.abs(V - vs) * arch_len
            dv_m = np.minimum(dv_m, d_here)
            v_step += np.clip((V - vs) / 0.004, 0.0, 1.0) * 0.0016
        crease_v = np.exp(-0.5 * (dv_m / 0.0052) ** 2)
        height = height + (v_step % 0.0016) - crease_v * 0.0012
        ao = ao * (1.0 - crease_v * 0.50)
        tone = tone * (1.0 - crease_v * 0.30)
        rough_map = rough_map + crease_v * 0.20

        # 3) Crisp twin/double rows of bucked dome-head rivets flanking EVERY circumferential & longitudinal seam!
        rivet_pitch = 0.056
        rivet_r = 0.0078
        rivet_off = 0.024

        rivet_dome = np.zeros((size, size), dtype=np.float32)
        rivet_halo = np.zeros((size, size), dtype=np.float32)

        u_m = U * (n_u * 0.85)
        v_m = V * arch_len
        du_signed = ((fu + 0.5) % 1.0 - 0.5) * 0.85
        for side_off, stagger in ((-rivet_off, 0.0), (rivet_off, 0.5)):
            dx = du_signed - side_off
            dy = (((v_m / rivet_pitch + stagger) % 1.0) - 0.5) * rivet_pitch
            dist = np.sqrt(dx * dx + dy * dy)
            dome = np.sqrt(np.clip(1.0 - (dist / rivet_r) ** 2, 0.0, 1.0)) * (dist < rivet_r)
            halo = np.exp(-0.5 * ((dist - rivet_r * 1.15) / (rivet_r * 0.45)) ** 2)
            rivet_dome = np.maximum(rivet_dome, dome)
            rivet_halo = np.maximum(rivet_halo, halo)

        for vs in v_seams[1:-1]:
            dv_signed = (V - vs) * arch_len
            for side_off, stagger in ((-rivet_off, 0.0), (rivet_off, 0.5)):
                dy = dv_signed - side_off
                dx = (((u_m / rivet_pitch + stagger) % 1.0) - 0.5) * rivet_pitch
                clear_u = (du_m > 0.016).astype(np.float32)
                dist = np.sqrt(dx * dx + dy * dy)
                dome = np.sqrt(np.clip(1.0 - (dist / rivet_r) ** 2, 0.0, 1.0)) * (dist < rivet_r) * clear_u
                halo = np.exp(-0.5 * ((dist - rivet_r * 1.15) / (rivet_r * 0.45)) ** 2) * clear_u
                rivet_dome = np.maximum(rivet_dome, dome)
                rivet_halo = np.maximum(rivet_halo, halo)

        height = height + rivet_dome * 0.0032
        ao = np.clip(ao * (1.0 - rivet_halo * 0.46) + rivet_dome * 0.08, 0.36, 1.0)
        tone = tone * (1.0 - rivet_halo * 0.24) + rivet_dome * 0.14
        rough_map = np.clip(rough_map + rivet_halo * 0.14 - rivet_dome * 0.06, 0.08, 0.52)

        target = np.array(cal, dtype=np.float32).reshape(1, 1, 3)
        base_lin = np.clip(target * tone[:, :, None], 0.05, 0.94)
        metal_map = np.clip(0.95 - crease_u * 0.22 - crease_v * 0.20 - rivet_halo * 0.16, 0.62, 0.98).astype(np.float32)
        normal = BAKE._height_to_normal(height, n_u * 0.85, arch_len, strength=1.0)
        return base_lin, ao.astype(np.float32), rough_map.astype(np.float32), metal_map, normal

    return _rv_baked_mat(
        name,
        {"kind": "rv_airstream_alu_v2", "rgb": cal, "seed": int(seed)},
        _bake,
        tile=(1.0, 1.0),
        normal_strength=0.85,
        coat=0.22,
        coat_rough=0.06,
        ior=1.50,
    )


def _apply_gelcoat_uvs(ob, body_mat, x_bounds, z_bounds):
    """Map RV body faces to the non-tiling 2-side gelcoat atlas so roof-edge & window streaks align cleanly."""
    me = ob.data
    try:
        mi = list(me.materials).index(body_mat)
    except ValueError:
        return
    uv_layer = me.uv_layers.active
    if uv_layer is None:
        return
    x0, x1 = x_bounds
    z0, z1 = z_bounds
    dx = max(x1 - x0, 1e-4)
    dz = max(z1 - z0, 1e-4)
    for poly in me.polygons:
        if poly.material_index != mi:
            continue
        n = poly.normal
        if n.y < -0.45:
            # Curb side (-Y) -> upper half v in [0.51, 0.99]
            for li in poly.loop_indices:
                co = me.vertices[me.loops[li].vertex_index].co
                u = max(0.005, min(0.995, (co.x - x0) / dx))
                v = 0.505 + 0.49 * max(0.0, min(1.0, (co.z - z0) / dz))
                uv_layer.data[li].uv = (u, v)
        elif n.y > 0.45:
            # Driver side (+Y) -> lower half v in [0.01, 0.49]
            for li in poly.loop_indices:
                co = me.vertices[me.loops[li].vertex_index].co
                u = max(0.005, min(0.995, (co.x - x0) / dx))
                v = 0.005 + 0.49 * max(0.0, min(1.0, (co.z - z0) / dz))
                uv_layer.data[li].uv = (u, v)
        else:
            # Roof, curved upper shoulders, front/rear caps -> clean smooth mid-panel zone (no spurious streaks)
            for li in poly.loop_indices:
                co = me.vertices[me.loops[li].vertex_index].co
                u = max(0.05, min(0.95, (co.x - x0) / dx))
                v = 0.72 + 0.06 * max(-1.0, min(1.0, co.y / 1.3))
                uv_layer.data[li].uv = (u, v)


def _apply_airstream_uvs(ob, alu_mat, z_belly, crown_h):
    """Assign clean cylindrical (panel_u, arch_v) UVs to Airstream Alclad hull faces."""
    me = ob.data
    try:
        mi = list(me.materials).index(alu_mat)
    except ValueError:
        return
    uv_layer = me.uv_layers.active
    if uv_layer is None:
        return
    z_mid = z_belly + 0.28 * crown_h
    for poly in me.polygons:
        if poly.material_index != mi:
            continue
        # Compute unwrapped v consistently across the polygon (avoid wrap jump across belly)
        for li in poly.loop_indices:
            co = me.vertices[me.loops[li].vertex_index].co
            # 4 panels of 0.85 m = 3.40 m per U cycle; integer panel boundaries align with seam_xs (-2.20, -1.35, ...)
            u = (co.x + 2.20) / (4.0 * 0.85)
            # Continuous arch parameter from left belly (0.0) over crown (0.5) to right belly (1.0)
            dz = (co.z - z_mid) / max(crown_h * 0.72, 1e-4)
            dy = co.y / 1.22
            ang = math.atan2(dz, -dy)  # 0 at left beltline (-Y), pi/2 at crown (+Z), pi at right beltline (+Y)
            # Map [-0.35*pi .. 1.35*pi] smoothly into [0.0 .. 1.0]
            v = (ang + 0.35 * math.pi) / (1.70 * math.pi)
            uv_layer.data[li].uv = (u, v)


def rv_models(P, coll):
    """Class A motorhome, travel trailer and an aluminium caravan, all facing +X with the origin on the ground."""
    import bmesh
    from mathutils import Matrix, Vector

    # ---- Shared GLB-safe RV PBR materials (zero blotchy metal_plate_02 / asphalt_02 tiling!) ----
    dark_int = _rv_smooth_mat("RV Interior Dark", (0.045, 0.048, 0.052), rough=0.88, seed=2)
    cab_wall = _rv_smooth_mat("RV Cabin Interior", (0.20, 0.19, 0.17), rough=0.82, seed=4)
    cab_seat = _rv_smooth_mat("RV Cabin Upholstery", (0.26, 0.22, 0.18), rough=0.78, seed=6)
    blind_m = _rv_smooth_mat("RV Pleated Shade", (0.52, 0.48, 0.41), rough=0.76, seed=8)
    rv_rubber = _rv_smooth_mat("RV EPDM Rubber", (0.040, 0.042, 0.046), rough=0.80, grain=0.015, seed=10)
    rv_frame = _rv_smooth_mat("RV Anodized Frame", (0.072, 0.078, 0.086), rough=0.28, metal=0.78, brushed=True, seed=12)
    # Glossy solar-tinted automotive privacy glass (deep cool tint + metallic solar mirror sheen + clearcoat; zero stipple!)
    rv_glass = _rv_smooth_mat(
        "RV Tinted Glass", (0.042, 0.072, 0.095),
        rough=0.024, metal=0.42, coat=1.0, coat_rough=0.012, ior=1.56, transmission=0.0, alpha=0.84, grain=0.004, seed=14,
    )
    rv_windshield = _rv_smooth_mat(
        "RV Windshield Glass", (0.048, 0.082, 0.108),
        rough=0.020, metal=0.38, coat=1.0, coat_rough=0.010, ior=1.54, transmission=0.0, alpha=0.76, grain=0.004, seed=16,
    )
    head_lens = _rv_smooth_mat(
        "RV Headlight Lens", (0.78, 0.80, 0.82),
        rough=0.035, coat=0.90, coat_rough=0.02, ior=1.52, transmission=0.72, grain=0.004, seed=18,
    )
    amber_lens = _rv_smooth_mat(
        "RV Amber Lens", (0.62, 0.26, 0.03),
        rough=0.08, coat=0.80, coat_rough=0.03, ior=1.50, transmission=0.35, grain=0.006, seed=20,
    )
    tail_lens = _rv_smooth_mat(
        "RV Tail Lens", (0.46, 0.04, 0.03),
        rough=0.08, coat=0.80, coat_rough=0.03, ior=1.50, transmission=0.32, grain=0.006, seed=22,
    )
    chassis_m = _rv_smooth_mat("RV Chassis Steel", (0.070, 0.074, 0.080), rough=0.52, metal=0.72, brushed=True, seed=24)
    alu_trim = _rv_smooth_mat("RV Brushed Trim", (0.76, 0.78, 0.81), rough=0.24, metal=0.90, brushed=True, seed=26)
    chrome_m = _rv_smooth_mat("RV Polished Chrome", (0.86, 0.88, 0.90), rough=0.10, metal=0.96, brushed=False, grain=0.004, seed=28)
    ac_shroud = _rv_smooth_mat("RV Roof Shroud", (0.74, 0.73, 0.70), rough=0.22, coat=0.78, coat_rough=0.04, seed=30)
    alloy_m = _rv_smooth_mat("RV Alloy Rim", (0.72, 0.74, 0.77), rough=0.20, metal=0.92, brushed=True, seed=32)
    diamond_m = _rv_diamond_plate_mat("RV Diamond Plate")
    awning_fab = mat("RV Awning Fabric", (0.58, 0.55, 0.48), rough=0.82, archetype="stucco", weathering=0.20)
    plate_white = _rv_smooth_mat("RV Plate White", (0.76, 0.75, 0.72), rough=0.32, coat=0.45, seed=34)

    def _tube(p, a, b, r, m, seg=10, r2=None, bevel=False):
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

    def _loft(p, rings, m, cap_start=True, cap_end=True, bevel=False):
        vrings = [[p.bm.verts.new(pt) for pt in ring] for ring in rings]
        faces = []
        n = len(vrings[0])
        for k in range(len(vrings) - 1):
            r0, r1 = vrings[k], vrings[k + 1]
            for i in range(n):
                j = (i + 1) % n
                faces.append(p.bm.faces.new((r0[i], r0[j], r1[j], r1[i])))
        if cap_start and n >= 3:
            faces.append(p.bm.faces.new(vrings[0][::-1]))
        if cap_end and n >= 3:
            faces.append(p.bm.faces.new(vrings[-1]))
        bmesh.ops.recalc_face_normals(p.bm, faces=faces)
        p._finish([v for r in vrings for v in r], m, bevel)

    def _curved_glass_pane(p, x0, x1, y_base, z0, z1, side_sign, glass_m, bow=0.011, n_v=5):
        """Smooth subtly crowned glazing sheet (built via _loft so Part.box never intercepts it).

        The gentle convex vertical bow lets the upper half catch bright sky reflections and the lower half
        catch horizon/ground reflections, giving flat coach windows unmistakable glossy glass depth.
        """
        s = side_sign
        mi = p._mi(glass_m)
        rows = []
        for k in range(n_v + 1):
            t = k / float(n_v)
            z = z0 + (z1 - z0) * t
            # Smooth outward crown peaking at mid-height (sin(pi*t))
            dy = bow * math.sin(math.pi * t)
            y = y_base + s * dy
            v0 = p.bm.verts.new((x0, y, z))
            v1 = p.bm.verts.new((x1, y, z))
            rows.append((v0, v1))
        faces = []
        for k in range(n_v):
            a0, a1 = rows[k]
            b0, b1 = rows[k + 1]
            # Face normal pointing strictly outward in direction `s` along Y
            verts_f = (a0, a1, b1, b0) if s < 0 else (a1, a0, b0, b1)
            f = p.bm.faces.new(verts_f)
            f.material_index = mi
            f.smooth = True
            faces.append(f)
        for e in {e for f in faces for e in f.edges}:
            e[p.bw] = 0.0
            e.smooth = True
        p._project_uvs(faces)

    def _wheel(p, cx, cy, r_outer, width, side_sign, rim_m=alloy_m, dual=False, moon_cap=False, seg=20):
        """Profiled rubber tire touching z = 0 with recessed rim, hubcap, and optional dual rear wheel."""
        def _single_tire(y_center, w_t, show_face):
            r_rim = r_outer * 0.57
            r_sh = r_outer * 0.94
            hw = w_t * 0.5
            prof = [
                (r_rim, -hw * 0.88),
                (r_sh, -hw),
                (r_outer, -hw * 0.72),
                (r_outer, hw * 0.72),
                (r_sh, hw),
                (r_rim, hw * 0.88),
            ]
            rings = []
            for rad, dy in prof:
                ring = []
                for i in range(seg):
                    a = 2.0 * math.pi * i / seg
                    ring.append((cx + rad * math.cos(a), y_center + dy, r_outer + rad * math.sin(a)))
                rings.append(ring)
            rings.append(rings[0])
            _loft(p, rings, rv_rubber, cap_start=False, cap_end=False)
            p.cyl((cx, y_center - hw * 0.65, r_outer), r_rim * 1.02, w_t * 0.65, chassis_m, seg=seg, axis="Y", bevel=False)
            if show_face:
                face_y = y_center + side_sign * (hw * 0.72)
                p.cyl((cx, y_center - hw * 0.35 if side_sign > 0 else y_center - hw * 0.65, r_outer),
                      r_rim * 1.01, w_t * 0.50, rim_m, seg=seg, axis="Y", bevel=False)
                lip_rings = []
                for rad, dy in ((r_rim * 0.86, 0.0), (r_rim * 1.02, 0.0), (r_rim * 1.02, side_sign * 0.03),
                                (r_rim * 0.86, side_sign * 0.03)):
                    lip_rings.append([(cx + rad * math.cos(2 * math.pi * i / seg), face_y + dy,
                                       r_outer + rad * math.sin(2 * math.pi * i / seg)) for i in range(seg)])
                lip_rings.append(lip_rings[0])
                _loft(p, lip_rings, rim_m, cap_start=False, cap_end=False)
                if moon_cap:
                    p.sphere((cx, face_y + side_sign * 0.015, r_outer), r_rim * 0.68, chrome_m, sub=2, scale=(1.0, 0.34, 1.0))
                else:
                    p.cyl((cx, face_y - (0.04 if side_sign < 0 else 0.0), r_outer), r_rim * 0.30, 0.055,
                          chrome_m, seg=14, axis="Y", bevel=False)
                    n_lugs = 6
                    for k in range(n_lugs):
                        la = 2.0 * math.pi * k / n_lugs
                        lx = cx + r_rim * 0.54 * math.cos(la)
                        lz = r_outer + r_rim * 0.54 * math.sin(la)
                        p.cyl((lx, face_y - (0.025 if side_sign < 0 else 0.0), lz), 0.016, 0.03,
                              chrome_m, seg=6, axis="Y", bevel=False)

        if dual:
            _single_tire(cy - side_sign * (width * 1.15), width, False)
            _single_tire(cy, width, True)
        else:
            _single_tire(cy, width, True)

    def _side_window(p, x0, x1, y_wall, z0, z1, side_sign, divider=True, trim_m=rv_frame):
        """Framed RV coach window with molded EPDM rubber surround, anodized sash, pleated shade interior & reflective glass."""
        s = side_sign
        rt = 0.042  # distinct molded black EPDM rubber weatherstrip gasket width
        ft = 0.015  # slim inner anodized aluminum sash frame width
        # 1) Outer molded EPDM rubber weatherstrip surround (beveled so it catches crisp dark rim against gelcoat)
        yr0, yr1 = min(y_wall - s * 0.004, y_wall + s * 0.030), max(y_wall - s * 0.004, y_wall + s * 0.030)
        p.box((x0 - rt, yr0, z0 - rt), (x1 + rt, yr1, z0), rv_rubber, bevel=True)
        p.box((x0 - rt, yr0, z1), (x1 + rt, yr1, z1 + rt), rv_rubber, bevel=True)
        p.box((x0 - rt, yr0, z0), (x0, yr1, z1), rv_rubber, bevel=True)
        p.box((x1, yr0, z0), (x1 + rt, yr1, z1), rv_rubber, bevel=True)
        # 2) Inner anodized sash frame sitting slightly proud of the glass edge
        yf0, yf1 = min(y_wall + s * 0.006, y_wall + s * 0.034), max(y_wall + s * 0.006, y_wall + s * 0.034)
        p.box((x0, yf0, z0), (x1, yf1, z0 + ft), trim_m, bevel=False)
        p.box((x0, yf0, z1 - ft), (x1, yf1, z1), trim_m, bevel=False)
        p.box((x0, yf0, z0 + ft), (x0 + ft, yf1, z1 - ft), trim_m, bevel=False)
        p.box((x1 - ft, yf0, z0 + ft), (x1, yf1, z1 - ft), trim_m, bevel=False)
        # 3) Recessed dim cabin backing + pleated RV day/night blind valance at top 28% (visible faintly through tinted glass)
        yb0, yb1 = min(y_wall - s * 0.004, y_wall + s * 0.007), max(y_wall - s * 0.004, y_wall + s * 0.007)
        p.box((x0 + ft, yb0, z0 + ft), (x1 - ft, yb1, z1 - ft), cab_wall, bevel=False)
        z_blind = z1 - ft - (z1 - z0 - 2 * ft) * 0.28
        p.box((x0 + ft + 0.01, min(y_wall + s * 0.008, y_wall + s * 0.013), z_blind),
              (x1 - ft - 0.01, max(y_wall + s * 0.008, y_wall + s * 0.013), z1 - ft - 0.005), blind_m, bevel=False)
        # Subtle lower interior shadow band (seatback / dinette silhouette inside cabin)
        z_seat = z0 + ft + (z1 - z0 - 2 * ft) * 0.24
        p.box((x0 + ft + 0.04, min(y_wall + s * 0.008, y_wall + s * 0.012), z0 + ft),
              (x1 - ft - 0.04, max(y_wall + s * 0.008, y_wall + s * 0.012), z_seat), dark_int, bevel=False)
        # 4) Smooth subtly bowed tinted reflective glass pane (never intercepted by Part.box)
        _curved_glass_pane(p, x0 + ft, x1 - ft, y_wall + s * 0.019, z0 + ft, z1 - ft, s, rv_glass, bow=0.010, n_v=5)
        # 5) Sliding sash center mullion & subtle top drip-cap lip
        if divider and (x1 - x0) > 0.72:
            xm = 0.5 * (x0 + x1)
            p.box((xm - 0.015, min(y_wall + s * 0.014, y_wall + s * 0.036), z0 + ft),
                  (xm + 0.015, max(y_wall + s * 0.014, y_wall + s * 0.036), z1 - ft), trim_m, bevel=False)
        # Slim aluminum rain drip-rail lip along top of window
        p.box((x0 - rt, min(y_wall + s * 0.024, y_wall + s * 0.038), z1 + rt - 0.005),
              (x1 + rt, max(y_wall + s * 0.024, y_wall + s * 0.038), z1 + rt + 0.010), alu_trim, bevel=False)

    def _roof_ac_shroud(p, cx, cy, z_roof, length=1.18, width=0.76, height=0.30):
        """Aerodynamic low-profile RV rooftop AC shroud with base gasket and side intake grilles."""
        hl, hw = length * 0.5, width * 0.5
        p.box((cx - hl * 0.94, cy - hw * 0.94, z_roof - 0.01),
              (cx + hl * 0.94, cy + hw * 0.94, z_roof + 0.035), rv_rubber, bevel=False)
        r0 = [(cx - hl, cy - hw, z_roof + 0.03), (cx + hl, cy - hw, z_roof + 0.03),
              (cx + hl, cy + hw, z_roof + 0.03), (cx - hl, cy + hw, z_roof + 0.03)]
        r1 = [(cx - hl * 0.96, cy - hw * 0.95, z_roof + height * 0.65),
              (cx + hl * 0.88, cy - hw * 0.92, z_roof + height * 0.48),
              (cx + hl * 0.88, cy + hw * 0.92, z_roof + height * 0.48),
              (cx - hl * 0.96, cy + hw * 0.95, z_roof + height * 0.65)]
        r2 = [(cx - hl * 0.80, cy - hw * 0.76, z_roof + height),
              (cx + hl * 0.52, cy - hw * 0.74, z_roof + height * 0.86),
              (cx + hl * 0.52, cy + hw * 0.74, z_roof + height * 0.86),
              (cx - hl * 0.80, cy + hw * 0.76, z_roof + height)]
        _loft(p, [r0, r1, r2], ac_shroud, cap_start=True, cap_end=True)
        for sy in (-1, 1):
            p.box((cx - hl * 0.55, cy + sy * hw * 0.95 - 0.012, z_roof + 0.06),
                  (cx + hl * 0.25, cy + sy * hw * 0.95 + 0.012, z_roof + height * 0.56), dark_int, bevel=False)
        p.box((cx - hl - 0.01, cy - hw * 0.68, z_roof + 0.06),
              (cx - hl + 0.02, cy + hw * 0.68, z_roof + height * 0.60), rv_frame, bevel=False)

    def _roof_vent(p, cx, cy, z_roof):
        p.box((cx - 0.22, cy - 0.22, z_roof - 0.01), (cx + 0.22, cy + 0.22, z_roof + 0.07), alu_trim, bevel=False)
        r0 = [(cx - 0.24, cy - 0.24, z_roof + 0.07), (cx + 0.24, cy - 0.24, z_roof + 0.07),
              (cx + 0.24, cy + 0.24, z_roof + 0.07), (cx - 0.24, cy + 0.24, z_roof + 0.07)]
        r1 = [(cx - 0.21, cy - 0.20, z_roof + 0.19), (cx + 0.16, cy - 0.20, z_roof + 0.11),
              (cx + 0.16, cy + 0.20, z_roof + 0.11), (cx - 0.21, cy + 0.20, z_roof + 0.19)]
        _loft(p, [r0, r1], ac_shroud, cap_start=True, cap_end=True)

    def _wheel_arch_flare(p, cx, y_wall, z_bot, r_arch, side_sign, m, n=14, half_span_extra=0.0):
        """Curved wheel-arch flare framing a wheel cutout along Y = y_wall."""
        s = side_sign
        thick = 0.045
        outer_r = r_arch + 0.075
        pts = []
        for i in range(n + 1):
            a = math.pi - math.pi * i / n
            dx = r_arch * math.cos(a)
            dx += half_span_extra if dx > 0 else (-half_span_extra if dx < 0 else 0.0)
            pts.append((cx + dx, z_bot + r_arch * math.sin(a)))
        out_pts = []
        for i in range(n + 1):
            a = math.pi - math.pi * i / n
            dx = outer_r * math.cos(a)
            dx += half_span_extra if dx > 0 else (-half_span_extra if dx < 0 else 0.0)
            out_pts.append((cx + dx, z_bot + outer_r * math.sin(a)))
        y0 = y_wall - s * 0.01
        y1 = y_wall + s * thick
        for i in range(n):
            ring0 = [(pts[i][0], y0, pts[i][1]), (out_pts[i][0], y0, out_pts[i][1]),
                     (out_pts[i][0], y1, out_pts[i][1]), (pts[i][0], y1, pts[i][1])]
            ring1 = [(pts[i + 1][0], y0, pts[i + 1][1]), (out_pts[i + 1][0], y0, out_pts[i + 1][1]),
                     (out_pts[i + 1][0], y1, out_pts[i + 1][1]), (pts[i + 1][0], y1, pts[i + 1][1])]
            _loft(p, [ring0, ring1], m, cap_start=(i == 0), cap_end=(i == n - 1))

    out = []

    # ---- 1 & 2: Class A Motorhomes (R48) ---------------------------------------------------------------------------
    mh_curb_wins = [(1.25, 2.60, 1.66, 2.52), (-0.78, 0.62, 1.66, 2.52), (-4.22, -2.72, 1.72, 2.48), (4.18, 4.70, 1.66, 2.38)]
    mh_driver_wins = [(4.02, 4.86, 1.56, 2.60), (0.25, 2.05, 1.66, 2.52), (-1.52, -0.32, 1.72, 2.46), (-4.45, -2.95, 1.72, 2.48)]
    specs = (
        ("Motorhome Sand", (0.69, 0.63, 0.52), (0.36, 0.13, 0.09), (0.22, 0.18, 0.14), 111),
        ("Motorhome White", (0.74, 0.73, 0.70), (0.12, 0.22, 0.36), (0.28, 0.32, 0.37), 222),
    )
    for name, rgb, stripe_rgb, accent_rgb, m_seed in specs:
        body = _rv_gelcoat_atlas_mat(
            f"{name} Body", rgb, (-5.50, 5.60), (0.44, 3.31), mh_curb_wins, mh_driver_wins, drip_z=3.06, seed=m_seed
        )
        stripe = _rv_smooth_mat(f"{name} Stripe", stripe_rgb, rough=0.18, metal=0.05, coat=0.88, coat_rough=0.035, seed=m_seed + 1)
        accent = _rv_smooth_mat(f"{name} Accent", accent_rgb, rough=0.20, metal=0.08, coat=0.82, coat_rough=0.04, seed=m_seed + 2)
        p = Part()

        fx, rx, wr = 3.35, -2.95, 0.48
        p.box((-5.42, -0.58, 0.38), (5.05, 0.58, 1.10), chassis_m, bevel=False)
        p.box((fx - 0.62, -0.88, 0.44), (fx + 0.62, 0.88, 1.07), dark_int, bevel=False)
        p.box((fx - 0.62, -1.24, 1.02), (fx + 0.62, 1.24, 1.07), dark_int, bevel=False)
        p.box((rx - 0.64, -0.62, 0.44), (rx + 0.64, 0.62, 1.07), dark_int, bevel=False)
        p.box((rx - 0.64, -1.24, 1.02), (rx + 0.64, 1.24, 1.07), dark_int, bevel=False)
        for x0, x1 in ((-5.50, rx - 0.58), (rx + 0.58, fx - 0.56), (fx + 0.56, 4.95)):
            p.box((x0, -1.27, 0.44), (x1, 1.27, 1.06), body, bevel=False)
        coach_prof = [
            (-1.27, 1.06), (-1.27, 3.06), (-1.23, 3.19), (-1.12, 3.28), (-0.95, 3.31),
            (0.95, 3.31), (1.12, 3.28), (1.23, 3.19), (1.27, 3.06), (1.27, 1.06),
        ]
        _loft(p, [[(x, y, z) for y, z in coach_prof] for x in (-5.50, 4.95)], body, cap_start=True, cap_end=True)

        # Slim anodized aluminum roof-edge drip rail molding (anchors soft roof-edge streaks)
        for side in (-1, 1):
            _tube(p, (-5.48, side * 1.276, 3.06), (4.94, side * 1.276, 3.06), 0.011, alu_trim, seg=6)

        for side in (-1, 1):
            _wheel_arch_flare(p, fx, side * 1.26, 0.46, 0.56, side, rv_rubber)
            _wheel_arch_flare(p, rx, side * 1.26, 0.46, 0.58, side, rv_rubber)

        for side in (-1, 1):
            _wheel(p, fx, side * 1.06, wr, 0.25, side, rim_m=chrome_m, dual=False)
            _wheel(p, rx, side * 1.09, wr, 0.22, side, rim_m=chrome_m, dual=True)

        # ---- Sculpted front fiberglass cap with REAL RECESSED WINDSHIELD (x = 4.95..5.62) ----
        lower_stations = (
            (4.95, 1.27, 0.44, 1.44),
            (5.38, 1.24, 0.46, 1.43),
            (5.58, 1.15, 0.52, 1.40),
        )
        nose_rings = [
            [(x, -hw, z0), (x, -hw, z1), (x, hw, z1), (x, hw, z0)]
            for x, hw, z0, z1 in lower_stations
        ]
        _loft(p, nose_rings, body, cap_start=True, cap_end=True)

        # Recessed cab interior behind the windshield (softly readable upholstery/dashboard through reflective tinted glass!)
        p.box((4.52, -1.16, 1.42), (4.98, 1.16, 2.86), cab_wall, bevel=False)
        p.box((4.54, -1.14, 2.74), (5.08, 1.14, 2.86), blind_m, bevel=False)  # cab headliner / sun visor shelf
        p.box((4.94, -1.12, 1.32), (5.42, 1.12, 1.46), rv_frame, bevel=False)  # dashboard top
        for sy in (-0.54, 0.54):
            p.box((4.62, sy - 0.24, 1.46), (4.86, sy + 0.24, 2.18), cab_seat, bevel=True)  # captain chairs
            p.box((4.65, sy - 0.14, 2.18), (4.82, sy + 0.14, 2.38), cab_seat, bevel=True)  # headrests
        p.cyl((5.08, 0.54, 1.72), 0.21, 0.03, rv_rubber, seg=16, axis="X", bevel=False)

        # Sculpted raked A-pillars + crisp molded black EPDM rubber windshield side gaskets
        for side in (-1, 1):
            y_in, y_out = side * 1.12, side * 1.27
            y0, y1 = min(y_in, y_out), max(y_in, y_out)
            p.prism([(4.95, 1.42), (5.54, 1.42), (5.16, 2.88), (4.95, 2.88)], y0, y1, body, bevel=False)
            gy0, gy1 = (y_in, y_in + 0.048) if side < 0 else (y_in - 0.048, y_in)
            p.prism([(5.44, 1.42), (5.54, 1.42), (5.16, 2.86), (5.06, 2.86)], gy0, gy1, rv_rubber, bevel=False)

        # Smoothly curved recessed wraparound panoramic windshield glass (single smooth curved surface for crisp reflections!)
        n_ws_y, n_ws_z = 12, 6
        mi_ws = p._mi(rv_windshield)
        ws_grid = []
        for kz in range(n_ws_z + 1):
            tz = kz / float(n_ws_z)
            z = 1.44 + (2.85 - 1.44) * tz
            x_base_z = 5.44 + (5.07 - 5.44) * tz + 0.015 * math.sin(math.pi * tz)
            row = []
            for ky in range(n_ws_y + 1):
                ty = -1.0 + 2.0 * ky / float(n_ws_y)
                y = 1.13 * ty
                bow_y = 0.072 * (1.0 - ty * ty)
                row.append(p.bm.verts.new((x_base_z + bow_y, y, z)))
            ws_grid.append(row)
        ws_faces = []
        for kz in range(n_ws_z):
            for ky in range(n_ws_y):
                # Normal faces outward (+X)
                f = p.bm.faces.new((ws_grid[kz][ky], ws_grid[kz][ky + 1], ws_grid[kz + 1][ky + 1], ws_grid[kz + 1][ky]))
                f.material_index = mi_ws
                f.smooth = True
                ws_faces.append(f)
        for e in {e for f in ws_faces for e in f.edges}:
            e[p.bw] = 0.0
            e.smooth = True
        p._project_uvs(ws_faces)

        # Molded black EPDM rubber lower/upper windshield gaskets & center divider mullion
        p.prism([(5.42, 1.40), (5.56, 1.40), (5.53, 1.48), (5.39, 1.48)], -1.14, 1.14, rv_rubber, bevel=False)
        p.prism([(5.04, 2.81), (5.18, 2.81), (5.16, 2.89), (5.02, 2.89)], -1.14, 1.14, rv_rubber, bevel=False)
        p.prism([(5.49, 1.44), (5.535, 1.44), (5.165, 2.85), (5.12, 2.85)], -0.022, 0.022, rv_rubber, bevel=False)
        for sy in (-0.52, 0.52):
            _tube(p, (5.55, sy - 0.10, 1.43), (5.51, sy + 0.34, 1.56), 0.011, rv_frame, seg=6)
            _tube(p, (5.51, sy + 0.02, 1.52), (5.49, sy + 0.42, 1.62), 0.008, rv_rubber, seg=6)

        # Upper aerodynamic fiberglass brow cap over windshield (z = 2.86..3.31)
        brow_rings = [
            [(4.95, -1.27, 2.86), (4.95, -1.23, 3.19), (4.95, -1.06, 3.30), (4.95, 1.06, 3.30), (4.95, 1.23, 3.19), (4.95, 1.27, 2.86)],
            [(5.17, -1.20, 2.86), (5.13, -1.14, 3.14), (5.06, -0.96, 3.24), (5.06, 0.96, 3.24), (5.13, 1.14, 3.14), (5.17, 1.20, 2.86)],
        ]
        _loft(p, brow_rings, body, cap_start=True, cap_end=True)
        for ly in (-0.92, -0.22, 0.0, 0.22, 0.92):
            p.box((5.10, ly - 0.045, 3.14), (5.16, ly + 0.045, 3.18), amber_lens, bevel=False)

        # Front radiator grille, bumper, headlights & bus-style mirrors
        p.box((5.54, -0.66, 0.72), (5.60, 0.66, 1.14), dark_int, bevel=False)
        for gz in (0.77, 0.85, 0.93, 1.01, 1.09):
            p.box((5.58, -0.64, gz), (5.62, 0.64, gz + 0.024), chrome_m, bevel=False)
        p.box((5.50, -1.24, 0.42), (5.71, 1.24, 0.64), rv_rubber, bevel=True)
        p.box((5.68, -0.82, 0.46), (5.725, 0.82, 0.59), chrome_m, bevel=False)
        p.box((5.71, -0.16, 0.45), (5.735, 0.16, 0.60), plate_white, bevel=False)
        for side in (-1, 1):
            hy0, hy1 = (0.76, 1.09) if side > 0 else (-1.09, -0.76)
            p.box((5.52, hy0, 0.84), (5.58, hy1, 1.06), rv_frame, bevel=False)
            p.box((5.55, hy0 + 0.02, 0.86), (5.59, hy1 - 0.02, 1.04), chrome_m, bevel=False)
            p.box((5.58, hy0 + 0.02, 0.86), (5.61, hy1 - 0.02, 1.04), head_lens, bevel=False)
            ty0, ty1 = (1.09, 1.17) if side > 0 else (-1.17, -1.09)
            p.box((5.51, ty0, 0.85), (5.58, ty1, 1.05), amber_lens, bevel=False)
        for side in (-1, 1):
            _tube(p, (5.18, side * 1.25, 2.54), (5.56, side * 1.44, 2.46), 0.014, rv_frame, seg=8)
            _tube(p, (5.26, side * 1.25, 2.02), (5.56, side * 1.44, 2.06), 0.014, rv_frame, seg=8)
            p.box((5.52, side * 1.44 - 0.05, 2.02), (5.62, side * 1.44 + 0.05, 2.48), rv_rubber, bevel=True)
            p.box((5.505, side * 1.44 - 0.04, 2.05), (5.525, side * 1.44 + 0.04, 2.45), chrome_m, bevel=False)

        # ---- Entry door + folding steps (-Y curb side, x = 4.08..4.80) ----
        p.box((4.05, -1.288, 0.48), (4.83, -1.26, 2.52), rv_rubber, bevel=False)
        p.box((4.09, -1.296, 0.51), (4.79, -1.26, 2.48), body, bevel=False)
        _side_window(p, 4.18, 4.70, -1.296, 1.66, 2.38, -1, divider=False)
        p.box((4.14, -1.320, 1.24), (4.24, -1.294, 1.38), rv_frame, bevel=False)
        _tube(p, (3.98, -1.27, 1.18), (3.98, -1.33, 1.22), 0.012, chrome_m, seg=6)
        _tube(p, (3.98, -1.27, 1.66), (3.98, -1.33, 1.62), 0.012, chrome_m, seg=6)
        _tube(p, (3.98, -1.33, 1.22), (3.98, -1.33, 1.62), 0.015, alu_trim, seg=8)
        p.box((4.12, -1.44, 0.30), (4.76, -1.24, 0.34), alu_trim, bevel=False)
        p.box((4.12, -1.58, 0.14), (4.76, -1.36, 0.18), alu_trim, bevel=False)
        for sx in (4.14, 4.74):
            _tube(p, (sx, -1.24, 0.44), (sx, -1.54, 0.16), 0.014, chassis_m, seg=6)

        # ---- Slide-out rooms with perimeter seal seams & slide-topper awnings ----
        p.box((-4.58, -1.305, 1.24), (-2.30, -1.26, 2.94), rv_rubber, bevel=False)
        p.box((-4.54, -1.318, 1.28), (-2.34, -1.26, 2.90), body, bevel=False)
        p.box((-4.54, -1.324, 1.28), (-2.34, -1.316, 1.40), stripe, bevel=False)
        p.box((-4.54, -1.324, 1.44), (-2.34, -1.316, 1.52), accent, bevel=False)
        p.box((-4.54, -1.324, 2.68), (-2.34, -1.316, 2.80), stripe, bevel=False)
        p.box((-4.60, -1.36, 2.92), (-2.28, -1.26, 3.01), alu_trim, bevel=False)
        p.box((-1.85, 1.26, 1.18), (2.42, 1.305, 2.96), rv_rubber, bevel=False)
        p.box((-1.81, 1.26, 1.22), (2.38, 1.318, 2.92), body, bevel=False)
        p.box((-1.81, 1.316, 1.22), (2.38, 1.324, 1.40), stripe, bevel=False)
        p.box((-1.81, 1.316, 1.44), (2.38, 1.324, 1.52), accent, bevel=False)
        p.box((-1.81, 1.316, 2.68), (2.38, 1.324, 2.80), stripe, bevel=False)
        p.box((-1.87, 1.26, 2.94), (2.44, 1.36, 3.03), alu_trim, bevel=False)

        # ---- Individual framed coach windows ----
        _side_window(p, 1.25, 2.60, -1.272, 1.66, 2.52, -1)
        _side_window(p, -0.78, 0.62, -1.272, 1.66, 2.52, -1)
        _side_window(p, -4.22, -2.72, -1.318, 1.72, 2.48, -1)
        _side_window(p, 4.02, 4.86, 1.272, 1.56, 2.60, 1, divider=False)
        _side_window(p, 0.25, 2.05, 1.318, 1.66, 2.52, 1)
        _side_window(p, -1.52, -0.32, 1.318, 1.72, 2.46, 1)
        _side_window(p, -4.45, -2.95, 1.272, 1.72, 2.48, 1)

        # ---- Coach livery stripes & basement bay seams ----
        for side in (-1, 1):
            wy = side * 1.276
            x_end = 3.94 if side < 0 else 4.92
            for z0, h_b, m_b in ((1.18, 0.22, stripe), (1.44, 0.08, accent), (2.68, 0.12, stripe)):
                p.box((-5.46, wy - 0.008, z0), (x_end, wy + 0.008, z0 + h_b), m_b, bevel=False)
            for bx in (-2.20, -1.00, 0.20, 1.40, 2.62):
                p.box((bx - 0.011, wy - 0.007, 0.48), (bx + 0.011, wy + 0.007, 1.14), rv_rubber, bevel=False)
            p.box((-2.20, wy - 0.007, 1.13), (2.62, wy + 0.007, 1.155), rv_rubber, bevel=False)
            for cx_b in (-1.60, -0.40, 0.80, 2.00):
                p.box((cx_b - 0.06, wy - 0.014, 0.56), (cx_b + 0.06, wy + 0.014, 0.62), chrome_m, bevel=False)

        # ---- Patio awning rail & rolled awning (-Y curb side) ----
        p.box((-2.15, -1.29, 3.06), (3.85, -1.25, 3.13), alu_trim, bevel=False)
        p.cyl((-2.10, -1.34, 3.07), 0.058, 5.90, awning_fab, seg=14, axis="X", bevel=False)
        for ax in (-2.10, 3.80):
            p.cyl((ax - 0.03, -1.34, 3.07), 0.066, 0.06, rv_frame, seg=12, axis="X", bevel=False)
            p.box((ax - 0.03, -1.32, 1.38), (ax + 0.03, -1.27, 3.05), alu_trim, bevel=False)
            p.box((ax - 0.045, -1.33, 1.34), (ax + 0.045, -1.26, 1.44), rv_frame, bevel=False)

        # ---- Rear bumper, taillights, license recess & aluminum roof access ladder ----
        p.box((-5.66, -1.24, 0.42), (-5.48, 1.24, 0.62), rv_rubber, bevel=True)
        for side in (-1, 1):
            p.box((-5.53, side * 1.04 - 0.10, 0.88), (-5.49, side * 1.04 + 0.10, 1.28), tail_lens, bevel=False)
            p.box((-5.53, side * 1.04 - 0.10, 1.28), (-5.49, side * 1.04 + 0.10, 1.42), amber_lens, bevel=False)
        p.box((-5.53, -0.22, 3.12), (-5.49, 0.22, 3.18), tail_lens, bevel=False)
        p.box((-5.52, -0.17, 0.92), (-5.49, 0.17, 1.12), plate_white, bevel=False)
        for ly in (0.46, 0.86):
            _tube(p, (-5.63, ly, 0.68), (-5.63, ly, 3.38), 0.017, alu_trim, seg=8)
            _tube(p, (-5.63, ly, 3.38), (-5.35, ly, 3.38), 0.017, alu_trim, seg=8)
            _tube(p, (-5.35, ly, 3.38), (-5.35, ly, 3.30), 0.017, alu_trim, seg=8)
            for sz in (0.85, 1.85, 2.85):
                _tube(p, (-5.50, ly, sz), (-5.63, ly, sz), 0.013, rv_frame, seg=6)
        for rz in (0.82, 1.14, 1.46, 1.78, 2.10, 2.42, 2.74, 3.06):
            _tube(p, (-5.63, 0.46, rz), (-5.63, 0.86, rz), 0.013, alu_trim, seg=8)

        _roof_ac_shroud(p, -1.85, 0.0, 3.31)
        _roof_ac_shroud(p, 1.65, 0.0, 3.31)
        _roof_vent(p, -4.05, 0.0, 3.31)
        _roof_vent(p, -0.10, 0.25, 3.31)
        p.cyl((-3.10, -0.70, 3.30), 0.04, 0.20, rv_frame, seg=10, bevel=False)
        p.sphere((3.30, 0.0, 3.31), 0.28, ac_shroud, sub=2, scale=(1.0, 1.0, 0.68))

        ob = p.obj(f"RV {name}", coll, bevel=0.01, segments=2)
        _apply_gelcoat_uvs(ob, body, (-5.50, 5.60), (0.44, 3.31))
        out.append(ob)

    # ---- 3: Travel Trailer (R49) -----------------------------------------------------------------------------------
    p = Part()
    tt_curb_wins = [(-2.85, -1.45, 1.46, 2.26), (-0.70, 0.58, 1.56, 2.24), (1.30, 1.76, 1.66, 2.30)]
    tt_driver_wins = [(-2.85, -1.15, 1.46, 2.26), (1.10, 2.38, 1.56, 2.24)]
    t_body = _rv_gelcoat_atlas_mat(
        "Trailer Cream", (0.72, 0.70, 0.64), (-3.72, 3.38), (0.56, 3.06), tt_curb_wins, tt_driver_wins, drip_z=2.92, seed=333
    )
    t_teal = _rv_smooth_mat("Trailer Teal", (0.11, 0.28, 0.30), rough=0.18, metal=0.05, coat=0.86, coat_rough=0.035, seed=334)
    t_accent = _rv_smooth_mat("Trailer Accent Slate", (0.16, 0.19, 0.22), rough=0.20, metal=0.08, coat=0.80, coat_rough=0.04, seed=335)
    lp_white = _rv_smooth_mat("Trailer Propane White", (0.74, 0.73, 0.70), rough=0.24, metal=0.05, coat=0.72, coat_rough=0.05, seed=336)

    tt_prof = [
        (-3.68, 0.62), (-3.72, 0.90), (-3.72, 2.74), (-3.65, 2.92), (-3.48, 3.01),
        (0.0, 3.06), (2.40, 3.02), (2.66, 2.98), (2.88, 2.90), (3.06, 2.74),
        (3.19, 2.52), (3.28, 2.24), (3.34, 1.90), (3.37, 1.54), (3.38, 1.24),
        (3.26, 0.56), (-3.56, 0.56),
    ]
    _loft(p, [[(x, y, z) for x, z in tt_prof] for y in (-1.20, 1.20)], t_body, cap_start=True, cap_end=True)

    for side in (-1, 1):
        ey = side * 1.208
        for i in range(len(tt_prof) - 2):
            a, b = tt_prof[i], tt_prof[i + 1]
            _tube(p, (a[0], ey, a[1]), (b[0], ey, b[1]), 0.016, alu_trim, seg=6)
    sg_pts = [(3.28, 0.56), (3.40, 1.24), (3.37, 1.38), (3.22, 1.38), (3.16, 0.56)]
    p.prism(sg_pts, -1.19, 1.19, diamond_m, bevel=False)

    for sy in (-0.72, 0.72):
        p.box((-3.55, sy - 0.045, 0.44), (3.15, sy + 0.045, 0.56), chassis_m, bevel=False)
    for cx_j in (-3.25, 2.75):
        for sy in (-0.82, 0.82):
            p.box((cx_j - 0.14, sy - 0.06, 0.34), (cx_j + 0.14, sy + 0.06, 0.46), chassis_m, bevel=False)

    for side in (-1, 1):
        wy = side * 1.20
        p.box((-1.26, min(side * 0.90, side * 0.72), 0.54),
              (0.50, max(side * 0.90, side * 0.72), 0.98), dark_int, bevel=False)
        _wheel_arch_flare(p, -0.38, wy, 0.54, 0.44, side, rv_rubber, n=14, half_span_extra=0.44)
        _wheel(p, -0.82, side * 1.07, 0.36, 0.21, side, rim_m=alloy_m)
        _wheel(p, 0.06, side * 1.07, 0.36, 0.21, side, rim_m=alloy_m)

    # Entry door with window, rubber perimeter frame, latch, assist handle & 2-step stairs
    p.box((1.15, -1.224, 0.60), (1.91, -1.19, 2.48), plate_white, bevel=False)
    p.box((1.19, -1.230, 0.63), (1.87, -1.19, 2.44), t_body, bevel=False)
    _side_window(p, 1.30, 1.76, -1.230, 1.66, 2.30, -1, divider=False)
    p.box((1.24, -1.258, 1.28), (1.33, -1.226, 1.40), rv_frame, bevel=False)
    _tube(p, (1.07, -1.20, 1.26), (1.07, -1.26, 1.30), 0.011, chrome_m, seg=6)
    _tube(p, (1.07, -1.20, 1.72), (1.07, -1.26, 1.68), 0.011, chrome_m, seg=6)
    _tube(p, (1.07, -1.26, 1.30), (1.07, -1.26, 1.68), 0.014, rv_rubber, seg=8)
    p.box((1.22, -1.42, 0.36), (1.84, -1.20, 0.40), chassis_m, bevel=False)
    p.box((1.22, -1.58, 0.17), (1.84, -1.36, 0.21), chassis_m, bevel=False)
    for sx in (1.24, 1.82):
        _tube(p, (sx, -1.20, 0.54), (sx, -1.55, 0.19), 0.013, chassis_m, seg=6)
    p.box((2.12, -1.216, 0.68), (2.86, -1.19, 1.22), rv_rubber, bevel=False)
    p.box((2.15, -1.223, 0.71), (2.83, -1.19, 1.19), t_body, bevel=False)
    p.box((2.45, -1.236, 0.76), (2.54, -1.220, 0.81), chrome_m, bevel=False)

    _side_window(p, -2.85, -1.45, -1.204, 1.46, 2.26, -1)
    _side_window(p, -0.70, 0.58, -1.204, 1.56, 2.24, -1)
    _side_window(p, -2.85, -1.15, 1.204, 1.46, 2.26, 1)
    _side_window(p, 1.10, 2.38, 1.204, 1.56, 2.24, 1)
    # Rear picture window with EPDM rubber surround, interior blind & reflective glass
    p.box((-3.755, -0.84, 1.48), (-3.71, 0.84, 2.36), rv_rubber, bevel=True)
    p.box((-3.735, -0.78, 1.54), (-3.71, 0.78, 2.30), cab_wall, bevel=False)
    p.box((-3.740, -0.76, 2.08), (-3.730, 0.76, 2.29), blind_m, bevel=False)
    mi_rg = p._mi(rv_glass)
    rg_rows = []
    for k in range(6):
        tk = k / 5.0
        zz = 1.54 + (2.30 - 1.54) * tk
        xx = -3.748 - 0.010 * math.sin(math.pi * tk)
        rg_rows.append((p.bm.verts.new((xx, -0.78, zz)), p.bm.verts.new((xx, 0.78, zz))))
    rg_faces = []
    for k in range(5):
        f = p.bm.faces.new((rg_rows[k][1], rg_rows[k][0], rg_rows[k + 1][0], rg_rows[k + 1][1]))
        f.material_index = mi_rg
        f.smooth = True
        rg_faces.append(f)
    for e in {e for f in rg_faces for e in f.edges}:
        e[p.bw] = 0.0
        e.smooth = True
    p._project_uvs(rg_faces)

    for side in (-1, 1):
        wy = side * 1.206
        segs = ((-3.66, 1.06), (1.96, 3.16)) if side < 0 else ((-3.66, 3.16),)
        for xa, xb in segs:
            p.box((xa, wy - 0.006, 1.16), (xb, wy + 0.006, 1.36), t_teal, bevel=False)
            p.box((xa, wy - 0.006, 1.38), (xb, wy + 0.006, 1.44), t_accent, bevel=False)
            p.box((xa, wy - 0.006, 2.52), (xb, wy + 0.006, 2.60), t_teal, bevel=False)

    p.cyl((-2.50, -1.25, 2.82), 0.052, 4.75, awning_fab, seg=14, axis="X", bevel=False)
    for ax in (-2.50, 2.25):
        p.cyl((ax - 0.025, -1.25, 2.82), 0.058, 0.05, rv_frame, seg=10, axis="X", bevel=False)
        p.box((ax - 0.025, -1.24, 1.34), (ax + 0.025, -1.20, 2.80), alu_trim, bevel=False)

    for side in (-1, 1):
        _tube(p, (3.00, side * 0.72, 0.49), (4.86, side * 0.03, 0.49), 0.048, chassis_m, seg=8)
    p.box((3.42, -0.44, 0.51), (4.24, 0.44, 0.56), chassis_m, bevel=False)
    p.box((4.78, -0.075, 0.44), (5.00, 0.075, 0.56), chassis_m, bevel=True)
    p.cyl((4.94, 0.0, 0.42), 0.055, 0.14, chassis_m, seg=12, bevel=False)
    for side in (-1, 1):
        _tube(p, (4.76, side * 0.06, 0.46), (4.88, side * 0.09, 0.34), 0.010, chrome_m, seg=6)
    p.box((4.48, -0.075, 0.0), (4.64, 0.075, 0.025), chassis_m, bevel=False)
    p.cyl((4.56, 0.0, 0.02), 0.024, 0.48, chrome_m, seg=12, bevel=False)
    p.cyl((4.56, 0.0, 0.48), 0.036, 0.54, chassis_m, seg=12, bevel=False)
    p.box((4.51, -0.05, 0.99), (4.62, 0.05, 1.07), chassis_m, bevel=False)
    _tube(p, (4.56, 0.04, 1.03), (4.56, 0.18, 1.03), 0.010, chrome_m, seg=6)
    _tube(p, (4.56, 0.18, 1.03), (4.56, 0.18, 1.13), 0.014, rv_rubber, seg=6)
    for py in (-0.19, 0.19):
        p.cyl((3.96, py, 0.56), 0.155, 0.38, lp_white, seg=16, bevel=False)
        p.sphere((3.96, py, 0.94), 0.155, lp_white, sub=2, scale=(1.0, 1.0, 0.42))
        p.cyl((3.96, py, 0.98), 0.09, 0.09, lp_white, seg=12, bevel=False)
        p.cyl((3.96, py, 1.02), 0.024, 0.06, P["gold"], seg=8, bevel=False)
    _tube(p, (3.96, -0.19, 1.05), (3.96, 0.19, 1.05), 0.012, rv_frame, seg=6)
    p.box((3.46, -0.17, 0.56), (3.72, 0.17, 0.82), rv_rubber, bevel=True)

    p.box((-3.90, -1.16, 0.44), (-3.68, 1.16, 0.56), chassis_m, bevel=False)
    p.cyl((-3.94, -0.45, 0.92), 0.34, 0.21, rv_rubber, seg=18, axis="X", bevel=False)
    p.cyl((-3.955, -0.45, 0.92), 0.19, 0.04, alloy_m, seg=14, axis="X", bevel=False)
    for side in (-1, 1):
        p.box((-3.75, side * 0.96 - 0.12, 0.78), (-3.71, side * 0.96 + 0.12, 0.94), tail_lens, bevel=False)
        p.box((-3.75, side * 1.06 - 0.04, 2.74), (-3.71, side * 1.06 + 0.04, 2.80), tail_lens, bevel=False)
        p.box((3.22, side * 1.02 - 0.04, 2.58), (3.28, side * 1.02 + 0.04, 2.64), amber_lens, bevel=False)
    for ly in (0.48, 0.84):
        _tube(p, (-3.84, ly, 0.58), (-3.84, ly, 3.06), 0.015, alu_trim, seg=8)
        _tube(p, (-3.84, ly, 3.06), (-3.56, ly, 3.06), 0.015, alu_trim, seg=8)
    for rz in (0.82, 1.14, 1.46, 1.78, 2.10, 2.42, 2.74):
        _tube(p, (-3.84, 0.48, rz), (-3.84, 0.84, rz), 0.012, alu_trim, seg=6)
    _roof_ac_shroud(p, 0.15, 0.0, 3.05, length=1.10, width=0.72, height=0.28)
    _roof_vent(p, -2.05, 0.0, 3.04)
    _roof_vent(p, 1.80, 0.0, 3.03)

    ob_tt = p.obj("RV Travel Trailer", coll, bevel=0.01, segments=2)
    _apply_gelcoat_uvs(ob_tt, t_body, (-3.72, 3.38), (0.56, 3.06))
    out.append(ob_tt)

    # ---- 4: Aluminium Caravan — Smooth Brushed/Polished Alclad Panels, Rivet Rows, Seams & Flush Panoramic Glass (R50) ---
    p = Part()
    alu = _rv_airstream_alu_mat("Airstream Riveted Alclad", seed=303)
    alu_seam = _rv_smooth_mat("Airstream Seam Alu", (0.76, 0.78, 0.81), rough=0.20, metal=0.93, brushed=True, seed=305)
    alu_rivet = _rv_smooth_mat("Airstream Rivet", (0.88, 0.90, 0.92), rough=0.12, metal=0.96, grain=0.004, seed=307)
    alu_door = _rv_smooth_mat("Airstream Brushed Door", (0.78, 0.80, 0.83), rough=0.19, metal=0.93, brushed=True, seed=309)

    z_belly = 0.48
    max_hw = 1.22
    crown_h = 2.34  # roof crown at z = 0.48 + 2.34 = 2.82 m

    def _airstream_yz(n_arch=32):
        """Smooth flat-bottomed, rounded-shoulder, arched-crown Airstream cross-section."""
        pts = [(-0.82, 0.0), (0.82, 0.0)]
        for k in range(1, 5):
            t = k / 4.0
            a = -math.pi * 0.5 + math.pi * 0.5 * t
            pts.append((0.82 + 0.18 * math.cos(a), 0.28 + 0.28 * math.sin(a)))
        for k in range(1, n_arch):
            t = k / float(n_arch)
            a = math.pi * t
            ca, sa = math.cos(a), math.sin(a)
            uy = math.copysign(abs(ca) ** 0.84, ca)
            uz = 0.28 + 0.72 * (sa ** 0.86)
            pts.append((uy, uz))
        for k in range(0, 4):
            t = k / 4.0
            a = math.pi + math.pi * 0.5 * t
            pts.append((-0.82 + 0.18 * math.cos(a), 0.28 + 0.28 * math.sin(a)))
        return pts

    base_yz = _airstream_yz(32)

    def _as_station_ring(x, sy, sz, z_lift=0.0, pad=0.0):
        ring = []
        for uy, uz in base_yz:
            y = uy * (max_hw * sy + pad)
            z = z_belly + z_lift + uz * (crown_h * sz + pad)
            ring.append((x, y, z))
        return ring

    def _as_barrel_halfwidth(z):
        """Exact Airstream barrel half-width y(z) for z >= z_belly + 0.28 * crown_h."""
        uz = (z - z_belly) / crown_h
        if uz <= 0.28:
            t_low = max(0.0, min(1.0, uz / 0.28))
            return max_hw * (0.82 + 0.18 * math.sqrt(max(0.0, 1.0 - (1.0 - t_low) ** 2)))
        sa = max(0.0, min(1.0, (uz - 0.28) / 0.72))
        ca = math.sqrt(max(0.0, 1.0 - sa ** (2.0 / 0.86)))
        return max_hw * (ca ** 0.84)

    # Smooth bullet tail (10 cosine-spaced rings), barrel (5 panels of 0.85 m), bullet nose (10 rings)
    cap_ts = [math.sin(0.5 * math.pi * k / 10.0) for k in range(1, 10)] + [0.992]
    body_stations = []
    for t in reversed(cap_ts):
        x = -2.20 - 1.42 * t
        s = math.sqrt(max(0.015, 1.0 - t ** 2.2))
        z_lift = 0.16 * (1.0 - s)
        body_stations.append((x, s, 0.18 + 0.82 * s, z_lift))
    seam_xs = (-2.20, -1.35, -0.50, 0.35, 1.20, 2.05)
    for sx in seam_xs:
        body_stations.append((sx, 1.0, 1.0, 0.0))
    for t in cap_ts:
        x = 2.05 + 1.38 * t
        s = math.sqrt(max(0.015, 1.0 - t ** 2.2))
        z_lift = 0.08 * (1.0 - s)
        body_stations.append((x, s, 0.22 + 0.78 * s, z_lift))

    _loft(p, [_as_station_ring(x, sy, sz, zl) for x, sy, sz, zl in body_stations], alu, cap_start=True, cap_end=True)

    # Crisp subtle 3D physical lap-seam bands & dense physical dome rivet rows along circumferential & nose/tail gore seams
    seam_defs = [(x, 1.0, 1.0, 0.0) for x in seam_xs]
    for t_e, sign_e in ((0.48, -1), (0.48, 1), (0.78, -1), (0.78, 1)):
        s_e = math.sqrt(max(0.015, 1.0 - t_e ** 2.2))
        x_e = (2.05 + 1.38 * t_e) if sign_e > 0 else (-2.20 - 1.42 * t_e)
        zl_e = (0.08 if sign_e > 0 else 0.16) * (1.0 - s_e)
        seam_defs.append((x_e, s_e, (0.22 if sign_e > 0 else 0.18) + (0.78 if sign_e > 0 else 0.82) * s_e, zl_e))

    for sx, sy, sz, zl in seam_defs:
        r_a = _as_station_ring(sx - 0.008, sy, sz, zl, pad=0.0035)
        r_b = _as_station_ring(sx + 0.008, sy, sz, zl, pad=0.0035)
        _loft(p, [r_a, r_b], alu_seam, cap_start=False, cap_end=False)
        pts_seam = _as_station_ring(sx, sy, sz, zl, pad=0.005)
        for idx_r in range(3, len(pts_seam) - 1):
            rx_p, ry_p, rz_p = pts_seam[idx_r]
            if rz_p > z_belly + 0.20:
                p.sphere((rx_p, ry_p, rz_p), 0.0085, alu_rivet, sub=1)

    # Continuous wraparound horizontal black rubber / polished chrome beltline rub-rail at z = 1.14
    belt_pts = []
    for x in (-2.20, -1.35, -0.50, 0.35, 1.20, 2.05):
        belt_pts.append((x, max_hw + 0.014, 1.14))
    for k in range(1, 13):
        ang = math.pi * 0.5 - math.pi * k / 13.0
        t_n = max(0.0, min(0.99, math.cos(ang)))
        s_n = math.sqrt(max(0.015, 1.0 - t_n ** 2.2))
        belt_pts.append((2.05 + 1.38 * t_n, math.copysign((max_hw * s_n + 0.014), math.sin(ang)) if abs(math.sin(ang)) > 1e-4 else 0.0, 1.14))
    for x in (2.05, 1.20, 0.35, -0.50, -1.35, -2.20):
        belt_pts.append((x, -(max_hw + 0.014), 1.14))
    for k in range(1, 13):
        ang = -math.pi * 0.5 - math.pi * k / 13.0
        t_r = max(0.0, min(0.99, -math.cos(ang)))
        s_r = math.sqrt(max(0.015, 1.0 - t_r ** 2.2))
        belt_pts.append((-2.20 - 1.42 * t_r, math.copysign((max_hw * s_r + 0.014), math.sin(ang)) if abs(math.sin(ang)) > 1e-4 else 0.0, 1.14))
    for i in range(len(belt_pts)):
        _tube(p, belt_pts[i], belt_pts[(i + 1) % len(belt_pts)], 0.018, rv_rubber, seg=6)
        _tube(p, (belt_pts[i][0], belt_pts[i][1], 1.160),
              (belt_pts[(i + 1) % len(belt_pts)][0], belt_pts[(i + 1) % len(belt_pts)][1], 1.160), 0.008, chrome_m, seg=6)

    # Curved lower nose rock guards (stamped diamond-plate aluminium hugging exact lower nose surface cleanly)
    def _lower_nose_pt(t_g, uz, side, pad):
        s_g = math.sqrt(max(0.015, 1.0 - t_g ** 2.2))
        sin_a = max(-1.0, min(0.0, uz / 0.28 - 1.0))
        cos_a = math.sqrt(max(0.0, 1.0 - sin_a * sin_a))
        uy = 0.82 + 0.18 * cos_a
        rx_g = 2.05 + 1.38 * t_g + pad * t_g
        ry_g = side * (max_hw * s_g * uy + pad * max(0.35, s_g))
        rz_g = z_belly + 0.08 * (1.0 - s_g) + uz * crown_h * (0.22 + 0.78 * s_g)
        return (rx_g, ry_g, rz_g)

    for side in (-1, 1):
        n_tk, n_zk = 8, 3
        for kz in range(n_zk):
            uz0 = 0.06 + (0.255 - 0.06) * kz / float(n_zk)
            uz1 = 0.06 + (0.255 - 0.06) * (kz + 1) / float(n_zk)
            for k in range(n_tk):
                t0 = 0.35 + (0.90 - 0.35) * k / float(n_tk)
                t1 = 0.35 + (0.90 - 0.35) * (k + 1) / float(n_tk)
                r0 = [
                    _lower_nose_pt(t0, uz0, side, 0.004),
                    _lower_nose_pt(t0, uz1, side, 0.004),
                    _lower_nose_pt(t0, uz1, side, 0.018),
                    _lower_nose_pt(t0, uz0, side, 0.018),
                ]
                r1 = [
                    _lower_nose_pt(t1, uz0, side, 0.004),
                    _lower_nose_pt(t1, uz1, side, 0.004),
                    _lower_nose_pt(t1, uz1, side, 0.018),
                    _lower_nose_pt(t1, uz0, side, 0.018),
                ]
                _loft(p, [r0, r1], diamond_m, cap_start=(k == 0), cap_end=(k == n_tk - 1))

    # ---- Attached continuous steel A-frame hitch ----
    for sy in (-0.64, 0.64):
        p.box((-2.40, sy - 0.04, 0.38), (2.40, sy + 0.04, 0.49), chassis_m, bevel=False)
        _tube(p, (2.25, sy, 0.44), (4.65, sy * 0.04, 0.44), 0.045, chassis_m, seg=8)
    p.box((3.20, -0.40, 0.45), (4.12, 0.40, 0.50), chassis_m, bevel=False)
    p.box((4.58, -0.07, 0.39), (4.80, 0.07, 0.51), chassis_m, bevel=True)
    p.cyl((4.74, 0.0, 0.37), 0.052, 0.13, chassis_m, seg=12, bevel=False)
    for side in (-1, 1):
        _tube(p, (4.56, side * 0.055, 0.41), (4.68, side * 0.085, 0.30), 0.009, chrome_m, seg=6)
    p.box((4.26, -0.07, 0.0), (4.42, 0.07, 0.024), chassis_m, bevel=False)
    p.cyl((4.34, 0.0, 0.02), 0.022, 0.44, chrome_m, seg=12, bevel=False)
    p.cyl((4.34, 0.0, 0.44), 0.036, 0.50, rv_frame, seg=12, bevel=False)
    p.box((4.28, -0.055, 0.92), (4.40, 0.055, 1.03), rv_frame, bevel=True)
    # Clean brushed aluminum LP bottle shroud cover (zero blotches!)
    sh_r0 = [(3.54, -0.32, 0.50), (4.06, -0.26, 0.50), (4.06, 0.26, 0.50), (3.54, 0.32, 0.50)]
    sh_r1 = [(3.56, -0.30, 0.94), (4.02, -0.24, 0.94), (4.02, 0.24, 0.94), (3.56, 0.30, 0.94)]
    sh_r2 = [(3.62, -0.22, 1.04), (3.94, -0.18, 1.04), (3.94, 0.18, 1.04), (3.62, 0.22, 1.04)]
    _loft(p, [sh_r0, sh_r1, sh_r2], alu_door, cap_start=True, cap_end=True)

    # ---- Exact surface-conforming wraparound 3-panel panoramic front & rear windows ----
    def _bullet_surface_pt(x_base, sign_x, ang, zz):
        """Exact point (x, y, z) on the lofted Airstream bullet nose/tail at azimuth `ang` and height `zz`."""
        rad_x = 1.38 if sign_x > 0 else 1.42
        zl_k = 0.08 if sign_x > 0 else 0.16
        sz_min = 0.22 if sign_x > 0 else 0.18
        # Solve exact centerline s_min where uz = 1.0 (bullet profile top at height zz):
        # zz = z_belly + zl_k*(1 - s) + crown_h*(sz_min + (1 - sz_min)*s)
        denom = crown_h * (1.0 - sz_min) - zl_k
        s_center = max(0.02, min(0.998, (zz - z_belly - zl_k - crown_h * sz_min) / max(denom, 1e-4)))
        t_max = max(0.02, (1.0 - s_center * s_center) ** (1.0 / 2.2))
        t = t_max * max(0.0, math.cos(ang))
        s = math.sqrt(max(0.015, 1.0 - t ** 2.2))
        sz = sz_min + (1.0 - sz_min) * s
        zl = zl_k * (1.0 - s)
        uz = max(0.28, min(1.0, (zz - z_belly - zl) / max(crown_h * sz, 1e-4)))
        sa = max(0.0, min(1.0, (uz - 0.28) / 0.72))
        ca = math.sqrt(max(0.0, 1.0 - sa ** (2.0 / 0.86)))
        y_abs = max_hw * s * (ca ** 0.84)
        y = y_abs if ang >= 0.0 else -y_abs
        x = x_base + sign_x * rad_x * t
        return Vector((x, y, zz))

    def _bullet_surface_normal(x_base, sign_x, ang, zz):
        da = 0.015
        dz = 0.015
        p0 = _bullet_surface_pt(x_base, sign_x, ang - da, zz)
        p1 = _bullet_surface_pt(x_base, sign_x, ang + da, zz)
        q0 = _bullet_surface_pt(x_base, sign_x, ang, zz - dz)
        q1 = _bullet_surface_pt(x_base, sign_x, ang, zz + dz)
        ta = p1 - p0
        tz = q1 - q0
        n = ta.cross(tz)
        if n.length < 1e-6:
            return Vector((sign_x, 0.0, 0.2)).normalized()
        n.normalize()
        # Ensure normal points outward from bullet center (x_base, 0, z_belly + 0.8)
        out_ref = _bullet_surface_pt(x_base, sign_x, ang, zz) - Vector((x_base, 0.0, z_belly + 0.75))
        if n.dot(out_ref) < 0.0:
            n = -n
        return n

    def _curved_end_window(x_base, sign_x, z0, z1, ang_span, n_ang=18, n_z=5):
        """Flush-hugging Airstream 3-panel panoramic curved window: EPDM gasket, silver bezel, pleated interior & reflective glass."""
        def _pt_off(ang, zz, off):
            pt = _bullet_surface_pt(x_base, sign_x, ang, zz)
            n = _bullet_surface_normal(x_base, sign_x, ang, zz)
            return tuple(pt + n * off)

        def _strip(a_start, a_end, za, zb, off_in, off_out, m_s, steps_a=n_ang, steps_z=1):
            """Surface-conforming curved patch subdivided in both azimuth and Z so vertical mullions & side frames never chord."""
            for kz in range(steps_z):
                z_lo = za + (zb - za) * kz / float(steps_z)
                z_hi = za + (zb - za) * (kz + 1) / float(steps_z)
                for i in range(steps_a):
                    a0 = a_start + (a_end - a_start) * i / float(steps_a)
                    a1 = a_start + (a_end - a_start) * (i + 1) / float(steps_a)
                    r0 = [_pt_off(a0, z_lo, off_in), _pt_off(a0, z_hi, off_in), _pt_off(a0, z_hi, off_out), _pt_off(a0, z_lo, off_out)]
                    r1 = [_pt_off(a1, z_lo, off_in), _pt_off(a1, z_hi, off_in), _pt_off(a1, z_hi, off_out), _pt_off(a1, z_lo, off_out)]
                    _loft(p, [r0, r1], m_s, cap_start=(i == 0), cap_end=(i == steps_a - 1))

        # 1) Outer black EPDM rubber weatherstrip perimeter frame (hugging curved nose continuously on all 4 sides!)
        a_out = ang_span + 0.048
        _strip(-a_out, a_out, z0 - 0.038, z0, 0.002, 0.017, rv_rubber, steps_a=n_ang, steps_z=1)
        _strip(-a_out, a_out, z1, z1 + 0.038, 0.002, 0.017, rv_rubber, steps_a=n_ang, steps_z=1)
        _strip(-a_out, -ang_span, z0, z1, 0.002, 0.017, rv_rubber, steps_a=2, steps_z=n_z)
        _strip(ang_span, a_out, z0, z1, 0.002, 0.017, rv_rubber, steps_a=2, steps_z=n_z)

        # 2) Sleek inner anodized satin aluminum bezel frame (+6 mm to +21 mm)
        a_in = ang_span - 0.022
        _strip(-ang_span, ang_span, z0, z0 + 0.018, 0.006, 0.021, alu_trim, steps_a=n_ang, steps_z=1)
        _strip(-ang_span, ang_span, z1 - 0.018, z1, 0.006, 0.021, alu_trim, steps_a=n_ang, steps_z=1)
        _strip(-ang_span, -a_in, z0 + 0.018, z1 - 0.018, 0.006, 0.021, alu_trim, steps_a=2, steps_z=n_z)
        _strip(a_in, ang_span, z0 + 0.018, z1 - 0.018, 0.006, 0.021, alu_trim, steps_a=2, steps_z=n_z)

        # 3) Subtle recessed interior backdrop + top pleated valance right behind the curved glass (+5 mm / +8 mm)
        _strip(-a_in, a_in, z0 + 0.016, z1 - 0.016, 0.001, 0.006, cab_wall, steps_a=n_ang, steps_z=n_z)
        z_val = z1 - 0.018 - (z1 - z0 - 0.036) * 0.25
        _strip(-a_in, a_in, z_val, z1 - 0.018, 0.005, 0.009, blind_m, steps_a=n_ang, steps_z=2)

        # 4) Smooth continuous curved reflective tinted panoramic glass (+14 mm — glossy sky/sun highlight wraps across nose!)
        mi_g = p._mi(rv_windshield)
        g_grid = []
        for kz in range(n_z + 1):
            tz = kz / float(n_z)
            zz = (z0 + 0.015) + (z1 - z0 - 0.030) * tz
            off_g = 0.014 + 0.003 * math.sin(math.pi * tz)
            row = []
            for ka in range(n_ang + 1):
                ang = -a_in + 2.0 * a_in * ka / float(n_ang)
                row.append(p.bm.verts.new(_pt_off(ang, zz, off_g)))
            g_grid.append(row)
        g_faces = []
        for kz in range(n_z):
            for ka in range(n_ang):
                f = p.bm.faces.new((g_grid[kz][ka], g_grid[kz][ka + 1], g_grid[kz + 1][ka + 1], g_grid[kz + 1][ka]))
                f.normal_update()
                mid_ang = -a_in + 2.0 * a_in * (ka + 0.5) / float(n_ang)
                mid_z = (z0 + 0.015) + (z1 - z0 - 0.030) * (kz + 0.5) / float(n_z)
                if f.normal.dot(_bullet_surface_normal(x_base, sign_x, mid_ang, mid_z)) < 0.0:
                    f.normal_flip()
                f.material_index = mi_g
                f.smooth = True
                g_faces.append(f)
        for e in {e for f in g_faces for e in f.edges}:
            e[p.bw] = 0.0
            e.smooth = True
        p._project_uvs(g_faces)

        # 5) Two crisp curved vertical rubber-and-silver panoramic mullions dividing the wraparound glass into 3 classic panes
        for ma in (-ang_span * 0.40, ang_span * 0.40):
            _strip(ma - 0.022, ma + 0.022, z0 - 0.01, z1 + 0.01, 0.012, 0.024, rv_rubber, steps_a=1, steps_z=n_z)
            _strip(ma - 0.009, ma + 0.009, z0, z1, 0.018, 0.028, alu_trim, steps_a=1, steps_z=n_z)

    _curved_end_window(2.05, 1, 1.32, 1.98, math.radians(58.0), n_ang=18, n_z=5)
    _curved_end_window(-2.20, -1, 1.34, 1.96, math.radians(50.0), n_ang=14, n_z=5)

    # ---- Curve-conforming Airstream side awning windows (hug exact curved wall y(z) — zero gap/specks!) ----
    def _airstream_side_window(x0, x1, z0, z1, side_sign, divider=True):
        s = side_sign
        n_v = 5
        rt = 0.036
        ft = 0.016

        def _strip_side(xa, xb, za, zb, off_in, off_out, m_s):
            rings = []
            for k in range(n_v + 1):
                zz = za + (zb - za) * k / float(n_v)
                yw = s * _as_barrel_halfwidth(zz)
                yi = yw + s * off_in
                yo = yw + s * off_out
                rings.append([(xa, yi, zz), (xb, yi, zz), (xb, yo, zz), (xa, yo, zz)])
            _loft(p, rings, m_s, cap_start=True, cap_end=True)

        # Outer black EPDM rubber weatherstrip gasket hugging curved aluminum wall
        _strip_side(x0 - rt, x1 + rt, z0 - rt, z0, -0.002, 0.014, rv_rubber)
        _strip_side(x0 - rt, x1 + rt, z1, z1 + rt, -0.002, 0.014, rv_rubber)
        _strip_side(x0 - rt, x0, z0, z1, -0.002, 0.014, rv_rubber)
        _strip_side(x1, x1 + rt, z0, z1, -0.002, 0.014, rv_rubber)
        # Inner classic Airstream brushed anodized silver aluminum window frame
        _strip_side(x0, x1, z0, z0 + ft, 0.004, 0.019, alu_trim)
        _strip_side(x0, x1, z1 - ft, z1, 0.004, 0.019, alu_trim)
        _strip_side(x0, x0 + ft, z0 + ft, z1 - ft, 0.004, 0.019, alu_trim)
        _strip_side(x1 - ft, x1, z0 + ft, z1 - ft, 0.004, 0.019, alu_trim)
        # Recessed dim interior + top pleated shade valance
        _strip_side(x0 + ft, x1 - ft, z0 + ft, z1 - ft, 0.001, 0.006, cab_wall)
        z_bl = z1 - ft - (z1 - z0 - 2 * ft) * 0.28
        _strip_side(x0 + ft + 0.01, x1 - ft - 0.01, z_bl, z1 - ft - 0.005, 0.005, 0.009, blind_m)
        # Curved glossy tinted glass pane following exact Airstream wall profile
        mi_sg = p._mi(rv_glass)
        rows = []
        for k in range(n_v + 1):
            t = k / float(n_v)
            zz = (z0 + ft) + (z1 - z0 - 2 * ft) * t
            yw = s * (_as_barrel_halfwidth(zz) + 0.014 + 0.004 * math.sin(math.pi * t))
            rows.append((p.bm.verts.new((x0 + ft, yw, zz)), p.bm.verts.new((x1 - ft, yw, zz))))
        g_faces = []
        for k in range(n_v):
            a0, a1 = rows[k]
            b0, b1 = rows[k + 1]
            vf = (a0, a1, b1, b0) if s < 0 else (a1, a0, b0, b1)
            f = p.bm.faces.new(vf)
            f.material_index = mi_sg
            f.smooth = True
            g_faces.append(f)
        for e in {e for f in g_faces for e in f.edges}:
            e[p.bw] = 0.0
            e.smooth = True
        p._project_uvs(g_faces)
        if divider and (x1 - x0) > 0.72:
            xm = 0.5 * (x0 + x1)
            _strip_side(xm - 0.014, xm + 0.014, z0 + ft, z1 - ft, 0.008, 0.022, alu_trim)

    # ---- Rounded-top Airstream entry door (-Y curb side, x = 0.96..1.72) + retractable step ----
    door_x0, door_x1 = 0.96, 1.72
    p.box((door_x0 - 0.032, -1.230, 0.58), (door_x1 + 0.032, -1.14, 2.06), rv_rubber, bevel=False)
    p.box((door_x0, -1.240, 0.61), (door_x1, -1.14, 2.03), alu_door, bevel=False)
    p.cyl((0.5 * (door_x0 + door_x1), -1.230, 2.02), 0.37, 0.12, rv_rubber, seg=18, axis="Y", bevel=False)
    p.cyl((0.5 * (door_x0 + door_x1), -1.238, 2.02), 0.34, 0.12, alu_door, seg=18, axis="Y", bevel=False)
    _side_window(p, door_x0 + 0.14, door_x1 - 0.14, -1.240, 1.48, 2.02, -1, divider=False, trim_m=alu_trim)
    p.box((door_x0 + 0.06, -1.262, 1.24), (door_x0 + 0.15, -1.236, 1.34), chrome_m, bevel=False)
    p.box((door_x0 + 0.06, -1.42, 0.24), (door_x1 - 0.06, -1.16, 0.28), alu_trim, bevel=False)
    for sx in (door_x0 + 0.10, door_x1 - 0.10):
        _tube(p, (sx, -1.14, 0.48), (sx, -1.39, 0.26), 0.013, chassis_m, seg=6)

    # ---- Curve-conforming side awning windows + Zip-Dee awning ----
    _airstream_side_window(-1.92, -0.45, 1.34, 1.98, -1, divider=True)
    _airstream_side_window(-0.15, 0.65, 1.38, 1.96, -1, divider=False)
    _airstream_side_window(-1.92, -0.18, 1.34, 1.98, 1, divider=True)
    _airstream_side_window(0.45, 1.72, 1.36, 1.96, 1, divider=True)
    p.cyl((-2.00, -1.12, 2.38), 0.048, 3.85, alu_trim, seg=14, axis="X", bevel=False)
    for ax in (-1.95, 1.80):
        _tube(p, (ax, -1.12, 2.36), (ax, -1.23, 1.18), 0.014, alu_trim, seg=6)

    # ---- Tandem wheels inside polished aluminum wheel-well skirts + iconic domed chrome moon hubcaps ----
    for side in (-1, 1):
        wy = side * 1.19
        p.box((-1.18, min(side * 0.90, side * 0.72), 0.48),
              (0.48, max(side * 0.90, side * 0.72), 0.92), dark_int, bevel=False)
        _wheel_arch_flare(p, -0.35, wy, 0.48, 0.42, side, alu_seam, n=14, half_span_extra=0.40)
        _wheel(p, -0.76, side * 1.07, 0.36, 0.21, side, rim_m=chrome_m, moon_cap=True)
        _wheel(p, 0.06, side * 1.07, 0.36, 0.21, side, rim_m=chrome_m, moon_cap=True)

    # ---- Roof AC, vents, taillights & bullet clearance lights ----
    _roof_ac_shroud(p, -0.35, 0.0, 2.80, length=1.08, width=0.68, height=0.25)
    _roof_vent(p, -1.70, 0.0, 2.79)
    _roof_vent(p, 1.15, 0.0, 2.79)
    for side in (-1, 1):
        p.cyl((-3.52, side * 0.72, 1.02), 0.075, 0.04, chrome_m, seg=12, axis="X", bevel=False)
        p.cyl((-3.54, side * 0.72, 1.02), 0.062, 0.03, tail_lens, seg=12, axis="X", bevel=False)
    for ly in (-0.52, 0.0, 0.52):
        p.sphere((2.82, ly, 2.48), 0.032, amber_lens, sub=1)
        p.sphere((-2.98, ly, 2.48), 0.032, tail_lens, sub=1)

    ob_as = p.obj("RV Aluminium Caravan", coll, bevel=0.008, segments=2)
    _apply_airstream_uvs(ob_as, alu, z_belly, crown_h)
    out.append(ob_as)
    return out


def picnic_table(P, coll):
    import bmesh
    from mathutils import Matrix, Vector

    timber = mat("Picnic Timber", (0.31, 0.21, 0.125), rough=0.76, archetype="wood", weathering=0.45)
    frame_wood = mat("Picnic Frame Wood", (0.26, 0.175, 0.10), rough=0.80, archetype="wood", weathering=0.52)
    galv = mat("Picnic Hardware Galv", (0.58, 0.60, 0.62), rough=0.38, metal=0.85, archetype="metal", weathering=0.30)

    def _beam(p, a, b, wx, wz, m, bevel=True):
        """Rectangular timber plank/strut running from point `a` to `b` with cross-section (wx along X, wz perpendicular)."""
        va, vb = Vector(a), Vector(b)
        d = vb - va
        L = d.length
        if L < 1e-5:
            return
        verts = bmesh.ops.create_cube(p.bm, size=1.0)["verts"]
        bmesh.ops.scale(p.bm, vec=(wx, L, wz), verts=verts)
        # Align local +Y along d, keeping local +X horizontal when possible
        y_ax = d.normalized()
        ref = Vector((1.0, 0.0, 0.0)) if abs(y_ax.x) < 0.9 else Vector((0.0, 0.0, 1.0))
        z_ax = ref.cross(y_ax).normalized()
        x_ax = y_ax.cross(z_ax).normalized()
        rot = Matrix((
            (x_ax.x, y_ax.x, z_ax.x, 0.0),
            (x_ax.y, y_ax.y, z_ax.y, 0.0),
            (x_ax.z, y_ax.z, z_ax.z, 0.0),
            (0.0, 0.0, 0.0, 1.0),
        ))
        bmesh.ops.transform(p.bm, matrix=Matrix.Translation((va + vb) * 0.5) @ rot, verts=verts)
        p._finish(verts, m, bevel)

    p = Part()
    L = 1.84  # 6 ft real-world campground picnic table
    hx = L * 0.5

    # 1. Planked tabletop: 5 distinct beveled 2x6 planks (0.138 m wide x 0.038 m thick, 1.2 cm gaps), top at z = 0.76 m
    top_n = 5
    plank_w, gap, thick = 0.138, 0.012, 0.038
    pitch = plank_w + gap
    y_start = -0.5 * ((top_n - 1) * pitch)
    for i in range(top_n):
        yc = y_start + i * pitch
        p.box((-hx, yc - plank_w * 0.5, 0.76 - thick), (hx, yc + plank_w * 0.5, 0.76), timber)

    # 2. Planked benches (both sides): 2 distinct 2x6 planks per bench (top at z = 0.45 m)
    b_w, b_gap = 0.128, 0.012
    for side in (-1, 1):
        for off in (-0.5 * (b_w + b_gap), 0.5 * (b_w + b_gap)):
            yc = side * 0.60 + off
            p.box((-hx, yc - b_w * 0.5, 0.45 - thick), (hx, yc + b_w * 0.5, 0.45), timber)

    # 3. A-frame timber joinery at x = -0.62 and x = +0.62
    for fx in (-0.62, 0.62):
        # Upper tabletop cleat (2x4 beneath tabletop planks)
        p.box((fx - 0.022, -0.36, 0.635), (fx + 0.022, 0.36, 0.722), frame_wood)
        # Horizontal bench cross-beam (2x6 supporting both benches, chamfered bottom corners)
        p.box((fx - 0.022, -0.71, 0.315), (fx + 0.022, 0.71, 0.412), frame_wood)
        # Splayed A-frame 2x6 legs running from top cleat (y=+-0.23, z=0.71) out to ground (y=+-0.66, z=0.0)
        for side in (-1, 1):
            # Build leg as clean trapezoidal prism in YZ extruded along X so top and ground-contact bottom are dead flat!
            y_top_in, y_top_out = side * 0.18, side * 0.30
            y_bot_in, y_bot_out = side * 0.53, side * 0.65
            # Order CCW in YZ plane
            leg_pts = [(y_bot_in, 0.0), (y_bot_out, 0.0), (y_top_out, 0.72), (y_top_in, 0.72)]
            if side < 0:
                leg_pts = [(y_bot_out, 0.0), (y_bot_in, 0.0), (y_top_in, 0.72), (y_top_out, 0.72)]
            # Extrude along X around fx (offset slightly outside cleat so joinery laps authentically!)
            x_off = 0.044 if fx > 0 else -0.044
            x0, x1 = min(fx + x_off - 0.02, fx + x_off + 0.02), max(fx + x_off - 0.02, fx + x_off + 0.02)
            # Build leg faces directly in bmesh
            f0 = [p.bm.verts.new((x0, y, z)) for y, z in leg_pts]
            f1 = [p.bm.verts.new((x1, y, z)) for y, z in leg_pts]
            faces = [p.bm.faces.new(f0[::-1]), p.bm.faces.new(f1)]
            for i in range(4):
                j = (i + 1) % 4
                faces.append(p.bm.faces.new((f0[i], f0[j], f1[j], f1[i])))
            bmesh.ops.recalc_face_normals(p.bm, faces=faces)
            p._finish(f0 + f1, frame_wood, True)

            # Galvanized carriage bolts at upper cleat & bench cross-beam intersections
            bx = fx + (0.068 if fx > 0 else -0.068)
            p.cyl((bx - (0.015 if fx > 0 else 0.0), side * 0.25, 0.675), 0.014, 0.018, galv, seg=8, axis="X", bevel=False)
            p.cyl((bx - (0.015 if fx > 0 else 0.0), side * 0.43, 0.365), 0.014, 0.018, galv, seg=8, axis="X", bevel=False)
            # Bench cleat outer bolts
            p.cyl((fx - 0.032, side * 0.60, 0.365), 0.012, 0.064, galv, seg=8, axis="X", bevel=False)

    # 4. Central longitudinal spine cleat + diagonal A-frame anti-racking braces
    p.box((-0.66, -0.042, 0.665), (0.66, 0.042, 0.722), frame_wood)
    for sx in (-1, 1):
        _beam(p, (sx * 0.62, 0.0, 0.365), (sx * 0.14, 0.0, 0.69), 0.038, 0.075, frame_wood, bevel=True)
        p.cyl((sx * 0.58, -0.045, 0.365), 0.012, 0.09, galv, seg=8, axis="Y", bevel=False)
        p.cyl((sx * 0.16, -0.045, 0.685), 0.012, 0.09, galv, seg=8, axis="Y", bevel=False)

    return p.obj("Picnic Table", coll, bevel=0.006, segments=2)


def cart_corral(P, coll):
    import bmesh
    from mathutils import Matrix, Vector

    galv = mat("Corral Galvanized Steel", (0.62, 0.64, 0.66), rough=0.34, metal=0.88, archetype="brushed_metal", weathering=0.30)
    steel_dark = mat("Corral Anchor Steel", (0.22, 0.24, 0.26), rough=0.52, metal=0.78, archetype="painted_metal", weathering=0.45)
    green = mat("Corral Green", (0.09, 0.28, 0.15), rough=0.38, coat=0.35, metal=0.10, archetype="painted_metal", weathering=0.22)
    cart_wire = mat("Cart Chrome Wire", (0.76, 0.78, 0.80), rough=0.20, metal=0.95, archetype="brushed_metal", weathering=0.15)
    cart_red = mat("Cart Handle Red", (0.40, 0.07, 0.06), rough=0.26, coat=0.60, archetype="gelcoat", weathering=0.15)
    sign_white = mat("Corral Sign White", (0.70, 0.69, 0.66), rough=0.36, coat=0.25, archetype="painted_metal", weathering=0.15)

    def _tube(p, a, b, r, m, seg=8, bevel=False):
        va, vb = Vector(a), Vector(b)
        d = vb - va
        h = d.length
        if h < 1e-5:
            return
        verts = bmesh.ops.create_cone(p.bm, cap_ends=True, segments=seg, radius1=r, radius2=r, depth=h)["verts"]
        quat = Vector((0.0, 0.0, 1.0)).rotation_difference(d.normalized())
        mtx = Matrix.Translation((va + vb) * 0.5) @ quat.to_matrix().to_4x4()
        bmesh.ops.transform(p.bm, matrix=mtx, verts=verts)
        p._finish(verts, m, bevel)

    def _polyline_tube(p, pts, r, m, seg=8):
        for i in range(len(pts) - 1):
            _tube(p, pts[i], pts[i + 1], r, m, seg=seg)
            if 0 < i < len(pts) - 1:
                p.sphere(pts[i], r * 1.02, m, sub=1)

    p = Part()

    # ---- 1. Tubular galvanized corral cage (x in [-2.85, +2.85], y in [-0.68, +0.68]) ----
    r_pipe = 0.028
    for sy in (-0.68, 0.68):
        # Continuous upper rail, middle green-bumper rail & lower wheel-guide rail with curved U-bend front/rear loops
        loop_pts = []
        # Front U-bend loop at x = +2.85 from z=0.18 up to z=0.96
        for k in range(7):
            a = -math.pi * 0.5 + math.pi * k / 6.0
            loop_pts.append((2.70 + 0.22 * math.cos(a), sy, 0.57 + 0.39 * math.sin(a)))
        # Top horizontal rail back to x = -2.70
        loop_pts.append((-2.70, sy, 0.96))
        # Rear curved loop down to z=0.18
        for k in range(1, 7):
            a = math.pi * 0.5 + math.pi * k / 6.0
            loop_pts.append((-2.70 + 0.22 * math.cos(a), sy, 0.57 + 0.39 * math.sin(a)))
        # Lower horizontal rail forward back to x = +2.70
        loop_pts.append((2.70, sy, 0.18))
        _polyline_tube(p, loop_pts, r_pipe, galv, seg=10)

        # Middle bumper rail + protective green bumper sleeve
        _tube(p, (-2.88, sy, 0.57), (2.88, sy, 0.57), r_pipe * 0.92, galv, seg=10)
        p.box((-2.55, sy - 0.036, 0.52), (2.55, sy + 0.036, 0.62), green, bevel=True)

        # 4 vertical support posts with bolted square anchor base plates resting on z = 0
        for px in (-2.70, -0.90, 0.90, 2.70):
            _tube(p, (px, sy, 0.016), (px, sy, 0.96), r_pipe, galv, seg=10)
            p.box((px - 0.085, sy - 0.085, 0.0), (px + 0.085, sy + 0.085, 0.018), steel_dark, bevel=False)
            for bx in (-0.055, 0.055):
                for by in (-0.055, 0.055):
                    p.cyl((px + bx, sy + by, 0.016), 0.009, 0.014, galv, seg=6, bevel=False)

    # Rear closed wheel-stop bars & ground curb bar (x = -2.85)
    for rz in (0.18, 0.57, 0.96):
        _tube(p, (-2.86, -0.68, rz), (-2.86, 0.68, rz), r_pipe * 0.95, galv, seg=10)
    p.box((-2.90, -0.64, 0.0), (-2.76, 0.64, 0.075), P["rubber"], bevel=True)  # floor wheel-stop bumper

    # ---- 2. Overhead double-sided "CART RETURN" sign arch (at rear x = -2.70, headroom z = 2.05 m) ----
    for sy in (-0.68, 0.68):
        _tube(p, (-2.70, sy, 0.96), (-2.70, sy, 2.38), r_pipe, galv, seg=10)
    _tube(p, (-2.70, -0.68, 2.38), (-2.70, 0.68, 2.38), r_pipe, galv, seg=10)
    _tube(p, (-2.70, -0.68, 1.98), (-2.70, 0.68, 1.98), r_pipe * 0.85, galv, seg=8)
    # Double-sided framed sign board facing +X (incoming shoppers) & -X
    p.box((-2.725, -0.62, 2.00), (-2.675, 0.62, 2.36), sign_white, bevel=False)
    p.box((-2.732, -0.58, 2.03), (-2.668, 0.58, 2.33), green, bevel=False)
    p.text("CART RETURN", (-2.665, 0.0, 2.18), 0.145, 0.012, sign_white, facing="+X")
    p.text("CART RETURN", (-2.735, 0.0, 2.18), 0.145, 0.012, sign_white, facing="-X")

    # ---- 3. 4 Realistic Nested Open-Wire Shopping Carts (all caster wheels touching z = 0.0!) ----
    def _shopping_cart(cx):
        """Detailed supermarket shopping cart facing -X (push handle at +X) with caster wheels at z = 0."""
        # 4 rubber caster wheels (r = 0.055 m touching z = 0) + steel caster forks
        casters = ((-0.36, -0.21), (-0.36, 0.21), (0.34, -0.25), (0.34, 0.25))
        for dx, dy in casters:
            p.cyl((cx + dx, dy - 0.013, 0.055), 0.055, 0.026, P["rubber"], seg=12, axis="Y", bevel=False)
            p.cyl((cx + dx, dy - 0.016, 0.055), 0.022, 0.032, galv, seg=8, axis="Y", bevel=False)
            p.box((cx + dx - 0.018, dy - 0.022, 0.055), (cx + dx + 0.022, dy + 0.022, 0.145), galv, bevel=False)

        # Tubular lower chassis frame (U-shaped tapering toward nose -X) + angled rear upright push-handle tubes
        for s in (-1, 1):
            _tube(p, (cx - 0.38, s * 0.21, 0.15), (cx + 0.36, s * 0.25, 0.15), 0.013, cart_wire, seg=8)
            _tube(p, (cx + 0.36, s * 0.25, 0.15), (cx + 0.44, s * 0.27, 0.96), 0.013, cart_wire, seg=8)
            # Lower basket support strut
            _tube(p, (cx - 0.26, s * 0.215, 0.15), (cx - 0.12, s * 0.23, 0.46), 0.011, cart_wire, seg=6)
        _tube(p, (cx - 0.38, -0.21, 0.15), (cx - 0.38, 0.21, 0.15), 0.013, cart_wire, seg=8)
        _tube(p, (cx + 0.35, -0.25, 0.15), (cx + 0.35, 0.25, 0.15), 0.012, cart_wire, seg=8)
        # Bottom storage rack wire rods
        for ry in (-0.14, -0.07, 0.0, 0.07, 0.14):
            _tube(p, (cx - 0.36, ry, 0.155), (cx + 0.33, ry * 1.15, 0.155), 0.005, cart_wire, seg=6)

        # Tapered open wire-grid basket: rear at x=+0.38 (hw=0.26), nose at x=-0.44 (hw=0.20), z=0.46..0.90
        def _bpt(u, v, s_y):
            """Point on basket wall: u in [0=nose, 1=rear], v in [0=floor, 1=rim], s_y in {-1, +1}."""
            x = cx - 0.44 + (0.82 * u) - 0.04 * v * (1.0 - u)
            hw = (0.19 + 0.065 * u) + 0.018 * v
            z = 0.46 + 0.04 * (1.0 - u) + (0.40 - 0.04 * (1.0 - u)) * v
            return (x, s_y * hw, z)

        # Horizontal perimeter wire hoops (4 vertical tiers)
        for v in (0.0, 0.34, 0.67, 1.0):
            r_w = 0.009 if v in (0.0, 1.0) else 0.005
            f_l, f_r = _bpt(0.0, v, -1), _bpt(0.0, v, 1)
            r_l, r_r = _bpt(1.0, v, -1), _bpt(1.0, v, 1)
            _tube(p, f_l, f_r, r_w, cart_wire, seg=6)  # nose front wire
            _tube(p, f_l, r_l, r_w, cart_wire, seg=6)  # -Y side wire
            _tube(p, f_r, r_r, r_w, cart_wire, seg=6)  # +Y side wire
            if v == 0.0:
                _tube(p, r_l, r_r, r_w, cart_wire, seg=6)  # rear floor bar

        # Vertical wire ribs along both sides (6 per side) + nose vertical wires (4) + floor wires (5)
        for i in range(6):
            u = i / 5.0
            r_v = 0.009 if i in (0, 5) else 0.0045
            for s in (-1, 1):
                _tube(p, _bpt(u, 0.0, s), _bpt(u, 1.0, s), r_v, cart_wire, seg=6)
        for fy in (-0.12, -0.04, 0.04, 0.12):
            x_bot = cx - 0.44
            x_top = cx - 0.48
            _tube(p, (x_bot, fy, 0.50), (x_top, fy * 1.08, 0.86), 0.0045, cart_wire, seg=6)
        for fy in (-0.14, -0.07, 0.0, 0.07, 0.14):
            _tube(p, (cx - 0.43, fy, 0.50), (cx + 0.37, fy * 1.32, 0.46), 0.0045, cart_wire, seg=6)

        # Coloured plastic nose corner bumpers
        for s in (-1, 1):
            p.sphere(_bpt(0.0, 1.0, s), 0.022, cart_red, sub=1)
        # Angled child-seat plastic flap inside rear of basket
        p.box((cx + 0.14, -0.22, 0.66), (cx + 0.34, 0.22, 0.69), cart_red, bevel=False)  # seat base
        p.box((cx + 0.13, -0.22, 0.66), (cx + 0.16, 0.22, 0.88), cart_red, bevel=False)  # child backrest
        # Ergonomic coloured push handle at rear top (x = +0.44, z = 0.96)
        p.cyl((cx + 0.44, -0.27, 0.96), 0.019, 0.54, cart_red, seg=10, axis="Y", bevel=False)

    # Place 4 nested shopping carts spaced at realistic 0.42 m nesting pitch inside the corral
    for i in range(4):
        _shopping_cart(-2.22 + i * 0.42)

    return p.obj("Cart Corral", coll, bevel=0.006, segments=2)


# ---- layout ------------------------------------------------------------------------------------------------------------

class Suburbs:
    def __init__(self, P, seed, mats, lib, coll):
        self.P, self.rng, self.mats, self.coll = P, random.Random(seed), mats, coll
        self.lib = lib
        self.modules = B.build_modules(P, bpy.data.collections.new("Suburban Modules"), types=S.ALL)
        lib.children.link(bpy.data.collections["Suburban Modules"])
        self.clutter = bpy.data.collections["Rooftop Clutter"]
        self.trees = list(bpy.data.collections["Trees"].objects)
        self.cars = list(bpy.data.collections["Cars"].objects)
        props = bpy.data.collections["Street Props"].objects
        self.mailbox, self.lamp = props["Mailbox"], props["Street Lamp"]
        self.rvs = rv_models(P, lib)
        self.table, self.corral = picnic_table(P, lib), cart_corral(P, lib)
        self.roads = []  # (polyline, clearance half-width)
        self.footprints = []
        self.counts = {"houses": 0, "cul-de-sacs": 0, "supermarkets": 0, "rv pads": 0, "parked cars": 0}
        self.house_types = set()

    # roads ---------------------------------------------------------------------------------------------------------
    def road(self, name, pl, half, **inputs):
        ob = R.make_road(name, pl, self.coll, self.mats, **inputs)
        self.roads.append((pl, half))
        return ob

    def street(self, name, pl, bulb=0.0, trim_start=0.0, gaps=()):
        """Residential street: asphalt with markings, plus sidewalks split around junction mouths `gaps` (distance,
        side, width) where side +1 is the right-hand side of travel."""
        w, sw = STREET["width"], STREET["sidewalk"]
        self.road(name, pl, w / 2 + sw, **{"Width": w, "Sidewalk Width": sw, "Curb Height": STREET["curb"], "Left Sidewalk": False,
                                           "Right Sidewalk": False, "Bulb Radius": bulb, "Centre Line": 0, "Lane Dashes": False})
        L = R.length(pl)
        for side in (1, -1):
            cuts = sorted((d - gw / 2, d + gw / 2) for d, s, gw in gaps if s == side)
            start = trim_start
            for a, b in cuts + [(L - (bulb if bulb else 0.0), L)]:
                if a - start > 2.0:
                    R.make_road(f"{name} Walk {side:+d}", R.sub_polyline(pl, start, a), self.coll, self.mats, **{
                        "Asphalt": False, "Width": w, "Sidewalk Width": sw, "Curb Height": STREET["curb"],
                        "Left Sidewalk": side < 0, "Right Sidewalk": side > 0})
                start = b

    def clear_of_roads(self, pts, margin=1.0, skip=None):
        for pl, half in self.roads:
            if pl is skip:
                continue
            for p in pts:
                if R.distance_to(pl, p) < half + margin:
                    return False
        return True

    # buildings -----------------------------------------------------------------------------------------------------
    def building(self, kind, origin, rot, size, seed):
        ob = G.make_building(f"{kind['name']} {len(self.footprints):03d}", kind, self.modules[kind["name"]],
                             self.clutter, seed, size, self.coll)
        ob.location = (origin[0], origin[1], 0.0)
        ob.rotation_euler.z = rot
        return ob

    def try_house(self, origin, rot):
        """Place a random house with its front edge at origin; returns True if it fits."""
        kind = self.rng.choices(S.HOUSES, weights=[t["weight"] for t in S.HOUSES])[0]
        w = kind["cell"][0]
        nx = self.rng.randint(*kind["nx"])
        size = (nx, self.rng.randint(*kind["ny"]), self.rng.randint(*kind["nz"]))
        quad = obb(origin, rot, nx * w + 2.0, size[1] * w + 2.0)
        if any(overlap(quad, q) for q in self.footprints) or not self.clear_of_roads(quad, 0.5):
            return False
        self.footprints.append(quad)
        self.building(kind, origin, rot, size, self.rng.randint(0, 99999))
        self.counts["houses"] += 1
        self.house_types.add(kind["name"])
        # mailbox by the curb at the driveway, trees in the yards
        c, s = math.cos(rot), math.sin(rot)
        gx = -nx * w / 2 + w / 2 + 2.2  # just beside the garage bay
        curb = SETBACK + STREET["sidewalk"] + 0.4
        place(self.mailbox, self.coll, (origin[0] + c * gx + s * curb, origin[1] + s * gx - c * curb, 0.0), rot)
        for ly, lx in ((-SETBACK * 0.55, nx * w / 2 - 1.5), (size[1] * w + 6.0, self.rng.uniform(-nx * w / 2, nx * w / 2))):
            if self.rng.random() < 0.75:
                tree = self.rng.choice(self.trees)
                place(tree, self.coll, (origin[0] + c * lx - s * ly, origin[1] + s * lx + c * ly, 0.0),
                      self.rng.uniform(0, 6.28), self.rng.uniform(0.75, 1.1))
        return True

    def line_lots(self, pl, half, start, end, spacing=(21.0, 27.0)):
        L = R.length(pl)
        for side in (1, -1):
            d = start + self.rng.uniform(0, 6)
            while d < L - end:
                p, (tx, ty) = R.sample(pl, d)
                n = (ty * side, -tx * side)  # outward from the road on this side
                off = half + SETBACK
                origin = (p[0] + n[0] * off, p[1] + n[1] * off)
                self.try_house(origin, facing((-n[0], -n[1])))
                d += self.rng.uniform(*spacing)

    def bulb_lots(self, pl, bulb):
        end, (tx, ty) = R.sample(pl, R.length(pl))
        back = math.atan2(-ty, -tx)
        for k in range(7):
            a = back + math.radians(55 + k * 41)
            n = (math.cos(a), math.sin(a))
            off = bulb + STREET["sidewalk"] + SETBACK
            self.try_house((end[0] + n[0] * off, end[1] + n[1] * off), facing((-n[0], -n[1])))

    # zones ---------------------------------------------------------------------------------------------------------
    def subdivision(self, x0, side, name):
        rng = self.rng
        amp, phase = rng.uniform(14, 26), rng.uniform(0, 6.28)
        ctrl = [(x0, side * AVENUE_HALF)] + [(x0 + amp * math.sin(phase + k * 1.1) * (k > 0), side * (AVENUE_HALF + k * 42.0))
                                             for k in range(1, 6)]
        coll_pl = R.smooth(ctrl, 2.0)
        L = R.length(coll_pl)
        branches, gaps = [], []
        for i, d in enumerate(x for x in (48.0, 92.0, 136.0, 175.0) if x < L - 40):
            p, (tx, ty) = R.sample(coll_pl, d)
            s = 1 if i % 2 == 0 else -1
            n = (ty * s, -tx * s)
            reach = rng.uniform(38, 55)
            bend = rng.uniform(-14, 14)
            bctrl = [p, (p[0] + n[0] * reach * 0.5 + tx * bend * 0.5, p[1] + n[1] * reach * 0.5 + ty * bend * 0.5),
                     (p[0] + n[0] * reach + tx * bend, p[1] + n[1] * reach + ty * bend)]
            branches.append(R.smooth(bctrl, 2.0))
            gaps.append((d, s, STREET["width"] + 1.0))
        bulb = 12.0
        self.street(f"{name} Collector", coll_pl, bulb=bulb, gaps=gaps)
        self.counts["cul-de-sacs"] += 1
        for j, bpl in enumerate(branches):
            self.street(f"{name} Court {j}", bpl, bulb=11.0, trim_start=STREET["width"] / 2 + STREET["sidewalk"])
            self.counts["cul-de-sacs"] += 1
        half = STREET["width"] / 2 + STREET["sidewalk"]
        self.line_lots(coll_pl, half, 24.0, bulb + 4.0)
        self.bulb_lots(coll_pl, bulb)
        for bpl in branches:
            self.line_lots(bpl, half, 10.0, 15.0)
            self.bulb_lots(bpl, 11.0)

    def supermarket(self, x, side, seed):
        kind = S.SUPERMARKET
        rng = self.rng
        w = kind["cell"][0]
        nx, ny = rng.randint(*kind["nx"]), rng.randint(*kind["ny"])
        front = AVENUE_HALF + 66.0
        self.building(kind, (x, side * front), facing((0.0, -side)), (nx, ny, 1), seed)
        self.footprints.append(obb((x, side * front), facing((0.0, -side)), nx * w + 4, ny * w + 4))
        self.counts["supermarkets"] += 1
        # parking lot with stall stripes, islands, lamps, corrals and parked cars
        asphalt, paint = self.mats["asphalt"], self.mats["white"]
        p = Part()
        y0, y1 = AVENUE_HALF + 4.0, front - 2.0
        p.box((x - 52, min(side * y0, side * y1), -0.05), (x + 52, max(side * y0, side * y1), 0.01), asphalt, bevel=False)
        p.box((x - 7, min(side * AVENUE_HALF, side * y0), -0.05), (x + 7, max(side * AVENUE_HALF, side * y0), 0.01), asphalt, bevel=False)
        rows = [AVENUE_HALF + 12.0 + k * 18.0 for k in range(3)]
        stall, depth = 2.7, 5.5
        for ry in rows:
            for facing_sign in (-1, 1):
                yc = ry + facing_sign * depth / 2
                for i in range(-17, 18):
                    if abs(i) < 2:
                        continue  # drive aisle to the door
                    xs = x + i * stall
                    p.box((xs - 0.06, side * yc - depth / 2, 0.011), (xs + 0.06, side * yc + depth / 2, 0.02), paint, bevel=False)
                    if rng.random() < 0.55:
                        car = rng.choice(self.cars)
                        place(car, self.coll, (xs + stall / 2, side * yc, 0.0), math.pi / 2 * (facing_sign * side) + rng.uniform(-0.05, 0.05))
                        self.counts["parked cars"] += 1
            p.box((x - 46, side * ry - 0.6, 0.0), (x + 46, side * ry + 0.6, 0.15), mat("Island Grass", (0.3, 0.5, 0.2)), bevel=False)
            for lx in (-40, -14, 14, 40):
                place(self.lamp, self.coll, (x + lx, side * ry, 0.15), 0.0, 0.9)
            place(self.corral, self.coll, (x + 30, side * (ry + 9), 0.0), 0.0)
        lot = bpy.data.objects.new(f"Parking Lot {seed}", bpy.data.meshes.new("Parking Lot"))
        p.bm.to_mesh(lot.data)
        for m in p.mats:
            lot.data.materials.append(m)
        self.coll.objects.link(lot)
        self.roads.append(([(x - 52, side * (y0 + y1) / 2), (x + 52, side * (y0 + y1) / 2)], (y1 - y0) / 2))

    def rv_park(self, x0, side):
        rng = self.rng
        gravel = mat("Campground Gravel", (0.55, 0.52, 0.46), rough=0.95)
        mats = dict(self.mats, asphalt=gravel)
        ys = [side * v for v in (AVENUE_HALF + 22.0, AVENUE_HALF + 120.0)]
        x1 = x0 + 120.0
        loop = R.smooth([(x0, ys[0]), (x1, ys[0]), (x1, ys[1]), (x0, ys[1]), (x0, ys[0])], 2.0)[:-1]  # cyclic: no repeated end
        R.make_road("RV Loop", loop, self.coll, mats, cyclic=True, **{"Width": 6.0, "Sidewalk Width": 0.0, "Centre Line": 0,
                                                                     "Lane Dashes": False})
        R.make_road("RV Entrance", [(x0 + 60, side * AVENUE_HALF), (x0 + 60, ys[0])], self.coll, mats,
                    **{"Width": 6.0, "Sidewalk Width": 0.0, "Centre Line": 0, "Lane Dashes": False})
        self.roads.append((loop, 3.0))
        pad_m = mat("Pad Gravel", (0.62, 0.6, 0.55), rough=0.95)
        L = R.length(loop)
        d = 6.0
        while d < L - 6:
            p, (tx, ty) = R.sample(loop, d)
            n = (ty, -tx) if side > 0 else (-ty, tx)  # outward from the loop
            n = (-n[0], -n[1]) if (p[0] - (x0 + x1) / 2) * n[0] + (p[1] - sum(ys) / 2) * n[1] < 0 else n
            near = (p[0] + n[0] * 3.5, p[1] + n[1] * 3.5)
            if abs(near[0] - (x0 + 60)) > 8 or abs(abs(near[1]) - abs(ys[0])) > 6:
                cx, cy = p[0] + n[0] * 11.0, p[1] + n[1] * 11.0
                rot = math.atan2(n[1], n[0])
                pad = Part()
                pad.box((-7.5, -2.6, -0.04), (7.5, 2.6, 0.02), pad_m, bevel=False)
                po = bpy.data.objects.new("RV Pad", bpy.data.meshes.new("RV Pad"))
                pad.bm.to_mesh(po.data)
                po.data.materials.append(pad_m)
                self.coll.objects.link(po)
                po.location, po.rotation_euler.z = (cx, cy, 0.0), rot
                place(rng.choice(self.rvs), self.coll, (cx, cy, 0.0), rot + (math.pi if rng.random() < 0.5 else 0.0))
                side_dir = (-n[1], n[0])
                place(self.table, self.coll, (cx + side_dir[0] * 4.5, cy + side_dir[1] * 4.5, 0.0), rot)
                self.counts["rv pads"] += 1
            d += 15.0
        office = S.RV_OFFICE
        self.building(office, (x0 + 44, side * (ys[0] / side + 8.0)), facing((0, -side)), (3, 2, 1), 7)
        for _ in range(26):
            place(rng.choice(self.trees), self.coll, (rng.uniform(x0 + 15, x1 - 15), side * rng.uniform(abs(ys[0]) + 18, abs(ys[1]) - 18), 0.0),
                  rng.uniform(0, 6.28), rng.uniform(0.8, 1.15))


def build_suburbs(P, seed, mats, lib):
    """Avenue-side suburbs from x = 110 to 900. Returns (counts, house types placed)."""
    coll = bpy.data.collections.new("Suburbs")
    bpy.context.scene.collection.children.link(coll)
    s = Suburbs(P, seed, mats, lib, coll)
    s.roads.append(([(85.0, 0.0), (900.0, 0.0)], AVENUE_HALF))
    for i, x0 in enumerate((150.0, 300.0, 450.0)):
        s.subdivision(x0, 1, f"Maple Court {i}")
        s.subdivision(x0 + 70.0, -1, f"Willow Run {i}")
    s.supermarket(640.0, 1, 11)
    s.supermarket(700.0, -1, 12)
    s.rv_park(760.0, 1)
    # avenue dressing: median lamps and street trees
    for x in range(110, 900, 45):
        place(s.lamp, coll, (x, 1.2, 0.15), math.pi, 0.8)
        place(s.lamp, coll, (x + 22, -1.2, 0.15), 0.0, 0.8)
    return s.counts, s.house_types


def check_suburbs(counts, house_types):
    assert counts["houses"] >= 60, counts
    assert counts["cul-de-sacs"] >= 12, counts
    assert counts["supermarkets"] == 2, counts
    assert counts["rv pads"] >= 10, counts
    assert len(house_types) == len(S.HOUSES), f"house styles missing: {set(t['name'] for t in S.HOUSES) - house_types}"
    print("suburbs:", counts, sorted(house_types))
