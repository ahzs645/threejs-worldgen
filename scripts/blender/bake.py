"""GLB-safe PBR texture baker for scripts/blender/.

Combines scanned CC0 PBR texture sets (fetched via `node scripts/fetch-assets.mjs --pbr`
into gitignored `scripts/blender/assets/cc0/`) with deterministic, tileable procedural
architectural detail (mortar joints, clapboard lap shadows, board-and-batten seams,
overlapping roof shingles, standing-seam metal ribs, corrugated steel waves, concrete
control joints, crevice AO, and subtle weathering).

Outputs cached 8-bit PNG maps under gitignored `scripts/blender/assets/baked/`:
  - `<key>_basecolor.png`  (sRGB, calibrated to R4 physical albedo ranges)
  - `<key>_orm.png`        (Non-Color glTF ORM: R=Occlusion, G=Roughness, B=Metallic)
  - `<key>_normal.png`     (Non-Color OpenGL +Y tangent-space normal map)
  - `<key>_emissive.png`   (sRGB, only for active signs / switched-on lamps)

PNG files are written directly via stdlib `zlib` + `struct` so sRGB and Non-Color
encoding is exact and unaffected by Blender scene view-transform settings.
"""

import colorsys
import hashlib
import json
import math
import os
import re
import struct
import subprocess
import sys
import zlib

import bpy
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
REPO_ROOT = os.path.dirname(os.path.dirname(HERE))
CC0_DIR = os.path.join(HERE, "assets", "cc0")
CC0_MANIFEST = os.path.join(CC0_DIR, "manifest.json")
BAKED_DIR = os.path.join(HERE, "assets", "baked")

BAKE_VERSION = 4

# Default real-world tile size (metres) when a CC0 asset manifest is unavailable.
DEFAULT_TILE = {
    "brick": (1.4, 1.4),
    "ashlar": (2.5, 2.5),
    "stone": (2.0, 2.0),
    "lap_siding": (2.0, 2.0),
    "board_and_batten": (1.57, 1.57),
    "shingles": (3.0, 3.0),
    "standing_seam": (2.0, 2.0),
    "corrugated_metal": (2.7, 2.7),
    "concrete": (2.5, 2.5),
    "concrete_panel": (2.5, 2.5),
    "asphalt": (6.0, 6.0),
    "gravel": (1.9, 1.9),
    "wood": (1.2, 1.2),
    "wood_batten": (1.2, 1.2),
    "bark": (2.15, 2.15),
    "soil": (1.3, 1.3),
    "stucco": (2.0, 2.0),
    "grass": (2.51, 2.51),
    "metal": (2.0, 2.0),
    "gelcoat": (2.0, 2.0),
    "painted_metal": (2.0, 2.0),
    "brushed_metal": (1.5, 1.5),
    "rubber": (0.8, 0.8),
    "glass": (2.0, 2.0),
    "bulb": (1.0, 1.0),
    "sign": (1.0, 1.0),
    "poster": (1.0, 1.0),
}

# Map archetype -> CC0 manifest category name.
ARCHETYPE_TO_CC0 = {
    "brick": "brick",
    "ashlar": "concrete",
    "stone": "stone",
    "lap_siding": "lap_siding",
    "board_and_batten": "board_and_batten",
    "shingles": "shingles",
    "standing_seam": "standing_seam",
    "corrugated_metal": "corrugated_metal",
    "concrete": "concrete",
    "concrete_panel": "concrete",
    "asphalt": "asphalt",
    "gravel": "gravel",
    "wood": "wood",
    "wood_batten": "wood",
    "bark": "bark",
    "soil": "soil",
    "stucco": "stucco",
    "grass": "grass",
    "metal": "metal",
    "gelcoat": None,
    "painted_metal": None,
    "brushed_metal": None,
    "rubber": None,
    "glass": None,
    "bulb": None,
    "sign": "metal",
    "poster": "stucco",
}

SMOOTH_ARCHETYPES = frozenset(("gelcoat", "painted_metal", "brushed_metal", "rubber"))

