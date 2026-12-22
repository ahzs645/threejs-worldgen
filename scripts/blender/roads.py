"""Roads from curves: one Geometry Nodes group for avenues, winding subdivision streets, cul-de-sacs and country roads.

Each road is a poly-curve object with the "GD Road" modifier. The group sweeps profiled ribbons along the curve:
crowned asphalt, an optional raised median with rounded concrete curbs, raised sidewalks with rounded bullnose curbs
and gutter pans, feathered gravel shoulders, solid edge/median lines, trimmed dashed lane dividers, and an optional
open-mouth cul-de-sac bulb with smooth flared curb returns and a continuous rounded-curb sidewalk ring.

Every strip stores curve-aligned metre-scale UVs in `UVMap` (U = distance along the road in metres, V = across) and
uses GLB-safe baked PBR image textures (CC0 asphalt, concrete, gravel + procedural patches, tar cracks, panel joints,
worn thermoplastic paint, and feathered shoulder alpha) so everything survives a glTF/GLB export identically.

Plain-Python helpers smooth control points into polylines and sample them for lot layout.
"""

import hashlib
import json
import math
import os
import struct
import sys
import zlib

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bake as BAKE  # noqa: E402
import gd_building as G  # noqa: E402
import toon_kit as K  # noqa: E402

GROUP = "GD Road"
ROAD_BAKE_VERSION = 4

_road_mats_cache = {}


# ---- polylines ---------------------------------------------------------------------------------------------------------

def smooth(ctrl, step=2.0):
    """Catmull-Rom through 2D control points, resampled about every `step` metres."""
    pts = [ctrl[0]] + list(ctrl) + [ctrl[-1]]
    out = []
    for i in range(1, len(pts) - 2):
        p0, p1, p2, p3 = pts[i - 1], pts[i], pts[i + 1], pts[i + 2]
        n = max(2, int(math.dist(p1, p2) / step))
        for k in range(n):
            t = k / n
            t2, t3 = t * t, t * t * t
            out.append(tuple(0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * t + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * t2
                                    + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * t3) for j in range(2)))
    out.append(tuple(ctrl[-1]))
    return out


def length(pl):
    return sum(math.dist(pl[i], pl[i + 1]) for i in range(len(pl) - 1))


def sample(pl, d):
    """(point, unit tangent) at distance d along the polyline (clamped)."""
    for i in range(len(pl) - 1):
        seg = math.dist(pl[i], pl[i + 1])
        if d <= seg or i == len(pl) - 2:
            t = min(max(d / seg if seg else 0.0, 0.0), 1.0)
            a, b = pl[i], pl[i + 1]
            tx, ty = (b[0] - a[0]) / (seg or 1), (b[1] - a[1]) / (seg or 1)
            return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t), (tx, ty)
        d -= seg
    return pl[-1], (1.0, 0.0)


def distance_to(pl, p):
    best = float("inf")
    for i in range(len(pl) - 1):
        (ax, ay), (bx, by) = pl[i], pl[i + 1]
        dx, dy = bx - ax, by - ay
        L2 = dx * dx + dy * dy or 1e-9
        t = min(max(((p[0] - ax) * dx + (p[1] - ay) * dy) / L2, 0.0), 1.0)
        best = min(best, math.hypot(p[0] - ax - t * dx, p[1] - ay - t * dy))
    return best


def sub_polyline(pl, d0, d1):
    """Part of the polyline between distances d0 and d1."""
    out = [sample(pl, d0)[0]]
    acc = 0.0
    for i in range(len(pl) - 1):
        seg = math.dist(pl[i], pl[i + 1])
        if d0 < acc + seg < d1:
            out.append(pl[i + 1])
        acc += seg
    out.append(sample(pl, d1)[0])
    return out


# ---- GLB-safe baked road PBR materials ---------------------------------------------------------------------------------

def _write_png_rgba(path, arr_u8):
    """Write an (H, W, 4) uint8 RGBA array to an exact PNG file (no colour-space mangling)."""
    h, w, c = arr_u8.shape
    assert c == 4
    raw = b"".join(b"\x00" + arr_u8[y].tobytes() for y in range(h))

    def chunk(tag, data):
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, level=6)) + chunk(b"IEND", b"")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "wb") as f:
        f.write(png)
    os.replace(tmp, path)


def _tileable_fbm_rect(h, w, base_freq_u=4, base_freq_v=4, octaves=3, seed=17):
    """Seamless periodic 2D fBm noise on an (h, w) rectangular grid in [0, 1]."""
    rng = np.random.default_rng(seed)
    fy = np.fft.fftfreq(h, d=1.0 / h)[:, None]
    fx = np.fft.rfftfreq(w, d=1.0 / w)[None, :]
    rx = fx / max(float(base_freq_u), 0.5)
    ry = fy / max(float(base_freq_v), 0.5)
    r = np.sqrt(rx * rx + ry * ry)
    max_r = float(2 ** max(octaves, 1))
    amp = np.where((r >= 0.5) & (r <= max_r), 1.0 / np.maximum(r, 0.5) ** 1.35, 0.0).astype(np.float32)
    amp[0, 0] = 0.0
    phases = rng.uniform(0.0, 2.0 * math.pi, size=amp.shape).astype(np.float32)
    field = np.fft.irfft2(amp * (np.cos(phases) + 1j * np.sin(phases)), s=(h, w)).astype(np.float32)
    lo, hi = float(field.min()), float(field.max())
    if hi - lo < 1e-6:
        return np.full((h, w), 0.5, dtype=np.float32)
    return (field - lo) / (hi - lo)


def _tile_cc0(archetype, tile_size, rep_v, rep_u):
    """Load a CC0 PBR set at `tile_size` and tile it `(rep_v, rep_u)` times."""
    cc0 = BAKE._load_cc0_set(archetype, tile_size)
    if cc0 is None:
        return None
    out = {}
    for k in ("color", "normal", "ao", "rough", "metal"):
        arr = cc0.get(k)
        if arr is None:
            out[k] = None
        elif arr.ndim == 3:
            out[k] = np.tile(arr, (rep_v, rep_u, 1))
        else:
            out[k] = np.tile(arr, (rep_v, rep_u))
    return out


def _smoothstep(edge0, edge1, x):
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _bake_paths(kind, spec):
    digest = hashlib.sha256(json.dumps(spec, sort_keys=True).encode("utf-8")).hexdigest()[:12]
    stem = f"gd_road_{kind}_{digest}"
    return {
        "basecolor": os.path.join(BAKE.BAKED_DIR, f"{stem}_basecolor.png"),
        "orm": os.path.join(BAKE.BAKED_DIR, f"{stem}_orm.png"),
        "normal": os.path.join(BAKE.BAKED_DIR, f"{stem}_normal.png"),
    }


def _transform_cc0_patch(patch, rot_k, flip_x):
    """Apply 90-deg CCW rotation `rot_k` and optional horizontal flip to a CC0 patch dict, rotating normals properly."""
    out = {}
    for k in ("color", "ao", "rough"):
        arr = patch.get(k)
        if arr is None:
            out[k] = None
            continue
        a = np.rot90(arr, rot_k) if rot_k else arr
        if flip_x:
            a = a[:, ::-1]
        out[k] = np.ascontiguousarray(a)
    nor = patch.get("normal")
    if nor is None:
        out["normal"] = None
    else:
        n = np.rot90(nor, rot_k).copy() if rot_k else nor.copy()
        nx, ny = n[:, :, 0].copy(), n[:, :, 1].copy()
        if rot_k == 1:
            n[:, :, 0], n[:, :, 1] = -ny, nx
        elif rot_k == 2:
            n[:, :, 0], n[:, :, 1] = -nx, -ny
        elif rot_k == 3:
            n[:, :, 0], n[:, :, 1] = ny, -nx
        if flip_x:
            n = n[:, ::-1, :].copy()
            n[:, :, 0] *= -1.0
        out["normal"] = np.ascontiguousarray(n)
    return out


def _flatten_lowfreq_strip(arr, radius=24):
    """Remove broad low-frequency brightness drift from a source crop while preserving mean and fine grain."""
    if arr is None:
        return None
    # Separable box blur via cumulative sum (edge-padded) to estimate slow illumination drift.
    k = 2 * radius + 1
    if arr.ndim == 3:
        pad = np.pad(arr, ((radius, radius), (radius, radius), (0, 0)), mode="reflect")
        cs = np.cumsum(np.pad(pad, ((1, 0), (0, 0), (0, 0)), mode="constant"), axis=0)
        vblur = (cs[k:] - cs[:-k]) / k
        cs2 = np.cumsum(np.pad(vblur, ((0, 0), (1, 0), (0, 0)), mode="constant"), axis=1)
        blur = (cs2[:, k:] - cs2[:, :-k]) / k
        mean = arr.mean(axis=(0, 1), keepdims=True)
        return np.clip(arr - (blur - mean) * 0.80, 0.0, 1.0).astype(np.float32)
    pad = np.pad(arr, ((radius, radius), (radius, radius)), mode="reflect")
    cs = np.cumsum(np.pad(pad, ((1, 0), (0, 0)), mode="constant"), axis=0)
    vblur = (cs[k:] - cs[:-k]) / k
    cs2 = np.cumsum(np.pad(vblur, ((0, 0), (1, 0)), mode="constant"), axis=1)
    blur = (cs2[:, k:] - cs2[:, :-k]) / k
    mean = float(arr.mean())
    return np.clip(arr - (blur - mean) * 0.80, 0.0, 1.0).astype(np.float32)


