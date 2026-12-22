"""Biome farmland crop generators and baked GLB-safe PBR materials (common 87).

Covers every biome's farmland mix from the settlement-clearings decision (common 73):
  - Temperate: mixed crops (corn/wheat in rural.py), apple orchards (`apple_tree`), hedgerows (`hedgerow_section`)
  - Taiga: hay meadows (`hay_meadow_tuft`)
  - Mediterranean: olive groves (`olive_tree`), vineyard rows (`vineyard_vine`), wheat (in rural.py)
  - Steppe & savanna: big grain fields (`wheat_tuft` + `"grain"` mode), grazing rangeland (`rangeland_tuft`)
  - Tropical: plantation rows (`banana_plant`)
  - Desert: irrigated oasis strips (`date_palm`, `oasis_crop`, `"oasis"` mode with irrigation ditch)

All geometry and PBR textures are 100% procedural (no external scans/downloads) and survive glTF/GLB export
(Principled BSDF with baked sRGB/RGBA BaseColor, ORM packed R=AO/G=Rough/B=Metal, tangent-space Normal,
alphaMode: MASK, doubleSided, canonical KHR_materials_sheen, KHR_materials_clearcoat, KHR_materials_transmission).
"""

import math
import random

import bpy


# ---- shared botanical geometry helpers -------------------------------------------------------------------------------

def _add_curved_frond(
    bm,
    uv_layer,
    mi,
    base,
    azimuth,
    length,
    width,
    rise=0.45,
    droop=0.55,
    segs=5,
    v_fold=0.16,
    twist=0.0,
    width_profile=None,
    r_scale=0.88,
):
    """V-creased arching blade/frond card from `base` with clean [0..1] UVs (v=0 base, v=1 tip)."""
    ca, sa = math.cos(azimuth), math.sin(azimuth)
    left, mid, right = [], [], []
    for j in range(segs + 1):
        t = j / segs
        r_out = length * r_scale * t
        z_cur = base[2] + length * (rise * t - droop * t * t)
        if width_profile is None:
            hw = width * 0.54 * (0.62 + 0.45 * math.sin(math.pi * (0.12 + 0.84 * t)))
        else:
            hw = width * 0.5 * width_profile(t)
        v_lift = v_fold * hw * math.sin(math.pi * (0.15 + 0.85 * t))
        tw = twist * t
        ctw, stw = math.cos(tw), math.sin(tw)
        cx = base[0] + ca * r_out
        cy = base[1] + sa * r_out
        lx = -sa * hw * ctw
        ly = ca * hw * ctw
        lz = hw * stw
        left.append(bm.verts.new((cx + lx, cy + ly, z_cur + v_lift + lz)))
        mid.append(bm.verts.new((cx, cy, z_cur)))
        right.append(bm.verts.new((cx - lx, cy - ly, z_cur + v_lift - lz)))
    for j in range(segs):
        v0, v1 = j / segs, (j + 1) / segs
        f1 = bm.faces.new((left[j], mid[j], mid[j + 1], left[j + 1]))
        f2 = bm.faces.new((mid[j], right[j], right[j + 1], mid[j + 1]))
        for f, (u0, u1) in ((f1, (0.0, 0.5)), (f2, (0.5, 1.0))):
            f.material_index = mi
            f.smooth = True
            for lp, uv in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                lp[uv_layer].uv = uv


def _add_foliage_bough(bm, uv_layer, mi, origin, direction, length, width, roll=0.0, v_fold=0.22, arch=0.16, segs=2):
    """Curved V-folded foliage spray card oriented along 3D `direction` (never reads as a flat billboard)."""
    from mathutils import Vector

    d = Vector(direction)
    if d.length < 1e-6:
        d = Vector((1.0, 0.0, 0.2))
    d.normalize()
    up = Vector((0.0, 0.0, 1.0))
    if abs(d.dot(up)) > 0.94:
        up = Vector((1.0, 0.0, 0.0))
    side = d.cross(up).normalized()
    nrm = side.cross(d).normalized()
    cr, sr = math.cos(roll), math.sin(roll)
    s_rot = side * cr + nrm * sr
    n_rot = nrm * cr - side * sr

    orig = Vector(origin)
    left, mid, right = [], [], []
    for j in range(segs + 1):
        t = j / segs
        # Gentle natural arch + slight outward cup
        center = orig + d * (length * t) + n_rot * (arch * length * math.sin(math.pi * t) - 0.10 * length * t * t)
        hw = width * 0.5 * (0.72 + 0.36 * math.sin(math.pi * (0.15 + 0.78 * t)))
        v_off = n_rot * (v_fold * hw * (0.35 + 0.65 * math.sin(math.pi * t)))
        left.append(bm.verts.new(center - s_rot * hw + v_off))
        mid.append(bm.verts.new(center))
        right.append(bm.verts.new(center + s_rot * hw + v_off))
    for j in range(segs):
        v0, v1 = j / segs, (j + 1) / segs
        f1 = bm.faces.new((left[j], mid[j], mid[j + 1], left[j + 1]))
        f2 = bm.faces.new((mid[j], right[j], right[j + 1], mid[j + 1]))
        for f, (u0, u1) in ((f1, (0.0, 0.5)), (f2, (0.5, 1.0))):
            f.material_index = mi
            f.smooth = True
            for lp, uv in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                lp[uv_layer].uv = uv


def _add_branch(bm, uv_layer, mi, pts, radii, seg=6, cap_start=False, cap_end=True):
    """Tapered woody trunk or branch tube along 3D polyline `pts` with per-point `radii`."""
    import rural

    joints = [(tuple(p), r, r) for p, r in zip(pts, radii)]
    rural._add_tapered_limb(bm, uv_layer, mi, joints, seg=seg, cap_start=cap_start, cap_end=cap_end)


def _uv_grid(sz):
    import numpy as np

    u = (np.arange(sz, dtype=np.float32) + 0.5) / sz
    v = 1.0 - (np.arange(sz, dtype=np.float32) + 0.5) / sz
    return np.meshgrid(u, v)


def _seg_dist(U, V, x0, y0, x1, y1):
    """(dist, t_proj) from every pixel (U, V) to segment (x0, y0) -> (x1, y1)."""
    import numpy as np

    lx, ly = x1 - x0, y1 - y0
    l2 = max(lx * lx + ly * ly, 1e-8)
    t = np.clip(((U - x0) * lx + (V - y0) * ly) / l2, 0.0, 1.0)
    dist = np.hypot(U - (x0 + t * lx), V - (y0 + t * ly))
    return dist, t


def _paint_ovate_leaf(U, V, cx, cy, angle, length, width, serrate=0.0, serrate_freq=18.0, point=0.72):
    """Signed ovate/lanceolate leaf shape returning (mask, height, vein_pattern) in local UV space."""
    import numpy as np

    ca, sa = math.cos(angle), math.sin(angle)
    dx, dy = U - cx, V - cy
    along = dx * ca + dy * sa
    across = -dx * sa + dy * ca
    t = along / max(length, 1e-4)  # 0 at petiole base -> 1 at leaf apex
    t_c = np.clip(t, 0.0, 1.0)
    # Teardrop/ovate width envelope peaking below midpoint and tapering to apex
    half_w = width * 0.5 * np.power(np.maximum(np.sin(math.pi * np.power(np.maximum(t_c, 1e-6), point)), 1e-6), 0.78)
    if serrate > 0.0:
        half_w = half_w * (1.0 + serrate * np.sin(t_c * serrate_freq * math.pi) * np.sin(math.pi * t_c))
    in_t = (t >= -0.02) & (t <= 1.02)
    ad = np.abs(across)
    edge = (half_w - ad) / max(width * 0.06, 0.003)
    mask = np.clip(edge, 0.0, 1.0) * in_t.astype(np.float32)
    # Subtle dome + midrib + angled pinnate lateral veins
    norm_w = np.clip(ad / np.maximum(half_w, 1e-4), 0.0, 1.0)
    dome = np.sqrt(np.maximum(1.0 - norm_w * norm_w, 0.0)) * np.sin(math.pi * t_c)
    midrib = np.exp(-((ad / max(width * 0.065, 0.003)) ** 2)) * (1.0 - 0.55 * t_c)
    lat_phase = (t_c * 14.0 - norm_w * 3.2) * math.pi
    c_v = 0.5 + 0.5 * np.cos(lat_phase)
    lat_v = (c_v * c_v * c_v) * (1.0 - norm_w * 0.5)
    veins = np.clip(midrib * 0.85 + lat_v * 0.35, 0.0, 1.0)
    return mask, dome * mask, veins * mask


def _paint_bark(sz, base_col, crev_col, seed, stretch=(3.2, 0.35), lenticels=0.0, spiral=0.0, rough_base=0.88):
    """Generic procedural fissured bark map builder returning (col, ao, rough, metal, nrm)."""
    import numpy as np
    import bake as BAKE

    U, V = _uv_grid(sz)
    fbm_m = BAKE._tileable_fbm(sz, base_freq=8, octaves=4, seed=seed, stretch=stretch)
    fbm_f = BAKE._tileable_fbm(sz, base_freq=22, octaves=3, seed=seed + 19, stretch=(stretch[0] * 0.7, stretch[1] * 1.4))
    if abs(spiral) > 1e-4:
        # Helical twisted olive-trunk ridges
        ang = (U * 6.0 + V * spiral) * math.tau + fbm_m * 3.8
        ridge = 0.5 + 0.5 * np.sin(ang)
        h = 0.55 * ridge + 0.35 * fbm_m + 0.15 * fbm_f
    else:
        h = 0.65 * fbm_m + 0.35 * fbm_f
    if lenticels > 0.0:
        lent = BAKE._tileable_fbm(sz, base_freq=14, octaves=2, seed=seed + 41, stretch=(0.25, 4.5))
        h = np.clip(h - lenticels * np.clip((lent - 0.62) * 3.0, 0.0, 1.0), 0.0, 1.0)
    crev = np.clip((0.46 - h) / 0.46, 0.0, 1.0)
    b = np.array(base_col, dtype=np.float32).reshape(1, 1, 3)
    c = np.array(crev_col, dtype=np.float32).reshape(1, 1, 3)
    col = b * (0.82 + 0.34 * h[:, :, None]) * (1.0 - crev[:, :, None] * 0.72) + c * (crev[:, :, None] * 0.72)
    ao = np.clip(0.45 + 0.55 * h, 0.35, 1.0)
    rough = np.clip(rough_base + crev * 0.08 - fbm_f * 0.05, 0.72, 0.98)
    metal = np.zeros((sz, sz), dtype=np.float32)
    nrm = BAKE._height_to_normal(h * 0.0085, 0.40, 0.90, strength=1.15)
    return col, ao, rough, metal, nrm


# ---- 1. temperate apple orchard (`apple_tree`) -----------------------------------------------------------------------

def _apple_mats():
    """Lazy-baked GLB-safe PBR materials for temperate apple orchard trees."""
    import numpy as np
    import bake as BAKE
    import rural

    def make_bark():
        return _paint_bark(256, (0.145, 0.112, 0.086), (0.048, 0.038, 0.028), seed=8701, lenticels=0.22, rough_base=0.88)

    def make_foliage():
        sz = 512
        U, V = _uv_grid(sz)
        # Fill background with leaf green (mip-safe: prevents dark alpha-edge halos at 25-40 m)
        leaf_dark = np.array([0.048, 0.125, 0.028], dtype=np.float32)
        leaf_mid = np.array([0.088, 0.195, 0.040], dtype=np.float32)
        leaf_fresh = np.array([0.145, 0.255, 0.048], dtype=np.float32)
        twig_col = np.array([0.125, 0.088, 0.058], dtype=np.float32)
        vein_col = np.array([0.20, 0.28, 0.085], dtype=np.float32)

        col = np.broadcast_to(leaf_mid.reshape(1, 1, 3), (sz, sz, 3)).copy()
        alpha = np.zeros((sz, sz), dtype=np.float32)
        height = np.zeros((sz, sz), dtype=np.float32)
        rough = np.full((sz, sz), 0.48, dtype=np.float32)
        ao = np.full((sz, sz), 0.78, dtype=np.float32)

        # Woody central twig + 2 side forks
        for x0, y0, x1, y1, w0, w1 in (
            (0.50, 0.02, 0.50, 0.86, 0.020, 0.007),
            (0.50, 0.28, 0.24, 0.56, 0.011, 0.005),
            (0.50, 0.36, 0.76, 0.64, 0.011, 0.005),
            (0.50, 0.58, 0.30, 0.82, 0.009, 0.004),
            (0.50, 0.62, 0.70, 0.84, 0.009, 0.004),
        ):
            d, tp = _seg_dist(U, V, x0, y0, x1, y1)
            tw = w0 * (1.0 - tp) + w1 * tp
            m = np.clip((tw - d) / 0.005, 0.0, 1.0)
            col = col * (1.0 - m[:, :, None]) + twig_col.reshape(1, 1, 3) * m[:, :, None]
            alpha = np.maximum(alpha, m)
            height = np.maximum(height, m * 0.35)
            rough = rough * (1.0 - m) + 0.84 * m

        var_n = BAKE._tileable_fbm(sz, base_freq=7, octaves=3, seed=8703)
        # 21 serrated ovate apple leaves packed densely across the twig spray for a lush orchard crown
        leaves = [
            (0.49, 0.14, 2.35, 0.31, 0.17, 0.0), (0.51, 0.16, 0.78, 0.31, 0.17, 0.2),
            (0.42, 0.28, 2.55, 0.30, 0.16, 0.15), (0.58, 0.30, 0.62, 0.30, 0.16, 0.25),
            (0.35, 0.40, 2.68, 0.30, 0.16, 0.3), (0.24, 0.52, 2.15, 0.28, 0.15, 0.7),
            (0.34, 0.48, 1.35, 0.29, 0.16, 0.5), (0.65, 0.46, 0.46, 0.30, 0.16, 0.2),
            (0.76, 0.58, 0.92, 0.28, 0.15, 0.75), (0.62, 0.54, 1.72, 0.29, 0.16, 0.45),
            (0.48, 0.44, 2.10, 0.29, 0.16, 0.35), (0.52, 0.50, 0.95, 0.29, 0.16, 0.5),
            (0.40, 0.62, 2.40, 0.28, 0.15, 0.55), (0.60, 0.64, 0.72, 0.28, 0.15, 0.55),
            (0.36, 0.70, 2.25, 0.27, 0.15, 0.65), (0.28, 0.78, 1.85, 0.25, 0.14, 0.85),
            (0.64, 0.72, 0.88, 0.27, 0.15, 0.65), (0.72, 0.80, 1.25, 0.25, 0.14, 0.85),
            (0.48, 0.72, 1.92, 0.26, 0.14, 0.75), (0.52, 0.74, 1.20, 0.26, 0.14, 0.80),
            (0.50, 0.80, 1.57, 0.26, 0.14, 0.95),
        ]
        for idx, (cx, cy, ang, ln, wd, freshness) in enumerate(leaves):
            m, dome, veins = _paint_ovate_leaf(U, V, cx, cy, ang, ln, wd, serrate=0.07, serrate_freq=20.0, point=0.72)
            base_c = leaf_dark * (1.0 - freshness * 0.6) + leaf_fresh * (freshness * 0.6)
            shade = (0.78 + 0.36 * var_n + 0.16 * dome)[:, :, None]
            lc = base_c.reshape(1, 1, 3) * shade * (1.0 - veins[:, :, None] * 0.42) + vein_col.reshape(1, 1, 3) * (veins[:, :, None] * 0.42)
            col = col * (1.0 - m[:, :, None]) + lc * m[:, :, None]
            alpha = np.maximum(alpha, m)
            h_leaf = (0.35 + 0.04 * (idx % 4) + 0.45 * dome + 0.20 * veins) * m
            height = np.where(m > 0.3, np.maximum(height * 0.85, h_leaf), height)
            ao = np.where(m > 0.3, np.clip(0.58 + 0.42 * dome, 0.48, 1.0), ao)
            rough = np.where(m > 0.3, np.clip(0.42 + 0.12 * (1.0 - dome) + 0.06 * var_n, 0.34, 0.62), rough)

        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(height * 0.005, 0.38, 0.42, strength=1.05)
        return col, ao, rough, metal, nrm, alpha

    def make_fruit():
        sz = 256
        U, V = _uv_grid(sz)
        stripes = BAKE._tileable_fbm(sz, base_freq=10, octaves=3, seed=8709, stretch=(3.5, 0.4))
        dots = BAKE._tileable_fbm(sz, base_freq=36, octaves=2, seed=8711)
        blush = np.clip(0.5 + 0.5 * np.sin(U * math.tau + 0.8) * np.sin(V * math.pi), 0.0, 1.0)
        red = np.array([0.46, 0.032, 0.022], dtype=np.float32).reshape(1, 1, 3)
        gold = np.array([0.52, 0.32, 0.045], dtype=np.float32).reshape(1, 1, 3)
        speck = np.array([0.62, 0.48, 0.18], dtype=np.float32).reshape(1, 1, 3)
        mix_r = np.clip(0.35 + 0.65 * blush + 0.25 * (stripes - 0.5), 0.0, 1.0)[:, :, None]
        col = gold * (1.0 - mix_r) + red * mix_r
        dot_m = np.clip((dots - 0.72) * 5.0, 0.0, 0.45)[:, :, None]
        col = col * (1.0 - dot_m) + speck * dot_m
        # Dark stem/calyx ends at poles
        poles = np.clip((0.12 - np.minimum(V, 1.0 - V)) / 0.12, 0.0, 1.0)[:, :, None]
        col = col * (1.0 - poles * 0.45) + np.array([0.14, 0.12, 0.04], dtype=np.float32).reshape(1, 1, 3) * (poles * 0.45)
        ao = np.clip(0.78 + 0.22 * np.sin(V * math.pi), 0.55, 1.0)
        rough = np.clip(0.24 + 0.10 * dots, 0.18, 0.40)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(dots * 0.0005, 0.12, 0.12, strength=0.45)
        return col, ao, rough, metal, nrm

    bark_m = rural._baked_organic_mat("Apple Bark PBR", make_bark, None, None, None, None, size=256, tag="rural87v3", normal_strength=0.90)
    fol_m = rural._baked_organic_mat(
        "Apple Foliage Alpha", make_foliage, None, None, None, None,
        size=512, alpha_map=True, alpha_cutoff=0.44, double_sided=True,
        transmission=0.10, spec_level=0.52, normal_strength=0.80, tag="rural87v3",
    )
    fruit_m = rural._baked_organic_mat(
        "Apple Fruit PBR", make_fruit, None, None, None, None,
        size=256, coat=0.42, coat_rough=0.14, normal_strength=0.45, tag="rural87v3",
    )
    return bark_m, fol_m, fruit_m


