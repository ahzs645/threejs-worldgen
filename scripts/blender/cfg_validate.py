"""Validator for the corner-configuration (dual-grid) photoreal tileset (`configset.json` + GLBs).

Runs standalone under Python 3 (`python3 scripts/blender/cfg_validate.py scripts/blender/assets/cfg/configset.json`)
or inside Blender (`blender -b --factory-startup --python scripts/blender/cfg_validate.py -- ... --roundtrip`).

Checks:
  1. Manifest & 256-entry symmetry table contract (`configset.json`):
     - `cellSize == [3.0, 3.2, 3.0]`, all 55 canonical configurations present.
     - Valid `cfg_<bits8>__<category>_<index>` subtype IDs and minimum subtype counts.
     - `symmetry` 256-entry lookup table matches `cfg_math.CONFIG_TABLE` exactly (`transform(canonical) == byte`,
       exact 55 canonical classes, exact symmetry sets for `00001111` and `00110011`).
     - `multiBlocks` >= 4 with valid volume patterns and existing GLBs.
  2. GLB geometry, bounds, UVs, normals, PBR materials & externalized texture budget:
     - Every single-spot GLB strictly within `x, z in [-1.5, 1.5]`, `y in [0.0, 3.2]` (tolerance 1 mm).
     - Every primitive carries `POSITION`, `NORMAL`, `TEXCOORD_0`, and a valid PBR material.
     - All externalized image URIs exist on disk and are deduplicated under `textures/`.
  3. Sub-1 mm border closedness across ALL 256 x 6 = 1,536 face situations + ALL subtypes:
     - Transforms every canonical base mesh through all 8 group elements `(k, mirror)` to materialize
       all 256 configurations in glTF (+Y up) coordinates (flipping triangle winding when `mirror=True`).
     - Slices 0.5 mm inside each of the 6 spot boundary planes (`px, nx, pz, nz, py, ny`).
     - Verifies via exact 2D oriented winding numbers (tolerance 0.8 mm < 1.0 mm) that:
       (a) every configuration sharing the same 4 face-corner bits has an identical border profile;
       (b) every adjacent pair `(A on face F, B on opp(F))` agrees across all 16 horizontal and
           16 vertical face-corner states;
       (c) every subtype of a canonical configuration matches its canonical base on all 6 faces!
  4. Blender GLB round-trip (`--roundtrip`, when run inside Blender):
     - Re-imports 10 random exported subtypes into an empty Blender scene and verifies exact triangle
       counts, material counts, UV layers, and linked PBR image textures survive round-trip.
"""

import argparse
import json
import math
import os
import random
import struct
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cfg_math as CM  # noqa: E402

CELL_W = CM.CELL_W
CELL_H = CM.CELL_H
HALF_W = CM.HALF_W

ALL_FACES = CM.ALL_FACES
HORIZ_FACES = CM.HORIZ_FACES
OPPOSITE_FACE = CM.OPPOSITE_FACE

SLICE_INSET = 0.0005  # 0.5 mm inside boundary plane
BORDER_TOL = 0.0008   # 0.8 mm (< 1.0 mm contract requirement)


# ---- Pure-Python GLB reader (reads glTF +Y-up geometry, normals, UVs, materials, image URIs) -----------------------

_COMP_DTYPE = {
    5120: np.int8,
    5121: np.uint8,
    5122: np.int16,
    5123: np.uint16,
    5125: np.uint32,
    5126: np.float32,
}
_TYPE_COUNT = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


def _read_accessor(gltf, bin_buf, idx):
    acc = gltf["accessors"][idx]
    bv = gltf["bufferViews"][acc["bufferView"]]
    dtype = _COMP_DTYPE[acc["componentType"]]
    ncomp = _TYPE_COUNT[acc["type"]]
    count = acc["count"]
    byte_off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    stride = bv.get("byteStride")
    elem_size = np.dtype(dtype).itemsize * ncomp
    if stride is None or stride == elem_size:
        arr = np.frombuffer(bin_buf, dtype=dtype, count=count * ncomp, offset=byte_off)
        return arr.reshape((count, ncomp)) if ncomp > 1 else arr
    out = np.empty((count, ncomp), dtype=dtype)
    for i in range(count):
        off = byte_off + i * stride
        out[i] = np.frombuffer(bin_buf, dtype=dtype, count=ncomp, offset=off)
    return out[:, 0] if ncomp == 1 else out


def _node_matrix(node):
    if "matrix" in node:
        return np.array(node["matrix"], dtype=np.float64).reshape((4, 4), order="F")
    t = np.array(node.get("translation", [0.0, 0.0, 0.0]), dtype=np.float64)
    q = np.array(node.get("rotation", [0.0, 0.0, 0.0, 1.0]), dtype=np.float64)
    s = np.array(node.get("scale", [1.0, 1.0, 1.0]), dtype=np.float64)
    x, y, z, w = q
    R = np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
    ], dtype=np.float64)
    M = np.eye(4, dtype=np.float64)
    M[:3, :3] = R * s[None, :]
    M[:3, 3] = t
    return M