def _downsample_array(arr, out_h, out_w):
    """Anti-aliased bilinear/box resize for 2D or 3D float32 arrays."""
    if arr is None:
        return None
    is_2d = arr.ndim == 2
    a = arr[:, :, None] if is_2d else arr
    h, w, c = a.shape
    if h == out_h and w == out_w:
        return arr.copy()
    # Integer box pre-filter when shrinking by >= 2x to avoid aliasing sparkle
    fy = max(1, h // out_h)
    fx = max(1, w // out_w)
    if fy > 1 or fx > 1:
        ch = (h // fy) * fy
        cw = (w // fx) * fx
        a = a[:ch, :cw].reshape(ch // fy, fy, cw // fx, fx, c).mean(axis=(1, 3))
        h, w, c = a.shape
    ys = np.linspace(0, h - 1, out_h, dtype=np.float32)
    xs = np.linspace(0, w - 1, out_w, dtype=np.float32)
    y0 = np.floor(ys).astype(np.int32)
    x0 = np.floor(xs).astype(np.int32)
    y1 = np.minimum(y0 + 1, h - 1)
    x1 = np.minimum(x0 + 1, w - 1)
    wy = (ys - y0)[:, None, None]
    wx = (xs - x0)[None, :, None]
    top = a[y0][:, x0] * (1.0 - wx) + a[y0][:, x1] * wx
    bot = a[y1][:, x0] * (1.0 - wx) + a[y1][:, x1] * wx
    res = (top * (1.0 - wy) + bot * wy).astype(np.float32)
    return res[:, :, 0] if is_2d else res


def _synthesize_seamless_cc0(src_crop, out_h, out_w, patch_px, seed=42):
    """Variance-preserving stochastic patch synthesis on an (out_h, out_w) toroidal canvas.

    Produces a 100% seamless, non-periodic texture from a crack-free CC0 crop without overlap blur
    (Heitz & Neyret variance-preserving normalization: mean + sum(w * (x - mean)) / sqrt(sum(w^2))).
    """
    rng = np.random.default_rng(seed)
    base = {
        "color": _flatten_lowfreq_strip(src_crop["color"], radius=max(8, patch_px // 4)),
        "ao": _flatten_lowfreq_strip(src_crop["ao"], radius=max(8, patch_px // 4)),
        "rough": _flatten_lowfreq_strip(src_crop["rough"], radius=max(8, patch_px // 4)),
        "normal": src_crop["normal"],
    }
    variants = [_transform_cc0_patch(base, rk, fx) for rk in range(4) for fx in (False, True)]

    mean_col = base["color"].mean(axis=(0, 1), keepdims=True).astype(np.float32) if base["color"] is not None else None
    mean_ao = float(base["ao"].mean()) if base["ao"] is not None else 1.0
    mean_rough = float(base["rough"].mean()) if base["rough"] is not None else 0.85

    t_lin = (np.arange(patch_px, dtype=np.float32) + 0.5) / patch_px
    win1d = np.sin(math.pi * t_lin) ** 2
    win = np.outer(win1d, win1d).astype(np.float32)
    win2 = (win * win).astype(np.float32)
    win3 = win[:, :, None]

    acc_col = np.zeros((out_h, out_w, 3), dtype=np.float32) if mean_col is not None else None
    acc_ao = np.zeros((out_h, out_w), dtype=np.float32) if base["ao"] is not None else None
    acc_rough = np.zeros((out_h, out_w), dtype=np.float32) if base["rough"] is not None else None
    acc_nxy = np.zeros((out_h, out_w, 2), dtype=np.float32) if base["normal"] is not None else None
    sum_w2 = np.zeros((out_h, out_w), dtype=np.float32)

    step = max(16, patch_px // 2)
    ny_grid = max(2, int(round(out_h / step)))
    nx_grid = max(2, int(round(out_w / step)))
    sy_step = out_h / ny_grid
    sx_step = out_w / nx_grid
    jit = int(round(step * 0.28))

    for gy in range(ny_grid):
        for gx in range(nx_grid):
            v = variants[int(rng.integers(0, len(variants)))]
            sh, sw = v["color"].shape[:2] if v["color"] is not None else v["normal"].shape[:2]
            py = int(rng.integers(0, max(1, sh - patch_px + 1)))
            px = int(rng.integers(0, max(1, sw - patch_px + 1)))

            dy = (int(round(gy * sy_step)) + int(rng.integers(-jit, jit + 1))) % out_h
            dx = (int(round(gx * sx_step)) + int(rng.integers(-jit, jit + 1))) % out_w

            # Split toroidal wrap into 1-4 contiguous rectangular blits (fast, no fancy-index copy)
            y_spans = [(dy, out_h, 0, out_h - dy), (0, dy + patch_px - out_h, out_h - dy, patch_px)] if dy + patch_px > out_h else [(dy, dy + patch_px, 0, patch_px)]
            x_spans = [(dx, out_w, 0, out_w - dx), (0, dx + patch_px - out_w, out_w - dx, patch_px)] if dx + patch_px > out_w else [(dx, dx + patch_px, 0, patch_px)]

            for oy0, oy1, wy0, wy1 in y_spans:
                for ox0, ox1, wx0, wx1 in x_spans:
                    w_sub = win[wy0:wy1, wx0:wx1]
                    w3_sub = win3[wy0:wy1, wx0:wx1]
                    sum_w2[oy0:oy1, ox0:ox1] += win2[wy0:wy1, wx0:wx1]
                    if acc_col is not None:
                        c_sub = v["color"][py + wy0:py + wy1, px + wx0:px + wx1]
                        acc_col[oy0:oy1, ox0:ox1] += (c_sub - mean_col) * w3_sub
                    if acc_ao is not None:
                        a_sub = v["ao"][py + wy0:py + wy1, px + wx0:px + wx1]
                        acc_ao[oy0:oy1, ox0:ox1] += (a_sub - mean_ao) * w_sub
                    if acc_rough is not None:
                        r_sub = v["rough"][py + wy0:py + wy1, px + wx0:px + wx1]
                        acc_rough[oy0:oy1, ox0:ox1] += (r_sub - mean_rough) * w_sub
                    if acc_nxy is not None:
                        n_sub = v["normal"][py + wy0:py + wy1, px + wx0:px + wx1, :2]
                        acc_nxy[oy0:oy1, ox0:ox1] += n_sub * w3_sub

    inv_rms = 1.0 / np.sqrt(np.maximum(sum_w2, 1e-6))
    out = {}
    out["color"] = np.clip(mean_col + acc_col * inv_rms[:, :, None], 0.0, 1.0).astype(np.float32) if acc_col is not None else None
    out["ao"] = np.clip(mean_ao + acc_ao * inv_rms, 0.0, 1.0).astype(np.float32) if acc_ao is not None else None
    out["rough"] = np.clip(mean_rough + acc_rough * inv_rms, 0.0, 1.0).astype(np.float32) if acc_rough is not None else None
    if acc_nxy is not None:
        nxy = np.clip(acc_nxy * inv_rms[:, :, None], -0.92, 0.92)
        nz = np.sqrt(np.clip(1.0 - nxy[:, :, 0] ** 2 - nxy[:, :, 1] ** 2, 0.06, 1.0))
        n = np.stack([nxy[:, :, 0], nxy[:, :, 1], nz], axis=-1)
        out["normal"] = (n / np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-5)).astype(np.float32)
    else:
        out["normal"] = None
    return out


def _bake_road_asphalt():
    """Bake 28m x 28m non-repeating worn road asphalt: crack-free CC0 aggregate, macro weathering, sparse tar cracks.

    Synthesizes aggregate stochastically from the crack-free band of CC0 `asphalt_02` so zero scan-seam
    gridlines or repeating rectangular patches ever appear at 5-50 m; lane-aligned wheel paths and
    world-space macro variation are added on top via glTF vertex colors (`COLOR_0`) in Geometry Nodes.
    """
    h = w = 2048
    tile_u = tile_v = 28.0
    spec = {"v": ROAD_BAKE_VERSION, "kind": "asphalt_stoch", "h": h, "w": w, "tile": [tile_u, tile_v]}
    paths = _bake_paths("asphalt", spec)
    if all(os.path.exists(p) for p in paths.values()):
        return paths, (tile_u, tile_v)

    # Extract 100% crack-free vertical band x in [205, 585] from 1024px CC0 asphalt_02, resize to true aggregate scale
    raw_cc0 = BAKE._load_cc0_set("asphalt", 1024)
    cc0 = None
    if raw_cc0 is not None:
        crop = {}
        for k in ("color", "normal", "ao", "rough"):
            arr = raw_cc0.get(k)
            if arr is None:
                crop[k] = None
            else:
                band = arr[:, 205:585]
                # 380x1024 (~1.11m x 3.0m) -> 98x264 (~1.2x physical aggregate scale at 73 px/m, crisp 1-2cm stones)
                crop[k] = _downsample_array(band, 264, 98)
        if crop["normal"] is not None:
            crop["normal"] /= np.maximum(np.linalg.norm(crop["normal"], axis=-1, keepdims=True), 1e-5)
        cc0 = _synthesize_seamless_cc0(crop, h, w, patch_px=88, seed=103)

    u = (np.arange(w, dtype=np.float32) + 0.5) / w
    v = 1.0 - (np.arange(h, dtype=np.float32) + 0.5) / h
    U, V = np.meshgrid(u, v)

    # Calibrated weathered road asphalt reflectance (slightly lifted so vertex-color multiply ~0.90 lands at ~0.072)
    base_rgb = np.array((0.076, 0.079, 0.085), dtype=np.float32).reshape(1, 1, 3)
    if cc0 is not None and cc0["color"] is not None:
        scan = cc0["color"]
        lum = 0.2126 * scan[:, :, 0] + 0.7152 * scan[:, :, 1] + 0.0722 * scan[:, :, 2]
        mean_lum = float(np.maximum(np.mean(lum), 1e-4))
        val_ratio = np.clip(1.0 + (lum / mean_lum - 1.0) * 0.96, 0.50, 1.50)[:, :, None]
        base_lin = base_rgb * val_ratio
    else:
        g = _tileable_fbm_rect(h, w, 240, 240, 3, seed=101)
        base_lin = base_rgb * (0.82 + 0.36 * g)[:, :, None]

    # Crisp micro-aggregate grain (~2-7cm stones) + subtle pixel-scale quartz flecks + broad low-freq weathering
    fine_grain = _tileable_fbm_rect(h, w, 380, 380, 2, seed=107)
    mid_grain = _tileable_fbm_rect(h, w, 40, 40, 2, seed=111)
    macro_a = _tileable_fbm_rect(h, w, 1, 1, 3, seed=109)
    macro_b = _tileable_fbm_rect(h, w, 2, 3, 2, seed=113)
    rng_chip = np.random.default_rng(119)
    chip_u = rng_chip.random((h, w), dtype=np.float32)
    quartz = _smoothstep(0.93, 0.995, chip_u) * 0.22 + _smoothstep(0.84, 0.96, fine_grain) * 0.09
    pit = _smoothstep(0.08, 0.01, chip_u) * 0.14
    mineral_tint = (macro_b - 0.5) * 0.045
    tone = 1.0 + 0.070 * (macro_a - 0.5) + 0.025 * (mid_grain - 0.5) + 0.065 * (fine_grain - 0.5) + quartz - pit
    base_lin = base_lin * tone[:, :, None]
    base_lin[:, :, 0] *= (1.0 + mineral_tint)
    base_lin[:, :, 2] *= (1.0 - mineral_tint)

    height = (fine_grain - 0.5) * 0.0014 + (quartz - pit) * 0.0009 + (mid_grain - 0.5) * 0.0004
    ao = cc0["ao"].copy() if (cc0 is not None and cc0["ao"] is not None) else np.ones((h, w), dtype=np.float32)
    ao = np.clip(ao * (0.94 + 0.12 * fine_grain - pit * 0.45), 0.36, 1.0)
    if cc0 is not None and cc0["rough"] is not None:
        sr = cc0["rough"]
        rough = 0.86 + (sr - float(np.mean(sr))) * 0.58
    else:
        rough = 0.86 + (fine_grain - 0.5) * 0.12
    rough = rough + (macro_a - 0.5) * 0.07 + (mid_grain - 0.5) * 0.03 - quartz * 0.12

    # Sparse, organic tar-sealed thermal cracks (3 short asymmetric meandering cracks across 28m x 28m, no rectangles)
    warp1 = (_tileable_fbm_rect(h, w, 5, 5, 3, seed=137) - 0.5) * 0.065
    warp2 = (_tileable_fbm_rect(h, w, 12, 12, 3, seed=149) - 0.5) * 0.028
    w_mod = 0.65 + 0.55 * _tileable_fbm_rect(h, w, 16, 16, 2, seed=157)
    crack_mask = np.zeros((h, w), dtype=np.float32)
    crack_halo = np.zeros((h, w), dtype=np.float32)

    def add_segment_crack(u0, v0, u1, v1, half_w, strength, warp_field):
        nonlocal crack_mask, crack_halo
        du_seg, dv_seg = u1 - u0, v1 - v0
        seg_len = math.hypot(du_seg, dv_seg) or 1e-6
        tx, ty = du_seg / seg_len, dv_seg / seg_len
        nx, ny = -ty, tx
        # Wrapped displacement relative to midpoint so cracks never clip abruptly at tile borders
        um, vm = 0.5 * (u0 + u1), 0.5 * (v0 + v1)
        du = ((U - um) + 0.5) % 1.0 - 0.5
        dv = ((V - vm) + 0.5) % 1.0 - 0.5
        along = du * tx + dv * ty
        perp = np.abs(du * nx + dv * ny + warp_field)
        end_fade = _smoothstep(seg_len * 0.52, seg_len * 0.36, np.abs(along))
        hw_var = half_w * w_mod
        c = _smoothstep(hw_var, hw_var * 0.25, perp) * end_fade * strength
        hl = _smoothstep(hw_var * 3.8, hw_var * 1.1, perp) * 0.35 * end_fade * strength
        crack_mask = np.maximum(crack_mask, c)
        crack_halo = np.maximum(crack_halo, hl)

    # 3 organic sealed thermal cracks + 2 delicate short branches across the 28m x 28m canvas
    add_segment_crack(0.14, 0.26, 0.36, 0.33, 0.00088, 0.84, warp1 * 0.75 + warp2 * 0.65)
    add_segment_crack(0.24, 0.29, 0.31, 0.41, 0.00058, 0.66, warp2 * 0.85)
    add_segment_crack(0.61, 0.66, 0.83, 0.59, 0.00084, 0.80, -warp1 * 0.70 + warp2 * 0.60)
    add_segment_crack(0.71, 0.63, 0.77, 0.74, 0.00055, 0.62, warp2 * 0.80)
    add_segment_crack(0.42, 0.80, 0.53, 0.93, 0.00072, 0.72, warp1 * 0.55 - warp2 * 0.75)

    # Glossy dark bitumen crack sealant with subtle dusty halo and slight raised bead
    tar_col = np.array((0.032, 0.033, 0.036), dtype=np.float32).reshape(1, 1, 3)
    base_lin = base_lin * (1.0 + crack_halo[:, :, None] * 0.05)
    base_lin = base_lin * (1.0 - crack_mask[:, :, None] * 0.88) + tar_col * (crack_mask[:, :, None] * 0.88)
    ao = np.clip(ao * (1.0 - crack_mask * 0.36), 0.28, 1.0)
    height = height + crack_mask * 0.0016 - crack_halo * 0.0005
    rough = rough * (1.0 - crack_mask * 0.88) + 0.30 * (crack_mask * 0.88)

    base_lin = np.clip(base_lin * (0.76 + 0.24 * ao[:, :, None]), 0.032, 0.87)
    rough = np.clip(rough, 0.28, 0.96)
    metal = np.zeros((h, w), dtype=np.float32)

    proc_n = BAKE._height_to_normal(height, tile_u, tile_v, strength=1.10)
    if cc0 is not None and cc0["normal"] is not None:
        sn = cc0["normal"].copy()
        sn[:, :, 0] *= 0.95
        sn[:, :, 1] *= 0.95
        sn /= np.maximum(np.linalg.norm(sn, axis=-1, keepdims=True), 1e-5)
        normal = BAKE._blend_normals_rnm(sn, proc_n)
    else:
        normal = proc_n

    BAKE._write_png_rgb(paths["basecolor"], np.clip(np.round(BAKE._linear_to_srgb(base_lin) * 255.0), 0, 255).astype(np.uint8))
    BAKE._write_png_rgb(paths["orm"], np.clip(np.round(np.stack([ao, rough, metal], axis=-1) * 255.0), 0, 255).astype(np.uint8))
    BAKE._write_png_rgb(paths["normal"], np.clip(np.round((normal * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8))
    return paths, (tile_u, tile_v)


def _bake_road_sidewalk():
    """Bake 6m x 3m concrete sidewalk panels: 1.5m x 1.5m slabs, control joints, tooled edges, broom finish."""
    h, w = 512, 1024
    tile_u, tile_v = 6.0, 3.0
    spec = {"v": ROAD_BAKE_VERSION, "kind": "sidewalk", "h": h, "w": w, "tile": [tile_u, tile_v]}
    paths = _bake_paths("sidewalk", spec)
    if all(os.path.exists(p) for p in paths.values()):
        return paths, (tile_u, tile_v)

    cc0 = _tile_cc0("concrete", 512, 1, 2)
    u = (np.arange(w, dtype=np.float32) + 0.5) / w
    v = 1.0 - (np.arange(h, dtype=np.float32) + 0.5) / h
    U, V = np.meshgrid(u, v)

    base_rgb = np.array((0.47, 0.455, 0.425), dtype=np.float32).reshape(1, 1, 3)
    if cc0 is not None and cc0["color"] is not None:
        scan = cc0["color"]
        lum = 0.2126 * scan[:, :, 0] + 0.7152 * scan[:, :, 1] + 0.0722 * scan[:, :, 2]
        mean_lum = float(np.maximum(np.mean(lum), 1e-4))
        val_ratio = np.clip(1.0 + (lum / mean_lum - 1.0) * 0.58, 0.65, 1.35)[:, :, None]
        base_lin = base_rgb * val_ratio
    else:
        g = _tileable_fbm_rect(h, w, 12, 6, 3, seed=211)
        base_lin = base_rgb * (0.90 + 0.20 * g)[:, :, None]

    # 4 slabs along U (1.5m each) x 2 rows across V (1.5m each)
    nu, nv = 4, 2
    ru, rv = U * nu, V * nv
    iu = np.floor(ru).astype(np.int32) % nu
    iv = np.floor(rv).astype(np.int32) % nv
    fu = ru - np.floor(ru)
    fv = rv - np.floor(rv)

    # Subtle per-slab variation so each poured panel reads individually
    sh = BAKE._cell_hash(iu, iv, seed=223)
    sh2 = BAKE._cell_hash(iu + 17, iv + 31, seed=227)
    slab_tone = 0.935 + sh * 0.13
    warmth = (sh2 - 0.5) * 0.04
    base_lin = base_lin * slab_tone[:, :, None]
    base_lin[:, :, 0] *= (1.0 + warmth)
    base_lin[:, :, 2] *= (1.0 - warmth)

    # Transverse & longitudinal scored control joints (~1.8cm wide) + 7cm smooth tooled picture-frame border
    edge_u = np.minimum(fu, 1.0 - fu)  # in [0, 0.5] of 1.5m
    edge_v = np.minimum(fv, 1.0 - fv)
    jw = 0.0085  # ~1.3cm half-width -> crisp visible control joint
    ju = _smoothstep(jw, jw * 0.35, edge_u)
    jv = _smoothstep(jw, jw * 0.35, edge_v)
    joint = np.maximum(ju, jv)
    border = np.maximum(_smoothstep(0.055, 0.032, edge_u), _smoothstep(0.055, 0.032, edge_v)) * (1.0 - joint)

    # Fine transverse broom-finish striations across each slab (suppressed inside smooth tooled border)
    broom = _tileable_fbm_rect(h, w, 80, 6, 2, seed=229)
    weath = _tileable_fbm_rect(h, w, 6, 3, 3, seed=233)
    broom_h = (broom - 0.5) * 0.0009 * (1.0 - border * 0.8) * (1.0 - joint)

    # Joint grime + subtle concrete blotch weathering
    grime = _smoothstep(0.035, 0.0, np.minimum(edge_u, edge_v)) * (0.4 + 0.6 * weath)
    base_lin = base_lin * (1.0 - joint[:, :, None] * 0.48 - grime[:, :, None] * 0.12 + border[:, :, None] * 0.025)
    base_lin = base_lin * (0.94 + 0.12 * weath)[:, :, None]

    height = broom_h - joint * 0.0055 + border * 0.0005
    ao = cc0["ao"].copy() if (cc0 is not None and cc0["ao"] is not None) else np.ones((h, w), dtype=np.float32)
    ao = np.clip(ao * (1.0 - joint * 0.48 - grime * 0.12), 0.25, 1.0)
    if cc0 is not None and cc0["rough"] is not None:
        sr = cc0["rough"]
        rough = 0.80 + (sr - float(np.mean(sr))) * 0.45
    else:
        rough = np.full((h, w), 0.80, dtype=np.float32)
    rough = rough + (sh2 - 0.5) * 0.06 + joint * 0.14 - border * 0.06 + (weath - 0.5) * 0.06

    base_lin = np.clip(base_lin * (0.76 + 0.24 * ao[:, :, None]), 0.032, 0.87)
    rough = np.clip(rough, 0.35, 0.96)
    metal = np.zeros((h, w), dtype=np.float32)

    proc_n = BAKE._height_to_normal(height, tile_u, tile_v, strength=1.0)
    if cc0 is not None and cc0["normal"] is not None:
        sn = cc0["normal"].copy()
        sn[:, :, 0] *= 0.60
        sn[:, :, 1] *= 0.60
        sn /= np.maximum(np.linalg.norm(sn, axis=-1, keepdims=True), 1e-5)
        normal = BAKE._blend_normals_rnm(sn, proc_n)
    else:
        normal = proc_n

    BAKE._write_png_rgb(paths["basecolor"], np.clip(np.round(BAKE._linear_to_srgb(base_lin) * 255.0), 0, 255).astype(np.uint8))
    BAKE._write_png_rgb(paths["orm"], np.clip(np.round(np.stack([ao, rough, metal], axis=-1) * 255.0), 0, 255).astype(np.uint8))
    BAKE._write_png_rgb(paths["normal"], np.clip(np.round((normal * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8))
    return paths, (tile_u, tile_v)


def _bake_road_shoulder():
    """Bake 4m x full-width feathered gravel shoulder: CC0 gravel with organic pebble-guided alpha fade."""
    h, w = 512, 1024
    tile_u, tile_v = 4.0, 1.0
    spec = {"v": ROAD_BAKE_VERSION, "kind": "shoulder_gravel", "h": h, "w": w, "tile": [tile_u, tile_v]}
    paths = _bake_paths("shoulder", spec)
    if all(os.path.exists(p) for p in paths.values()):
        return paths, (tile_u, tile_v)

    cc0 = _tile_cc0("gravel", 512, 1, 2)
    u = (np.arange(w, dtype=np.float32) + 0.5) / w
    # Top-down array: row 0 is UV V=1.0 (outer feathered edge), row h-1 is UV V=0.0 (inner road edge).
    v = 1.0 - (np.arange(h, dtype=np.float32) + 0.5) / h
    U, V = np.meshgrid(u, v)

    base_rgb = np.array((0.29, 0.27, 0.23), dtype=np.float32).reshape(1, 1, 3)
    if cc0 is not None and cc0["color"] is not None:
        scan = cc0["color"]
        lum = 0.2126 * scan[:, :, 0] + 0.7152 * scan[:, :, 1] + 0.0722 * scan[:, :, 2]
        mean_lum = float(np.maximum(np.mean(lum), 1e-4))
        val_ratio = np.clip(1.0 + (lum / mean_lum - 1.0) * 0.82, 0.52, 1.48)[:, :, None]
        scan_norm = scan / np.maximum(lum[:, :, None], 1e-4)
        mean_chroma = np.mean(scan_norm, axis=(0, 1), keepdims=True)
        chroma = np.clip(1.0 + (scan_norm - mean_chroma) * 0.38, 0.75, 1.25)
        base_lin = base_rgb * val_ratio * chroma
        pebble = np.clip((lum - float(np.percentile(lum, 15))) / max(float(np.percentile(lum, 85) - np.percentile(lum, 15)), 1e-4), 0.0, 1.0)
    else:
        pebble = _tileable_fbm_rect(h, w, 32, 16, 3, seed=307)
        base_lin = base_rgb * (0.75 + 0.5 * pebble)[:, :, None]

    # Subtle darkening right along road edge (compacted dust) and earthy transition toward outer verge
    inner_dust = _smoothstep(0.16, 0.0, V)
    outer_earth = _smoothstep(0.48, 0.88, V)
    earth_rgb = np.array((0.18, 0.16, 0.11), dtype=np.float32).reshape(1, 1, 3)
    base_lin = base_lin * (1.0 - 0.14 * inner_dust[:, :, None])
    base_lin = base_lin * (1.0 - 0.38 * outer_earth[:, :, None]) + earth_rgb * (0.38 * outer_earth[:, :, None])

    # Organic ragged gravel feathering along outer edge (tileable in U, zero wrap-bleed at V >= 0.91)
    wave_lo = (0.5 * np.sin(U * 2.0 * math.pi + 0.4) + 0.35 * np.cos(U * 4.0 * math.pi - 1.1)
               + 0.15 * np.sin(U * 6.0 * math.pi + 2.3))
    n_mid = _tileable_fbm_rect(h, w, 8, 4, 3, seed=311) - 0.5
    n_hi = _tileable_fbm_rect(h, w, 24, 12, 2, seed=313) - 0.5
    edge_v = 0.68 + 0.08 * wave_lo + 0.14 * n_mid + 0.07 * n_hi + 0.09 * (pebble - 0.5)
    alpha = _smoothstep(edge_v + 0.12, edge_v - 0.08, V)
    # Hard safety envelope so V >= 0.91 is 100% transparent (prevents REPEAT wrap-bleed at V=0.96)
    alpha = alpha * _smoothstep(0.91, 0.82, V)
    # Keep inner edge strictly opaque
    alpha = np.where(V < 0.28, 1.0, alpha)

    ao = cc0["ao"].copy() if (cc0 is not None and cc0["ao"] is not None) else np.ones((h, w), dtype=np.float32)
    ao = np.clip(ao, 0.30, 1.0)
    if cc0 is not None and cc0["rough"] is not None:
        sr = cc0["rough"]
        rough = 0.92 + (sr - float(np.mean(sr))) * 0.45
    else:
        rough = 0.92 + (pebble - 0.5) * 0.08
    rough = np.clip(rough, 0.72, 0.98)
    metal = np.zeros((h, w), dtype=np.float32)

    base_lin = np.clip(base_lin * (0.74 + 0.26 * ao[:, :, None]), 0.032, 0.87)
    rgb_u8 = np.clip(np.round(BAKE._linear_to_srgb(base_lin) * 255.0), 0, 255).astype(np.uint8)
    a_u8 = np.clip(np.round(alpha * 255.0), 0, 255).astype(np.uint8)
    rgba_u8 = np.concatenate([rgb_u8, a_u8[:, :, None]], axis=-1)

    if cc0 is not None and cc0["normal"] is not None:
        normal = cc0["normal"].copy()
    else:
        normal = BAKE._height_to_normal(pebble * 0.008, tile_u, 1.6, strength=1.0)

    _write_png_rgba(paths["basecolor"], rgba_u8)
    BAKE._write_png_rgb(paths["orm"], np.clip(np.round(np.stack([ao, rough, metal], axis=-1) * 255.0), 0, 255).astype(np.uint8))
    BAKE._write_png_rgb(paths["normal"], np.clip(np.round((normal * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8))
    return paths, (tile_u, tile_v)


def _bake_road_median():
    """Bake 24m x full-width landscaped avenue median: crisp CC0 grass turf, curb-edge soil/mulch, bare patches."""
    h, w = 1024, 2048
    tile_u, tile_v = 24.0, 1.0
    spec = {"v": ROAD_BAKE_VERSION, "kind": "median_grass_soil", "h": h, "w": w, "tile": [tile_u, tile_v]}
    paths = _bake_paths("median", spec)
    if all(os.path.exists(p) for p in paths.values()):
        return paths, (tile_u, tile_v)

    u = (np.arange(w, dtype=np.float32) + 0.5) / w
    v = 1.0 - (np.arange(h, dtype=np.float32) + 0.5) / h
    U, V = np.meshgrid(u, v)

    # Load full-resolution 1024px CC0 grass_ground & brown_mud_dry so blades/pebbles stay crisp at 1.7m eye height
    raw_grass = BAKE._load_cc0_set("grass", 1024)
    grass_cc0 = None
    if raw_grass is not None:
        g_crop = {k: _downsample_array(raw_grass[k], 512, 320) if raw_grass.get(k) is not None else None
                  for k in ("color", "normal", "ao", "rough")}
        if g_crop["normal"] is not None:
            g_crop["normal"] /= np.maximum(np.linalg.norm(g_crop["normal"], axis=-1, keepdims=True), 1e-5)
        grass_cc0 = _synthesize_seamless_cc0(g_crop, h, w, patch_px=192, seed=503)

    raw_soil = BAKE._load_cc0_set("soil", 1024)
    soil_cc0 = None
    if raw_soil is not None:
        s_crop = {k: _downsample_array(raw_soil[k], 448, 280) if raw_soil.get(k) is not None else None
                  for k in ("color", "normal", "ao", "rough")}
        if s_crop["normal"] is not None:
            s_crop["normal"] /= np.maximum(np.linalg.norm(s_crop["normal"], axis=-1, keepdims=True), 1e-5)
        soil_cc0 = _synthesize_seamless_cc0(s_crop, h, w, patch_px=160, seed=509)

    # Natural multi-tone grass colour (olive-green turf + sunlit dry straw thatch + shaded clump hollows)
    lush_rgb = np.array((0.064, 0.120, 0.036), dtype=np.float32).reshape(1, 1, 3)
    mid_rgb = np.array((0.104, 0.140, 0.050), dtype=np.float32).reshape(1, 1, 3)
    dry_rgb = np.array((0.185, 0.155, 0.072), dtype=np.float32).reshape(1, 1, 3)

    macro_dry = _tileable_fbm_rect(h, w, 4, 2, 3, seed=521)
    clumps = _tileable_fbm_rect(h, w, 36, 12, 3, seed=523)
    blades = _tileable_fbm_rect(h, w, 280, 96, 3, seed=541)

    # Curb-edge dryness (road heat/salt stresses grass closer to the concrete curb)
    ed = np.minimum(V, 1.0 - V)  # 0 at curb inner wall, 0.5 at median centerline
    edge_stress = _smoothstep(0.28, 0.06, ed)
    dry_mix = np.clip(0.36 * macro_dry + 0.30 * clumps + 0.34 * edge_stress, 0.0, 1.0)
    lush_mix = _smoothstep(0.28, 0.70, (1.0 - macro_dry) * 0.65 + (1.0 - edge_stress) * 0.35)

    grass_tint = mid_rgb * (1.0 - lush_mix[:, :, None] * 0.58) + lush_rgb * (lush_mix[:, :, None] * 0.58)
    grass_tint = grass_tint * (1.0 - dry_mix[:, :, None] * 0.58) + dry_rgb * (dry_mix[:, :, None] * 0.58)

    if grass_cc0 is not None and grass_cc0["color"] is not None:
        gs = grass_cc0["color"]
        glum = 0.2126 * gs[:, :, 0] + 0.7152 * gs[:, :, 1] + 0.0722 * gs[:, :, 2]
        gmean = float(np.maximum(np.mean(glum), 1e-4))
        gval = np.clip(1.0 + (glum / gmean - 1.0) * 1.15, 0.38, 1.68)[:, :, None]
        gnorm = gs / np.maximum(glum[:, :, None], 1e-4)
        gchroma = np.clip(1.0 + (gnorm - np.mean(gnorm, axis=(0, 1), keepdims=True)) * 0.85, 0.62, 1.48)
        grass_lin = grass_tint * gval * gchroma
        grass_dark_spots = _smoothstep(0.86, 0.62, glum / gmean)
    else:
        grass_lin = grass_tint * (0.74 + 0.52 * blades)[:, :, None]
        grass_dark_spots = _smoothstep(0.30, 0.12, clumps)
    grass_lin = grass_lin * (0.82 + 0.36 * blades)[:, :, None]

    # Rich dark topsoil / mulch layer from CC0 brown_mud_dry
    soil_rgb = np.array((0.112, 0.079, 0.050), dtype=np.float32).reshape(1, 1, 3)
    if soil_cc0 is not None and soil_cc0["color"] is not None:
        ss = soil_cc0["color"]
        slum = 0.2126 * ss[:, :, 0] + 0.7152 * ss[:, :, 1] + 0.0722 * ss[:, :, 2]
        smean = float(np.maximum(np.mean(slum), 1e-4))
        sval = np.clip(1.0 + (slum / smean - 1.0) * 0.98, 0.44, 1.60)[:, :, None]
        snorm = ss / np.maximum(slum[:, :, None], 1e-4)
        schroma = np.clip(1.0 + (snorm - np.mean(snorm, axis=(0, 1), keepdims=True)) * 0.60, 0.70, 1.35)
        soil_lin = soil_rgb * sval * schroma
    else:
        soil_lin = soil_rgb * (0.75 + 0.50 * clumps)[:, :, None]
    # Damp slightly darker topsoil/mulch right in the recessed trough next to the curb
    soil_lin = soil_lin * (1.0 - 0.18 * _smoothstep(0.11, 0.02, ed))[:, :, None]

    # Organic ragged soil/mulch border along both curbs + occasional worn/bare soil patches inside median
    edge_warp = (_tileable_fbm_rect(h, w, 7, 2, 3, seed=547) - 0.5) * 0.088 + (clumps - 0.5) * 0.048
    soil_edge = _smoothstep(0.160 + edge_warp, 0.068 + edge_warp * 0.5, ed)
    patch_field = _tileable_fbm_rect(h, w, 6, 3, 3, seed=557) * 0.62 + clumps * 0.23 + grass_dark_spots * 0.15
    soil_patch = _smoothstep(0.62, 0.76, patch_field) * _smoothstep(0.05, 0.14, ed)
    soil_mask = np.clip(np.maximum(soil_edge, soil_patch * 0.92), 0.0, 1.0)

    # Subtle fringe of dry straw/root edge where turf meets soil
    turf_fringe = np.clip(soil_mask * (1.0 - soil_mask) * 4.0, 0.0, 1.0)
    grass_lin = grass_lin * (1.0 - turf_fringe[:, :, None] * 0.38) + dry_rgb * (turf_fringe[:, :, None] * 0.38)
    base_lin = grass_lin * (1.0 - soil_mask[:, :, None]) + soil_lin * soil_mask[:, :, None]

    # Curb-crevice AO + accumulated road grit right against inner curb walls
    curb_ao = _smoothstep(0.005, 0.065, ed)
    g_ao = grass_cc0["ao"] if (grass_cc0 is not None and grass_cc0["ao"] is not None) else np.ones((h, w), dtype=np.float32)
    s_ao = soil_cc0["ao"] if (soil_cc0 is not None and soil_cc0["ao"] is not None) else np.ones((h, w), dtype=np.float32)
    ao = (g_ao * (1.0 - soil_mask) + s_ao * soil_mask) * (0.58 + 0.42 * curb_ao)
    ao = np.clip(ao * (0.82 + 0.18 * blades), 0.28, 1.0)

    g_r = 0.88 + ((grass_cc0["rough"] - float(np.mean(grass_cc0["rough"]))) * 0.50 if (grass_cc0 is not None and grass_cc0["rough"] is not None) else (blades - 0.5) * 0.10)
    s_r = 0.95 + ((soil_cc0["rough"] - float(np.mean(soil_cc0["rough"]))) * 0.40 if (soil_cc0 is not None and soil_cc0["rough"] is not None) else (clumps - 0.5) * 0.06)
    rough = np.clip(g_r * (1.0 - soil_mask) + s_r * soil_mask + dry_mix * 0.04, 0.74, 0.98)
    metal = np.zeros((h, w), dtype=np.float32)

    base_lin = np.clip(base_lin * (0.74 + 0.26 * ao[:, :, None]), 0.032, 0.87)

    # Turf-to-soil relief height + sharp grass tuft micro-relief blended with CC0 normals
    turf_h = (1.0 - soil_mask) * (0.018 + 0.008 * (clumps - 0.5) + 0.0045 * (blades - 0.5))
    proc_n = BAKE._height_to_normal(turf_h, tile_u, 3.6, strength=1.20)
    g_n = grass_cc0["normal"] if (grass_cc0 is not None and grass_cc0["normal"] is not None) else np.dstack([np.zeros((h, w)), np.zeros((h, w)), np.ones((h, w))]).astype(np.float32)
    s_n = soil_cc0["normal"] if (soil_cc0 is not None and soil_cc0["normal"] is not None) else g_n
    scan_n = g_n * (1.0 - soil_mask[:, :, None]) + s_n * soil_mask[:, :, None]
    scan_n /= np.maximum(np.linalg.norm(scan_n, axis=-1, keepdims=True), 1e-5)
    normal = BAKE._blend_normals_rnm(scan_n, proc_n)

    BAKE._write_png_rgb(paths["basecolor"], np.clip(np.round(BAKE._linear_to_srgb(base_lin) * 255.0), 0, 255).astype(np.uint8))
    BAKE._write_png_rgb(paths["orm"], np.clip(np.round(np.stack([ao, rough, metal], axis=-1) * 255.0), 0, 255).astype(np.uint8))
    BAKE._write_png_rgb(paths["normal"], np.clip(np.round((normal * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8))
    return paths, (tile_u, tile_v)


def _bake_road_paint(kind, rgb, seed):
    """Bake 3m x 0.4m weathered thermoplastic road paint over asphalt aggregate."""
    h, w = 256, 512
    tile_u, tile_v = 3.0, 0.4
    spec = {"v": ROAD_BAKE_VERSION, "kind": f"paint_{kind}", "rgb": list(rgb), "h": h, "w": w}
    paths = _bake_paths(f"paint_{kind}", spec)
    if all(os.path.exists(p) for p in paths.values()):
        return paths, (tile_u, tile_v)

    cc0 = BAKE._load_cc0_set("asphalt", 512)
    # Crop 256x512 band of asphalt aggregate for micro-grain and normal bleed-through
    agg_n = cc0["normal"][:h, :w].copy() if (cc0 is not None and cc0["normal"] is not None) else None
    agg_ao = cc0["ao"][:h, :w].copy() if (cc0 is not None and cc0["ao"] is not None) else np.ones((h, w), dtype=np.float32)

    wear = _tileable_fbm_rect(h, w, 6, 3, 3, seed=seed)
    chips = _tileable_fbm_rect(h, w, 28, 14, 3, seed=seed + 11)
    streaks = _tileable_fbm_rect(h, w, 2, 12, 2, seed=seed + 23)

    # Subtle micro-chipped flecks where dark asphalt shows through (~12% area) + tire scuffing
    chip_mask = _smoothstep(0.73, 0.84, chips * 0.72 + wear * 0.28) * 0.82
    scuff = 0.08 * (streaks - 0.5) + 0.07 * (wear - 0.5)

    paint_rgb = np.array(rgb, dtype=np.float32).reshape(1, 1, 3)
    asph_rgb = np.array((0.060, 0.063, 0.069), dtype=np.float32).reshape(1, 1, 3)
    base_lin = paint_rgb * (1.0 - scuff)[:, :, None]
    base_lin = base_lin * (1.0 - chip_mask[:, :, None]) + asph_rgb * chip_mask[:, :, None]
    ao = np.clip(0.82 + 0.18 * agg_ao, 0.45, 1.0)
    base_lin = np.clip(base_lin * (0.85 + 0.15 * ao[:, :, None]), 0.032, 0.87)

    rough = np.clip(0.56 + (wear - 0.5) * 0.14 + chip_mask * 0.28, 0.38, 0.94)
    metal = np.zeros((h, w), dtype=np.float32)

    if agg_n is not None:
        agg_n[:, :, 0] *= 0.45
        agg_n[:, :, 1] *= 0.45
        agg_n /= np.maximum(np.linalg.norm(agg_n, axis=-1, keepdims=True), 1e-5)
        normal = agg_n
    else:
        normal = BAKE._height_to_normal(chips * 0.001, tile_u, tile_v, strength=0.6)

    BAKE._write_png_rgb(paths["basecolor"], np.clip(np.round(BAKE._linear_to_srgb(base_lin) * 255.0), 0, 255).astype(np.uint8))
    BAKE._write_png_rgb(paths["orm"], np.clip(np.round(np.stack([ao, rough, metal], axis=-1) * 255.0), 0, 255).astype(np.uint8))
    BAKE._write_png_rgb(paths["normal"], np.clip(np.round((normal * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8))
    return paths, (tile_u, tile_v)


def _build_road_pbr_mat(mat_name, paths, tile, normal_strength=0.80, alpha_blend=False, use_vertex_color=False):
    """Build a 1:1 glTF-exportable Principled BSDF material from baked PNG maps."""
    cached = _road_mats_cache.get(mat_name)
    if cached is not None:
        try:
            if cached.name in bpy.data.materials:
                return cached
        except ReferenceError:
            pass
        _road_mats_cache.pop(mat_name, None)

    existing = bpy.data.materials.get(mat_name)
    if existing is not None:
        _road_mats_cache[mat_name] = existing
        return existing

    tile_u, tile_v = tile
    m = bpy.data.materials.new(mat_name)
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
    mp.inputs["Scale"].default_value = (1.0 / max(tile_u, 1e-3), 1.0 / max(tile_v, 1e-3), 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    tex_col = nt.nodes.new("ShaderNodeTexImage")
    tex_col.name = "BaseColorTex"
    tex_col.location = (-240, 260)
    tex_col.image = K._load_baked_image(paths["basecolor"], "sRGB")
    nt.links.new(mp.outputs["Vector"], tex_col.inputs["Vector"])
    if use_vertex_color:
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
    else:
        nt.links.new(tex_col.outputs["Color"], bsdf.inputs["Base Color"])
    if alpha_blend:
        nt.links.new(tex_col.outputs["Alpha"], bsdf.inputs["Alpha"])
        if hasattr(m, "surface_render_method"):
            m.surface_render_method = "BLENDED"
        if hasattr(m, "blend_method"):
            m.blend_method = "BLEND"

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
    nmap.inputs["Strength"].default_value = normal_strength
    nt.links.new(tex_nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    bsdf.inputs["IOR"].default_value = 1.45
    bsdf.inputs["Emission Strength"].default_value = 0.0

    _road_mats_cache[mat_name] = m
    return m


def road_materials():
    """Return specialized GLB-safe baked PBR road materials (safe on non-VC meshes such as parking lots)."""
    p_asph, t_asph = _bake_road_asphalt()
    p_sw, t_sw = _bake_road_sidewalk()
    p_med, t_med = _bake_road_median()
    p_sh, t_sh = _bake_road_shoulder()
    p_w, t_w = _bake_road_paint("white", (0.68, 0.67, 0.63), seed=401)
    p_y, t_y = _bake_road_paint("yellow", (0.60, 0.43, 0.08), seed=409)
    return {
        "asphalt": _build_road_pbr_mat("GD Road Asphalt Base", p_asph, t_asph, normal_strength=0.85, use_vertex_color=False),
        "sidewalk": _build_road_pbr_mat("GD Road Sidewalk", p_sw, t_sw, normal_strength=0.80),
        "median": _build_road_pbr_mat("GD Road Median Base", p_med, t_med, normal_strength=0.95, use_vertex_color=False),
        "shoulder": _build_road_pbr_mat("GD Road Shoulder Gravel", p_sh, t_sh, normal_strength=0.95, alpha_blend=True),
        "white": _build_road_pbr_mat("GD Road Paint White", p_w, t_w, normal_strength=0.45),
        "yellow": _build_road_pbr_mat("GD Road Paint Yellow", p_y, t_y, normal_strength=0.45),
    }


def _upgrade_road_materials(mats):
    """Upgrade standard road materials to specialized baked PBR road surfaces (with VC wear on GN road meshes)."""
    out = dict(mats)
    if out.get("asphalt") is not None and out["asphalt"].name in ("Asphalt", "GD Road Asphalt Base"):
        p, tile = _bake_road_asphalt()
        out["asphalt"] = _build_road_pbr_mat("GD Road Asphalt", p, tile, normal_strength=0.85, use_vertex_color=True)
    if out.get("sidewalk") is not None and out["sidewalk"].name == "Sidewalk":
        p, tile = _bake_road_sidewalk()
        out["sidewalk"] = _build_road_pbr_mat("GD Road Sidewalk", p, tile, normal_strength=0.80)
    if out.get("median") is not None and out["median"].name in ("Median Grass", "GD Road Median Base"):
        p, tile = _bake_road_median()
        out["median"] = _build_road_pbr_mat("GD Road Median", p, tile, normal_strength=0.95, use_vertex_color=True)
    if out.get("shoulder") is not None and out["shoulder"].name == "Road Shoulder Gravel":
        p, tile = _bake_road_shoulder()
        out["shoulder"] = _build_road_pbr_mat("GD Road Shoulder Gravel", p, tile, normal_strength=0.95, alpha_blend=True)
    if out.get("white") is not None and out["white"].name == "Paint White":
        p, tile = _bake_road_paint("white", (0.68, 0.67, 0.63), seed=401)
        out["white"] = _build_road_pbr_mat("GD Road Paint White", p, tile, normal_strength=0.45)
    if out.get("yellow") is not None and out["yellow"].name == "Paint Yellow":
        p, tile = _bake_road_paint("yellow", (0.60, 0.43, 0.08), seed=409)
        out["yellow"] = _build_road_pbr_mat("GD Road Paint Yellow", p, tile, normal_strength=0.45)
    return out


# ---- modular Geometry Nodes sub-groups ---------------------------------------------------------------------------------

def _fresh_group(name):
    ng = bpy.data.node_groups.get(name) or bpy.data.node_groups.new(name, "GeometryNodeTree")
    ng.nodes.clear()
    ng.interface.clear()
    return ng


def _profile_curve_nodes(t, pts):
    """Parametric polyline profile in XY (x across road, -z into profile +y for Z-Up normals)."""
    line = t.node("GeometryNodeCurvePrimitiveLine", {"Start": (0, 0, 0), "End": (1, 0, 0)}).outputs[0]
    line = t.node("GeometryNodeResampleCurve", {"Curve": line, "Mode": "Count", "Count": len(pts)}).outputs[0]
    idx = t.node("GeometryNodeInputIndex").outputs[0]
    xs = t.switch(idx, [p[0] for p in pts])
    zs = t.switch(idx, [p[1] for p in pts])
    pos = t.xyz(xs, t.mul(zs, -1.0), 0.0)
    return t.node("GeometryNodeSetPosition", {"Geometry": line, "Position": pos}).outputs[0]


def _build_sweep_group():
    """Sub-group: sweep Profile (with POINT `_v` attribute) along Curve, write curve-aligned `UVMap`, smooth & shade."""
    ng = _fresh_group(f"{GROUP} Sweep")
    F, B = "NodeSocketFloat", "NodeSocketBool"
    ng.interface.new_socket("Curve", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Profile", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Material", in_out="INPUT", socket_type="NodeSocketMaterial")
    G.add_inputs(ng, [
        ("U Offset", F, 0.0), ("Use Smooth", B, False), ("Smooth Angle", F, math.radians(48.0)),
        ("Taper Len", F, 0.0),
    ])
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    t = G.Tree(ng)
    g = t.node("NodeGroupInput").outputs

    crv = g["Curve"]
    crv_len = t.node("GeometryNodeCurveLength", {"Curve": crv}).outputs[0]
    u_raw = t.node("GeometryNodeSplineParameter").outputs["Length"]
    crv_u = t.store(crv, "_u", u_raw, kind="FLOAT", domain="POINT")

    mesh = t.node("GeometryNodeCurveToMesh", {"Curve": crv_u, "Profile Curve": g["Profile"]}).outputs[0]

    # Optional crown taper to z = 0 over the final `Taper Len` metres (so crowned road meets flat cul-de-sac bulb)
    px, py, pz = t.sep(t.pos())
    u_pt = t.attr("_u", "FLOAT")
    use_taper = t.gt(g["Taper Len"], 0.01)
    # Taper reaches 0.0 slightly before the overlap tip (0.20 m before end) so the 20cm underlap lies flat at z=0
    tap_fac = t.math("DIVIDE", t.sub(t.sub(crv_len, 0.20), u_pt), t.mx(g["Taper Len"], 0.001), clamp=True)
    eff_fac = t.mix(t.mul(use_taper, t.gt(pz, 0.0)), tap_fac, 1.0)
    mesh = t.node("GeometryNodeSetPosition", {"Geometry": mesh, "Position": t.xyz(px, py, t.mul(pz, eff_fac))}).outputs[0]

    # Fix cyclic curve seam wrap-around on CORNER domain: where u jumps from ~L back to 0, add L
    u_face = t.field_on(u_pt, domain="FACE", kind="FLOAT")
    is_wrap = t.gt(t.sub(u_face, u_pt), t.mul(crv_len, 0.25))
    u_fixed = t.add(t.mix(is_wrap, t.add(u_pt, crv_len), u_pt), g["U Offset"])
    v_attr = t.attr("_v", "FLOAT")
    mesh = t.store(mesh, "UVMap", t.xyz(u_fixed, v_attr, 0.0), kind="FLOAT2", domain="CORNER")
    # Store neutral white vertex color by default so joined GLB primitives never receive zeroed COLOR_0
    mesh = t.store(mesh, "Color", (1.0, 1.0, 1.0, 1.0), kind="BYTE_COLOR", domain="CORNER")
    mesh = t.node("GeometryNodeRemoveAttribute", {"Geometry": mesh, "Name": "_u"}).outputs[0]
    mesh = t.node("GeometryNodeRemoveAttribute", {"Geometry": mesh, "Name": "_v"}).outputs[0]

    ang = t.node("GeometryNodeInputMeshEdgeAngle").outputs["Unsigned Angle"]
    sm_mesh = t.node("GeometryNodeSplitEdges", {"Mesh": mesh, "Selection": t.gt(ang, g["Smooth Angle"])}).outputs["Mesh"]
    sm_mesh = t.node("GeometryNodeSetShadeSmooth", {"Mesh": sm_mesh, "Shade Smooth": True}).outputs[0]
    fl_mesh = t.node("GeometryNodeSetShadeSmooth", {"Mesh": mesh, "Shade Smooth": False}).outputs[0]
    out_mesh = t.node("GeometryNodeSwitch", {"Switch": g["Use Smooth"], "False": fl_mesh, "True": sm_mesh},
                      input_type="GEOMETRY").outputs[0]
    out_mesh = t.node("GeometryNodeSetMaterial", {"Geometry": out_mesh, "Material": g["Material"]}).outputs[0]
    t.links.new(out_mesh, t.node("NodeGroupOutput").inputs["Geometry"])
    return ng


def _build_sidewalk_profile_group():
    """Sub-group: 12-point rounded bullnose curb + gutter pan + sidewalk top + grounded outer skirt with `_v` UV."""
    ng = _fresh_group(f"{GROUP} Sidewalk Profile")
    F, B = "NodeSocketFloat", "NodeSocketBool"
    G.add_inputs(ng, [("Base X", F, 3.8), ("Sidewalk Width", F, 1.5), ("Curb Height", F, 0.15), ("Left Side", B, False)])
    ng.interface.new_socket("Profile", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    t = G.Tree(ng)
    g = t.node("NodeGroupInput").outputs
    bx, sw, ch = g["Base X"], g["Sidewalk Width"], g["Curb Height"]

    raw = [
        (-0.12, 0.003),
        (-0.02, 0.002),
        (-0.005, t.mul(ch, 0.06)),
        (0.004, t.mul(ch, 0.18)),
        (0.016, t.mul(ch, 0.72)),
        (0.024, t.mul(ch, 0.88)),
        (0.038, t.mul(ch, 0.97)),
        (0.058, ch),
        (0.090, ch),
        (t.sub(sw, 0.025), t.add(ch, 0.012)),
        (sw, t.sub(ch, 0.008)),
        (sw, -0.032),
    ]
    right_pts = [(t.add(bx, dx), z) for dx, z in raw]
    left_pts = [(t.mul(t.add(bx, dx), -1.0), z) for dx, z in reversed(raw)]

    pr = _profile_curve_nodes(t, right_pts)
    pl = _profile_curve_nodes(t, left_pts)
    v_off = t.mul(t.add(0.14, ch), -1.0)
    sp = t.node("GeometryNodeSplineParameter").outputs["Length"]
    pr = t.store(pr, "_v", t.add(sp, v_off), kind="FLOAT", domain="POINT")
    pl_len = t.node("GeometryNodeCurveLength", {"Curve": pl}).outputs[0]
    pl = t.store(pl, "_v", t.add(t.sub(pl_len, sp), v_off), kind="FLOAT", domain="POINT")
    prof = t.node("GeometryNodeSwitch", {"Switch": g["Left Side"], "False": pr, "True": pl},
                  input_type="GEOMETRY").outputs[0]
    t.links.new(prof, t.node("NodeGroupOutput").inputs["Profile"])
    return ng


def _build_median_curb_profile_group():
    """Sub-group: 12-point municipal concrete median curb & gutter with wide top header and inner soil-retaining lip."""
    ng = _fresh_group(f"{GROUP} Median Curb Profile")
    F, B = "NodeSocketFloat", "NodeSocketBool"
    G.add_inputs(ng, [("Half Median", F, 2.0), ("Curb Height", F, 0.15), ("Left Side", B, False)])
    ng.interface.new_socket("Profile", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    t = G.Tree(ng)
    g = t.node("NodeGroupInput").outputs
    hm, ch = g["Half Median"], g["Curb Height"]

    raw = [
        (0.16, 0.002),
        (0.020, 0.002),
        (0.005, t.mul(ch, 0.08)),
        (-0.005, t.mul(ch, 0.24)),
        (-0.016, t.mul(ch, 0.72)),
        (-0.028, t.mul(ch, 0.90)),
        (-0.044, t.mul(ch, 0.98)),
        (-0.064, ch),
        (-0.235, t.add(ch, 0.005)),
        (-0.248, t.sub(ch, 0.006)),
        (-0.252, t.sub(ch, 0.055)),
    ]
    right_pts = [(t.add(hm, dx), z) for dx, z in reversed(raw)]
    left_pts = [(t.mul(t.add(hm, dx), -1.0), z) for dx, z in raw]
    pr = _profile_curve_nodes(t, right_pts)
    pl = _profile_curve_nodes(t, left_pts)
    sp = t.node("GeometryNodeSplineParameter").outputs["Length"]
    # Offset V by +0.35m so the curb header sits cleanly between longitudinal joints while keeping 1.5m transverse joints
    pr = t.store(pr, "_v", t.add(sp, 0.35), kind="FLOAT", domain="POINT")
    pl_len = t.node("GeometryNodeCurveLength", {"Curve": pl}).outputs[0]
    pl = t.store(pl, "_v", t.add(t.sub(pl_len, sp), 0.35), kind="FLOAT", domain="POINT")
    prof = t.node("GeometryNodeSwitch", {"Switch": g["Left Side"], "False": pr, "True": pl},
                  input_type="GEOMETRY").outputs[0]
    t.links.new(prof, t.node("NodeGroupOutput").inputs["Profile"])
    return ng


def _build_asphalt_wear_group():
    """Sub-group: store lane-aligned wheel-path darkening, gutter grime, and non-repeating world macro into `Color`."""
    ng = _fresh_group(f"{GROUP} Asphalt Wear")
    F, I, B = "NodeSocketFloat", "NodeSocketInt", "NodeSocketBool"
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    G.add_inputs(ng, [
        ("Half Width", F, 3.8), ("Half Median", F, 0.0), ("Lanes Per Side", I, 1, 1, 6),
        ("Has Median", B, False), ("Has Bulb", B, False), ("Mouth Dist", F, 20.0),
    ])
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    t = G.Tree(ng)
    g = t.node("NodeGroupInput").outputs

    uv = t.attr("UVMap", "FLOAT_VECTOR")
    u_coord, v_coord, _ = t.sep(uv)
    ax = t.abs(v_coord)
    hw, hm = g["Half Width"], g["Half Median"]

    # Lane-normalized coordinate u_lane in [0, 1] inside each travel lane
    cw = t.mx(t.sub(hw, hm), 0.5)
    lw = t.div(cw, t.mx(g["Lanes Per Side"], 1.0))
    d_inner = t.mx(t.sub(ax, hm), 0.0)
    u_lane = t.div(t.math("FLOORED_MODULO", d_inner, lw), lw)
    in_road = t.mul(t.gt(ax, t.add(hm, 0.08)), t.lt(ax, t.sub(hw, 0.08)))

    def gauss(x, center, sigma):
        z = t.div(t.sub(x, center), sigma)
        return t.math("EXPONENT", t.mul(-1.0, t.mul(z, z)))

    # Dual tire tracks (~27% and ~73% across each lane) + subtle center-lane oil shadow
    t_left = gauss(u_lane, 0.27, 0.115)
    t_right = gauss(u_lane, 0.73, 0.115)
    oil_c = t.mul(0.28, gauss(u_lane, 0.50, 0.14))
    w_tire = t.mul(in_road, t.mx(t.mx(t_left, t_right), oil_c))

    # Organic along-road variation + smooth fade into cul-de-sac bulb mouth
    pos = t.pos()
    n_track = t.node("ShaderNodeTexNoise", {"Vector": pos, "Scale": 0.045, "Detail": 2.0, "Roughness": 0.5}).outputs["Fac"]
    w_tire = t.mul(w_tire, t.fma(n_track, 0.30, 0.72))
    mouth_fac = t.math("DIVIDE", t.sub(g["Mouth Dist"], u_coord), 4.0, clamp=True)
    mouth_mult = t.mix(g["Has Bulb"], t.fma(mouth_fac, 0.70, 0.30), 1.0)
    w_tire = t.mul(w_tire, mouth_mult)

    # Curb/gutter edge grime within ~0.45 m of outer edge or median curb
    outer_grime = t.math("DIVIDE", t.sub(0.45, t.sub(hw, ax)), 0.45, clamp=True)
    med_grime = t.mul(g["Has Median"], t.math("DIVIDE", t.sub(0.45, d_inner), 0.45, clamp=True))
    grime = t.mx(outer_grime, med_grime)

    # Non-repeating world-space macro tonal variation (breaks all tiling across 5-500 m)
    n_mac1 = t.node("ShaderNodeTexNoise", {"Vector": pos, "Scale": 0.030, "Detail": 2.0, "Roughness": 0.55}).outputs["Fac"]
    n_mac2 = t.node("ShaderNodeTexNoise", {"Vector": pos, "Scale": 0.090, "Detail": 2.0, "Roughness": 0.55}).outputs["Fac"]
    macro = t.add(t.fma(t.sub(n_mac1, 0.5), 0.16, 0.92), t.mul(t.sub(n_mac2, 0.5), 0.08))

    val = t.math("MINIMUM", t.math("MAXIMUM", t.sub(t.sub(macro, t.mul(w_tire, 0.17)), t.mul(grime, 0.065)), 0.64), 1.0)
    tint = t.mul(t.sub(n_mac2, 0.5), 0.035)
    r_c = t.math("MINIMUM", t.mul(val, t.add(1.0, tint)), 1.0)
    g_c = val
    b_c = t.math("MINIMUM", t.mul(val, t.sub(1.0, tint)), 1.0)
    col = t.node("FunctionNodeCombineColor", {"Red": r_c, "Green": g_c, "Blue": b_c, "Alpha": 1.0}, mode="RGB").outputs["Color"]

    out = t.store(g["Geometry"], "Color", col, kind="BYTE_COLOR", domain="CORNER")
    t.links.new(out, t.node("NodeGroupOutput").inputs["Geometry"])
    return ng


def _build_median_detail_group():
    """Sub-group: add subtle organic turf undulation and non-repeating world-space lush/dry macro color to median."""
    ng = _fresh_group(f"{GROUP} Median Detail")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    t = G.Tree(ng)
    g = t.node("NodeGroupInput").outputs

    uv = t.attr("UVMap", "FLOAT_VECTOR")
    _, v_coord, _ = t.sep(uv)
    pos = t.pos()
    px, py, pz = t.sep(pos)

    # Gentle organic ground undulation (attenuated to 0 right against both curbs)
    ed = t.mn(v_coord, t.sub(1.0, v_coord))
    inner_mask = t.math("DIVIDE", t.sub(ed, 0.05), 0.18, clamp=True)
    n_und = t.node("ShaderNodeTexNoise", {"Vector": pos, "Scale": 0.42, "Detail": 2.0, "Roughness": 0.55}).outputs["Fac"]
    dz = t.mul(t.mul(t.sub(n_und, 0.5), 0.028), inner_mask)
    geo = t.node("GeometryNodeSetPosition", {"Geometry": g["Geometry"], "Position": t.xyz(px, py, t.add(pz, dz))}).outputs[0]

    # Non-repeating world-space lush/dry colour variation (breaks any 24m repeat along long avenues)
    n_mac1 = t.node("ShaderNodeTexNoise", {"Vector": pos, "Scale": 0.042, "Detail": 2.0, "Roughness": 0.55}).outputs["Fac"]
    n_mac2 = t.node("ShaderNodeTexNoise", {"Vector": pos, "Scale": 0.13, "Detail": 2.0, "Roughness": 0.55}).outputs["Fac"]
    val = t.math("MINIMUM", t.math("MAXIMUM", t.add(t.fma(t.sub(n_mac1, 0.5), 0.20, 0.92), t.mul(t.sub(n_mac2, 0.5), 0.10)), 0.72), 1.0)
    # Warm dry shift where n_mac1 is high, cool lush green where low
    dry_shift = t.mul(t.sub(n_mac1, 0.5), 0.14)
    r_c = t.math("MINIMUM", t.math("MAXIMUM", t.mul(val, t.add(1.0, dry_shift)), 0.65), 1.0)
    g_c = t.math("MINIMUM", t.math("MAXIMUM", t.mul(val, t.sub(1.0, t.mul(dry_shift, 0.25))), 0.65), 1.0)
    b_c = t.math("MINIMUM", t.math("MAXIMUM", t.mul(val, t.sub(1.0, t.mul(dry_shift, 0.60))), 0.65), 1.0)
    col = t.node("FunctionNodeCombineColor", {"Red": r_c, "Green": g_c, "Blue": b_c, "Alpha": 1.0}, mode="RGB").outputs["Color"]

    out = t.store(geo, "Color", col, kind="BYTE_COLOR", domain="CORNER")
    t.links.new(out, t.node("NodeGroupOutput").inputs["Geometry"])
    return ng


def _build_line_group(sweep_ng):
    """Sub-group: sweep one flat paint stripe at lateral offset `Offset` with metre UVs."""
    ng = _fresh_group(f"{GROUP} Line")
    F, B = "NodeSocketFloat", "NodeSocketBool"
    ng.interface.new_socket("Curve", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Material", in_out="INPUT", socket_type="NodeSocketMaterial")
    G.add_inputs(ng, [("Enabled", B, True), ("Offset", F, 0.0), ("Width", F, 0.14), ("Z Height", F, 0.012)])
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    t = G.Tree(ng)
    g = t.node("NodeGroupInput").outputs
    hw = t.mul(g["Width"], 0.5)
    prof = _profile_curve_nodes(t, [(t.sub(g["Offset"], hw), g["Z Height"]), (t.add(g["Offset"], hw), g["Z Height"])])
    prof = t.store(prof, "_v", t.node("GeometryNodeSplineParameter").outputs["Length"], kind="FLOAT", domain="POINT")
    sw = t.node("GeometryNodeGroup", {
        "Curve": g["Curve"], "Profile": prof, "Material": g["Material"], "Use Smooth": False,
    }, node_tree=sweep_ng).outputs["Geometry"]
    out = t.node("GeometryNodeSwitch", {"Switch": g["Enabled"], "True": sw}, input_type="GEOMETRY").outputs[0]
    t.links.new(out, t.node("NodeGroupOutput").inputs["Geometry"])
    return ng


def _build_dashes_group():
    """Sub-group: place realized, UV-mapped 3m dashes along sampled points at lateral offset `Offset`."""
    ng = _fresh_group(f"{GROUP} Dashes")
    F, B = "NodeSocketFloat", "NodeSocketBool"
    ng.interface.new_socket("Points", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Lateral", in_out="INPUT", socket_type="NodeSocketVector")
    ng.interface.new_socket("Rotation", in_out="INPUT", socket_type="NodeSocketRotation")
    ng.interface.new_socket("Material", in_out="INPUT", socket_type="NodeSocketMaterial")
    G.add_inputs(ng, [("Enabled", B, True), ("Offset", F, 0.0), ("Z Height", F, 0.012)])
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    t = G.Tree(ng)
    g = t.node("NodeGroupInput").outputs

    moved = t.node("GeometryNodeSetPosition", {
        "Geometry": g["Points"],
        "Offset": t.vmath("SCALE", g["Lateral"], scale=g["Offset"]),
    }).outputs[0]
    dash = t.node("GeometryNodeMeshCube", {"Size": (3.0, 0.13, 0.008)}).outputs[0]
    dp = t.sep(t.pos())
    dash = t.store(dash, "UVMap", t.xyz(t.add(dp["X"], 1.5), t.add(dp["Y"], 0.065), 0.0), kind="FLOAT2", domain="CORNER")
    dash = t.store(dash, "Color", (1.0, 1.0, 1.0, 1.0), kind="BYTE_COLOR", domain="CORNER")
    dash = t.node("GeometryNodeSetShadeSmooth", {"Mesh": dash, "Shade Smooth": False}).outputs[0]
    dash = t.node("GeometryNodeSetMaterial", {"Geometry": dash, "Material": g["Material"]}).outputs[0]
    inst = t.node("GeometryNodeInstanceOnPoints", {"Points": moved, "Instance": dash, "Rotation": g["Rotation"]}).outputs[0]
    inst = t.node("GeometryNodeTranslateInstances", {
        "Instances": inst, "Translation": t.xyz(z=g["Z Height"]), "Local Space": False,
    }).outputs[0]
    real = t.node("GeometryNodeRealizeInstances", {"Geometry": inst}).outputs[0]
    out = t.node("GeometryNodeSwitch", {"Switch": g["Enabled"], "True": real}, input_type="GEOMETRY").outputs[0]
    t.links.new(out, t.node("NodeGroupOutput").inputs["Geometry"])
    return ng


def _build_culdesac_group(sweep_ng, sw_prof_ng):
    """Sub-group: open-mouth cul-de-sac asphalt + C1 flared curb returns + continuous rounded-curb sidewalk ring."""
    ng = _fresh_group(f"{GROUP} Cul-de-Sac")
    F, B = "NodeSocketFloat", "NodeSocketBool"
    ng.interface.new_socket("Curve", in_out="INPUT", socket_type="NodeSocketGeometry")
    G.add_inputs(ng, [
        ("Asphalt", B, True), ("Half Width", F, 3.8), ("Curb Height", F, 0.15),
        ("Sidewalk Width", F, 1.5), ("Bulb Radius", F, 11.0), ("Mouth Dist", F, 20.0),
    ])
    ng.interface.new_socket("Asphalt Material", in_out="INPUT", socket_type="NodeSocketMaterial")
    ng.interface.new_socket("Sidewalk Material", in_out="INPUT", socket_type="NodeSocketMaterial")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    t = G.Tree(ng)
    g = t.node("NodeGroupInput").outputs

    crv, hw, ch, sw, R, d_mouth = g["Curve"], g["Half Width"], g["Curb Height"], g["Sidewalk Width"], g["Bulb Radius"], g["Mouth Dist"]
    has_bulb = t.mul(g["Asphalt"], t.gt(R, 0.5))

    end_pos = t.node("GeometryNodeSampleCurve", {"Curves": crv, "Factor": 1.0}, mode="FACTOR").outputs["Position"]
    ex, ey, _ = t.sep(end_pos)
    end_xy = t.xyz(ex, ey, 0.0)

    mouth_s = t.node("GeometryNodeSampleCurve", {"Curves": crv, "Length": d_mouth}, mode="LENGTH")
    pmx, pmy, _ = t.sep(mouth_s.outputs["Position"])
    pm_xy = t.xyz(pmx, pmy, 0.0)
    tmx, tmy, _ = t.sep(mouth_s.outputs["Tangent"])
    tm_xy = t.vmath("NORMALIZE", t.xyz(tmx, tmy, 0.0))
    tm_nx, tm_ny, _ = t.sep(tm_xy)
    rm_xy = t.xyz(tm_ny, t.mul(tm_nx, -1.0), 0.0)

    ar = t.vmath("ADD", pm_xy, t.vmath("SCALE", rm_xy, scale=hw))
    al = t.vmath("ADD", pm_xy, t.vmath("SCALE", rm_xy, scale=t.mul(hw, -1.0)))

    def vec_angle(p_from, p_to):
        dx, dy, _ = t.sep(t.vmath("SUBTRACT", p_to, p_from))
        return t.math("ARCTAN2", dy, dx)

    pad_ang = math.radians(38.0)
    theta_r = t.add(vec_angle(end_xy, ar), pad_ang)
    theta_l = t.sub(vec_angle(end_xy, al), pad_ang)
    sweep_ang = t.math("FLOORED_MODULO", t.sub(theta_l, theta_r), 2.0 * math.pi)

    def circle_pt_tan(ang):
        ca, sa = t.math("COSINE", ang), t.math("SINE", ang)
        return (t.vmath("ADD", end_xy, t.xyz(t.mul(R, ca), t.mul(R, sa), 0.0)),
                t.xyz(t.mul(sa, -1.0), ca, 0.0))

    cr, t_cr = circle_pt_tan(theta_r)
    cl, t_cl = circle_pt_tan(theta_l)
    hl_r = t.mul(t.vmath("DISTANCE", ar, cr), 0.38)
    hl_l = t.mul(t.vmath("DISTANCE", cl, al), 0.38)

    fillet_r = t.node("GeometryNodeCurvePrimitiveBezierSegment", {
        "Resolution": 12, "Start": ar,
        "Start Handle": t.vmath("ADD", ar, t.vmath("SCALE", tm_xy, scale=hl_r)),
        "End Handle": t.vmath("SUBTRACT", cr, t.vmath("SCALE", t_cr, scale=hl_r)),
        "End": cr,
    }).outputs[0]
    bulb_arc = t.node("GeometryNodeCurveArc", {
        "Resolution": 48, "Radius": R, "Start Angle": theta_r, "Sweep Angle": sweep_ang,
    }, mode="RADIUS").outputs["Curve"]
    bulb_arc = t.node("GeometryNodeTransform", {"Geometry": bulb_arc, "Translation": end_xy}).outputs[0]
    fillet_l = t.node("GeometryNodeCurvePrimitiveBezierSegment", {
        "Resolution": 12, "Start": cl,
        "Start Handle": t.vmath("ADD", cl, t.vmath("SCALE", t_cl, scale=hl_l)),
        "End Handle": t.vmath("ADD", al, t.vmath("SCALE", tm_xy, scale=hl_l)),
        "End": al,
    }).outputs[0]

    curb_edges = t.node("GeometryNodeCurveToMesh", {"Curve": t.join([fillet_r, bulb_arc, fillet_l])}).outputs[0]
    curb_edges = t.node("GeometryNodeMergeByDistance", {"Geometry": curb_edges, "Distance": 0.01}).outputs[0]
    bulb_crv = t.node("GeometryNodeMeshToCurve", {"Mesh": curb_edges}).outputs["Curve"]
    mid_s = t.node("GeometryNodeSampleCurve", {"Curves": bulb_crv, "Factor": 0.5}, mode="FACTOR")
    rx, ry, _ = t.sep(t.vmath("SUBTRACT", mid_s.outputs["Position"], end_xy))
    tx_m, ty_m, _ = t.sep(mid_s.outputs["Tangent"])
    is_cw = t.lt(t.sub(t.mul(rx, ty_m), t.mul(ry, tx_m)), 0.0)
    bulb_crv = t.node("GeometryNodeSwitch", {
        "Switch": is_cw, "False": bulb_crv,
        "True": t.node("GeometryNodeReverseCurve", {"Curve": bulb_crv}).outputs["Curve"],
    }, input_type="GEOMETRY").outputs[0]
    bulb_crv = t.node("GeometryNodeSetCurveNormal", {"Curve": bulb_crv, "Mode": "Z Up"}).outputs[0]

    bulb_closed = t.node("GeometryNodeSetSplineCyclic", {"Curve": bulb_crv, "Cyclic": True}).outputs[0]
    bulb_asph = t.node("GeometryNodeFillCurve", {"Curve": bulb_closed, "Mode": "Triangles"}).outputs["Mesh"]
    # Subdivide bulb mesh so turnaround tire-wear ring and world-space macro weathering interpolate smoothly
    bulb_asph = t.node("GeometryNodeSubdivideMesh", {"Mesh": bulb_asph, "Level": 2}).outputs["Mesh"]
    # Lift bulb asphalt by 1 mm over the 20 cm mouth underlap so the seam is watertight with zero z-fighting
    bulb_asph = t.node("GeometryNodeTransform", {"Geometry": bulb_asph, "Translation": (0.0, 0.0, 0.001)}).outputs[0]
    dp_b = t.vmath("SUBTRACT", t.pos(), pm_xy)
    u_bulb = t.add(d_mouth, t.vmath("DOT_PRODUCT", dp_b, tm_xy))
    v_bulb = t.vmath("DOT_PRODUCT", dp_b, rm_xy)
    bulb_asph = t.store(bulb_asph, "UVMap", t.xyz(u_bulb, v_bulb, 0.0), kind="FLOAT2", domain="CORNER")

    # Curved turnaround tire-wear arc + curb-edge grime + world-space non-repeating macro weathering on bulb
    pos_b = t.pos()
    bx, by, _ = t.sep(pos_b)
    r_bulb = t.vmath("DISTANCE", t.xyz(bx, by, 0.0), end_xy)
    z_ring = t.div(t.sub(r_bulb, t.mul(R, 0.64)), t.mx(t.mul(R, 0.16), 0.5))
    turn_wear = t.math("EXPONENT", t.mul(-1.0, t.mul(z_ring, z_ring)))
    n_b_tr = t.node("ShaderNodeTexNoise", {"Vector": pos_b, "Scale": 0.05, "Detail": 2.0, "Roughness": 0.5}).outputs["Fac"]
    turn_wear = t.mul(turn_wear, t.fma(n_b_tr, 0.30, 0.70))
    curb_grime = t.math("DIVIDE", t.sub(r_bulb, t.sub(R, 0.55)), 0.55, clamp=True)
    n_bm1 = t.node("ShaderNodeTexNoise", {"Vector": pos_b, "Scale": 0.030, "Detail": 2.0, "Roughness": 0.55}).outputs["Fac"]
    n_bm2 = t.node("ShaderNodeTexNoise", {"Vector": pos_b, "Scale": 0.090, "Detail": 2.0, "Roughness": 0.55}).outputs["Fac"]
    b_macro = t.add(t.fma(t.sub(n_bm1, 0.5), 0.16, 0.92), t.mul(t.sub(n_bm2, 0.5), 0.08))
    b_val = t.math("MINIMUM", t.math("MAXIMUM", t.sub(t.sub(b_macro, t.mul(turn_wear, 0.13)), t.mul(curb_grime, 0.065)), 0.66), 1.0)
    b_tint = t.mul(t.sub(n_bm2, 0.5), 0.035)
    b_col = t.node("FunctionNodeCombineColor", {
        "Red": t.math("MINIMUM", t.mul(b_val, t.add(1.0, b_tint)), 1.0),
        "Green": b_val,
        "Blue": t.math("MINIMUM", t.mul(b_val, t.sub(1.0, b_tint)), 1.0),
        "Alpha": 1.0,
    }, mode="RGB").outputs["Color"]
    bulb_asph = t.store(bulb_asph, "Color", b_col, kind="BYTE_COLOR", domain="CORNER")
    bulb_asph = t.node("GeometryNodeSetShadeSmooth", {"Mesh": bulb_asph, "Shade Smooth": False}).outputs[0]
    bulb_asph = t.node("GeometryNodeSetMaterial", {"Geometry": bulb_asph, "Material": g["Asphalt Material"]}).outputs[0]

    sw_prof = t.node("GeometryNodeGroup", {
        "Base X": 0.0, "Sidewalk Width": sw, "Curb Height": ch, "Left Side": False,
    }, node_tree=sw_prof_ng).outputs["Profile"]
    bulb_walk = t.node("GeometryNodeGroup", {
        "Curve": bulb_crv, "Profile": sw_prof, "Material": g["Sidewalk Material"],
        "U Offset": d_mouth, "Use Smooth": True, "Smooth Angle": math.radians(48.0),
    }, node_tree=sweep_ng).outputs["Geometry"]

    p_asph = t.node("GeometryNodeSwitch", {"Switch": has_bulb, "True": bulb_asph}, input_type="GEOMETRY").outputs[0]
    p_walk = t.node("GeometryNodeSwitch", {"Switch": t.mul(has_bulb, t.gt(sw, 0.01)), "True": bulb_walk},
                    input_type="GEOMETRY").outputs[0]
    t.links.new(t.join([p_asph, p_walk]), t.node("NodeGroupOutput").inputs["Geometry"])
    return ng


def _build_crown_group():
    """Sub-group: analytical road crown Z height at lateral offset `Offset`."""
    ng = _fresh_group(f"{GROUP} Crown Z")
    F, B = "NodeSocketFloat", "NodeSocketBool"
    G.add_inputs(ng, [("Offset", F, 0.0), ("Half Width", F, 3.8), ("Half Median", F, 0.0), ("Has Median", B, False)])
    ng.interface.new_socket("Z", in_out="OUTPUT", socket_type=F)
    t = G.Tree(ng)
    g = t.node("NodeGroupInput").outputs
    abs_off = t.abs(g["Offset"])
    t_u = t.div(abs_off, t.mx(g["Half Width"], 0.1))
    z_u = t.mul(0.025, t.mx(t.sub(1.0, t.mul(t_u, t_u)), 0.0))
    t_d = t.div(t.mx(t.sub(abs_off, g["Half Median"]), 0.0), t.mx(t.sub(g["Half Width"], g["Half Median"]), 0.1))
    z_d = t.mul(0.022, t.mx(t.sub(1.0, t_d), 0.0))
    t.links.new(t.mix(g["Has Median"], z_d, z_u), t.node("NodeGroupOutput").inputs["Z"])
    return ng


# ---- main node group ---------------------------------------------------------------------------------------------------

def build_group(mats):
    umats = _upgrade_road_materials(mats)
    sweep_ng = _build_sweep_group()
    sw_prof_ng = _build_sidewalk_profile_group()
    med_curb_ng = _build_median_curb_profile_group()
    asph_wear_ng = _build_asphalt_wear_group()
    med_detail_ng = _build_median_detail_group()
    line_ng = _build_line_group(sweep_ng)
    dashes_ng = _build_dashes_group()
    culdesac_ng = _build_culdesac_group(sweep_ng, sw_prof_ng)
    crown_ng = _build_crown_group()

    ng = _fresh_group(GROUP)
    t = G.Tree(ng)
    F, I, B = "NodeSocketFloat", "NodeSocketInt", "NodeSocketBool"
    ng.interface.new_socket("Curve", in_out="INPUT", socket_type="NodeSocketGeometry")
    G.add_inputs(ng, [
        ("Width", F, 7.5, 0.0, 60.0), ("Lanes Per Side", I, 1, 1, 6), ("Median Width", F, 0.0, 0.0, 30.0),
        ("Curb Height", F, 0.15, 0.0, 1.0), ("Sidewalk Width", F, 1.6, 0.0, 10.0),
        ("Asphalt", B, True), ("Left Sidewalk", B, True), ("Right Sidewalk", B, True),
        ("Shoulder Width", F, 0.0, 0.0, 10.0), ("Trim Start", F, 0.0, 0.0, 500.0), ("Trim End", F, 0.0, 0.0, 500.0),
        ("Centre Line", I, 1, 0, 2), ("Edge Lines", B, False), ("Lane Dashes", B, True), ("Bulb Radius", F, 0.0, 0.0, 50.0),
    ])
    for name in ("Asphalt Material", "Sidewalk Material", "Median Material", "Shoulder Material"):
        ng.interface.new_socket(name, in_out="INPUT", socket_type="NodeSocketMaterial")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    g = t.node("NodeGroupInput").outputs
    curve = t.node("GeometryNodeResampleCurve", {"Curve": g["Curve"], "Mode": "Length", "Length": 1.0}).outputs[0]
    curve = t.node("GeometryNodeSetCurveNormal", {"Curve": curve, "Mode": "Z Up"}).outputs[0]
    W, M, CH, SW, R = g["Width"], g["Median Width"], g["Curb Height"], g["Sidewalk Width"], g["Bulb Radius"]
    hw, hm = t.mul(W, 0.5), t.mul(M, 0.5)
    has_bulb = t.gt(R, 0.5)
    has_med = t.gt(M, 0.01)
    undivided = t.lt(M, 0.01)

    curve_len = t.node("GeometryNodeCurveLength", {"Curve": curve}).outputs[0]
    d_mouth = t.mx(t.sub(curve_len, R), 0.1)

    def switch(on, geo):
        return t.node("GeometryNodeSwitch", {"Switch": on, "True": geo}, input_type="GEOMETRY").outputs[0]

    def trim_len(crv, d0, d1):
        return t.node("GeometryNodeTrimCurve", {"Curve": crv, 4: d0, 5: d1}, mode="LENGTH").outputs[0]

    def sweep(crv, prof, m, u_off=0.0, smooth=False, smooth_ang=math.radians(48.0), taper_len=0.0):
        return t.node("GeometryNodeGroup", {
            "Curve": crv, "Profile": prof, "Material": m,
            "U Offset": u_off, "Use Smooth": smooth, "Smooth Angle": smooth_ang, "Taper Len": taper_len,
        }, node_tree=sweep_ng).outputs["Geometry"]

    def crown_z_at(off):
        return t.node("GeometryNodeGroup", {
            "Offset": off, "Half Width": hw, "Half Median": hm, "Has Median": has_med,
        }, node_tree=crown_ng).outputs["Z"]

    # Extend asphalt 20 cm under the cul-de-sac mouth chord (flat at z=0 under bulb z=0.001) so zero hairline crack can appear
    asph_end = t.mn(t.add(d_mouth, 0.20), curve_len)
    asph_curve = t.node("GeometryNodeSwitch", {
        "Switch": has_bulb, "False": curve, "True": trim_len(curve, 0.0, asph_end),
    }, input_type="GEOMETRY").outputs[0]

    # 1. Crowned asphalt strip with grounded bevel edge and fine lateral profile (31 pts for crisp wheel tracks)
    hw_sk = t.add(hw, 0.035)
    n_asph_pts = 31
    asph_line = t.node("GeometryNodeCurvePrimitiveLine", {"Start": (-1.0, 0.0, 0.0), "End": (1.0, 0.0, 0.0)}).outputs[0]
    asph_line = t.node("GeometryNodeResampleCurve", {"Curve": asph_line, "Mode": "Count", "Count": n_asph_pts}).outputs[0]
    p_idx = t.node("GeometryNodeInputIndex").outputs[0]
    is_l_sk = t.lt(p_idx, 0.5)
    is_r_sk = t.gt(p_idx, n_asph_pts - 1.5)
    is_sk = t.mx(is_l_sk, is_r_sk)
    t_surf = t.math("DIVIDE", t.sub(p_idx, 1.0), float(n_asph_pts - 3), clamp=True)
    x_surf = t.fma(t_surf, t.mul(hw, 2.0), t.mul(hw, -1.0))
    x_pt = t.mix(is_l_sk, t.mul(hw_sk, -1.0), t.mix(is_r_sk, hw_sk, x_surf))
    z_pt = t.mix(is_sk, -0.032, crown_z_at(x_surf))
    asph_prof = t.node("GeometryNodeSetPosition", {"Geometry": asph_line, "Position": t.xyz(x_pt, t.mul(z_pt, -1.0), 0.0)}).outputs[0]
    asph_prof = t.store(asph_prof, "_v", x_pt, kind="FLOAT", domain="POINT")
    asph_geo = sweep(
        asph_curve, asph_prof, g["Asphalt Material"],
        smooth=True, smooth_ang=math.radians(32.0), taper_len=t.mix(has_bulb, 6.0, 0.0),
    )
    asph_geo = t.node("GeometryNodeGroup", {
        "Geometry": asph_geo, "Half Width": hw, "Half Median": hm, "Lanes Per Side": g["Lanes Per Side"],
        "Has Median": has_med, "Has Bulb": has_bulb, "Mouth Dist": d_mouth,
    }, node_tree=asph_wear_ng).outputs["Geometry"]
    parts = [switch(g["Asphalt"], asph_geo)]

    # 2. Raised median: recessed curb-edge soil/mulch trough rising to mounded grass turf + concrete curbs
    med_gh = t.mx(t.sub(hm, 0.235), 0.05)
    med_prof = _profile_curve_nodes(t, [
        (t.mul(med_gh, -1.00), t.sub(CH, 0.032)),
        (t.mul(med_gh, -0.92), t.sub(CH, 0.018)),
        (t.mul(med_gh, -0.80), t.add(CH, 0.012)),
        (t.mul(med_gh, -0.58), t.add(CH, 0.052)),
        (t.mul(med_gh, -0.30), t.add(CH, 0.078)),
        (0.0, t.add(CH, 0.088)),
        (t.mul(med_gh, 0.30), t.add(CH, 0.078)),
        (t.mul(med_gh, 0.58), t.add(CH, 0.052)),
        (t.mul(med_gh, 0.80), t.add(CH, 0.012)),
        (t.mul(med_gh, 0.92), t.sub(CH, 0.018)),
        (t.mul(med_gh, 1.00), t.sub(CH, 0.032)),
    ])
    med_fac = t.node("GeometryNodeSplineParameter").outputs["Factor"]
    med_prof = t.store(med_prof, "_v", t.fma(med_fac, 0.96, 0.02), kind="FLOAT", domain="POINT")
    med_on = t.mul(g["Asphalt"], has_med)
    med_geo = sweep(asph_curve, med_prof, g["Median Material"], smooth=True, smooth_ang=math.radians(40.0))
    med_geo = t.node("GeometryNodeGroup", {"Geometry": med_geo}, node_tree=med_detail_ng).outputs["Geometry"]
    parts.append(switch(med_on, med_geo))
    for left_flag in (False, True):
        mc_prof = t.node("GeometryNodeGroup", {
            "Half Median": hm, "Curb Height": CH, "Left Side": left_flag,
        }, node_tree=med_curb_ng).outputs["Profile"]
        parts.append(switch(med_on, sweep(asph_curve, mc_prof, g["Sidewalk Material"], smooth=True, smooth_ang=math.radians(48.0))))

    # 3. Street sidewalks (rounded curb) and feathered gravel shoulders
    eff_trim_end = t.mix(has_bulb, t.mx(g["Trim End"], R), g["Trim End"])
    trimmed = trim_len(curve, g["Trim Start"], t.mx(t.sub(curve_len, eff_trim_end), t.add(g["Trim Start"], 0.05)))
    has_trim_len = t.gt(t.sub(t.sub(curve_len, eff_trim_end), g["Trim Start"]), 0.25)

    for side, on, left_flag in ((1.0, g["Right Sidewalk"], False), (-1.0, g["Left Sidewalk"], True)):
        sw_prof = t.node("GeometryNodeGroup", {
            "Base X": hw, "Sidewalk Width": SW, "Curb Height": CH, "Left Side": left_flag,
        }, node_tree=sw_prof_ng).outputs["Profile"]
        sw_geo = sweep(trimmed, sw_prof, g["Sidewalk Material"], u_off=g["Trim Start"], smooth=True, smooth_ang=math.radians(48.0))
        parts.append(switch(t.mul(t.mul(on, t.gt(SW, 0.01)), has_trim_len), sw_geo))

        sh_raw = [(t.sub(hw, 0.05), 0.002), (t.add(hw, t.mul(g["Shoulder Width"], 0.45)), -0.008),
                  (t.add(hw, g["Shoulder Width"]), -0.024)]
        sh_pts = [(t.mul(x, side), z) for x, z in (sh_raw if side > 0 else reversed(sh_raw))]
        sh_prof = _profile_curve_nodes(t, sh_pts)
        fac = t.node("GeometryNodeSplineParameter").outputs["Factor"]
        fac = t.sub(1.0, fac) if left_flag else fac
        sh_prof = t.store(sh_prof, "_v", t.fma(fac, 0.94, 0.02), kind="FLOAT", domain="POINT")
        parts.append(switch(t.mul(g["Asphalt"], t.gt(g["Shoulder Width"], 0.01)),
                            sweep(asph_curve, sh_prof, g["Shoulder Material"])))

    # 4. Markings: solid lines + trimmed lane dashes
    white, yellow = umats["white"], umats["yellow"]
    asph_len = t.node("GeometryNodeCurveLength", {"Curve": asph_curve}).outputs[0]
    line_curve = trim_len(asph_curve, 0.04, t.mx(t.sub(asph_len, 0.04), 0.1))
    lane_w = t.math("DIVIDE", t.sub(hw, hm), g["Lanes Per Side"])

    def line_node(off, w, m, on):
        return t.node("GeometryNodeGroup", {
            "Curve": line_curve, "Material": m, "Enabled": t.mul(g["Asphalt"], on),
            "Offset": off, "Width": w, "Z Height": t.add(crown_z_at(off), 0.006),
        }, node_tree=line_ng).outputs["Geometry"]

    for side in (1.0, -1.0):
        parts.append(line_node(t.mul(t.sub(hw, 0.35), side), 0.14, white, g["Edge Lines"]))
        parts.append(line_node(t.mul(t.add(hm, 0.25), side), 0.14, yellow, has_med))
    dbl_y = t.mul(undivided, t.eq(g["Centre Line"], 2))
    parts.append(line_node(0.12, 0.10, yellow, dbl_y))
    parts.append(line_node(-0.12, 0.10, yellow, dbl_y))

    dash_start = 2.5
    dash_end = t.sub(curve_len, t.mix(has_bulb, t.add(R, 2.5), 2.5))
    dash_valid = t.mul(g["Asphalt"], t.gt(t.sub(dash_end, dash_start), 0.5))
    dash_curve = trim_len(curve, dash_start, t.mx(dash_end, dash_start + 0.1))
    pts = t.node("GeometryNodeCurveToPoints", {"Curve": dash_curve, "Length": 9.0}, mode="LENGTH")
    tangent = pts.outputs["Tangent"]
    lateral = t.vmath("NORMALIZE", t.vmath("CROSS_PRODUCT", tangent, (0, 0, 1)))
    align = t.node("FunctionNodeAlignRotationToVector", {"Vector": tangent}, axis="X").outputs[0]

    def dash_node(off, m, on):
        return t.node("GeometryNodeGroup", {
            "Points": pts.outputs["Points"], "Lateral": lateral, "Rotation": align, "Material": m,
            "Enabled": t.mul(dash_valid, on), "Offset": off, "Z Height": t.add(crown_z_at(off), 0.005),
        }, node_tree=dashes_ng).outputs["Geometry"]

    parts.append(dash_node(0.0, yellow, t.mul(undivided, t.eq(g["Centre Line"], 1))))
    for side in (1.0, -1.0):
        for k in range(1, 4):
            off = t.mul(t.fma(lane_w, k, hm), side)
            parts.append(dash_node(off, white, t.mul(g["Lane Dashes"], t.gt(g["Lanes Per Side"], k + 0.5))))

    # 5. Open-mouth cul-de-sac bulb + rounded-curb sidewalk ring
    parts.append(t.node("GeometryNodeGroup", {
        "Curve": curve, "Asphalt": g["Asphalt"], "Half Width": hw, "Curb Height": CH,
        "Sidewalk Width": SW, "Bulb Radius": R, "Mouth Dist": d_mouth,
        "Asphalt Material": g["Asphalt Material"], "Sidewalk Material": g["Sidewalk Material"],
    }, node_tree=culdesac_ng).outputs["Geometry"])

    t.links.new(t.join(parts), t.node("NodeGroupOutput").inputs["Geometry"])
    G.layout(ng)
    return ng


def make_road(name, polyline, coll, mats, cyclic=False, **inputs):
    """A poly-curve object along `polyline` (2D points, metres) with the road modifier and the given inputs."""
    umats = _upgrade_road_materials(mats)
    cu = bpy.data.curves.new(name, "CURVE")
    cu.dimensions = "3D"
    sp = cu.splines.new("POLY")
    sp.points.add(len(polyline) - 1)
    for p, (x, y) in zip(sp.points, polyline):
        p.co = (x, y, 0.0, 1.0)
    sp.use_cyclic_u = cyclic
    ob = bpy.data.objects.new(name, cu)
    coll.objects.link(ob)
    mod = ob.modifiers.new("Road", "NODES")
    mod.node_group = bpy.data.node_groups.get(GROUP) or build_group(umats)
    values = {"Asphalt Material": umats["asphalt"], "Sidewalk Material": umats["sidewalk"],
              "Median Material": umats["median"], "Shoulder Material": umats["shoulder"]}
    values.update(inputs)
    # Attach materials to curve data slots so Blender's glTF exporter exports all GN-assigned materials 1:1.
    seen_mats = set()
    for m in (values["Asphalt Material"], values["Sidewalk Material"], values["Median Material"],
              values["Shoulder Material"], umats.get("white"), umats.get("yellow")):
        if m is not None and m.name not in seen_mats:
            cu.materials.append(m)
            seen_mats.add(m.name)
    for k, v in values.items():
        G.set_input(ob, mod, k, v)
    ob["polyline"] = [list(p) for p in polyline]
    return ob
