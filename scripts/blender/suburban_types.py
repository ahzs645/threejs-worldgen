"""Suburban building types: six house styles, a supermarket and an RV-park office.

Same contract as building_types.py (unit-cell modules, one dict of slot builders per type) and the same
gradient-descent Geometry Nodes group, so footprints, wings and gable/hip roofs come for free. Houses add a
`garage` slot: the front-left ground bay on lots at least three bays wide.

All wall dressings (wainscots, stone bases, water-table ledges, log courses) cut cleanly around every registered
opening (R9), pitched-roof trim integrates with gd_building.py's generated eaves/soffits/fascia/gutters/rakes (R8),
and openings/railings follow real-world architectural dimensions (R11, R22-R29).
"""

import math

import bmesh
import bpy
from mathutils import Matrix, Vector

from building_types import column, flat_roof
from toon_kit import FACE, REVEAL, band, door, interior_palette, mat, shape, slab, window


DRIVE = 2.6  # driveway and walkway length in cells: front setback plus the sidewalk (suburbs.py)


# ---- shared GLB-safe PBR helpers & opening-aware geometry ------------------------------------------------------------

def shingles(name, rgb, tile=None):
    return mat(name, rgb, rough=0.85, archetype="shingles", tile=tile, weathering=0.42)


def dress_slab(p, m, z0, z1, out=0.022, x0=-0.502, x1=0.502, back=0.02):
    """Exterior masonry/wainscot/base/ledge layer that automatically cuts around every registered opening (R9)."""
    p.slabs.append((x0, x1, z0, z1, FACE - out, FACE + back, m))


def _cut_spans(p, x0, x1, z0, z1, pad_x=0.0):
    """Return unblocked X intervals along [x0, x1] after subtracting all registered holes overlapping [z0, z1] (R9)."""
    spans = [(x0, x1)]
    for _kind, cx, hz0, hw, hh in p.holes:
        if hz0 + hh <= z0 + 1e-4 or hz0 >= z1 - 1e-4:
            continue
        hx0, hx1 = cx - hw * 0.5 - pad_x, cx + hw * 0.5 + pad_x
        nxt = []
        for a, b in spans:
            if hx1 <= a + 1e-4 or hx0 >= b - 1e-4:
                nxt.append((a, b))
            else:
                if hx0 - a > 1e-3:
                    nxt.append((a, hx0))
                if b - hx1 > 1e-3:
                    nxt.append((hx1, b))
        spans = nxt
    return spans


def _tube(p, a, b, r, m, seg=8, r2=None, bevel=False):
    """Sloped cylinder/strut between 3D points `a` and `b`."""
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


def _driveway_mats():
    conc = mat("Driveway Concrete", (0.46, 0.45, 0.42), rough=0.88, archetype="concrete",
               paving=((0.34, 0.33, 0.31), 1.0), weathering=0.38)
    tire = mat("Driveway Tire Wear", (0.425, 0.415, 0.39), rough=0.80, archetype="concrete", weathering=0.44)
    joint = mat("Concrete Joint Dark", (0.32, 0.31, 0.29), rough=0.92, archetype="concrete", weathering=0.40)
    return conc, tire, joint


def _walkway_mats():
    conc = mat("Walkway Concrete", (0.50, 0.49, 0.46), rough=0.86, archetype="concrete",
               paving=((0.38, 0.37, 0.35), 1.0), weathering=0.32)
    joint = mat("Concrete Joint Dark", (0.32, 0.31, 0.29), rough=0.92, archetype="concrete", weathering=0.40)
    return conc, joint


def driveway(p, w=1.18):
    """Brushed concrete driveway with scored control joints, street apron flare, and subtle tire-track wear."""
    conc, tire, joint = _driveway_mats()
    hw = w * 0.5
    # Main concrete slab + street curb apron flare (bevel=False prevents harden_normals inversion on thin slabs)
    p.box((-hw, FACE - DRIVE, -0.022), (hw, FACE + 0.01, 0.008), conc, bevel=False)
    p.box((-hw - 0.07, FACE - DRIVE, -0.022), (hw + 0.07, FACE - DRIVE + 0.24, 0.006), conc, bevel=False)
    # Scored transverse control joints every ~0.52 cells (~1.8 m) and longitudinal centerline joint
    for i in range(1, 5):
        y = FACE - i * (DRIVE / 5.0)
        p.box((-hw + 0.005, y - 0.0025, 0.004), (hw - 0.005, y + 0.0025, 0.0088), joint, bevel=False)
    p.box((-0.0025, FACE - DRIVE + 0.01, 0.004), (0.0025, FACE - 0.01, 0.0088), joint, bevel=False)
    # Subtle tire-track wear strips (low-contrast weathered concrete)
    for tx in (-0.24, 0.24):
        p.box((tx - 0.08, FACE - DRIVE + 0.10, 0.0078), (tx + 0.08, FACE - 0.08, 0.0086), tire, bevel=False)


def walkway(p, w=0.34):
    """Scored brushed-concrete front walkway with control joints."""
    conc, joint = _walkway_mats()
    hw = w * 0.5
    p.box((-hw, FACE - DRIVE, -0.022), (hw, FACE + 0.01, 0.008), conc, bevel=False)
    for i in range(1, 7):
        y = FACE - i * (DRIVE / 7.0)
        p.box((-hw + 0.004, y - 0.0022, 0.004), (hw - 0.004, y + 0.0022, 0.0088), joint, bevel=False)


def corner_board(m, r=0.04, downspout=None):
    """Vertical exterior corner trim board with optional metal downspout, brackets, and ground elbow."""
    def _build(p):
        p.box((-0.5 - r, -0.5 - r, 0.0), (-0.5 + r, -0.5 + r, 1.0), m)
        if downspout is not None:
            dx, dy = -0.5 - r - 0.016, -0.5 - r * 0.25
            # Vertical rectangular downspout leader + wall straps + bottom splash elbow
            p.box((dx - 0.012, dy - 0.012, 0.045), (dx + 0.012, dy + 0.012, 0.99), downspout, bevel=False)
            for sz in (0.24, 0.62, 0.92):
                p.box((dx - 0.016, dy - 0.016, sz - 0.008), (-0.5 - r + 0.004, dy + 0.016, sz + 0.008),
                      downspout, bevel=False)
            # Bottom outward splash elbow resting above grade
            p.box((dx - 0.042, dy - 0.012, 0.018), (dx + 0.012, dy + 0.012, 0.052), downspout, bevel=False)
    return _build


def frieze_eave(p, fascia, gutter=None, h=0.055, out=0.022, bed_m=None):
    """Wall-top frieze board that supplies Trim & Gutter materials to gd_building.py without duplicating gutters."""
    p.box((-0.502, FACE - out, 1.0 - h), (0.502, FACE + 0.02, 1.0), fascia)
    if bed_m is not None:
        p.box((-0.502, FACE - out - 0.012, 1.0 - h - 0.014), (0.502, FACE + 0.01, 1.0 - h), bed_m)
    if gutter is not None and gutter != fascia:
        # Slim concealed metal drip flashing strip registers `gutter` as mats[1] for gd_building.py's Gutter Material
        p.box((-0.50, FACE - out - 0.004, 0.992), (0.50, FACE + 0.01, 1.0), gutter, bevel=False)


def coach_lantern(p, P, x, z, metal_m=None):
    """Detailed architectural wall-mounted coach lantern (no floating glowing spheres, R3/R22-R25)."""
    metal = metal_m or P["charcoal"]
    # Mounting backplate & wall arm
    p.box((x - 0.016, FACE - 0.012, z - 0.042), (x + 0.016, FACE + 0.008, z + 0.042), metal)
    p.box((x - 0.007, FACE - 0.050, z + 0.016), (x + 0.007, FACE - 0.008, z + 0.028), metal, bevel=False)
    # Tapered pyramid lantern roof cap + small finial
    p.cyl((x, FACE - 0.050, z + 0.032), 0.030, 0.024, metal, seg=6, r2=0.006, bevel=False)
    p.cyl((x, FACE - 0.050, z + 0.054), 0.006, 0.012, metal, seg=6, bevel=False)
    # Recessed frosted/clear glass lantern core framed by slim corner posts and bottom cap
    p.cyl((x, FACE - 0.050, z - 0.032), 0.018, 0.064, P["bulb"], seg=8, bevel=False)
    p.cyl((x, FACE - 0.050, z - 0.042), 0.022, 0.012, metal, seg=6, r2=0.026, bevel=False)
    for sx in (-1, 1):
        for sy in (-1, 1):
            p.box((x + sx * 0.020 - 0.003, FACE - 0.050 + sy * 0.020 - 0.003, z - 0.034),
                  (x + sx * 0.020 + 0.003, FACE - 0.050 + sy * 0.020 + 0.003, z + 0.034), metal, bevel=False)


def gooseneck_lamp(p, P, x, z, metal_m=None):
    """Farmhouse arched gooseneck barn sconce with flared enamel shade and recessed unlit bulb (R26)."""
    metal = metal_m or P["charcoal"]
    # Round wall rosette
    p.cyl((x, FACE - 0.012, z), 0.020, 0.016, metal, seg=10, axis="Y", bevel=False)
    # Arched tubular gooseneck arm
    pts = [
        (x, FACE - 0.008, z),
        (x, FACE - 0.052, z + 0.028),
        (x, FACE - 0.088, z + 0.024),
        (x, FACE - 0.102, z - 0.004),
    ]
    for a, b in zip(pts, pts[1:]):
        _tube(p, a, b, 0.005, metal, seg=6)
    # Flared barn shade + socket neck + recessed unlit bulb
    p.cyl((x, FACE - 0.102, z - 0.022), 0.014, 0.018, metal, seg=10, bevel=False)
    p.cyl((x, FACE - 0.102, z - 0.054), 0.046, 0.034, metal, seg=14, r2=0.014, bevel=False)
    p.sphere((x, FACE - 0.102, z - 0.046), 0.012, P["bulb"], sub=1)


def cylinder_sconce(p, P, x, z, metal_m=None):
    """Minimalist mid-century architectural up/down cylinder wall sconce (R27)."""
    metal = metal_m or P["charcoal"]
    p.box((x - 0.012, FACE - 0.026, z - 0.014), (x + 0.012, FACE + 0.006, z + 0.014), metal, bevel=False)
    p.cyl((x, FACE - 0.038, z - 0.044), 0.016, 0.088, metal, seg=12, bevel=False)
    p.cyl((x, FACE - 0.038, z - 0.046), 0.013, 0.004, P["bulb"], seg=10, bevel=False)
    p.cyl((x, FACE - 0.038, z + 0.042), 0.013, 0.004, P["bulb"], seg=10, bevel=False)


def garage_door(p, P, panel_m, trim, w=0.78, h=0.72, carriage=False, glass_top=True, lamp_fn=None, lamp_m=None):
    """Real-scale sectional or carriage garage door (~2.65 m x 2.16 m) with weatherstrip jamb, glazed top lites & sconces."""
    # Register full opening hole FIRST so wainscots/bases cut cleanly around it (R9)
    p.holes.append(("rect", 0.0, 0.0, w + 0.055, h + 0.032))
    # Outer trim surround + deep recessed reveal
    p.ring(shape("rect", 0.0, 0.0, w + 0.055, h + 0.032), shape("rect", 0.0, 0.0, w, h),
           FACE - 0.032, FACE + REVEAL + 0.016, trim)
    # Dark rubber perimeter weatherstrip seal & bottom threshold gasket
    p.ring(shape("rect", 0.0, 0.0, w + 0.004, h + 0.004), shape("rect", 0.0, 0.008, w - 0.016, h - 0.012),
           FACE + REVEAL - 0.022, FACE + REVEAL + 0.008, P["rubber"], bevel=False)
    # Dark recessed interior backing behind the door assembly (prevents any light leaks at panel seams)
    IP = interior_palette()
    p.box((-w * 0.5 + 0.005, FACE + REVEAL + 0.018, 0.006),
          (w * 0.5 - 0.005, FACE + REVEAL + 0.028, h - 0.004), IP["slab_dark"], bevel=False)

    iron = P["charcoal"]
    yd0 = FACE + REVEAL - 0.008
    yd1 = FACE + REVEAL + 0.010

    if carriage:
        leaf_w = w * 0.5 - 0.010
        z_gl0 = h * 0.72
        z_gl1 = h - 0.032
        for side in (-1, 1):
            cx = side * (w * 0.25)
            lx0, lx1 = cx - leaf_w * 0.5, cx + leaf_w * 0.5
            # Lower solid leaf backing
            p.box((lx0, yd0, 0.010), (lx1, yd1, z_gl0), panel_m, bevel=False)
            # Top header rail & side stiles around carriage window row
            p.box((lx0, yd0, z_gl1), (lx1, yd1, h - 0.006), panel_m, bevel=False)
            p.box((lx0, yd0, z_gl0), (lx0 + 0.024, yd1, z_gl1), panel_m, bevel=False)
            p.box((lx1 - 0.024, yd0, z_gl0), (lx1, yd1, z_gl1), panel_m, bevel=False)
            # Slim perimeter stile/rail overlay molding on lower carriage panel
            p.box((lx0, yd0 - 0.009, 0.012), (lx1, yd0, 0.048), trim, bevel=False)
            p.box((lx0, yd0 - 0.009, z_gl0 - 0.030), (lx1, yd0, z_gl0), trim, bevel=False)
            p.box((lx0, yd0 - 0.009, 0.012), (lx0 + 0.026, yd0, z_gl0), trim, bevel=False)
            p.box((lx1 - 0.026, yd0 - 0.009, 0.012), (lx1, yd0, z_gl0), trim, bevel=False)
            # Slim beveled X cross-buck bracing (refined 2 cm width instead of chunky planks)
            bx0, bx1 = lx0 + 0.026, lx1 - 0.026
            bz0, bz1 = 0.048, z_gl0 - 0.030
            bw_x = 0.016
            p.prism([(bx0, bz0), (bx0 + bw_x, bz0), (bx1, bz1), (bx1 - bw_x, bz1)],
                    yd0 - 0.008, yd0, trim, bevel=False)
            p.prism([(bx0, bz1), (bx0 + bw_x, bz1), (bx1, bz0), (bx1 - bw_x, bz0)],
                    yd0 - 0.008, yd0, trim, bevel=False)
            # Glazed top carriage lites (3 panes per leaf with slim mullions + dark backing via Part.box Case C)
            gx0, gx1 = lx0 + 0.024, lx1 - 0.024
            p.box((gx0, yd0 + 0.002, z_gl0), (gx1, yd0 + 0.010, z_gl1), P["glass"], bevel=False)
            for mi in (1, 2):
                mx = gx0 + (gx1 - gx0) * mi / 3.0
                p.box((mx - 0.006, yd0 - 0.006, z_gl0), (mx + 0.006, yd0 + 0.006, z_gl1), trim, bevel=False)
            # Wrought-iron strap hinges on outer edges + center ring pull handles
            hinge_x0 = lx0 + 0.006 if side < 0 else lx1 - 0.082
            hinge_x1 = lx0 + 0.082 if side < 0 else lx1 - 0.006
            for hz in (0.14, z_gl0 - 0.05):
                p.box((hinge_x0, yd0 - 0.013, hz - 0.009), (hinge_x1, yd0 - 0.007, hz + 0.009), iron, bevel=False)
            hx = cx - side * (leaf_w * 0.5 - 0.032)
            p.box((hx - 0.006, yd0 - 0.018, h * 0.42), (hx + 0.006, yd0 - 0.008, h * 0.52), iron, bevel=False)
        # Center vertical astragal seam between leaves
        p.box((-0.005, yd0 - 0.011, 0.010), (0.005, yd1, h - 0.006), trim, bevel=False)
    else:
        # 4-section modern/traditional sectional door with crisp horizontal shadow reveals
        n_rows = 4
        row_h = (h - 0.016) / n_rows
        for r in range(n_rows):
            z0 = 0.010 + r * row_h
            z1 = z0 + row_h - 0.007
            if glass_top and r == n_rows - 1:
                # Upper glazed transom lite row: solid rails + 4 transmissive lites
                p.box((-w * 0.5 + 0.008, yd0, z0), (w * 0.5 - 0.008, yd1, z0 + 0.024), panel_m, bevel=False)
                p.box((-w * 0.5 + 0.008, yd0, z1 - 0.024), (w * 0.5 - 0.008, yd1, z1), panel_m, bevel=False)
                col_w = (w - 0.016) / 4.0
                for c in range(4):
                    cx0 = -w * 0.5 + 0.008 + c * col_w
                    cx1 = cx0 + col_w
                    p.box((cx0, yd0, z0 + 0.024), (cx0 + 0.020, yd1, z1 - 0.024), panel_m, bevel=False)
                    p.box((cx1 - 0.020, yd0, z0 + 0.024), (cx1, yd1, z1 - 0.024), panel_m, bevel=False)
                    p.box((cx0 + 0.020, yd0 + 0.002, z0 + 0.024),
                          (cx1 - 0.020, yd0 + 0.010, z1 - 0.024), P["glass"], bevel=False)
            else:
                p.box((-w * 0.5 + 0.008, yd0, z0), (w * 0.5 - 0.008, yd1, z1), panel_m, bevel=False)
                # Subtle stamped raised-panel relief recesses (4 panels across)
                col_w = (w - 0.048) / 4.0
                for c in range(4):
                    px0 = -w * 0.5 + 0.024 + c * col_w + 0.014
                    px1 = px0 + col_w - 0.028
                    p.box((px0, yd0 - 0.006, z0 + 0.022), (px1, yd0, z1 - 0.022), panel_m, bevel=False)
        # Subtle bottom lift handle
        p.box((-0.028, yd0 - 0.014, 0.14), (0.028, yd0 - 0.004, 0.154), iron, bevel=False)

    # Flanking architectural garage sconces (never floating glowing spheres)
    lfn = lamp_fn or coach_lantern
    lx = min(w * 0.5 + 0.056, 0.452)
    lfn(p, P, -lx, h * 0.78, metal_m=lamp_m)
    lfn(p, P, lx, h * 0.78, metal_m=lamp_m)
    driveway(p)


