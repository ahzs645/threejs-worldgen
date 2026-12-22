"""Farm building types for the rural zone, in the building_types.TYPES format (same gradient-descent building nodes).

    Farmhouse      two storeys, white clapboard (cut around openings), shutters, deep porch with open stairs, chimney
    Barn           red board-and-batten (cut around openings), stone plinth, sliding doors, hay hood, ridge cupola
    Machine Shed   corrugated steel (ribs cut around openings), roll-up bays, recessed man-door, louvered vents
    Chicken Coop   weathered timber planks, real-scale walk-in door, 3D wire mesh, nest box, pop hole + hatch, ridge vent

Module conventions are in building_types.py (unit cell, face at y = -0.5, outward -y).
"""

import math

import bmesh
from building_types import column, disc, railing
from toon_kit import FACE, REVEAL, door, interior_palette, mat, shape, slab, window


def _dress_slab(p, x0, x1, z0, z1, y0, y1, m):
    """Register a facade dressing layer (clapboard, batten, rib, plinth) so Part._build_slabs() clips it to p.holes."""
    p.slabs.append((x0, x1, z0, z1, y0, y1, m))


def _extrude_yz(p, pts_yz, x0, x1, m, bevel=False):
    """Extrude a closed 2D profile in the YZ plane along X from x0 to x1."""
    front = [p.bm.verts.new((x0, yv, zv)) for yv, zv in pts_yz]
    back = [p.bm.verts.new((x1, yv, zv)) for yv, zv in pts_yz]
    n = len(pts_yz)
    faces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
    for i in range(n):
        j = (i + 1) % n
        faces.append(p.bm.faces.new((front[i], back[i], back[j], front[j])))
    bmesh.ops.recalc_face_normals(p.bm, faces=faces)
    p._finish(front + back, m, bevel)


def _clip_segment_rect(x0, z0, x1, z1, rx0, rz0, rx1, rz1):
    """Liang-Barsky 2D segment clip against axis-aligned rectangle [rx0, rx1] x [rz0, rz1]."""
    dx, dz = x1 - x0, z1 - z0
    t0, t1 = 0.0, 1.0
    for p_val, q_val in (
        (-dx, x0 - rx0),
        (dx, rx1 - x0),
        (-dz, z0 - rz0),
        (dz, rz1 - z0),
    ):
        if abs(p_val) < 1e-12:
            if q_val < 0.0:
                return None
        else:
            t = q_val / p_val
            if p_val < 0.0:
                if t > t1:
                    return None
                if t > t0:
                    t0 = t
            else:
                if t < t0:
                    return None
                if t < t1:
                    t1 = t
    if t1 - t0 < 1e-4:
        return None
    return (x0 + t0 * dx, z0 + t0 * dz, x0 + t1 * dx, z0 + t1 * dz)


def _wire_mesh(p, cx, z0, w, h, y, m, cell_size=(2.0, 2.15), hex_r_m=0.042, wire_r_m=0.0026):
    """Real 3D hexagonal chicken-wire mesh strictly clipped to [cx-w/2, cx+w/2] x [z0, z0+h] (survives GLB 1:1)."""
    cw, ch = cell_size
    w_m, h_m = w * cw, h * ch
    r = hex_r_m
    dx = 1.5 * r
    dy = math.sqrt(3.0) * r

    cols = int(math.ceil(w_m / dx)) + 3
    rows = int(math.ceil(h_m / dy)) + 3
    edges = {}

    def qkey(px, pz):
        return (int(round(px * 2000.0)), int(round(pz * 2000.0)))

    for col in range(-1, cols):
        for row in range(-1, rows):
            hx = col * dx
            hz = row * dy + (0.5 * dy if (col & 1) else 0.0)
            pts = [
                (hx + r * math.cos(k * math.pi / 3.0), hz + r * math.sin(k * math.pi / 3.0))
                for k in range(6)
            ]
            for k in range(6):
                a, b = pts[k], pts[(k + 1) % 6]
                ka, kb = qkey(*a), qkey(*b)
                ek = (ka, kb) if ka < kb else (kb, ka)
                if ek not in edges:
                    edges[ek] = (a, b)

    bx0 = cx - w * 0.5
    wire_y = wire_r_m / cw
    verts_all = []
    mi = p._mi(m)
    faces_all = []

    for (ax, az), (bx, bz) in edges.values():
        clipped = _clip_segment_rect(ax, az, bx, bz, 0.0, 0.0, w_m, h_m)
        if clipped is None:
            continue
        x0m, z0m, x1m, z1m = clipped
        sdx, sdz = x1m - x0m, z1m - z0m
        slen = math.hypot(sdx, sdz)
        if slen < 0.003:
            continue
        # Perpendicular half-width in metres, then map to unit-cell coordinates
        nx = (-sdz / slen) * wire_r_m
        nz = (sdx / slen) * wire_r_m
        ux0, uz0 = bx0 + x0m / cw, z0 + z0m / ch
        ux1, uz1 = bx0 + x1m / cw, z0 + z1m / ch
        unx, unz = nx / cw, nz / ch

        # Slim 4-sided 3D wire bar (8 tris per segment, bevel=False)
        ring0 = [
            p.bm.verts.new((ux0 - unx, y - wire_y, uz0 - unz)),
            p.bm.verts.new((ux0 + unx, y - wire_y, uz0 + unz)),
            p.bm.verts.new((ux0 + unx, y + wire_y, uz0 + unz)),
            p.bm.verts.new((ux0 - unx, y + wire_y, uz0 - unz)),
        ]
        ring1 = [
            p.bm.verts.new((ux1 - unx, y - wire_y, uz1 - unz)),
            p.bm.verts.new((ux1 + unx, y - wire_y, uz1 + unz)),
            p.bm.verts.new((ux1 + unx, y + wire_y, uz1 + unz)),
            p.bm.verts.new((ux1 - unx, y + wire_y, uz1 - unz)),
        ]
        seg_faces = []
        for i in range(4):
            j = (i + 1) % 4
            seg_faces.append(p.bm.faces.new((ring0[i], ring1[i], ring1[j], ring0[j])))
        bmesh.ops.recalc_face_normals(p.bm, faces=seg_faces)
        for f in seg_faces:
            f.material_index = mi
            f.smooth = False
            for e in f.edges:
                e[p.bw] = 0.0
                e.smooth = False
        faces_all.extend(seg_faces)
        verts_all.extend(ring0)
        verts_all.extend(ring1)

    if faces_all:
        p._project_uvs(faces_all)


def brace(p, m, x0, z0, x1, z1, w=0.028, y0=FACE - 0.036, y1=FACE - 0.016):
    """Diagonal board from (x0, z0) to (x1, z1) in the facade plane."""
    p.prism(
        [(x0, z0), (x0 + w, z0), (x1, z1), (x1 - w, z1)]
        if x1 > x0
        else [(x0 - w, z0), (x0, z0), (x1 + w, z1), (x1, z1)],
        y0,
        y1,
        m,
    )


