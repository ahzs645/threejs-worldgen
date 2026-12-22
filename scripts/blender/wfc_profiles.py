"""Canonical WFC tile dimensions, border-profile shells, PBR materials, and read-only module geometry adapter.

All coordinates are authored in Blender Z-up metres (`X, Y in [-1.5, 1.5]`, `Z in [0.0, 3.2]`).
Blender's glTF exporter (`export_yup=True`) maps Blender `(x, y, z)` -> glTF `(x, z, -y)`:
  - `px` (+X_g) <-> +X_b = +1.50
  - `nx` (-X_g) <-> -X_b = -1.50
  - `pz` (+Z_g) <-> -Y_b = -1.50   (canonical front facade face; matches toon_kit.FACE = -0.5)
  - `nz` (-Z_g) <-> +Y_b = +1.50   (canonical interior back face)
  - `py` (+Y_g) <-> +Z_b = +3.20   (top)
  - `ny` (-Y_g) <->  Z_b =  0.00   (bottom)

Rotation `r` CCW quarter-turns about +Y_g equals `rotation_euler.z = r * pi/2` in Blender.
"""

import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import toon_kit as K  # noqa: E402

# ---- Binding cell & architectural profile constants (metres) --------------------------------------------------------

CELL_W = 3.0
CELL_H = 3.2
HALF_W = CELL_W * 0.5            # 1.50 m
WALL_INSET = 0.25                # exterior wall plane sits 25 cm inside cell boundary so sills/cornices/eaves stay in-cell
WALL_FACE = -HALF_W + WALL_INSET # -1.25 m (front wall plane on pz / -Y_b)
WALL_PIER_X = HALF_W - 0.08      # 1.42 m (outer 8 cm solid masonry flank guarantees identical px/nx cross-sections)
WALL_CORE_Y = -0.50              # solid interior backing starts behind recessed room boxes (which end <= -0.55 m)

# Flat roof profile constants
ROOF_DECK_H = 0.20               # flat roof deck top Z
PARAPET_THICK = 0.30             # masonry parapet wall thickness (-1.25 .. -0.95)
PARAPET_TOP_Z = 0.84             # masonry parapet top Z
COPING_TOP_Z = 0.92              # stone coping top Z

# Pitched roof profile constants (6:12 pitch = 0.50, 26.57 deg)
ROOF_EAVE_Z = 0.10               # top of roof surface at outermost eave edge (d = 0.0, i.e. -1.50)
ROOF_PITCH = 0.50                # rise / run
ROOF_SOFFIT_Z = 0.02             # underside of eave overhang at d in [0, 0.25]
Z_SLOPE1 = ROOF_EAVE_Z + CELL_W * ROOF_PITCH            # 1.60 m (level-1 slope edge at d = 3.0 m)
Z_RIDGE = Z_SLOPE1 + HALF_W * ROOF_PITCH                # 2.35 m (3-wide roof ridge peak)
RIDGE_CAP_H = 0.07               # raised ridge/hip tile cap thickness

# Vertical boundary clearance for projecting exterior bands so py/ny footprints at Z=0 and Z=3.2 remain exact.
# 0.002 m sits strictly above SLICE_INSET = 0.0005 m while closing the 2 cm black slot between vertical courses!
BAND_Z_EPS = 0.002


# ---- Shared cell-periodic PBR material palette (tile periods divide 3.0 m / 3.2 m cleanly) --------------------------

def make_wfc_materials():
    """Return shared GLB-safe baked PBR materials with cell-commensurate metric tile periods."""
    P = K.palette()
    M = dict(P)
    # Wall tile periods divide 3.0 m x 3.2 m cleanly => zero texture seams across borders!
    # Dressed limestone uses `concrete_panel` / `concrete` (fine brushed stone grain, zero small-brick cobbles).
    M["base_masonry"] = K.mat(
        "WFC Base Limestone", (0.58, 0.54, 0.47), rough=0.78,
        ashlar=((0.44, 0.41, 0.36), 1.0), archetype="concrete_panel", tile=(0.75, 0.533333), weathering=0.32,
    )
    M["brick"] = K.mat(
        "WFC Historic Brick", (0.28, 0.115, 0.075), rough=0.80,
        brick=((0.56, 0.52, 0.46), 6.0), tile=(1.5, 1.6), weathering=0.38,
    )
    M["limestone"] = K.mat(
        "WFC Civic Limestone", (0.64, 0.59, 0.49), rough=0.74,
        ashlar=((0.50, 0.46, 0.39), 1.0), archetype="concrete_panel", tile=(0.75, 0.533333), weathering=0.28,
    )
    M["clapboard"] = K.mat(
        "WFC Clapboard Cream", (0.72, 0.70, 0.65), rough=0.62,
        siding=((0.56, 0.54, 0.50), 1.0), tile=(1.5, 1.6), weathering=0.25,
    )
    M["trim_stone"] = K.mat(
        "WFC Carved Limestone", (0.67, 0.63, 0.54), rough=0.74,
        archetype="concrete", tile=(1.5, 1.6), weathering=0.22,
    )
    M["trim_white"] = K.mat(
        "WFC Trim Paint", (0.72, 0.70, 0.65), rough=0.50,
        archetype="stucco", tile=(1.5, 1.6), weathering=0.18,
    )
    M["shingles"] = K.mat(
        "WFC Roof Slate Shingles", (0.17, 0.18, 0.21), rough=0.82,
        paving=((0.11, 0.12, 0.14), 1.5), archetype="shingles", tile=(1.5, 1.5), weathering=0.35,
    )
    import cfg_kit as CK  # noqa: E402
    M["roof_deck"] = CK.make_roof_ballast_material("WFC Roof Gravel Deck", tile=(3.0, 3.0))
    M["roof_flash"] = K.mat(
        "WFC Zinc Flashing", (0.28, 0.30, 0.33), rough=0.42, metal=0.78,
        archetype="metal", tile=(1.5, 1.5), weathering=0.35,
    )
    M["iron"] = K.mat(
        "WFC Wrought Iron", (0.06, 0.065, 0.072), rough=0.48, metal=0.75,
        archetype="metal", tile=(1.5, 1.5), weathering=0.32,
    )
    M["shutter_green"] = K.mat(
        "WFC Shutter Forest", (0.10, 0.22, 0.15), rough=0.58,
        archetype="wood", tile=(1.2, 1.2), weathering=0.25,
    )
    M["door_wood"] = K.mat(
        "WFC Door Mahogany", (0.24, 0.12, 0.065), rough=0.46, coat=0.20,
        archetype="wood", tile=(1.2, 1.2), weathering=0.22,
    )
    M["door_green"] = K.mat(
        "WFC Door Heritage Green", (0.08, 0.20, 0.14), rough=0.44, coat=0.20,
        archetype="wood", tile=(1.2, 1.2), weathering=0.20,
    )
    M["awning_red"] = K.mat(
        "WFC Awning Burgundy", (0.31, 0.082, 0.082), rough=0.86, sheen=0.35,
        archetype="stucco", tile=(1.2, 1.2), weathering=0.40,
    )
    M["awning_cream"] = K.mat(
        "WFC Awning Canvas", (0.66, 0.61, 0.52), rough=0.88, sheen=0.35,
        archetype="stucco", tile=(1.2, 1.2), weathering=0.36,
    )
    M["terracotta"] = K.mat(
        "WFC Terracotta", (0.44, 0.20, 0.12), rough=0.76,
        archetype="concrete", tile=(1.5, 1.5), weathering=0.30,
    )
    M["interior_core"] = K.mat(
        "WFC Solid Core", (0.14, 0.13, 0.12), rough=0.92,
        archetype="concrete", tile=(1.5, 1.6), weathering=0.10, tex_size=256,
    )
    M["copper"] = K.mat(
        "WFC Copper Patina", (0.22, 0.38, 0.31), rough=0.46, metal=0.68,
        archetype="metal", tile=(1.5, 1.5), weathering=0.35,
    )
    return M