def chimney(p, P, m, cap, x=0.22, y=0.14, w=0.26, d=0.20, h_top=1.48, double_flue=False):
    """Substantial masonry chimney with roof flashing collar, corbelled crown, concrete wash cap & clay flue pot(s)."""
    hw, hd = w * 0.5, d * 0.5
    flash = mat("Chimney Flashing", (0.14, 0.15, 0.16), rough=0.45, metal=0.72, archetype="painted_metal", weathering=0.40)
    flue = mat("Clay Flue Pot", (0.36, 0.16, 0.10), rough=0.76, archetype="brick", weathering=0.35)
    # Main masonry stack extending well below ridge line so it penetrates cleanly on steep slopes
    p.box((x - hw, y - hd, 0.45), (x + hw, y + hd, h_top - 0.06), m, bevel=False)
    # Step/apron roof flashing collar where stack emerges from roof shell
    p.box((x - hw - 0.022, y - hd - 0.022, 0.90), (x + hw + 0.022, y + hd + 0.022, 1.06), flash, bevel=False)
    # Stepped corbelled brick/stone neck
    p.box((x - hw - 0.014, y - hd - 0.014, h_top - 0.06), (x + hw + 0.014, y + hd + 0.014, h_top), m, bevel=True)
    # Cast-concrete wash cap with drip overhang
    p.box((x - hw - 0.032, y - hd - 0.032, h_top), (x + hw + 0.032, y + hd + 0.032, h_top + 0.042), cap, bevel=True)
    # Terracotta clay flue liner(s) + dark rain/spark arrestor hood on 4 slender corner legs
    xs = (x - w * 0.22, x + w * 0.22) if double_flue else (x,)
    for fx in xs:
        p.box((fx - 0.042, y - 0.042, h_top + 0.042), (fx + 0.042, y + 0.042, h_top + 0.125), flue, bevel=False)
        p.box((fx - 0.032, y - 0.032, h_top + 0.115), (fx + 0.032, y + 0.032, h_top + 0.128), P["charcoal"], bevel=False)
        for sx in (-1, 1):
            for sy in (-1, 1):
                p.box((fx + sx * 0.038 - 0.004, y + sy * 0.038 - 0.004, h_top + 0.118),
                      (fx + sx * 0.038 + 0.004, y + sy * 0.038 + 0.004, h_top + 0.175), flash, bevel=False)
        p.box((fx - 0.056, y - 0.056, h_top + 0.175), (fx + 0.056, y + 0.056, h_top + 0.192), flash, bevel=False)


def porch_railing(p, m, x0, x1, y, z0, h=0.31, n=6, post=0.010, round_posts=False):
    """Real-height guard railing (~0.93 m) with bottom rail, balusters, and beveled top cap rail."""
    # Bottom rail (4 cm above deck) & top cap rail
    if round_posts:
        _tube(p, (x0, y, z0 + 0.045), (x1, y, z0 + 0.045), post * 1.4, m, seg=8)
        _tube(p, (x0, y, z0 + h), (x1, y, z0 + h), post * 1.8, m, seg=8)
    else:
        p.box((x0, y - 0.012, z0 + 0.036), (x1, y + 0.012, z0 + 0.056), m, bevel=False)
        p.box((x0 - 0.006, y - 0.018, z0 + h - 0.018), (x1 + 0.006, y + 0.018, z0 + h + 0.008), m, bevel=True)
    for i in range(1, n):
        bx = x0 + (x1 - x0) * i / n
        if round_posts:
            p.cyl((bx, y, z0 + 0.045), post, h - 0.045, m, seg=6, bevel=False)
        else:
            p.box((bx - post, y - post, z0 + 0.050), (bx + post, y + post, z0 + h - 0.014), m, bevel=False)


def porch_railing_side(p, m, x, y0, y1, z0, h=0.31, n=6, post=0.010, round_posts=False):
    """Side return porch railing running along Y at fixed X."""
    if round_posts:
        _tube(p, (x, y0, z0 + 0.045), (x, y1, z0 + 0.045), post * 1.4, m, seg=8)
        _tube(p, (x, y0, z0 + h), (x, y1, z0 + h), post * 1.8, m, seg=8)
    else:
        p.box((x - 0.012, y0, z0 + 0.036), (x + 0.012, y1, z0 + 0.056), m, bevel=False)
        p.box((x - 0.018, y0 - 0.006, z0 + h - 0.018), (x + 0.018, y1 + 0.006, z0 + h + 0.008), m, bevel=True)
    for i in range(1, n):
        by = y0 + (y1 - y0) * i / n
        if round_posts:
            p.cyl((x, by, z0 + 0.045), post, h - 0.045, m, seg=6, bevel=False)
        else:
            p.box((x - post, by - post, z0 + 0.050), (x + post, by + post, z0 + h - 0.014), m, bevel=False)


# ---- houses ----------------------------------------------------------------------------------------------------------

def ranch(P):
    siding = mat("Ranch Siding Tan", (0.54, 0.47, 0.37), siding=((0.40, 0.34, 0.26), 1.0), weathering=0.35)
    brick = mat("Ranch Brick", (0.30, 0.15, 0.105), brick=((0.56, 0.53, 0.49), 6.0), weathering=0.40)
    sill_stone = mat("Ranch Sill Stone", (0.58, 0.55, 0.49), rough=0.78, archetype="ashlar", weathering=0.30)
    shutter = mat("Shutter Brown", (0.18, 0.12, 0.08), rough=0.58, archetype="wood", weathering=0.30)
    roof = shingles("Shingle Brown", (0.20, 0.16, 0.13))
    gutter_m = mat("Ranch Gutter", (0.56, 0.54, 0.50), rough=0.40, metal=0.45, archetype="painted_metal")
    door_m = mat("Door Red", (0.34, 0.065, 0.055), rough=0.38, coat=0.28, archetype="wood")
    stoop_m = mat("Ranch Stoop Concrete", (0.48, 0.47, 0.44), rough=0.86, archetype="concrete", weathering=0.35)

    def wainscot(p):  # brick lower third + stone water-table cap, cleanly cut around every opening (R9)
        slab(p, siding)
        dress_slab(p, brick, 0.0, 0.30, out=0.022)
        dress_slab(p, sill_stone, 0.30, 0.33, out=0.036)

    def wall(p):
        wainscot(p)
        window(p, P, 0.0, 0.36, 0.32, 0.42, ft=0.026, shutters=shutter, muntins=(1, 1), sill=sill_stone)

    def picture(p):
        wainscot(p)
        window(p, P, 0.0, 0.35, 0.64, 0.44, ft=0.026, shutters=None, muntins=(2, 0), sill=sill_stone)
        # Louvered side shutters flanking the picture window
        for sx in (-1, 1):
            x0 = sx * 0.365
            x1 = sx * 0.465
            p.box((min(x0, x1), FACE - 0.030, 0.35), (max(x0, x1), FACE + 0.01, 0.79), shutter)
            for k in range(5):
                lz = 0.35 + 0.44 * (k + 0.5) / 5.0
                p.box((min(x0, x1) + 0.01, FACE - 0.038, lz - 0.005),
                      (max(x0, x1) - 0.01, FACE - 0.028, lz + 0.005), shutter, bevel=False)

    def entrance(p):
        wainscot(p)
        # Real-scale 2.13 m front door resting on chamfered concrete stoop (z = 0.045..0.755)
        door(p, P, 0.0, 0.045, 0.29, 0.71, door_m)
        p.box((-0.34, FACE - 0.38, 0.0), (0.34, FACE + 0.01, 0.045), stoop_m, bevel=False)
        p.box((-0.36, FACE - 0.40, 0.036), (0.36, FACE + 0.01, 0.050), sill_stone, bevel=False)
        # Porch posts with plinth base & capital collars supporting a compact shingled gable hood clear of main eave
        for x in (-0.28, 0.28):
            p.box((x - 0.032, FACE - 0.35, 0.048), (x + 0.032, FACE - 0.28, 0.088), P["white"])
            p.box((x - 0.022, FACE - 0.34, 0.088), (x + 0.022, FACE - 0.29, 0.78), P["white"])
            p.box((x - 0.032, FACE - 0.35, 0.78), (x + 0.032, FACE - 0.28, 0.81), P["white"])
        p.box((-0.35, FACE - 0.37, 0.81), (0.35, FACE + 0.01, 0.855), P["white"])
        # Gable infill + overhanging shingled porch gable roof (apex at z = 0.96, tucked neatly under main eave)
        p.prism([(-0.33, 0.855), (0.33, 0.855), (0.0, 0.955)], FACE - 0.35, FACE + 0.01, siding, bevel=False)
        p.prism([(-0.40, 0.845), (0.40, 0.845), (0.0, 0.975)], FACE - 0.40, FACE + 0.01, roof)
        # Crisp white front bargeboard trim
        _tube(p, (-0.40, FACE - 0.405, 0.845), (0.0, FACE - 0.405, 0.975), 0.012, P["white"], seg=4)
        _tube(p, (0.40, FACE - 0.405, 0.845), (0.0, FACE - 0.405, 0.975), 0.012, P["white"], seg=4)
        coach_lantern(p, P, 0.21, 0.58)

    return dict(
        walls=siding, roof_mat=roof, wall=wall, ground=picture, entrance=entrance,
        garage=lambda p: (wainscot(p), garage_door(p, P, P["white"], P["white"], w=0.80, h=0.72, carriage=False, glass_top=True)),
        corner=corner_board(P["white"], 0.04, downspout=gutter_m),
        cornice=lambda p: frieze_eave(p, P["white"], gutter_m, h=0.055, out=0.022),
        roof=lambda p: flat_roof(p, roof),
        landmark=lambda p: chimney(p, P, brick, sill_stone, x=0.22, y=0.14),
    )