def x_door(p, frame, panel, x0, x1, z0, z1, y_face=FACE, iron=None, hinge_side=None, handle_side=None):
    """Barn door leaf: vertical-plank panel, perimeter frame, X bracing, and optional iron strap hinges/handle."""
    fw = min(0.036, (x1 - x0) * 0.14)
    p.box((x0, y_face - 0.018, z0), (x1, y_face + 0.012, z1), panel, bevel=False)
    for a, b, c, d in (
        (x0, z0, x1, z0 + fw),
        (x0, z1 - fw, x1, z1),
        (x0, z0, x0 + fw, z1),
        (x1 - fw, z0, x1, z1),
    ):
        p.box((a, y_face - 0.034, b), (c, y_face - 0.012, d), frame)
    brace(p, frame, x0 + fw, z0 + fw, x1 - fw, z1 - fw, w=fw * 0.78, y0=y_face - 0.030, y1=y_face - 0.014)
    brace(p, frame, x1 - fw, z0 + fw, x0 + fw, z1 - fw, w=fw * 0.78, y0=y_face - 0.030, y1=y_face - 0.014)
    if iron is not None:
        h = z1 - z0
        w = x1 - x0
        if hinge_side in (-1, 1):
            for fz in (0.18, 0.82):
                hz = z0 + h * fz
                if hinge_side == -1:
                    p.box((x0 - 0.008, y_face - 0.042, hz - 0.012), (x0 + min(0.14, w * 0.38), y_face - 0.030, hz + 0.012), iron, bevel=False)
                else:
                    p.box((x1 - min(0.14, w * 0.38), y_face - 0.042, hz - 0.012), (x1 + 0.008, y_face - 0.030, hz + 0.012), iron, bevel=False)
        if handle_side in (-1, 1):
            hx = (x0 + fw * 0.6) if handle_side == -1 else (x1 - fw * 0.6)
            hz = z0 + h * 0.45
            p.box((hx - 0.007, y_face - 0.056, hz - 0.045), (hx + 0.007, y_face - 0.044, hz + 0.045), iron, bevel=False)
            for ez in (hz - 0.040, hz + 0.040):
                p.box((hx - 0.009, y_face - 0.048, ez - 0.008), (hx + 0.009, y_face - 0.030, ez + 0.008), iron, bevel=False)


def boards(p, m, n=12, z0=0.0, z1=1.0, out=0.011, hw=0.007):
    """Vertical battens over wall boards (clipped automatically around p.holes)."""
    for i in range(n):
        x = -0.5 + (i + 0.5) / n
        _dress_slab(p, x - hw, x + hw, z0, z1, FACE - out, FACE + 0.004, m)


def laps(p, m, n=14, z0=0.0, z1=1.0, out=0.009):
    """Horizontal clapboard shadow ledges (clipped automatically around p.holes)."""
    step = (z1 - z0) / n
    lip = min(0.011, step * 0.22)
    for i in range(n):
        z = z0 + step * i
        _dress_slab(p, -0.5, 0.5, z, z + lip, FACE - out, FACE + 0.004, m)


def _porch_railing(p, m, x0, x1, y, z_deck, h=0.307, spacing=0.068, post_r=0.008):
    """Real-scale porch balustrade with bottom rail, vertical balusters, and contoured handrail."""
    span = x1 - x0
    if span < 0.03:
        return
    n = max(2, int(round(span / spacing)))
    # Bottom shoe rail & top handrail
    p.box((x0, y - 0.012, z_deck + 0.022), (x1, y + 0.012, z_deck + 0.042), m)
    p.box((x0 - 0.006, y - 0.016, z_deck + h - 0.020), (x1 + 0.006, y + 0.016, z_deck + h), m)
    for i in range(1, n):
        x = x0 + span * i / n
        p.box((x - post_r, y - post_r, z_deck + 0.040), (x + post_r, y + post_r, z_deck + h - 0.018), m, bevel=False)


def _newel_post(p, m, x, y, z0, z1, r=0.022):
    """Square porch newel post with molded cap."""
    p.box((x - r, y - r, z0), (x + r, y + r, z1), m)
    p.box((x - r - 0.008, y - r - 0.008, z1), (x + r + 0.008, y + r + 0.008, z1 + 0.018), m)


def _turned_porch_post(p, m, x, y, z0, z1):
    """Farmhouse porch column with square base plinth, octagonal shaft, neck ring, and molded capital."""
    p.box((x - 0.038, y - 0.038, z0), (x + 0.038, y + 0.038, z0 + 0.14), m)
    p.box((x - 0.044, y - 0.044, z0 + 0.135), (x + 0.044, y + 0.044, z0 + 0.155), m)
    shaft_z0 = z0 + 0.155
    shaft_z1 = z1 - 0.075
    p.cyl((x, y, shaft_z0), 0.032, shaft_z1 - shaft_z0, m, seg=8, r2=0.028)
    p.cyl((x, y, shaft_z1 - 0.02), 0.036, 0.018, m, seg=8)
    p.box((x - 0.044, y - 0.044, shaft_z1), (x + 0.044, y + 0.044, z1 - 0.022), m)
    p.box((x - 0.052, y - 0.052, z1 - 0.022), (x + 0.052, y + 0.052, z1), m)


def _coach_lantern(p, P, x, z, iron):
    """Small unlit exterior coach lantern sconce (iron bracket + frosted glass lantern)."""
    p.box((x - 0.016, FACE - 0.016, z - 0.036), (x + 0.016, FACE + 0.004, z + 0.036), iron, bevel=False)
    p.box((x - 0.007, FACE - 0.055, z + 0.012), (x + 0.007, FACE - 0.012, z + 0.024), iron, bevel=False)
    p.cyl((x, FACE - 0.055, z - 0.040), 0.018, 0.048, P["bulb"], seg=6, r2=0.024, bevel=False)
    p.cyl((x, FACE - 0.055, z + 0.008), 0.028, 0.022, iron, seg=6, r2=0.005, bevel=False)
    p.cyl((x, FACE - 0.055, z - 0.050), 0.016, 0.010, iron, seg=6, r2=0.020, bevel=False)


def _barn_hay_hood(p, red, white, tin, timber, iron):
    """Classic projecting peaked gable hay hood with heavy trolley beam and iron pulley."""
    y_in = FACE + 0.02
    y_out = FACE - 0.44
    z_eave = 0.87
    z_peak = 1.03
    hw = 0.25

    # Two pitched roof slopes of the hay hood
    for s in (-1, 1):
        prof = [
            (0.0, z_peak + 0.018),
            (s * hw, z_eave + 0.018),
            (s * hw, z_eave),
            (0.0, z_peak),
        ]
        if s < 0:
            prof = prof[::-1]
        p.prism(prof, y_out - 0.03, y_in, tin, bevel=False)
        # White bargeboard trim along the front gable edges
        bprof = [
            (0.0, z_peak + 0.006),
            (s * (hw + 0.015), z_eave + 0.006),
            (s * (hw + 0.015), z_eave - 0.024),
            (0.0, z_peak - 0.024),
        ]
        if s < 0:
            bprof = bprof[::-1]
        p.prism(bprof, y_out - 0.04, y_out - 0.01, white, bevel=False)

    # Triangular red infill panel under the hood
    p.prism([(-hw + 0.02, z_eave), (hw - 0.02, z_eave), (0.0, z_peak - 0.01)], y_out + 0.02, y_in, red, bevel=False)
    # Side knee-brace timber brackets
    for s in (-1, 1):
        bx = s * (hw - 0.04)
        _extrude_yz(
            p,
            [(y_in, z_eave - 0.14), (y_in, z_eave - 0.09), (y_out + 0.06, z_eave), (y_out + 0.02, z_eave)],
            bx - 0.014,
            bx + 0.014,
            timber,
            bevel=False,
        )
    # Heavy projecting timber hay-trolley beam + iron pulley sheave
    p.box((-0.038, y_out - 0.08, z_eave - 0.04), (0.038, y_in, z_eave + 0.02), timber)
    p.box((-0.010, y_out - 0.04, z_eave - 0.10), (0.010, y_out + 0.02, z_eave - 0.04), iron, bevel=False)
    disc(p, (0.0, y_out - 0.01, z_eave - 0.12), 0.042, 0.022, iron, axis="X")