# ---- Geometry utilities ---------------------------------------------------------------------------------------------

def clear_boundary_bevel(p, eps=0.008):
    """Force bevel_weight_edge = 0 and sharp edges on any edge touching a cell boundary plane.

    Prevents bevel modifiers from pinching or creating visible grooves across adjacent tile borders.
    """
    bw = p.bw
    for e in p.bm.edges:
        v0, v1 = e.verts[0].co, e.verts[1].co
        on_x = (abs(abs(v0.x) - HALF_W) < eps) and (abs(abs(v1.x) - HALF_W) < eps)
        on_y = (abs(abs(v0.y) - HALF_W) < eps) and (abs(abs(v1.y) - HALF_W) < eps)
        on_z0 = (abs(v0.z) < eps) and (abs(v1.z) < eps)
        on_z1 = (abs(v0.z - CELL_H) < eps) and (abs(v1.z - CELL_H) < eps)
        if on_x or on_y or on_z0 or on_z1:
            e[bw] = 0.0
            e.smooth = False


def apply_world_metric_uvs(p, slope_roof_mats=None):
    """Write cell-centered metre-scale UVs (1 UV unit = 1 m) on every face.

    For sloped roof faces carrying `slope_roof_mats`, project U along the horizontal eave and V
    along the horizontal run (exact match across hips, valleys, eaves, and ridges).
    """
    uv_layer = p.uv
    roof_mis = set()
    if slope_roof_mats:
        for m in slope_roof_mats:
            if m in p.mats:
                roof_mis.add(p.mats.index(m))

    for f in p.bm.faces:
        f.normal_update()
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        if f.material_index in roof_mis and az > 0.15 and (ax > 0.08 or ay > 0.08):
            # Sloped roof face: U along eave, V along plan run so shingle courses match across all tiles
            h_len = math.hypot(n.x, n.y)
            ux, uy = -n.y / h_len, n.x / h_len
            vx, vy = -n.x / h_len, -n.y / h_len
            for loop in f.loops:
                co = loop.vert.co
                u = co.x * ux + co.y * uy
                v = co.x * vx + co.y * vy
                loop[uv_layer].uv = (u, v)
        elif az >= ax and az >= ay:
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


def add_poly_prism(p, pts_xy, z0, z1, m, bevel=False):
    """Extrude a CCW 2D XY polygon from z0 to z1 with clean outward normals."""
    if z1 - z0 < 1e-5 or len(pts_xy) < 3:
        return
    p.prism(pts_xy, z0, z1, m, bevel=bevel, plane="XY")


def add_extruded_profile_x(p, prof_yz, x0, x1, m, bevel=False):
    """Extrude a closed 2D (y, z) cross-section along X from x0 to x1."""
    if x1 - x0 < 1e-5 or len(prof_yz) < 3:
        return
    front = [p.bm.verts.new((x0, y, z)) for y, z in prof_yz]
    back = [p.bm.verts.new((x1, y, z)) for y, z in prof_yz]
    faces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
    n = len(prof_yz)
    for i in range(n):
        j = (i + 1) % n
        faces.append(p.bm.faces.new((front[i], back[i], back[j], front[j])))
    bmesh.ops.recalc_face_normals(p.bm, faces=faces)
    p._finish(front + back, m, bevel)


def add_extruded_profile_y(p, prof_xz, y0, y1, m, bevel=False):
    """Extrude a closed 2D (x, z) cross-section along Y from y0 to y1."""
    if y1 - y0 < 1e-5 or len(prof_xz) < 3:
        return
    p.prism(prof_xz, y0, y1, m, bevel=bevel, plane="XZ")


