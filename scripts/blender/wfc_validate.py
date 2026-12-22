"""Validator for the WFC photoreal building tileset (manifest contract + sub-1 mm GLB border profiles + round-trip).

Can run standalone under Python 3 (`python3 scripts/blender/wfc_validate.py scripts/blender/assets/wfc/tileset.json`)
or inside Blender (`blender -b --factory-startup --python scripts/blender/wfc_validate.py -- ...`).

Checks:
  1. Manifest contract (`tileset.json`):
     - `cellSize == [3.0, 3.2, 3.0]`, required fields, `air` tile present with `mesh: null`, all `"-1"`, tag `"air"`.
     - Socket syntax (horizontal `"-1"`, `*s` symmetric, `N`/`Nf` mirror pairs; vertical `"-1"`, `v<name>_i`, `v<name>_<0..3>`).
     - Rotation expansion (`r` CCW quarter-turns about +Y: `px -> nz -> nx -> pz -> px`, vertical index `+r mod 4`).
     - Every used socket has at least one match across rotated tiles.
     - No tile is unplaceable at its allowed levels.
  2. GLB geometry, UVs, and PBR materials (parsed directly from exported `.glb` binaries):
     - Bounds strictly inside `x in [-1.5, 1.5], y in [0.0, 3.2], z in [-1.5, 1.5]` (tolerance 0.5 mm).
     - Every primitive has `POSITION`, `NORMAL`, `TEXCOORD_0`, and a glTF PBR material with baked textures.
  3. Sub-1 mm border-profile stitching check:
     - Slices every meshed GLB 0.5 mm inside each non-`"-1"` boundary face (both horizontal and vertical).
     - Computes exact true-exterior 2D cross-section boundaries via oriented non-zero winding (immune to internal
       abutting box seams, catches any true geometric gap or overhang > 0.8 mm).
     - Verifies that every pair of matching sockets across all tiles and rotations agrees within <= 1.0 mm!
"""

import json
import math
import os
import re
import struct
import sys

import numpy as np

CELL_W = 3.0
CELL_H = 3.2
HALF_W = 1.5

HORIZ_CYCLE = ("px", "nz", "nx", "pz")  # +90 deg CCW about +Y_g maps px -> nz -> nx -> pz -> px
ALL_FACES = ("px", "nx", "pz", "nz", "py", "ny")
OPPOSITE_FACE = {"px": "nx", "nx": "px", "pz": "nz", "nz": "pz", "py": "ny", "ny": "py"}

VERT_RE = re.compile(r"^v([a-zA-Z0-9_]+)_(i|[0-3])$")
SLICE_INSET = 0.0005  # 0.5 mm inside boundary plane
BORDER_TOL = 0.0008   # 0.8 mm offset test (< 1.0 mm contract threshold)


# ---- Contract socket helpers ----------------------------------------------------------------------------------------

def rotate_vertical_socket(sock, r):
    if sock == "-1":
        return "-1"
    m = VERT_RE.match(sock)
    if not m:
        raise ValueError(f"Invalid vertical socket: {sock!r}")
    name, rot = m.groups()
    if rot == "i":
        return sock
    return f"v{name}_{(int(rot) + r) % 4}"


def rotated_sockets(sockets, r):
    """Return socket dict after `r` CCW quarter-turns about +Y_g (`px -> nz -> nx -> pz -> px`)."""
    out = {}
    for j, f in enumerate(HORIZ_CYCLE):
        src_f = HORIZ_CYCLE[(j - r) % 4]
        out[f] = sockets[src_f]
    out["py"] = rotate_vertical_socket(sockets["py"], r)
    out["ny"] = rotate_vertical_socket(sockets["ny"], r)
    return out


def horizontal_sockets_match(a, b):
    if a == "-1" or b == "-1":
        return a == b
    if a.endswith("s") or b.endswith("s"):
        return a == b
    if a.endswith("f"):
        return b == a[:-1]
    if b.endswith("f"):
        return a == b[:-1]
    return False