def barn(P):
    red = mat("Barn Red", (0.22, 0.052, 0.044), rough=0.72, archetype="board_and_batten", weathering=0.55)
    batten_m = mat("Barn Red Batten", (0.19, 0.045, 0.038), rough=0.76, archetype="wood", weathering=0.55)
    white = P["white"]
    tin = mat("Barn Roof Tin", (0.36, 0.38, 0.40), rough=0.46, metal=0.76, archetype="corrugated_metal", weathering=0.55)
    stone = mat("Barn Stone Plinth", (0.40, 0.38, 0.34), rough=0.88, archetype="stone", weathering=0.55)
    timber = mat("Barn Timber", (0.20, 0.13, 0.08), rough=0.82, archetype="wood", weathering=0.55)
    iron = P["charcoal"]
    plinth_h = 0.125  # 0.50 m stone foundation plinth (cell H = 4.0 m)

    def _plinth(p):
        _dress_slab(p, -0.5, 0.5, 0.0, plinth_h, FACE - 0.024, FACE + 0.14, stone)
        _dress_slab(p, -0.5, 0.5, plinth_h, plinth_h + 0.016, FACE - 0.030, FACE + 0.02, P["cream"])

    def wall(p):  # ground-floor sides & back: 0.5 m stone foundation plinth + cut battens
        _plinth(p)
        slab(p, red, z0=plinth_h, z1=1.0)
        boards(p, batten_m, n=12, z0=plinth_h + 0.016, z1=1.0)
        window(p, P, 0, 0.48, 0.24, 0.26, frame=white, muntins=(2, 1), sill=white, ft=0.024)

    def upper_wall(p):  # 2nd floor sides/back & front wings (no stone plinth)
        slab(p, red)
        boards(p, batten_m, n=12, z0=0.0, z1=1.0)
        window(p, P, 0, 0.46, 0.24, 0.26, frame=white, muntins=(2, 1), sill=white, ft=0.024)

    def stall(p):  # ground-floor front dutch stall door with cut plinth & battens
        _plinth(p)
        slab(p, red, z0=plinth_h, z1=1.0)
        boards(p, batten_m, n=12, z0=plinth_h + 0.016, z1=1.0)
        p.holes.append(("rect", 0.0, 0.0, 0.44, 0.77))
        # White doorway casing and stone threshold sill
        p.box((-0.23, FACE - 0.034, 0.0), (-0.20, FACE + 0.04, 0.78), white)
        p.box((0.20, FACE - 0.034, 0.0), (0.23, FACE + 0.04, 0.78), white)
        p.box((-0.24, FACE - 0.040, 0.75), (0.24, FACE + 0.04, 0.79), white)
        p.box((-0.22, FACE - 0.04, 0.0), (0.22, FACE + 0.05, 0.016), P["cream"])
        # Split upper/lower recessed Dutch stall doors with iron hinges & latch
        x_door(p, white, red, -0.20, 0.20, 0.016, 0.37, y_face=FACE + 0.022, iron=iron, hinge_side=-1, handle_side=1)
        x_door(p, white, red, -0.20, 0.20, 0.385, 0.75, y_face=FACE + 0.022, iron=iron, hinge_side=-1, handle_side=1)

    def entrance(p):  # big double sliding doors on an overhead iron track with trolley rollers & rain hood
        _plinth(p)
        slab(p, red, z0=plinth_h, z1=1.0)
        boards(p, batten_m, n=12, z0=plinth_h + 0.016, z1=1.0)
        p.holes.append(("rect", 0.0, 0.0, 0.88, 0.86))
        # Dark recessed interior doorway jamb & backing
        p.box((-0.44, FACE + 0.05, 0.0), (0.44, FACE + 0.14, 0.86), interior_palette()["frame_dark"], bevel=False)
        p.box((-0.46, FACE - 0.02, 0.0), (-0.43, FACE + 0.06, 0.86), white)
        p.box((0.43, FACE - 0.02, 0.0), (0.46, FACE + 0.06, 0.86), white)
        p.box((-0.47, FACE - 0.05, 0.0), (0.47, FACE + 0.06, 0.016), P["cream"])
        # Sliding door leaves hanging proud of wall face
        x_door(p, white, red, -0.455, -0.005, 0.016, 0.855, y_face=FACE - 0.020, iron=iron, handle_side=1)
        x_door(p, white, red, 0.005, 0.455, 0.016, 0.855, y_face=FACE - 0.020, iron=iron, handle_side=-1)
        # Heavy overhead iron box-rail track + wall brackets
        p.box((-0.62, FACE - 0.072, 0.885), (0.62, FACE - 0.036, 0.912), iron)
        for bx in (-0.56, -0.28, 0.0, 0.28, 0.56):
            p.box((bx - 0.010, FACE - 0.044, 0.888), (bx + 0.010, FACE + 0.01, 0.916), iron, bevel=False)
        # Four iron door-hanger straps + steel trolley roller wheels riding the track
        for hx in (-0.38, -0.08, 0.08, 0.38):
            p.box((hx - 0.012, FACE - 0.056, 0.78), (hx + 0.012, FACE - 0.042, 0.895), iron, bevel=False)
            disc(p, (hx, FACE - 0.054, 0.902), 0.018, 0.016, P["chrome"], axis="Y")
        # Sloped protective galvanized & white rain hood over track
        p.box((-0.58, FACE - 0.14, 0.922), (0.58, FACE + 0.01, 0.955), white)
        _extrude_yz(
            p,
            [(FACE + 0.01, 0.985), (FACE - 0.18, 0.942), (FACE - 0.18, 0.926), (FACE + 0.01, 0.956)],
            -0.60,
            0.60,
            tin,
            bevel=False,
        )

    def loft(p):  # 2nd-floor front center: recessed hay loft door + projecting peaked hay hood & pulley
        slab(p, red)
        boards(p, batten_m, n=12, z0=0.0, z1=1.0)
        p.holes.append(("rect", 0.0, 0.24, 0.44, 0.54))
        p.box((-0.23, FACE - 0.032, 0.23), (-0.20, FACE + 0.04, 0.79), white)
        p.box((0.20, FACE - 0.032, 0.23), (0.23, FACE + 0.04, 0.79), white)
        p.box((-0.24, FACE - 0.036, 0.76), (0.24, FACE + 0.04, 0.80), white)
        p.box((-0.24, FACE - 0.045, 0.21), (0.24, FACE + 0.04, 0.245), white)
        x_door(p, white, red, -0.20, 0.20, 0.245, 0.76, y_face=FACE + 0.020, iron=iron, hinge_side=-1, handle_side=1)
        _barn_hay_hood(p, red, white, tin, timber, iron)

    def corner(p):
        column(p, white, r=0.034)

    def cornice(p):
        p.box((-0.52, FACE - 0.05, 0.935), (0.52, FACE + 0.02, 1.0), white)

    def landmark(p):  # ridge-seated cupola with galvanized flashing skirt, open louvers, pyramid roof & weathervane
        # Base z = 1.0 so gd_building.py adds its ridge-seated flashing curb directly beneath
        p.box((-0.205, -0.205, 1.00), (0.205, 0.205, 1.032), tin)  # flashing collar
        p.box((-0.18, -0.18, 1.03), (0.18, 0.18, 1.10), white)  # wainscot base
        p.box((-0.18, -0.18, 1.31), (0.18, 0.18, 1.355), white)  # upper frieze
        # Recessed dark interior louver box + 4 corner trim posts
        p.box((-0.145, -0.145, 1.095), (0.145, 0.145, 1.315), interior_palette()["frame_dark"], bevel=False)
        for sx in (-1, 1):
            for sy in (-1, 1):
                p.box((sx * 0.155 - 0.028, sy * 0.155 - 0.028, 1.03), (sx * 0.155 + 0.028, sy * 0.155 + 0.028, 1.355), white)
        # Angled louvered slats on all 4 sides
        for k in range(4):
            a = k * math.pi / 2
            nx, ny = -math.sin(a), -math.cos(a)
            for i in range(6):
                z = 1.115 + i * 0.033
                if abs(nx) < 0.5:
                    y0 = ny * 0.168
                    p.box((-0.125, y0 - 0.012, z), (0.125, y0 + 0.012, z + 0.014), white, bevel=False)
                else:
                    x0 = nx * 0.168
                    p.box((x0 - 0.012, -0.125, z), (x0 + 0.012, 0.125, z + 0.014), white, bevel=False)
        # Molded overhanging cornice & galvanized pyramidal roof cap
        p.box((-0.225, -0.225, 1.355), (0.225, 0.225, 1.385), white)
        p.cyl((0, 0, 1.385), 0.34, 0.24, tin, seg=4, r2=0.0, rot=math.pi / 4)
        # Finial ball + detailed wrought-iron weathervane with N/S/E/W cardinal arms
        p.sphere((0, 0, 1.635), 0.026, iron, sub=2)
        p.cyl((0, 0, 1.62), 0.008, 0.30, iron, seg=8)
        p.box((-0.09, -0.004, 1.74), (0.09, 0.004, 1.752), iron, bevel=False)
        p.box((-0.004, -0.09, 1.74), (0.004, 0.09, 1.752), iron, bevel=False)
        # Weathervane arrow shaft, arrowhead, fletching tail & silhouette ornament
        p.box((-0.14, -0.005, 1.84), (0.14, 0.005, 1.856), iron, bevel=False)
        p.prism([(0.12, 1.825), (0.20, 1.848), (0.12, 1.871)], -0.005, 0.005, iron, bevel=False)
        p.prism([(-0.18, 1.822), (-0.10, 1.848), (-0.18, 1.874), (-0.14, 1.848)], -0.005, 0.005, iron, bevel=False)
        p.prism([(-0.04, 1.856), (0.05, 1.856), (0.06, 1.91), (0.02, 1.93), (-0.03, 1.91), (-0.06, 1.93)], -0.005, 0.005, iron, bevel=False)

    return dict(
        walls=red,
        roof_mat=tin,
        wall=wall,
        attic=upper_wall,
        ground=stall,
        entrance=entrance,
        feature=loft,
        corner=corner,
        cornice=cornice,
        landmark=landmark,
    )