def add_heightfield_solid(p, grid_xy, height_fn, m_top, m_side, m_bot=None, z_base=0.0, z_bot_fn=None):
    """Build a watertight solid over a triangulated XY domain where top Z = height_fn(x, y)
    and bottom Z = z_bot_fn(x, y) if provided else z_base.

    `grid_xy` is a tuple `(xs, ys)` of sorted grid coordinates covering the footprint.
    Each grid cell is split along both diagonals (centered vertex) so hip/valley creases along
    `x = +-y` are represented EXACTLY with zero approximation error!
    """
    xs, ys = grid_xy
    m_bot = m_bot or m_side
    nx, ny = len(xs) - 1, len(ys) - 1
    bot_fn = z_bot_fn if z_bot_fn is not None else (lambda _x, _y: z_base)

    # Helper to deduplicate vertices by rounded coordinates
    vmap = {}

    def get_v(x, y, z):
        key = (round(x, 6), round(y, 6), round(z, 6))
        v = vmap.get(key)
        if v is None:
            v = p.bm.verts.new((x, y, z))
            vmap[key] = v
        return v

    mi_top = p._mi(m_top)
    mi_side = p._mi(m_side)
    mi_bot = p._mi(m_bot)

    created_faces = []

    def add_tri(v0, v1, v2, mi):
        if v0 == v1 or v1 == v2 or v2 == v0:
            return
        try:
            f = p.bm.faces.new((v0, v1, v2))
            f.material_index = mi
            f.smooth = False
            created_faces.append(f)
        except ValueError:
            pass

    def add_quad(v0, v1, v2, v3, mi):
        pts = [v0, v1, v2, v3]
        uniq = []
        for v in pts:
            if not uniq or v != uniq[-1]:
                uniq.append(v)
        if len(uniq) > 1 and uniq[0] == uniq[-1]:
            uniq.pop()
        if len(uniq) < 3:
            return
        try:
            f = p.bm.faces.new(uniq)
            f.material_index = mi
            f.smooth = False
            created_faces.append(f)
        except ValueError:
            pass

    # Top and bottom surfaces (4 triangles per sub-cell with midpoint -> exact diagonal creases)
    for i in range(nx):
        x0, x1 = xs[i], xs[i + 1]
        xm = 0.5 * (x0 + x1)
        for j in range(ny):
            y0, y1 = ys[j], ys[j + 1]
            ym = 0.5 * (y0 + y1)
            t00 = get_v(x0, y0, height_fn(x0, y0))
            t10 = get_v(x1, y0, height_fn(x1, y0))
            t11 = get_v(x1, y1, height_fn(x1, y1))
            t01 = get_v(x0, y1, height_fn(x0, y1))
            tm = get_v(xm, ym, height_fn(xm, ym))
            add_tri(t00, t10, tm, mi_top)
            add_tri(t10, t11, tm, mi_top)
            add_tri(t11, t01, tm, mi_top)
            add_tri(t01, t00, tm, mi_top)

            b00 = get_v(x0, y0, bot_fn(x0, y0))
            b10 = get_v(x1, y0, bot_fn(x1, y0))
            b11 = get_v(x1, y1, bot_fn(x1, y1))
            b01 = get_v(x0, y1, bot_fn(x0, y1))
            bm = get_v(xm, ym, bot_fn(xm, ym))
            add_tri(b00, bm, b10, mi_bot)
            add_tri(b10, bm, b11, mi_bot)
            add_tri(b11, bm, b01, mi_bot)
            add_tri(b01, bm, b00, mi_bot)

    # Perimeter vertical walls along all 4 outer edges
    # South edge (y = ys[0]), facing -Y
    y = ys[0]
    for i in range(nx):
        x0, x1 = xs[i], xs[i + 1]
        add_quad(get_v(x0, y, bot_fn(x0, y)), get_v(x1, y, bot_fn(x1, y)),
                 get_v(x1, y, height_fn(x1, y)), get_v(x0, y, height_fn(x0, y)), mi_side)
    # North edge (y = ys[-1]), facing +Y
    y = ys[-1]
    for i in range(nx):
        x0, x1 = xs[i], xs[i + 1]
        add_quad(get_v(x1, y, bot_fn(x1, y)), get_v(x0, y, bot_fn(x0, y)),
                 get_v(x0, y, height_fn(x0, y)), get_v(x1, y, height_fn(x1, y)), mi_side)
    # West edge (x = xs[0]), facing -X
    x = xs[0]
    for j in range(ny):
        y0, y1 = ys[j], ys[j + 1]
        add_quad(get_v(x, y1, bot_fn(x, y1)), get_v(x, y0, bot_fn(x, y0)),
                 get_v(x, y0, height_fn(x, y0)), get_v(x, y1, height_fn(x, y1)), mi_side)
    # East edge (x = xs[-1]), facing +X
    x = xs[-1]
    for j in range(ny):
        y0, y1 = ys[j], ys[j + 1]
        add_quad(get_v(x, y0, bot_fn(x, y0)), get_v(x, y1, bot_fn(x, y1)),
                 get_v(x, y1, height_fn(x, y1)), get_v(x, y0, height_fn(x, y0)), mi_side)

    bmesh.ops.recalc_face_normals(p.bm, faces=created_faces)
    for f in created_faces:
        for e in f.edges:
            e[p.bw] = 0.0
            e.smooth = False
    p._project_uvs(created_faces)


# ---- Canonical horizontal course profiles (exact match across px/nx/pz/nz!) -----------------------------------------

# Each profile is a list of (outward_proj_m, z0, z1, mat_key) strips protruding from WALL_FACE toward -Y_b (or -X_b).
# Note: z0 >= BAND_Z_EPS and z1 <= CELL_H - BAND_Z_EPS so py/ny footprints stay 100% flush to WALL_FACE!
COURSE_PROFILES = {
    "w_base": [
        (0.06, BAND_Z_EPS, 0.42, "trim_stone"),              # ground stone plinth / water-table
        (0.07, 3.02, CELL_H - BAND_Z_EPS, "trim_stone"),     # ground-to-upper stone belt course
    ],
    "w_brick": [
        (0.05, BAND_Z_EPS, 0.12, "trim_stone"),              # subtle bottom stone stringcourse
    ],
    "w_stone": [
        (0.05, BAND_Z_EPS, 0.14, "trim_stone"),              # bottom moulded base
        (0.06, 3.04, CELL_H - BAND_Z_EPS, "trim_stone"),     # top architrave frieze
    ],
    "w_siding": [
        (0.04, BAND_Z_EPS, 0.10, "trim_white"),              # bottom drip trim board
        (0.04, 3.06, CELL_H - BAND_Z_EPS, "trim_white"),     # top frieze trim board
    ],
    "w_cornice": [
        (0.05, BAND_Z_EPS, 0.12, "trim_stone"),              # bottom stringcourse
        (0.09, 2.72, 2.88, "trim_stone"),                    # frieze projection
        (0.17, 2.88, CELL_H - BAND_Z_EPS, "trim_stone"),     # projecting classical cornice crown
    ],
    "w_setback": [
        (0.08, ROOF_DECK_H, 0.36, "trim_stone"),             # stone water-table / flashing curb above terrace deck
    ],
}