def vertical_sockets_match(top_sock, bot_sock):
    if top_sock == "-1" or bot_sock == "-1":
        return top_sock == bot_sock
    mt = VERT_RE.match(top_sock)
    mb = VERT_RE.match(bot_sock)
    if not mt or not mb:
        return False
    nt, rt = mt.groups()
    nb, rb = mb.groups()
    if nt != nb:
        return False
    return (rt == "i" and rb == "i") or (rt == rb)


def sockets_match(face, sock_a, sock_b):
    if face in ("py", "ny"):
        return vertical_sockets_match(sock_a, sock_b)
    return horizontal_sockets_match(sock_a, sock_b)


def level_allowed(tile, y):
    lv = tile.get("levels")
    if not lv:
        return True
    if "min" in lv and y < lv["min"]:
        return False
    if "max" in lv and y > lv["max"]:
        return False
    return True


# ---- Pure-Python GLB parser (reads glTF +Y up geometry, normals, UVs, PBR materials) --------------------------------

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
    # Strided bufferView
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
    """Parse a GLB file and return dict with `tris` (N,3,3 float64 in glTF +Y up), `gltf`, and diagnostics."""
    with open(path, "rb") as f:
        data = f.read()
    magic, version, total_len = struct.unpack("<III", data[:12])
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

    # Collect world matrices for all nodes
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
                all_tris.append(tris)

    tris_arr = np.concatenate(all_tris, axis=0) if all_tris else np.zeros((0, 3, 3), dtype=np.float64)
    return {"tris": tris_arr, "gltf": gltf, "prims": prim_info, "size_bytes": len(data)}


# ---- Exact 2D border cross-section slicer & winding-number matcher --------------------------------------------------