def farmhouse(P):
    clap = mat("Farmhouse White", (0.67, 0.65, 0.61), rough=0.58, archetype="lap_siding", weathering=0.40)
    lap = mat("Clapboard Shadow", (0.58, 0.56, 0.52), rough=0.62, archetype="lap_siding", weathering=0.45)
    trim = P["white"]
    shutter = mat("Shutter Hunter Green", (0.055, 0.115, 0.075), rough=0.60, archetype="wood", weathering=0.40)
    roof = mat("Farmhouse Roof", (0.16, 0.19, 0.22), rough=0.40, metal=0.72, archetype="standing_seam", weathering=0.45)
    floor_m = mat("Porch Boards", (0.34, 0.25, 0.17), rough=0.78, archetype="wood", weathering=0.50)
    stone = mat("Farmhouse Stone Base", (0.42, 0.40, 0.36), rough=0.88, archetype="stone", weathering=0.50)
    door_m = mat("Farmhouse Door Red", (0.28, 0.062, 0.052), rough=0.46, archetype="wood", weathering=0.25)
    brick = mat("Chimney Brick", (0.28, 0.115, 0.078), rough=0.82, brick=((0.56, 0.53, 0.49), 7.0), weathering=0.45)
    flue = mat("Chimney Flue", (0.34, 0.16, 0.10), rough=0.84, archetype="stucco", weathering=0.45)
    iron = P["charcoal"]
    plinth_h = 0.12  # 0.36 m stone foundation base matching porch deck height (cell H = 3.0 m)

    def _foundation(p):
        _dress_slab(p, -0.5, 0.5, 0.0, plinth_h, FACE - 0.020, FACE + 0.14, stone)
        _dress_slab(p, -0.5, 0.5, plinth_h, plinth_h + 0.015, FACE - 0.026, FACE + 0.02, trim)

    def wall(p):  # ground-floor side/back wall: stone foundation + clipped clapboard + shuttered window
        _foundation(p)
        slab(p, clap, z0=plinth_h, z1=1.0)
        laps(p, lap, n=14, z0=plinth_h + 0.015, z1=1.0)
        window(p, P, 0, 0.26, 0.30, 0.55, frame=trim, shutters=shutter, sill=trim, muntins=(1, 2), ft=0.024)

    def paired(p):  # ground-floor side/back alt: stone foundation + clipped clapboard + paired windows
        _foundation(p)
        slab(p, clap, z0=plinth_h, z1=1.0)
        laps(p, lap, n=14, z0=plinth_h + 0.015, z1=1.0)
        for x in (-0.18, 0.18):
            window(p, P, x, 0.28, 0.22, 0.50, frame=trim, sill=trim, muntins=(1, 2), ft=0.022)
        p.box((-0.36, FACE - 0.048, 0.81), (0.36, FACE + 0.01, 0.85), trim)

    def upper_wall(p):  # 2nd floor sides/back & front wings: full-height clipped clapboard (no stone plinth)
        slab(p, clap)
        laps(p, lap, n=15, z0=0.0, z1=1.0)
        window(p, P, 0, 0.24, 0.30, 0.55, frame=trim, shutters=shutter, sill=trim, muntins=(1, 2), ft=0.024)

    def upper_center(p):  # 2nd floor front center: paired windows with molded cornice header
        slab(p, clap)
        laps(p, lap, n=15, z0=0.0, z1=1.0)
        for x in (-0.17, 0.17):
            window(p, P, x, 0.25, 0.22, 0.52, frame=trim, sill=trim, muntins=(1, 2), ft=0.022)
        p.box((-0.34, FACE - 0.048, 0.80), (0.34, FACE + 0.01, 0.84), trim)

    def porch(p, has_door):
        slab(p, clap)
        laps(p, lap, n=14, z0=plinth_h, z1=1.0)
        deck_z0, deck_z1 = 0.095, 0.125  # porch deck top at 0.375 m
        py_front = FACE - 0.64
        # Stone foundation piers & recessed dark crawlspace skirting under porch deck
        p.box((-0.51, py_front + 0.03, 0.0), (0.51, FACE + 0.01, deck_z0), interior_palette()["frame_dark"], bevel=False)
        for sx in (-0.48, 0.0, 0.48):
            if has_door and sx == 0.0:
                continue
            p.box((sx - 0.065, py_front, 0.0), (sx + 0.065, py_front + 0.11, deck_z0), stone)
        # Subtle vertical wooden skirting slats between piers
        for i in range(16):
            lx = -0.46 + i * (0.92 / 15.0)
            if has_door and -0.21 <= lx <= 0.21:
                continue
            p.box((lx - 0.008, py_front + 0.012, 0.0), (lx + 0.008, py_front + 0.026, deck_z0), trim, bevel=False)
        # Individual weathered porch deck planks + fascia rim board
        for k in range(8):
            y0 = py_front + 0.02 + k * 0.076
            p.box((-0.515, y0, deck_z0), (0.515, y0 + 0.072, deck_z1), floor_m, bevel=False)
        p.box((-0.52, py_front - 0.012, deck_z0 - 0.012), (0.52, py_front + 0.022, deck_z1), trim)
        # Turned porch posts on both bay edges (+0.50 slightly inset by 1 mm so adjacent bays never z-fight,
        # ensuring the rightmost corner of the porch always has a supporting post) + overhead header beam
        _turned_porch_post(p, trim, -0.50, py_front + 0.06, deck_z1, 0.86)
        _turned_porch_post(p, trim, 0.499, py_front + 0.06, deck_z1, 0.86)
        p.box((-0.52, py_front + 0.02, 0.84), (0.52, py_front + 0.10, 0.89), trim)
        _porch_roof(p, roof, trim, iron)

        rail_y = py_front + 0.06
        rail_h = 0.307  # 0.92 m real-world guard height
        if has_door:
            # Split porch railing around the open front stair walkway x in [-0.21, 0.21]
            _porch_railing(p, trim, -0.47, -0.21, rail_y, deck_z1, h=rail_h)
            _porch_railing(p, trim, 0.21, 0.47, rail_y, deck_z1, h=rail_h)
            _newel_post(p, trim, -0.21, rail_y, deck_z1, deck_z1 + rail_h + 0.015)
            _newel_post(p, trim, 0.21, rail_y, deck_z1, deck_z1 + rail_h + 0.015)
            # Open wooden steps leading down from deck (z=0.125) to ground (z=0.0)
            n_steps = 3
            step_d = 0.088
            for i in range(n_steps):
                sz_top = deck_z1 * (i + 1) / n_steps
                sy0 = py_front - (n_steps - i) * step_d
                sy1 = py_front - (n_steps - i - 1) * step_d + 0.015
                # Riser + overhanging bullnose tread
                p.box((-0.195, sy0 + 0.012, 0.0), (0.195, sy1, sz_top - 0.012), trim, bevel=False)
                p.box((-0.205, sy0 - 0.008, sz_top - 0.014), (0.205, sy1, sz_top), floor_m, bevel=False)
            # Step cheek stringers + lower newel posts + sloped stair handrails
            bot_y = py_front - n_steps * step_d + 0.02
            for s in (-1, 1):
                sx = s * 0.21
                p.box((sx - 0.016, bot_y, 0.0), (sx + 0.016, py_front + 0.02, deck_z1), trim)
                _newel_post(p, trim, sx, bot_y, 0.0, rail_h + 0.01, r=0.020)
                # Sloped stair handrail from upper newel to lower newel
                rprof = [
                    (rail_y, deck_z1 + rail_h - 0.018),
                    (bot_y, rail_h - 0.018),
                    (bot_y, rail_h + 0.002),
                    (rail_y, deck_z1 + rail_h + 0.002),
                ]
                front = [p.bm.verts.new((sx - 0.014, yv, zv)) for yv, zv in rprof]
                back = [p.bm.verts.new((sx + 0.014, yv, zv)) for yv, zv in rprof]
                rfaces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
                for i in range(4):
                    j = (i + 1) % 4
                    rfaces.append(p.bm.faces.new((front[i], back[i], back[j], front[j])))
                bmesh.ops.recalc_face_normals(p.bm, faces=rfaces)
                p._finish(front + back, trim, True)
            # Real-scale front door (0.95 m x 2.15 m) + sidelights + coach lanterns
            door(p, P, 0.0, deck_z1, 0.28, 0.715, door_m)
            for x in (-0.215, 0.215):
                window(p, P, x, deck_z1 + 0.08, 0.068, 0.56, frame=trim, sill=False, muntins=(0, 2), ft=0.018)
                _coach_lantern(p, P, x * 1.42, deck_z1 + 0.58, iron)
            p.box((-0.30, FACE - 0.048, deck_z1 + 0.748), (0.30, FACE + 0.01, deck_z1 + 0.785), trim)
        else:
            _porch_railing(p, trim, -0.47, 0.47, rail_y, deck_z1, h=rail_h)
            window(p, P, 0, 0.22, 0.34, 0.56, frame=trim, shutters=shutter, sill=trim, muntins=(1, 2), ft=0.024)

    def cornice(p):
        p.box((-0.52, FACE - 0.07, 0.92), (0.52, FACE + 0.02, 1.0), trim)
        for i in range(6):
            x = -0.5 + (i + 0.5) / 6
            p.box((x - 0.012, FACE - 0.09, 0.895), (x + 0.012, FACE, 0.928), trim)

    def landmark(p):  # brick chimney with subtle roof flashing collar, corbeled crown, stone cap & clay flue pots
        p.box((0.14, 0.04, 0.55), (0.34, 0.26, 1.84), brick)
        p.box((0.128, 0.028, 0.86), (0.352, 0.272, 1.03), iron, bevel=False)  # base step-flashing collar
        p.box((0.13, 0.03, 1.84), (0.35, 0.27, 1.89), brick)  # corbel course
        p.box((0.115, 0.015, 1.89), (0.365, 0.285, 1.94), P["cream"])  # stone cap
        for cy in (0.105, 0.195):
            p.cyl((0.24, cy, 1.94), 0.036, 0.14, flue, seg=8, r2=0.030)
            p.cyl((0.24, cy, 2.06), 0.034, 0.025, flue, seg=8, r2=0.038)

    return dict(
        walls=clap,
        roof_mat=roof,
        wall=wall,
        wall_alt=paired,
        attic=upper_wall,
        feature=upper_center,
        ground=lambda p: porch(p, False),
        entrance=lambda p: porch(p, True),
        corner=lambda p: column(p, trim, r=0.038),
        cornice=cornice,
        landmark=landmark,
    )