# Physically calibrated replacements for stylised/cartoon material colours from the toy-town palette (R4).
# Values are linear RGB reflectance.
NAMED_COLOR_OVERRIDES = {
    # Shared palette
    "Trim White": (0.68, 0.66, 0.61),
    "Stone Cream": (0.62, 0.56, 0.45),
    "Charcoal": (0.055, 0.058, 0.064),
    "Roof Gravel": (0.28, 0.27, 0.25),
    "Roof Tar": (0.075, 0.078, 0.084),
    "Leaf Green": (0.085, 0.165, 0.055),
    "Leaf Dark": (0.048, 0.105, 0.042),
    "Flower Red": (0.42, 0.09, 0.10),
    "Flower Yellow": (0.58, 0.44, 0.11),
    "Wood Brown": (0.24, 0.14, 0.075),
    "Signal Red": (0.38, 0.065, 0.055),
    "Rubber": (0.042, 0.043, 0.045),
    # City buildings
    "Brownstone Brick": (0.24, 0.105, 0.072),
    "Door Green": (0.075, 0.18, 0.125),
    "Diner Teal": (0.14, 0.27, 0.28),
    "Diner Cream": (0.66, 0.61, 0.50),
    "Bakery Pink": (0.58, 0.45, 0.34),         # R14: warm historic ochre/terracotta plaster
    "Shutter Mint": (0.12, 0.22, 0.16),        # R14: heritage muted forest/sage wood
    "Mansard Slate": (0.13, 0.14, 0.16),       # R14: charcoal roof slate
    "Cupcake Wrapper": (0.55, 0.46, 0.28),
    "Firehouse Brick": (0.28, 0.095, 0.068),
    "Engine Red": (0.40, 0.06, 0.05),
    "Roof Tile Red": (0.31, 0.11, 0.075),
    "Library Limestone": (0.64, 0.59, 0.49),
    "Copper Patina": (0.19, 0.34, 0.28),       # R16: oxidized verdigris patina
    "Spandrel Navy": (0.065, 0.085, 0.13),
    "Stucco Sunflower": (0.56, 0.44, 0.27),    # R18: aged warm buff/ochre stucco
    "Terracotta": (0.42, 0.19, 0.11),
    "Awning Green": (0.10, 0.24, 0.15),
    "Door Teal": (0.09, 0.23, 0.25),
    "Marble White": (0.66, 0.64, 0.60),        # R19: weathered marble/limestone
    "Trim Slate Blue": (0.18, 0.21, 0.25),
    "Clock Face": (0.68, 0.65, 0.58),
    "Roof Slate": (0.16, 0.175, 0.20),
    "Deco Plum": (0.22, 0.12, 0.15),           # R20: historic Art Deco charcoal-burgundy terracotta
    "Deco Cream": (0.64, 0.58, 0.47),
    "Schoolhouse Brick": (0.30, 0.13, 0.08),   # R21: classic collegiate brick
    "Cupola Green": (0.16, 0.28, 0.22),
    "Base Concrete": (0.45, 0.44, 0.41),
    "School Door Blue": (0.11, 0.20, 0.36),
    # Suburban buildings
    "Driveway Concrete": (0.46, 0.45, 0.42),
    "Walkway Concrete": (0.50, 0.49, 0.46),
    "Ranch Siding Tan": (0.54, 0.47, 0.37),
    "Ranch Brick": (0.30, 0.15, 0.105),
    "Colonial Siding Blue": (0.32, 0.39, 0.46),  # R23: muted historic slate-blue
    "Colonial Brick": (0.31, 0.13, 0.09),
    "Colonial Door Red": (0.34, 0.055, 0.048),
    "Craftsman Sage": (0.31, 0.36, 0.27),
    "Craftsman Trim": (0.65, 0.61, 0.52),
    "Cedar Shingle White": (0.66, 0.64, 0.60),
    "Cape Door Red": (0.36, 0.06, 0.05),
    "Cape Brick": (0.30, 0.14, 0.095),
    "Board and Batten White": (0.68, 0.67, 0.64),
    "Standing Seam Charcoal": (0.11, 0.12, 0.135),
    "Stucco White": (0.68, 0.66, 0.62),
    "Door Teal Mod": (0.10, 0.26, 0.28),
    "Tilt-up Concrete": (0.52, 0.50, 0.47),
    "Grocer Green": (0.09, 0.24, 0.14),
    "Grocer Red": (0.42, 0.08, 0.065),
    # Rural buildings & farm
    "Barn Red": (0.24, 0.058, 0.048),          # R31: weathered faded barn red
    "Farmhouse White": (0.67, 0.65, 0.61),
    "Clapboard Shadow": (0.54, 0.52, 0.49),
    "Chimney Brick": (0.28, 0.115, 0.078),
    "Coop Planks": (0.40, 0.29, 0.19),
    "Nest Box Teal": (0.19, 0.27, 0.23),
    # Roads & ground
    "Asphalt": (0.062, 0.065, 0.072),          # R4: 0.04-0.09 real asphalt
    "Sidewalk": (0.48, 0.47, 0.44),
    "Lawn": (0.095, 0.145, 0.062),             # R4: 0.05-0.16 natural olive-green grass
    "Median Grass": (0.088, 0.140, 0.058),
    "Island Grass": (0.092, 0.142, 0.060),
    "Paint White": (0.72, 0.71, 0.68),
    "Paint Yellow": (0.62, 0.45, 0.09),
    "Road Shoulder Gravel": (0.30, 0.28, 0.24),
    "Farm Gravel": (0.32, 0.30, 0.26),
    "Campground Gravel": (0.32, 0.30, 0.26),
    "Pad Gravel": (0.36, 0.34, 0.30),
    "Field Soil": (0.14, 0.10, 0.068),
    "Pen Mud": (0.12, 0.085, 0.058),
    "Coop Dirt": (0.22, 0.17, 0.115),
    "Hay": (0.50, 0.40, 0.18),
    "Hay Bale": (0.48, 0.38, 0.17),
    "Corn Stalk": (0.12, 0.19, 0.06),
    "Corn Leaf": (0.11, 0.20, 0.058),
    "Wheat Stem": (0.46, 0.37, 0.17),
    "Wheat Head": (0.52, 0.41, 0.19),
    "Cow White": (0.66, 0.64, 0.60),
    "Cow Face White": (0.66, 0.64, 0.60),
    "Cow Black": (0.042, 0.042, 0.044),
    "Wool": (0.62, 0.59, 0.52),
    "Pig Pink": (0.56, 0.36, 0.33),
    "Trailer Cream": (0.68, 0.66, 0.60),
    "Trailer Teal": (0.11, 0.27, 0.29),
}

_manifest_cache = None
_cc0_np_cache = {}
_fetch_attempted = False


# ---- CC0 manifest & loading ------------------------------------------------------------------------------------------

def ensure_cc0():
    """Ensure CC0 scanned PBR textures are fetched into scripts/blender/assets/cc0/."""
    global _manifest_cache, _fetch_attempted
    if _manifest_cache is not None:
        return _manifest_cache
    if not os.path.exists(CC0_MANIFEST) and not _fetch_attempted:
        _fetch_attempted = True
        script = os.path.join(REPO_ROOT, "scripts", "fetch-assets.mjs")
        manifest_src = os.path.join(REPO_ROOT, "cc0-assets.json")
        if os.path.exists(script) and os.path.exists(manifest_src):
            try:
                subprocess.run(["node", script, "--pbr"], cwd=REPO_ROOT, check=True, timeout=180)
            except Exception as exc:
                print(f"bake.py: CC0 auto-fetch skipped ({exc}); using procedural fallback.", flush=True)
    by_cat = {}
    if os.path.exists(CC0_MANIFEST):
        with open(CC0_MANIFEST) as f:
            data = json.load(f)
        for asset in data.get("assets", []):
            cat = asset.get("category")
            if cat:
                by_cat[cat] = asset
    _manifest_cache = by_cat
    return by_cat


def tile_for_archetype(archetype):
    """Return physical (tile_u, tile_v) size in metres for an archetype."""
    if archetype == "asphalt":
        return DEFAULT_TILE["asphalt"]
    cc0_cat = ARCHETYPE_TO_CC0.get(archetype)
    manifest = ensure_cc0()
    if cc0_cat and cc0_cat in manifest:
        t = manifest[cc0_cat].get("tile")
        if t and len(t) >= 2:
            return (float(t[0]), float(t[1]))
    return DEFAULT_TILE.get(archetype, (2.0, 2.0))


# ---- exact PNG I/O & colour space helpers ----------------------------------------------------------------------------

def _srgb_to_linear(x):
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.04045, x / 12.92, np.power((x + 0.055) / 1.055, 2.4))


def _linear_to_srgb(x):
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1.0 / 2.4) - 0.055)


def _write_png_rgb(path, arr_u8):
    """Write an (H, W, 3) uint8 RGB array to an exact PNG file (no Blender color-space conversion)."""
    h, w, c = arr_u8.shape
    assert c == 3
    raw = b"".join(b"\x00" + arr_u8[y].tobytes() for y in range(h))

    def chunk(tag, data):
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, level=6)) + chunk(b"IEND", b"")
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "wb") as f:
        f.write(png)
    os.replace(tmp, path)