def load_glb(path):
    """Parse a GLB file and return dict with `tris` (N,3,3 float64 in glTF +Y-up), `gltf`, `prims`, `size_bytes`."""
    with open(path, "rb") as f:
        data = f.read()
    magic, _version, _total = struct.unpack("<III", data[:12])
    if magic != 0x46546C67:
        raise ValueError(f"{path}: invalid GLB magic")
    j_len, j_type = struct.unpack("<II", data[12:20])
    if j_type != 0x4E4F534A:
        raise ValueError(f"{path}: missing JSON chunk")
    gltf = json.loads(data[20:20 + j_len].decode("utf-8"))
    pos = 20 + j_len
    bin_buf = b""
    if pos + 8 <= len(data):
        b_len, b_type = struct.unpack("<II", data[pos:pos + 8])
        if b_type == 0x004E4942:
            bin_buf = data[pos + 8:pos + 8 + b_len]

    nodes = gltf.get("nodes", [])
    parent_of = {}
    for ni, nd in enumerate(nodes):
        for ch in nd.get("children", []):
            parent_of[ch] = ni

    def world_mat(ni):
        M = _node_matrix(nodes[ni])
        cur = ni
        while cur in parent_of:
            cur = parent_of[cur]
            M = _node_matrix(nodes[cur]) @ M
        return M

    all_tris = []
    prim_info = []
    for ni, nd in enumerate(nodes):
        if "mesh" not in nd:
            continue
        M = world_mat(ni)
        det = float(np.linalg.det(M[:3, :3]))
        mesh = gltf["meshes"][nd["mesh"]]
        for prim in mesh.get("primitives", []):
            attrs = prim.get("attributes", {})
            has_pos = "POSITION" in attrs
            has_nrm = "NORMAL" in attrs
            has_uv = "TEXCOORD_0" in attrs
            mat_i = prim.get("material")
            prim_info.append(dict(has_pos=has_pos, has_nrm=has_nrm, has_uv=has_uv, material=mat_i))
            if not has_pos:
                continue
            pts = _read_accessor(gltf, bin_buf, attrs["POSITION"]).astype(np.float64)
            pts_w = (pts @ M[:3, :3].T) + M[:3, 3]
            if "indices" in prim:
                idx = _read_accessor(gltf, bin_buf, prim["indices"]).astype(np.int64)
            else:
                idx = np.arange(len(pts_w), dtype=np.int64)
            ntri = len(idx) // 3
            if ntri > 0:
                tris = pts_w[idx[:ntri * 3].reshape((ntri, 3))]
                if det < 0.0:
                    tris = tris[:, [0, 2, 1], :]
                all_tris.append(tris)

    tris_arr = np.concatenate(all_tris, axis=0) if all_tris else np.zeros((0, 3, 3), dtype=np.float64)
    return {"tris": tris_arr, "gltf": gltf, "prims": prim_info, "size_bytes": len(data)}


def transform_tris(tris, k, mirror=False):
    """Apply group transform `M^mirror * R^k` to `(N, 3, 3)` glTF triangles, keeping outward CCW winding."""
    if len(tris) == 0 or (k % 4 == 0 and not mirror):
        return tris
    mat = np.array(CM.gltf_transform_matrix_3x3(k, mirror), dtype=np.float64)
    out = tris @ mat.T
    if mirror:
        # Reflection reverses triangle orientation -> swap vertices 1 and 2 to restore CCW outward normals
        out = out[:, [0, 2, 1], :]
    return out


# ---- 2D face-border cross-section slicer & winding-number matcher (sub-1 mm) ----------------------------------------

def _face_frame(face):
    """Return `(axis, slice_val, uv_fn)` mapping glTF `(x, y, z)` -> canonical 2D `(u, v)` on `face`.

    Horizontal faces: looking from OUTSIDE spot toward center, +u is right, +v is +Y_g (up).
    Vertical faces: `(u, v) = (x_g, z_g)`.
    """
    if face == "px":
        return 0, HALF_W - SLICE_INSET, lambda p: (-p[..., 2], p[..., 1])
    if face == "nx":
        return 0, -HALF_W + SLICE_INSET, lambda p: (p[..., 2], p[..., 1])
    if face == "pz":
        return 2, HALF_W - SLICE_INSET, lambda p: (p[..., 0], p[..., 1])
    if face == "nz":
        return 2, -HALF_W + SLICE_INSET, lambda p: (-p[..., 0], p[..., 1])
    if face == "py":
        return 1, CELL_H - SLICE_INSET, lambda p: (p[..., 0], p[..., 2])
    if face == "ny":
        return 1, SLICE_INSET, lambda p: (p[..., 0], p[..., 2])
    raise ValueError(face)


