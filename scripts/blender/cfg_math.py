"""Pure-Python dual-grid corner-configuration math, symmetry group G, and 256-entry lookup table.

Binding conventions from `.scratch/common/research/wfc-implementation-guide.md` (Section 2):
  - Axes: three.js / glTF, metres, +Y up. Blender is authored Z-up (`export_yup=True` maps
    Blender `(x_b, y_b, z_b)` -> glTF `(x_g, y_g, z_g) = (x_b, z_b, -y_b)`).
  - Spot size / volume-point pitch: `[3.0, 3.2, 3.0]` (x, y, z).
  - Spot origin: centre in x and z, y = 0 at bottom corners.
    glTF bounds: `x_g in [-1.5, 1.5]`, `y_g in [0.0, 3.2]`, `z_g in [-1.5, 1.5]`.
    Blender bounds: `x_b in [-1.5, 1.5]`, `y_b in [-1.5, 1.5]`, `z_b in [0.0, 3.2]`.
  - Corner bit index: `b = x + 2*z + 4*y` for `(x, y, z) in {0, 1}^3` (glTF coords).
    Bit strings are MSB-first (`b7..b0`).
  - Transforms:
      `R`: `(x, z) -> (1 - z, x)`  (quarter-turn step)
      `M`: `x -> 1 - x`            (mirror X)
      Group `G = {R^k, M * R^k}`, `k = 0..3` (8 elements, transform id `tid = k + 4 * mirror`).
    Canonical byte = `min_{g in G} g(byte)` -> exactly 55 canonical configurations (70 rotation-only).
    Lookup table stores `{byte, canonical, k, mirror, symmetryMask}` such that
    `apply_transform(canonical, k, mirror) == byte`.

Note on 3D matrix equivalence for `R: (x, z) -> (1 - z, x)`:
  In glTF (+Y up), mapping corner `(x, z) -> (1 - z, x)` maps spot coords
  `(x_g, z_g) -> (-z_g, x_g)`, which is a `-pi/2` rotation about +Y (`rotation.y = -pi/2`).
  Because `M * R^k = R^{-k} * M`, in standard `T * R * S` order:
    - glTF/three.js: `scale = (-1 if mirror else 1, 1, 1)`, `rot_y = (+k if mirror else -k) * pi/2`
    - Blender Z-up (`y_b = -z_g`): `scale = (-1 if mirror else 1, 1, 1)`, `rot_z = (+k if mirror else -k) * pi/2`
"""

import math
import re

CELL_W = 3.0
CELL_H = 3.2
CELL_SIZE = (CELL_W, CELL_H, CELL_W)
HALF_W = CELL_W * 0.5   # 1.50 m
HALF_H = CELL_H * 0.5   # 1.60 m
SHELL_T = 0.28          # Structural wall/slab shell thickness (m)
BAND_Z_EPS = 0.015      # Vertical clearance from y=0 / y=3.2 for projecting trim bands

# Faces in glTF (+Y up) coordinates
ALL_FACES = ("px", "nx", "pz", "nz", "py", "ny")
HORIZ_FACES = ("px", "nx", "pz", "nz")
OPPOSITE_FACE = {"px": "nx", "nx": "px", "pz": "nz", "nz": "pz", "py": "ny", "ny": "py"}
FACE_OFFSETS = {
    "px": (1, 0, 0),
    "nx": (-1, 0, 0),
    "pz": (0, 0, 1),
    "nz": (0, 0, -1),
    "py": (0, 1, 0),
    "ny": (0, -1, 0),
}

# Naming regex: cfg_<8bits>__<category>_<index>
CFG_NAME_RE = re.compile(r"^cfg_([01]{8})__([a-z][a-z0-9_]*)_(\d+)$")
MB_NAME_RE = re.compile(r"^mb_([a-z][a-z0-9_]*)$")


def bit_index(x, y, z):
    """Return corner bit index `b = x + 2*z + 4*y` for `(x, y, z) in {0, 1}^3` (glTF coords)."""
    return (x & 1) + 2 * (z & 1) + 4 * (y & 1)


def corner_of_bit(b):
    """Return `(x, y, z)` in `{0, 1}^3` for bit index `b in 0..7`."""
    return (b & 1, (b >> 2) & 1, (b >> 1) & 1)


def has_corner(byte, x, y, z):
    """True if corner `(x, y, z)` is full in `byte`."""
    return bool((byte >> bit_index(x, y, z)) & 1)


def bits8(byte):
    """Format byte `0..255` as MSB-first 8-character binary string `b7..b0`."""
    return f"{byte & 0xFF:08b}"


def parse_bits8(s):
    """Parse an 8-character binary string `b7..b0` into integer `0..255`."""
    if not isinstance(s, str) or len(s) != 8 or any(c not in "01" for c in s):
        raise ValueError(f"Invalid 8-bit string: {s!r}")
    return int(s, 2)