def _resize_box(arr, size):
    """Fast anti-aliased resize of (H, W, C) float32 array to (size, size, C)."""
    h, w, c = arr.shape
    if h == size and w == size:
        return arr
    if h % size == 0 and w % size == 0:
        fh, fw = h // size, w // size
        return arr.reshape(size, fh, size, fw, c).mean(axis=(1, 3))
    # Bilinear fallback for non-integer ratios
    ys = np.linspace(0, h - 1, size, dtype=np.float32)
    xs = np.linspace(0, w - 1, size, dtype=np.float32)
    y0 = np.floor(ys).astype(np.int32)
    x0 = np.floor(xs).astype(np.int32)
    y1 = np.minimum(y0 + 1, h - 1)
    x1 = np.minimum(x0 + 1, w - 1)
    wy = (ys - y0)[:, None, None]
    wx = (xs - x0)[None, :, None]
    top = arr[y0][:, x0] * (1.0 - wx) + arr[y0][:, x1] * wx
    bot = arr[y1][:, x0] * (1.0 - wx) + arr[y1][:, x1] * wx
    return top * (1.0 - wy) + bot * wy


def _load_cc0_map(rel_path, size, is_srgb):
    """Load a CC0 image map into a top-down (size, size, 3) float32 numpy array."""
    full = os.path.join(CC0_DIR, rel_path)
    if not os.path.exists(full):
        return None
    ckey = (full, size, is_srgb)
    if ckey in _cc0_np_cache:
        return _cc0_np_cache[ckey]
    img = bpy.data.images.load(full, check_existing=False)
    try:
        # Read raw file values by setting Non-Color before foreach_get so Blender never alters bytes.
        img.colorspace_settings.name = "Non-Color"
        w, h = img.size[0], img.size[1]
        buf = np.empty(w * h * 4, dtype=np.float32)
        img.pixels.foreach_get(buf)
        arr = buf.reshape(h, w, 4)[::-1, :, :3].copy()  # flip to top-down RGB
    finally:
        bpy.data.images.remove(img)
    arr = _resize_box(arr, size)
    if is_srgb:
        arr = _srgb_to_linear(arr)
    _cc0_np_cache[ckey] = arr
    return arr


def _load_cc0_set(archetype, size):
    """Load (color_lin, normal_xyz, ao, rough, metal) arrays from the CC0 scan for `archetype`, or None."""
    cc0_cat = ARCHETYPE_TO_CC0.get(archetype)
    if not cc0_cat:
        return None
    manifest = ensure_cc0()
    asset = manifest.get(cc0_cat)
    if not asset:
        return None
    maps = asset.get("maps", {})
    color = _load_cc0_map(maps["color"], size, is_srgb=True) if "color" in maps else None
    nor_raw = _load_cc0_map(maps["normal"], size, is_srgb=False) if "normal" in maps else None
    normal = None
    if nor_raw is not None:
        normal = nor_raw * 2.0 - 1.0
        nlen = np.maximum(np.linalg.norm(normal, axis=-1, keepdims=True), 1e-5)
        normal = normal / nlen

    ao = rough = metal = None
    if "arm" in maps:
        arm = _load_cc0_map(maps["arm"], size, is_srgb=False)
        if arm is not None:
            ao, rough, metal = arm[:, :, 0], arm[:, :, 1], arm[:, :, 2]
    else:
        if "ao" in maps:
            a = _load_cc0_map(maps["ao"], size, is_srgb=False)
            if a is not None:
                ao = a[:, :, 0]
        if "roughness" in maps:
            r = _load_cc0_map(maps["roughness"], size, is_srgb=False)
            if r is not None:
                rough = r[:, :, 0]
    if archetype == "board_and_batten":
        # Rotate horizontal plank scan 90 deg CCW so wood planks & grain run vertically with battens.
        if color is not None:
            color = np.rot90(color, 1).copy()
        if ao is not None:
            ao = np.rot90(ao, 1).copy()
        if rough is not None:
            rough = np.rot90(rough, 1).copy()
        if metal is not None:
            metal = np.rot90(metal, 1).copy()
        if normal is not None:
            rn = np.rot90(normal, 1).copy()
            nx, ny = rn[:, :, 0].copy(), rn[:, :, 1].copy()
            rn[:, :, 0] = -ny
            rn[:, :, 1] = nx
            normal = rn
    return {"color": color, "normal": normal, "ao": ao, "rough": rough, "metal": metal}


# ---- R4 physical albedo calibration ----------------------------------------------------------------------------------

def calibrate_albedo(rgb, metal=0.0, is_glass=False, name="", variant_shift=None):
    """Calibrate linear RGB into physically plausible reflectance ranges (R4).

    Dielectrics stay strictly within [0.035, 0.85] (never > 0.9 or < 0.03), and
    cartoon/oversaturated palette colours are grounded to realistic architectural tones.
    """
    base = NAMED_COLOR_OVERRIDES.get(name, rgb)
    r, g, b = float(base[0]), float(base[1]), float(base[2])

    if is_glass:
        r = max(0.02, min(0.88, r))
        g = max(0.02, min(0.90, g))
        b = max(0.02, min(0.92, b))
    elif metal >= 0.5:
        r = max(0.04, min(0.92, r))
        g = max(0.04, min(0.92, g))
        b = max(0.04, min(0.92, b))
    else:
        h, s, v = colorsys.rgb_to_hsv(max(0.0, min(1.0, r)), max(0.0, min(1.0, g)), max(0.0, min(1.0, b)))
        # Desaturate synthetic cartoon saturation softly while preserving real brick/door hues.
        if name not in NAMED_COLOR_OVERRIDES and s > 0.52:
            s = 0.52 + (s - 0.52) * 0.42
        # Soft-compress high albedos above 0.72 so painted whites stay around 0.65-0.80, never > 0.85.
        if v > 0.72:
            v = 0.72 + (v - 0.72) * 0.38
        v = max(0.038, min(0.82, v))
        r, g, b = colorsys.hsv_to_rgb(h, s, v)
        r = max(0.035, min(0.84, r))
        g = max(0.035, min(0.84, g))
        b = max(0.035, min(0.84, b))

    if variant_shift:
        dh, ds, dv = variant_shift
        h, s, v = colorsys.rgb_to_hsv(max(0.0, min(1.0, r)), max(0.0, min(1.0, g)), max(0.0, min(1.0, b)))
        h = (h + dh) % 1.0
        s = max(0.0, min(0.85, s * ds))
        v = max(0.035 if not is_glass else 0.02, min(0.84 if metal < 0.5 else 0.92, v * dv))
        r, g, b = colorsys.hsv_to_rgb(h, s, v)
        if not is_glass and metal < 0.5:
            r = max(0.035, min(0.84, r))
            g = max(0.035, min(0.84, g))
            b = max(0.035, min(0.84, b))

    return (round(r, 4), round(g, 4), round(b, 4))


# ---- tileable procedural noise & architectural detail ----------------------------------------------------------------