def apple_tree(coll, name="Apple Tree", seed=1):
    """Pruned temperate orchard apple tree (~3.8 m tall): gnarled trunk, open-vase scaffold limbs,
    layered serrated-leaf foliage boughs, and hanging crimson-gold apples."""
    import bmesh
    from mathutils import Vector
    import rural

    rng = random.Random(seed)
    bark_m, fol_m, fruit_m = _apple_mats()
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = [bark_m, fol_m, fruit_m]
    m_bark, m_fol, m_fruit = 0, 1, 2

    # 1. Buttressed orchard trunk rising to ~1.05 m with gentle organic lean
    lean_a = rng.uniform(0.0, math.tau)
    lx, ly = math.cos(lean_a) * 0.08, math.sin(lean_a) * 0.08
    trunk_pts = [
        Vector((0.0, 0.0, -0.02)),
        Vector((lx * 0.25, ly * 0.25, 0.28)),
        Vector((lx * 0.65, ly * 0.65, 0.66)),
        Vector((lx, ly, 1.08)),
    ]
    _add_branch(bm, uv_layer, m_bark, trunk_pts, [0.155, 0.118, 0.105, 0.095], seg=8, cap_start=False, cap_end=True)

    # 2. 5 spreading open-vase scaffold limbs + 10 secondary branches
    crown_hub = trunk_pts[-1]
    canopy_nodes = []
    n_scaf = 5
    base_az = rng.uniform(0.0, math.tau)
    for i in range(n_scaf):
        az = base_az + i * math.tau / n_scaf + rng.uniform(-0.24, 0.24)
        ca, sa = math.cos(az), math.sin(az)
        span = rng.uniform(1.15, 1.48)
        top_z = rng.uniform(2.55, 3.05)
        p0 = crown_hub + Vector((ca * 0.03, sa * 0.03, -0.05))
        p1 = crown_hub + Vector((ca * span * 0.42, sa * span * 0.42, (top_z - crown_hub.z) * 0.48))
        p2 = crown_hub + Vector((ca * span * 0.78, sa * span * 0.78, (top_z - crown_hub.z) * 0.82))
        p3 = crown_hub + Vector((ca * span, sa * span, top_z - crown_hub.z))
        _add_branch(bm, uv_layer, m_bark, [p0, p1, p2, p3], [0.068, 0.052, 0.036, 0.020], seg=6, cap_end=True)
        canopy_nodes.append((p2, Vector((ca, sa, 0.35)).normalized()))
        canopy_nodes.append((p3, Vector((ca, sa, 0.20)).normalized()))

        # Two secondary sub-branches per scaffold limb
        for side_s in (-1.0, 1.0):
            saz = az + side_s * rng.uniform(0.45, 0.78)
            sca, ssa = math.cos(saz), math.sin(saz)
            s_len = rng.uniform(0.68, 0.96)
            s_base = p1 if side_s < 0 else p2
            sp1 = s_base + Vector((sca * s_len * 0.55, ssa * s_len * 0.55, s_len * rng.uniform(0.32, 0.58)))
            sp2 = s_base + Vector((sca * s_len, ssa * s_len, s_len * rng.uniform(0.45, 0.78)))
            _add_branch(bm, uv_layer, m_bark, [s_base, sp1, sp2], [0.034, 0.022, 0.012], seg=5, cap_end=True)
            canopy_nodes.append((sp2, Vector((sca, ssa, 0.30)).normalized()))

    # Central upper leader branch to fill the dome top
    leader_top = crown_hub + Vector((rng.uniform(-0.18, 0.18), rng.uniform(-0.18, 0.18), rng.uniform(2.15, 2.45)))
    leader_mid = crown_hub.lerp(leader_top, 0.52) + Vector((rng.uniform(-0.12, 0.12), rng.uniform(-0.12, 0.12), 0.0))
    _add_branch(bm, uv_layer, m_bark, [crown_hub, leader_mid, leader_top], [0.056, 0.036, 0.016], seg=5, cap_end=True)
    canopy_nodes.append((leader_top, Vector((0.0, 0.0, 1.0))))
    canopy_nodes.append((leader_mid + Vector((0.0, 0.0, 0.45)), Vector((0.2, -0.2, 0.9)).normalized()))

    # 3. Layered V-folded apple foliage spray boughs + tucked hanging apples
    for idx, (pt, out_dir) in enumerate(canopy_nodes):
        n_boughs = 6 if idx < len(canopy_nodes) - 2 else 7
        for k in range(n_boughs):
            baz = math.atan2(out_dir.y, out_dir.x) + k * (math.tau / n_boughs) + rng.uniform(-0.35, 0.35)
            el = rng.uniform(-0.18, 0.72)
            bdir = Vector((math.cos(baz) * math.cos(el), math.sin(baz) * math.cos(el), math.sin(el)))
            orig = pt + Vector((rng.uniform(-0.24, 0.24), rng.uniform(-0.24, 0.24), rng.uniform(-0.16, 0.22)))
            _add_foliage_bough(
                bm, uv_layer, m_fol, orig, bdir,
                length=rng.uniform(0.88, 1.28), width=rng.uniform(0.76, 1.08),
                roll=rng.uniform(-0.75, 0.75), v_fold=0.24, arch=0.20, segs=2,
            )
        # 1-2 glossy red apples hanging naturally just below the outer canopy boughs
        if pt.z > 1.75:
            for a_i in range(2 if idx % 2 == 0 else 1):
                ap = pt + Vector((rng.uniform(-0.32, 0.32), rng.uniform(-0.32, 0.32), rng.uniform(-0.22, 0.04)))
                ar = rng.uniform(0.046, 0.056)
                rural._add_uv_ellipsoid(bm, uv_layer, m_fruit, ap, (ar, ar, ar * 0.92), seg_u=6, seg_v=5)

    return rural._finalize_organic_bm(bm, mats, name, coll)


# ---- 2. temperate hedgerow (`hedgerow_section`) ----------------------------------------------------------------------

def _hedgerow_mats():
    """Lazy-baked GLB-safe PBR materials for temperate hawthorn & bramble field hedgerows."""
    import numpy as np
    import bake as BAKE
    import rural

    def make_bark():
        return _paint_bark(256, (0.115, 0.095, 0.072), (0.040, 0.035, 0.025), seed=8721, rough_base=0.90)

    def make_foliage():
        sz = 512
        U, V = _uv_grid(sz)
        haw_dark = np.array([0.038, 0.105, 0.024], dtype=np.float32)
        haw_mid = np.array([0.068, 0.155, 0.034], dtype=np.float32)
        bramble = np.array([0.115, 0.150, 0.036], dtype=np.float32)
        twig_c = np.array([0.11, 0.082, 0.055], dtype=np.float32)
        berry_c = np.array([0.44, 0.035, 0.028], dtype=np.float32)

        col = np.broadcast_to(haw_mid.reshape(1, 1, 3), (sz, sz, 3)).copy()
        alpha = np.zeros((sz, sz), dtype=np.float32)
        height = np.zeros((sz, sz), dtype=np.float32)
        rough = np.full((sz, sz), 0.54, dtype=np.float32)
        ao = np.full((sz, sz), 0.72, dtype=np.float32)

        # Intertwined thorny hawthorn twigs
        for x0, y0, x1, y1, w0, w1 in (
            (0.48, 0.02, 0.52, 0.90, 0.018, 0.006),
            (0.49, 0.22, 0.18, 0.54, 0.011, 0.005),
            (0.51, 0.28, 0.82, 0.58, 0.011, 0.005),
            (0.50, 0.52, 0.24, 0.82, 0.009, 0.004),
            (0.51, 0.56, 0.78, 0.84, 0.009, 0.004),
        ):
            d, tp = _seg_dist(U, V, x0, y0, x1, y1)
            tw = w0 * (1.0 - tp) + w1 * tp
            m = np.clip((tw - d) / 0.004, 0.0, 1.0)
            col = col * (1.0 - m[:, :, None]) + twig_c.reshape(1, 1, 3) * m[:, :, None]
            alpha = np.maximum(alpha, m)
            height = np.maximum(height, m * 0.30)
            rough = rough * (1.0 - m) + 0.86 * m

        var_n = BAKE._tileable_fbm(sz, base_freq=9, octaves=3, seed=8723)
        # 18 deeply lobed hawthorn & serrated bramble leaves packed densely
        rng = random.Random(8725)
        leaf_specs = [
            (0.48, 0.14, 2.3), (0.53, 0.16, 0.7), (0.34, 0.36, 2.6), (0.24, 0.48, 2.0),
            (0.42, 0.38, 1.5), (0.64, 0.40, 0.5), (0.76, 0.52, 1.0), (0.58, 0.46, 1.7),
            (0.44, 0.56, 2.2), (0.56, 0.58, 0.9), (0.32, 0.68, 2.5), (0.26, 0.78, 1.8),
            (0.46, 0.74, 1.9), (0.66, 0.68, 0.6), (0.74, 0.78, 1.2), (0.54, 0.78, 1.3),
            (0.48, 0.84, 1.65), (0.52, 0.28, 1.2),
        ]
        for idx, (cx, cy, ang) in enumerate(leaf_specs):
            ln = rng.uniform(0.20, 0.26)
            wd = rng.uniform(0.13, 0.18)
            # Deeply lobed hawthorn margin (strong low-frequency serration)
            m, dome, veins = _paint_ovate_leaf(U, V, cx, cy, ang, ln, wd, serrate=0.20, serrate_freq=7.0, point=0.68)
            mix_b = 0.0 if idx % 3 else 0.55
            base_c = (haw_dark if idx % 2 == 0 else haw_mid) * (1.0 - mix_b) + bramble * mix_b
            lc = base_c.reshape(1, 1, 3) * (0.76 + 0.38 * var_n + 0.18 * dome)[:, :, None] * (1.0 + 0.18 * veins[:, :, None])
            col = col * (1.0 - m[:, :, None]) + lc * m[:, :, None]
            alpha = np.maximum(alpha, m)
            height = np.where(m > 0.3, np.maximum(height * 0.85, (0.30 + 0.50 * dome + 0.18 * veins) * m), height)
            ao = np.where(m > 0.3, np.clip(0.52 + 0.48 * dome, 0.42, 1.0), ao)
            rough = np.where(m > 0.3, np.clip(0.50 + 0.14 * (1.0 - dome), 0.38, 0.70), rough)

        # Small clusters of glossy crimson hawthorn berries (haws)
        for bx, by in ((0.45, 0.33), (0.48, 0.35), (0.56, 0.52), (0.59, 0.54), (0.42, 0.64), (0.45, 0.66), (0.62, 0.70)):
            bd = np.hypot(U - bx, V - by)
            bm = np.clip((0.024 - bd) / 0.005, 0.0, 1.0)
            bh = np.sqrt(np.maximum(1.0 - (bd / 0.024) ** 2, 0.0))
            col = col * (1.0 - bm[:, :, None]) + berry_c.reshape(1, 1, 3) * (0.75 + 0.40 * bh[:, :, None]) * bm[:, :, None]
            alpha = np.maximum(alpha, bm)
            height = np.where(bm > 0.3, np.maximum(height, 0.90 * bh), height)
            rough = np.where(bm > 0.3, 0.24, rough)

        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(height * 0.0055, 0.40, 0.44, strength=1.10)
        return col, ao, rough, metal, nrm, alpha

    bark_m = rural._baked_organic_mat("Hedgerow Bark PBR", make_bark, None, None, None, None, size=256, tag="rural87v3")
    fol_m = rural._baked_organic_mat(
        "Hedgerow Foliage Alpha", make_foliage, None, None, None, None,
        size=512, alpha_map=True, alpha_cutoff=0.44, double_sided=True,
        transmission=0.08, normal_strength=0.85, tag="rural87v3",
    )
    return bark_m, fol_m