def _porch_roof(p, roof, trim, gutter_m):
    """Standing-seam shed roof over the porch, with white fascia, soffit, and eave gutter."""
    prof = [(FACE + 0.01, 0.99), (FACE - 0.74, 0.865), (FACE - 0.74, 0.835), (FACE + 0.01, 0.95)]
    front = [p.bm.verts.new((-0.53, y, z)) for y, z in prof]
    back = [p.bm.verts.new((0.53, y, z)) for y, z in prof]
    faces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
    for i in range(4):
        j = (i + 1) % 4
        faces.append(p.bm.faces.new((front[i], back[i], back[j], front[j])))
    bmesh.ops.recalc_face_normals(p.bm, faces=faces)
    p._finish(front + back, roof, True)
    p.box((-0.53, FACE - 0.755, 0.805), (0.53, FACE - 0.72, 0.862), trim)  # fascia
    p.box((-0.53, FACE - 0.785, 0.812), (0.53, FACE - 0.755, 0.842), gutter_m, bevel=False)  # gutter


def _turbine_vent(p, cx, steel, dark):
    """Galvanized louvered agricultural roof exhaust vent with saddle flashing, angled fins, and rain cap."""
    # Tapered saddle flashing skirt hugging the low-pitch (0.3) ridge
    p.box((cx - 0.068, -0.068, 0.955), (cx + 0.068, 0.068, 1.015), steel)
    p.cyl((cx, 0.0, 1.015), 0.048, 0.075, steel, seg=14, r2=0.044)
    # Recessed dark exhaust core
    p.cyl((cx, 0.0, 1.09), 0.038, 0.11, dark, seg=12, bevel=False)
    # 12 angled vertical louver/turbine fins around the drum
    n_fins = 12
    r_in, r_out = 0.038, 0.062
    for i in range(n_fins):
        a0 = i * math.tau / n_fins
        a1 = a0 + 0.24
        x0, y0 = cx + r_in * math.cos(a0), r_in * math.sin(a0)
        x1, y1 = cx + r_out * math.cos(a1), r_out * math.sin(a1)
        nx, ny = -(y1 - y0) * 0.14, (x1 - x0) * 0.14
        pts = [(x0 - nx, y0 - ny), (x1 - nx, y1 - ny), (x1 + nx, y1 + ny), (x0 + nx, y0 + ny)]
        p.prism(pts, 1.09, 1.195, steel, bevel=False, plane="XY")
    # Upper ring & low conical weather cap
    p.cyl((cx, 0.0, 1.195), 0.064, 0.012, steel, seg=16)
    p.cyl((cx, 0.0, 1.207), 0.068, 0.036, steel, seg=16, r2=0.008)