def _tileable_fbm(size, base_freq=4, octaves=3, seed=17, stretch=(1.0, 1.0)):
    """Fast, deterministic, seamlessly tileable periodic fBm noise in [0, 1] via 2D FFT."""
    rng = np.random.default_rng(seed)
    fy = np.fft.fftfreq(size, d=1.0 / size)[:, None]
    fx = np.fft.rfftfreq(size, d=1.0 / size)[None, :]
    # Band-limited 1/f^beta spectrum matched to base_freq..base_freq*2^octaves
    rx = fx / max(base_freq * stretch[0], 0.5)
    ry = fy / max(base_freq * stretch[1], 0.5)
    r = np.sqrt(rx * rx + ry * ry)
    max_r = float(2 ** max(octaves, 1))
    amp = np.where((r >= 0.5) & (r <= max_r), 1.0 / np.maximum(r, 0.5) ** 1.35, 0.0).astype(np.float32)
    amp[0, 0] = 0.0
    phases = rng.uniform(0.0, 2.0 * math.pi, size=amp.shape).astype(np.float32)
    spec = amp * (np.cos(phases) + 1j * np.sin(phases))
    field = np.fft.irfft2(spec, s=(size, size)).astype(np.float32)
    lo, hi = float(field.min()), float(field.max())
    if hi - lo < 1e-6:
        return np.full((size, size), 0.5, dtype=np.float32)
    return (field - lo) / (hi - lo)


def _height_to_normal(height, tile_u, tile_v, strength=1.0):
    """Convert a tileable heightfield (metres) to an OpenGL (+Y up) tangent-space normal map."""
    h, w = height.shape
    dx = (np.roll(height, -1, axis=1) - np.roll(height, 1, axis=1)) / (2.0 * tile_u / w)
    # Image y increases downward, tangent +Y points upward -> negate dy!
    dy = (np.roll(height, 1, axis=0) - np.roll(height, -1, axis=0)) / (2.0 * tile_v / h)
    nx = -dx * strength
    ny = -dy * strength
    nz = np.ones_like(height)
    n = np.stack([nx, ny, nz], axis=-1)
    nlen = np.maximum(np.linalg.norm(n, axis=-1, keepdims=True), 1e-5)
    return n / nlen


def _blend_normals_rnm(base_n, detail_n):
    """Reoriented Normal Mapping (RNM) blend of two tangent-space unit normal maps."""
    t = base_n.copy()
    t[:, :, 2] += 1.0
    u = detail_n.copy()
    u[:, :, 0] *= -1.0
    u[:, :, 1] *= -1.0
    dot = np.sum(t * u, axis=-1, keepdims=True)
    out = t * dot / np.maximum(t[:, :, 2:3], 1e-4) - u
    nlen = np.maximum(np.linalg.norm(out, axis=-1, keepdims=True), 1e-5)
    return out / nlen


def _cell_hash(ix, iy, seed=0):
    """Deterministic float hash in [0, 1] for integer cell arrays."""
    h = (ix.astype(np.uint64) * np.uint64(374761393)
         + iy.astype(np.uint64) * np.uint64(668265263)
         + np.uint64(seed * 1442695041 + 1013904223))
    h = (h ^ (h >> np.uint64(13))) * np.uint64(1274126177)
    h = h ^ (h >> np.uint64(16))
    return ((h & np.uint64(0xFFFFFF)).astype(np.float32)) / float(0xFFFFFF)