def hedgerow_section(coll, name="Hedgerow", seed=1, length=3.0):
    """Temperate field-boundary hedgerow bay (3.0 m × 1.45 m × 1.80 m): tangled hawthorn & bramble stems
    and billowing layered foliage boughs with hawthorn berries; tiles seamlessly end-to-end along X."""
    import bmesh
    from mathutils import Vector
    import rural

    rng = random.Random(seed)
    bark_m, fol_m = _hedgerow_mats()
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = [bark_m, fol_m]
    m_bark, m_fol = 0, 1

    half_l = length * 0.5
    # 1. 9 gnarled woody hawthorn/bramble stems intertwined along the 3 m bay
    for i in range(9):
        x0 = -half_l * 0.90 + (i + 0.5) * (length * 0.90 / 9.0) + rng.uniform(-0.10, 0.10)
        y0 = rng.uniform(-0.22, 0.22)
        h = rng.uniform(1.15, 1.55)
        lean_x = rng.uniform(-0.26, 0.26)
        lean_y = rng.uniform(-0.34, 0.34)
        pts = [
            Vector((x0, y0, -0.02)),
            Vector((x0 + lean_x * 0.35, y0 + lean_y * 0.45, h * 0.36)),
            Vector((x0 + lean_x * 0.78, y0 + lean_y * 0.85, h * 0.72)),
            Vector((x0 + lean_x, y0 + lean_y, h)),
        ]
        _add_branch(bm, uv_layer, m_bark, pts, [0.038, 0.028, 0.018, 0.009], seg=5, cap_end=True)

        # Arching bramble cane shooting outward from lower stem
        if i % 2 == 0:
            side = -1.0 if (i % 4 == 0) else 1.0
            cpts = [
                pts[1],
                pts[1] + Vector((rng.uniform(-0.18, 0.18), side * 0.36, 0.42)),
                pts[1] + Vector((rng.uniform(-0.24, 0.24), side * 0.62, 0.16)),
            ]
            _add_branch(bm, uv_layer, m_bark, cpts, [0.014, 0.010, 0.006], seg=4, cap_end=True)

    # 2. 80 layered V-folded hawthorn/bramble foliage boughs forming a thick impenetrable living hedgerow
    n_x = 16
    for ix in range(n_x):
        u_f = (ix + 0.5) / n_x
        x_base = -half_l + u_f * length
        crest_z = 1.52 + 0.22 * math.sin(u_f * math.tau * 1.5 + seed) + rng.uniform(-0.10, 0.12)
        for tier in range(5):
            z_f = (tier + 0.20) / 5.0
            z = 0.08 + z_f * (crest_z - 0.08)
            width_y = 0.56 * (1.0 - 0.28 * (z_f ** 1.6))
            side = (-1.0 if (ix + tier) % 2 == 0 else 1.0) if tier < 4 else rng.uniform(-0.6, 0.6)
            orig = Vector((x_base + rng.uniform(-0.14, 0.14), side * width_y * 0.34, z))
            if tier == 4:
                bdir = Vector((rng.uniform(-0.45, 0.45), rng.uniform(-0.55, 0.55), rng.uniform(0.55, 0.95)))
            else:
                bdir = Vector((rng.uniform(-0.55, 0.55), side * rng.uniform(0.55, 0.95), rng.uniform(-0.08, 0.52)))
            _add_foliage_bough(
                bm, uv_layer, m_fol, orig, bdir,
                length=rng.uniform(0.66, 0.92), width=rng.uniform(0.58, 0.80),
                roll=rng.uniform(-0.7, 0.7), v_fold=0.24, arch=0.16, segs=2,
            )

    return rural._finalize_organic_bm(bm, mats, name, coll)


# ---- 3. taiga hay meadow (`hay_meadow_tuft`) -------------------------------------------------------------------------

def _hay_meadow_mats():
    """Lazy-baked GLB-safe PBR materials for lush boreal/taiga timothy & clover hay meadows."""
    import numpy as np
    import bake as BAKE
    import rural

    def make_grass():
        sz = 512
        U, V = _uv_grid(sz)
        deep_g = np.array([0.042, 0.135, 0.032], dtype=np.float32)
        mid_g = np.array([0.095, 0.215, 0.044], dtype=np.float32)
        tip_g = np.array([0.24, 0.29, 0.068], dtype=np.float32)

        col = np.broadcast_to(mid_g.reshape(1, 1, 3), (sz, sz, 3)).copy()
        alpha = np.zeros((sz, sz), dtype=np.float32)
        height = np.zeros((sz, sz), dtype=np.float32)
        var_n = BAKE._tileable_fbm(sz, base_freq=8, octaves=3, seed=8731)

        # 7 slender arching meadow grass blades in one alpha card
        blades = [
            (0.14, 0.00, 0.06, 0.76, 0.048, -0.05),
            (0.26, 0.00, 0.20, 0.90, 0.052, -0.04),
            (0.38, 0.00, 0.35, 0.96, 0.054, -0.02),
            (0.50, 0.00, 0.51, 0.98, 0.056, 0.01),
            (0.62, 0.00, 0.67, 0.94, 0.054, 0.03),
            (0.74, 0.00, 0.82, 0.86, 0.050, 0.05),
            (0.86, 0.00, 0.93, 0.74, 0.046, 0.06),
        ]
        for x0, y0, x1, y1, bw, bend in blades:
            t = np.clip((V - y0) / max(y1 - y0, 1e-4), 0.0, 1.0)
            cx = x0 * (1.0 - t) + x1 * t + bend * np.sin(math.pi * t)
            hw = bw * (1.0 - 0.78 * np.power(np.maximum(t, 1e-6), 1.35))
            d = np.abs(U - cx)
            m = np.clip((hw - d) / 0.006, 0.0, 1.0) * (V <= y1).astype(np.float32)
            rib = np.exp(-((d / np.maximum(hw * 0.22, 0.002)) ** 2))
            vein = 0.5 + 0.5 * np.sin(d * 240.0 * math.pi)
            g_t = np.clip((t - 0.15) / 0.85, 0.0, 1.0)[:, :, None]
            bc = deep_g.reshape(1, 1, 3) * (1.0 - g_t) + mid_g.reshape(1, 1, 3) * g_t
            tip_t = np.clip((t - 0.72) / 0.28, 0.0, 1.0)[:, :, None]
            bc = bc * (1.0 - tip_t * 0.55) + tip_g.reshape(1, 1, 3) * (tip_t * 0.55)
            bc = bc * (0.82 + 0.24 * var_n[:, :, None] + 0.12 * vein[:, :, None])
            col = col * (1.0 - m[:, :, None]) + bc * m[:, :, None]
            alpha = np.maximum(alpha, m)
            height = np.maximum(height, (0.35 + 0.45 * rib + 0.20 * vein) * m)

        ao = np.clip(0.55 + 0.45 * V, 0.45, 1.0)
        rough = np.clip(0.52 + 0.14 * (1.0 - height) + 0.10 * V, 0.42, 0.78)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(height * 0.0024, 0.18, 0.65, strength=0.95)
        return col, ao, rough, metal, nrm, alpha

    def make_plume():
        sz = 512
        U, V = _uv_grid(sz)
        plume_g = np.array([0.24, 0.30, 0.11], dtype=np.float32)
        plume_t = np.array([0.46, 0.42, 0.20], dtype=np.float32)
        col = np.broadcast_to(plume_t.reshape(1, 1, 3), (sz, sz, 3)).copy()
        alpha = np.zeros((sz, sz), dtype=np.float32)
        height = np.zeros((sz, sz), dtype=np.float32)

        # Central slender green-straw rachis
        d_st = np.abs(U - 0.5)
        st_m = np.clip((0.022 * (1.0 - 0.55 * V) - d_st) / 0.008, 0.0, 1.0) * (V < 0.94)
        alpha = np.maximum(alpha, st_m)
        height = np.maximum(height, st_m * 0.45)

        # Soft feathery fescue/timothy panicle spikelets branching upward
        rng = random.Random(8735)
        for i in range(34):
            t = i / 33.0
            side = -1.0 if i % 2 == 0 else 1.0
            vy = 0.08 + t * 0.84
            env = math.sin(math.pi * (0.08 + 0.90 * t)) ** 0.75
            reach = (0.14 + 0.18 * env) * rng.uniform(0.78, 1.15)
            d, tp = _seg_dist(U, V, 0.5, vy, 0.5 + side * reach, min(0.98, vy + 0.08 + 0.05 * env))
            sw = 0.022 * (0.45 + 0.85 * np.sin(math.pi * tp)) * (0.65 + 0.35 * env)
            m = np.clip((sw - d) / 0.008, 0.0, 1.0)
            alpha = np.maximum(alpha, m)
            height = np.maximum(height, m * (0.55 + 0.45 * np.sin(math.pi * tp)))

        grain = BAKE._tileable_fbm(sz, base_freq=24, octaves=2, seed=8737)
        gt = np.clip((V - 0.20) / 0.75, 0.0, 1.0)[:, :, None]
        col = (plume_g.reshape(1, 1, 3) * (1.0 - gt) + plume_t.reshape(1, 1, 3) * gt) * (0.78 + 0.38 * grain[:, :, None])
        ao = np.clip(0.55 + 0.45 * height, 0.45, 1.0)
        rough = np.full((sz, sz), 0.78, dtype=np.float32)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(height * 0.0028 + grain * 0.0008, 0.08, 0.22, strength=0.95)
        return col, ao, rough, metal, nrm, alpha

    def make_clover():
        sz = 128
        U, V = _uv_grid(sz)
        fl = BAKE._tileable_fbm(sz, base_freq=18, octaves=2, seed=8739)
        cream = np.array([0.74, 0.70, 0.58], dtype=np.float32).reshape(1, 1, 3)
        rose = np.array([0.46, 0.24, 0.36], dtype=np.float32).reshape(1, 1, 3)
        mix_v = np.clip((V - 0.35) * 1.4, 0.0, 1.0)[:, :, None]
        col = (rose * (1.0 - mix_v * 0.55) + cream * (mix_v * 0.55)) * (0.82 + 0.32 * fl[:, :, None])
        ao = np.clip(0.65 + 0.35 * fl, 0.50, 1.0)
        rough = np.full((sz, sz), 0.74, dtype=np.float32)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(fl * 0.002, 0.04, 0.04, strength=0.80)
        return col, ao, rough, metal, nrm

    grass_m = rural._baked_organic_mat(
        "Hay Meadow Grass Alpha", make_grass, None, None, None, None,
        size=512, alpha_map=True, alpha_cutoff=0.42, double_sided=True,
        transmission=0.14, sheen=0.20, normal_strength=0.75, tag="rural87v3",
    )
    plume_m = rural._baked_organic_mat(
        "Hay Meadow Plume Alpha", make_plume, None, None, None, None,
        size=512, alpha_map=True, alpha_cutoff=0.40, double_sided=True,
        sheen=0.30, normal_strength=0.75, tag="rural87v3",
    )
    clover_m = rural._baked_organic_mat(
        "Meadow Clover PBR", make_clover, None, None, None, None,
        size=128, sheen=0.28, normal_strength=0.60, tag="rural87v3",
    )
    return grass_m, plume_m, clover_m


def hay_meadow_tuft(coll, name="Hay Meadow Tuft", seed=1):
    """Taiga / boreal hay meadow clump (~0.88 m tall): dense arching green meadow grass ribbons,
    feathery timothy/fescue seed plumes on tubular stems, and subtle meadow clover blossoms."""
    import bmesh
    from mathutils import Vector
    import rural

    rng = random.Random(seed)
    grass_m, plume_m, clover_m = _hay_meadow_mats()
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = [grass_m, plume_m, clover_m]
    m_grass, m_plume, m_clover = 0, 1, 2

    wind_a = rng.uniform(0.0, math.tau)
    wc, ws = math.cos(wind_a), math.sin(wind_a)

    # 1. 18 lush arching multi-blade meadow grass ribbons filling the lower/mid sward
    for i in range(18):
        rad = 0.21 * math.sqrt((i + 0.5) / 18.0)
        ang = i * 2.39996 + rng.uniform(-0.28, 0.28)
        bx, by = rad * math.cos(ang), rad * math.sin(ang)
        az = ang + rng.uniform(-0.55, 0.55)
        _add_curved_frond(
            bm, uv_layer, m_grass, (bx, by, 0.0), az,
            length=rng.uniform(0.46, 0.72), width=rng.uniform(0.18, 0.26),
            rise=rng.uniform(0.82, 1.05), droop=rng.uniform(0.42, 0.65),
            segs=3, v_fold=0.20, twist=rng.uniform(-0.25, 0.25), r_scale=0.62,
        )

    # 2. 12 slender tubular meadow culms with attached feathery timothy/fescue plumes
    for i in range(12):
        rad = 0.18 * math.sqrt((i + 0.5) / 12.0)
        ang = i * 2.39996 + 0.8 + rng.uniform(-0.3, 0.3)
        x0, y0 = rad * math.cos(ang), rad * math.sin(ang)
        h = rng.uniform(0.62, 0.82)
        bend_a = math.atan2(y0 + 0.10 * ws, x0 + 0.10 * wc) + rng.uniform(-0.5, 0.5)
        bc, bs = math.cos(bend_a), math.sin(bend_a)
        bend_r = rng.uniform(0.07, 0.16)
        pts = [Vector((x0 + bc * bend_r * (k / 3.0) ** 1.8, y0 + bs * bend_r * (k / 3.0) ** 1.8, h * (k / 3.0))) for k in range(4)]
        _add_branch(bm, uv_layer, m_grass, pts, [0.0036, 0.0030, 0.0024, 0.0018], seg=3, cap_end=False)

        tang = (pts[-1] - pts[-2]).normalized()
        p_dir = (tang + Vector((bc * 0.22, bs * 0.22, 0.15))).normalized()
        lat1 = Vector((-bs, bc, 0.0))
        lat2 = p_dir.cross(lat1).normalized()
        p_len = rng.uniform(0.15, 0.21)
        p_w = rng.uniform(0.048, 0.068)
        p0 = pts[-1] - tang * 0.012
        p1 = p0 + p_dir * (p_len * 0.55)
        p2 = p1 + (p_dir + Vector((bc * 0.22, bs * 0.22, -0.14))).normalized() * (p_len * 0.45)
        for ax in (lat1, lat2):
            hw = p_w * 0.5
            vl = [bm.verts.new(p - ax * hw) for p in (p0, p1, p2)]
            vr = [bm.verts.new(p + ax * hw) for p in (p0, p1, p2)]
            for j in range(2):
                f = bm.faces.new((vl[j], vr[j], vr[j + 1], vl[j + 1]))
                f.material_index = m_plume
                f.smooth = True
                for lp, uv in zip(f.loops, ((0.0, j * 0.5), (1.0, j * 0.5), (1.0, (j + 1) * 0.5), (0.0, (j + 1) * 0.5))):
                    lp[uv_layer].uv = uv

    # 3. 4 subtle meadow clover blossom heads at mid-canopy
    for i in range(4):
        ca = i * math.tau / 4.0 + rng.uniform(-0.4, 0.4)
        cr = rng.uniform(0.08, 0.19)
        ch = rng.uniform(0.36, 0.52)
        p_base = Vector((cr * math.cos(ca), cr * math.sin(ca), 0.0))
        p_top = Vector((cr * 1.25 * math.cos(ca), cr * 1.25 * math.sin(ca), ch))
        _add_branch(bm, uv_layer, m_grass, [p_base, p_base.lerp(p_top, 0.5) + Vector((0, 0, 0.03)), p_top],
                    [0.0028, 0.0022, 0.0018], seg=3, cap_end=False)
        rural._add_uv_ellipsoid(bm, uv_layer, m_clover, p_top, (0.017, 0.017, 0.014), seg_u=6, seg_v=4)

    return rural._finalize_organic_bm(bm, mats, name, coll)


# ---- 4. mediterranean olive grove (`olive_tree`) ---------------------------------------------------------------------