def machine_shed(P):
    steel = mat("Shed Steel", (0.48, 0.51, 0.53), rough=0.46, metal=0.78, archetype="corrugated_metal", weathering=0.50)
    roof = mat("Shed Roof", (0.50, 0.52, 0.54), rough=0.42, metal=0.80, archetype="corrugated_metal", weathering=0.55)
    trim = mat("Shed Trim", (0.12, 0.20, 0.28), rough=0.46, metal=0.55, archetype="painted_metal", weathering=0.40)
    roll = mat("Roll Door", (0.62, 0.61, 0.58), rough=0.48, metal=0.65, archetype="painted_metal", weathering=0.35)
    conc = mat("Shed Concrete Base", (0.44, 0.43, 0.40), rough=0.88, archetype="concrete", weathering=0.45)
    man_door = mat("Shed Man Door", (0.54, 0.56, 0.58), rough=0.46, metal=0.65, archetype="painted_metal", weathering=0.30)
    bollard = mat("Safety Bollard Yellow", (0.56, 0.42, 0.08), rough=0.48, metal=0.30, archetype="painted_metal", weathering=0.40)
    iron = P["charcoal"]
    curb_h = 0.05  # 0.25 m concrete stem wall (cell H = 5.0 m)

    def _ribs(p, z0=curb_h, z1=1.0, n=16):
        for i in range(n):
            x = -0.5 + (i + 0.5) / n
            _dress_slab(p, x - 0.005, x + 0.005, z0, z1, FACE - 0.010, FACE + 0.004, steel)

    def _rollup_door(p, x0, x1, z_top):
        """Recessed horizontal-slat steel roll-up equipment door with steel jambs, drum hood, and concrete apron."""
        cx = (x0 + x1) * 0.5
        w = x1 - x0
        p.holes.append(("rect", cx, 0.0, w, z_top))
        # Steel jamb surround + concrete threshold apron
        p.box((x0 - 0.026, FACE - 0.025, 0.0), (x0, FACE + 0.075, z_top + 0.02), trim)
        p.box((x1, FACE - 0.025, 0.0), (x1 + 0.026, FACE + 0.075, z_top + 0.02), trim)
        p.box((x0 - 0.04, FACE - 0.14, 0.0), (x1 + 0.04, FACE + 0.08, 0.012), conc, bevel=False)
        # Recessed corrugated horizontal roll-up slats + rubber bottom seal + handle
        n_slats = max(14, int(round(z_top / 0.042)))
        dz = (z_top - 0.018) / n_slats
        p.box((x0, FACE + 0.036, 0.012), (x1, FACE + 0.062, 0.028), P["rubber"], bevel=False)
        for i in range(n_slats):
            zs = 0.024 + i * dz
            p.box((x0 + 0.004, FACE + 0.032, zs), (x1 - 0.004, FACE + 0.058, zs + dz * 0.86), roll, bevel=False)
        p.box((cx - 0.04, FACE + 0.016, 0.085), (cx + 0.04, FACE + 0.032, 0.098), iron, bevel=False)
        # Overhead roll-up drum hood housing
        p.box((x0 - 0.036, FACE - 0.095, z_top), (x1 + 0.036, FACE + 0.02, z_top + 0.082), trim)

    def wall(p):
        _dress_slab(p, -0.5, 0.5, 0.0, curb_h, FACE - 0.018, FACE + 0.14, conc)
        _dress_slab(p, -0.5, 0.5, curb_h, curb_h + 0.012, FACE - 0.022, FACE + 0.01, trim)
        slab(p, steel, z0=curb_h, z1=1.0)
        _ribs(p, z0=curb_h + 0.012, z1=1.0)
        window(p, P, 0, 0.58, 0.34, 0.19, frame=trim, muntins=(2, 0), sill=trim, ft=0.020, frame_depth=0.015)

    def bay(p, has_door):
        _dress_slab(p, -0.5, 0.5, 0.0, curb_h, FACE - 0.018, FACE + 0.14, conc)
        slab(p, steel, z0=curb_h, z1=1.0)
        _ribs(p, z0=curb_h, z1=1.0)
        if has_door:
            # Equipment roll-up bay on left (2.90 m x 3.80 m) + completely separate recessed steel man-door on right (0.95 m x 2.15 m)
            _rollup_door(p, -0.45, 0.13, 0.76)
            p.cyl((-0.475, FACE - 0.095, 0.0), 0.018, 0.21, bollard, seg=10)
            p.cyl((0.155, FACE - 0.095, 0.0), 0.018, 0.21, bollard, seg=10)
            door(p, P, 0.325, 0.006, 0.19, 0.43, man_door, glass=True)
            p.box((0.20, FACE - 0.10, 0.0), (0.45, FACE + 0.04, 0.012), conc, bevel=False)
            p.box((0.19, FACE - 0.075, 0.472), (0.46, FACE + 0.01, 0.498), trim)  # drip hood over man-door
            _coach_lantern(p, P, 0.325, 0.54, iron)
        else:
            # Wide equipment roll-up bay (4.30 m x 4.00 m) with corner safety bollards
            _rollup_door(p, -0.43, 0.43, 0.80)
            for bx in (-0.465, 0.465):
                p.cyl((bx, FACE - 0.095, 0.0), 0.018, 0.21, bollard, seg=10)

    def landmark(p):  # three galvanized louvered agricultural exhaust vents along the ridge
        p.box((-0.72, -0.042, 0.965), (0.72, 0.042, 1.002), trim)  # continuous low-profile ridge flashing bar
        for x in (-0.56, 0.0, 0.56):
            _turbine_vent(p, x, steel, iron)

    return dict(
        walls=steel,
        roof_mat=roof,
        wall=wall,
        ground=lambda p: bay(p, False),
        entrance=lambda p: bay(p, True),
        corner=lambda p: column(p, trim, r=0.030),
        cornice=lambda p: p.box((-0.52, FACE - 0.04, 0.95), (0.52, FACE + 0.02, 1.0), trim),
        landmark=landmark,
    )