def add_wall_courses(p, M, profile_key, x0=-HALF_W, x1=HALF_W, skip_bottom_range=None):
    """Add the canonical exterior horizontal courses along the pz (-Y_b) wall face.

    `skip_bottom_range = (gx0, gx1)` interrupts the bottom plinth across a door or garage opening
    while keeping both ends flush all the way to x0 = -1.50 and x1 = +1.50!
    """
    for proj, z0, z1, mkey in COURSE_PROFILES[profile_key]:
        m = M[mkey]
        if skip_bottom_range is not None and z0 < 0.25 and z1 <= 0.50:
            gx0, gx1 = skip_bottom_range
            if gx0 > x0 + 1e-4:
                p.box((x0, WALL_FACE - proj, z0), (gx0, WALL_FACE + 0.02, z1), m, bevel=False)
            if x1 > gx1 + 1e-4:
                p.box((gx1, WALL_FACE - proj, z0), (x1, WALL_FACE + 0.02, z1), m, bevel=False)
        else:
            p.box((x0, WALL_FACE - proj, z0), (x1, WALL_FACE + 0.02, z1), m, bevel=False)


def add_outer_corner_courses(p, M, profile_key):
    """Wrap canonical horizontal courses cleanly around an outer convex corner (exterior on pz and nx)."""
    for proj, z0, z1, mkey in COURSE_PROFILES[profile_key]:
        m = M[mkey]
        # Front (-Y) run including mitered corner square
        p.box((WALL_FACE - proj, WALL_FACE - proj, z0), (HALF_W, WALL_FACE + 0.02, z1), m, bevel=False)
        # Left (-X) run behind the corner square up to +Y
        p.box((WALL_FACE - proj, WALL_FACE + 0.02, z0), (WALL_FACE + 0.02, HALF_W, z1), m, bevel=False)


def add_inner_corner_courses(p, M, profile_key):
    """Miter canonical horizontal courses cleanly inside a concave inner corner (notch at [-1.5, -1.25]^2)."""
    for proj, z0, z1, mkey in COURSE_PROFILES[profile_key]:
        m = M[mkey]
        # Along X = WALL_FACE from Y = -HALF_W to Y = WALL_FACE
        p.box((WALL_FACE - proj, -HALF_W, z0), (WALL_FACE + 0.02, WALL_FACE + 0.02, z1), m, bevel=False)
        # Along Y = WALL_FACE from X = -HALF_W to X = WALL_FACE - proj
        p.box((-HALF_W, WALL_FACE - proj, z0), (WALL_FACE - proj, WALL_FACE + 0.02, z1), m, bevel=False)


def add_wing_end_courses(p, M, profile_key):
    """Wrap canonical horizontal courses around a 1-cell-wide wing end (exterior on nx, pz, px)."""
    for proj, z0, z1, mkey in COURSE_PROFILES[profile_key]:
        m = M[mkey]
        # Front (-Y) run
        p.box((WALL_FACE - proj, WALL_FACE - proj, z0), (-WALL_FACE + proj, WALL_FACE + 0.02, z1), m, bevel=False)
        # Left (-X) run
        p.box((WALL_FACE - proj, WALL_FACE + 0.02, z0), (WALL_FACE + 0.02, HALF_W, z1), m, bevel=False)
        # Right (+X) run
        p.box((-WALL_FACE - 0.02, WALL_FACE + 0.02, z0), (-WALL_FACE + proj, HALF_W, z1), m, bevel=False)


def add_wing_mid_courses(p, M, profile_key):
    """Add canonical horizontal courses along both exterior sides (nx and px) of a 1-cell narrow wing."""
    for proj, z0, z1, mkey in COURSE_PROFILES[profile_key]:
        m = M[mkey]
        p.box((WALL_FACE - proj, -HALF_W, z0), (WALL_FACE + 0.02, HALF_W, z1), m, bevel=False)
        p.box((-WALL_FACE - 0.02, -HALF_W, z0), (-WALL_FACE + proj, HALF_W, z1), m, bevel=False)


def add_wing_junc_courses(p, M, profile_key):
    """Add canonical horizontal courses around a wing T-junction (wing protrudes toward pz)."""
    for proj, z0, z1, mkey in COURSE_PROFILES[profile_key]:
        m = M[mkey]
        # Left outer notch (-1.50 .. -1.25 along X, facing -Y and +X of wing)
        p.box((-HALF_W, WALL_FACE - proj, z0), (WALL_FACE + 0.02, WALL_FACE + 0.02, z1), m, bevel=False)
        p.box((WALL_FACE - proj, -HALF_W, z0), (WALL_FACE + 0.02, WALL_FACE - proj, z1), m, bevel=False)
        # Right outer notch (+1.25 .. +1.50 along X)
        p.box((-WALL_FACE - 0.02, WALL_FACE - proj, z0), (HALF_W, WALL_FACE + 0.02, z1), m, bevel=False)
        p.box((-WALL_FACE - 0.02, -HALF_W, z0), (-WALL_FACE + proj, WALL_FACE - proj, z1), m, bevel=False)


# ---- Canonical structural wall & fill shells (guarantee exact border cross-sections!) -------------------------------