def apply_R(byte):
    """Apply `R: (x, z) -> (1 - z, x)` once to an 8-bit corner configuration."""
    out = 0
    for b in range(8):
        if (byte >> b) & 1:
            x = b & 1
            z = (b >> 1) & 1
            y = (b >> 2) & 1
            nx = 1 - z
            nz = x
            out |= 1 << (nx + 2 * nz + 4 * y)
    return out


def apply_M(byte):
    """Apply `M: x -> 1 - x` (mirror X) to an 8-bit corner configuration."""
    out = 0
    for b in range(8):
        if (byte >> b) & 1:
            x = b & 1
            z = (b >> 1) & 1
            y = (b >> 2) & 1
            nx = 1 - x
            out |= 1 << (nx + 2 * z + 4 * y)
    return out


def apply_transform(byte, k, mirror=False):
    """Apply group element `M^mirror * R^k` (first `R` `k` times, then `M` if `mirror`)."""
    v = byte & 0xFF
    for _ in range(k % 4):
        v = apply_R(v)
    if mirror:
        v = apply_M(v)
    return v


def transform_id(k, mirror=False):
    """Encode `(k, mirror)` into transform id `0..7` (`k + 4 * int(bool(mirror))`)."""
    return (k % 4) + (4 if mirror else 0)


def decode_transform_id(tid):
    """Decode transform id `0..7` into `(k, mirror)`."""
    return (tid & 3, bool((tid >> 2) & 1))


def symmetry_ids(byte):
    """Return sorted list of transform ids `t in 0..7` such that `apply_transform(byte, k, m) == byte`."""
    ids = []
    for m in (False, True):
        for k in range(4):
            if apply_transform(byte, k, m) == byte:
                ids.append(transform_id(k, m))
    return ids


def symmetry_mask(byte):
    """Return 8-bit bitmask of transform ids `0..7` fixing `byte`."""
    mask = 0
    for tid in symmetry_ids(byte):
        mask |= 1 << tid
    return mask


def build_config_table():
    """Build the full 256-entry lookup table and sorted list of 55 canonical bytes."""
    table = []
    canonicals = set()
    for byte in range(256):
        orbit = [apply_transform(byte, k, m) for m in (False, True) for k in range(4)]
        c = min(orbit)
        canonicals.add(c)
        # Find deterministic (k, mirror) with apply_transform(c, k, mirror) == byte
        # Prefer non-mirrored (mirror=False) and smallest k.
        found_k, found_m = 0, False
        for m in (False, True):
            matched = False
            for k in range(4):
                if apply_transform(c, k, m) == byte:
                    found_k, found_m = k, m
                    matched = True
                    break
            if matched:
                break
        assert apply_transform(c, found_k, found_m) == byte
        sym_c = symmetry_ids(c)
        sym_b = symmetry_ids(byte)
        table.append({
            "byte": byte,
            "bits": bits8(byte),
            "canonical": c,
            "canonicalBits": bits8(c),
            "k": found_k,
            "mirror": found_m,
            "transformId": transform_id(found_k, found_m),
            "symmetryMask": symmetry_mask(byte),
            "canonicalSymmetryMask": symmetry_mask(c),
            "symmetry": sym_b,
            "canonicalSymmetry": sym_c,
        })
    canon_list = sorted(canonicals)
    assert len(canon_list) == 55, f"Expected 55 canonical configs, got {len(canon_list)}"
    return table, canon_list


CONFIG_TABLE, CANONICAL_BYTES = build_config_table()
CANONICAL_SET = frozenset(CANONICAL_BYTES)


def gltf_transform_matrix_3x3(k, mirror=False):
    """Return 3x3 linear transform matrix `M^mirror * R^k` in glTF (+Y up) coords `(x_g, y_g, z_g)`.

    Maps `(x_g, y_g, z_g)` identically to corner transform `R: (x, z) -> (1-z, x)` and `M: x -> 1-x`:
      `R(x_g, y_g, z_g) = (-z_g, y_g, x_g)`
      `M(x_g, y_g, z_g) = (-x_g, y_g, z_g)`
    """
    k = k % 4
    # R^k on (x, z):
    if k == 0:
        r = ((1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, 1.0))
    elif k == 1:
        r = ((0.0, 0.0, -1.0), (0.0, 1.0, 0.0), (1.0, 0.0, 0.0))
    elif k == 2:
        r = ((-1.0, 0.0, 0.0), (0.0, 1.0, 0.0), (0.0, 0.0, -1.0))
    else:
        r = ((0.0, 0.0, 1.0), (0.0, 1.0, 0.0), (-1.0, 0.0, 0.0))
    if not mirror:
        return r
    # Left-multiply by M = diag(-1, 1, 1)
    return (
        (-r[0][0], -r[0][1], -r[0][2]),
        r[1],
        r[2],
    )