def colonial(P):
    siding = mat("Colonial Siding Blue", (0.32, 0.39, 0.46), siding=((0.24, 0.30, 0.36), 1.0), weathering=0.32)
    shutter = mat("Shutter Black", (0.045, 0.050, 0.058), rough=0.50, archetype="wood", weathering=0.25)
    roof = shingles("Shingle Slate", (0.16, 0.175, 0.195))
    red = mat("Colonial Door Red", (0.32, 0.055, 0.048), rough=0.38, coat=0.30, archetype="wood")
    brick = mat("Colonial Brick", (0.28, 0.12, 0.082), brick=((0.58, 0.55, 0.50), 6.0), weathering=0.42)
    brass = mat("Colonial Brass", (0.64, 0.49, 0.22), rough=0.32, metal=0.88, archetype="brushed_metal")
    gutter_m = mat("Colonial Gutter", (0.60, 0.59, 0.56), rough=0.40, metal=0.45, archetype="painted_metal")
    foundation = mat("Colonial Foundation", (0.38, 0.37, 0.35), rough=0.88, archetype="concrete", weathering=0.40)

    def wall(p):
        slab(p, siding)
        window(p, P, 0.0, 0.24, 0.29, 0.50, ft=0.026, shutters=shutter, muntins=(2, 2), lintel=P["white"])

    def ground(p):
        slab(p, siding)
        dress_slab(p, foundation, 0.0, 0.075, out=0.018)
        window(p, P, 0.0, 0.24, 0.29, 0.50, ft=0.026, shutters=shutter, muntins=(2, 2), lintel=P["white"])

    def entrance(p):
        slab(p, siding)
        dress_slab(p, foundation, 0.0, 0.075, out=0.018)
        # Real-scale 2.13 m paneled crimson door resting on brick stoop
        door(p, P, 0.0, 0.055, 0.29, 0.71, red)
        # Glazed semicircular fanlight transom above door with radial muntins
        p.ring(shape("arch", 0.0, 0.755, 0.30, 0.15), shape("arch", 0.0, 0.765, 0.24, 0.12),
               FACE - 0.028, FACE + 0.015, P["white"], bevel=True)
        p.box((-0.115, FACE + 0.002, 0.77), (0.115, FACE + 0.010, 0.865), P["glass"], bevel=False)
        for ang_deg in (45, 90, 135):
            a = math.radians(ang_deg)
            _tube(p, (0.0, FACE - 0.004, 0.775), (0.11 * math.cos(a), FACE - 0.004, 0.775 + 0.095 * math.sin(a)),
                  0.0045, P["white"], seg=4)
        # Two-step brick & limestone portico stoop
        p.box((-0.39, FACE - 0.42, 0.0), (0.39, FACE + 0.01, 0.055), brick, bevel=False)
        p.box((-0.41, FACE - 0.44, 0.045), (0.41, FACE + 0.01, 0.062), P["cream"], bevel=False)
        p.box((-0.24, FACE - 0.53, 0.0), (0.24, FACE - 0.42, 0.032), P["cream"], bevel=False)
        # Classical Tuscan columns (base plinth, torus ring, tapered shaft, necking, capital) + engaged wall pilasters
        for x in (-0.31, 0.31):
            p.box((x - 0.044, FACE - 0.38, 0.060), (x + 0.044, FACE - 0.29, 0.095), P["white"])
            p.cyl((x, FACE - 0.335, 0.095), 0.038, 0.022, P["white"], seg=16, r2=0.032)
            p.cyl((x, FACE - 0.335, 0.117), 0.032, 0.65, P["white"], seg=16, r2=0.027)
            p.cyl((x, FACE - 0.335, 0.767), 0.029, 0.022, P["white"], seg=16, r2=0.040)
            p.box((x - 0.046, FACE - 0.38, 0.789), (x + 0.046, FACE - 0.29, 0.812), P["white"])
            # Matching engaged wall pilaster
            p.box((x - 0.026, FACE - 0.025, 0.060), (x + 0.026, FACE + 0.01, 0.812), P["white"])
        # Classical portico entablature + pediment with raking cornice and slate roof slopes
        p.box((-0.39, FACE - 0.39, 0.812), (0.39, FACE + 0.01, 0.868), P["white"])
        p.box((-0.42, FACE - 0.42, 0.868), (0.42, FACE + 0.01, 0.892), P["white"])
        p.prism([(-0.39, 0.892), (0.39, 0.892), (0.0, 1.005)], FACE - 0.39, FACE + 0.01, P["white"])
        p.prism([(-0.44, 0.885), (0.44, 0.885), (0.0, 1.025)], FACE - 0.43, FACE + 0.01, roof)
        coach_lantern(p, P, -0.21, 0.56, metal_m=brass)
        coach_lantern(p, P, 0.21, 0.56, metal_m=brass)

    def feature(p):  # arched 2nd-floor center Palladian window
        slab(p, siding)
        window(p, P, 0.0, 0.22, 0.32, 0.56, kind="arch", ft=0.026, muntins=(2, 2), keystone=P["white"])

    def cornice(p):
        frieze_eave(p, P["white"], gutter_m, h=0.065, out=0.024)
        # Classical dentil block molding along wall top under gd_building.py's soffit
        for i in range(10):
            x = -0.5 + (i + 0.5) / 10.0
            p.box((x - 0.016, FACE - 0.042, 0.905), (x + 0.016, FACE + 0.01, 0.938), P["white"], bevel=False)

    return dict(
        walls=siding, roof_mat=roof, wall=wall, ground=ground, entrance=entrance, feature=feature,
        garage=lambda p: (
            slab(p, siding),
            dress_slab(p, foundation, 0.0, 0.075, out=0.018),
            garage_door(p, P, P["white"], P["white"], w=0.80, h=0.72, carriage=True, lamp_m=brass),
        ),
        corner=corner_board(P["white"], 0.045, downspout=gutter_m),
        cornice=cornice,
        roof=lambda p: flat_roof(p, roof),
        landmark=lambda p: chimney(p, P, brick, P["cream"], x=0.28, y=0.22, double_flue=True),
    )


def craftsman(P):
    siding = mat("Craftsman Sage", (0.31, 0.36, 0.27), siding=((0.22, 0.26, 0.19), 1.0), weathering=0.35)
    stone = mat("Fieldstone", (0.38, 0.35, 0.31), rough=0.88, archetype="stone",
                ashlar=((0.24, 0.22, 0.19), 7.0), weathering=0.45)
    stone_cap = mat("Fieldstone Cap", (0.52, 0.50, 0.46), rough=0.80, archetype="concrete", weathering=0.32)
    trim = mat("Craftsman Trim", (0.64, 0.60, 0.50), rough=0.52, archetype="wood", weathering=0.25)
    roof = shingles("Shingle Umber", (0.17, 0.135, 0.115))
    wood = mat("Door Oak", (0.28, 0.16, 0.075), rough=0.46, coat=0.22, archetype="wood", weathering=0.25)
    deck_wood = mat("Craftsman Porch Deck", (0.24, 0.16, 0.10), rough=0.72, archetype="wood", weathering=0.40)
    bronze = mat("Craftsman Bronze", (0.14, 0.10, 0.07), rough=0.42, metal=0.78, archetype="brushed_metal")
    gutter_m = mat("Craftsman Gutter", (0.24, 0.20, 0.17), rough=0.44, metal=0.50, archetype="painted_metal")

    def base(p):  # fieldstone foundation + cast-stone water table, cleanly cut around garage/entrance doors (R9)
        slab(p, siding)
        dress_slab(p, stone, 0.0, 0.20, out=0.036)
        dress_slab(p, stone_cap, 0.20, 0.228, out=0.048)

    def wall(p):
        base(p)
        # Signature ganged craftsman triple windows with slim frames and continuous head/sill trim
        for x in (-0.23, 0.0, 0.23):
            window(p, P, x, 0.32, 0.185, 0.42, ft=0.022, frame=trim, muntins=(1, 1), sill=False)
        p.box((-0.37, FACE - 0.052, 0.275), (0.37, FACE + 0.01, 0.305), trim)
        p.box((-0.39, FACE - 0.045, 0.758), (0.39, FACE + 0.01, 0.798), trim)
        p.box((-0.41, FACE - 0.062, 0.798), (0.41, FACE + 0.01, 0.822), trim)

    def entrance(p):  # deep craftsman porch: battered stone piers, tapered wood columns, balustrade & knee braces
        base(p)
        # Door rests cleanly ON the porch deck (z0 = 0.10, height = 0.71 -> 2.13 m clear!)
        door(p, P, 0.0, 0.10, 0.29, 0.71, wood)
        coach_lantern(p, P, 0.23, 0.62, metal_m=bronze)

        # Stone-skirted deep porch foundation + timber deck planks
        p.box((-0.51, FACE - 0.62, 0.0), (0.51, FACE + 0.01, 0.088), stone, bevel=False)
        p.box((-0.52, FACE - 0.63, 0.088), (0.52, FACE + 0.01, 0.106), deck_wood, bevel=False)
        # Two wide stone steps with flanking low stone cheek walls
        p.box((-0.21, FACE - 0.74, 0.0), (0.21, FACE - 0.62, 0.054), stone_cap, bevel=False)
        p.box((-0.21, FACE - 0.85, 0.0), (0.21, FACE - 0.74, 0.028), stone_cap, bevel=False)
        for sx in (-1, 1):
            cx = sx * 0.235
            p.box((cx - 0.032, FACE - 0.86, 0.0), (cx + 0.032, FACE - 0.62, 0.135), stone, bevel=False)
            p.box((cx - 0.038, FACE - 0.87, 0.135), (cx + 0.038, FACE - 0.61, 0.155), stone_cap, bevel=False)

        # Cap-stoned fieldstone piers + tapered wood craftsman columns with base/cap collars
        for x in (-0.43, 0.43):
            p.box((x - 0.075, FACE - 0.60, 0.10), (x + 0.075, FACE - 0.45, 0.40), stone, bevel=False)
            p.box((x - 0.086, FACE - 0.615, 0.40), (x + 0.086, FACE - 0.435, 0.432), stone_cap, bevel=False)
            # Base collar, battered tapered square shaft, necking & capital collar
            p.box((x - 0.058, FACE - 0.585, 0.432), (x + 0.058, FACE - 0.465, 0.462), trim)
            p.cyl((x, FACE - 0.525, 0.462), 0.064, 0.34, trim, seg=4, r2=0.044, rot=math.pi / 4)
            p.box((x - 0.048, FACE - 0.573, 0.795), (x + 0.048, FACE - 0.477, 0.828), trim)

        # Low craftsman porch balustrade (guard height 0.96 m = 0.32 cells above deck, joining stone piers cleanly)
        porch_railing(p, trim, -0.36, -0.22, FACE - 0.53, 0.104, h=0.31, n=4, post=0.008)
        porch_railing(p, trim, 0.22, 0.36, FACE - 0.53, 0.104, h=0.31, n=4, post=0.008)
        for sx in (-1, 1):
            # Stair-opening newel posts
            nx = sx * 0.22
            p.box((nx - 0.018, FACE - 0.55, 0.104), (nx + 0.018, FACE - 0.51, 0.430), trim)
            # Side porch railings
            porch_railing_side(p, trim, sx * 0.43, FACE - 0.45, FACE, 0.104, h=0.31, n=5, post=0.008)

        # Heavy porch header beam, shingled gable porch roof, bargeboards, rafter tails & triangular knee braces
        p.box((-0.54, FACE - 0.64, 0.828), (0.54, FACE + 0.01, 0.895), trim)
        # Gable end vertical siding/trim infill + wood soffit
        p.prism([(-0.52, 0.895), (0.52, 0.895), (0.0, 1.075)], FACE - 0.62, FACE + 0.01, siding, bevel=False)
        p.prism([(-0.60, 0.885), (0.60, 0.885), (0.0, 1.105)], FACE - 0.70, FACE + 0.01, roof)
        # Front bargeboard & craftsman triangular knee-brace brackets under porch gable
        _tube(p, (-0.60, FACE - 0.705, 0.885), (0.0, FACE - 0.705, 1.105), 0.015, trim, seg=4)
        _tube(p, (0.60, FACE - 0.705, 0.885), (0.0, FACE - 0.705, 1.105), 0.015, trim, seg=4)
        for sx in (-1, 1):
            bx = sx * 0.44
            _tube(p, (bx, FACE - 0.62, 0.83), (bx, FACE - 0.69, 0.90), 0.016, trim, seg=4)
            _tube(p, (sx * 0.28, FACE - 0.62, 0.91), (sx * 0.28, FACE - 0.69, 0.98), 0.016, trim, seg=4)
        # Exposed porch rafter tails along front soffit
        for i in range(7):
            rx = -0.48 + i * 0.16
            p.box((rx - 0.011, FACE - 0.70, 0.855), (rx + 0.011, FACE - 0.61, 0.888), trim, bevel=False)

    def cornice(p):
        # Clean craftsman frieze + overhanging soffit trim + paired triangular craftsman knee-brace brackets
        frieze_eave(p, trim, gutter_m, h=0.065, out=0.060)
        for sx in (-1, 1):
            kx = sx * 0.36
            p.box((kx - 0.016, FACE - 0.030, 0.80), (kx + 0.016, FACE + 0.01, 0.938), trim, bevel=False)
            p.box((kx - 0.016, FACE - 0.120, 0.915), (kx + 0.016, FACE + 0.01, 0.942), trim, bevel=False)
            _tube(p, (kx, FACE - 0.022, 0.815), (kx, FACE - 0.112, 0.928), 0.015, trim, seg=4)

    return dict(
        walls=siding, roof_mat=roof, wall=wall, ground=wall, entrance=entrance,
        garage=lambda p: (base(p), garage_door(p, P, wood, trim, w=0.80, h=0.72, carriage=True, lamp_m=bronze)),
        corner=corner_board(trim, 0.05, downspout=gutter_m),
        cornice=cornice,
        roof=lambda p: flat_roof(p, roof),
        landmark=lambda p: chimney(p, P, stone, stone_cap, x=-0.26, y=0.16, w=0.30, d=0.22),
    )


def _hash01(a, b, seed=0):
    """Deterministic pseudo-random float in [0, 1) for integer indices."""
    n = (a * 374761393 + b * 668265263 + seed * 1442695041 + 1013904223) & 0xFFFFFFFF
    n = ((n ^ (n >> 13)) * 1274126177) & 0xFFFFFFFF
    n = n ^ (n >> 16)
    return (n & 0xFFFFFF) / float(0x1000000)


def _add_shingle_wedge(p, x0, x1, z0, z1, y_back, y_top, y_bot, m):
    """Closed tapered cedar shingle wedge on a -Y facing wall (thin tucked top, proud crisp bottom butt)."""
    bm = p.bm
    # Back plane (against sheathing) and front sloped face (thicker at bottom butt z0)
    v_bl0 = bm.verts.new((x0, y_back, z0))
    v_br0 = bm.verts.new((x1, y_back, z0))
    v_br1 = bm.verts.new((x1, y_back, z1))
    v_bl1 = bm.verts.new((x0, y_back, z1))
    v_fl0 = bm.verts.new((x0, y_bot, z0))
    v_fr0 = bm.verts.new((x1, y_bot, z0))
    v_fr1 = bm.verts.new((x1, y_top, z1))
    v_fl1 = bm.verts.new((x0, y_top, z1))
    verts = [v_bl0, v_br0, v_br1, v_bl1, v_fl0, v_fr0, v_fr1, v_fl1]
    faces = [
        bm.faces.new((v_fl0, v_fr0, v_fr1, v_fl1)),  # front sloped shingle face (-Y)
        bm.faces.new((v_bl0, v_br0, v_fr0, v_fl0)),  # crisp bottom butt underside (-Z)
        bm.faces.new((v_bl1, v_fl1, v_fr1, v_br1)),  # top edge (+Z)
        bm.faces.new((v_bl0, v_fl0, v_fl1, v_bl1)),  # left keyway cheek (-X)
        bm.faces.new((v_fr0, v_br0, v_br1, v_fr1)),  # right keyway cheek (+X)
        bm.faces.new((v_br0, v_bl0, v_bl1, v_br1)),  # back (+Y)
    ]
    bmesh.ops.recalc_face_normals(bm, faces=faces)
    mi = p._mi(m)
    for f in faces:
        f.material_index = mi
        f.smooth = False
        for e in f.edges:
            e[p.bw] = 0.0
            e.smooth = False
    p._project_uvs(faces)