def chicken_coop(P):
    cell = (2.0, 2.15)  # walk-in coop scale so human door is 0.78 m x 1.85 m
    uv_scale = (cell[0], cell[0], cell[1])
    plank = mat("Coop Planks", (0.36, 0.25, 0.16), rough=0.84, archetype="wood_batten", weathering=0.55)
    trim = mat("Coop Trim Wood", (0.58, 0.54, 0.47), rough=0.72, archetype="wood", weathering=0.45)
    nest_wood = mat("Coop Nest Wood", (0.28, 0.13, 0.085), rough=0.80, archetype="wood", weathering=0.50)
    skid_wood = mat("Coop Timber Skid", (0.22, 0.16, 0.11), rough=0.88, archetype="wood", weathering=0.60)
    roof = mat("Coop Roof", (0.24, 0.17, 0.13), rough=0.84, archetype="shingles", weathering=0.55)
    wire_m = mat("Chicken Wire Steel", (0.44, 0.46, 0.47), rough=0.40, metal=0.84, archetype="brushed_metal", weathering=0.45)
    coop_dark = mat("Coop Interior Dark", (0.045, 0.038, 0.032), rough=0.92, archetype="wood", weathering=0.40, tex_size=256)
    iron = P["charcoal"]
    skid_h = 0.042  # 9 cm pressure-treated timber foundation skid

    def _skid(p):
        _dress_slab(p, -0.5, 0.5, 0.0, skid_h, FACE - 0.018, FACE + 0.15, skid_wood)

    def _screened_window(p, cx, z0, w, h, ft=0.026):
        """Framed coop vent window with recessed dark coop interior, wooden roost bars, and real 3D hexagonal wire mesh."""
        inner = shape("rect", cx, z0, w, h)
        outer = shape("rect", cx, z0 - ft, w + 2 * ft, h + 2 * ft)
        p.holes.append(("rect", cx, z0 - ft, w + 2 * ft, h + 2 * ft))
        p.ring(outer, inner, FACE - 0.032, FACE + REVEAL + 0.012, trim)
        # Sloped wood sill
        p.box((cx - w * 0.5 - ft - 0.022, FACE - 0.068, z0 - ft - 0.028), (cx + w * 0.5 + ft + 0.022, FACE + 0.01, z0 - ft), trim)
        # Center vertical wooden frame mullion
        p.box((cx - 0.009, FACE + REVEAL - 0.014, z0), (cx + 0.009, FACE + REVEAL + 0.010, z0 + h), trim, bevel=False)
        # Recessed dark shadowed coop interior box + 2 wooden roost bars visible behind wire
        rx0, rx1 = cx - w * 0.5 - 0.01, cx + w * 0.5 + 0.01
        rz0, rz1 = z0 - 0.01, z0 + h + 0.01
        ry0, ry1 = FACE + REVEAL + 0.015, FACE + 0.28
        p.quad([(rx0, ry1, rz0), (rx1, ry1, rz0), (rx1, ry1, rz1), (rx0, ry1, rz1)], coop_dark)
        p.quad([(rx0, ry0, rz0), (rx1, ry0, rz0), (rx1, ry1, rz0), (rx0, ry1, rz0)], coop_dark)
        p.quad([(rx0, ry0, rz1), (rx0, ry1, rz1), (rx1, ry1, rz1), (rx1, ry0, rz1)], coop_dark)
        p.quad([(rx0, ry0, rz0), (rx0, ry1, rz0), (rx0, ry1, rz1), (rx0, ry0, rz1)], coop_dark)
        p.quad([(rx1, ry1, rz0), (rx1, ry0, rz0), (rx1, ry0, rz1), (rx1, ry1, rz1)], coop_dark)
        for rz in (z0 + h * 0.28, z0 + h * 0.62):
            p.box((rx0 + 0.01, ry0 + 0.07, rz - 0.010), (rx1 - 0.01, ry0 + 0.10, rz + 0.010), skid_wood, bevel=False)
        # Real 3D hexagonal galvanized wire mesh (survives GLB export identically)
        _wire_mesh(p, cx, z0, w, h, FACE + REVEAL, wire_m, cell_size=cell, hex_r_m=0.042, wire_r_m=0.0026)

    def wall(p):
        p.uv_scale = uv_scale
        _skid(p)
        slab(p, plank, z0=skid_h, z1=1.0)
        _screened_window(p, 0.0, 0.44, 0.36, 0.27)

    def nestbox(p):  # exterior timber laying nest box with sloped shingled lift-lid & knee braces
        p.uv_scale = uv_scale
        _skid(p)
        slab(p, plank, z0=skid_h, z1=1.0)
        nx0, nx1 = -0.36, 0.36
        ny_out = FACE - 0.26
        nz0, nz_front, nz_back = 0.26, 0.50, 0.59
        # Main timber box body with sloped top profile
        prof = [(FACE + 0.01, nz0), (ny_out, nz0), (ny_out, nz_front), (FACE + 0.01, nz_back)]
        front = [p.bm.verts.new((nx0, yv, zv)) for yv, zv in prof]
        back = [p.bm.verts.new((nx1, yv, zv)) for yv, zv in prof]
        nfaces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
        for i in range(4):
            j = (i + 1) % 4
            nfaces.append(p.bm.faces.new((front[i], back[i], back[j], front[j])))
        bmesh.ops.recalc_face_normals(p.bm, faces=nfaces)
        p._finish(front + back, nest_wood, True)
        # Trim corner battens & vertical compartment dividers on nest box front
        for tx in (nx0, -0.12, 0.12, nx1):
            p.box((tx - 0.012, ny_out - 0.010, nz0), (tx + 0.012, ny_out + 0.008, nz_front), trim, bevel=False)
        # Overhanging hinged shingled rain lid
        lprof = [(FACE + 0.01, nz_back + 0.032), (ny_out - 0.045, nz_front + 0.014), (ny_out - 0.045, nz_front - 0.012), (FACE + 0.01, nz_back)]
        lf = [p.bm.verts.new((nx0 - 0.03, yv, zv)) for yv, zv in lprof]
        lb = [p.bm.verts.new((nx1 + 0.03, yv, zv)) for yv, zv in lprof]
        lfaces = [p.bm.faces.new(lf), p.bm.faces.new(lb[::-1])]
        for i in range(4):
            j = (i + 1) % 4
            lfaces.append(p.bm.faces.new((lf[i], lb[i], lb[j], lf[j])))
        bmesh.ops.recalc_face_normals(p.bm, faces=lfaces)
        p._finish(lf + lb, roof, True)
        # Iron lid latch & two wooden diagonal support brackets under nest box
        p.box((-0.025, ny_out - 0.020, nz_front - 0.045), (0.025, ny_out, nz_front + 0.005), iron, bevel=False)
        for sx in (-0.28, 0.28):
            bprof = [(FACE + 0.01, nz0 - 0.14), (FACE + 0.01, nz0 - 0.09), (ny_out + 0.03, nz0), (ny_out + 0.07, nz0)]
            bf = [p.bm.verts.new((sx - 0.018, yv, zv)) for yv, zv in bprof]
            bb = [p.bm.verts.new((sx + 0.018, yv, zv)) for yv, zv in bprof]
            bfaces = [p.bm.faces.new(bf), p.bm.faces.new(bb[::-1])]
            for i in range(4):
                j = (i + 1) % 4
                bfaces.append(p.bm.faces.new((bf[i], bb[i], bb[j], bf[j])))
            bmesh.ops.recalc_face_normals(p.bm, faces=bfaces)
            p._finish(bf + bb, skid_wood, False)

    def entrance(p):  # real-scale walk-in door (0.78 m x 1.85 m) + recessed pop hole, sliding hatch & ramp
        p.uv_scale = uv_scale
        _skid(p)
        slab(p, plank, z0=skid_h, z1=1.0)
        # Walk-in human door: 0.39 * 2.0 = 0.78 m wide, 0.86 * 2.15 = 1.85 m tall
        dcx, dz0, dw, dh = 0.21, 0.02, 0.39, 0.86
        ft = 0.028
        p.holes.append(("rect", dcx, dz0 - 0.02, dw + 2 * ft, dh + ft + 0.02))
        p.ring(
            shape("rect", dcx, dz0, dw + 2 * ft, dh + ft),
            shape("rect", dcx, dz0, dw, dh),
            FACE - 0.032,
            FACE + REVEAL + 0.01,
            trim,
        )
        # Recessed Z-braced plank door leaf with small screened upper vent light + iron strap hinges & latch
        dx0, dx1 = dcx - dw * 0.5, dcx + dw * 0.5
        dz1 = dz0 + dh
        y_leaf = FACE + 0.036
        # Lower solid door panel + upper framing around small wire vent opening
        vw, vh = 0.22, 0.18
        vz0 = dz0 + dh * 0.64
        p.box((dx0, y_leaf, dz0), (dx1, y_leaf + 0.028, vz0), plank, bevel=False)
        p.box((dx0, y_leaf, vz0 + vh), (dx1, y_leaf + 0.028, dz1), plank, bevel=False)
        p.box((dx0, y_leaf, vz0), (dcx - vw * 0.5, y_leaf + 0.028, vz0 + vh), plank, bevel=False)
        p.box((dcx + vw * 0.5, y_leaf, vz0), (dx1, y_leaf + 0.028, vz0 + vh), plank, bevel=False)
        # Dark coop interior behind door vent + 3D wire mesh
        p.quad(
            [(dcx - vw * 0.5 - 0.01, y_leaf + 0.16, vz0 - 0.01), (dcx + vw * 0.5 + 0.01, y_leaf + 0.16, vz0 - 0.01),
             (dcx + vw * 0.5 + 0.01, y_leaf + 0.16, vz0 + vh + 0.01), (dcx - vw * 0.5 - 0.01, y_leaf + 0.16, vz0 + vh + 0.01)],
            coop_dark,
        )
        _wire_mesh(p, dcx, vz0, vw, vh, y_leaf + 0.012, wire_m, cell_size=cell, hex_r_m=0.038, wire_r_m=0.0024)
        # Z-brace timber rails on lower door + iron hinges & handle
        p.box((dx0 + 0.01, y_leaf - 0.014, dz0 + 0.02), (dx1 - 0.01, y_leaf + 0.002, dz0 + 0.055), trim, bevel=False)
        p.box((dx0 + 0.01, y_leaf - 0.014, vz0 - 0.035), (dx1 - 0.01, y_leaf + 0.002, vz0), trim, bevel=False)
        brace(p, trim, dx0 + 0.02, dz0 + 0.05, dx1 - 0.02, vz0 - 0.03, w=0.026, y0=y_leaf - 0.014, y1=y_leaf + 0.002)
        for hz in (dz0 + 0.18, dz1 - 0.18):
            p.box((dx1 - 0.13, y_leaf - 0.022, hz - 0.012), (dx1 + 0.015, y_leaf - 0.010, hz + 0.012), iron, bevel=False)
        p.box((dx0 + 0.022, y_leaf - 0.036, dz0 + dh * 0.44), (dx0 + 0.044, y_leaf - 0.010, dz0 + dh * 0.51), iron, bevel=False)

        # Recessed chicken pop hole (0.42 m x 0.39 m) with dark interior, vertical slide tracks, raised sliding hatch & ramp
        px0, px1, pz0, pz1 = -0.40, -0.19, 0.11, 0.29
        pcx, pw, ph = (px0 + px1) * 0.5, px1 - px0, pz1 - pz0
        p.holes.append(("rect", pcx, pz0, pw, ph))
        # Recessed dark interior cavity behind pop hole
        p.quad([(px0 - 0.01, FACE + 0.20, pz0 - 0.01), (px1 + 0.01, FACE + 0.20, pz0 - 0.01),
                (px1 + 0.01, FACE + 0.20, pz1 + 0.01), (px0 - 0.01, FACE + 0.20, pz1 + 0.01)], coop_dark)
        p.quad([(px0, FACE, pz0), (px1, FACE, pz0), (px1, FACE + 0.20, pz0), (px0, FACE + 0.20, pz0)], skid_wood)
        # Vertical wooden slide tracks + sliding guillotine hatch (raised open to show dark pop hole)
        for tx in (px0 - 0.022, px1):
            p.box((tx, FACE - 0.036, pz0 - 0.01), (tx + 0.022, FACE + 0.01, pz1 + 0.22), trim, bevel=False)
        p.box((px0 - 0.024, FACE - 0.032, pz0 - 0.024), (px1 + 0.024, FACE + 0.01, pz0), trim, bevel=False)
        p.box((px0, FACE - 0.026, pz1 - 0.03), (px1, FACE - 0.008, pz1 + 0.17), nest_wood)  # raised hatch panel
        p.box((pcx - 0.028, FACE - 0.038, pz1 + 0.07), (pcx + 0.028, FACE - 0.024, pz1 + 0.088), iron, bevel=False)
        _ramp(p, skid_wood, trim, px0 + 0.01, px1 - 0.01, pz0)

    def landmark(p):  # small slatted wooden ridge vent cupola seated directly over the steep gable ridge
        p.uv_scale = uv_scale
        # Dark flashing saddle skirt extending down to z=0.86 so it hugs the 0.8 pitch ridge cleanly with zero gap
        p.box((-0.145, -0.145, 0.86), (0.145, 0.145, 0.985), iron, bevel=False)
        p.box((-0.135, -0.135, 0.985), (0.135, 0.135, 1.055), plank)
        p.box((-0.108, -0.108, 1.05), (0.108, 0.108, 1.185), coop_dark, bevel=False)
        for sx in (-1, 1):
            for sy in (-1, 1):
                p.box((sx * 0.116 - 0.020, sy * 0.116 - 0.020, 0.985), (sx * 0.116 + 0.020, sy * 0.116 + 0.020, 1.20), trim)
        # Angled wood louvers on all 4 sides
        for k in range(4):
            a = k * math.pi / 2
            nx, ny = -math.sin(a), -math.cos(a)
            for i in range(4):
                z = 1.07 + i * 0.028
                if abs(nx) < 0.5:
                    y0 = ny * 0.125
                    p.box((-0.095, y0 - 0.010, z), (0.095, y0 + 0.010, z + 0.012), trim, bevel=False)
                else:
                    x0 = nx * 0.125
                    p.box((x0 - 0.010, -0.095, z), (x0 + 0.010, 0.095, z + 0.012), trim, bevel=False)
        p.box((-0.165, -0.165, 1.195), (0.165, 0.165, 1.22), trim)
        p.cyl((0, 0, 1.22), 0.25, 0.14, roof, seg=4, r2=0.0, rot=math.pi / 4)
        p.cyl((0, 0, 1.35), 0.008, 0.10, iron, seg=6)
        p.sphere((0, 0, 1.45), 0.018, iron, sub=2)

    return dict(
        walls=plank,
        roof_mat=roof,
        wall=wall,
        wall_alt=nestbox,
        ground=wall,
        entrance=entrance,
        corner=lambda p: column(p, trim, r=0.028),
        cornice=lambda p: p.box((-0.52, FACE - 0.05, 0.94), (0.52, FACE + 0.02, 1.0), trim),
        landmark=landmark,
    )