def add_wall_backing(p, M, wall_mat, z0=0.0, z1=CELL_H, has_center_cutout=True):
    """Build the solid interior backing + flanking piers + top/bottom border seals of a straight wall tile.

    When `has_center_cutout=True`, leaves the central bay (`X in [-WALL_PIER_X, +WALL_PIER_X]`,
    `Y in [WALL_FACE, WALL_CORE_Y]`, `Z in [z0+0.03, z1-0.03]`) open for the copied facade module
    and its real recessed interior room box!
    """
    core_m = M["interior_core"]
    # Solid interior core from Y = WALL_CORE_Y to +HALF_W (matches fill_s on nz!)
    p.box((-HALF_W, WALL_CORE_Y, z0), (HALF_W, HALF_W, z1), core_m, bevel=False)
    # Bottom & top slabs sealing the full vwall_0 footprint on Z=z0 and Z=z1
    p.box((-HALF_W, WALL_FACE, z0), (HALF_W, WALL_CORE_Y, z0 + 0.03), wall_mat, bevel=False)
    p.box((-HALF_W, WALL_FACE, z1 - 0.03), (HALF_W, WALL_CORE_Y, z1), wall_mat, bevel=False)
    if has_center_cutout:
        # Solid flanking masonry piers (X = -1.50..-1.42 and +1.42..+1.50) from WALL_FACE to WALL_CORE_Y
        p.box((-HALF_W, WALL_FACE, z0 + 0.03), (-WALL_PIER_X, WALL_CORE_Y, z1 - 0.03), wall_mat, bevel=False)
        p.box((WALL_PIER_X, WALL_FACE, z0 + 0.03), (HALF_W, WALL_CORE_Y, z1 - 0.03), wall_mat, bevel=False)
    else:
        p.box((-HALF_W, WALL_FACE, z0 + 0.03), (HALF_W, WALL_CORE_Y, z1 - 0.03), wall_mat, bevel=False)


def add_fill_shell(p, M):
    """Solid interior fill cell occupying the exact [-1.5, 1.5] x [-1.5, 1.5] x [0.0, 3.2] volume."""
    p.box((-HALF_W, -HALF_W, 0.0), (HALF_W, HALF_W, CELL_H), M["interior_core"], bevel=False)


def add_outer_corner_shell(p, M, wall_mat, z0=0.0, z1=CELL_H):
    """Solid outer convex corner masonry body (`X in [-1.25, +1.50], Y in [-1.25, +1.50]`)."""
    # Exterior masonry wrap (front & left faces) + interior core
    p.box((WALL_FACE, WALL_FACE, z0), (HALF_W, HALF_W, z1), wall_mat, bevel=False)


def add_inner_corner_shell(p, M, wall_mat, z0=0.0, z1=CELL_H):
    """Solid concave inner corner masonry body (`[-1.50, +1.50]^2 \\ [-1.50, -1.25)^2`)."""
    # Split cleanly into two abutting boxes so there is zero overlap and exact concave L-shape
    p.box((WALL_FACE, -HALF_W, z0), (HALF_W, HALF_W, z1), wall_mat, bevel=False)
    p.box((-HALF_W, WALL_FACE, z0), (WALL_FACE, HALF_W, z1), wall_mat, bevel=False)


def add_wing_end_shell(p, M, wall_mat, z0=0.0, z1=CELL_H):
    """Solid 1-cell wing end masonry body (`X in [-1.25, +1.25], Y in [-1.25, +1.50]`)."""
    p.box((WALL_FACE, WALL_FACE, z0), (-WALL_FACE, HALF_W, z1), wall_mat, bevel=False)


def add_wing_mid_shell(p, M, wall_mat, z0=0.0, z1=CELL_H):
    """Solid 1-cell narrow wing middle body (`X in [-1.25, +1.25], Y in [-1.50, +1.50]`)."""
    p.box((WALL_FACE, -HALF_W, z0), (-WALL_FACE, HALF_W, z1), wall_mat, bevel=False)


def add_wing_junc_shell(p, M, wall_mat, z0=0.0, z1=CELL_H):
    """Solid wing-to-facade T-junction body (main wall + protruding wing neck)."""
    p.box((-HALF_W, WALL_FACE, z0), (HALF_W, HALF_W, z1), wall_mat, bevel=False)
    p.box((WALL_FACE, -HALF_W, z0), (-WALL_FACE, WALL_FACE, z1), wall_mat, bevel=False)


# ---- Read-only module geometry copy & adaptation engine -------------------------------------------------------------