def _add_shingle_wedge_x(p, y0, y1, z0, z1, x_back, x_top, x_bot, m):
    """Closed tapered cedar shingle wedge on a side (+/-X) dormer cheek wall."""
    bm = p.bm
    v_bl0 = bm.verts.new((x_back, y0, z0))
    v_br0 = bm.verts.new((x_back, y1, z0))
    v_br1 = bm.verts.new((x_back, y1, z1))
    v_bl1 = bm.verts.new((x_back, y0, z1))
    v_fl0 = bm.verts.new((x_bot, y0, z0))
    v_fr0 = bm.verts.new((x_bot, y1, z0))
    v_fr1 = bm.verts.new((x_top, y1, z1))
    v_fl1 = bm.verts.new((x_top, y0, z1))
    faces = [
        bm.faces.new((v_fl0, v_fr0, v_fr1, v_fl1)),
        bm.faces.new((v_bl0, v_br0, v_fr0, v_fl0)),
        bm.faces.new((v_bl1, v_fl1, v_fr1, v_br1)),
        bm.faces.new((v_bl0, v_fl0, v_fl1, v_bl1)),
        bm.faces.new((v_fr0, v_br0, v_br1, v_fr1)),
        bm.faces.new((v_br0, v_bl0, v_bl1, v_br1)),
    ]
    bmesh.ops.recalc_face_normals(bm, faces=faces)
    mi = p._mi(m)
    for f in faces:
        f.material_index = mi
        f.smooth = False
        for e in f.edges:
            e[p.bw] = 0.0
            e.smooth = False
    p._project_uvs(faces)


def cape_cod(P):
    # Weathered natural coastal cedar shingles (warm silvered driftwood grey-taupe, never painted block)
    shingle_gable = mat("Cape Weathered Cedar", (0.39, 0.35, 0.30), rough=0.86, archetype="shingles",
                        tile=(0.76, 1.32), weathering=0.52)
    shingle_back = mat("Cape Shingle Shadow", (0.14, 0.125, 0.108), rough=0.92, archetype="wood", weathering=0.50)
    # 4 subtle weathered-cedar tonal variations with vertical split-wood grain for 3D wall shingles
    shingle_mats = (
        mat("Cape Cedar Shake A", (0.43, 0.38, 0.32), rough=0.85, archetype="board_and_batten",
            tile=(0.36, 1.40), weathering=0.46),
        mat("Cape Cedar Shake B", (0.37, 0.33, 0.28), rough=0.87, archetype="board_and_batten",
            tile=(0.36, 1.40), weathering=0.50),
        mat("Cape Cedar Shake C", (0.32, 0.29, 0.25), rough=0.88, archetype="board_and_batten",
            tile=(0.36, 1.40), weathering=0.54),
        mat("Cape Cedar Shake D", (0.47, 0.41, 0.34), rough=0.84, archetype="board_and_batten",
            tile=(0.36, 1.40), weathering=0.44),
    )
    shutter = mat("Shutter Navy", (0.075, 0.115, 0.19), rough=0.52, archetype="wood", weathering=0.28)
    roof = shingles("Shingle Weathered", (0.24, 0.24, 0.23))
    door_red = mat("Cape Door Red", (0.34, 0.060, 0.052), rough=0.38, coat=0.28, archetype="wood")
    brick = mat("Cape Brick", (0.30, 0.14, 0.095), brick=((0.58, 0.55, 0.50), 6.0), weathering=0.40)
    gutter_m = mat("Cape Gutter", (0.58, 0.57, 0.54), rough=0.40, metal=0.45, archetype="painted_metal")
    flash = mat("Cape Dormer Flashing", (0.16, 0.17, 0.18), rough=0.45, metal=0.72, archetype="painted_metal")

    def _shingle_courses(p, seed=11):
        """Real 3D staggered weathered cedar shingle courses with tapered butts, keyways & shadow lines."""
        n_courses = 17
        ch = 0.960 / n_courses  # ~16.9 cm real-world exposure per course
        gap = 0.0022            # ~7 mm vertical keyway gap revealing dark shadow backing
        for row in range(n_courses):
            bz0 = row * ch
            bz1 = (row + 1) * ch + 0.003  # slight tuck under the overhanging butt of the course above
            spans = _cut_spans(p, -0.502, 0.502, bz0, bz1)
            if not spans:
                continue
            # Build deterministic staggered random-width shingle breaks across [-0.52, 0.52]
            x = -0.502 - ((row % 2) * 0.031 + _hash01(row, 0, seed) * 0.022)
            col = 0
            while x < 0.502:
                sw = 0.044 + _hash01(row, col + 1, seed) * 0.030  # 14.5 cm .. 24.4 cm random-width shakes
                nx = x + sw
                # Intersect individual shingle with unblocked wall spans
                for ax, bx in spans:
                    sx0 = max(x + gap * 0.5, ax)
                    sx1 = min(nx - gap * 0.5, bx)
                    if sx1 - sx0 < 0.010:
                        continue
                    # Subtle organic butt-line stagger & thickness variation (real hand-split cedar shakes)
                    dz_butt = (_hash01(row, col, seed + 7) - 0.5) * 0.0036
                    butt_out = 0.0076 + _hash01(row, col, seed + 13) * 0.0026  # 2.5..3.4 cm proud shake butt
                    sz0 = max(0.0, bz0 + dz_butt)
                    m_idx = int(_hash01(row, col, seed + 29) * len(shingle_mats)) % len(shingle_mats)
                    _add_shingle_wedge(
                        p, sx0, sx1, sz0, bz1,
                        FACE + 0.002, FACE - 0.0014, FACE - butt_out,
                        shingle_mats[m_idx],
                    )
                x = nx
                col += 1

    def dormer(p):
        """Cape Cod gabled dormer properly seated proud of the 46-deg steep front roof plane (R25).

        Placed ONLY on front-eave modules (`ground`, `entrance`) so dormers never protrude through the side gables.
        At pitch=1.15 (cell 3.3x3.0 m), roof top is z = 1.067 + 1.15 * dy; front face at dy=0.14 (y=-0.36) sits at
        z_roof = 1.228, window spans z = 1.31..1.67, dormer eave at z = 1.72, ridge peak at z = 1.91 meeting main
        roof cleanly at dy = 0.74 (y = +0.24).
        """
        y_f = FACE + 0.14   # -0.36 (0.46 m back from eave wall line)
        y_b = FACE + 0.76   # +0.26 (extends back cleanly into main roof slope)
        hw = 0.19           # 1.25 m total dormer width
        z_eave = 1.72
        z_peak = 1.91
        IP = interior_palette()

        # Cedar-shingle cheek walls & sloped lower seating skirt embedding cleanly below roof top
        p.box((-hw, y_f, 1.14), (hw, y_b, z_eave), shingle_gable, bevel=False)
        # 3D staggered cedar shingles along dormer left & right cheek walls
        d_ch = 0.058
        for side in (-1, 1):
            x_wall = side * hw
            for r in range(9):
                cz0 = 1.18 + r * d_ch
                cz1 = min(z_eave, cz0 + d_ch + 0.003)
                if cz0 >= z_eave - 0.005:
                    break
                y = y_f + 0.012 - (r % 2) * 0.025
                col = 0
                while y < y_b - 0.01:
                    sw = 0.052 + _hash01(r, col, 41 + side) * 0.026
                    sy0 = max(y_f + 0.010, y + 0.0012)
                    sy1 = min(y_b - 0.005, y + sw - 0.0012)
                    if sy1 - sy0 > 0.012:
                        bout = 0.0075 + _hash01(r, col, 53 + side) * 0.0022
                        mi = int(_hash01(r, col, 67 + side) * len(shingle_mats)) % len(shingle_mats)
                        _add_shingle_wedge_x(
                            p, sy0, sy1, cz0, cz1,
                            x_wall - side * 0.002, x_wall + side * 0.0015, x_wall + side * bout,
                            shingle_mats[mi],
                        )
                    y += sw
                    col += 1
        # Front gable infill triangle
        p.prism([(-hw, z_eave), (hw, z_eave), (0.0, z_peak)], y_f, y_b, shingle_gable, bevel=False)
        # Base apron metal flashing strip along dormer front sill-to-roof intersection
        p.box((-hw - 0.012, y_f - 0.035, 1.20), (hw + 0.012, y_f + 0.01, 1.265), flash, bevel=False)
        # White corner pilasters, frieze trim & projecting window sill
        for sx in (-1, 1):
            p.box((sx * hw - 0.018, y_f - 0.014, 1.22), (sx * hw + 0.018, y_f + 0.016, z_eave), P["white"])
        p.box((-hw - 0.018, y_f - 0.018, z_eave - 0.035), (hw + 0.018, y_f + 0.018, z_eave), P["white"])

        # Full double-hung 6-over-6 dormer window (0.76 m x 1.05 m) with recessed transmissive glass & dark interior
        ww, wh, wz0 = 0.23, 0.35, 1.31
        ft = 0.022
        p.ring(shape("rect", 0.0, wz0 - ft, ww + 2 * ft, wh + 2 * ft),
               shape("rect", 0.0, wz0, ww, wh), y_f - 0.024, y_f + 0.012, P["white"])
        p.box((-ww * 0.5 - ft - 0.016, y_f - 0.042, wz0 - ft - 0.022),
              (ww * 0.5 + ft + 0.016, y_f + 0.01, wz0 - ft), P["white"])
        # Dark interior room backing behind dormer glass + transmissive glazing pane
        p.box((-ww * 0.5, y_f + 0.008, wz0), (ww * 0.5, y_f + 0.016, wz0 + wh), IP["slab_dark"], bevel=False)
        p.box((-ww * 0.5, y_f - 0.004, wz0), (ww * 0.5, y_f + 0.004, wz0 + wh), P["glass"], bevel=False)
        # 6-over-6 muntins (1 vertical + 2 horizontal + thicker center meeting rail)
        p.box((-0.006, y_f - 0.012, wz0), (0.006, y_f + 0.006, wz0 + wh), P["white"], bevel=False)
        for fz in (0.33, 0.67):
            mz = wz0 + wh * fz
            p.box((-ww * 0.5, y_f - 0.012, mz - 0.006), (ww * 0.5, y_f + 0.006, mz + 0.006), P["white"], bevel=False)
        p.box((-ww * 0.5, y_f - 0.015, wz0 + wh * 0.5 - 0.010),
              (ww * 0.5, y_f + 0.006, wz0 + wh * 0.5 + 0.010), P["white"], bevel=False)

        # Overhanging gabled dormer roof with crisp white eave/rake bargeboards
        p.prism([(-hw - 0.055, z_eave - 0.025), (hw + 0.055, z_eave - 0.025), (0.0, z_peak + 0.032)],
                y_f - 0.058, y_b + 0.02, roof)
        _tube(p, (-hw - 0.055, y_f - 0.060, z_eave - 0.025), (0.0, y_f - 0.060, z_peak + 0.032),
              0.013, P["white"], seg=4)
        _tube(p, (hw + 0.055, y_f - 0.060, z_eave - 0.025), (0.0, y_f - 0.060, z_peak + 0.032),
              0.013, P["white"], seg=4)
        for sx in (-1, 1):
            p.box((sx * (hw + 0.045) - 0.014, y_f - 0.056, z_eave - 0.036),
                  (sx * (hw + 0.045) + 0.014, y_b, z_eave - 0.010), P["white"], bevel=False)

    def wall(p):
        slab(p, shingle_back)
        window(p, P, 0.0, 0.28, 0.29, 0.48, ft=0.026, shutters=shutter, muntins=(1, 2))
        _shingle_courses(p, seed=11)

    def ground(p):
        slab(p, shingle_back)
        window(p, P, 0.0, 0.28, 0.29, 0.48, ft=0.026, shutters=shutter, muntins=(1, 2))
        _shingle_courses(p, seed=23)
        dormer(p)

    def entrance(p):
        slab(p, shingle_back)
        # Real-scale 2.13 m red paneled door resting on stone stoop
        door(p, P, 0.0, 0.045, 0.28, 0.71, door_red)
        _shingle_courses(p, seed=37)
        # Flanking classical pilasters + sculpted scroll brackets supporting the solid arched entry hood (R25)
        for sx in (-1, 1):
            px = sx * 0.205
            p.box((px - 0.024, FACE - 0.028, 0.045), (px + 0.024, FACE + 0.01, 0.76), P["white"])
            # Sculpted stepped corbel / scroll bracket supporting the deeper arched hood
            p.box((px - 0.016, FACE - 0.195, 0.735), (px + 0.016, FACE + 0.01, 0.765), P["white"], bevel=False)
            p.box((px - 0.015, FACE - 0.115, 0.692), (px + 0.015, FACE + 0.01, 0.735), P["white"], bevel=False)
            p.box((px - 0.014, FACE - 0.055, 0.642), (px + 0.014, FACE + 0.01, 0.692), P["white"], bevel=False)
            _tube(p, (px, FACE - 0.022, 0.635), (px, FACE - 0.185, 0.745), 0.014, P["white"], seg=6)
        # Solid semicircular arched canopy hood (white molded arch + weathered shingle roof)
        p.ring(shape("arch", 0.0, 0.73, 0.44, 0.22), shape("arch", 0.0, 0.735, 0.38, 0.19),
               FACE - 0.21, FACE + 0.01, P["white"], bevel=True)
        p.ring(shape("arch", 0.0, 0.725, 0.48, 0.24), shape("arch", 0.0, 0.73, 0.44, 0.22),
               FACE - 0.225, FACE + 0.01, roof, bevel=True)
        # Stone stoop + step
        p.box((-0.26, FACE - 0.22, 0.0), (0.26, FACE + 0.01, 0.045), P["cream"], bevel=False)
        p.box((-0.24, FACE - 0.31, 0.0), (0.24, FACE - 0.22, 0.022), P["cream"], bevel=False)
        coach_lantern(p, P, 0.25, 0.56)
        dormer(p)

    return dict(
        walls=shingle_gable, roof_mat=roof, wall=wall, ground=ground, entrance=entrance,
        cornice=lambda p: frieze_eave(p, P["white"], gutter_m, h=0.052, out=0.024),
        corner=corner_board(P["white"], 0.04, downspout=gutter_m),
        roof=lambda p: flat_roof(p, roof),
        landmark=lambda p: chimney(p, P, brick, P["cream"], x=0.0, y=0.0, w=0.28, d=0.22, double_flue=True),
    )