def _olive_mats():
    """Lazy-baked GLB-safe PBR materials for Mediterranean orchard olive trees."""
    import numpy as np
    import bake as BAKE
    import rural

    def make_bark():
        # Silvery ash-grey twisted helical olive bark
        return _paint_bark(256, (0.245, 0.228, 0.200), (0.072, 0.065, 0.056), seed=8741,
                           stretch=(2.6, 0.40), spiral=1.8, rough_base=0.92)

    def make_foliage():
        sz = 512
        U, V = _uv_grid(sz)
        upper_c = np.array([0.068, 0.108, 0.048], dtype=np.float32)   # muted dark olive upper surface
        silver_c = np.array([0.235, 0.275, 0.205], dtype=np.float32)  # iconic silvery-sage underside!
        twig_c = np.array([0.21, 0.19, 0.16], dtype=np.float32)
        olive_g = np.array([0.14, 0.21, 0.055], dtype=np.float32)
        olive_p = np.array([0.075, 0.042, 0.062], dtype=np.float32)

        mid_bg = 0.55 * upper_c + 0.45 * silver_c
        col = np.broadcast_to(mid_bg.reshape(1, 1, 3), (sz, sz, 3)).copy()
        alpha = np.zeros((sz, sz), dtype=np.float32)
        height = np.zeros((sz, sz), dtype=np.float32)
        rough = np.full((sz, sz), 0.58, dtype=np.float32)
        ao = np.full((sz, sz), 0.78, dtype=np.float32)

        # Delicate pale grey-brown olive twigs
        for x0, y0, x1, y1, w0, w1 in (
            (0.50, 0.02, 0.50, 0.90, 0.014, 0.005),
            (0.50, 0.24, 0.22, 0.62, 0.009, 0.004),
            (0.50, 0.30, 0.78, 0.66, 0.009, 0.004),
            (0.50, 0.54, 0.30, 0.86, 0.007, 0.003),
            (0.50, 0.58, 0.70, 0.88, 0.007, 0.003),
        ):
            d, tp = _seg_dist(U, V, x0, y0, x1, y1)
            m = np.clip((w0 * (1.0 - tp) + w1 * tp - d) / 0.004, 0.0, 1.0)
            col = col * (1.0 - m[:, :, None]) + twig_c.reshape(1, 1, 3) * m[:, :, None]
            alpha = np.maximum(alpha, m)
            height = np.maximum(height, m * 0.28)

        var_n = BAKE._tileable_fbm(sz, base_freq=9, octaves=3, seed=8743)
        # 36 opposite-paired narrow lanceolate olive leaves (alternating deep olive upper & silvery sage underside)
        shoots = [
            (0.50, 0.06, 0.50, 0.90, 9),
            (0.46, 0.24, 0.18, 0.64, 7),
            (0.54, 0.28, 0.82, 0.68, 7),
            (0.48, 0.52, 0.26, 0.88, 6),
            (0.52, 0.56, 0.74, 0.90, 6),
        ]
        leaf_idx = 0
        for x0, y0, x1, y1, count in shoots:
            sa = math.atan2(y1 - y0, x1 - x0)
            for k in range(count):
                t = (k + 0.35) / count
                px, py = x0 + (x1 - x0) * t, y0 + (y1 - y0) * t
                for side in (-1.0, 1.0):
                    leaf_idx += 1
                    ang = sa + side * 0.76 + (0.14 if (leaf_idx % 3 == 0) else -0.08)
                    ln = 0.185 + 0.028 * math.sin(leaf_idx * 1.9)
                    wd = 0.054
                    m, dome, veins = _paint_ovate_leaf(U, V, px, py, ang, ln, wd, serrate=0.0, point=0.82)
                    is_silv = (leaf_idx % 5 in (1, 3))
                    base_c = silver_c if is_silv else upper_c
                    lc = base_c.reshape(1, 1, 3) * (0.82 + 0.30 * var_n + 0.16 * dome)[:, :, None] * (1.0 + 0.12 * veins[:, :, None])
                    col = col * (1.0 - m[:, :, None]) + lc * m[:, :, None]
                    alpha = np.maximum(alpha, m)
                    height = np.where(m > 0.3, np.maximum(height * 0.85, (0.28 + 0.52 * dome) * m), height)
                    ao = np.where(m > 0.3, np.clip(0.62 + 0.38 * dome, 0.50, 1.0), ao)
                    rough = np.where(m > 0.3, 0.64 if is_silv else 0.46, rough)

        # Tiny green & ripening purple olives tucked at twig axils
        for idx, (ox, oy) in enumerate(((0.46, 0.36), (0.55, 0.44), (0.36, 0.52), (0.64, 0.56), (0.47, 0.68))):
            du, dv = (U - ox) / 0.017, (V - oy) / 0.024
            od = np.hypot(du, dv)
            om = np.clip((1.0 - od) / 0.18, 0.0, 1.0)
            oh = np.sqrt(np.maximum(1.0 - od * od, 0.0))
            oc = olive_p if idx % 2 else olive_g
            col = col * (1.0 - om[:, :, None]) + oc.reshape(1, 1, 3) * (0.76 + 0.38 * oh[:, :, None]) * om[:, :, None]
            alpha = np.maximum(alpha, om)
            height = np.where(om > 0.3, np.maximum(height, 0.88 * oh), height)
            rough = np.where(om > 0.3, 0.30, rough)

        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(height * 0.0045, 0.42, 0.46, strength=1.0)
        return col, ao, rough, metal, nrm, alpha

    bark_m = rural._baked_organic_mat("Olive Bark PBR", make_bark, None, None, None, None, size=256, tag="rural87v3", normal_strength=0.95)
    fol_m = rural._baked_organic_mat(
        "Olive Foliage Alpha", make_foliage, None, None, None, None,
        size=512, alpha_map=True, alpha_cutoff=0.42, double_sided=True,
        sheen=0.28, transmission=0.06, normal_strength=0.78, tag="rural87v3",
    )
    return bark_m, fol_m


def olive_tree(coll, name="Olive Tree", seed=1):
    """Mediterranean orchard olive tree (~4.2 m tall): thick gnarled twisted silvery-grey trunk,
    gnarled spreading scaffold limbs, and airy silver-sage lanceolate foliage clouds."""
    import bmesh
    from mathutils import Vector
    import rural

    rng = random.Random(seed)
    bark_m, fol_m = _olive_mats()
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = [bark_m, fol_m]
    m_bark, m_fol = 0, 1

    # 1. Thick gnarled fluted trunk (base buttress roots + slight S-twist up to z=1.22 m)
    tx = rng.uniform(-0.14, 0.14)
    ty = rng.uniform(-0.14, 0.14)
    trunk_pts = [
        Vector((0.0, 0.0, -0.03)),
        Vector((tx * 0.4, ty * 0.4, 0.32)),
        Vector((tx * 0.9, ty * 0.7, 0.78)),
        Vector((tx * 0.7, ty * 1.0, 1.24)),
    ]
    _add_branch(bm, uv_layer, m_bark, trunk_pts, [0.27, 0.21, 0.195, 0.18], seg=9, cap_start=False, cap_end=True)

    # 3 twisted root buttress flutes embracing the trunk base
    for k in range(3):
        ra = k * math.tau / 3.0 + rng.uniform(-0.3, 0.3)
        rc, rs = math.cos(ra), math.sin(ra)
        rpts = [
            Vector((rc * 0.34, rs * 0.34, -0.02)),
            Vector((rc * 0.21, rs * 0.21, 0.36)),
            Vector((tx * 0.6 + rc * 0.13, ty * 0.6 + rs * 0.13, 0.85)),
        ]
        _add_branch(bm, uv_layer, m_bark, rpts, [0.105, 0.082, 0.052], seg=5, cap_end=True)

    # 2. 5 wide crooked spreading Mediterranean limbs + 10 twisted secondary boughs
    hub = trunk_pts[-1]
    crown_pts = []
    base_az = rng.uniform(0.0, math.tau)
    for i in range(5):
        az = base_az + i * math.tau / 5.0 + rng.uniform(-0.26, 0.26)
        ca, sa = math.cos(az), math.sin(az)
        span = rng.uniform(1.45, 1.88)
        top_z = rng.uniform(2.85, 3.55)
        kink_a = az + rng.uniform(-0.32, 0.32)
        p0 = hub + Vector((ca * 0.06, sa * 0.06, -0.06))
        p1 = hub + Vector((math.cos(kink_a) * span * 0.44, math.sin(kink_a) * span * 0.44, (top_z - hub.z) * 0.44))
        p2 = hub + Vector((ca * span * 0.80, sa * span * 0.80, (top_z - hub.z) * 0.82))
        p3 = hub + Vector((ca * span, sa * span, top_z - hub.z))
        _add_branch(bm, uv_layer, m_bark, [p0, p1, p2, p3], [0.095, 0.072, 0.048, 0.024], seg=6, cap_end=True)
        crown_pts.append((p2, Vector((ca, sa, 0.35)).normalized()))
        crown_pts.append((p3, Vector((ca, sa, 0.22)).normalized()))

        for side in (-1.0, 1.0):
            saz = az + side * rng.uniform(0.45, 0.82)
            sca, ssa = math.cos(saz), math.sin(saz)
            s_len = rng.uniform(0.75, 1.08)
            sb = p1 if side < 0 else p2
            sp1 = sb + Vector((sca * s_len * 0.55, ssa * s_len * 0.55, s_len * rng.uniform(0.32, 0.55)))
            sp2 = sb + Vector((sca * s_len, ssa * s_len, s_len * rng.uniform(0.45, 0.75)))
            _add_branch(bm, uv_layer, m_bark, [sb, sp1, sp2], [0.042, 0.026, 0.013], seg=5, cap_end=True)
            crown_pts.append((sp2, Vector((sca, ssa, 0.35)).normalized()))

    # Upper dome crown shoots
    for k in range(2):
        ua = base_az + k * math.pi + 0.7
        up1 = hub + Vector((math.cos(ua) * 0.35, math.sin(ua) * 0.35, 1.25))
        up2 = hub + Vector((math.cos(ua) * 0.55, math.sin(ua) * 0.55, rng.uniform(2.35, 2.75)))
        _add_branch(bm, uv_layer, m_bark, [hub, up1, up2], [0.068, 0.042, 0.018], seg=5, cap_end=True)
        crown_pts.append((up2, Vector((math.cos(ua) * 0.3, math.sin(ua) * 0.3, 0.9)).normalized()))

    # 3. Full silvery-sage olive foliage clouds clustered organically around branch tips
    for pt, out_dir in crown_pts:
        for k in range(6):
            baz = math.atan2(out_dir.y, out_dir.x) + k * (math.tau / 6.0) + rng.uniform(-0.35, 0.35)
            el = rng.uniform(-0.14, 0.68)
            bdir = Vector((math.cos(baz) * math.cos(el), math.sin(baz) * math.cos(el), math.sin(el)))
            orig = pt + Vector((rng.uniform(-0.26, 0.26), rng.uniform(-0.26, 0.26), rng.uniform(-0.18, 0.22)))
            _add_foliage_bough(
                bm, uv_layer, m_fol, orig, bdir,
                length=rng.uniform(0.95, 1.38), width=rng.uniform(0.80, 1.15),
                roll=rng.uniform(-0.70, 0.70), v_fold=0.22, arch=0.18, segs=2,
            )

    return rural._finalize_organic_bm(bm, mats, name, coll)


# ---- 5. mediterranean vineyard rows (`vineyard_vine`) ----------------------------------------------------------------

def _vineyard_mats():
    """Lazy-baked GLB-safe PBR materials for trellised Mediterranean vineyard rows."""
    import numpy as np
    import bake as BAKE
    import rural

    def make_post():
        sz = 256
        U, V = _uv_grid(sz)
        grain = BAKE._tileable_fbm(sz, base_freq=10, octaves=4, seed=8751, stretch=(4.0, 0.25))
        wood = np.array([0.23, 0.19, 0.145], dtype=np.float32).reshape(1, 1, 3)
        damp = np.array([0.085, 0.068, 0.052], dtype=np.float32).reshape(1, 1, 3)
        base_m = np.clip((0.18 - V) / 0.18, 0.0, 1.0)[:, :, None]
        col = (wood * (1.0 - base_m * 0.65) + damp * (base_m * 0.65)) * (0.78 + 0.38 * grain[:, :, None])
        ao = np.clip(0.58 + 0.42 * grain, 0.45, 1.0)
        rough = np.clip(0.84 + 0.10 * (1.0 - grain), 0.74, 0.96)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(grain * 0.005, 0.25, 1.80, strength=0.95)
        return col, ao, rough, metal, nrm

    def make_wire():
        sz = 64
        col = np.full((sz, sz, 3), [0.56, 0.58, 0.60], dtype=np.float32)
        ao = np.ones((sz, sz), dtype=np.float32)
        rough = np.full((sz, sz), 0.38, dtype=np.float32)
        metal = np.full((sz, sz), 0.85, dtype=np.float32)
        nrm = np.zeros((sz, sz, 3), dtype=np.float32)
        nrm[:, :, 2] = 1.0
        return col, ao, rough, metal, nrm

    def make_trunk():
        # Shaggy reddish-brown peeling grapevine bark
        return _paint_bark(256, (0.175, 0.115, 0.072), (0.062, 0.038, 0.022), seed=8753, stretch=(4.5, 0.28), rough_base=0.92)

    def make_grape_leaf():
        sz = 512
        U, V = _uv_grid(sz)
        leaf_g = np.array([0.088, 0.195, 0.038], dtype=np.float32)
        leaf_sun = np.array([0.155, 0.245, 0.048], dtype=np.float32)
        vein_c = np.array([0.24, 0.30, 0.085], dtype=np.float32)
        shoot_c = np.array([0.16, 0.20, 0.065], dtype=np.float32)

        col = np.broadcast_to(leaf_g.reshape(1, 1, 3), (sz, sz, 3)).copy()
        alpha = np.zeros((sz, sz), dtype=np.float32)
        height = np.zeros((sz, sz), dtype=np.float32)
        rough = np.full((sz, sz), 0.50, dtype=np.float32)
        ao = np.full((sz, sz), 0.78, dtype=np.float32)

        # Central vine shoot
        d_st, tp = _seg_dist(U, V, 0.50, 0.02, 0.50, 0.90)
        st_m = np.clip((0.015 * (1.0 - 0.5 * tp) - d_st) / 0.004, 0.0, 1.0)
        col = col * (1.0 - st_m[:, :, None]) + shoot_c.reshape(1, 1, 3) * st_m[:, :, None]
        alpha = np.maximum(alpha, st_m)
        height = np.maximum(height, st_m * 0.35)

        var_n = BAKE._tileable_fbm(sz, base_freq=8, octaves=3, seed=8755)
        # 5 overlapping broad 5-lobed palmate serrated grape leaves
        specs = [
            (0.32, 0.28, 0.22, 0.40, 0.15),
            (0.68, 0.32, 0.22, -0.35, 0.35),
            (0.28, 0.62, 0.21, 0.52, 0.55),
            (0.70, 0.64, 0.21, -0.48, 0.65),
            (0.50, 0.76, 0.22, 0.05, 0.85),
        ]
        for cx, cy, rad, rot, sun in specs:
            dx, dy = U - cx, V - cy
            cr, sr = math.cos(rot), math.sin(rot)
            lx, ly = dx * cr + dy * sr, -dx * sr + dy * cr
            r = np.hypot(lx, ly)
            # Polar angle measured from leaf apex (+Y): 0 = apex, ±pi = basal petiole sinus
            ang = np.arctan2(lx, ly)
            # 5-lobed grape leaf radius envelope with deep basal sinus + serrated teeth
            lobes = 0.72 + 0.24 * np.cos(ang * 5.0) - 0.36 * np.exp(-((np.abs(ang) - math.pi) / 0.42) ** 2)
            teeth = 1.0 + 0.065 * np.sin(ang * 25.0)
            r_max = rad * np.clip(lobes * teeth, 0.12, 1.08)
            m = np.clip((r_max - r) / 0.008, 0.0, 1.0)
            rn = np.clip(r / np.maximum(r_max, 1e-4), 0.0, 1.0)
            # 5 radiating palmate veins along the lobe centers
            palmate = np.power(np.maximum(np.cos(ang * 2.5), 1e-6), 10.0) * (1.0 - 0.35 * rn)
            dome = np.sqrt(np.maximum(1.0 - rn * rn, 0.0))
            bc = leaf_g * (1.0 - sun * 0.55) + leaf_sun * (sun * 0.55)
            lc = bc.reshape(1, 1, 3) * (0.80 + 0.30 * var_n + 0.14 * dome)[:, :, None]
            lc = lc * (1.0 - palmate[:, :, None] * 0.42) + vein_c.reshape(1, 1, 3) * (palmate[:, :, None] * 0.42)
            col = col * (1.0 - m[:, :, None]) + lc * m[:, :, None]
            alpha = np.maximum(alpha, m)
            height = np.where(m > 0.3, np.maximum(height * 0.85, (0.30 + 0.45 * dome + 0.25 * palmate) * m), height)
            ao = np.where(m > 0.3, np.clip(0.58 + 0.42 * dome, 0.45, 1.0), ao)
            rough = np.where(m > 0.3, np.clip(0.46 + 0.12 * (1.0 - dome), 0.36, 0.65), rough)

        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(height * 0.0045, 0.38, 0.42, strength=1.0)
        return col, ao, rough, metal, nrm, alpha

    def make_grapes():
        sz = 256
        U, V = _uv_grid(sz)
        # Packed circular berry bumps for wine-grape cluster surface
        nu, nv = 10.0, 12.0
        gu = U * nu
        gv = V * nv + 0.5 * (np.floor(gu) % 2)
        du = (gu - np.floor(gu)) - 0.5
        dv = (gv - np.floor(gv)) - 0.5
        d2 = np.clip(du * du + dv * dv, 0.0, 0.25)
        h = np.sqrt(np.maximum(0.25 - d2, 0.0)) * 2.0
        bloom = BAKE._tileable_fbm(sz, base_freq=14, octaves=2, seed=8759)
        indigo = np.array([0.032, 0.018, 0.055], dtype=np.float32).reshape(1, 1, 3)
        dust = np.array([0.115, 0.105, 0.155], dtype=np.float32).reshape(1, 1, 3)
        col = (indigo * (1.0 - bloom[:, :, None] * 0.32) + dust * (bloom[:, :, None] * 0.32)) * (0.55 + 0.60 * h[:, :, None])
        ao = np.clip(0.32 + 0.68 * h, 0.28, 1.0)
        rough = np.clip(0.32 + 0.18 * bloom, 0.24, 0.56)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(h * 0.006, 0.10, 0.14, strength=1.25)
        return col, ao, rough, metal, nrm

    post_m = rural._baked_organic_mat("Vineyard Post Wood PBR", make_post, None, None, None, None, size=256, tag="rural87v3")
    wire_m = rural._baked_organic_mat("Vineyard Wire PBR", make_wire, None, None, None, None, size=64, tag="rural87v3")
    trunk_m = rural._baked_organic_mat("Vine Trunk Bark PBR", make_trunk, None, None, None, None, size=256, tag="rural87v3")
    leaf_m = rural._baked_organic_mat(
        "Grape Leaf Alpha", make_grape_leaf, None, None, None, None,
        size=512, alpha_map=True, alpha_cutoff=0.44, double_sided=True,
        transmission=0.14, normal_strength=0.80, tag="rural87v3",
    )
    grape_m = rural._baked_organic_mat(
        "Wine Grape PBR", make_grapes, None, None, None, None,
        size=256, sheen=0.30, coat=0.30, coat_rough=0.24, normal_strength=1.10, tag="rural87v3",
    )
    return post_m, wire_m, trunk_m, leaf_m, grape_m