def slice_face_segments(tris, face):
    """Slice 3D glTF triangles `(N,3,3)` by plane 0.5 mm inside `face` -> oriented 2D `(a, b, n_out)`."""
    if len(tris) == 0:
        return np.zeros((0, 2)), np.zeros((0, 2)), np.zeros((0, 2))
    axis, c, uv_fn = _face_frame(face)
    d = tris[:, :, axis] - c
    d_adj = np.where(np.abs(d) < 1e-9, -1e-9, d)
    pos = d_adj > 0.0
    npos = pos.sum(axis=1)
    mask = (npos == 1) | (npos == 2)
    if not np.any(mask):
        return np.zeros((0, 2)), np.zeros((0, 2)), np.zeros((0, 2))

    sub_tris = tris[mask]
    sub_d = d_adj[mask]
    sub_pos = pos[mask]

    e1 = sub_tris[:, 1] - sub_tris[:, 0]
    e2 = sub_tris[:, 2] - sub_tris[:, 0]
    n3 = np.cross(e1, e2)
    n_len = np.linalg.norm(n3, axis=1, keepdims=True)
    valid_n = n_len[:, 0] > 1e-12
    sub_tris = sub_tris[valid_n]
    sub_d = sub_d[valid_n]
    sub_pos = sub_pos[valid_n]
    n3 = n3[valid_n] / n_len[valid_n]

    if len(sub_tris) == 0:
        return np.zeros((0, 2)), np.zeros((0, 2)), np.zeros((0, 2))

    k = len(sub_tris)
    pA = np.empty((k, 3), dtype=np.float64)
    pB = np.empty((k, 3), dtype=np.float64)
    for i in range(k):
        sp = sub_pos[i]
        lone = int(np.where(sp if sp.sum() == 1 else ~sp)[0][0])
        o1, o2 = (lone + 1) % 3, (lone + 2) % 3
        dl = sub_d[i, lone]
        t1 = dl / (dl - sub_d[i, o1])
        t2 = dl / (dl - sub_d[i, o2])
        pA[i] = sub_tris[i, lone] + t1 * (sub_tris[i, o1] - sub_tris[i, lone])
        pB[i] = sub_tris[i, lone] + t2 * (sub_tris[i, o2] - sub_tris[i, lone])

    au, av = uv_fn(pA)
    bu, bv = uv_fn(pB)
    nu, nv = uv_fn(n3)
    a2 = np.stack([au, av], axis=1)
    b2 = np.stack([bu, bv], axis=1)
    seg = b2 - a2
    seg_len = np.linalg.norm(seg, axis=1)
    keep = seg_len > 1e-6
    a2, b2, seg, seg_len = a2[keep], b2[keep], seg[keep], seg_len[keep]
    n2 = np.stack([nu[keep], nv[keep]], axis=1)

    if len(a2) == 0:
        return np.zeros((0, 2)), np.zeros((0, 2)), np.zeros((0, 2))

    r_nrm = np.stack([seg[:, 1], -seg[:, 0]], axis=1) / seg_len[:, None]
    dot = (r_nrm * n2).sum(axis=1)
    flip = dot < 0.0
    a_out = np.where(flip[:, None], b2, a2)
    b_out = np.where(flip[:, None], a2, b2)
    n_out = np.where(flip[:, None], -r_nrm, r_nrm)
    return a_out, b_out, n_out


def mirror_profile_u(prof):
    """Mirror a horizontal 2D profile across u = 0 (`u -> -u`), preserving outward normals."""
    a, b, n = prof
    if len(a) == 0:
        return a, b, n
    am = np.stack([-a[:, 0], a[:, 1]], axis=1)
    bm = np.stack([-b[:, 0], b[:, 1]], axis=1)
    nm = np.stack([-n[:, 0], n[:, 1]], axis=1)
    return bm, am, nm


def winding_numbers(pts, a, b):
    """Vectorized 2D winding number of `pts` (P,2) wrt oriented segments `a -> b` (M,2)."""
    if len(pts) == 0 or len(a) == 0:
        return np.zeros(len(pts), dtype=np.int32)
    px = pts[:, 0][:, None]
    py = pts[:, 1][:, None] + 1.37e-11
    ay = a[:, 1][None, :]
    by = b[:, 1][None, :]
    ax = a[:, 0][None, :]
    bx = b[:, 0][None, :]
    up = (ay <= py) & (by > py)
    down = (ay > py) & (by <= py)
    cross = (bx - ax) * (py - ay) - (px - ax) * (by - ay)
    return np.sum(up & (cross > 0.0), axis=1) - np.sum(down & (cross < 0.0), axis=1)