def modern_farmhouse(P):
    batten = mat("Board and Batten White", (0.68, 0.67, 0.64), batten=((0.56, 0.55, 0.52), 1.2), weathering=0.28)
    black = mat("Window Black", (0.045, 0.048, 0.054), rough=0.38, metal=0.45, archetype="painted_metal", weathering=0.20)
    roof = mat("Standing Seam Charcoal", (0.11, 0.12, 0.135), rough=0.38, metal=0.75,
               archetype="standing_seam", tile=(1.6, 1.6), weathering=0.28)
    oak = mat("Door White Oak", (0.42, 0.28, 0.16), rough=0.48, coat=0.18, archetype="wood", weathering=0.22)
    timber = mat("Farmhouse Cedar Timber", (0.38, 0.25, 0.14), rough=0.58, archetype="wood", weathering=0.28)
    stoop_m = mat("Farmhouse Concrete", (0.47, 0.46, 0.44), rough=0.86, archetype="concrete", weathering=0.32)
    chimney_m = mat("Chimney Black", (0.075, 0.078, 0.085), rough=0.52, metal=0.35, archetype="painted_metal", weathering=0.35)

    def wall(p):
        slab(p, batten)
        # Slim architectural black aluminum-clad window frame (ft=0.020 -> 7.0 cm real-world frame, R26)
        window(p, P, 0.0, 0.18, 0.40, 0.64, ft=0.020, frame=black, muntins=(1, 1), sill=False)
        p.box((-0.225, FACE - 0.048, 0.150), (0.225, FACE + 0.01, 0.162), black, bevel=False)

    def wide(p):
        slab(p, batten)
        window(p, P, 0.0, 0.18, 0.68, 0.64, ft=0.020, frame=black, muntins=(2, 1), sill=False)
        p.box((-0.365, FACE - 0.048, 0.150), (0.365, FACE + 0.01, 0.162), black, bevel=False)

    def entrance(p):
        slab(p, batten)
        # Real-scale 2.17 m white-oak front door on poured concrete porch pad
        door(p, P, 0.0, 0.04, 0.30, 0.70, oak)
        p.box((-0.42, FACE - 0.42, 0.0), (0.42, FACE + 0.01, 0.042), stoop_m, bevel=False)
        # Standing-seam metal shed porch canopy on cedar timber posts & angled timber knee braces (R26)
        for x in (-0.34, 0.34):
            # Black steel post-base bracket + square natural cedar timber post
            p.box((x - 0.026, FACE - 0.38, 0.040), (x + 0.026, FACE - 0.32, 0.072), black, bevel=False)
            p.box((x - 0.021, FACE - 0.37, 0.072), (x + 0.021, FACE - 0.33, 0.79), timber)
            # Angled knee braces tying post to header beam & wall
            _tube(p, (x, FACE - 0.35, 0.67), (x - math.copysign(0.09, x), FACE - 0.35, 0.79), 0.014, timber, seg=4)
            _tube(p, (x, FACE - 0.35, 0.68), (x, FACE - 0.25, 0.79), 0.014, timber, seg=4)
        # Timber porch beam + warm cedar soffit underside
        p.box((-0.40, FACE - 0.38, 0.785), (0.40, FACE - 0.32, 0.825), timber)
        p.box((-0.40, FACE - 0.38, 0.815), (0.40, FACE + 0.01, 0.835), timber, bevel=False)
        # Sloped standing-seam shed canopy roof (z=0.812 at front eave sloping up to z=0.920 at wall)
        prof_yz = [(FACE - 0.42, 0.812), (FACE + 0.01, 0.920), (FACE + 0.01, 0.948), (FACE - 0.42, 0.840)]
        f_l = [p.bm.verts.new((-0.44, y, z)) for y, z in prof_yz]
        f_r = [p.bm.verts.new((0.44, y, z)) for y, z in prof_yz]
        p.bm.faces.new(f_l[::-1])
        p.bm.faces.new(f_r)
        for i in range(4):
            j = (i + 1) % 4
            p.bm.faces.new((f_l[i], f_l[j], f_r[j], f_r[i]))
        bmesh.ops.recalc_face_normals(p.bm, faces=list({f for v in f_l + f_r for f in v.link_faces}))
        p._finish(f_l + f_r, roof, True)
        # Front black drip fascia trim on canopy
        p.box((-0.445, FACE - 0.432, 0.808), (0.445, FACE - 0.415, 0.844), black, bevel=False)
        # Flanking gooseneck barn sconces
        gooseneck_lamp(p, P, -0.23, 0.64, metal_m=black)
        gooseneck_lamp(p, P, 0.23, 0.64, metal_m=black)

    return dict(
        walls=batten, roof_mat=roof, wall=wall, wall_alt=wide, ground=wide, entrance=entrance,
        garage=lambda p: (
            slab(p, batten),
            garage_door(p, P, oak, black, w=0.78, h=0.70, carriage=True, lamp_fn=gooseneck_lamp, lamp_m=black),
        ),
        corner=corner_board(batten, 0.032, downspout=black),
        cornice=lambda p: frieze_eave(p, black, black, h=0.048, out=0.020),
        roof=lambda p: flat_roof(p, roof),
        landmark=lambda p: chimney(p, P, chimney_m, black, x=0.26, y=0.20, w=0.26, d=0.22),
    )


def mid_century(P):
    white = mat("Stucco White", (0.68, 0.66, 0.62), rough=0.76, archetype="stucco", weathering=0.28)
    walnut = mat("Walnut Slats", (0.28, 0.16, 0.085), rough=0.46, coat=0.14, archetype="wood_batten",
                 batten=((0.14, 0.08, 0.04), 4.0), weathering=0.22)
    stone = mat("Stacked Stone", (0.48, 0.44, 0.39), rough=0.84, archetype="stone",
                ashlar=((0.30, 0.28, 0.25), 9.0), weathering=0.35)
    teal = mat("Door Teal Mod", (0.09, 0.28, 0.30), rough=0.35, coat=0.32, archetype="wood")
    bronze = mat("MidCentury Bronze", (0.11, 0.10, 0.095), rough=0.36, metal=0.72, archetype="brushed_metal")
    breeze_m = mat("Breeze Block Concrete", (0.64, 0.62, 0.58), rough=0.82, archetype="concrete", weathering=0.22)
    fascia_cap = mat("MidCentury Drip Flashing", (0.14, 0.14, 0.15), rough=0.38, metal=0.78, archetype="painted_metal")

    def glass_wall(p):
        # Floor-to-ceiling architectural glass wall (Part.box Case B creates clear transmissive glass + room depth)
        p.box((-0.5, FACE, 0.0), (0.5, FACE + 0.14, 0.09), white, bevel=False)
        p.box((-0.5, FACE + REVEAL, 0.09), (0.5, FACE + REVEAL + 0.01, 0.91), P["glass"], bevel=False)
        p.box((-0.5, FACE, 0.91), (0.5, FACE + 0.14, 1.0), white, bevel=False)
        # Slim dark bronze aluminum structural mullions + sill/head channels
        p.box((-0.5, FACE + REVEAL - 0.022, 0.085), (0.5, FACE + REVEAL + 0.012, 0.102), bronze, bevel=False)
        p.box((-0.5, FACE + REVEAL - 0.022, 0.896), (0.5, FACE + REVEAL + 0.012, 0.914), bronze, bevel=False)
        for x in (-0.5, -0.167, 0.167):
            p.box((x - 0.010, FACE + REVEAL - 0.024, 0.09), (x + 0.010, FACE + REVEAL + 0.010, 0.91), bronze, bevel=False)

    def slats(p):
        slab(p, walnut)
        # Continuous high clerestory ribbon window with slim dark frames
        window(p, P, 0.0, 0.72, 0.84, 0.17, ft=0.018, frame=bronze, muntins=(3, 0), sill=False)

    def entrance(p):
        slab(p, stone)
        # Cantilevered architectural concrete entry pad
        p.box((-0.48, FACE - 0.34, 0.0), (0.48, FACE + 0.01, 0.036), breeze_m, bevel=False)
        # Real-scale 2.22 m mid-century teal pivot door with slim modern vertical pull bar
        door(p, P, 0.19, 0.036, 0.30, 0.74, teal)
        cylinder_sconce(p, P, 0.40, 0.62, metal_m=bronze)

        # Architectural mortar-joined square concrete breeze-block screen inside a slender dark-steel frame (R27)
        sx0, sx1 = -0.45, -0.07
        sz0, sz1 = 0.036, 0.955
        sy0, sy1 = FACE - 0.22, FACE - 0.14
        # Slender perimeter steel frame anchoring screen from entry pad to cantilevered roof soffit
        p.box((sx0 - 0.014, sy0 - 0.006, sz0), (sx0, sy1 + 0.006, sz1 + 0.018), bronze, bevel=False)
        p.box((sx1, sy0 - 0.006, sz0), (sx1 + 0.014, sy1 + 0.006, sz1 + 0.018), bronze, bevel=False)
        p.box((sx0 - 0.014, sy0 - 0.006, sz0), (sx1 + 0.014, sy1 + 0.006, sz0 + 0.014), bronze, bevel=False)
        p.box((sx0 - 0.014, sy0 - 0.006, sz1), (sx1 + 0.014, sy1 + 0.006, sz1 + 0.018), bronze, bevel=False)
        # 4 x 8 grid of 0.34 m x 0.34 m square concrete breeze blocks with inscribed mid-century diamond web
        nx_b, nz_b = 4, 8
        bw = (sx1 - sx0) / nx_b
        bh = (sz1 - sz0 - 0.014) / nz_b
        for i in range(nx_b):
            for j in range(nz_b):
                bx0 = sx0 + i * bw
                bz0 = sz0 + 0.014 + j * bh
                cx, cz = bx0 + bw * 0.5, bz0 + bh * 0.5
                # Outer square concrete block shell (ring)
                p.ring(
                    shape("rect", cx, bz0, bw - 0.003, bh - 0.003),
                    shape("rect", cx, bz0 + 0.012, bw - 0.024, bh - 0.024),
                    sy0, sy1, breeze_m, bevel=False,
                )
                # Inscribed Palm-Springs geometric diamond web inside each square block
                rx, rz = bw * 0.36, bh * 0.36
                dx_o = [(cx, cz - rz), (cx + rx, cz), (cx, cz + rz), (cx - rx, cz)]
                dx_i = [(cx, cz - rz * 0.56), (cx + rx * 0.56, cz), (cx, cz + rz * 0.56), (cx - rx * 0.56, cz)]
                p.ring(dx_o, dx_i, sy0 + 0.008, sy1 - 0.008, breeze_m, bevel=False)

    def eave(p):  # thin, deep cantilevered flat-roof overhang with walnut soffit & drip flashing
        p.box((-0.50, FACE - 0.45, 0.980), (0.50, FACE + 0.02, 1.040), white, bevel=False)
        p.box((-0.50, FACE - 0.45, 0.960), (0.50, FACE + 0.02, 0.980), walnut, bevel=False)
        p.box((-0.50, FACE - 0.464, 0.948), (0.50, FACE - 0.442, 1.042), walnut, bevel=False)
        p.box((-0.50, FACE - 0.470, 1.040), (0.50, FACE - 0.436, 1.054), fascia_cap, bevel=False)

    def roof_corner(p):  # closes the 0.45 x 0.45 corner overhang cutout cleanly at every outer corner (R27)
        c0 = -0.50 - 0.45
        p.box((c0, c0, 0.980), (-0.50 + 0.002, -0.50 + 0.002, 1.040), white, bevel=False)
        p.box((c0, c0, 0.960), (-0.50 + 0.002, -0.50 + 0.002, 0.980), walnut, bevel=False)
        # Matching walnut fascia wrap + drip flashing on both outer (-Y and -X) corner edges
        p.box((-0.50 - 0.464, -0.50 - 0.464, 0.948), (-0.50 + 0.002, -0.50 - 0.442, 1.042), walnut, bevel=False)
        p.box((-0.50 - 0.464, -0.50 - 0.464, 0.948), (-0.50 - 0.442, -0.50 + 0.002, 1.042), walnut, bevel=False)
        p.box((-0.50 - 0.470, -0.50 - 0.470, 1.040), (-0.50 + 0.002, -0.50 - 0.436, 1.054), fascia_cap, bevel=False)
        p.box((-0.50 - 0.470, -0.50 - 0.470, 1.040), (-0.50 - 0.436, -0.50 + 0.002, 1.054), fascia_cap, bevel=False)

    def landmark(p):  # broad architectural stacked-stone fireplace chimney + low-profile steel spark cap (R27)
        p.box((-0.24, -0.14, 0.96), (0.24, 0.14, 1.32), stone, bevel=False)
        p.box((-0.26, -0.16, 0.99), (0.26, 0.16, 1.04), fascia_cap, bevel=False)  # base roof flashing collar
        p.box((-0.27, -0.17, 1.32), (0.27, 0.17, 1.355), breeze_m, bevel=False)   # concrete chimney crown
        for sx in (-1, 1):
            for sy in (-1, 1):
                p.box((sx * 0.19 - 0.006, sy * 0.10 - 0.006, 1.355),
                      (sx * 0.19 + 0.006, sy * 0.10 + 0.006, 1.43), bronze, bevel=False)
        p.box((-0.25, -0.14, 1.43), (0.25, 0.14, 1.45), bronze, bevel=False)

    return dict(
        walls=white, roof_mat=P["gravel"], wall=glass_wall, wall_alt=slats, ground=glass_wall, entrance=entrance,
        garage=lambda p: (
            slab(p, white),
            garage_door(p, P, walnut, bronze, w=0.78, h=0.72, carriage=False, glass_top=True,
                        lamp_fn=cylinder_sconce, lamp_m=bronze),
        ),
        corner=lambda p: p.box((-0.515, -0.515, 0.0), (-0.485, -0.485, 1.0), bronze, bevel=False),
        cornice=eave,
        roof_corner=roof_corner,
        roof=lambda p: flat_roof(p, P["gravel"]),
        landmark=landmark,
    )


# ---- commercial ------------------------------------------------------------------------------------------------------

def _font_layer(p, text, center, size, depth, m, char_space=1.12, bevel_depth=0.0):
    """Extruded font layer facing -Y with custom kerning and optional trim-cap bevel."""
    cu = bpy.data.curves.new("chan_txt", "FONT")
    cu.body = text
    cu.size = size
    cu.extrude = depth * 0.5
    cu.space_character = char_space
    cu.align_x, cu.align_y = "CENTER", "CENTER"
    if bevel_depth > 0.0:
        cu.bevel_depth = bevel_depth
        cu.bevel_resolution = 1
    ob = bpy.data.objects.new("chan_txt", cu)
    bpy.context.scene.collection.objects.link(ob)
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(ob)
    bpy.data.curves.remove(cu)
    before = set(p.bm.verts)
    p.bm.from_mesh(me)
    bpy.data.meshes.remove(me)
    verts = [v for v in p.bm.verts if v not in before]
    rot = Matrix.Rotation(math.pi / 2, 4, "X")
    bmesh.ops.transform(p.bm, matrix=Matrix.Translation(center) @ rot, verts=verts)
    faces = list({f for v in verts for f in v.link_faces})
    bmesh.ops.recalc_face_normals(p.bm, faces=faces)
    p._finish(verts, m, False)
    return verts