def vineyard_vine(coll, name="Vineyard Vine", seed=1, bay_len=2.2):
    """Mediterranean trellised vineyard row bay (2.2 m long along X × 0.72 m wide × 1.82 m tall):
    weathered cedar trellis post, 3 galvanized wires, gnarled bilateral-cordon grapevine, lobed grape leaf wall,
    and hanging indigo wine-grape clusters. Tiles end-to-end when `Align Rows = True`."""
    import bmesh
    from mathutils import Vector
    import rural

    rng = random.Random(seed)
    post_m, wire_m, trunk_m, leaf_m, grape_m = _vineyard_mats()
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = [post_m, wire_m, trunk_m, leaf_m, grape_m]
    m_post, m_wire, m_trunk, m_leaf, m_grape = range(5)

    half_l = bay_len * 0.5
    # 1. Weathered wooden trellis post at x = -half_l (shares cleanly between adjacent bays)
    px = -half_l
    _add_branch(
        bm, uv_layer, m_post,
        [Vector((px, 0.0, -0.04)), Vector((px, 0.0, 0.90)), Vector((px, 0.0, 1.78)), Vector((px, 0.0, 1.83))],
        [0.050, 0.047, 0.045, 0.032], seg=8, cap_start=False, cap_end=True,
    )

    # 2. 3 horizontal galvanized steel training wires spanning the full 2.2 m bay
    for wz in (0.78, 1.18, 1.56):
        _add_branch(
            bm, uv_layer, m_wire,
            [Vector((-half_l, 0.0, wz)), Vector((0.0, 0.0, wz - 0.008)), Vector((half_l, 0.0, wz))],
            [0.0045, 0.0045, 0.0045], seg=4, cap_start=False, cap_end=False,
        )

    # 3. Gnarled woody grapevine trunk at x = 0 splitting into bilateral cordon arms along z = 0.78 m
    twx, twy = rng.uniform(-0.04, 0.04), rng.uniform(-0.04, 0.04)
    trunk_pts = [
        Vector((0.0, 0.0, -0.02)),
        Vector((twx, twy, 0.28)),
        Vector((-twx * 0.6, twy * 0.8, 0.56)),
        Vector((0.0, 0.0, 0.78)),
    ]
    _add_branch(bm, uv_layer, m_trunk, trunk_pts, [0.056, 0.046, 0.042, 0.038], seg=7, cap_end=True)

    # Bilateral cordon arms extending left and right along fruiting wire
    for side in (-1.0, 1.0):
        arm_pts = [
            Vector((0.0, 0.0, 0.78)),
            Vector((side * half_l * 0.45, rng.uniform(-0.025, 0.025), 0.79 + rng.uniform(-0.02, 0.02))),
            Vector((side * half_l * 0.88, rng.uniform(-0.025, 0.025), 0.78 + rng.uniform(-0.02, 0.02))),
        ]
        _add_branch(bm, uv_layer, m_trunk, arm_pts, [0.032, 0.024, 0.014], seg=5, cap_end=True)

    # 8 upward-trained fruiting canes rising through catch wires
    cane_xs = [(-half_l * 0.82) + i * (bay_len * 0.82 / 7.0) for i in range(8)]
    for cx in cane_xs:
        cy = rng.uniform(-0.04, 0.04)
        cpts = [
            Vector((cx, cy, 0.78)),
            Vector((cx + rng.uniform(-0.06, 0.06), cy + rng.uniform(-0.08, 0.08), 1.22)),
            Vector((cx + rng.uniform(-0.08, 0.08), cy + rng.uniform(-0.10, 0.10), rng.uniform(1.58, 1.74))),
        ]
        _add_branch(bm, uv_layer, m_trunk, cpts, [0.011, 0.008, 0.005], seg=4, cap_end=True)

    # 4. Lush hedged 5-lobed grape-leaf canopy wall along z = 0.76..1.72 m
    for ix in range(11):
        x = -half_l * 0.94 + (ix + 0.5) * (bay_len * 0.94 / 11.0)
        for iz in range(5):
            z = 0.78 + iz * 0.22 + rng.uniform(-0.04, 0.04)
            side = -1.0 if (ix + iz) % 2 == 0 else 1.0
            orig = Vector((x + rng.uniform(-0.08, 0.08), side * rng.uniform(0.02, 0.14), z))
            bdir = Vector((rng.uniform(-0.55, 0.55), side * rng.uniform(0.45, 0.85), rng.uniform(-0.08, 0.52)))
            _add_foliage_bough(
                bm, uv_layer, m_leaf, orig, bdir,
                length=rng.uniform(0.42, 0.58), width=rng.uniform(0.42, 0.56),
                roll=rng.uniform(-0.65, 0.65), v_fold=0.22, arch=0.15, segs=2,
            )

    # 5. 7 conical hanging wine-grape clusters dangling beneath the fruiting wire (z = 0.58..0.80 m)
    for idx in range(7):
        gx = -half_l * 0.78 + idx * (bay_len * 0.78 / 6.0) + rng.uniform(-0.05, 0.05)
        gy = (-1.0 if idx % 2 == 0 else 1.0) * rng.uniform(0.06, 0.13)
        gz = 0.76 + rng.uniform(-0.03, 0.02)
        g_len = rng.uniform(0.14, 0.19)
        joints = [
            ((gx, gy, gz), 0.012, 0.012),
            ((gx, gy, gz - g_len * 0.22), 0.046, 0.044),
            ((gx, gy, gz - g_len * 0.58), 0.036, 0.035),
            ((gx, gy, gz - g_len * 0.86), 0.020, 0.020),
            ((gx, gy, gz - g_len), 0.008, 0.008),
        ]
        rural._add_tapered_limb(bm, uv_layer, m_grape, joints, seg=7, cap_start=True, cap_end=True)

    return rural._finalize_organic_bm(bm, mats, name, coll)


# ---- 6. steppe & savanna rangeland (`rangeland_tuft`) ----------------------------------------------------------------

def _rangeland_mats():
    """Lazy-baked GLB-safe PBR materials for arid steppe & savanna grazing rangeland bunchgrass and sage."""
    import numpy as np
    import bake as BAKE
    import rural

    def make_bunchgrass():
        sz = 512
        U, V = _uv_grid(sz)
        base_dry = np.array([0.34, 0.27, 0.14], dtype=np.float32)
        mid_sage = np.array([0.19, 0.20, 0.095], dtype=np.float32)
        tip_straw = np.array([0.52, 0.43, 0.23], dtype=np.float32)

        col = np.broadcast_to(base_dry.reshape(1, 1, 3), (sz, sz, 3)).copy()
        alpha = np.zeros((sz, sz), dtype=np.float32)
        height = np.zeros((sz, sz), dtype=np.float32)
        var_n = BAKE._tileable_fbm(sz, base_freq=10, octaves=3, seed=8761)

        # 9 wiry splaying steppe bunchgrass blades with bleached tips
        for k in range(9):
            f = (k + 0.5) / 9.0
            x0 = 0.20 + f * 0.60
            x1 = 0.04 + f * 0.92
            y1 = 0.72 + 0.26 * math.sin(math.pi * f)
            bend = (f - 0.5) * 0.14
            t = np.clip(V / max(y1, 1e-4), 0.0, 1.0)
            cx = x0 * (1.0 - t) + x1 * t + bend * (t * t)
            hw = 0.032 * (1.0 - 0.80 * np.power(np.maximum(t, 1e-6), 1.2))
            d = np.abs(U - cx)
            m = np.clip((hw - d) / 0.005, 0.0, 1.0) * (V <= y1).astype(np.float32)
            # Dry base -> muted sage-olive mid -> sun-bleached straw tip
            mid_w = np.sin(math.pi * t)[:, :, None] * 0.65
            tip_w = np.clip((t - 0.62) / 0.38, 0.0, 1.0)[:, :, None]
            bc = base_dry.reshape(1, 1, 3) * (1.0 - mid_w) + mid_sage.reshape(1, 1, 3) * mid_w
            bc = bc * (1.0 - tip_w * 0.75) + tip_straw.reshape(1, 1, 3) * (tip_w * 0.75)
            bc = bc * (0.82 + 0.30 * var_n[:, :, None])
            col = col * (1.0 - m[:, :, None]) + bc * m[:, :, None]
            alpha = np.maximum(alpha, m)
            height = np.maximum(height, m * (0.40 + 0.60 * (1.0 - d / np.maximum(hw, 1e-4))))

        ao = np.clip(0.50 + 0.50 * V, 0.42, 1.0)
        rough = np.clip(0.76 + 0.14 * (1.0 - height), 0.66, 0.94)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(height * 0.0022, 0.20, 0.55, strength=0.90)
        return col, ao, rough, metal, nrm, alpha

    def make_sage():
        sz = 256
        U, V = _uv_grid(sz)
        sage_c = np.array([0.21, 0.24, 0.18], dtype=np.float32)
        twig_c = np.array([0.24, 0.21, 0.17], dtype=np.float32)
        col = np.broadcast_to(sage_c.reshape(1, 1, 3), (sz, sz, 3)).copy()
        alpha = np.zeros((sz, sz), dtype=np.float32)
        height = np.zeros((sz, sz), dtype=np.float32)
        var_n = BAKE._tileable_fbm(sz, base_freq=10, octaves=2, seed=8765)

        for x0, y0, x1, y1 in ((0.5, 0.02, 0.5, 0.86), (0.5, 0.32, 0.24, 0.68), (0.5, 0.38, 0.76, 0.72)):
            d, tp = _seg_dist(U, V, x0, y0, x1, y1)
            m = np.clip((0.018 * (1.0 - 0.55 * tp) - d) / 0.006, 0.0, 1.0)
            col = col * (1.0 - m[:, :, None]) + twig_c.reshape(1, 1, 3) * m[:, :, None]
            alpha = np.maximum(alpha, m)
            height = np.maximum(height, m * 0.35)

        for px, py, ang in (
            (0.48, 0.26, 2.2), (0.52, 0.28, 0.9), (0.35, 0.52, 2.4), (0.26, 0.64, 2.0),
            (0.65, 0.54, 0.7), (0.74, 0.68, 1.1), (0.48, 0.64, 2.0), (0.52, 0.68, 1.1),
            (0.50, 0.80, 1.57),
        ):
            m, dome, _ = _paint_ovate_leaf(U, V, px, py, ang, 0.16, 0.08, serrate=0.14, serrate_freq=6.0, point=0.58)
            lc = sage_c.reshape(1, 1, 3) * (0.80 + 0.32 * var_n + 0.14 * dome)[:, :, None]
            col = col * (1.0 - m[:, :, None]) + lc * m[:, :, None]
            alpha = np.maximum(alpha, m)
            height = np.maximum(height, m * (0.4 + 0.5 * dome))

        ao = np.clip(0.60 + 0.40 * height, 0.48, 1.0)
        rough = np.full((sz, sz), 0.82, dtype=np.float32)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(height * 0.003, 0.22, 0.26, strength=0.85)
        return col, ao, rough, metal, nrm, alpha

    grass_m = rural._baked_organic_mat(
        "Rangeland Bunchgrass Alpha", make_bunchgrass, None, None, None, None,
        size=512, alpha_map=True, alpha_cutoff=0.40, double_sided=True,
        sheen=0.26, normal_strength=0.75, tag="rural87v3",
    )
    sage_m = rural._baked_organic_mat(
        "Rangeland Sage Alpha", make_sage, None, None, None, None,
        size=256, alpha_map=True, alpha_cutoff=0.42, double_sided=True,
        sheen=0.28, normal_strength=0.75, tag="rural87v3",
    )
    return grass_m, sage_m