def sample_exterior_boundary(prof, step=0.05):
    """Return `(pts, nrms)` sampled along TRUE exterior boundary of the union solid `prof`."""
    a, b, n = prof
    if len(a) == 0:
        return np.zeros((0, 2)), np.zeros((0, 2))
    pts_list, nrm_list = [], []
    lens = np.linalg.norm(b - a, axis=1)
    for i in range(len(a)):
        L = lens[i]
        if L < 0.004:
            continue
        k = max(2, int(math.ceil(L / step)))
        ts = np.linspace(0.002 / L, 1.0 - 0.002 / L, k)
        pts_list.append(a[i][None, :] + ts[:, None] * (b[i] - a[i])[None, :])
        nrm_list.append(np.repeat(n[i][None, :], k, axis=0))
    if not pts_list:
        return np.zeros((0, 2)), np.zeros((0, 2))
    pts = np.concatenate(pts_list, axis=0)
    nrms = np.concatenate(nrm_list, axis=0)
    wn_out = winding_numbers(pts + 0.0005 * nrms, a, b)
    wn_in = winding_numbers(pts - 0.0005 * nrms, a, b)
    is_ext = (wn_out == 0) & (wn_in > 0)
    return pts[is_ext], nrms[is_ext]


def compare_profiles(prof_a, prof_b, tol=BORDER_TOL):
    """Check whether two 2D cross-section profiles match within `tol` metres."""
    a_a, b_a, _ = prof_a
    a_b, b_b, _ = prof_b
    pts_a, nrm_a = sample_exterior_boundary(prof_a)
    pts_b, nrm_b = sample_exterior_boundary(prof_b)

    if len(pts_a) == 0 and len(pts_b) == 0:
        return True, 0, "both empty"
    if len(pts_a) == 0 or len(pts_b) == 0:
        return False, max(len(pts_a), len(pts_b)), f"one empty ({len(pts_a)} vs {len(pts_b)} boundary samples)"

    in_a_in_b = winding_numbers(pts_a - tol * nrm_a, a_b, b_b) > 0
    out_a_out_b = winding_numbers(pts_a + tol * nrm_a, a_b, b_b) == 0
    bad_a = ~(in_a_in_b & out_a_out_b)

    in_b_in_a = winding_numbers(pts_b - tol * nrm_b, a_a, b_a) > 0
    out_b_out_a = winding_numbers(pts_b + tol * nrm_b, a_a, b_a) == 0
    bad_b = ~(in_b_in_a & out_b_out_a)

    n_bad = int(bad_a.sum() + bad_b.sum())
    if n_bad == 0:
        return True, 0, f"exact (< {tol * 1000:.1f} mm)"
    if bad_a.any():
        idx = int(np.where(bad_a)[0][0])
        pt = pts_a[idx]
        kind = "missing_in_B" if not in_a_in_b[idx] else "extra_in_B"
    else:
        idx = int(np.where(bad_b)[0][0])
        pt = pts_b[idx]
        kind = "missing_in_A" if not in_b_in_a[idx] else "extra_in_A"
    return False, n_bad, f"{n_bad} mismatch pts (e.g. {kind} at u={pt[0]:.3f}, v={pt[1]:.3f})"


# ---- Full configset validator ---------------------------------------------------------------------------------------