def _channel_letter_row(p, text, y_wall, z_center, size,
                        raceway_m, return_m, trim_m, face_m, return_depth=0.040):
    """Individual dimensional channel letters (deep metallic returns, trim-cap rims, acrylic faces) on an aluminum raceway."""
    rw_h = size * 0.19
    rw_d = 0.018  # 9 cm deep extruded aluminum raceway box off the fascia
    y_rw_front = y_wall - rw_d

    # Deep 3D extruded metallic letter returns (projecting ~20 cm forward from the raceway face)
    y_ret_c = y_rw_front - return_depth * 0.5
    ret_verts = _font_layer(p, text, (0.0, y_ret_c, z_center), size, return_depth, return_m, char_space=1.15)
    # Fit raceway width tightly to the actual letter span (ending just inside outer stems like a real raceway install)
    xs_l = [v.co.x for v in ret_verts]
    rw_x0 = (min(xs_l) + 0.012) if xs_l else -0.34
    rw_x1 = (max(xs_l) - 0.012) if xs_l else 0.34
    rw_w = max(0.10, rw_x1 - rw_x0)

    # Main horizontal anodized aluminum raceway channel + slim top/bottom return flanges + concealed wall brackets
    p.box((rw_x0, y_rw_front, z_center - rw_h * 0.5),
          (rw_x1, y_wall + 0.004, z_center + rw_h * 0.5), raceway_m, bevel=False)
    p.box((rw_x0 - 0.004, y_rw_front - 0.002, z_center + rw_h * 0.5 - 0.003),
          (rw_x1 + 0.004, y_wall + 0.004, z_center + rw_h * 0.5 + 0.003), trim_m, bevel=False)
    p.box((rw_x0 - 0.004, y_rw_front - 0.002, z_center - rw_h * 0.5 - 0.003),
          (rw_x1 + 0.004, y_wall + 0.004, z_center - rw_h * 0.5 + 0.003), trim_m, bevel=False)
    for frac in (0.12, 0.38, 0.62, 0.88):
        bx = rw_x0 + rw_w * frac
        p.box((bx - 0.008, y_wall - 0.008, z_center - rw_h * 0.66),
              (bx + 0.008, y_wall + 0.004, z_center + rw_h * 0.66), trim_m, bevel=False)

    # Crisp brushed-aluminum trim-cap bezel rim at the front of each channel letter
    y_front = y_rw_front - return_depth
    _font_layer(p, text, (0.0, y_front - 0.001, z_center), size, 0.005, trim_m,
                char_space=1.15, bevel_depth=0.0022)
    # Glossy acrylic channel-letter front face seated cleanly inside the trim-cap lip
    _font_layer(p, text, (0.0, y_front - 0.0045, z_center), size, 0.004, face_m, char_space=1.15)


def supermarket(P):
    panel = mat("Tilt-up Concrete", (0.52, 0.50, 0.47), rough=0.84, archetype="concrete_panel",
                ashlar=((0.36, 0.35, 0.33), 2.2), weathering=0.40)
    fascia_panel = mat("Supermarket Sign Fascia", (0.60, 0.58, 0.54), rough=0.78, archetype="stucco", weathering=0.24)
    plinth = mat("Supermarket Plinth", (0.34, 0.33, 0.31), rough=0.88, archetype="concrete", weathering=0.45)
    joint = mat("Panel Joint", (0.26, 0.25, 0.24), rough=0.90, archetype="concrete")
    green = mat("Grocer Green", (0.09, 0.24, 0.14), rough=0.46, archetype="painted_metal", metal=0.25, weathering=0.22)
    alu = mat("Storefront Aluminum", (0.64, 0.66, 0.68), rough=0.28, metal=0.88, archetype="brushed_metal", weathering=0.20)
    galv = mat("Commercial Galvanized", (0.52, 0.54, 0.56), rough=0.42, metal=0.80, archetype="brushed_metal", weathering=0.40)
    galv_dark = mat("Commercial Steel Dark", (0.26, 0.28, 0.30), rough=0.48, metal=0.76, archetype="painted_metal", weathering=0.42)
    roll_m = mat("Loading Roll Door", (0.48, 0.49, 0.50), rough=0.46, metal=0.65,
                 archetype="corrugated_metal", tile=(1.8, 1.8), weathering=0.40)
    chan_raceway = mat("Sign Raceway Bronze", (0.14, 0.15, 0.16), rough=0.38, metal=0.78, archetype="painted_metal", weathering=0.22)
    chan_return = mat("Sign Letter Return", (0.16, 0.18, 0.17), rough=0.32, metal=0.86, archetype="brushed_metal", weathering=0.16)
    chan_face_green = mat("Sign Acrylic Green", (0.058, 0.24, 0.125), rough=0.18, coat=0.68,
                          archetype="gelcoat", weathering=0.04)
    chan_face_dark = mat("Sign Acrylic Slate", (0.10, 0.12, 0.115), rough=0.20, coat=0.62,
                         archetype="gelcoat", weathering=0.04)
    bollard_m = mat("Safety Bollard", (0.52, 0.36, 0.08), rough=0.42, metal=0.55, archetype="painted_metal", weathering=0.30)
    IP = interior_palette()

    def _wall_pack(p, x, z):
        """Commercial exterior LED/metal-halide wall-pack security light housing."""
        p.box((x - 0.032, FACE - 0.034, z - 0.022), (x + 0.032, FACE + 0.008, z + 0.022), P["charcoal"], bevel=False)
        p.box((x - 0.024, FACE - 0.036, z - 0.018), (x + 0.024, FACE - 0.018, z + 0.002), P["bulb"], bevel=False)

    def _bollard(p, x, y):
        p.cyl((x, y, 0.0), 0.017, 0.145, bollard_m, seg=10, bevel=False)
        p.sphere((x, y, 0.145), 0.017, bollard_m, sub=1)

    def wall(p):
        """Tilt-up concrete side/rear bay with reveal joints, structural pilaster, plinth & exterior wall-pack."""
        slab(p, panel)
        dress_slab(p, plinth, 0.0, 0.10, out=0.012)
        for x in (-0.25, 0.25):
            p.box((x - 0.005, FACE - 0.005, 0.0), (x + 0.005, FACE + 0.01, 1.0), joint, bevel=False)
        # Architectural tilt-up pilaster rib + horizontal reveal bands
        p.box((-0.50, FACE - 0.032, 0.0), (-0.43, FACE + 0.01, 1.0), panel, bevel=False)
        band(p, green, 0.80, 0.87, out=0.024)
        band(p, alu, 0.79, 0.80, out=0.028)
        band(p, alu, 0.87, 0.88, out=0.028)
        _wall_pack(p, 0.0, 0.66)

    def service_bay(p):
        """Side/rear commercial service bay: recessed loading-dock freight door, bumpers, service exit & utility box (R28)."""
        slab(p, panel)
        dress_slab(p, plinth, 0.0, 0.10, out=0.012)
        for x in (-0.25, 0.25):
            p.box((x - 0.005, FACE - 0.005, 0.0), (x + 0.005, FACE + 0.01, 1.0), joint, bevel=False)
        p.box((-0.50, FACE - 0.032, 0.0), (-0.43, FACE + 0.01, 1.0), panel, bevel=False)
        band(p, green, 0.80, 0.87, out=0.024)
        band(p, alu, 0.79, 0.80, out=0.028)
        band(p, alu, 0.87, 0.88, out=0.028)

        # Recessed sectional freight loading-dock door (2.2 m x 2.9 m) with black dock seals & rubber bumpers
        dw, dh, dz0 = 0.44, 0.45, 0.04
        p.holes.append(("rect", -0.14, dz0, dw + 0.04, dh + 0.02))
        p.ring(shape("rect", -0.14, dz0, dw + 0.04, dh + 0.02), shape("rect", -0.14, dz0, dw, dh),
               FACE - 0.035, FACE + REVEAL + 0.01, P["rubber"], bevel=False)
        p.box((-0.14 - dw * 0.5, FACE + REVEAL, dz0), (-0.14 + dw * 0.5, FACE + REVEAL + 0.015, dz0 + dh),
              roll_m, bevel=False)
        # Concrete dock apron lip + twin laminated rubber dock bumpers + protective bollards
        p.box((-0.38, FACE - 0.08, 0.0), (0.10, FACE + 0.01, dz0), plinth, bevel=False)
        for bx in (-0.34, 0.06):
            p.box((bx - 0.022, FACE - 0.065, 0.012), (bx + 0.022, FACE - 0.015, 0.068), P["rubber"], bevel=False)
            _bollard(p, bx, FACE - 0.11)
        # Steel service/emergency exit man-door (1.0 m x 2.2 m) with overhead metal rain hood & electrical meter box
        sw, sh = 0.20, 0.34
        p.holes.append(("rect", 0.28, 0.0, sw + 0.024, sh + 0.016))
        p.ring(shape("rect", 0.28, 0.0, sw + 0.024, sh + 0.016), shape("rect", 0.28, 0.0, sw, sh),
               FACE - 0.020, FACE + REVEAL, galv_dark, bevel=False)
        p.box((0.28 - sw * 0.5, FACE + REVEAL - 0.008, 0.0), (0.28 + sw * 0.5, FACE + REVEAL + 0.008, sh),
              galv, bevel=False)
        p.box((0.28 - sw * 0.5 - 0.04, FACE - 0.14, sh + 0.02), (0.28 + sw * 0.5 + 0.04, FACE + 0.01, sh + 0.042),
              galv_dark, bevel=False)
        # Exterior electrical disconnect / transformer box & conduit
        p.box((0.40, FACE - 0.045, 0.18), (0.48, FACE + 0.008, 0.34), galv_dark, bevel=True)
        p.cyl((0.44, FACE - 0.020, 0.34), 0.006, 0.32, galv, seg=6, bevel=False)
        _wall_pack(p, 0.28, 0.52)

    def storefront(p):
        """Reflective curtain-wall storefront backed by stocked supermarket aisles, steel canopy & bollards (R28)."""
        slab(p, panel, z0=0.60)
        # Clear architectural glazing (Part.box Case B triggers toon_kit.py's supermarket gondola interior!)
        p.box((-0.5, FACE + REVEAL, 0.065), (0.5, FACE + REVEAL + 0.01, 0.60), P["glass"], bevel=False)
        # Dark granite/concrete storefront knee wall
        p.box((-0.502, FACE - 0.015, 0.0), (0.502, FACE + REVEAL + 0.015, 0.068), plinth, bevel=False)
        # Anodized aluminum curtain-wall mullions + transom rail
        for x in (-0.5, -0.25, 0.0, 0.25):
            p.box((x - 0.010, FACE - 0.012, 0.065), (x + 0.010, FACE + REVEAL + 0.008, 0.60), alu, bevel=False)
        p.box((-0.5, FACE - 0.010, 0.42), (0.5, FACE + REVEAL + 0.008, 0.436), alu, bevel=False)
        p.box((-0.5, FACE - 0.012, 0.585), (0.5, FACE + REVEAL + 0.008, 0.605), alu, bevel=False)
        # Cantilevered steel storefront canopy with diagonal tension tie-rods
        p.box((-0.505, FACE - 0.40, 0.60), (0.505, FACE + 0.01, 0.65), green, bevel=False)
        p.box((-0.505, FACE - 0.415, 0.595), (0.505, FACE - 0.392, 0.655), alu, bevel=False)
        for tx in (-0.36, 0.36):
            _tube(p, (tx, FACE - 0.36, 0.648), (tx, FACE - 0.005, 0.785), 0.006, galv_dark, seg=6)
        band(p, green, 0.80, 0.87, out=0.024)
        band(p, alu, 0.79, 0.80, out=0.028)
        band(p, alu, 0.87, 0.88, out=0.028)
        # Protective front safety bollards
        _bollard(p, -0.34, FACE - 0.14)
        _bollard(p, 0.34, FACE - 0.14)

    def entrance(p):
        """Architectural entry tower with recessed automatic sliding glass doors and brushed channel-letter signage (R28)."""
        storefront(p)
        # Entry tower flanking piers & upper architectural massing (leaving real recessed vestibule portal open!)
        y_t = FACE - 0.34
        p.box((-0.62, y_t, 0.0), (-0.32, FACE + 0.01, 1.38), panel, bevel=False)
        p.box((0.32, y_t, 0.0), (0.62, FACE + 0.01, 1.38), panel, bevel=False)
        p.box((-0.62, y_t, 0.56), (0.62, FACE + 0.01, 1.38), panel, bevel=False)
        # Dark plinth wrap on entry piers
        p.box((-0.625, y_t - 0.006, 0.0), (-0.315, FACE + 0.01, 0.10), plinth, bevel=False)
        p.box((0.315, y_t - 0.006, 0.0), (0.625, FACE + 0.01, 0.10), plinth, bevel=False)

        # Recessed dark vestibule interior + automatic double sliding glass doors (3.0 m x 2.47 m) + glazed transom
        p.box((-0.32, y_t + 0.22, 0.0), (0.32, FACE + 0.01, 0.56), IP["slab_dark"], bevel=False)
        p.box((-0.32, y_t + 0.01, 0.0), (0.32, y_t + 0.22, 0.012), IP["floor_tile"], bevel=False)
        p.box((-0.24, y_t - 0.04, 0.0), (0.24, y_t + 0.02, 0.008), P["rubber"], bevel=False)  # entry walk-off mat
        # Aluminum automatic door header & vertical jambs/stiles
        p.box((-0.32, y_t - 0.01, 0.38), (0.32, y_t + 0.03, 0.42), alu, bevel=False)
        p.box((-0.32, y_t - 0.01, 0.54), (0.32, y_t + 0.03, 0.565), alu, bevel=False)
        for sx in (-0.31, -0.15, 0.0, 0.15, 0.31):
            p.box((sx - 0.008, y_t - 0.012, 0.0), (sx + 0.008, y_t + 0.025, 0.56), alu, bevel=False)
        # Transmissive glass sliding leaves + glazed upper transom
        p.box((-0.30, y_t + 0.004, 0.035), (0.30, y_t + 0.014, 0.38), P["glass"], bevel=False)
        p.box((-0.30, y_t + 0.004, 0.42), (0.30, y_t + 0.014, 0.54), P["glass"], bevel=False)
        # Kickplates & horizontal safety push-bars across sliding leaves
        p.box((-0.30, y_t - 0.008, 0.0), (0.30, y_t + 0.016, 0.036), alu, bevel=False)
        p.box((-0.29, y_t - 0.014, 0.18), (0.29, y_t + 0.004, 0.192), alu, bevel=False)

        # Clean architectural EIFS/precast tower fascia with aluminum coping, cornice belt, and reveal lines
        # (NO dark green chalkboard panel or cork-like frame!)
        p.box((-0.66, y_t - 0.042, 1.38), (0.66, FACE + 0.04, 1.44), alu, bevel=False)
        p.box((-0.64, y_t - 0.022, 1.315), (0.64, FACE + 0.02, 1.38), green, bevel=False)
        p.box((-0.64, y_t - 0.032, 1.300), (0.64, FACE + 0.02, 1.318), alu, bevel=False)
        # Clean light architectural sign fascia panel framed only by slim precast piers and aluminum cornice belt
        p.box((-0.56, y_t - 0.008, 0.69), (0.56, y_t + 0.005, 1.30), fascia_panel, bevel=False)
        # Crisp projecting aluminum canopy belt-course separating glass vestibule from upper sign fascia
        p.box((-0.65, y_t - 0.052, 0.645), (0.65, FACE + 0.02, 0.690), alu, bevel=False)
        p.box((-0.64, y_t - 0.025, 0.595), (0.64, FACE + 0.02, 0.645), green, bevel=False)
        # Subtle architectural concrete reveal grooves on the light fascia
        for rx in (-0.36, 0.36):
            p.box((rx - 0.003, y_t - 0.010, 0.69), (rx + 0.003, y_t + 0.002, 1.30), joint, bevel=False)

        # Individual dimensional channel letters (deep metallic returns, aluminum trim-caps, glossy acrylic faces)
        # mounted directly on horizontal anodized aluminum raceways across the clean light fascia
        y_fascia = y_t - 0.008
        _channel_letter_row(
            p, "FRESH", y_fascia, 1.115, 0.245,
            chan_raceway, chan_return, alu, chan_face_green, return_depth=0.042,
        )
        _channel_letter_row(
            p, "MARKET", y_fascia, 0.855, 0.170,
            chan_raceway, chan_return, alu, chan_face_dark, return_depth=0.038,
        )

        # Entry protection bollards flanking the automatic doors
        for bx in (-0.42, -0.54, 0.42, 0.54):
            _bollard(p, bx, y_t - 0.09)

    def cornice(p):
        """Commercial parapet wall with galvanized metal coping cap, drip edge & overflow scupper."""
        p.box((-0.502, FACE, 0.96), (0.502, FACE + 0.08, 1.14), panel, bevel=False)
        p.box((-0.505, FACE - 0.032, 1.14), (0.505, FACE + 0.10, 1.168), alu, bevel=False)
        # Exterior drainage overflow scupper box
        p.box((-0.035, FACE - 0.022, 1.00), (0.035, FACE + 0.02, 1.035), galv_dark, bevel=False)

    def rooftop_rtu_bank(p):
        """Properly scaled commercial packaged RTUs (4.5 m units), ductwork, louver banks & roof hatch (R28).

        Cell scale is (5.0 m, 5.0 m, 6.5 m); units span local X in [-2.6, 2.6] (26 m) well inside the 50 m x 40 m roof.
        """
        def _rtu(cx, cy):
            # Structural roof curb (4.5 m x 2.3 m -> 0.90 x 0.46 cells, height 1.55 m -> 0.24 cells)
            p.box((cx - 0.43, cy - 0.21, 1.0), (cx + 0.43, cy + 0.21, 1.045), galv_dark, bevel=False)
            # Main galvanized packaged RTU cabinet
            p.box((cx - 0.45, cy - 0.23, 1.045), (cx + 0.45, cy + 0.23, 1.24), galv, bevel=True)
            # Recessed dark condenser fan bays on top (2 fans per unit)
            for fx in (cx - 0.22, cx + 0.18):
                p.box((fx - 0.12, cy - 0.13, 1.235), (fx + 0.12, cy + 0.13, 1.255), galv_dark, bevel=False)
                p.cyl((fx, cy, 1.242), 0.095, 0.018, IP["slab_dark"], seg=16, bevel=False)
                p.cyl((fx, cy, 1.256), 0.098, 0.012, galv_dark, seg=16, bevel=False)
            # Side intake louver hood & dark louver grille
            p.box((cx - 0.38, cy - 0.26, 1.07), (cx + 0.08, cy - 0.22, 1.20), galv_dark, bevel=False)
            p.box((cx - 0.36, cy - 0.265, 1.08), (cx + 0.06, cy - 0.245, 1.19), IP["slab_dark"], bevel=False)
            # Supply & return sheet-metal trunk ducts dropping into roof penetration curbs
            p.box((cx + 0.45, cy - 0.13, 1.08), (cx + 0.68, cy - 0.02, 1.19), galv, bevel=False)
            p.box((cx + 0.45, cy + 0.02, 1.08), (cx + 0.68, cy + 0.13, 1.19), galv, bevel=False)
            p.box((cx + 0.56, cy - 0.14, 1.0), (cx + 0.69, cy + 0.14, 1.085), galv_dark, bevel=False)

        for rx, ry in ((-1.8, -0.7), (0.2, -0.7), (1.9, -0.7), (-0.9, 0.9), (1.2, 0.9)):
            _rtu(rx, ry)

        # Commercial roof access hatch + perimeter yellow safety guardrail
        hx, hy = -2.2, 0.95
        p.box((hx - 0.14, hy - 0.12, 1.0), (hx + 0.14, hy + 0.12, 1.075), galv_dark, bevel=False)
        p.box((hx - 0.155, hy - 0.135, 1.075), (hx + 0.155, hy + 0.135, 1.095), galv, bevel=False)
        for sx in (-0.18, 0.18):
            for sy in (-0.16, 0.16):
                p.cyl((hx + sx, hy + sy, 1.0), 0.008, 0.16, bollard_m, seg=6, bevel=False)
        for rz in (1.08, 1.155):
            p.box((hx - 0.18, hy - 0.16, rz), (hx + 0.18, hy - 0.15, rz + 0.009), bollard_m, bevel=False)
            p.box((hx - 0.18, hy + 0.15, rz), (hx + 0.18, hy + 0.16, rz + 0.009), bollard_m, bevel=False)
            p.box((hx - 0.18, hy - 0.16, rz), (hx - 0.17, hy + 0.16, rz + 0.009), bollard_m, bevel=False)

    return dict(
        walls=panel, wall=wall, wall_alt=service_bay, ground=storefront, entrance=entrance,
        corner=lambda p: column(p, panel, r=0.05),
        cornice=cornice,
        roof=lambda p: flat_roof(p, P["gravel"]),
        landmark=rooftop_rtu_bank,
    )