def rangeland_tuft(coll, name="Rangeland Tuft", seed=1):
    """Steppe & savanna grazing rangeland tussock (~0.68 m wide × ~0.62 m tall): wide-splaying dry
    ochre-olive bunchgrass fountain, sparse nodding seed stalks, and a low silver-sage scrub sprig."""
    import bmesh
    from mathutils import Vector
    import rural

    rng = random.Random(seed)
    grass_m, sage_m = _rangeland_mats()
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = [grass_m, sage_m]
    m_grass, m_sage = 0, 1

    # 1. 18 outer splaying + 10 upright inner core dry bunchgrass ribbons (full spiky tussock, no center hole)
    for i in range(18):
        rad = 0.13 * math.sqrt((i + 0.5) / 18.0)
        ang = i * 2.39996 + rng.uniform(-0.25, 0.25)
        bx, by = rad * math.cos(ang), rad * math.sin(ang)
        _add_curved_frond(
            bm, uv_layer, m_grass, (bx, by, 0.0), ang + rng.uniform(-0.35, 0.35),
            length=rng.uniform(0.42, 0.62), width=rng.uniform(0.20, 0.28),
            rise=rng.uniform(0.85, 1.15), droop=rng.uniform(0.55, 0.82),
            segs=3, v_fold=0.20, twist=rng.uniform(-0.22, 0.22), r_scale=0.72,
        )
    for i in range(10):
        ang = i * 2.39996 + 0.5 + rng.uniform(-0.3, 0.3)
        rad = rng.uniform(0.0, 0.06)
        _add_curved_frond(
            bm, uv_layer, m_grass, (rad * math.cos(ang), rad * math.sin(ang), 0.0), ang,
            length=rng.uniform(0.46, 0.66), width=rng.uniform(0.18, 0.24),
            rise=rng.uniform(1.18, 1.48), droop=rng.uniform(0.42, 0.62),
            segs=3, v_fold=0.20, twist=rng.uniform(-0.25, 0.25), r_scale=0.42,
        )

    # 2. 7 taller dry nodding steppe stipagrass seed culms
    for i in range(7):
        ang = i * math.tau / 7.0 + rng.uniform(-0.3, 0.3)
        r0 = rng.uniform(0.02, 0.11)
        h = rng.uniform(0.48, 0.66)
        bc, bs = math.cos(ang), math.sin(ang)
        pts = [Vector((r0 * bc + bc * 0.16 * (k / 3.0) ** 1.9, r0 * bs + bs * 0.16 * (k / 3.0) ** 1.9, h * (k / 3.0))) for k in range(4)]
        _add_branch(bm, uv_layer, m_grass, pts, [0.0030, 0.0024, 0.0018, 0.0013], seg=3, cap_end=False)

    # 3. Low silver-sage steppe scrub sprig on one flank of the tussock
    sa = rng.uniform(0.0, math.tau)
    s_orig = Vector((math.cos(sa) * 0.16, math.sin(sa) * 0.16, 0.02))
    for k in range(3):
        ka = sa + (k - 1) * 0.95 + rng.uniform(-0.25, 0.25)
        bdir = Vector((math.cos(ka) * 0.55, math.sin(ka) * 0.55, 0.82)).normalized()
        _add_foliage_bough(
            bm, uv_layer, m_sage, s_orig, bdir,
            length=rng.uniform(0.28, 0.38), width=rng.uniform(0.24, 0.32),
            roll=rng.uniform(-0.5, 0.5), v_fold=0.20, arch=0.12, segs=2,
        )

    return rural._finalize_organic_bm(bm, mats, name, coll)


# ---- 7. tropical plantation (`banana_plant`) -------------------------------------------------------------------------

def _banana_mats():
    """Lazy-baked GLB-safe PBR materials for tropical plantation banana plants."""
    import numpy as np
    import bake as BAKE
    import rural

    def make_stem():
        sz = 256
        U, V = _uv_grid(sz)
        fib = BAKE._tileable_fbm(sz, base_freq=14, octaves=3, seed=8771, stretch=(3.5, 0.30))
        # Overlapping diagonal leaf-sheath seams
        sheath = np.sin((V * 7.0 + np.abs(U - 0.5) * 1.4) * math.pi)
        edge = np.exp(-((sheath) / 0.16) ** 2)
        green = np.array([0.14, 0.24, 0.055], dtype=np.float32).reshape(1, 1, 3)
        dry = np.array([0.24, 0.17, 0.085], dtype=np.float32).reshape(1, 1, 3)
        dry_base = np.clip((0.35 - V) / 0.35, 0.0, 1.0)[:, :, None] * 0.55
        mix_d = np.clip(edge[:, :, None] * 0.65 + dry_base, 0.0, 0.88)
        col = (green * (1.0 - mix_d) + dry * mix_d) * (0.82 + 0.32 * fib[:, :, None])
        ao = np.clip(0.55 + 0.35 * fib - 0.25 * edge, 0.38, 1.0)
        rough = np.clip(0.58 + 0.26 * mix_d[:, :, 0], 0.48, 0.90)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(fib * 0.002 + (1.0 - edge) * 0.003, 0.35, 1.80, strength=0.95)
        return col, ao, rough, metal, nrm

    def make_frond():
        sz = 512
        U, V = _uv_grid(sz)
        du = np.abs(U - 0.5)
        # Broad oblong tropical banana paddle blade (v in 0.04..0.98)
        v_c = np.clip((V - 0.04) / 0.94, 0.0, 1.0)
        half_w = 0.44 * np.power(np.maximum(np.sin(math.pi * np.power(np.maximum(v_c, 1e-6), 0.72)), 1e-6), 0.52) * (1.0 - 0.18 * v_c * v_c)
        # Petiole stalk at base (v < 0.10)
        petiole = np.clip((0.036 - du) / 0.008, 0.0, 1.0) * (V < 0.14)
        blade_m = np.clip((half_w - du) / 0.012, 0.0, 1.0) * (V > 0.04) * (V < 0.985)

        # Authentic wind-torn transverse splits along angled parallel lateral veins!
        lat_coord = V - du * 0.26
        split_cut = np.zeros((sz, sz), dtype=np.float32)
        for side, sv, sw, depth in (
            (-1.0, 0.28, 0.013, 0.12), (1.0, 0.36, 0.015, 0.10),
            (-1.0, 0.50, 0.016, 0.09), (1.0, 0.58, 0.014, 0.11),
            (-1.0, 0.70, 0.013, 0.10), (1.0, 0.77, 0.012, 0.12),
        ):
            on_side = ((U - 0.5) * side > 0.0).astype(np.float32)
            # Split widens toward outer blade edge, closes cleanly before midrib
            w_loc = sw * np.clip((du - depth) / 0.28, 0.0, 1.4)
            cut = np.clip((w_loc - np.abs(lat_coord - sv)) / 0.004, 0.0, 1.0) * on_side * (du > depth)
            split_cut = np.maximum(split_cut, cut)
        alpha = np.clip(np.maximum(blade_m * (1.0 - split_cut), petiole), 0.0, 1.0)

        # Thick central yellow-green midrib + crisp fine parallel lateral veins
        midrib_w = 0.032 * (1.0 - 0.65 * v_c)
        midrib = np.exp(-((du / np.maximum(midrib_w, 0.005)) ** 2))
        veins = 0.5 + 0.5 * np.sin(lat_coord * 130.0 * math.pi)
        var_n = BAKE._tileable_fbm(sz, base_freq=6, octaves=3, seed=8773)

        emerald = np.array([0.058, 0.185, 0.032], dtype=np.float32).reshape(1, 1, 3)
        rib_c = np.array([0.24, 0.34, 0.078], dtype=np.float32).reshape(1, 1, 3)
        edge_dry = np.array([0.30, 0.24, 0.075], dtype=np.float32).reshape(1, 1, 3)
        near_edge = np.clip((du - (half_w - 0.035)) / 0.035, 0.0, 1.0) * 0.35
        col = emerald * (0.82 + 0.26 * var_n[:, :, None] + 0.12 * veins[:, :, None])
        col = col * (1.0 - midrib[:, :, None] * 0.80) + rib_c * (midrib[:, :, None] * 0.80)
        col = col * (1.0 - near_edge[:, :, None]) + edge_dry * near_edge[:, :, None]

        ao = np.clip(0.76 + 0.16 * veins + 0.08 * midrib, 0.60, 1.0)
        rough = np.clip(0.32 + 0.10 * (1.0 - veins) + 0.18 * near_edge, 0.24, 0.66)
        metal = np.zeros((sz, sz), dtype=np.float32)
        h = midrib * 0.0060 + veins * 0.0012
        nrm = BAKE._height_to_normal(h, 0.48, 1.85, strength=1.15)
        return col, ao, rough, metal, nrm, alpha

    def make_fruit():
        sz = 256
        U, V = _uv_grid(sz)
        ribs = 0.5 + 0.5 * np.cos(U * 10.0 * math.pi)
        n = BAKE._tileable_fbm(sz, base_freq=14, octaves=2, seed=8777)
        green = np.array([0.16, 0.28, 0.048], dtype=np.float32).reshape(1, 1, 3)
        tip = np.array([0.07, 0.055, 0.03], dtype=np.float32).reshape(1, 1, 3)
        end_m = np.clip((V - 0.86) / 0.14, 0.0, 1.0)[:, :, None]
        col = (green * (0.84 + 0.24 * ribs[:, :, None] + 0.10 * n[:, :, None])) * (1.0 - end_m * 0.72) + tip * (end_m * 0.72)
        ao = np.clip(0.68 + 0.32 * ribs, 0.50, 1.0)
        rough = np.clip(0.38 + 0.12 * n, 0.28, 0.58)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(ribs * 0.0022, 0.08, 0.20, strength=0.80)
        return col, ao, rough, metal, nrm

    def make_heart():
        sz = 128
        U, V = _uv_grid(sz)
        scales = 0.5 + 0.5 * np.sin((V * 8.0 + np.abs(U - 0.5) * 1.5) * math.pi)
        maroon = np.array([0.16, 0.024, 0.034], dtype=np.float32).reshape(1, 1, 3)
        col = maroon * (0.72 + 0.42 * scales[:, :, None])
        ao = np.clip(0.55 + 0.45 * scales, 0.45, 1.0)
        rough = np.full((sz, sz), 0.36, dtype=np.float32)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(scales * 0.0025, 0.14, 0.24, strength=0.85)
        return col, ao, rough, metal, nrm

    stem_m = rural._baked_organic_mat("Banana Pseudostem PBR", make_stem, None, None, None, None, size=256, tag="rural87v3")
    frond_m = rural._baked_organic_mat(
        "Banana Frond Alpha", make_frond, None, None, None, None,
        size=512, alpha_map=True, alpha_cutoff=0.44, double_sided=True,
        transmission=0.18, coat=0.16, coat_rough=0.26, normal_strength=0.85, tag="rural87v3",
    )
    fruit_m = rural._baked_organic_mat("Banana Fruit PBR", make_fruit, None, None, None, None, size=256, tag="rural87v3")
    heart_m = rural._baked_organic_mat("Banana Heart PBR", make_heart, None, None, None, None, size=128, coat=0.25, tag="rural87v3")
    return stem_m, frond_m, fruit_m, heart_m


def banana_plant(coll, name="Banana Plant", seed=1):
    """Tropical plantation banana plant (~3.5 m tall): fibrous leaf-sheath pseudostem, 10 giant
    wind-split paddle fronds radiating spirally, hanging green banana hands, and pendulous maroon heart."""
    import bmesh
    from mathutils import Vector
    import rural

    rng = random.Random(seed)
    stem_m, frond_m, fruit_m, heart_m = _banana_mats()
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = [stem_m, frond_m, fruit_m, heart_m]
    m_stem, m_frond, m_fruit, m_heart = range(4)

    # 1. Thick slightly curved fibrous leaf-sheath pseudostem (z = 0..2.15 m)
    lean_a = rng.uniform(0.0, math.tau)
    lc, ls = math.cos(lean_a) * 0.10, math.sin(lean_a) * 0.10
    stem_h = rng.uniform(2.00, 2.25)
    stem_pts = [
        Vector((0.0, 0.0, -0.02)),
        Vector((lc * 0.3, ls * 0.3, stem_h * 0.32)),
        Vector((lc * 0.7, ls * 0.7, stem_h * 0.68)),
        Vector((lc, ls, stem_h)),
    ]
    _add_branch(bm, uv_layer, m_stem, stem_pts, [0.165, 0.132, 0.112, 0.095], seg=8, cap_start=False, cap_end=True)

    # 2. 10 huge arching wind-split banana paddle fronds in golden-angle phyllotaxis
    crown = stem_pts[-1]
    base_az = rng.uniform(0.0, math.tau)
    for i in range(10):
        az = base_az + i * 2.39996 + rng.uniform(-0.18, 0.18)
        tier = i / 9.0  # 0 = lower older drooping frond, 1 = young upper spear frond
        z_att = stem_h - 0.32 + tier * 0.34
        ca, sa = math.cos(az), math.sin(az)
        base = Vector((lc * (z_att / stem_h) + ca * 0.06, ls * (z_att / stem_h) + sa * 0.06, z_att))
        length = rng.uniform(1.65, 2.08) * (1.06 - 0.22 * tier)
        width = rng.uniform(0.46, 0.56) * (1.04 - 0.18 * tier)
        rise = 0.38 + 0.72 * tier + rng.uniform(-0.08, 0.08)
        droop = 0.72 - 0.42 * tier + rng.uniform(-0.06, 0.06)
        _add_curved_frond(
            bm, uv_layer, m_frond, base, az, length, width,
            rise=rise, droop=droop, segs=6, v_fold=0.18, twist=rng.uniform(-0.14, 0.14),
            r_scale=0.88 - 0.28 * (tier ** 2),
        )

    # 3. Curved hanging flower stalk with 3 tiered hands of curved green bananas + maroon banana heart (bell)
    fa = base_az + 1.15
    fc, fs = math.cos(fa), math.sin(fa)
    stalk_pts = [
        crown + Vector((fc * 0.05, fs * 0.05, -0.04)),
        crown + Vector((fc * 0.26, fs * 0.26, 0.04)),
        crown + Vector((fc * 0.36, fs * 0.36, -0.22)),
        crown + Vector((fc * 0.38, fs * 0.38, -0.82)),
    ]
    _add_branch(bm, uv_layer, m_stem, stalk_pts, [0.032, 0.026, 0.022, 0.014], seg=5, cap_end=True)

    # 3 hands of curved bananas clustered along the hanging stalk
    for h_i in range(3):
        hz = stalk_pts[2].z - 0.08 - h_i * 0.15
        h_ctr = Vector((stalk_pts[3].x, stalk_pts[3].y, hz))
        for f_i in range(6):
            ba = fa + (f_i - 2.5) * 0.42
            bc, bs = math.cos(ba), math.sin(ba)
            bpts = [
                h_ctr + Vector((bc * 0.02, bs * 0.02, 0.01)),
                h_ctr + Vector((bc * 0.095, bs * 0.095, -0.02)),
                h_ctr + Vector((bc * 0.145, bs * 0.145, 0.03)),
            ]
            _add_branch(bm, uv_layer, m_fruit, bpts, [0.015, 0.019, 0.008], seg=4, cap_end=True)

    # Pendulous burgundy-maroon banana blossom heart at bottom tip
    tip = stalk_pts[-1]
    heart_joints = [
        ((tip.x, tip.y, tip.z + 0.02), 0.016, 0.016),
        ((tip.x, tip.y, tip.z - 0.07), 0.056, 0.056),
        ((tip.x, tip.y, tip.z - 0.17), 0.040, 0.040),
        ((tip.x, tip.y, tip.z - 0.26), 0.008, 0.008),
    ]
    rural._add_tapered_limb(bm, uv_layer, m_heart, heart_joints, seg=7, cap_start=True, cap_end=True)

    return rural._finalize_organic_bm(bm, mats, name, coll)


# ---- 8. desert oasis date palm (`date_palm`) -------------------------------------------------------------------------