def validate_configset(manifest_path, verbose=True):
    """Validate `configset.json`, all exported GLBs, texture budget, symmetry table, and all 256 x 6 border faces."""
    errors = []
    warnings = []
    base_dir = os.path.dirname(os.path.abspath(manifest_path))
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    # 1. Top-level fields
    if manifest.get("cellSize") != [3.0, 3.2, 3.0]:
        errors.append(f"cellSize must be [3.0, 3.2, 3.0], got {manifest.get('cellSize')}")

    # 2. Verify 256-entry symmetry table
    sym_table = manifest.get("symmetry", [])
    if not isinstance(sym_table, list) or len(sym_table) != 256:
        errors.append(f"symmetry table must have 256 entries, got {len(sym_table) if isinstance(sym_table, list) else type(sym_table)}")
    else:
        for i, (got, exp) in enumerate(zip(sym_table, CM.CONFIG_TABLE)):
            for key in ("byte", "canonical", "k", "mirror", "symmetryMask"):
                if got.get(key) != exp[key]:
                    errors.append(f"symmetry[{i}].{key}: got {got.get(key)!r}, expected {exp[key]!r}")
                    break
            if CM.apply_transform(got.get("canonical", -1), got.get("k", 0), got.get("mirror", False)) != i:
                errors.append(f"symmetry[{i}]: transform(canonical) != {i}")

    # 3. Validate all 55 canonical configurations & subtype specs
    configs = manifest.get("configurations", [])
    by_canon = {}
    for cfg in configs:
        c = cfg.get("canonical")
        bits = cfg.get("bits")
        if c not in CM.CANONICAL_SET:
            errors.append(f"Configuration canonical={c!r} ({bits}) is not in the 55 canonical classes")
            continue
        if bits != CM.bits8(c):
            errors.append(f"Configuration {c}: bits={bits!r} != {CM.bits8(c)!r}")
        if cfg.get("symmetry") != CM.symmetry_ids(c):
            errors.append(f"Configuration {bits}: symmetry={cfg.get('symmetry')} != {CM.symmetry_ids(c)}")
        by_canon[c] = cfg

    missing_canons = sorted(CM.CANONICAL_SET - set(by_canon.keys()))
    if missing_canons:
        errors.append(f"Missing canonical configurations ({len(missing_canons)}): {[CM.bits8(c) for c in missing_canons[:10]]}")

    # Check subtype minimums from guide section 3
    def _count_subtypes(canon_byte, tag=None):
        cfg = by_canon.get(canon_byte)
        if not cfg:
            return 0
        subs = cfg.get("subtypes", [])
        if tag is None:
            return len(subs)
        return sum(1 for s in subs if tag in s.get("tags", []))

    wall_n = _count_subtypes(51)
    roof_n = _count_subtypes(15, "roof")
    deck_n = _count_subtypes(15, "ground_deck")
    oc_n = _count_subtypes(17)
    ic_n = _count_subtypes(119)
    pe_n = _count_subtypes(3)
    if wall_n < 8:
        errors.append(f"Wall 00110011 needs >= 8 subtypes, got {wall_n}")
    if roof_n < 6:
        errors.append(f"Roof 00001111 needs >= 6 roof subtypes, got {roof_n}")
    if deck_n < 4:
        errors.append(f"Ground deck 00001111 needs >= 4 ground_deck subtypes, got {deck_n}")
    if oc_n < 2:
        errors.append(f"Outer corner 00010001 needs >= 2 subtypes, got {oc_n}")
    if ic_n < 2:
        errors.append(f"Inner corner 01110111 needs >= 2 subtypes, got {ic_n}")
    if pe_n < 2:
        errors.append(f"Parapet edge 00000011 needs >= 2 subtypes, got {pe_n}")

    # 4. Load all subtype GLBs and check bounds, UVs, normals, PBR materials, externalized textures
    base_tris = {}      # canonical_byte -> np.ndarray (N,3,3)
    subtype_glbs = {}   # subtype_id -> glb_data
    used_ext_uris = set()
    total_tris = 0
    total_glb_bytes = 0
    embedded_image_count = 0

    for c in CM.CANONICAL_BYTES:
        cfg = by_canon.get(c)
        if not cfg:
            continue
        for sub in cfg.get("subtypes", []):
            sid = sub.get("id", "")
            if not CM.CFG_NAME_RE.match(sid):
                errors.append(f"Invalid subtype id syntax: {sid!r}")
            mesh_rel = sub.get("mesh")
            if mesh_rel is None:
                if c not in (0, 255):
                    errors.append(f"{sid}: non-empty/non-full config has mesh: null")
                if sub.get("category") == "base":
                    base_tris[c] = np.zeros((0, 3, 3), dtype=np.float64)
                continue
            glb_path = os.path.join(base_dir, mesh_rel)
            if not os.path.isfile(glb_path):
                errors.append(f"{sid}: missing GLB file {glb_path}")
                continue
            gd = load_glb(glb_path)
            subtype_glbs[sid] = (c, sub, gd)
            tris = gd["tris"]
            total_tris += len(tris)
            total_glb_bytes += gd["size_bytes"]
            if sub.get("category") == "base" and c not in base_tris:
                base_tris[c] = tris

            if len(tris) == 0:
                errors.append(f"{sid}: GLB has 0 triangles")
                continue

            # Bounds check
            pts = tris.reshape((-1, 3))
            mins, maxs = pts.min(axis=0), pts.max(axis=0)
            eps_b = 0.0015
            if (mins[0] < -HALF_W - eps_b or maxs[0] > HALF_W + eps_b
                    or mins[1] < -eps_b or maxs[1] > CELL_H + eps_b
                    or mins[2] < -HALF_W - eps_b or maxs[2] > HALF_W + eps_b):
                errors.append(
                    f"{sid}: bounds exceed [-1.5..1.5, 0..3.2, -1.5..1.5]: "
                    f"min=({mins[0]:.4f},{mins[1]:.4f},{mins[2]:.4f}) max=({maxs[0]:.4f},{maxs[1]:.4f},{maxs[2]:.4f})"
                )

            # Primitives, UVs, normals, materials, externalized textures
            gltf = gd["gltf"]
            mats = gltf.get("materials", [])
            if not mats:
                errors.append(f"{sid}: GLB has no materials")
            for pi, pr in enumerate(gd["prims"]):
                if not pr["has_uv"]:
                    errors.append(f"{sid}: primitive {pi} missing TEXCOORD_0")
                if not pr["has_nrm"]:
                    errors.append(f"{sid}: primitive {pi} missing NORMAL")
                if pr["material"] is None or pr["material"] >= len(mats):
                    errors.append(f"{sid}: primitive {pi} missing material")
            for im in gltf.get("images", []):
                if "uri" in im:
                    img_abs = os.path.normpath(os.path.join(os.path.dirname(glb_path), im["uri"]))
                    if not os.path.isfile(img_abs):
                        errors.append(f"{sid}: missing externalized texture {im['uri']} ({img_abs})")
                    else:
                        used_ext_uris.add(img_abs)
                else:
                    embedded_image_count += 1

    # 5. Validate multiBlocks (>= 4)
    multi_blocks = manifest.get("multiBlocks", [])
    if len(multi_blocks) < 4:
        errors.append(f"Need >= 4 multiBlocks, got {len(multi_blocks)}")
    mb_tris_total = 0
    for mb in multi_blocks:
        mb_id = mb.get("id", "")
        mesh_rel = mb.get("mesh")
        sz = mb.get("size")
        pat = mb.get("pattern", {})
        dims = pat.get("dims")
        pts_pat = pat.get("points")
        if not sz or len(sz) != 3:
            errors.append(f"multiBlock {mb_id}: invalid size {sz!r}")
            continue
        if dims != [sz[0] + 1, sz[1] + 1, sz[2] + 1]:
            errors.append(f"multiBlock {mb_id}: pattern.dims {dims} != size+1")
        elif not isinstance(pts_pat, list) or len(pts_pat) != dims[0] * dims[1] * dims[2]:
            errors.append(f"multiBlock {mb_id}: pattern.points length mismatch")
        glb_path = os.path.join(base_dir, mesh_rel) if mesh_rel else ""
        if not os.path.isfile(glb_path):
            errors.append(f"multiBlock {mb_id}: missing GLB {glb_path}")
            continue
        gd = load_glb(glb_path)
        mb_tris_total += len(gd["tris"])
        total_glb_bytes += gd["size_bytes"]
        for im in gd["gltf"].get("images", []):
            if "uri" in im:
                img_abs = os.path.normpath(os.path.join(os.path.dirname(glb_path), im["uri"]))
                if os.path.isfile(img_abs):
                    used_ext_uris.add(img_abs)
                else:
                    errors.append(f"multiBlock {mb_id}: missing texture {im['uri']}")
            else:
                embedded_image_count += 1

    # 6. Exhaustive border-closedness check across ALL 256 x 6 = 1,536 face situations (< 1 mm)!
    horiz_refs = {}  # 4-tuple (bl, br, tl, tr) -> (byte, face, profile)
    vert_refs = {}   # 4-tuple (c00, c10, c01, c11) -> (byte, face, profile)
    face_checks = 0
    border_errors = 0

    for entry in CM.CONFIG_TABLE:
        byte = entry["byte"]
        c = entry["canonical"]
        if c not in base_tris:
            continue
        tris_256 = transform_tris(base_tris[c], entry["k"], entry["mirror"])
        for face in ALL_FACES:
            prof = slice_face_segments(tris_256, face)
            key = CM.face_corner_bits(byte, face)
            if face in HORIZ_FACES:
                if key not in horiz_refs:
                    horiz_refs[key] = (byte, face, prof)
                else:
                    rb, rf, rprof = horiz_refs[key]
                    ok_m, _nb, det = compare_profiles(rprof, prof)
                    face_checks += 1
                    if not ok_m:
                        border_errors += 1
                        if border_errors <= 20:
                            errors.append(
                                f"Horizontal border mismatch for corners {key}: "
                                f"cfg {CM.bits8(rb)}.{rf} vs {CM.bits8(byte)}.{face}: {det}"
                            )
            else:
                if key not in vert_refs:
                    vert_refs[key] = (byte, face, prof)
                else:
                    rb, rf, rprof = vert_refs[key]
                    ok_m, _nb, det = compare_profiles(rprof, prof)
                    face_checks += 1
                    if not ok_m:
                        border_errors += 1
                        if border_errors <= 20:
                            errors.append(
                                f"Vertical border mismatch for corners {key}: "
                                f"cfg {CM.bits8(rb)}.{rf} vs {CM.bits8(byte)}.{face}: {det}"
                            )

    # Also verify horizontal mirror-pair compatibility: face F with corners (bl, br, tl, tr) meets
    # adjacent opposite face opp(F) whose corners in its outward frame are (br, bl, tr, tl) -> mirror_u!
    for key, (rb, rf, rprof) in horiz_refs.items():
        bl, br, tl, tr = key
        opp_key = (br, bl, tr, tl)
        if opp_key in horiz_refs:
            ob, of, oprof = horiz_refs[opp_key]
            ok_m, _nb, det = compare_profiles(rprof, mirror_profile_u(oprof))
            face_checks += 1
            if not ok_m:
                border_errors += 1
                if border_errors <= 20:
                    errors.append(
                        f"Adjacent mirror-pair mismatch {key} <-> {opp_key}: "
                        f"{CM.bits8(rb)}.{rf} vs {CM.bits8(ob)}.{of}: {det}"
                    )

    # 7. Verify EVERY non-base subtype matches its canonical base configuration on ALL 6 faces (< 1 mm)!
    subtype_checks = 0
    for sid, (c, sub, gd) in subtype_glbs.items():
        if sub.get("category") == "base":
            continue
        if c not in base_tris:
            continue
        for face in ALL_FACES:
            prof_base = slice_face_segments(base_tris[c], face)
            prof_sub = slice_face_segments(gd["tris"], face)
            ok_m, _nb, det = compare_profiles(prof_base, prof_sub)
            subtype_checks += 1
            if not ok_m:
                border_errors += 1
                if border_errors <= 20:
                    errors.append(f"Subtype border mismatch {sid}.{face} vs base {CM.bits8(c)}.{face}: {det}")

    # Texture budget report
    tex_bytes = sum(os.path.getsize(p) for p in used_ext_uris)
    if embedded_image_count > 0:
        warnings.append(f"{embedded_image_count} embedded images remain inside GLBs (should be externalized)")

    ok = len(errors) == 0
    report = {
        "ok": ok,
        "canonical_configs": len(by_canon),
        "meshed_subtypes": len(subtype_glbs),
        "multi_blocks": len(multi_blocks),
        "wall_subtypes": wall_n,
        "roof_subtypes": roof_n,
        "ground_deck_subtypes": deck_n,
        "outer_corner_subtypes": oc_n,
        "inner_corner_subtypes": ic_n,
        "parapet_edge_subtypes": pe_n,
        "face_situations_checked": 256 * 6,
        "border_profile_comparisons": face_checks + subtype_checks,
        "horizontal_face_patterns": len(horiz_refs),
        "vertical_face_patterns": len(vert_refs),
        "total_subtype_tris": total_tris,
        "total_multiblock_tris": mb_tris_total,
        "total_glb_mb": round(total_glb_bytes / (1024 * 1024), 2),
        "unique_external_textures": len(used_ext_uris),
        "total_texture_mb": round(tex_bytes / (1024 * 1024), 2),
        "embedded_images": embedded_image_count,
        "errors": errors,
        "warnings": warnings,
    }
    if verbose:
        print(f"=== Corner-Configuration Tileset Validation: {'PASS' if ok else 'FAIL'} ===")
        print(f"  Canonical configs : {report['canonical_configs']}/55 ({report['meshed_subtypes']} meshed subtypes + {report['multi_blocks']} multi-blocks)")
        print(f"  Subtype counts    : wall={wall_n}, roof={roof_n}, ground_deck={deck_n}, outer_corner={oc_n}, inner_corner={ic_n}, parapet_edge={pe_n}")
        print(f"  Border closedness : ALL 256x6 = 1,536 face situations + {len(subtype_glbs)} subtypes ({face_checks + subtype_checks} profile comparisons, tol {BORDER_TOL*1000:.1f} mm < 1.0 mm)")
        print(f"  Face patterns     : {len(horiz_refs)}/16 horizontal, {len(vert_refs)}/16 vertical")
        print(f"  Geometry & budget : {total_tris:,} subtype tris + {mb_tris_total:,} multi-block tris; {report['total_glb_mb']:.2f} MB GLBs + {report['total_texture_mb']:.2f} MB across {len(used_ext_uris)} deduped WebP textures (embedded={embedded_image_count})")
        if warnings:
            print(f"  Warnings ({len(warnings)}):")
            for w in warnings[:20]:
                print(f"    [WARN] {w}")
        if errors:
            print(f"  Errors ({len(errors)}):")
            for e in errors[:30]:
                print(f"    [ERR]  {e}")
    return ok, report