def _procedural_overlay(archetype, size, tile_u, tile_v, joint_rgb, weathering, seed):
    """Generate tileable architectural geometry detail (joint_mask, tone_mult, height_m, ao_mult, rough_delta)."""
    u = (np.arange(size, dtype=np.float32) + 0.5) / size
    v = (np.arange(size, dtype=np.float32) + 0.5) / size
    U, V = np.meshgrid(u, v)  # V increases downward (top=0, bottom=1)

    joint_mask = np.zeros((size, size), dtype=np.float32)
    tone_mult = np.ones((size, size), dtype=np.float32)
    height = np.zeros((size, size), dtype=np.float32)
    ao_mult = np.ones((size, size), dtype=np.float32)
    rough_delta = np.zeros((size, size), dtype=np.float32)

    if archetype == "brick":
        # Running-bond brickwork matching real brick proportions (~22cm x 7.5cm)
        rows = max(8, int(round(tile_v / 0.078)))
        cols = max(4, int(round(tile_u / 0.23)))
        rv = V * rows
        iy = np.floor(rv).astype(np.int32)
        ru = U * cols + (iy % 2) * 0.5
        ix = np.floor(ru).astype(np.int32) % cols
        fu = ru - np.floor(ru)
        fv = rv - np.floor(rv)
        # Mortar joints (~10mm wide)
        mw_u = 0.045
        mw_v = 0.115
        edge_u = np.minimum(fu, 1.0 - fu)
        edge_v = np.minimum(fv, 1.0 - fv)
        mu = np.clip((mw_u - edge_u) / (mw_u * 0.45), 0.0, 1.0)
        mv = np.clip((mw_v - edge_v) / (mw_v * 0.45), 0.0, 1.0)
        joint_mask = np.maximum(mu, mv) * 0.85
        # Subtle per-brick tonal variation (within +/-8%)
        bh = _cell_hash(ix, iy % rows, seed)
        tone_mult = 0.92 + bh * 0.16
        height = (1.0 - joint_mask) * 0.0045
        ao_mult = 1.0 - joint_mask * 0.28
        rough_delta = joint_mask * 0.18

    elif archetype == "ashlar":
        # Dressed ashlar masonry (~0.42 m course height x ~0.83 m block width) with fine mineral grain
        # from brushed_concrete (no conflicting small-brick sub-pattern) and ~14 mm recessed mortar joints.
        rows = max(4, int(round(tile_v / 0.42)))
        cols = max(2, int(round(tile_u / 0.85)))
        rv = V * rows
        iy = np.floor(rv).astype(np.int32)
        ru = U * cols + (iy % 2) * 0.5
        ix = np.floor(ru).astype(np.int32) % cols
        fu = ru - np.floor(ru)
        fv = rv - np.floor(rv)
        mw_u = min(0.018, 0.007 / max(tile_u / cols, 0.25))
        mw_v = min(0.036, 0.007 / max(tile_v / rows, 0.20))
        edge_u = np.minimum(fu, 1.0 - fu)
        edge_v = np.minimum(fv, 1.0 - fv)
        mu = np.clip((mw_u - edge_u) / max(mw_u * 0.5, 1e-4), 0.0, 1.0)
        mv = np.clip((mw_v - edge_v) / max(mw_v * 0.5, 1e-4), 0.0, 1.0)
        joint_mask = np.maximum(mu, mv) * 0.90
        bev_u = np.clip((edge_u - mw_u) / max(mw_u * 1.4, 1e-4), 0.0, 1.0)
        bev_v = np.clip((edge_v - mw_v) / max(mw_v * 1.4, 1e-4), 0.0, 1.0)
        block_face = np.minimum(bev_u, bev_v)
        bh = _cell_hash(ix, iy % rows, seed + 3)
        tone_mult = 0.94 + bh * 0.12
        height = (1.0 - joint_mask) * (0.0030 + 0.0028 * block_face)
        ao_mult = 1.0 - joint_mask * 0.32
        rough_delta = joint_mask * 0.14

    elif archetype == "lap_siding":
        # Horizontal clapboard courses (~18cm reveal) with wedge slope + crisp undercut shadow
        courses = max(6, int(round(tile_v / 0.18)))
        rv = V * courses
        iy = np.floor(rv).astype(np.int32) % courses
        fv = rv - np.floor(rv)  # 0 at top of board, 1 at bottom overhang lip
        # Sawtooth profile: board tilts outward toward bottom, then drops sharply at lap seam
        lip = np.clip((fv - 0.88) / 0.12, 0.0, 1.0)
        shadow = np.clip((0.14 - fv) / 0.14, 0.0, 1.0)  # shadow cast directly below lip onto next board
        height = fv * 0.011 * (1.0 - lip * 0.92)
        joint_mask = shadow * 0.55
        bh = _cell_hash(np.zeros_like(iy), iy, seed + 5)
        tone_mult = (0.965 + bh * 0.07) * (1.0 - shadow * 0.22)
        ao_mult = 1.0 - shadow * 0.32
        rough_delta = shadow * 0.12

    elif archetype == "board_and_batten":
        # Vertical boards (~22cm pitch) with raised narrow battens (~4.5cm wide)
        bays = max(4, int(round(tile_u / 0.22)))
        ru = U * bays
        ix = np.floor(ru).astype(np.int32) % bays
        fu = ru - np.floor(ru)
        dist = np.abs(fu - 0.5)
        # Batten centered at fu=0.5, half-width 0.10
        batten = np.clip((0.105 - dist) / 0.025, 0.0, 1.0)
        seam_ao = np.exp(-((dist - 0.11) / 0.035) ** 2)
        height = batten * 0.012
        joint_mask = seam_ao * 0.45
        bh = _cell_hash(ix, np.zeros_like(ix), seed + 7)
        tone_mult = (0.96 + bh * 0.08) * (1.0 - seam_ao * 0.18)
        ao_mult = 1.0 - seam_ao * 0.30
        rough_delta = seam_ao * 0.10

    elif archetype == "shingles":
        # Staggered overlapping architectural roof shingles / slates
        courses = max(8, int(round(tile_v / 0.16)))
        tabs = max(4, int(round(tile_u / 0.34)))
        rv = V * courses
        iy = np.floor(rv).astype(np.int32)
        ru = U * tabs + (iy % 2) * 0.5
        ix = np.floor(ru).astype(np.int32) % tabs
        fu = ru - np.floor(ru)
        fv = rv - np.floor(rv)
        # Tab keyway slot + bottom course shadow edge
        keyway = np.clip((0.024 - np.minimum(fu, 1.0 - fu)) / 0.012, 0.0, 1.0)
        shadow = np.clip((0.15 - fv) / 0.15, 0.0, 1.0)
        bh = _cell_hash(ix, iy % courses, seed + 11)
        height = (0.003 + fv * 0.005) * (1.0 - keyway * 0.85)
        joint_mask = np.maximum(keyway * 0.75, shadow * 0.55)
        tone_mult = (0.91 + bh * 0.18) * (1.0 - shadow * 0.24 - keyway * 0.18)
        ao_mult = 1.0 - np.maximum(keyway * 0.35, shadow * 0.30)
        rough_delta = joint_mask * 0.08

    elif archetype == "standing_seam":
        # Architectural vertical standing-seam metal (~0.40m pan width, crisp 2.5cm raised ribs)
        pans = max(3, int(round(tile_u / 0.40)))
        ru = U * pans
        ix = np.floor(ru).astype(np.int32) % pans
        fu = ru - np.floor(ru)
        dist = np.abs(fu - 0.5)
        rib = np.clip((0.032 - dist) / 0.012, 0.0, 1.0)
        crease = np.exp(-((dist - 0.04) / 0.02) ** 2)
        # Very subtle oil-canning wave across the flat pan
        oil_can = 0.0006 * np.sin(fu * math.pi * 2.0) * np.sin(V * math.pi * 4.0)
        height = rib * 0.016 + oil_can
        joint_mask = crease * 0.35
        bh = _cell_hash(ix, np.zeros_like(ix), seed + 13)
        tone_mult = (0.97 + bh * 0.06) * (1.0 - crease * 0.15)
        ao_mult = 1.0 - crease * 0.26
        rough_delta = crease * 0.12 - rib * 0.04

    elif archetype == "corrugated_metal":
        # Fine sinusoidal corrugated steel sheet (~12cm corrugation pitch)
        waves = max(8, int(round(tile_u / 0.12)))
        phase = U * waves * 2.0 * math.pi
        wave = 0.5 * (1.0 + np.sin(phase))
        height = wave * 0.012
        valley = 1.0 - wave
        ao_mult = 1.0 - valley * 0.24
        tone_mult = 0.92 + wave * 0.12
        rough_delta = valley * 0.08

    elif archetype in ("concrete", "concrete_panel"):
        # Scored concrete expansion/control joints (sidewalks, driveways, tilt-up panels)
        step = 1.25 if archetype == "concrete_panel" else 1.5
        nx = max(1, int(round(tile_u / step)))
        ny = max(1, int(round(tile_v / step)))
        fu = (U * nx) % 1.0
        fv = (V * ny) % 1.0
        jw = 0.008
        ju = np.clip((jw - np.minimum(fu, 1.0 - fu)) / (jw * 0.5), 0.0, 1.0)
        jv = np.clip((jw - np.minimum(fv, 1.0 - fv)) / (jw * 0.5), 0.0, 1.0)
        if archetype == "concrete_panel" or joint_rgb is not None:
            joint_mask = np.maximum(ju, jv) * 0.75
            height = (1.0 - joint_mask) * 0.003
            ao_mult = 1.0 - joint_mask * 0.28
            rough_delta = joint_mask * 0.10

    elif archetype == "wood_batten":
        # Vertical slatted wood (e.g. mid-century walnut slats)
        slats = max(8, int(round(tile_u / 0.10)))
        ru = U * slats
        ix = np.floor(ru).astype(np.int32) % slats
        fu = ru - np.floor(ru)
        gap = np.clip((0.12 - np.minimum(fu, 1.0 - fu)) / 0.04, 0.0, 1.0)
        bh = _cell_hash(ix, np.zeros_like(ix), seed + 19)
        height = (1.0 - gap) * 0.008
        joint_mask = gap * 0.85
        tone_mult = (0.93 + bh * 0.14) * (1.0 - gap * 0.35)
        ao_mult = 1.0 - gap * 0.42
        rough_delta = gap * 0.18

    elif archetype == "glass":
        # Very subtle low-frequency architectural glass waviness so reflections bow realistically without moire
        wav = _tileable_fbm(size, base_freq=1, octaves=1, seed=seed + 23)
        height = wav * 0.00018

    elif archetype == "poster":
        # Framed graphic movie poster layout (zero cartoon glow in daylight)
        border_u = np.minimum(U, 1.0 - U)
        border_v = np.minimum(V, 1.0 - V)
        frame = (np.minimum(border_u, border_v) < 0.07).astype(np.float32)
        title_band = ((V > 0.74) & (V < 0.88) & (U > 0.14) & (U < 0.86)).astype(np.float32)
        sun_disc = (((U - 0.5) ** 2 + (V - 0.40) ** 2) < 0.045).astype(np.float32)
        horizon = (V > 0.56).astype(np.float32) * (1.0 - frame)
        tone_mult = 1.0 - frame * 0.45 - horizon * 0.25 + sun_disc * 0.30 - title_band * 0.55
        height = frame * 0.002

    # Gentle vertical weathering / rain-wash variation (kept subtle & micro-scale — NEVER camo noise!)
    if weathering > 0.0 and archetype not in ("glass", "bulb", "sign", "poster"):
        if archetype == "asphalt":
            # Horizontal roof/pavement surfaces: subtle isotropic weathering (no vertical rain streaks or tile blobs)
            meso = _tileable_fbm(size, base_freq=6, octaves=3, seed=seed + 31)
            micro = _tileable_fbm(size, base_freq=24, octaves=3, seed=seed + 47)
            w_factor = 1.0 - weathering * (0.045 * (meso - 0.5) + 0.055 * (micro - 0.5))
            tone_mult = tone_mult * np.clip(w_factor, 0.90, 1.10)
            rough_delta = rough_delta + weathering * (meso - 0.5) * 0.05
        else:
            streaks = _tileable_fbm(size, base_freq=4, octaves=3, seed=seed + 31, stretch=(2.0, 0.5))
            micro = _tileable_fbm(size, base_freq=16, octaves=3, seed=seed + 47)
            w_factor = 1.0 - weathering * (0.09 * (streaks - 0.5) + 0.06 * (micro - 0.5))
            tone_mult = tone_mult * np.clip(w_factor, 0.86, 1.12)
            rough_delta = rough_delta + weathering * (streaks - 0.5) * 0.08

    return joint_mask, tone_mult, height, ao_mult, rough_delta