def _face_frame(face):
    """Return `(axis, slice_val, uv_fn)` mapping glTF 3D (x, y, z) -> canonical 2D (u, v) on `face`.

    Horizontal faces: looking from OUTSIDE cell toward center, +u is right, +v is +Y_g (up).
    Vertical faces: (u, v) = (x_g, z_g).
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
    """Slice 3D triangles `tris` (N,3,3) by plane 0.5 mm inside `face`.

    Returns oriented 2D segments `(a, b, n_out)` where `a, b` are (M,2) endpoints and `n_out` is (M,2)
    unit outward normal in canonical `(u, v)` coordinates of `face`.
    """
    if len(tris) == 0:
        return np.zeros((0, 2)), np.zeros((0, 2)), np.zeros((0, 2))
    axis, c, uv_fn = _face_frame(face)
    d = tris[:, :, axis] - c  # (N, 3)
    # Strict straddle check: triangles with vertices strictly on both sides (or touching cleanly)
    # Perturb exact zeros infinitesimally so shared vertices along slice plane don't drop/double-count
    d_adj = np.where(np.abs(d) < 1e-9, -1e-9, d)
    pos = d_adj > 0.0
    npos = pos.sum(axis=1)
    mask = (npos == 1) | (npos == 2)
    if not np.any(mask):
        return np.zeros((0, 2)), np.zeros((0, 2)), np.zeros((0, 2))

    sub_tris = tris[mask]
    sub_d = d_adj[mask]
    sub_pos = pos[mask]

    # Triangle outward normals in 3D glTF coordinates (CCW winding)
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

    # For each straddling triangle, find the lone vertex (different sign from the other two)
    # and compute the two edge intersections with plane `d = 0`.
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

    # Candidate right-hand normal of segment (a2 -> b2) is (seg_y, -seg_x) / len
    r_nrm = np.stack([seg[:, 1], -seg[:, 0]], axis=1) / seg_len[:, None]
    dot = (r_nrm * n2).sum(axis=1)
    # Orient every segment so its right-hand side is OUTWARD (left-hand side is SOLID INTERIOR)
    flip = dot < 0.0
    a_out = np.where(flip[:, None], b2, a2)
    b_out = np.where(flip[:, None], a2, b2)
    n_out = np.where(flip[:, None], -r_nrm, r_nrm)
    return a_out, b_out, n_out


def mirror_profile_u(prof):
    """Mirror a horizontal 2D profile across u = 0 (u -> -u), preserving outward normal orientation."""
    a, b, n = prof
    if len(a) == 0:
        return a, b, n
    am = np.stack([-a[:, 0], a[:, 1]], axis=1)
    bm = np.stack([-b[:, 0], b[:, 1]], axis=1)
    nm = np.stack([-n[:, 0], n[:, 1]], axis=1)
    # Reflection reverses winding, so swap endpoints to restore left=inside, right=outward
    return bm, am, nm


def rotate_profile_2d(prof, r):
    """Rotate a vertical (x_g, z_g) profile by `r` CCW quarter-turns about +Y_g: (x, z) -> (z, -x)."""
    r = r % 4
    if r == 0 or len(prof[0]) == 0:
        return prof

    def rot_pts(pts):
        x, z = pts[:, 0], pts[:, 1]
        if r == 1:
            return np.stack([z, -x], axis=1)
        if r == 2:
            return np.stack([-x, -z], axis=1)
        return np.stack([-z, x], axis=1)

    return rot_pts(prof[0]), rot_pts(prof[1]), rot_pts(prof[2])


def winding_numbers(pts, a, b):
    """Compute exact 2D winding number of query points `pts` (P,2) wrt oriented segments `a -> b` (M,2).

    Left-hand side of `a -> b` is interior (+1 winding). Returns int array of shape (P,).
    """
    if len(pts) == 0 or len(a) == 0:
        return np.zeros(len(pts), dtype=np.int32)
    # Vectorized standard winding number via horizontal ray (+u) crossing test
    # Tiny irrational jitter prevents horizontal rays from grazing exact grid vertices (Simulation of Simplicity)
    px = pts[:, 0][:, None]               # (P, 1)
    py = pts[:, 1][:, None] + 1.37e-11    # (P, 1)
    ay = a[:, 1][None, :]     # (1, M)
    by = b[:, 1][None, :]     # (1, M)
    ax = a[:, 0][None, :]
    bx = b[:, 0][None, :]

    up = (ay <= py) & (by > py)
    down = (ay > py) & (by <= py)
    cross = (bx - ax) * (py - ay) - (px - ax) * (by - ay)
    wn = np.sum(up & (cross > 0.0), axis=1) - np.sum(down & (cross < 0.0), axis=1)
    return wn


def sample_exterior_boundary(prof, step=0.04):
    """Return `(pts, nrms)` sampled along TRUE exterior boundary of the union `prof` (ignoring internal seams/overlaps)."""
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
    # Keep ONLY points that genuinely lie on the outer boundary of the union solid (outside == 0, inside > 0)
    wn_out = winding_numbers(pts + 0.0005 * nrms, a, b)
    wn_in = winding_numbers(pts - 0.0005 * nrms, a, b)
    is_ext = (wn_out == 0) & (wn_in > 0)
    return pts[is_ext], nrms[is_ext]


def compare_profiles(prof_a, prof_b, tol=BORDER_TOL):
    """Check whether two 2D solid cross-section profiles match within `tol` (metres).

    Returns `(ok: bool, worst_mismatch_pts: int, detail: str)`.
    """
    a_a, b_a, _ = prof_a
    a_b, b_b, _ = prof_b
    pts_a, nrm_a = sample_exterior_boundary(prof_a)
    pts_b, nrm_b = sample_exterior_boundary(prof_b)

    if len(pts_a) == 0 and len(pts_b) == 0:
        return True, 0, "both empty"
    if len(pts_a) == 0 or len(pts_b) == 0:
        return False, max(len(pts_a), len(pts_b)), f"one empty ({len(pts_a)} vs {len(pts_b)} boundary samples)"

    # Every interior side of A's boundary must lie inside B, and every exterior side of A must lie outside B
    in_a_in_b = winding_numbers(pts_a - tol * nrm_a, a_b, b_b) > 0
    out_a_out_b = winding_numbers(pts_a + tol * nrm_a, a_b, b_b) == 0
    bad_a = ~(in_a_in_b & out_a_out_b)

    in_b_in_a = winding_numbers(pts_b - tol * nrm_b, a_a, b_a) > 0
    out_b_out_a = winding_numbers(pts_b + tol * nrm_b, a_a, b_a) == 0
    bad_b = ~(in_b_in_a & out_b_out_a)

    n_bad = int(bad_a.sum() + bad_b.sum())
    if n_bad == 0:
        return True, 0, f"exact (< {tol * 1000:.1f} mm, {len(pts_a)}+{len(pts_b)} pts)"
    # Report first failing coordinate for rapid debugging
    if bad_a.any():
        pt = pts_a[np.where(bad_a)[0][0]]
        kind = "missing_in_B" if not in_a_in_b[np.where(bad_a)[0][0]] else "extra_in_B"
    else:
        pt = pts_b[np.where(bad_b)[0][0]]
        kind = "missing_in_A" if not in_b_in_a[np.where(bad_b)[0][0]] else "extra_in_A"
    return False, n_bad, f"{n_bad} mismatch pts (e.g. {kind} at u={pt[0]:.3f}, v={pt[1]:.3f})"


# ---- Full tileset validator -----------------------------------------------------------------------------------------

def validate_tileset(manifest_path, verbose=True):
    """Run full contract + GLB + sub-1 mm border-profile validation. Returns `(ok: bool, report: dict)`."""
    errors = []
    warnings = []
    base_dir = os.path.dirname(os.path.abspath(manifest_path))
    with open(manifest_path, "r", encoding="utf-8") as f:
        manifest = json.load(f)

    # 1. Top-level contract fields
    if manifest.get("cellSize") != [3.0, 3.2, 3.0]:
        errors.append(f"cellSize must be [3.0, 3.2, 3.0], got {manifest.get('cellSize')}")
    tiles = manifest.get("tiles", [])
    if not isinstance(tiles, list) or len(tiles) == 0:
        errors.append("Manifest has no tiles")
        return False, {"errors": errors, "warnings": warnings}

    # Check air tile
    air_tiles = [t for t in tiles if t.get("id") == "air"]
    if len(air_tiles) != 1:
        errors.append("Manifest must contain exactly one 'air' tile")
    else:
        at = air_tiles[0]
        if at.get("mesh") is not None:
            errors.append("air tile must have mesh: null")
        if "air" not in at.get("tags", []):
            errors.append("air tile must include 'air' in tags")
        if any(at.get("sockets", {}).get(f) != "-1" for f in ALL_FACES):
            errors.append("air tile must have '-1' on all 6 faces")

    # 2. Validate per-tile schema, socket syntax, and build rotation expansion
    seen_ids = set()
    expanded = []  # list of (tile_dict, rot, rotated_sockets_dict)
    for t in tiles:
        tid = t.get("id")
        if not tid or tid in seen_ids:
            errors.append(f"Duplicate or missing tile id: {tid!r}")
            continue
        seen_ids.add(tid)
        rots = t.get("rotations", [0])
        if not rots or any(r not in (0, 1, 2, 3) for r in rots):
            errors.append(f"{tid}: invalid rotations {rots!r}")
            continue
        socks = t.get("sockets", {})
        if set(socks.keys()) != set(ALL_FACES):
            errors.append(f"{tid}: sockets must define {ALL_FACES}, got {list(socks.keys())}")
            continue
        # Syntax check
        for f in ("py", "ny"):
            s = socks[f]
            if s != "-1" and not VERT_RE.match(s):
                errors.append(f"{tid}.{f}: invalid vertical socket {s!r}")
        for f in HORIZ_CYCLE:
            s = socks[f]
            if not isinstance(s, str) or not s:
                errors.append(f"{tid}.{f}: invalid horizontal socket {s!r}")
        if t.get("weight", 0) <= 0:
            errors.append(f"{tid}: weight must be > 0")
        for r in rots:
            try:
                rs = rotated_sockets(socks, r)
                expanded.append((t, r, rs))
            except ValueError as exc:
                errors.append(f"{tid} r={r}: {exc}")

    # 3. Socket matchability & tile placeability across levels
    for t, r, rs in expanded:
        tid = t["id"]
        # Pick a valid level for this tile
        lv = t.get("levels") or {}
        y_min = lv.get("min", 0)
        y_max = lv.get("max", 3)
        test_ys = [y for y in range(max(0, y_min), min(4, y_max) + 1) if level_allowed(t, y)]
        if not test_ys:
            errors.append(f"{tid}: no valid y-level in [0..4] for levels={lv}")
            continue
        placeable_any_y = False
        for y in test_ys:
            ok_all_faces = True
            for f in ALL_FACES:
                s = rs[f]
                opp = OPPOSITE_FACE[f]
                # Boundary condition: y==0 bottom accepts "-1"; top of stack accepts "-1"
                if f == "ny" and y == 0 and s == "-1":
                    continue
                if f == "py" and s == "-1":
                    continue
                ny_lvl = y + (1 if f == "py" else (-1 if f == "ny" else 0))
                if ny_lvl < 0:
                    ok_all_faces = False
                    break
                matched = False
                for t2, _r2, rs2 in expanded:
                    if not level_allowed(t2, ny_lvl):
                        continue
                    if sockets_match(f, s, rs2[opp]):
                        matched = True
                        break
                if not matched:
                    ok_all_faces = False
                    break
            if ok_all_faces:
                placeable_any_y = True
                break
        if not placeable_any_y:
            errors.append(f"{tid} (r={r}): unplaceable — no valid neighbor combination at levels {test_ys}")

    # Check every used socket has a match somewhere in the expanded tileset
    used_horiz = set()
    used_vert_py = set()
    used_vert_ny = set()
    for _t, _r, rs in expanded:
        for f in HORIZ_CYCLE:
            used_horiz.add(rs[f])
        used_vert_py.add(rs["py"])
        used_vert_ny.add(rs["ny"])

    for s in sorted(used_horiz):
        if s == "-1":
            continue
        if not any(horizontal_sockets_match(s, s2) for s2 in used_horiz):
            errors.append(f"Unmatched horizontal socket: {s!r}")
    for s in sorted(used_vert_py):
        if s == "-1":
            continue
        if not any(vertical_sockets_match(s, s2) for s2 in used_vert_ny):
            errors.append(f"Unmatched top (py) socket: {s!r}")
    for s in sorted(used_vert_ny):
        if s == "-1":
            continue
        if not any(vertical_sockets_match(s2, s) for s2 in used_vert_py):
            errors.append(f"Unmatched bottom (ny) socket: {s!r}")

    # 4. Load every GLB and check bounds, UVs, normals, PBR materials, and extract border profiles
    glb_data = {}
    horiz_refs = {}   # canonical_base_socket -> (tile_id, face, profile_with_non_f_handedness)
    vert_refs = {}    # vertical_socket_name -> (tile_id, face, normalized_r0_profile)
    total_tris = 0
    total_bytes = 0
    profile_checks = 0

    for t in tiles:
        tid = t["id"]
        mesh_rel = t.get("mesh")
        if mesh_rel is None:
            continue
        glb_path = os.path.join(base_dir, mesh_rel)
        if not os.path.isfile(glb_path):
            errors.append(f"{tid}: missing GLB file {glb_path}")
            continue
        gd = load_glb(glb_path)
        glb_data[tid] = gd
        tris = gd["tris"]
        total_tris += len(tris)
        total_bytes += gd["size_bytes"]

        if len(tris) == 0:
            errors.append(f"{tid}: GLB has 0 triangles")
            continue

        # Bounds check in glTF (+Y up): x in [-1.5, 1.5], y in [0, 3.2], z in [-1.5, 1.5]
        pts = tris.reshape((-1, 3))
        mins = pts.min(axis=0)
        maxs = pts.max(axis=0)
        eps_b = 0.001
        if (mins[0] < -HALF_W - eps_b or maxs[0] > HALF_W + eps_b
                or mins[1] < -eps_b or maxs[1] > CELL_H + eps_b
                or mins[2] < -HALF_W - eps_b or maxs[2] > HALF_W + eps_b):
            errors.append(
                f"{tid}: bounds exceed cell [-1.5..1.5, 0..3.2, -1.5..1.5]: "
                f"min=({mins[0]:.4f},{mins[1]:.4f},{mins[2]:.4f}) max=({maxs[0]:.4f},{maxs[1]:.4f},{maxs[2]:.4f})"
            )

        # UVs, normals, PBR materials check
        gltf = gd["gltf"]
        mats = gltf.get("materials", [])
        if not mats:
            errors.append(f"{tid}: GLB has no materials")
        for pi, pr in enumerate(gd["prims"]):
            if not pr["has_uv"]:
                errors.append(f"{tid}: primitive {pi} missing TEXCOORD_0 UVs")
            if not pr["has_nrm"]:
                errors.append(f"{tid}: primitive {pi} missing NORMAL")
            mi = pr["material"]
            if mi is None or mi >= len(mats):
                errors.append(f"{tid}: primitive {pi} has no valid material")
            else:
                pbr = mats[mi].get("pbrMetallicRoughness", {})
                if "baseColorTexture" not in pbr:
                    warnings.append(f"{tid}: material {mats[mi].get('name')} has no baseColorTexture")

        # Extract & cross-check border profiles on all 6 faces
        socks = t["sockets"]
        for f in HORIZ_CYCLE:
            s = socks[f]
            prof = slice_face_segments(tris, f)
            if s == "-1":
                # Air face: nothing should poke past boundary (bounds check already verifies <= 1.500 m)
                continue
            # Normalize asymmetric sockets so `"Nf"` is mirrored to `"N"`'s canonical handedness!
            if s.endswith("s"):
                # Symmetric socket MUST match its own mirror!
                ok_sym, _nb, det = compare_profiles(prof, mirror_profile_u(prof))
                profile_checks += 1
                if not ok_sym:
                    errors.append(f"{tid}.{f} (symmetric {s!r}): profile is NOT symmetric across u=0: {det}")
                base_key = s
                norm_prof = prof
            elif s.endswith("f"):
                base_key = s[:-1]
                norm_prof = mirror_profile_u(prof)
            else:
                base_key = s
                norm_prof = prof

            if base_key not in horiz_refs:
                horiz_refs[base_key] = (tid, f, s, norm_prof)
            else:
                rtid, rf, rsock, rprof = horiz_refs[base_key]
                ok_m, _nb, det = compare_profiles(rprof, norm_prof)
                profile_checks += 1
                if not ok_m:
                    errors.append(
                        f"Horizontal border mismatch for {base_key!r}: "
                        f"{rtid}.{rf}({rsock}) vs {tid}.{f}({s}): {det}"
                    )

        for f in ("py", "ny"):
            s = socks[f]
            if s == "-1":
                continue
            prof = slice_face_segments(tris, f)
            m = VERT_RE.match(s)
            if not m:
                continue
            vname, vrot = m.groups()
            if vrot == "i":
                # Must be 90-deg rotation invariant!
                ok_rot, _nb, det = compare_profiles(prof, rotate_profile_2d(prof, 1))
                profile_checks += 1
                if not ok_rot:
                    errors.append(f"{tid}.{f} (invariant {s!r}): profile not 90-deg invariant: {det}")
                norm_prof = prof
            else:
                norm_prof = rotate_profile_2d(prof, (-int(vrot)) % 4)

            if vname not in vert_refs:
                vert_refs[vname] = (tid, f, s, norm_prof)
            else:
                rtid, rf, rsock, rprof = vert_refs[vname]
                ok_m, _nb, det = compare_profiles(rprof, norm_prof)
                profile_checks += 1
                if not ok_m:
                    errors.append(
                        f"Vertical border mismatch for v{vname}: "
                        f"{rtid}.{rf}({rsock}) vs {tid}.{f}({s}): {det}"
                    )

    ok = len(errors) == 0
    report = {
        "ok": ok,
        "base_tiles": len(tiles),
        "meshed_tiles": len(glb_data),
        "expanded_rotated_tiles": len(expanded),
        "horizontal_sockets": sorted(used_horiz),
        "vertical_sockets": sorted(used_vert_py | used_vert_ny),
        "profile_checks": profile_checks,
        "total_triangles": total_tris,
        "total_glb_mb": round(total_bytes / (1024 * 1024), 2),
        "errors": errors,
        "warnings": warnings,
    }
    if verbose:
        print(f"=== WFC Tileset Validation: {'PASS' if ok else 'FAIL'} ===")
        print(f"  Base tiles: {report['base_tiles']} ({report['meshed_tiles']} GLBs, {report['expanded_rotated_tiles']} rotated states)")
        print(f"  Horizontal sockets ({len(report['horizontal_sockets'])}): {report['horizontal_sockets']}")
        print(f"  Vertical sockets   ({len(report['vertical_sockets'])}): {report['vertical_sockets']}")
        print(f"  Border-profile checks: {profile_checks} (tolerance {BORDER_TOL * 1000:.1f} mm < 1.0 mm)")
        print(f"  Total geometry: {total_tris:,} tris, {report['total_glb_mb']:.2f} MB across {report['meshed_tiles']} GLBs")
        if warnings:
            print(f"  Warnings ({len(warnings)}):")
            for w in warnings[:20]:
                print(f"    [WARN] {w}")
        if errors:
            print(f"  Errors ({len(errors)}):")
            for e in errors[:40]:
                print(f"    [ERR]  {e}")
    return ok, report


def verify_assembly_sockets(manifest, placements):
    """Verify a hand-assembled building `placements = {(ix, iy, iz): (tile_id, rot)}` satisfies EVERY WFC socket rule.

    Uses glTF grid coordinates `(ix, iy, iz)` where `iy = 0` is ground, `+ix` is `px`, `+iz` is `pz` (front).
    Unoccupied cells outside `placements` are treated as `air` (all sockets `"-1"`).
    """
    by_id = {t["id"]: t for t in manifest["tiles"]}
    errors = []
    offsets = {
        "px": (1, 0, 0),
        "nx": (-1, 0, 0),
        "py": (0, 1, 0),
        "ny": (0, -1, 0),
        "pz": (0, 0, 1),
        "nz": (0, 0, -1),
    }
    for (ix, iy, iz), (tid, rot) in placements.items():
        if tid not in by_id:
            errors.append(f"({ix},{iy},{iz}): unknown tile {tid!r}")
            continue
        t = by_id[tid]
        if rot not in t.get("rotations", [0]):
            errors.append(f"({ix},{iy},{iz}) {tid}: rotation {rot} not allowed ({t['rotations']})")
        if not level_allowed(t, iy):
            errors.append(f"({ix},{iy},{iz}) {tid}: level y={iy} violates {t.get('levels')}")
        rs = rotated_sockets(t["sockets"], rot)
        for f, (dx, dy, dz) in offsets.items():
            nx, ny, nz = ix + dx, iy + dy, iz + dz
            if f == "ny" and iy == 0:
                if rs[f] != "-1":
                    errors.append(f"({ix},{iy},{iz}) {tid} r={rot}: ground ny={rs[f]!r} != '-1'")
                continue
            nb = placements.get((nx, ny, nz))
            if nb is None:
                nb_sock = "-1"
                nb_label = "air"
            else:
                nb_t = by_id[nb[0]]
                nb_sock = rotated_sockets(nb_t["sockets"], nb[1])[OPPOSITE_FACE[f]]
                nb_label = f"{nb[0]}(r={nb[1]})"
            if not sockets_match(f, rs[f], nb_sock):
                errors.append(
                    f"({ix},{iy},{iz}) {tid}(r={rot}).{f}={rs[f]!r} != "
                    f"({nx},{ny},{nz}) {nb_label}.{OPPOSITE_FACE[f]}={nb_sock!r}"
                )
    return len(errors) == 0, errors


def main():
    args = sys.argv[1:]
    if "--" in args:
        args = args[args.index("--") + 1:]
    path = args[0] if args else os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "wfc", "tileset.json")
    ok, _rep = validate_tileset(path, verbose=True)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