def _date_palm_mats():
    """Lazy-baked GLB-safe PBR materials for desert oasis date palms (Phoenix dactylifera)."""
    import numpy as np
    import bake as BAKE
    import rural

    def make_trunk():
        sz = 512
        U, V = _uv_grid(sz)
        # Iconic diamond-lattice cut frond-base petiole scars around palm trunk
        nu, nv = 6.0, 14.0
        su = U * nu
        sv = V * nv
        # Interlocking diamond tiles: shift every other row by 0.5
        row = np.floor(sv)
        fu = (su + 0.5 * (row % 2)) % 1.0 - 0.5
        fv = (sv % 1.0) - 0.5
        # Cut petiole boot protrudes upward-outward with shadowed upper lip
        diam = np.abs(fu) * 1.15 + np.abs(fv) * 1.15
        boot = np.clip((0.58 - diam) / 0.16, 0.0, 1.0)
        lip = np.clip(0.5 + fv * 1.6, 0.0, 1.0) * boot
        fib = BAKE._tileable_fbm(sz, base_freq=22, octaves=3, seed=8781, stretch=(2.5, 0.6))
        h = np.clip(0.18 + 0.62 * lip + 0.20 * fib, 0.0, 1.0)

        bark_c = np.array([0.23, 0.165, 0.105], dtype=np.float32).reshape(1, 1, 3)
        crev_c = np.array([0.075, 0.052, 0.032], dtype=np.float32).reshape(1, 1, 3)
        col = crev_c * (1.0 - h[:, :, None] * 0.85) + bark_c * (0.45 + 0.70 * h[:, :, None])
        ao = np.clip(0.32 + 0.68 * h, 0.28, 1.0)
        rough = np.clip(0.86 + 0.10 * (1.0 - h), 0.76, 0.98)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(h * 0.014, 0.85, 2.20, strength=1.25)
        return col, ao, rough, metal, nrm

    def make_frond():
        sz = 512
        U, V = _uv_grid(sz)
        du = np.abs(U - 0.5)
        # Dusty desert blue-green / sage palm leaflets + pale straw-green central rachis
        leaf_c = np.array([0.088, 0.162, 0.076], dtype=np.float32)
        leaf_hi = np.array([0.165, 0.235, 0.115], dtype=np.float32)
        rachis_c = np.array([0.34, 0.34, 0.16], dtype=np.float32)
        tip_dry = np.array([0.38, 0.32, 0.16], dtype=np.float32)

        col = np.broadcast_to(leaf_c.reshape(1, 1, 3), (sz, sz, 3)).copy()
        alpha = np.zeros((sz, sz), dtype=np.float32)
        height = np.zeros((sz, sz), dtype=np.float32)

        # Central tapering woody rachis spine
        rw = 0.022 * (1.0 - 0.72 * V)
        r_m = np.clip((rw - du) / 0.005, 0.0, 1.0) * (V < 0.97)
        col = col * (1.0 - r_m[:, :, None]) + rachis_c.reshape(1, 1, 3) * r_m[:, :, None]
        alpha = np.maximum(alpha, r_m)
        height = np.maximum(height, r_m * 0.75)

        var_n = BAKE._tileable_fbm(sz, base_freq=8, octaves=2, seed=8785)
        # 26 pairs of crisp V-angled pinnate sword leaflets sweeping forward along both sides
        n_pairs = 26
        for i in range(n_pairs):
            t = i / (n_pairs - 1)
            vy = 0.08 + t * 0.84
            env = math.sin(math.pi * (0.08 + 0.90 * t)) ** 0.62
            l_out = 0.10 + 0.38 * env
            l_fwd = 0.08 + 0.10 * (1.0 - 0.3 * t)
            for side in (-1.0, 1.0):
                d, tp = _seg_dist(U, V, 0.5, vy, 0.5 + side * l_out, min(0.99, vy + l_fwd))
                # Narrow sword-shaped leaflet tapering to a needle point
                lw = 0.0155 * (1.0 - 0.82 * np.power(np.maximum(tp, 1e-6), 1.3)) * (0.65 + 0.35 * env)
                m = np.clip((lw - d) / 0.0045, 0.0, 1.0)
                crease = np.clip(1.0 - d / np.maximum(lw, 1e-4), 0.0, 1.0)
                tp_dry = np.clip((tp - 0.78) / 0.22, 0.0, 1.0)[:, :, None]
                lc = (leaf_c.reshape(1, 1, 3) * (1.0 - crease[:, :, None] * 0.35) + leaf_hi.reshape(1, 1, 3) * (crease[:, :, None] * 0.35))
                lc = lc * (0.86 + 0.24 * var_n[:, :, None])
                lc = lc * (1.0 - tp_dry * 0.45) + tip_dry.reshape(1, 1, 3) * (tp_dry * 0.45)
                col = col * (1.0 - m[:, :, None]) + lc * m[:, :, None]
                alpha = np.maximum(alpha, m)
                height = np.maximum(height, m * (0.30 + 0.50 * crease))

        ao = np.clip(0.60 + 0.40 * height, 0.48, 1.0)
        rough = np.clip(0.56 + 0.14 * (1.0 - height), 0.44, 0.78)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(height * 0.0038, 0.85, 2.40, strength=1.0)
        return col, ao, rough, metal, nrm, alpha

    def make_dates():
        sz = 256
        U, V = _uv_grid(sz)
        gu, gv = U * 8.0, V * 10.0 + 0.5 * (np.floor(U * 8.0) % 2)
        du, dv = (gu - np.floor(gu)) - 0.5, (gv - np.floor(gv)) - 0.5
        h = np.sqrt(np.maximum(0.25 - np.clip(du * du + dv * dv, 0.0, 0.25), 0.0)) * 2.0
        amber = np.array([0.48, 0.25, 0.045], dtype=np.float32).reshape(1, 1, 3)
        gold = np.array([0.62, 0.38, 0.075], dtype=np.float32).reshape(1, 1, 3)
        col = (amber * (1.0 - h[:, :, None] * 0.45) + gold * (h[:, :, None] * 0.45)) * (0.60 + 0.52 * h[:, :, None])
        ao = np.clip(0.38 + 0.62 * h, 0.32, 1.0)
        rough = np.clip(0.36 + 0.14 * (1.0 - h), 0.26, 0.56)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(h * 0.005, 0.14, 0.20, strength=1.10)
        return col, ao, rough, metal, nrm

    trunk_m = rural._baked_organic_mat("Date Palm Trunk PBR", make_trunk, None, None, None, None, size=512, tag="rural87v3", normal_strength=1.0)
    frond_m = rural._baked_organic_mat(
        "Date Palm Frond Alpha", make_frond, None, None, None, None,
        size=512, alpha_map=True, alpha_cutoff=0.42, double_sided=True,
        transmission=0.10, sheen=0.16, normal_strength=0.80, tag="rural87v3",
    )
    dates_m = rural._baked_organic_mat(
        "Date Fruit PBR", make_dates, None, None, None, None,
        size=256, coat=0.28, coat_rough=0.22, normal_strength=0.95, tag="rural87v3",
    )
    return trunk_m, frond_m, dates_m


def date_palm(coll, name="Date Palm", seed=1):
    """Desert oasis date palm (~6.5 m tall): gracefully curved diamond-scarred trunk, 19 arching
    pinnate feather fronds in 3 tiers, and hanging golden-amber date clusters."""
    import bmesh
    from mathutils import Vector
    import rural

    rng = random.Random(seed)
    trunk_m, frond_m, dates_m = _date_palm_mats()
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = [trunk_m, frond_m, dates_m]
    m_trunk, m_frond, m_dates = 0, 1, 2

    # 1. Gently curved ringed date-palm trunk (z = 0..5.1 m)
    lean_a = rng.uniform(0.0, math.tau)
    lean_r = rng.uniform(0.28, 0.55)
    lc, ls = math.cos(lean_a), math.sin(lean_a)
    trunk_h = rng.uniform(4.7, 5.4)
    n_t = 9
    trunk_pts, trunk_rads = [], []
    for k in range(n_t + 1):
        t = k / n_t
        # Gentle S-curve arch typical of oasis date palms
        curve = lean_r * math.sin(math.pi * 0.65 * t)
        trunk_pts.append(Vector((lc * curve, ls * curve, -0.04 + (trunk_h + 0.04) * t)))
        # Flared root bulb -> steady column -> slightly swollen fibrous crown base
        r = 0.195 + 0.095 * math.exp(-t * 7.5) + 0.055 * (t ** 4)
        trunk_rads.append(r)
    _add_branch(bm, uv_layer, m_trunk, trunk_pts, trunk_rads, seg=10, cap_start=False, cap_end=True)

    # 2. 19 arching pinnate feather fronds in 3 tiers (lower drooping, mid spreading, upper upright)
    crown = trunk_pts[-1]
    base_az = rng.uniform(0.0, math.tau)
    tiers = [
        (6, -0.14, 0.20, 0.76, 2.55, 0.88),  # lower drooping skirt
        (8, 0.00, 0.52, 0.62, 2.65, 0.86),   # mid graceful arching crown
        (5, 0.14, 0.92, 0.42, 2.20, 0.74),   # upper upright young fronds
    ]
    for t_idx, (count, dz, rise_b, droop_b, len_b, w_b) in enumerate(tiers):
        for k in range(count):
            az = base_az + t_idx * 0.55 + k * math.tau / count + rng.uniform(-0.18, 0.18)
            base = crown + Vector((math.cos(az) * 0.10, math.sin(az) * 0.10, dz))
            _add_curved_frond(
                bm, uv_layer, m_frond, base, az,
                length=len_b * rng.uniform(0.90, 1.08), width=w_b * rng.uniform(0.92, 1.08),
                rise=rise_b + rng.uniform(-0.08, 0.08), droop=droop_b + rng.uniform(-0.07, 0.07),
                segs=5, v_fold=0.22, twist=rng.uniform(-0.12, 0.12),
                r_scale=0.90 - 0.18 * (t_idx == 2),
            )

    # 3. 4 hanging golden-amber date fruit clusters tucked beneath the lower fronds
    for k in range(4):
        da = base_az + k * math.tau / 4.0 + 0.4 + rng.uniform(-0.2, 0.2)
        dc, ds = math.cos(da), math.sin(da)
        s_pts = [
            crown + Vector((dc * 0.12, ds * 0.12, -0.10)),
            crown + Vector((dc * 0.42, ds * 0.42, -0.20)),
            crown + Vector((dc * 0.52, ds * 0.52, -0.58)),
        ]
        _add_branch(bm, uv_layer, m_dates, s_pts, [0.020, 0.016, 0.012], seg=4, cap_end=False)
        dp = s_pts[-1]
        joints = [
            ((dp.x, dp.y, dp.z + 0.05), 0.025, 0.025),
            ((dp.x, dp.y, dp.z - 0.12), 0.135, 0.135),
            ((dp.x, dp.y, dp.z - 0.34), 0.115, 0.115),
            ((dp.x, dp.y, dp.z - 0.52), 0.055, 0.055),
        ]
        rural._add_tapered_limb(bm, uv_layer, m_dates, joints, seg=7, cap_start=True, cap_end=True)

    return rural._finalize_organic_bm(bm, mats, name, coll)


# ---- 9. desert irrigated oasis understory crop (`oasis_crop`) --------------------------------------------------------

def _oasis_crop_mats():
    """Lazy-baked GLB-safe PBR materials for lush irrigated desert oasis alfalfa/berseem strips."""
    import numpy as np
    import bake as BAKE
    import rural

    def make_alfalfa():
        sz = 512
        U, V = _uv_grid(sz)
        deep_em = np.array([0.036, 0.145, 0.032], dtype=np.float32)
        lush_em = np.array([0.068, 0.215, 0.044], dtype=np.float32)
        stem_c = np.array([0.11, 0.22, 0.055], dtype=np.float32)
        blossom_c = np.array([0.29, 0.13, 0.42], dtype=np.float32)

        col = np.broadcast_to(lush_em.reshape(1, 1, 3), (sz, sz, 3)).copy()
        alpha = np.zeros((sz, sz), dtype=np.float32)
        height = np.zeros((sz, sz), dtype=np.float32)
        rough = np.full((sz, sz), 0.46, dtype=np.float32)
        ao = np.full((sz, sz), 0.78, dtype=np.float32)

        # Branching irrigated green alfalfa stems
        for x0, y0, x1, y1 in (
            (0.50, 0.02, 0.48, 0.88), (0.50, 0.16, 0.22, 0.64),
            (0.50, 0.22, 0.78, 0.68), (0.49, 0.46, 0.30, 0.84),
            (0.49, 0.50, 0.70, 0.86),
        ):
            d, tp = _seg_dist(U, V, x0, y0, x1, y1)
            m = np.clip((0.014 * (1.0 - 0.5 * tp) - d) / 0.004, 0.0, 1.0)
            col = col * (1.0 - m[:, :, None]) + stem_c.reshape(1, 1, 3) * m[:, :, None]
            alpha = np.maximum(alpha, m)
            height = np.maximum(height, m * 0.30)

        var_n = BAKE._tileable_fbm(sz, base_freq=10, octaves=3, seed=8791)
        # 16 trifoliate (3-leaflet) alfalfa leaf clusters
        clusters = [
            (0.44, 0.16, 2.3), (0.56, 0.18, 0.8), (0.34, 0.38, 2.5), (0.24, 0.54, 2.0),
            (0.42, 0.34, 1.5), (0.64, 0.40, 0.6), (0.76, 0.56, 1.1), (0.58, 0.44, 1.6),
            (0.36, 0.62, 2.2), (0.28, 0.74, 1.8), (0.46, 0.60, 1.7), (0.64, 0.64, 0.8),
            (0.72, 0.76, 1.2), (0.54, 0.66, 1.3), (0.44, 0.78, 1.8), (0.56, 0.80, 1.2),
        ]
        for idx, (cx, cy, ang) in enumerate(clusters):
            for sub in (-0.85, 0.0, 0.85):
                m, dome, veins = _paint_ovate_leaf(U, V, cx, cy, ang + sub, 0.105, 0.056, serrate=0.04, point=0.72)
                bc = deep_em if (idx % 2 == 0) else lush_em
                lc = bc.reshape(1, 1, 3) * (0.80 + 0.32 * var_n + 0.18 * dome)[:, :, None] * (1.0 + 0.16 * veins[:, :, None])
                col = col * (1.0 - m[:, :, None]) + lc * m[:, :, None]
                alpha = np.maximum(alpha, m)
                height = np.where(m > 0.3, np.maximum(height * 0.85, (0.32 + 0.48 * dome) * m), height)
                ao = np.where(m > 0.3, np.clip(0.58 + 0.42 * dome, 0.48, 1.0), ao)

        # Bright violet-lavender alfalfa blossom clusters at upper shoot tips
        for fx, fy in ((0.48, 0.90), (0.22, 0.68), (0.78, 0.72), (0.30, 0.86), (0.70, 0.88)):
            for ox, oy in ((0.0, 0.0), (-0.018, -0.014), (0.018, -0.014), (0.0, 0.022)):
                fd = np.hypot(U - (fx + ox), V - (fy + oy))
                fm = np.clip((0.022 - fd) / 0.005, 0.0, 1.0)
                fh = np.sqrt(np.maximum(1.0 - (fd / 0.022) ** 2, 0.0))
                col = col * (1.0 - fm[:, :, None]) + blossom_c.reshape(1, 1, 3) * (0.76 + 0.42 * fh[:, :, None]) * fm[:, :, None]
                alpha = np.maximum(alpha, fm)
                height = np.where(fm > 0.3, np.maximum(height, 0.90 * fh), height)
                rough = np.where(fm > 0.3, 0.60, rough)

        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(height * 0.004, 0.28, 0.32, strength=0.95)
        return col, ao, rough, metal, nrm, alpha

    return rural._baked_organic_mat(
        "Oasis Alfalfa Alpha", make_alfalfa, None, None, None, None,
        size=512, alpha_map=True, alpha_cutoff=0.42, double_sided=True,
        transmission=0.16, sheen=0.18, normal_strength=0.80, tag="rural87v3",
    )


def oasis_crop(coll, name="Oasis Crop", seed=1):
    """Desert irrigated oasis strip forage/alfalfa clump (~0.50 m wide × ~0.50 m tall):
    dense lush emerald trifoliate leafy sprays topped with tiny violet-lavender alfalfa blossoms."""
    import bmesh
    from mathutils import Vector
    import rural

    rng = random.Random(seed)
    alf_m = _oasis_crop_mats()
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")

    # 18 radiating cupped leafy alfalfa sprays creating a thick pillowy irrigated green bed
    for i in range(18):
        rad = 0.16 * math.sqrt((i + 0.5) / 18.0)
        ang = i * 2.39996 + rng.uniform(-0.28, 0.28)
        bx, by = rad * math.cos(ang), rad * math.sin(ang)
        is_center = i < 6
        el = rng.uniform(0.95, 1.32) if is_center else rng.uniform(0.45, 0.88)
        bdir = Vector((math.cos(ang) * math.cos(el), math.sin(ang) * math.cos(el), math.sin(el)))
        _add_foliage_bough(
            bm, uv_layer, 0, Vector((bx, by, 0.0)), bdir,
            length=rng.uniform(0.38, 0.54) if is_center else rng.uniform(0.32, 0.46),
            width=rng.uniform(0.24, 0.32),
            roll=rng.uniform(-0.55, 0.55), v_fold=0.22, arch=0.15, segs=2,
        )

    return rural._finalize_organic_bm(bm, [alf_m], name, coll)