def copy_module_facade(
    dst_part,
    builder_fn,
    label,
    *,
    mat_remap=None,
    sx=2.84,
    sy_front=1.15,
    sy_back=2.15,
    z0_out=0.0,
    sz=CELL_H,
    clip_x=WALL_PIER_X,
    clip_y_min=-HALF_W + 0.005,
    clip_y_max=WALL_CORE_Y - 0.005,
    clip_z_min=0.002,
    clip_z_max=CELL_H - 0.002,
    drop_aprons=True,
    drop_bottom_band_z=0.045,
    drop_top_band_z=None,
    drop_edge_pilasters=False,
    drop_clapboard_laps=False,
    offset_y=0.0,
):
    """Invoke a read-only building module builder (`building_types`, `suburban_types`, `rural_types`)
    into a temporary `toon_kit.Part`, copy its evaluated geometry (including cut-out openings, glass,
    and recessed interior rooms), adapt coordinates to the WFC cell, clip safely inside the cell,
    and merge into `dst_part`.
    """
    tmp = K.Part()
    builder_fn(tmp)
    tmp._build_slabs()
    tmp._build_interiors(label)
    tmp.bm.normal_update()

    # 1. Drop unwanted external aprons (driveways/walkways), redundant unit-cell border bands,
    #    stray unit-cell boundary pilasters, or 3D clapboard ledges that would stop short of tile borders.
    to_delete = set()
    for f in tmp.bm.faces:
        zs = [v.co.z for v in f.verts]
        ys = [v.co.y for v in f.verts]
        xs = [v.co.x for v in f.verts]
        if drop_aprons and min(ys) < K.FACE - 0.45 and max(zs) < 0.05:
            to_delete.add(f)
            continue
        if drop_bottom_band_z is not None:
            # Strip full-width protruding unit-cell bottom bands (replaced by canonical socket courses)
            if (max(zs) <= drop_bottom_band_z + 1e-3 and min(ys) < K.FACE - 0.004
                    and (max(xs) - min(xs)) > 0.95):
                to_delete.add(f)
                continue
        if drop_top_band_z is not None:
            if (min(zs) >= drop_top_band_z - 1e-3 and min(ys) < K.FACE - 0.004
                    and (max(xs) - min(xs)) > 0.95):
                to_delete.add(f)
                continue
        if drop_edge_pilasters:
            # Strip vertical unit-cell boundary pilasters sitting near x = +-0.5
            if min(ys) < K.FACE - 0.004 and (max(xs) < -0.43 or min(xs) > 0.43):
                to_delete.add(f)
                continue
        if drop_clapboard_laps:
            # Strip thin protruding horizontal 3D clapboard strips (rely on continuous metric-UV siding)
            if (min(ys) < K.FACE - 0.004 and min(ys) > K.FACE - 0.018
                    and (max(zs) - min(zs)) < 0.025 and (max(xs) - min(xs)) > 0.08):
                to_delete.add(f)
                continue
    if to_delete:
        bmesh.ops.delete(tmp.bm, geom=list(to_delete), context="FACES")

    # 2. Transform unit-cell coordinates into WFC tile-cell metres
    face_y = K.FACE
    for v in tmp.bm.verts:
        x, y, z = v.co.x, v.co.y, v.co.z
        nx = x * sx
        dy = y - face_y
        if dy < 0.0:
            ny = WALL_FACE + offset_y + dy * sy_front
        else:
            ny = WALL_FACE + offset_y + dy * sy_back
        nz = z0_out + z * sz
        v.co = Vector((nx, ny, nz))

    # 3. Bisect-clip cleanly to cell interior bounds so nothing ever crosses tile borders or cores
    planes = [
        ((clip_x, 0.0, 0.0), (1.0, 0.0, 0.0)),
        ((-clip_x, 0.0, 0.0), (-1.0, 0.0, 0.0)),
        ((0.0, clip_y_max, 0.0), (0.0, 1.0, 0.0)),
        ((0.0, clip_y_min, 0.0), (0.0, -1.0, 0.0)),
        ((0.0, 0.0, clip_z_max), (0.0, 0.0, 1.0)),
        ((0.0, 0.0, clip_z_min), (0.0, 0.0, -1.0)),
    ]
    for pco, pno in planes:
        geom = list(tmp.bm.verts) + list(tmp.bm.edges) + list(tmp.bm.faces)
        if not geom:
            break
        bmesh.ops.bisect_plane(
            tmp.bm,
            geom=geom,
            dist=1e-5,
            plane_co=pco,
            plane_no=pno,
            use_snap_center=False,
            clear_outer=True,
            clear_inner=False,
        )

    # 4. Copy vertices, faces, bevel weights, and remapped materials into dst_part
    mat_remap = mat_remap or {}
    mi_map = {}
    for src_mi, src_m in enumerate(tmp.mats):
        mapped = mat_remap.get(src_m, mat_remap.get(src_m.name, src_m))
        mi_map[src_mi] = dst_part._mi(mapped)

    v_map = {}
    for v in tmp.bm.verts:
        v_map[v] = dst_part.bm.verts.new(v.co)

    src_bw = tmp.bw
    dst_bw = dst_part.bw
    copied_faces = []
    for f in tmp.bm.faces:
        verts = [v_map[v] for v in f.verts]
        if len(set(verts)) < 3:
            continue
        try:
            nf = dst_part.bm.faces.new(verts)
        except ValueError:
            continue
        nf.material_index = mi_map[f.material_index]
        nf.smooth = f.smooth
        copied_faces.append(nf)

    for e in tmp.bm.edges:
        nv0, nv1 = v_map.get(e.verts[0]), v_map.get(e.verts[1])
        if nv0 and nv1 and nv0 != nv1:
            de = dst_part.bm.edges.get((nv0, nv1))
            if de is not None:
                de[dst_bw] = e[src_bw]
                de.smooth = e.smooth

    tmp.bm.free()
    dst_part._project_uvs(copied_faces)
    return copied_faces


def copy_object_mesh(dst_part, src_obj, *, scale=(1.0, 1.0, 1.0), offset=(0.0, 0.0, 0.0), rot_z=0.0, mat_remap=None):
    """Copy mesh geometry from an existing Blender object (e.g., rooftop clutter) into `dst_part`."""
    bm_src = bmesh.new()
    bm_src.from_mesh(src_obj.data)
    mtx = (
        Matrix.Translation(offset)
        @ Matrix.Rotation(rot_z, 4, "Z")
        @ Matrix.Diagonal((scale[0], scale[1], scale[2], 1.0))
    )
    bmesh.ops.transform(bm_src, matrix=mtx, verts=bm_src.verts)

    mat_remap = mat_remap or {}
    mi_map = {}
    for src_mi, src_m in enumerate(src_obj.data.materials):
        if src_m is None:
            continue
        mapped = mat_remap.get(src_m, mat_remap.get(src_m.name, src_m))
        mi_map[src_mi] = dst_part._mi(mapped)

    v_map = {v: dst_part.bm.verts.new(v.co) for v in bm_src.verts}
    copied_faces = []
    for f in bm_src.faces:
        verts = [v_map[v] for v in f.verts]
        if len(set(verts)) < 3:
            continue
        try:
            nf = dst_part.bm.faces.new(verts)
        except ValueError:
            continue
        nf.material_index = mi_map.get(f.material_index, 0)
        nf.smooth = f.smooth
        copied_faces.append(nf)
    bm_src.free()
    dst_part._project_uvs(copied_faces)
    return copied_faces


# ---- Architectural detail helpers (quoins, cornices, roof decks, pitched roofs) ------------------------------------

def add_corner_quoins(p, M, z0=0.44, z1=3.00, n=7, mat_key="trim_stone"):
    """Carved alternating limestone quoins along the convex outer corner (-1.25, -1.25)."""
    m = M[mat_key]
    step = (z1 - z0) / n
    for i in range(n):
        zb = z0 + i * step + 0.015
        zt = z0 + (i + 1) * step - 0.015
        lx = 0.36 if i % 2 == 0 else 0.22
        ly = 0.22 if i % 2 == 0 else 0.36
        p.box((WALL_FACE - 0.035, WALL_FACE - 0.035, zb), (WALL_FACE + lx, WALL_FACE + 0.02, zt), m, bevel=True)
        p.box((WALL_FACE - 0.035, WALL_FACE + 0.02, zb), (WALL_FACE + 0.02, WALL_FACE + ly, zt), m, bevel=True)