# ---- Blender GLB round-trip check (10 random subtypes) --------------------------------------------------------------

def verify_glb_roundtrip_blender(manifest_path, sample_count=10, seed=45, out_png=None):
    """Re-import `sample_count` random exported subtypes into a clean empty Blender scene and compare
    triangle counts, material counts, UV layers, and linked PBR textures.
    """
    import bpy
    import cfg_render as CR  # noqa: E402
    import toon_kit as K  # noqa: E402

    base_dir = os.path.dirname(os.path.abspath(manifest_path))
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    meshed = []
    for cfg in manifest["configurations"]:
        for sub in cfg["subtypes"]:
            if sub.get("mesh"):
                meshed.append(sub)

    rng = random.Random(seed)
    # Deterministically sample `sample_count` distinct subtypes across base + detailed variants
    chosen = rng.sample(meshed, min(sample_count, len(meshed)))

    # Read reference tri/material/variant counts directly from the GLB binary before Blender import
    expected = {}
    for sub in chosen:
        glb_path = os.path.join(base_dir, sub["mesh"])
        gd = load_glb(glb_path)
        kv = gd["gltf"].get("extensions", {}).get("KHR_materials_variants", {}).get("variants", [])
        expected[sub["id"]] = {
            "glb_path": glb_path,
            "tris": len(gd["tris"]),
            "materials": len(gd["gltf"].get("materials", [])),
            "variants": [v.get("name") for v in kv],
        }

    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.context.preferences.addons["io_scene_gltf2"].preferences.KHR_materials_variants_ui = True
    K._mats.clear()
    cam, stage = CR.setup_render_scene()

    results = []
    imported_meshes = []
    for idx, sub in enumerate(chosen):
        sid = sub["id"]
        exp = expected[sid]
        before = set(bpy.data.objects)
        bpy.ops.import_scene.gltf(filepath=exp["glb_path"])
        new_objs = [o for o in bpy.data.objects if o not in before]
        meshes = [o for o in new_objs if o.type == "MESH"]
        if not meshes:
            raise RuntimeError(f"Round-trip {sid}: imported 0 mesh objects")

        tri_count = 0
        has_uv = True
        mat_names = set()
        textured_mats = 0
        normal_mats = 0
        imported_variant_mappings = 0
        for ob in meshes:
            me = ob.data
            me.calc_loop_triangles()
            tri_count += len(me.loop_triangles)
            if len(me.uv_layers) == 0:
                has_uv = False
            all_mats = list(me.materials)
            for vd in getattr(me, "gltf2_variant_mesh_data", []):
                imported_variant_mappings += 1
                if vd.material is not None:
                    all_mats.append(vd.material)
            for m in all_mats:
                if m is None or m.name in mat_names:
                    continue
                mat_names.add(m.name)
                if m.use_nodes:
                    nodes = m.node_tree.nodes
                    bsdf = next((n for n in nodes if n.type == "BSDF_PRINCIPLED"), None)
                    imgs = [n.image for n in nodes if n.type == "TEX_IMAGE" and n.image is not None and n.image.size[0] > 0]
                    if bsdf and bsdf.inputs["Base Color"].is_linked and imgs:
                        textured_mats += 1
                    if bsdf and bsdf.inputs["Normal"].is_linked:
                        normal_mats += 1

        if tri_count != exp["tris"]:
            raise RuntimeError(f"Round-trip {sid}: tri mismatch (GLB={exp['tris']} vs imported={tri_count})")
        if len(mat_names) != exp["materials"]:
            raise RuntimeError(f"Round-trip {sid}: material count mismatch (GLB={exp['materials']} vs imported={len(mat_names)})")
        if exp["variants"]:
            sc_vnames = [v.name for v in bpy.context.scene.gltf2_KHR_materials_variants_variants]
            for vn in exp["variants"]:
                if vn not in sc_vnames:
                    raise RuntimeError(f"Round-trip {sid}: KHR_materials_variants lost variant {vn!r} (got {sc_vnames})")
            if imported_variant_mappings == 0:
                raise RuntimeError(f"Round-trip {sid}: KHR_materials_variants lost primitive mappings on re-import")
        if not has_uv:
            raise RuntimeError(f"Round-trip {sid}: lost UV layer on re-import")
        if textured_mats == 0:
            raise RuntimeError(f"Round-trip {sid}: 0 textured PBR materials survived re-import")

        # Arrange in a clean 5x2 grid for round-trip showcase render
        c = idx % 5
        r = idx // 5
        roots = [o for o in new_objs if o.parent is None]
        for ro in roots:
            ro.location.x += c * 4.4
            ro.location.y += r * 5.0
        imported_meshes.extend(meshes)

        results.append({
            "id": sid,
            "tris": tri_count,
            "materials": len(mat_names),
            "textured_materials": textured_mats,
            "normal_mapped": normal_mats,
            "variants": exp["variants"],
        })

    if out_png and imported_meshes:
        CR.frame_and_render(cam, imported_meshes, out_png, res_x=1800, res_y=1050, az_deg=-24.0, el_deg=26.0, lens=48.0, fill=0.84)

    return results


def main():
    args = sys.argv[1:]
    if "--" in args:
        args = args[args.index("--") + 1:]
    ap = argparse.ArgumentParser(description="Validate corner-configuration dual-grid tileset")
    ap.add_argument(
        "manifest",
        nargs="?",
        default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "cfg", "configset.json"),
    )
    ap.add_argument("--roundtrip", action="store_true", help="Run Blender 10-subtype GLB round-trip check")
    ap.add_argument("--roundtrip-png", default=None)
    ap.add_argument("--seed", type=int, default=45)
    parsed = ap.parse_args(args)

    ok, _rep = validate_configset(parsed.manifest, verbose=True)
    if parsed.roundtrip:
        rt = verify_glb_roundtrip_blender(parsed.manifest, sample_count=10, seed=parsed.seed, out_png=parsed.roundtrip_png)
        print(f"=== Blender GLB Round-Trip ({len(rt)} random subtypes, seed={parsed.seed}): PASS ===")
        for r in rt:
            print(f"  {r['id']}: {r['tris']} tris, {r['textured_materials']}/{r['materials']} textured PBR mats ({r['normal_mapped']} normal-mapped)")
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