# ---- biome farmland field presets & helper ---------------------------------------------------------------------------

def _soil_mat(name, col_rgb, dark_rgb, seed, rough_base=0.92, tile=(2.4, 2.4)):
    """Lazy-baked GLB-safe field soil material."""
    import numpy as np
    import bake as BAKE
    import rural

    def make():
        sz = 256
        n1 = BAKE._tileable_fbm(sz, base_freq=7, octaves=4, seed=seed)
        n2 = BAKE._tileable_fbm(sz, base_freq=22, octaves=3, seed=seed + 13)
        h = 0.65 * n1 + 0.35 * n2
        c0 = np.array(col_rgb, dtype=np.float32).reshape(1, 1, 3)
        c1 = np.array(dark_rgb, dtype=np.float32).reshape(1, 1, 3)
        col = c1 * (1.0 - h[:, :, None]) + c0 * h[:, :, None]
        ao = np.clip(0.55 + 0.45 * h, 0.45, 1.0)
        rough = np.clip(rough_base + 0.06 * (1.0 - h), 0.78, 0.98)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(h * 0.008, tile[0], tile[1], strength=0.90)
        return col, ao, rough, metal, nrm

    return rural._baked_organic_mat(name, make, None, None, None, None, size=256, tile=tile, tag="rural87v3")


def _ditch_water_mat():
    """Lazy-baked GLB-safe glossy irrigation ditch water material."""
    import numpy as np
    import bake as BAKE
    import rural

    def make():
        sz = 128
        rip = BAKE._tileable_fbm(sz, base_freq=10, octaves=2, seed=8799, stretch=(0.4, 2.8))
        col = np.broadcast_to(np.array([0.045, 0.095, 0.088], dtype=np.float32).reshape(1, 1, 3), (sz, sz, 3)).copy()
        col *= 0.88 + 0.20 * rip[:, :, None]
        ao = np.ones((sz, sz), dtype=np.float32)
        rough = np.full((sz, sz), 0.08, dtype=np.float32)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(rip * 0.0012, 1.2, 1.2, strength=0.45)
        return col, ao, rough, metal, nrm

    return rural._baked_organic_mat("Oasis Ditch Water PBR", make, None, None, None, None,
                                    size=128, coat=0.65, coat_rough=0.04, ior=1.333, tag="rural87v3")


# Farmland mix modes covering every biome from common 73 / common 87.
BIOME_CROP_MODES = {
    "corn": dict(biome="temperate", row=0.76, plant=0.27, jitter=0.25, h_min=0.85, h_max=1.12,
                 align=False, stagger=0.0, furrow=0.024, wind=0.018,
                 soil=("Soil Temper Loam", (0.14, 0.095, 0.062), (0.065, 0.044, 0.028), 8801)),
    "wheat": dict(biome="temperate/mediterranean", row=0.34, plant=0.34, jitter=0.32, h_min=0.82, h_max=1.10,
                  align=False, stagger=0.0, furrow=0.005, wind=0.085,
                  soil=("Soil Wheat Stubble", (0.32, 0.25, 0.13), (0.18, 0.13, 0.07), 8802)),
    "orchard": dict(biome="temperate", row=5.4, plant=5.0, jitter=0.14, h_min=0.88, h_max=1.12,
                    align=False, stagger=0.5, furrow=0.0, wind=0.0,
                    soil=("Soil Orchard Meadow", (0.11, 0.18, 0.055), (0.065, 0.11, 0.032), 8803)),
    "hedgerow": dict(biome="temperate", row=3.0, plant=2.85, jitter=0.04, h_min=0.92, h_max=1.08,
                     align=True, stagger=0.0, furrow=0.0, wind=0.0,
                     soil=("Soil Pasture Turf", (0.11, 0.19, 0.055), (0.068, 0.12, 0.035), 8804)),
    "hay_meadow": dict(biome="taiga", row=0.44, plant=0.44, jitter=0.52, h_min=0.82, h_max=1.16,
                       align=False, stagger=0.0, furrow=0.0, wind=0.095,
                       soil=("Soil Boreal Meadow", (0.085, 0.145, 0.048), (0.048, 0.082, 0.030), 8805)),
    "olive_grove": dict(biome="mediterranean", row=6.8, plant=6.4, jitter=0.16, h_min=0.88, h_max=1.14,
                        align=False, stagger=0.5, furrow=0.0, wind=0.0,
                        soil=("Soil Med Terracotta", (0.34, 0.22, 0.13), (0.20, 0.13, 0.075), 8806)),
    "vineyard": dict(biome="mediterranean", row=2.4, plant=2.2, jitter=0.02, h_min=0.96, h_max=1.04,
                     align=True, stagger=0.0, furrow=0.018, wind=0.0,
                     soil=("Soil Med Vineyard", (0.31, 0.23, 0.15), (0.17, 0.12, 0.08), 8807)),
    "grain": dict(biome="steppe/savanna", row=0.36, plant=0.36, jitter=0.35, h_min=0.84, h_max=1.12,
                  align=False, stagger=0.0, furrow=0.004, wind=0.105,
                  soil=("Soil Steppe Grain", (0.34, 0.26, 0.14), (0.20, 0.15, 0.08), 8808)),
    "rangeland": dict(biome="steppe/savanna", row=0.82, plant=0.78, jitter=0.78, h_min=0.78, h_max=1.32,
                      align=False, stagger=0.5, furrow=0.0, wind=0.045,
                      soil=("Soil Steppe Earth", (0.33, 0.25, 0.15), (0.19, 0.14, 0.085), 8809)),
    "plantation": dict(biome="tropical", row=3.4, plant=2.8, jitter=0.18, h_min=0.86, h_max=1.14,
                       align=False, stagger=0.25, furrow=0.032, wind=0.022,
                       soil=("Soil Tropical Loam", (0.13, 0.082, 0.045), (0.058, 0.036, 0.020), 8810)),
    "oasis": dict(biome="desert", row=0.46, plant=0.46, jitter=0.38, h_min=0.84, h_max=1.16,
                  align=False, stagger=0.0, furrow=0.006, wind=0.035,
                  soil=("Soil Oasis Wet Earth", (0.18, 0.14, 0.082), (0.095, 0.072, 0.044), 8811)),
}


def _make_mode_templates(mode, lib_coll, seed):
    """Build 2-3 seeded template plants for `mode` inside `lib_coll`."""
    import rural

    if mode == "corn":
        return [rural.corn_stalk(lib_coll, f"Corn {i}", h, seed + i) for i, h in enumerate((2.3, 2.5, 2.2))]
    if mode in ("wheat", "grain"):
        return [rural.wheat_tuft(lib_coll, f"Wheat {i}", seed + 10 + i) for i in range(2)]
    if mode == "orchard":
        return [apple_tree(lib_coll, f"Apple Tree {i}", seed + 20 + i) for i in range(2)]
    if mode == "hedgerow":
        return [hedgerow_section(lib_coll, f"Hedgerow {i}", seed + 30 + i) for i in range(2)]
    if mode == "hay_meadow":
        return [hay_meadow_tuft(lib_coll, f"Hay Meadow {i}", seed + 40 + i) for i in range(2)]
    if mode == "olive_grove":
        return [olive_tree(lib_coll, f"Olive Tree {i}", seed + 50 + i) for i in range(2)]
    if mode == "vineyard":
        return [vineyard_vine(lib_coll, f"Vineyard Vine {i}", seed + 60 + i) for i in range(2)]
    if mode == "rangeland":
        return [rangeland_tuft(lib_coll, f"Rangeland {i}", seed + 70 + i) for i in range(2)]
    if mode == "plantation":
        return [banana_plant(lib_coll, f"Banana Plant {i}", seed + 80 + i) for i in range(2)]
    if mode == "oasis":
        return [oasis_crop(lib_coll, f"Oasis Crop {i}", seed + 90 + i) for i in range(2)]
    raise ValueError(f"Unknown biome crop mode: {mode!r}")


def crop_field(coll, name, mode, size_x, size_y, seed=1, loc=(0.0, 0.0, 0.0), lib_parent=None):
    """Build a complete biome farmland field using `rural.crop_group()` for any mode in `BIOME_CROP_MODES`.

    Special field compositions:
      - `"hedgerow"`: pasture/crop interior framed by continuous `hedgerow_section` margins along the edges.
      - `"oasis"`: lush irrigated `oasis_crop` strips flanking a sunken irrigation ditch with a `date_palm` line.
    Returns the list of created objects in `coll`."""
    import bmesh
    import gd_building as G
    import rural

    spec = BIOME_CROP_MODES[mode]
    parent = lib_parent or bpy.context.scene.collection
    lib = bpy.data.collections.new(f"{name} Templates")
    parent.children.link(lib)
    lib.hide_render = lib.hide_viewport = True

    ng = rural.crop_group()
    soil_m = _soil_mat(*spec["soil"])
    created = []

    def _inst_strip(sub_name, cx, cy, sx, sy, plants_coll, sp, sub_seed):
        ob = bpy.data.objects.new(sub_name, bpy.data.meshes.new(sub_name))
        ob.location = (loc[0] + cx, loc[1] + cy, loc[2])
        coll.objects.link(ob)
        mod = ob.modifiers.new("Crop Rows", "NODES")
        mod.node_group = ng
        vals = {
            "Size X": sx, "Size Y": sy,
            "Row Spacing": sp["row"], "Plant Spacing": sp["plant"],
            "Jitter": sp["jitter"], "Height Min": sp["h_min"], "Height Max": sp["h_max"],
            "Seed": sub_seed, "Plants": plants_coll, "Soil": _soil_mat(*sp["soil"]),
            "Align Rows": sp["align"], "Row Stagger": sp["stagger"],
            "Furrow Depth": sp["furrow"], "Wind Lean": sp["wind"],
        }
        for k, v in vals.items():
            G.set_input(ob, mod, k, v)
        created.append(ob)
        return ob

    if mode == "oasis":
        # Irrigated oasis strip: sunken central water ditch + lush alfalfa strips + flanking date palms
        ditch_w = 1.4
        strip_y = max(2.2, (size_y - ditch_w - 0.8) * 0.5)
        _make_mode_templates("oasis", lib, seed)
        for side, tag in ((-1.0, "South"), (1.0, "North")):
            _inst_strip(f"{name} {tag}", 0.0, side * (ditch_w * 0.5 + 0.4 + strip_y * 0.5),
                        size_x, strip_y, lib, spec, seed + (1 if side < 0 else 2))

        # Sunken irrigation ditch channel + glossy water ribbon
        d_bm = bmesh.new()
        uv_l = d_bm.loops.layers.uv.new("UVMap")
        hx = size_x * 0.5
        profile = [(-ditch_w * 0.72, 0.03), (-ditch_w * 0.44, -0.22), (ditch_w * 0.44, -0.22), (ditch_w * 0.72, 0.03)]
        v0 = [d_bm.verts.new((-hx, py, pz)) for py, pz in profile]
        v1 = [d_bm.verts.new((hx, py, pz)) for py, pz in profile]
        for i in range(len(profile) - 1):
            f = d_bm.faces.new((v0[i], v1[i], v1[i + 1], v0[i + 1]))
            f.material_index = 0
            for lp, uv in zip(f.loops, ((0.0, i), (size_x * 0.5, i), (size_x * 0.5, i + 1), (0.0, i + 1))):
                lp[uv_l].uv = uv
        w_y = ditch_w * 0.48
        wf = d_bm.faces.new((
            d_bm.verts.new((-hx, -w_y, -0.07)), d_bm.verts.new((hx, -w_y, -0.07)),
            d_bm.verts.new((hx, w_y, -0.07)), d_bm.verts.new((-hx, w_y, -0.07)),
        ))
        wf.material_index = 1
        for lp, uv in zip(wf.loops, ((0.0, 0.0), (size_x * 0.5, 0.0), (size_x * 0.5, 1.0), (0.0, 1.0))):
            lp[uv_l].uv = uv
        d_ob = rural._finalize_organic_bm(d_bm, [soil_m, _ditch_water_mat()], f"{name} Ditch", coll)
        d_ob.location = loc
        created.append(d_ob)

        # Flanking line of oasis date palms in their own sibling collection (never inside the alfalfa collection!)
        palm_lib = bpy.data.collections.new(f"{name} Palm Templates")
        parent.children.link(palm_lib)
        palm_lib.hide_render = palm_lib.hide_viewport = True
        palms = [date_palm(palm_lib, f"Date Palm {i}", seed + 120 + i) for i in range(2)]
        rng = random.Random(seed + 130)
        n_p = max(2, int(size_x // 7.5))
        for i in range(n_p):
            px = -hx + 3.0 + i * ((size_x - 6.0) / max(n_p - 1, 1)) + rng.uniform(-0.8, 0.8)
            side = -1.0 if i % 2 == 0 else 1.0
            p_copy = palms[i % len(palms)].copy()
            p_copy.location = (loc[0] + px, loc[1] + side * (ditch_w * 0.5 + 1.1), loc[2])
            p_copy.rotation_euler = (0.0, 0.0, rng.uniform(0.0, math.tau))
            sc = rng.uniform(0.88, 1.12)
            p_copy.scale = (sc, sc, sc)
            coll.objects.link(p_copy)
            created.append(p_copy)
        return created

    if mode == "hedgerow":
        # Temperate hedgerowed field: pasture/wheat interior bordered by continuous hawthorn hedgerows
        hedge_lib = bpy.data.collections.new(f"{name} Hedge Templates")
        parent.children.link(hedge_lib)
        hedge_lib.hide_render = hedge_lib.hide_viewport = True
        _make_mode_templates("hedgerow", hedge_lib, seed)
        # Interior field (mixed hay meadow / pasture)
        _make_mode_templates("hay_meadow", lib, seed + 5)
        inner_sp = dict(BIOME_CROP_MODES["hay_meadow"], row=0.62, plant=0.62)
        _inst_strip(f"{name} Pasture", 0.0, 0.0, max(2.0, size_x - 2.4), max(2.0, size_y - 2.4), lib, inner_sp, seed + 1)
        # Front & back hedgerow borders along X + side borders along Y
        rng = random.Random(seed + 33)
        hedges = list(hedge_lib.objects)
        hx, hy = size_x * 0.5, size_y * 0.5
        for side in (-1.0, 1.0):
            nx = max(1, int(round(size_x / 2.85)))
            for i in range(nx):
                ob = hedges[i % len(hedges)].copy()
                ob.location = (loc[0] - hx + (i + 0.5) * (size_x / nx), loc[1] + side * hy, loc[2])
                ob.rotation_euler = (0.0, 0.0, (0.0 if side > 0 else math.pi) + rng.uniform(-0.04, 0.04))
                coll.objects.link(ob)
                created.append(ob)
        for side in (-1.0, 1.0):
            ny = max(1, int(round(size_y / 2.85)))
            for i in range(ny):
                ob = hedges[i % len(hedges)].copy()
                ob.location = (loc[0] + side * hx, loc[1] - hy + (i + 0.5) * (size_y / ny), loc[2])
                ob.rotation_euler = (0.0, 0.0, math.pi * 0.5 * side + rng.uniform(-0.04, 0.04))
                coll.objects.link(ob)
                created.append(ob)
        return created

    _make_mode_templates(mode, lib, seed)
    _inst_strip(name, 0.0, 0.0, size_x, size_y, lib, spec, seed)
    return created