def blender_trs_for_transform(k, mirror=False):
    """Return `(rot_z_rad, scale_xyz)` in Blender Z-up for `M^mirror * R^k` applied in standard TRS order.

    Since Blender computes `T * RotZ(rot_z) * Scale(sx, 1, 1)` and `M * R^k = R^{-k} * M`:
      - `mirror=False`: `sx = +1`, `rot_z = -k * pi/2`
      - `mirror=True`:  `sx = -1`, `rot_z = +k * pi/2`
    """
    k = k % 4
    if mirror:
        return (k * math.pi * 0.5, (-1.0, 1.0, 1.0))
    return (-k * math.pi * 0.5, (1.0, 1.0, 1.0))


def face_corner_bits(byte, face):
    """Return canonical 4-bit tuple of corner occupancies on boundary `face` of `byte`,
    indexed in canonical face `(u, v)` coordinates matching `cfg_validate.slice_face_segments`.

    For horizontal faces (looking from OUTSIDE spot toward center, +u right, +v up):
      - `px` (x=1): +u is -Z_g (`z=1->0`), so left=(1,*,1), right=(1,*,0)
      - `nx` (x=0): +u is +Z_g (`z=0->1`), so left=(0,*,0), right=(0,*,1)
      - `pz` (z=1): +u is +X_g (`x=0->1`), so left=(0,*,1), right=(1,*,1)
      - `nz` (z=0): +u is -X_g (`x=1->0`), so left=(1,*,0), right=(0,*,0)
    Returns `(bl, br, tl, tr)` where `b` is y=0, `t` is y=1, `l` is u<0, `r` is u>0.

    For vertical faces `(u, v) = (x_g, z_g)`:
      - `py` (y=1): `((0,1,0), (1,1,0), (0,1,1), (1,1,1))`
      - `ny` (y=0): `((0,0,0), (1,0,0), (0,0,1), (1,0,1))`
    """
    h = lambda x, y, z: 1 if has_corner(byte, x, y, z) else 0
    if face == "px":
        return (h(1, 0, 1), h(1, 0, 0), h(1, 1, 1), h(1, 1, 0))
    if face == "nx":
        return (h(0, 0, 0), h(0, 0, 1), h(0, 1, 0), h(0, 1, 1))
    if face == "pz":
        return (h(0, 0, 1), h(1, 0, 1), h(0, 1, 1), h(1, 1, 1))
    if face == "nz":
        return (h(1, 0, 0), h(0, 0, 0), h(1, 1, 0), h(0, 1, 0))
    if face == "py":
        return (h(0, 1, 0), h(1, 1, 0), h(0, 1, 1), h(1, 1, 1))
    if face == "ny":
        return (h(0, 0, 0), h(1, 0, 0), h(0, 0, 1), h(1, 0, 1))
    raise ValueError(f"Unknown face: {face!r}")


# ---- VolumeGrid & ConfigurationLayer (Python port matching TS ticket 46) -------------------------------------------

class VolumeGrid:
    """3D boolean volume-point grid `(nx, ny, nz)` in glTF +Y-up coordinates."""

    def __init__(self, nx, ny, nz):
        self.dims = (int(nx), int(ny), int(nz))
        self.data = bytearray(self.dims[0] * self.dims[1] * self.dims[2])

    def _idx(self, x, y, z):
        nx, ny, nz = self.dims
        return x + nx * (z + nz * y)

    def in_bounds(self, x, y, z):
        nx, ny, nz = self.dims
        return 0 <= x < nx and 0 <= y < ny and 0 <= z < nz

    def get(self, x, y, z):
        if not self.in_bounds(x, y, z):
            return 0
        return self.data[self._idx(x, y, z)]

    def set(self, x, y, z, value):
        if self.in_bounds(x, y, z):
            self.data[self._idx(x, y, z)] = 1 if value else 0

    def fill_box(self, x0, y0, z0, x1, y1, z1, value=1):
        """Fill inclusive-exclusive box `[x0, x1) x [y0, y1) x [z0, z1)`."""
        for y in range(y0, y1):
            for z in range(z0, z1):
                for x in range(x0, x1):
                    self.set(x, y, z, value)

    def carve_box(self, x0, y0, z0, x1, y1, z1):
        """Clear box `[x0, x1) x [y0, y1) x [z0, z1)` to 0."""
        self.fill_box(x0, y0, z0, x1, y1, z1, 0)

    def spot_dims(self):
        nx, ny, nz = self.dims
        return (max(0, nx - 1), max(0, ny - 1), max(0, nz - 1))

    def spot_byte(self, sx, sy, sz):
        """Compute the 8-bit corner-occupancy byte for spot `(sx, sy, sz)`."""
        b = 0
        for cy in (0, 1):
            for cz in (0, 1):
                for cx in (0, 1):
                    if self.get(sx + cx, sy + cy, sz + cz):
                        b |= 1 << (cx + 2 * cz + 4 * cy)
        return b

    def spot_entries(self):
        """Yield `(sx, sy, sz, byte, table_entry)` for every spot in the dual grid."""
        snx, sny, snz = self.spot_dims()
        for sy in range(sny):
            for sz in range(snz):
                for sx in range(snx):
                    byte = self.spot_byte(sx, sy, sz)
                    yield (sx, sy, sz, byte, CONFIG_TABLE[byte])