def _round_log_span(p, x0, x1, yc, zc, ry, rz, log_m, check_m, course_idx, span_idx, seg=16):
    """Smooth curved round horizontal log along X with real recessed 3D longitudinal drying checks (V-grooves)."""
    length = x1 - x0
    if length < 0.008:
        return
    # Determine organic deterministic longitudinal checking fissures (not every span; varied length & position)
    checks = []
    if length >= 0.18:
        max_chk = 2 if length >= 0.62 else 1
        for ci in range(max_chk):
            # ~70% chance of a check per eligible slot so logs look naturally weathered, not machine-slotted
            if _hash01(course_idx, span_idx * 11 + ci * 5 + 4, 97) < 0.28:
                continue
            sub_a = x0 + length * (0.07 + ci * 0.48)
            sub_b = x0 + length * (0.46 + ci * 0.46)
            u0 = _hash01(course_idx, span_idx * 7 + ci * 3, 91)
            u1 = _hash01(course_idx, span_idx * 7 + ci * 3 + 1, 91)
            clen = min(sub_b - sub_a, max(0.08, (sub_b - sub_a) * (0.42 + u0 * 0.45)))
            cx0 = sub_a + (sub_b - sub_a - clen) * u1
            cx1 = cx0 + clen
            # Pick a front-facing longitudinal vertex index (around angle pi -> -Y outward belly)
            half_seg = seg // 2
            ang_off = int((_hash01(course_idx, span_idx * 7 + ci * 3 + 2, 91) - 0.5) * 4.5)
            k_ang = (half_seg + ang_off) % seg
            checks.append((cx0, 0.5 * (cx0 + cx1), cx1, k_ang))

    # Build sorted X station slices so every check starts, deepens, and tapers smoothly
    xs_raw = [x0, x1]
    for cx0, cxm, cx1, _ in checks:
        xs_raw.extend([cx0, cx0 + (cxm - cx0) * 0.35, cxm, cx1 - (cx1 - cxm) * 0.35, cx1])
    xs = [xs_raw[0]]
    for xv in sorted(xs_raw):
        if xv - xs[-1] > 0.004:
            xs.append(xv)
    if xs[-1] < x1 - 1e-4:
        xs[-1] = x1

    # Angular samples around the circular log profile (theta=0 -> +Y back, theta=pi -> -Y front belly)
    # Narrow angular flanking (+/-0.044 rad -> ~6 mm fine drying check width) keeps checks crisp and realistic
    base_angles = [2.0 * math.pi * k / seg for k in range(seg)]
    check_angles = {}
    extra = set()
    for idx_c, (_, _, _, k_ang) in enumerate(checks):
        th = base_angles[k_ang]
        check_angles[idx_c] = th
        extra.add(th - 0.044)
        extra.add(th)
        extra.add(th + 0.044)
    angles = sorted({round(a % (2.0 * math.pi), 6) for a in base_angles} | {round(a % (2.0 * math.pi), 6) for a in extra})
    n_ang = len(angles)

    # Identify exact angular index for each check center
    check_ring_idx = []
    for idx_c, (cx0, cxm, cx1, _) in enumerate(checks):
        th = round(check_angles[idx_c] % (2.0 * math.pi), 6)
        k = min(range(n_ang), key=lambda i: abs(angles[i] - th))
        check_ring_idx.append((cx0, cx1, k))

    bm = p.bm
    rings = []
    for xv in xs:
        ring = []
        for ai, th in enumerate(angles):
            indent = 0.0
            for cx0, cx1, ck in check_ring_idx:
                if ai == ck and cx0 < xv < cx1:
                    t = (xv - cx0) / max(cx1 - cx0, 1e-5)
                    # Smooth tapered crack depth: fine pointed ends, realistic recessed drying check along middle
                    indent = max(indent, math.sin(math.pi * t) ** 0.75 * 0.16)
            r_scale = 1.0 - indent
            y = yc + ry * r_scale * math.cos(th)
            z = zc + rz * r_scale * math.sin(th)
            ring.append(bm.verts.new((xv, y, z)))
        rings.append(ring)

    mi_log = p._mi(log_m)
    mi_chk = p._mi(check_m)
    all_faces = []
    check_faces = set()
    for si in range(len(rings) - 1):
        r0, r1 = rings[si], rings[si + 1]
        xm = 0.5 * (xs[si] + xs[si + 1])
        for ai in range(n_ang):
            aj = (ai + 1) % n_ang
            f = bm.faces.new((r0[ai], r1[ai], r1[aj], r0[aj]))
            is_chk = any(cx0 < xm < cx1 and (ai == ck or aj == ck) for cx0, cx1, ck in check_ring_idx)
            f.material_index = mi_chk if is_chk else mi_log
            f.smooth = not is_chk
            if is_chk:
                check_faces.add(f)
            all_faces.append(f)

    # End caps (flat shaded)
    f_cap0 = bm.faces.new(rings[0][::-1])
    f_cap1 = bm.faces.new(rings[-1])
    for fc in (f_cap0, f_cap1):
        fc.material_index = mi_log
        fc.smooth = False
        all_faces.append(fc)

    bmesh.ops.recalc_face_normals(bm, faces=all_faces)
    for e in {e for f in all_faces for e in f.edges}:
        e[p.bw] = 0.0
        if len(e.link_faces) == 2:
            in_chk_or_cap = any(lf in check_faces or lf in (f_cap0, f_cap1) for lf in e.link_faces)
            e.smooth = (not in_chk_or_cap) and (e.calc_face_angle(0.0) < 0.65)
        else:
            e.smooth = False
    p._project_uvs(all_faces)