# ---- smooth manufactured surface bakes (gelcoat, painted_metal, brushed_metal, rubber) ------------------------------

def _bake_smooth_maps(archetype, size, tile_u, tile_v, cal_rgb, rough, metal, weathering, seed):
    """Bake blotch-free PBR maps (base_lin, ao, rough_map, metal_map, normal) for smooth/manufactured archetypes."""
    target = np.array(cal_rgb, dtype=np.float32).reshape(1, 1, 3)
    w = min(max(float(weathering), 0.0), 1.0)

    if archetype == "gelcoat":
        broad = _tileable_fbm(size, base_freq=3, octaves=2, seed=seed + 5) - 0.5
        fine = _tileable_fbm(size, base_freq=22, octaves=2, seed=seed + 13) - 0.5
        pat = 0.65 * broad + 0.35 * fine
        base_lin = target * (1.0 + pat[:, :, None] * (0.018 + 0.025 * w))
        ao = np.clip(1.0 - np.abs(pat) * (0.02 + 0.02 * w), 0.94, 1.0).astype(np.float32)
        rough_map = np.clip(float(rough) + pat * (0.022 + 0.025 * w), 0.08, 0.96).astype(np.float32)
        metal_map = np.full((size, size), float(metal), dtype=np.float32)
        height = (0.5 * broad + 0.5 * fine) * 0.00009

    elif archetype == "painted_metal":
        macro = _tileable_fbm(size, base_freq=3, octaves=2, seed=seed + 7) - 0.5
        pebble = _tileable_fbm(size, base_freq=20, octaves=3, seed=seed + 19) - 0.5
        pat = 0.55 * macro + 0.45 * pebble
        base_lin = target * (1.0 + pat[:, :, None] * (0.028 + 0.045 * w))
        ao = np.clip(1.0 - np.abs(pat) * (0.04 + 0.04 * w), 0.88, 1.0).astype(np.float32)
        rough_map = np.clip(float(rough) + pat * (0.035 + 0.045 * w), 0.12, 0.96).astype(np.float32)
        if metal > 0.01:
            metal_map = np.clip(float(metal) * (1.0 - np.maximum(0.0, -macro) * 0.08 * w), 0.0, 1.0).astype(np.float32)
        else:
            metal_map = np.zeros((size, size), dtype=np.float32)
        height = (0.35 * macro + 0.65 * pebble) * 0.00018

    elif archetype == "brushed_metal":
        streak = _tileable_fbm(size, base_freq=4, octaves=3, seed=seed + 3, stretch=(0.25, 6.0)) - 0.5
        fine = _tileable_fbm(size, base_freq=18, octaves=2, seed=seed + 11, stretch=(0.35, 9.0)) - 0.5
        pat = 0.62 * streak + 0.38 * fine
        base_lin = target * (1.0 + pat[:, :, None] * (0.045 + 0.055 * w))
        ao = np.clip(1.0 - np.abs(pat) * (0.07 + 0.05 * w), 0.84, 1.0).astype(np.float32)
        rough_map = np.clip(float(rough) + pat * (0.055 + 0.050 * w), 0.08, 0.96).astype(np.float32)
        if metal > 0.01:
            metal_map = np.clip(float(metal) * (1.0 - np.abs(pat) * (0.04 + 0.08 * w)), 0.0, 1.0).astype(np.float32)
        else:
            metal_map = np.zeros((size, size), dtype=np.float32)
        height = pat * 0.00016

    else:  # "rubber"
        stipple = _tileable_fbm(size, base_freq=24, octaves=3, seed=seed + 17) - 0.5
        wear = _tileable_fbm(size, base_freq=4, octaves=2, seed=seed + 29) - 0.5
        pat = 0.72 * stipple + 0.28 * wear
        base_lin = target * (1.0 + pat[:, :, None] * (0.045 + 0.050 * w))
        ao = np.clip(1.0 - np.abs(stipple) * 0.08, 0.86, 1.0).astype(np.float32)
        rough_map = np.clip(float(rough) + pat * (0.045 + 0.040 * w), 0.52, 0.98).astype(np.float32)
        metal_map = np.zeros((size, size), dtype=np.float32)
        height = stipple * 0.00024

    base_lin = base_lin * (0.78 + 0.22 * ao[:, :, None])
    if metal < 0.5:
        base_lin = np.clip(base_lin, 0.032, 0.87)
    else:
        base_lin = np.clip(base_lin, 0.015, 0.94)
    normal = _height_to_normal(height, tile_u, tile_v, strength=1.0)
    return base_lin, ao, rough_map, metal_map, normal