def add_corner_boards(p, M, z0=0.10, z1=3.06, w=0.14, mat_key="trim_white"):
    """Painted vertical timber corner boards along the convex outer corner (-1.25, -1.25)."""
    m = M[mat_key]
    p.box((WALL_FACE - 0.03, WALL_FACE - 0.03, z0), (WALL_FACE + w, WALL_FACE + 0.02, z1), m, bevel=False)
    p.box((WALL_FACE - 0.03, WALL_FACE + 0.02, z0), (WALL_FACE + 0.02, WALL_FACE + w, z1), m, bevel=False)


def add_corner_pilasters(p, M, z0=0.14, z1=3.04, w=0.22, mat_key="trim_stone"):
    """Classical flat pilasters flanking a limestone convex corner."""
    m = M[mat_key]
    p.box((WALL_FACE - 0.045, WALL_FACE - 0.045, z0), (WALL_FACE + w, WALL_FACE + 0.02, z1), m, bevel=True)
    p.box((WALL_FACE - 0.045, WALL_FACE + 0.02, z0), (WALL_FACE + 0.02, WALL_FACE + w, z1), m, bevel=True)
    # Capitals
    p.box((WALL_FACE - 0.07, WALL_FACE - 0.07, z1 - 0.14), (WALL_FACE + w + 0.03, WALL_FACE + 0.02, z1), m, bevel=True)
    p.box((WALL_FACE - 0.07, WALL_FACE + 0.02, z1 - 0.14), (WALL_FACE + 0.02, WALL_FACE + w + 0.03, z1), m, bevel=True)


def add_inner_corner_trim(p, M, z0=0.10, z1=3.06, mat_key="trim_stone"):
    """Vertical fillet trim / rainwater leader neatly tucked into the concave inner corner."""
    m = M[mat_key]
    p.box((WALL_FACE - 0.03, WALL_FACE - 0.03, z0), (WALL_FACE + 0.02, WALL_FACE + 0.02, z1), m, bevel=False)


def add_cornice_brackets(p, M, x0=-1.30, x1=1.30, n=4):
    """Carved stone modillion brackets tucked under the projecting cornice crown."""
    m = M["trim_stone"]
    for i in range(n):
        x = x0 + (x1 - x0) * (i + 0.5) / n
        p.box((x - 0.055, WALL_FACE - 0.15, 2.58), (x + 0.055, WALL_FACE + 0.01, 2.88), m, bevel=True)


def add_flat_roof_parapet_run_pz(p, M, x0=-HALF_W, x1=HALF_W):
    """Canonical flat roof parapet + stone coping + cornice lip along the pz (-Y_b) edge.

    Cornice lip covers Z in [BAND_Z_EPS, ROOF_DECK_H] so gravel roof_deck never peeks out on exterior faces!
    """
    # Cornice lip below parapet (covers full slab height up to ROOF_DECK_H)
    p.box((x0, WALL_FACE - 0.15, BAND_Z_EPS), (x1, WALL_FACE + 0.02, ROOF_DECK_H), M["trim_stone"], bevel=False)
    # Brick parapet wall (Y in [-1.25, -0.95], Z in [0.0, 0.84] — hides slab edge on outer face!)
    p.box((x0, WALL_FACE, 0.0), (x1, WALL_FACE + PARAPET_THICK, PARAPET_TOP_Z), M["brick"], bevel=False)
    # Stone coping cap (Y in [-1.33, -0.91], Z in [0.84, 0.92])
    p.box((x0, WALL_FACE - 0.08, PARAPET_TOP_Z), (x1, WALL_FACE + PARAPET_THICK + 0.04, COPING_TOP_Z), M["trim_stone"], bevel=False)


def add_eave_fascia_gutter_pz(p, M, x0=-HALF_W, x1=HALF_W):
    """Canonical eave soffit, fascia board, and half-round metal gutter along pz (Y in [-1.50, -1.25])."""
    # Fascia board at outer edge Y = -1.50..-1.46
    p.box((x0, -HALF_W, ROOF_SOFFIT_Z), (x1, -HALF_W + 0.04, ROOF_EAVE_Z + 0.02), M["trim_white"], bevel=False)
    # Horizontal eave soffit closing underside from Y = -1.46 to WALL_FACE (-1.25)
    p.box((x0, -HALF_W + 0.04, ROOF_SOFFIT_Z), (x1, WALL_FACE + 0.02, ROOF_SOFFIT_Z + 0.04), M["trim_white"], bevel=False)
    # Wall top frieze plate sitting on Z = 0.00..ROOF_EAVE_Z + 0.125
    p.box((x0, WALL_FACE, 0.0), (x1, WALL_FACE + 0.08, ROOF_EAVE_Z + WALL_INSET * ROOF_PITCH), M["trim_white"], bevel=False)
    # Subtle dark zinc gutter lip tucked at Y = -1.50..-1.45, Z = 0.04..0.10
    p.box((x0, -HALF_W, 0.03), (x1, -HALF_W + 0.05, 0.095), M["roof_flash"], bevel=False)


def add_eave_fascia_gutter_nx(p, M, y0=-HALF_W, y1=HALF_W):
    """Canonical eave soffit, fascia board, and gutter along nx (X in [-1.50, -1.25])."""
    p.box((-HALF_W, y0, ROOF_SOFFIT_Z), (-HALF_W + 0.04, y1, ROOF_EAVE_Z + 0.02), M["trim_white"], bevel=False)
    p.box((-HALF_W + 0.04, y0, ROOF_SOFFIT_Z), (WALL_FACE + 0.02, y1, ROOF_SOFFIT_Z + 0.04), M["trim_white"], bevel=False)
    p.box((WALL_FACE, y0, 0.0), (WALL_FACE + 0.08, y1, ROOF_EAVE_Z + WALL_INSET * ROOF_PITCH), M["trim_white"], bevel=False)
    p.box((-HALF_W, y0, 0.03), (-HALF_W + 0.05, y1, 0.095), M["roof_flash"], bevel=False)