def _ramp(p, m, cleat_m, a=-0.39, b=-0.20, z_top=0.11):
    """Chicken ramp from the pop hole sill to the ground, with grip cleats."""
    prof = [(FACE - 0.56, 0.0), (FACE - 0.56, 0.02), (FACE + 0.0, z_top + 0.015), (FACE + 0.0, z_top - 0.005)]
    front = [p.bm.verts.new((a, y, z)) for y, z in prof]
    back = [p.bm.verts.new((b, y, z)) for y, z in prof]
    faces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
    for i in range(4):
        j = (i + 1) % 4
        faces.append(p.bm.faces.new((front[i], back[i], back[j], front[j])))
    bmesh.ops.recalc_face_normals(p.bm, faces=faces)
    p._finish(front + back, m, True)
    for i in range(7):
        t = (i + 0.5) / 7.0
        y = FACE - 0.56 * (1.0 - t)
        z = 0.02 + (z_top - 0.005) * t
        p.box((a + 0.005, y - 0.009, z), (b - 0.005, y + 0.009, z + 0.014), cleat_m, bevel=False)


TYPES = [
    dict(
        name="Farmhouse",
        role="Home of the farm family",
        motif="clapboard, shutters, deep porch, chimney",
        build=farmhouse,
        cell=(3.4, 3.0),
        nx=(3, 4),
        ny=(3, 3),
        nz=(2, 2),
        setback=0.0,
        noise=0.0,
        weight=1,
        footprints=("rect", "L"),
        roofs=("gable",),
        pitch=0.7,
        rise=1.3,
    ),
    dict(
        name="Barn",
        role="Livestock and hay",
        motif="red board-and-batten, X-braced doors, hay loft, cupola",
        build=barn,
        cell=(4.2, 4.0),
        nx=(3, 3),
        ny=(4, 5),
        nz=(2, 2),
        setback=0.0,
        noise=0.0,
        weight=1,
        footprints=("rect",),
        roofs=("gable",),
        pitch=0.85,
        rise=2.0,
    ),
    dict(
        name="Machine Shed",
        role="Tractors and implements",
        motif="corrugated steel, roll-up doors, ventilators",
        build=machine_shed,
        cell=(5.0, 5.0),
        nx=(3, 4),
        ny=(3, 3),
        nz=(1, 1),
        setback=0.0,
        noise=0.0,
        weight=1,
        footprints=("rect",),
        roofs=("gable",),
        pitch=0.3,
        rise=0.6,
    ),
    dict(
        name="Chicken Coop",
        role="Laying hens",
        motif="plank walls, nest box, ramp, ridge vent",
        build=chicken_coop,
        cell=(2.0, 2.15),
        nx=(2, 3),
        ny=(2, 2),
        nz=(1, 1),
        setback=0.0,
        noise=0.0,
        weight=1,
        footprints=("rect",),
        roofs=("gable",),
        pitch=0.8,
        rise=0.8,
    ),
]