def _synthesize_asphalt_cc0(size, tile_u, tile_v, seed):
    """Synthesize a seamless, crack-free CC0 asphalt PBR set from the crack-free band of `asphalt_02`."""
    raw = _load_cc0_set("asphalt", 1024)
    if raw is None:
        return None
    if HERE not in sys.path:
        sys.path.insert(0, HERE)
    import roads as R

    # CC0 asphalt_02 (1024px = 3.0m x 3.0m) has a continuous vertical crack outside x in [205, 585] (1.113m x 3.0m).
    ppm = float(size) / max(0.5 * (float(tile_u) + float(tile_v)), 0.25)
    crop_w = int(round(max(48, min(380, 1.1133 * ppm * 1.10))))
    crop_h = int(round(max(128, min(1024, 3.0 * ppm * 1.10))))
    crop = {}
    for k in ("color", "normal", "ao", "rough"):
        arr = raw.get(k)
        crop[k] = R._downsample_array(arr[:, 205:585], crop_h, crop_w) if arr is not None else None
    if crop["normal"] is not None:
        crop["normal"] /= np.maximum(np.linalg.norm(crop["normal"], axis=-1, keepdims=True), 1e-5)

    patch_px = max(32, min(crop_w - 16, crop_h - 16, size // 4, int(round(crop_w * 0.72))))
    patch_px = max(32, patch_px - (patch_px % 2))
    out = R._synthesize_seamless_cc0(crop, size, size, patch_px=patch_px, seed=seed)
    out["metal"] = None
    return out


# ---- main bake entrypoint --------------------------------------------------------------------------------------------

def _slug(name):
    return re.sub(r"[^a-z0-9]+", "_", name.lower()).strip("_") or "mat"


def bake_material_textures(
    *,
    name,
    archetype,
    rgb,
    rough=0.55,
    metal=0.0,
    joint_rgb=None,
    weathering=0.35,
    emit_rgb=None,
    emit_strength=0.0,
    variant_shift=None,
    size=512,
    tile=None,
):
    """Bake (or fetch from disk cache) glTF-ready PNG textures for a PBR material.

    Returns dict with keys: `basecolor`, `orm`, `normal`, optional `emissive`,
    plus `tile` (metres) and calibrated `rgb`.
    """
    is_glass = archetype in ("glass", "bulb")
    cal_rgb = calibrate_albedo(rgb, metal=metal, is_glass=is_glass, name=name, variant_shift=variant_shift)
    cal_joint = calibrate_albedo(joint_rgb, metal=0.0, is_glass=False, name="") if joint_rgb is not None else None
    tile_u, tile_v = tile if tile is not None else tile_for_archetype(archetype)

    spec = {
        "v": BAKE_VERSION,
        "name": name,
        "arch": archetype,
        "rgb": cal_rgb,
        "rough": round(float(rough), 3),
        "metal": round(float(metal), 3),
        "joint": cal_joint,
        "weathering": round(float(weathering), 3),
        "emit_rgb": [round(float(c), 4) for c in emit_rgb] if (emit_rgb and emit_strength > 0) else None,
        "emit_s": round(float(emit_strength), 3) if emit_strength > 0 else 0.0,
        "tile": [round(float(tile_u), 3), round(float(tile_v), 3)],
        "size": int(size),
        "cc0": ARCHETYPE_TO_CC0.get(archetype),
    }
    digest = hashlib.sha256(json.dumps(spec, sort_keys=True).encode("utf-8")).hexdigest()[:12]
    stem = f"{_slug(name)}_{digest}"
    p_base = os.path.join(BAKED_DIR, f"{stem}_basecolor.png")
    p_orm = os.path.join(BAKED_DIR, f"{stem}_orm.png")
    p_norm = os.path.join(BAKED_DIR, f"{stem}_normal.png")
    p_emit = os.path.join(BAKED_DIR, f"{stem}_emissive.png") if (emit_rgb and emit_strength > 0) else None

    needed = [p_base, p_orm, p_norm] + ([p_emit] if p_emit else [])
    if all(os.path.exists(p) for p in needed):
        return {
            "basecolor": p_base,
            "orm": p_orm,
            "normal": p_norm,
            "emissive": p_emit,
            "tile": (tile_u, tile_v),
            "rgb": cal_rgb,
        }

    seed = int(digest[:8], 16)

    if archetype in SMOOTH_ARCHETYPES:
        base_lin, ao, rough_map, metal_map, normal = _bake_smooth_maps(
            archetype, size, tile_u, tile_v, cal_rgb, rough, metal, weathering, seed
        )
    else:
        if archetype == "asphalt":
            cc0 = _synthesize_asphalt_cc0(size, tile_u, tile_v, seed)
        else:
            cc0 = _load_cc0_set(archetype, size)

        # 1. Start from scanned CC0 albedo (or micro-grain procedural base if scan not used/missing)
        target = np.array(cal_rgb, dtype=np.float32).reshape(1, 1, 3)
        if cc0 is not None and cc0["color"] is not None:
            scan = cc0["color"]
            lum = 0.2126 * scan[:, :, 0] + 0.7152 * scan[:, :, 1] + 0.0722 * scan[:, :, 2]
            mean_lum = float(np.maximum(np.mean(lum), 1e-4))
            # Modulate target reflectance by the scan's natural surface value variation
            detail_strength = 0.75 if archetype in ("brick", "stone", "gravel", "soil", "bark", "wood", "grass", "asphalt") else (
                0.55 if archetype == "ashlar" else 0.45
            )
            val_ratio = 1.0 + (lum / mean_lum - 1.0) * detail_strength
            val_ratio = np.clip(val_ratio, 0.55, 1.45)[:, :, None]
            # Preserve subtle natural chromatic richness from the scan on natural materials
            chroma_keep = 0.35 if archetype in ("brick", "stone", "gravel", "soil", "bark", "wood", "grass") else 0.10
            scan_norm = scan / np.maximum(lum[:, :, None], 1e-4)
            mean_chroma = np.mean(scan_norm, axis=(0, 1), keepdims=True)
            chroma_dev = (scan_norm - mean_chroma) * chroma_keep
            base_lin = target * val_ratio * np.clip(1.0 + chroma_dev, 0.75, 1.25)
        else:
            grain = _tileable_fbm(size, base_freq=8, octaves=3, seed=seed)
            mod = 1.0 + (grain - 0.5) * (0.04 if is_glass else 0.10)
            base_lin = target * mod[:, :, None]

        # 2. Procedural architectural detail overlay
        joint_mask, tone_mult, proc_h, proc_ao, rough_delta = _procedural_overlay(
            archetype, size, tile_u, tile_v, cal_joint, weathering, seed
        )
        base_lin = base_lin * tone_mult[:, :, None]

        if cal_joint is not None and np.any(joint_mask > 1e-4):
            j_arr = np.array(cal_joint, dtype=np.float32).reshape(1, 1, 3)
            jm = joint_mask[:, :, None]
            base_lin = base_lin * (1.0 - jm) + j_arr * jm
        elif np.any(joint_mask > 1e-4):
            # Darken joint/shadow lines naturally when no explicit joint colour was passed
            base_lin = base_lin * (1.0 - joint_mask[:, :, None] * 0.35)

        # 3. AO, Roughness, Metallic (glTF ORM packing)
        if cc0 is not None and cc0["ao"] is not None:
            scan_ao = np.clip(cc0["ao"], 0.25, 1.0)
            ao = np.clip(scan_ao * proc_ao, 0.25, 1.0)
        else:
            ao = np.clip(proc_ao, 0.35, 1.0)

        # Bake a gentle fraction of micro-AO into Base Color so EEVEE matches glTF occlusion nicely,
        # while keeping full AO in ORM R channel for glTF occlusionTexture!
        base_lin = base_lin * (0.72 + 0.28 * ao[:, :, None])

        # Final R4 physical reflectance clamp on every pixel!
        if not is_glass and metal < 0.5:
            base_lin = np.clip(base_lin, 0.032, 0.87)
        else:
            base_lin = np.clip(base_lin, 0.015, 0.94)

        # Roughness: center around caller's target `rough`, modulated by scanned roughness variation + procedural delta
        if cc0 is not None and cc0["rough"] is not None:
            sr = cc0["rough"]
            sr_centered = sr - float(np.mean(sr))
            rough_map = float(rough) + sr_centered * 0.55 + rough_delta
        else:
            rmicro = _tileable_fbm(size, base_freq=10, octaves=3, seed=seed + 59)
            rough_map = float(rough) + (rmicro - 0.5) * (0.04 if is_glass else 0.14) + rough_delta
        r_lo = 0.02 if is_glass else (0.12 if metal >= 0.5 else 0.22)
        rough_map = np.clip(rough_map, r_lo, 0.98)

        # Metallic: target metallic with slight dust/seam attenuation on weathered metals
        if metal > 0.01:
            metal_map = np.full((size, size), float(metal), dtype=np.float32)
            if cc0 is not None and cc0["metal"] is not None and float(np.max(cc0["metal"])) > 0.2:
                # Blend subtle oxidation/rust from scan if scan carries real metallic mask
                metal_map = metal_map * (0.75 + 0.25 * cc0["metal"])
            metal_map = np.clip(metal_map * (1.0 - joint_mask * 0.35), 0.0, 1.0)
        else:
            metal_map = np.zeros((size, size), dtype=np.float32)

        # 4. Normal map: blend scanned OpenGL normal with procedural architectural heightfield normal
        proc_n = _height_to_normal(proc_h, tile_u, tile_v, strength=1.0)
        if cc0 is not None and cc0["normal"] is not None:
            # Soften scanned normal slightly on painted/smooth surfaces so it doesn't overpower geometry
            scan_strength = 0.85 if archetype in ("brick", "stone", "gravel", "bark", "soil", "asphalt", "wood", "shingles") else 0.45
            sn = cc0["normal"].copy()
            sn[:, :, 0] *= scan_strength
            sn[:, :, 1] *= scan_strength
            sn /= np.maximum(np.linalg.norm(sn, axis=-1, keepdims=True), 1e-5)
            normal = _blend_normals_rnm(sn, proc_n)
        else:
            normal = proc_n

    # 5. Write exact PNGs
    base_u8 = np.clip(np.round(_linear_to_srgb(base_lin) * 255.0), 0, 255).astype(np.uint8)
    orm_u8 = np.clip(np.round(np.stack([ao, rough_map, metal_map], axis=-1) * 255.0), 0, 255).astype(np.uint8)
    norm_u8 = np.clip(np.round((normal * 0.5 + 0.5) * 255.0), 0, 255).astype(np.uint8)

    _write_png_rgb(p_base, base_u8)
    _write_png_rgb(p_orm, orm_u8)
    _write_png_rgb(p_norm, norm_u8)

    if p_emit:
        # Baked emissive texture for active signs / lamps (subtle backlit variation, no flat neon washout)
        er = np.array(emit_rgb, dtype=np.float32).reshape(1, 1, 3)
        u = (np.arange(size, dtype=np.float32) + 0.5) / size
        v = (np.arange(size, dtype=np.float32) + 0.5) / size
        U, V = np.meshgrid(u, v)
        tube = 0.86 + 0.14 * np.sin(V * math.pi) * np.sin(U * math.pi)
        noise = _tileable_fbm(size, base_freq=6, octaves=2, seed=seed + 71)
        emit_lin = np.clip(er * (tube * (0.94 + 0.12 * noise))[:, :, None], 0.0, 1.0)
        emit_u8 = np.clip(np.round(_linear_to_srgb(emit_lin) * 255.0), 0, 255).astype(np.uint8)
        _write_png_rgb(p_emit, emit_u8)

    return {
        "basecolor": p_base,
        "orm": p_orm,
        "normal": p_norm,
        "emissive": p_emit,
        "tile": (tile_u, tile_v),
        "rgb": cal_rgb,
    }


def embed_gltf_material_variants(glb_path, variant_names, material_map):
    """Optional post-export helper: attach `KHR_materials_variants` JSON extension to an exported GLB.

    `variant_names`: list of variant names, e.g. ["Default", "Aged", "Warm"].
    `material_map`: dict mapping base material name -> list of variant material names (matching `variant_names`).
    Every referenced variant material must already exist in the GLB (e.g. via `export_unused_materials` or slots).
    """
    with open(glb_path, "rb") as f:
        data = f.read()
    magic, version, _length = struct.unpack("<III", data[:12])
    if magic != 0x46546C67:
        raise ValueError(f"{glb_path}: not a GLB file")
    j_len, j_type = struct.unpack("<II", data[12:20])
    assert j_type == 0x4E4F534A
    gltf = json.loads(data[20:20 + j_len].decode("utf-8"))
    rest = data[20 + j_len:]

    mat_index = {m.get("name"): i for i, m in enumerate(gltf.get("materials", []))}
    used = set(gltf.get("extensionsUsed", []))
    used.add("KHR_materials_variants")
    gltf["extensionsUsed"] = sorted(used)
    gltf.setdefault("extensions", {})["KHR_materials_variants"] = {
        "variants": [{"name": vn} for vn in variant_names]
    }
    for mesh in gltf.get("meshes", []):
        for prim in mesh.get("primitives", []):
            mi = prim.get("material")
            if mi is None:
                continue
            mname = gltf["materials"][mi].get("name")
            v_mats = material_map.get(mname)
            if not v_mats:
                continue
            mappings = []
            for vi, vmat_name in enumerate(v_mats):
                if vmat_name in mat_index:
                    mappings.append({"material": mat_index[vmat_name], "variants": [vi]})
            if mappings:
                prim.setdefault("extensions", {})["KHR_materials_variants"] = {"mappings": mappings}

    j_bytes = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    pad = (4 - (len(j_bytes) % 4)) % 4
    j_bytes += b" " * pad
    total_len = 12 + 8 + len(j_bytes) + len(rest)
    out = struct.pack("<III", magic, version, total_len) + struct.pack("<II", len(j_bytes), j_type) + j_bytes + rest
    with open(glb_path, "wb") as f:
        f.write(out)