def add_ridge_cap_beam(
    p, M, pt0, pt1, half_w=0.10, h=RIDGE_CAP_H, valley=False,
    taper_a=False, taper_b=False, taper_len=0.18, clip_xy=None,
):
    """Sloped or horizontal zinc/slate ridge, hip, or valley flashing beam running from 3D `pt0` to `pt1`.

    For ridges and hips (`valley=False`), the cross-section forms a saddle-skirted flashing cap whose
    outer flanges follow the 6:12 roof pitch and embed cleanly below the shingle plane (eliminating
    the dark air slot under the cap on all `rridge` and hip joins!).
    For valleys (`valley=True`), the sheet-metal valley channel follows the exact diagonal valley slope
    (`ROOF_PITCH / sqrt(2)`) and embeds below the shingle plane so no raised side wings stick out.
    When `taper_a` or `taper_b` is True, that end tapers cleanly flush to the roof plane over `taper_len`
    (trimmed strictly inside `clip_xy` if given) so diagonal hip/valley corner miters never protrude.
    """
    a, b = Vector(pt0), Vector(pt1)
    d = b - a
    length = d.length
    if length < 1e-4:
        return
    u_dir = d.normalized()
    # Horizontal perpendicular in XY
    side = Vector((-u_dir.y, u_dir.x, 0.0))
    if side.length < 1e-4:
        side = Vector((1.0, 0.0, 0.0))
    else:
        side.normalize()
    up = Vector((0.0, 0.0, 1.0))
    is_valley = bool(valley or h <= 0.03)
    slope_perp = ROOF_PITCH / math.sqrt(2.0)

    def _ring_offsets(hw, hh):
        if is_valley:
            # Flush sheet-metal valley flashing hugging the exact 45-deg valley slope (embedded below shingles)
            z_wing = hw * slope_perp
            return [
                -side * hw + up * (z_wing - 0.016),
                up * (-0.018),
                side * hw + up * (z_wing - 0.016),
                side * hw + up * (z_wing + hh * 0.45),
                up * (hh + 0.004),
                -side * hw + up * (z_wing + hh * 0.45),
            ]
        # Saddle-skirted ridge/hip cap: outer shoulder hugs the pitched roof and bottom skirt embeds
        # deep inside the roof solid (covers both 0.50 ridge slope and 0.707 diagonal hip slope!).
        z_sh = -hw * ROOF_PITCH * 0.65 + min(0.022, hh * 0.45)
        z_bot = -(hw * ROOF_PITCH * 1.65 + 0.028)
        return [
            -side * hw + up * z_bot,
            side * hw + up * z_bot,
            side * hw + up * z_sh,
            side * (hw * 0.52) + up * (hh * 0.72),
            up * hh,
            -side * (hw * 0.52) + up * (hh * 0.72),
            -side * hw + up * z_sh,
        ]

    # Build stations along beam, smoothly tapering corner-miter ends flush to the roof plane
    tl = min(float(taper_len), length * 0.35)
    end_hw = min(half_w, 0.016 if is_valley else 0.014)
    end_h = 0.003 if is_valley else 0.004
    stations = []
    if taper_a and tl > 1e-3:
        stations.append((a, end_hw, end_h))
        stations.append((a + u_dir * tl, half_w, h))
    else:
        stations.append((a, half_w, h))
    if taper_b and tl > 1e-3:
        stations.append((b - u_dir * tl, half_w, h))
        stations.append((b, end_hw, end_h))
    else:
        stations.append((b, half_w, h))

    def _clamp_pt(pt):
        if clip_xy is None:
            return pt
        return Vector((
            max(-clip_xy, min(clip_xy, pt.x)),
            max(-clip_xy, min(clip_xy, pt.y)),
            pt.z,
        ))

    rings = []
    for st_pt, hw, hh in stations:
        offs = _ring_offsets(hw, hh)
        rings.append([p.bm.verts.new(_clamp_pt(st_pt + o)) for o in offs])

    faces = [p.bm.faces.new(rings[0][::-1]), p.bm.faces.new(rings[-1])]
    n = len(rings[0])
    for ri in range(len(rings) - 1):
        r0, r1 = rings[ri], rings[ri + 1]
        for i in range(n):
            j = (i + 1) % n
            faces.append(p.bm.faces.new((r0[i], r0[j], r1[j], r1[i])))
    bmesh.ops.recalc_face_normals(p.bm, faces=faces)
    p._finish([v for r in rings for v in r], M["roof_flash"], False)


def add_pitched_roof_slab_over_grid(p, M, xs, ys, height_fn, wall_mat, wall_min_x=None, wall_min_y=None):
    """Build a watertight pitched roof tile with EXACT exterior border profile.

    Over the solid wall footprint `[wall_min_x, HALF_W] x [wall_min_y, HALF_W]`, the attic masonry
    reaches from `Z = 0.0` up to `height_fn(x, y)`. Over any eave overhang strip outside `wall_min_*`,
    the roof deck has thickness `0.14 m` down to `max(ROOF_SOFFIT_Z, height_fn(x, y) - 0.14)`.
    """
    wmx = -HALF_W if wall_min_x is None else wall_min_x
    wmy = -HALF_W if wall_min_y is None else wall_min_y

    # Ensure split lines exist at wmx and wmy
    xs_full = sorted(set(xs) | {wmx})
    ys_full = sorted(set(ys) | {wmy})

    # Partition into rectangular sub-domains:
    # 1) Solid wall/attic body: [wmx, HALF_W] x [wmy, HALF_W], z_base = 0.0
    xs_in = [x for x in xs_full if x >= wmx - 1e-6]
    ys_in = [y for y in ys_full if y >= wmy - 1e-6]
    add_heightfield_solid(p, (xs_in, ys_in), height_fn, M["shingles"], wall_mat, M["interior_core"], z_base=0.0)

    # 2) Overhang roof slabs outside wmx / wmy (from z_base = ROOF_SOFFIT_Z up to height_fn)
    if wmy > -HALF_W + 1e-4:
        ys_ov = [y for y in ys_full if y <= wmy + 1e-6]
        add_heightfield_solid(p, (xs_full, ys_ov), height_fn, M["shingles"], M["trim_white"], M["trim_white"], z_base=ROOF_SOFFIT_Z)
    if wmx > -HALF_W + 1e-4:
        xs_ov = [x for x in xs_full if x <= wmx + 1e-6]
        add_heightfield_solid(p, (xs_ov, ys_in), height_fn, M["shingles"], M["trim_white"], M["trim_white"], z_base=ROOF_SOFFIT_Z)