def rv_office(P):
    # 5 weathered peeled-pine/cedar log wood materials for distinct per-log colour & tone variation
    log_mats = (
        mat("Lodge Log Honey", (0.29, 0.215, 0.148), rough=0.78, archetype="wood", weathering=0.58),
        mat("Lodge Log Cedar", (0.24, 0.175, 0.122), rough=0.83, archetype="wood", weathering=0.66),
        mat("Lodge Log Golden", (0.32, 0.242, 0.168), rough=0.76, archetype="wood", weathering=0.56),
        mat("Lodge Log Aged", (0.215, 0.172, 0.132), rough=0.86, archetype="wood", weathering=0.72),
        mat("Lodge Log Weathered", (0.26, 0.212, 0.164), rough=0.82, archetype="wood", weathering=0.68),
    )
    logs = log_mats[0]
    log_check = mat("Log Check Crevice", (0.078, 0.046, 0.026), rough=0.94, archetype="bark", weathering=0.55)
    gable_logs = mat("Lodge Gable Logs", (0.26, 0.195, 0.136), rough=0.82, archetype="lap_siding",
                     siding=((0.09, 0.068, 0.048), 1.0), tile=(2.0, 2.0), weathering=0.64)
    chink = mat("Log Chinking", (0.54, 0.50, 0.44), rough=0.90, archetype="stucco", weathering=0.35)
    log_ends = (
        mat("Log End Grain A", (0.36, 0.29, 0.215), rough=0.85, archetype="wood", weathering=0.52),
        mat("Log End Grain B", (0.30, 0.24, 0.178), rough=0.88, archetype="wood", weathering=0.60),
    )
    deck_m = mat("Lodge Porch Deck", (0.28, 0.18, 0.10), rough=0.74, archetype="wood", weathering=0.42)
    green = mat("Lodge Green", (0.11, 0.22, 0.14), rough=0.48, archetype="wood", weathering=0.28)
    roof = mat("Lodge Roof Metal", (0.10, 0.18, 0.13), rough=0.38, metal=0.72,
               archetype="standing_seam", tile=(1.6, 1.6), weathering=0.35)
    sign_wood = mat("Carved Sign Cedar", (0.20, 0.11, 0.055), rough=0.62, archetype="wood", weathering=0.30)
    river_stone = mat("River Stone", (0.38, 0.37, 0.34), rough=0.88, archetype="stone",
                      ashlar=((0.24, 0.23, 0.21), 8.0), weathering=0.45)
    iron = P["charcoal"]

    # Deterministic per-course material order (ensures no two adjacent log courses share the same tone)
    n_logs = 9
    course_mat_idx = (1, 0, 3, 2, 4, 1, 2, 0, 3)

    def _log_courses(p):
        """Real 3D smooth curved round log courses with recessed mortar chinking, checking cracks & colour variation."""
        lh = 1.0 / n_logs
        # True world-metric circular cross-section (cell = 3.2 m wide x 3.0 m tall): r ~ 14.2 cm -> 28.4 cm round logs
        base_r_m = 0.142
        for i in range(n_logs):
            zc = (i + 0.5) * lh
            r_var = 1.0 + (_hash01(i, 3, 73) - 0.5) * 0.07  # subtle natural hand-peeled log girth variation
            ry = (base_r_m * r_var) / 3.2
            rz = (base_r_m * r_var) / 3.0
            yc = FACE + 0.008  # front belly projects cleanly to FACE - 0.0365, deep chinking cove above & below
            z0 = zc - rz * 0.92
            z1 = zc + rz * 0.92
            lm = log_mats[course_mat_idx[i % len(course_mat_idx)]]
            for si, (ax, bx) in enumerate(_cut_spans(p, -0.502, 0.502, z0, z1)):
                _round_log_span(p, ax, bx, yc, zc, ry, rz, lm, log_check, i, si, seg=16)

    def _lodge_window_trim_and_shutters(p, cx=0.0, z0=0.30, w=0.30, h=0.42, ft=0.028):
        """Proud rustic timber window buck casing + board-and-batten lodge shutters mounted OVER the round log bellies."""
        # Log bellies protrude to FACE - 0.038; buck casing and shutters sit cleanly proud at FACE - 0.044..0.064
        x_in_l, x_in_r = cx - w * 0.5, cx + w * 0.5
        x_out_l, x_out_r = x_in_l - ft - 0.012, x_in_r + ft + 0.012
        zb, zt = z0 - ft, z0 + h + ft
        # Proud timber buck surround framing the opening cleanly past all round log bellies
        p.box((x_out_l, FACE - 0.054, zb), (x_in_l, FACE + 0.012, zt), green, bevel=False)
        p.box((x_in_r, FACE - 0.054, zb), (x_out_r, FACE + 0.012, zt), green, bevel=False)
        p.box((x_out_l - 0.016, FACE - 0.068, zt), (x_out_r + 0.016, FACE + 0.012, zt + 0.036), green, bevel=True)
        p.box((x_out_l - 0.020, FACE - 0.072, zb - 0.032), (x_out_r + 0.020, FACE + 0.012, zb), green, bevel=True)

        # Proud exterior board-and-batten rustic lodge shutters mounted ON the exterior of the log wall
        sh_w = w * 0.44  # 0.132 cells (~42 cm wide per shutter)
        y_sh_back = FACE - 0.042  # strictly clear of log crests (FACE - 0.038)!
        y_sh_front = FACE - 0.056
        for side in (-1, 1):
            sx0 = (x_out_l - 0.010 - sh_w) if side < 0 else (x_out_r + 0.010)
            sx1 = sx0 + sh_w
            # Vertical timber standoff cleat bridging back cleanly against the logs
            p.box((sx0 + 0.014, FACE - 0.042, z0 + 0.01), (sx1 - 0.014, FACE - 0.010, z0 + h - 0.01), green, bevel=False)
            # 3 vertical plank boards with crisp V-groove gaps
            n_planks = 3
            pw = sh_w / n_planks
            for k in range(n_planks):
                px0 = sx0 + k * pw + 0.0025
                px1 = sx0 + (k + 1) * pw - 0.0025
                p.box((px0, y_sh_front, z0), (px1, y_sh_back, z0 + h), green, bevel=False)
            # Top & bottom horizontal batten crossbars on front of shutter
            for bz in (z0 + 0.055, z0 + h - 0.075):
                p.box((sx0 - 0.002, y_sh_front - 0.009, bz), (sx1 + 0.002, y_sh_front + 0.002, bz + 0.026),
                      green, bevel=False)
            # Wrought-iron strap hinges joining shutter to proud window buck trim
            hx0 = (sx1 - 0.068) if side < 0 else (sx0 - 0.018)
            hx1 = (sx1 + 0.018) if side < 0 else (sx0 + 0.068)
            for hz in (z0 + 0.068, z0 + h - 0.062):
                p.box((hx0, y_sh_front - 0.013, hz - 0.007), (hx1, y_sh_front - 0.007, hz + 0.007), iron, bevel=False)

    def wall(p):
        slab(p, chink)  # recessed mortar chinking shows cleanly in the shadow grooves between curved round logs
        window(p, P, 0.0, 0.30, 0.30, 0.42, ft=0.028, frame=green, shutters=None, muntins=(1, 1), sill=False)
        _log_courses(p)
        _lodge_window_trim_and_shutters(p, 0.0, 0.30, 0.30, 0.42, ft=0.028)

    def entrance(p):
        slab(p, chink)
        # Real-scale 2.13 m lodge-green door resting cleanly ON the timber porch deck (z0 = 0.09)
        door(p, P, 0.0, 0.09, 0.29, 0.71, green)
        _log_courses(p)
        # Proud timber door buck casing extending cleanly past the round log bellies
        p.box((-0.190, FACE - 0.054, 0.09), (-0.145, FACE + 0.012, 0.84), green, bevel=False)
        p.box((0.145, FACE - 0.054, 0.09), (0.190, FACE + 0.012, 0.84), green, bevel=False)
        p.box((-0.205, FACE - 0.066, 0.825), (0.205, FACE + 0.012, 0.862), green, bevel=True)
        # Timber mounting plinth behind coach lantern so fixture sits proud of the curved logs
        p.box((0.23 - 0.026, FACE - 0.044, 0.60 - 0.052), (0.23 + 0.026, FACE + 0.008, 0.60 + 0.052), log_mats[1], bevel=False)
        coach_lantern(p, P, 0.23, 0.60, metal_m=iron)

        # Raised timber plank porch deck on stone pier footings + two entry steps
        p.box((-0.51, FACE - 0.50, 0.065), (0.51, FACE + 0.01, 0.092), deck_m, bevel=False)
        for sx in (-0.45, 0.0, 0.45):
            p.box((sx - 0.045, FACE - 0.49, 0.0), (sx + 0.045, FACE - 0.40, 0.068), river_stone, bevel=False)
        p.box((-0.50, FACE - 0.48, 0.0), (0.50, FACE - 0.45, 0.065), log_mats[3], bevel=False)  # timber rim joist skirt
        p.box((-0.20, FACE - 0.61, 0.032), (0.20, FACE - 0.50, 0.062), deck_m, bevel=False)
        p.box((-0.20, FACE - 0.72, 0.0), (0.20, FACE - 0.61, 0.032), deck_m, bevel=False)

        # Smooth round peeled-log porch posts + angled timber knee-brace struts (seg=14 -> smooth curved shading)
        for idx_s, sx in enumerate((-1, 1)):
            px = sx * 0.44
            pm = log_mats[1 if idx_s else 0]
            p.cyl((px, FACE - 0.44, 0.090), 0.034, 0.77, pm, seg=14, bevel=False)
            _tube(p, (px, FACE - 0.44, 0.72), (px - sx * 0.13, FACE - 0.44, 0.84), 0.022, log_mats[2], seg=12)
            _tube(p, (px, FACE - 0.44, 0.72), (px, FACE - 0.30, 0.84), 0.022, log_mats[2], seg=12)
            # Stair-opening rustic newel posts
            p.cyl((sx * 0.20, FACE - 0.44, 0.090), 0.026, 0.34, log_mats[4], seg=12, bevel=False)

        # Rustic peeled-log porch railing flanking the entry steps (guard height 0.96 m above deck, R11/R29)
        porch_railing(p, log_mats[2], -0.44, -0.20, FACE - 0.44, 0.092, h=0.31, n=4, post=0.011, round_posts=True)
        porch_railing(p, log_mats[2], 0.20, 0.44, FACE - 0.44, 0.092, h=0.31, n=4, post=0.011, round_posts=True)
        porch_railing_side(p, log_mats[2], -0.44, FACE - 0.44, FACE, 0.092, h=0.31, n=5, post=0.011, round_posts=True)
        porch_railing_side(p, log_mats[2], 0.44, FACE - 0.44, FACE, 0.092, h=0.31, n=5, post=0.011, round_posts=True)

        # Log porch header beam + sloped forest-green standing-seam metal porch roof + exposed timber rafters
        _tube(p, (-0.51, FACE - 0.44, 0.855), (0.51, FACE - 0.44, 0.855), 0.036, log_mats[1], seg=14)
        for rx in (-0.42, -0.21, 0.0, 0.21, 0.42):
            _tube(p, (rx, FACE - 0.48, 0.865), (rx, FACE + 0.01, 0.945), 0.018, log_mats[4], seg=12)
        prof_yz = [(FACE - 0.52, 0.855), (FACE + 0.01, 0.940), (FACE + 0.01, 0.972), (FACE - 0.52, 0.888)]
        f_l = [p.bm.verts.new((-0.54, y, z)) for y, z in prof_yz]
        f_r = [p.bm.verts.new((0.54, y, z)) for y, z in prof_yz]
        p.bm.faces.new(f_l[::-1])
        p.bm.faces.new(f_r)
        for i in range(4):
            j = (i + 1) % 4
            p.bm.faces.new((f_l[i], f_l[j], f_r[j], f_r[i]))
        bmesh.ops.recalc_face_normals(p.bm, faces=list({f for v in f_l + f_r for f in v.link_faces}))
        p._finish(f_l + f_r, roof, True)

        # Carved hanging wooden sign suspended under the porch beam on wrought-iron chains (z = 0.68..0.785 = 2.04 m clearance)
        for cx in (-0.23, 0.23):
            p.cyl((cx, FACE - 0.47, 0.780), 0.005, 0.075, iron, seg=6, bevel=False)
        p.box((-0.31, FACE - 0.486, 0.680), (0.31, FACE - 0.456, 0.782), sign_wood, bevel=False)
        p.ring(shape("rect", 0.0, 0.685, 0.60, 0.092), shape("rect", 0.0, 0.693, 0.57, 0.076),
               FACE - 0.490, FACE - 0.482, logs, bevel=False)
        p.text("PINE HOLLOW RV", (0.0, FACE - 0.492, 0.731), 0.046, 0.008, P["cream"])

    def notched_corner(p):
        """Smooth round interlocking saddle-notched log ends with per-log colour variation & radial end checking (R29)."""
        lh = 1.0 / n_logs
        r_log = 0.145 / 3.1
        for i in range(n_logs):
            zc = (i + 0.5) * lh
            r_var = 1.0 + (_hash01(i, 3, 73) - 0.5) * 0.07
            r = r_log * r_var
            lm = log_mats[course_mat_idx[i % len(course_mat_idx)]]
            em = log_ends[i % len(log_ends)]
            ang = (_hash01(i, 5, 103) - 0.5) * math.pi * 1.4 - math.pi * 0.5
            if i % 2 == 0:
                # X-axis round log extending past -X corner
                _tube(p, (-0.588, -0.50, zc), (-0.45, -0.50, zc), r, lm, seg=16)
                _tube(p, (-0.593, -0.50, zc), (-0.586, -0.50, zc), r * 0.90, em, seg=16)
                # Natural radial drying check split at a per-log angle on exposed end-grain face
                _tube(p, (-0.594, -0.50, zc),
                      (-0.594, -0.50 + math.cos(ang) * r * 0.78, zc + math.sin(ang) * r * 0.78),
                      0.0020, log_check, seg=4)
            else:
                # Y-axis round log extending past -Y corner
                _tube(p, (-0.50, -0.588, zc), (-0.50, -0.45, zc), r, lm, seg=16)
                _tube(p, (-0.50, -0.593, zc), (-0.50, -0.586, zc), r * 0.90, em, seg=16)
                _tube(p, (-0.50, -0.594, zc),
                      (-0.50 + math.cos(ang) * r * 0.78, -0.594, zc + math.sin(ang) * r * 0.78),
                      0.0020, log_check, seg=4)

    return dict(
        walls=gable_logs, roof_mat=roof, wall=wall, ground=wall, entrance=entrance,
        corner=notched_corner,
        cornice=lambda p: frieze_eave(p, log_mats[1], green, h=0.055, out=0.022),
        roof=lambda p: flat_roof(p, roof),
        landmark=lambda p: chimney(p, P, river_stone, P["cream"], x=0.18, y=0.10, w=0.28, d=0.22),
    )


TYPES = [
    dict(name="Ranch House", role="Single-family home", motif="brick wainscot, picture window, hip roof, attached garage",
         build=ranch, cell=(3.4, 3.0), nx=(4, 6), ny=(3, 3), nz=(1, 1), setback=0.0, noise=0.0, weight=3,
         footprints=("rect", "L"), roofs=("hip", "gable"), pitch=0.35, rise=0.8),
    dict(name="Colonial", role="Single-family home", motif="symmetry, shutters, portico, arched centre window",
         build=colonial, cell=(3.3, 3.0), nx=(3, 5), ny=(3, 3), nz=(2, 2), setback=0.0, noise=0.0, weight=3,
         footprints=("rect", "L"), roofs=("gable",), pitch=0.55, rise=1.2, wing=(0, 1)),
    dict(name="Craftsman", role="Single-family home", motif="deep porch, tapered columns on stone piers, rafter tails",
         build=craftsman, cell=(3.4, 3.0), nx=(3, 4), ny=(3, 4), nz=(1, 1), setback=0.0, noise=0.0, weight=2,
         footprints=("rect", "L"), roofs=("gable",), pitch=0.5, rise=1.0),
    dict(name="Cape Cod", role="Single-family home", motif="steep roof with dormers, cedar shingles, arched hood",
         build=cape_cod, cell=(3.3, 3.0), nx=(3, 4), ny=(2, 3), nz=(1, 1), setback=0.0, noise=0.0, weight=2,
         footprints=("rect",), roofs=("gable",), pitch=1.15, rise=2.2),
    dict(name="Modern Farmhouse", role="Single-family home", motif="board and batten, black frames, metal roof",
         build=modern_farmhouse, cell=(3.5, 3.1), nx=(3, 5), ny=(3, 3), nz=(1, 2), setback=0.0, noise=0.0, weight=2,
         footprints=("rect", "L", "T"), roofs=("gable",), pitch=0.9, rise=1.8),
    dict(name="Mid-Century", role="Single-family home", motif="glass walls, walnut slats, breeze blocks, flat roof",
         build=mid_century, cell=(3.6, 3.0), nx=(4, 6), ny=(3, 3), nz=(1, 1), setback=0.0, noise=0.0, weight=1,
         footprints=("rect", "L"), roofs=("flat",), clutter_density=0.0),
]
SUPERMARKET = dict(name="Supermarket", role="Groceries", motif="tilt-up panels, storefront, entry tower with sign",
                   build=supermarket, cell=(5.0, 6.5), nx=(10, 12), ny=(8, 9), nz=(1, 1), setback=0.0, noise=0.0,
                   weight=0, footprints=("rect",), roofs=("flat",))
RV_OFFICE = dict(name="RV Park Office", role="Campground office", motif="log siding, porch, stone chimney",
                 build=rv_office, cell=(3.2, 3.0), nx=(3, 3), ny=(2, 3), nz=(1, 1), setback=0.0, noise=0.0, weight=0,
                 footprints=("rect",), roofs=("gable",), pitch=0.6, rise=1.2)


def _with_walkway(build):
    def wrapped(P):
        fns = build(P)
        entrance = fns["entrance"]
        fns["entrance"] = lambda p: (entrance(p), walkway(p))
        return fns
    return wrapped


for _t in TYPES + [RV_OFFICE]:
    _t["build"] = _with_walkway(_t["build"])

ALL = TYPES + [SUPERMARKET, RV_OFFICE]
HOUSES = TYPES
