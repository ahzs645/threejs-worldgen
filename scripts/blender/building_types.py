"""Ten city building types, each with realistic proportions, cut openings, and architectural detail.

Every type supplies modules authored in one unit cell (scaled to Cell Width x Cell Width x Floor Height):

    Ground    street-front ground-floor bay        face at y = -0.5, outward -y, z in [0, 1]
    Garage    optional left-side ground bay        (e.g. Fire Station Bay 1)
    Entrance  replaces the Ground bay at the centre of the front
    Wall      every other exposed face
    Wall Alt  alternating upper-floor bay
    Feature   upper-floor front-centre feature bay
    Attic     top-floor band / mechanical level
    Corner    convex corner column, centred on the cell corner (-0.5, -0.5)
    Cornice   top edge of an exposed face (parapet, entablature, mansard dormer...)
    Roof      cap of a flat roof cell
    Landmark  one per building, on the roof of the centre column; base at the type's roof height

Massing comes from the gradient-descent field; these only decide what each grid face looks like.
All geometry and baked PBR materials (via toon_kit.mat()) survive glTF/GLB export verbatim.
"""

import math

import bmesh
import bpy
from mathutils import Matrix
from toon_kit import FACE, REVEAL, Part, awning, band, door, interior_palette, mat, rescaled, shape, slab, window


# ---- shared opening-aware dressing & architectural helpers ---------------------------------------------------------

def _hole_x_span(kind, cx, hz0, w, h, z):
    """Half-width of a registered hole (rect, arch, round) at elevation z."""
    if z <= hz0 + 1e-6 or z >= hz0 + h - 1e-6:
        return 0.0
    r = w * 0.5
    if kind == "rect":
        return r
    if kind == "arch":
        spring = hz0 + max(h - r, 0.0)
        if z <= spring:
            return r
        dz = z - spring
        return math.sqrt(max(0.0, r * r - dz * dz))
    if kind == "round":
        b = h * 0.5
        cz = hz0 + b
        u = (z - cz) / max(b, 1e-5)
        if abs(u) >= 1.0:
            return 0.0
        return r * math.sqrt(max(0.0, 1.0 - u * u))
    return r


def _subtract_intervals(base, cuts):
    """Subtract sorted/unsorted [a, b] intervals in `cuts` from [(x0, x1)]."""
    segs = [base]
    for ca, cb in cuts:
        if cb <= ca + 1e-5:
            continue
        nxt = []
        for sa, sb in segs:
            if cb <= sa + 1e-5 or ca >= sb - 1e-5:
                nxt.append((sa, sb))
            else:
                if ca > sa + 1e-4:
                    nxt.append((sa, ca))
                if cb < sb - 1e-4:
                    nxt.append((cb, sb))
        segs = nxt
    return segs


def dress_band(p, m, z0, z1, out=0.025, x0=-0.52, x1=0.52, y1=None, bevel=True, pad=0.002):
    """Horizontal wall dressing (rustication, wainscot, plinth, accent stripe) cut around every hole in `p.holes`.

    Must be called after `window()` / `door()` calls on `p` so openings are registered in `p.holes`.
    Never covers any registered rectangular, arched, or circular opening.
    """
    if z1 <= z0 + 1e-5 or x1 <= x0 + 1e-5:
        return
    yb = FACE + 0.015 if y1 is None else y1
    yf = FACE - out

    # Collect Z splits from holes overlapping (z0, z1), including arch springlines.
    splits = {z0, z1}
    active = []
    for kind, cx, hz0, w, h in p.holes:
        if hz0 + h <= z0 + 1e-5 or hz0 >= z1 - 1e-5:
            continue
        active.append((kind, cx, hz0, w, h))
        if z0 < hz0 < z1:
            splits.add(hz0)
        if z0 < hz0 + h < z1:
            splits.add(hz0 + h)
        if kind == "arch":
            sp = hz0 + max(h - w * 0.5, 0.0)
            if z0 < sp < z1:
                splits.add(sp)

    if not active:
        p.box((x0, yf, z0), (x1, yb, z1), m, bevel=bevel)
        return

    zs = sorted(splits)
    for k in range(len(zs) - 1):
        za, zb = zs[k], zs[k + 1]
        if zb - za < 1e-4:
            continue
        zm = 0.5 * (za + zb)
        # Check if any overlapping hole has a curved boundary in [za, zb].
        curved = []
        rect_cuts = []
        for kind, cx, hz0, w, h in active:
            if hz0 + h <= za + 1e-5 or hz0 >= zb - 1e-5:
                continue
            r = w * 0.5
            if kind == "rect":
                rect_cuts.append((cx - r - pad, cx + r + pad))
            elif kind == "arch":
                spring = hz0 + max(h - r, 0.0)
                if zb <= spring + 1e-4:
                    rect_cuts.append((cx - r - pad, cx + r + pad))
                else:
                    curved.append((kind, cx, hz0, w, h))
            else:
                curved.append((kind, cx, hz0, w, h))

        if not curved:
            for sa, sb in _subtract_intervals((x0, x1), rect_cuts):
                if sb - sa > 1e-4:
                    p.box((sa, yf, za), (sb, yb, zb), m, bevel=bevel)
        else:
            # Subdivide vertically into fine horizontal strips (4 slices) along the curve so the dressing
            # cleanly hugs the arch/round outer edge without ever crossing into the opening.
            n_sub = 5
            dz = (zb - za) / n_sub
            for s in range(n_sub):
                sa_z = za + s * dz
                sb_z = sa_z + dz
                cuts = list(rect_cuts)
                for kind, cx, hz0, w, h in curved:
                    # Take the widest span across [sa_z, sb_z] so we stay strictly outside the curve.
                    hw = max(
                        _hole_x_span(kind, cx, hz0, w, h, sa_z + 1e-4),
                        _hole_x_span(kind, cx, hz0, w, h, 0.5 * (sa_z + sb_z)),
                        _hole_x_span(kind, cx, hz0, w, h, sb_z - 1e-4),
                    )
                    if hw > 1e-4:
                        cuts.append((cx - hw - pad, cx + hw + pad))
                for sa, sb in _subtract_intervals((x0, x1), cuts):
                    if sb - sa > 1e-4:
                        p.box((sa, yf, sa_z), (sb, yb, sb_z), m, bevel=False)


def pilaster(p, x, m, w=0.05, out=0.035, z0=0.0, z1=1.0, cap=None):
    p.box((x - w, FACE - out, z0), (x + w, FACE + 0.02, z1), m)
    if cap:
        p.box((x - w - 0.015, FACE - out - 0.02, z1 - 0.05), (x + w + 0.015, FACE + 0.02, z1), cap)


def _lowpoly_text(p, s, c, size, depth, m, facing="-Y", res=3):
    """Extruded signage text with lower curve resolution so repeated shop signs stay low-poly."""
    cu = bpy.data.curves.new("txt", "FONT")
    cu.body, cu.size, cu.extrude = s, size, depth / 2
    cu.resolution_u = res
    cu.align_x, cu.align_y = "CENTER", "CENTER"
    ob = bpy.data.objects.new("txt", cu)
    bpy.context.scene.collection.objects.link(ob)
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(ob)
    bpy.data.curves.remove(cu)
    before = set(p.bm.verts)
    p.bm.from_mesh(me)
    bpy.data.meshes.remove(me)
    verts = [v for v in p.bm.verts if v not in before]
    rot = {"-Y": Matrix.Rotation(math.pi / 2, 4, "X"),
           "+Y": Matrix.Rotation(math.pi, 4, "Z") @ Matrix.Rotation(math.pi / 2, 4, "X"),
           "-X": Matrix.Rotation(-math.pi / 2, 4, "Z") @ Matrix.Rotation(math.pi / 2, 4, "X"),
           "+X": Matrix.Rotation(math.pi / 2, 4, "Z") @ Matrix.Rotation(math.pi / 2, 4, "X")}[facing]
    bmesh.ops.transform(p.bm, matrix=Matrix.Translation(c) @ rot, verts=verts)
    p._finish(verts, m, False)


def window_backing(p, cx, z0, w, h, kind="rect", style="blinds", blind_idx=0, curtain_idx=0):
    """Low-poly GLB-safe interior blinds/drapery + shaded room backing placed directly behind transmissive glass.

    Prevents shaded or deep-reveal openings (especially arched civic windows and rooms that roll sparse
    procedural treatments) from reading as black holes while preserving dark interior contrast so exterior
    Fresnel sky reflections on `Window Glass` remain crisp.
    """
    IP = interior_palette()
    blind_m = IP["blinds"][blind_idx % len(IP["blinds"])]
    curtain_m = IP["curtains"][curtain_idx % len(IP["curtains"])]
    # Cool shaded indoor room backdrop (Ticket 31 palette) keeps glossy sky reflections legible over the lower pane.
    back_m = IP["walls"][1]
    rod_m = IP["frame_dark"]

    # Recessed interior back wall matching the opening contour so arch heads & deep reveals show calibrated depth.
    y_back = FACE + REVEAL + 0.140
    p.sheet(shape(kind, cx, z0 + 0.004, w * 0.96, h * 0.96, n=10), y_back, back_m)

    # Keep blinds/curtains strictly inside the reveal & below any arch springline.
    tx0, tx1 = cx - w * 0.47, cx + w * 0.47
    tz0 = z0 + 0.006
    tz1 = z0 + (max(h - w * 0.5, h * 0.55) if kind == "arch" else h) - 0.006
    if tx1 - tx0 < 0.05 or tz1 - tz0 < 0.06:
        return
    y_t = FACE + REVEAL + 0.015

    if style in ("blinds", "blinds_half", "blinds_curtains"):
        frac = 0.46 if style == "blinds" else 0.36
        zb = tz1 - (tz1 - tz0) * frac
        span = tz1 - zb
        hr = min(0.014, span * 0.18)
        p.quad([(tx0, y_t, tz1 - hr), (tx1, y_t, tz1 - hr),
                (tx1, y_t, tz1), (tx0, y_t, tz1)], blind_m)
        n_slats = 4 if style == "blinds" else 3
        step = (span - hr) / n_slats
        sh = step * 0.56
        sd = min(0.018, step * 0.56)
        for i in range(n_slats):
            zm = zb + (i + 0.5) * step
            p.quad([(tx0, y_t, zm - sh * 0.5), (tx1, y_t, zm - sh * 0.5),
                    (tx1, y_t + sd, zm + sh * 0.5), (tx0, y_t + sd, zm + sh * 0.5)], blind_m)

    if style in ("curtains", "blinds_curtains"):
        cw = (tx1 - tx0) * (0.24 if style == "curtains" else 0.18)
        y_c = y_t + (0.018 if style == "blinds_curtains" else 0.0)
        rh = min(0.011, (tz1 - tz0) * 0.05)
        if style == "curtains":
            p.quad([(tx0, y_c, tz1 - rh), (tx1, y_c, tz1 - rh),
                    (tx1, y_c, tz1), (tx0, y_c, tz1)], rod_m)
        z_top = tz1 - rh * 0.5
        xm, xi = tx0 + cw * 0.52, tx0 + cw
        p.quad([(tx0, y_c + 0.012, tz0), (xm, y_c, tz0), (xm, y_c, z_top), (tx0, y_c + 0.012, z_top)], curtain_m)
        p.quad([(xm, y_c, tz0), (xi, y_c + 0.018, tz0), (xi, y_c + 0.018, z_top), (xm, y_c, z_top)], curtain_m)
        rxm, rxi = tx1 - cw * 0.52, tx1 - cw
        p.quad([(rxi, y_c + 0.018, tz0), (rxm, y_c, tz0), (rxm, y_c, z_top), (rxi, y_c + 0.018, z_top)], curtain_m)
        p.quad([(rxm, y_c, tz0), (tx1, y_c + 0.012, tz0), (tx1, y_c + 0.012, z_top), (rxm, y_c, z_top)], curtain_m)


def column(p, m, r=0.06, cap=None, quoins=None, bevel=True):
    """Corner column centred on the cell corner."""
    c = (-0.5, -0.5)
    if quoins:
        for i in range(8):
            s = r + (0.022 if i % 2 else 0.0)
            p.box((c[0] - s, c[1] - s, i / 8 + 0.004), (c[0] + s, c[1] + s, (i + 1) / 8 - 0.004), quoins, bevel=bevel)
        p.box((c[0] - r * 0.9, c[1] - r * 0.9, 0), (c[0] + r * 0.9, c[1] + r * 0.9, 1), m, bevel=False)
    else:
        p.box((c[0] - r, c[1] - r, 0), (c[0] + r, c[1] + r, 1), m, bevel=bevel)
    if cap:
        p.box((c[0] - r - 0.02, c[1] - r - 0.02, 0.94), (c[0] + r + 0.02, c[1] + r + 0.02, 1.0), cap, bevel=bevel)


def fluted_column(p, base_m, shaft_m, cap_m, x, y, z0, h, r=0.058):
    """Classical column with square plinth, torus Attic base, fluted tapered shaft, and stepped capital."""
    plinth_h = min(0.055, h * 0.09)
    torus_h = min(0.035, h * 0.06)
    cap_h = min(0.065, h * 0.11)
    shaft_z0 = z0 + plinth_h + torus_h
    shaft_h = max(0.05, h - plinth_h - torus_h - cap_h)
    r_top = r * 0.86

    # Plinth + Attic torus mouldings
    pw = r * 1.38
    p.box((x - pw, y - pw, z0), (x + pw, y + pw, z0 + plinth_h), base_m)
    p.cyl((x, y, z0 + plinth_h), r * 1.24, torus_h * 0.55, base_m, seg=16, r2=r * 1.12)
    p.cyl((x, y, z0 + plinth_h + torus_h * 0.55), r * 1.12, torus_h * 0.45, base_m, seg=16, r2=r * 1.02)

    # Tapered cylindrical core + 10 subtle vertical flute arris ribs
    p.cyl((x, y, shaft_z0), r * 0.95, shaft_h, shaft_m, seg=16, r2=r_top * 0.95)
    for i in range(10):
        ang = 2.0 * math.pi * i / 10
        ca, sa = math.cos(ang), math.sin(ang)
        rx0, ry0 = x + r * 0.96 * ca, y + r * 0.96 * sa
        p.cyl((rx0, ry0, shaft_z0), r * 0.11, shaft_h, shaft_m, seg=6, r2=r_top * 0.10, bevel=False)

    # Necking astragal, echinus flare, and abacus capital
    zc = shaft_z0 + shaft_h
    p.cyl((x, y, zc), r_top * 1.08, cap_h * 0.20, cap_m, seg=16, r2=r_top * 1.08)
    p.cyl((x, y, zc + cap_h * 0.20), r_top * 1.04, cap_h * 0.42, cap_m, seg=16, r2=r * 1.32)
    cw = r * 1.42
    p.box((x - cw, y - cw, zc + cap_h * 0.62), (x + cw, y + cw, z0 + h), cap_m)


def flat_roof(p, m, z=1.0, lip=None):
    p.box((-0.5, -0.5, z - 0.04), (0.5, 0.5, z), m, bevel=False)
    if lip:
        p.box((-0.5, -0.5, z - 0.041), (0.5, 0.5, z - 0.039), lip, bevel=False)


def parapet(p, wall, cap, h=0.1, out=0.04):
    """Low wall above the roof line, capped."""
    p.box((-0.52, FACE, 0.96), (0.52, FACE + 0.06, 1.0 + h), wall)
    p.box((-0.53, FACE - out, 1.0 + h), (0.53, FACE + 0.08, 1.0 + h + 0.03), cap)


def brackets(p, m, n, z, out=0.07):
    for i in range(n):
        x = -0.5 + (i + 0.5) / n
        p.box((x - 0.018, FACE - out, z - 0.07), (x + 0.018, FACE + 0.01, z), m)


def dentils(p, m, z, n=10, out=0.05):
    for i in range(n):
        x = -0.5 + (i + 0.5) / n
        p.box((x - 0.016, FACE - out, z - 0.035), (x + 0.016, FACE + 0.01, z), m)


def disc(p, c, r, t, m, axis):
    """Cylinder of thickness t centred on c, axis X or Y."""
    i = "XY".index(axis)
    p.cyl(tuple(v - t / 2 if k == i else v for k, v in enumerate(c)), r, t, m, seg=28, axis=axis)


def flag(p, P, base, h, cloth, dir_x=1.0, length=0.22, drop=0.13):
    """Flagpole with finial and a draped wavy cloth banner (replaces stiff flat rectangles)."""
    bx, by, bz = base
    p.cyl((bx, by, bz), 0.008, h, P["white"], seg=8)
    p.cyl((bx, by, bz), 0.016, min(0.05, h * 0.1), P["charcoal"], seg=8)
    p.sphere((bx, by, bz + h + 0.008), 0.013, P["gold"], sub=1)
    # 5-segment rippled cloth ribbon with gentle gravity droop along dir_x
    n = 5
    z_top = bz + h - 0.02
    t = 0.004
    for i in range(n):
        u0, u1 = i / n, (i + 1) / n
        x0 = bx + dir_x * (0.012 + u0 * length)
        x1 = bx + dir_x * (0.012 + u1 * length)
        w0 = 0.014 * math.sin(u0 * math.pi * 2.2)
        w1 = 0.014 * math.sin(u1 * math.pi * 2.2)
        s0 = -0.022 * (u0 ** 1.6)
        s1 = -0.022 * (u1 ** 1.6)
        # Front and back quad strip (extruded slightly for two-sided thickness)
        v0 = (x0, by + w0 - t, z_top + s0 - drop)
        v1 = (x1, by + w1 - t, z_top + s1 - drop)
        v2 = (x1, by + w1 - t, z_top + s1)
        v3 = (x0, by + w0 - t, z_top + s0)
        b0 = (x0, by + w0 + t, z_top + s0 - drop)
        b1 = (x1, by + w1 + t, z_top + s1 - drop)
        b2 = (x1, by + w1 + t, z_top + s1)
        b3 = (x0, by + w0 + t, z_top + s0)
        if dir_x > 0:
            p.quad([v0, v1, v2, v3], cloth)
            p.quad([b1, b0, b3, b2], cloth)
        else:
            p.quad([v1, v0, v3, v2], cloth)
            p.quad([b0, b1, b2, b3], cloth)


def wall_lantern(p, P, x, y, z, metal_m=None):
    """Bracketed wall sconce lantern with dark metal cage and unlit-by-day frosted glass core."""
    metal_m = metal_m or P["charcoal"]
    p.box((x - 0.018, y - 0.01, z - 0.03), (x + 0.018, y + 0.012, z + 0.03), metal_m)  # backplate
    p.box((x - 0.008, y - 0.055, z + 0.008), (x + 0.008, y - 0.005, z + 0.022), metal_m)  # bracket arm
    ly = y - 0.055
    p.cyl((x, ly, z - 0.055), 0.020, 0.012, metal_m, seg=6, r2=0.026)  # bottom cup
    p.cyl((x, ly, z - 0.043), 0.022, 0.056, P["bulb"], seg=8, r2=0.025, bevel=False)  # frosted glass
    for i in range(4):  # slim corner cage ribs
        ang = math.pi / 4 + i * math.pi / 2
        cx, cy = x + 0.024 * math.cos(ang), ly + 0.024 * math.sin(ang)
        p.cyl((cx, cy, z - 0.045), 0.003, 0.060, metal_m, seg=4, bevel=False)
    p.cyl((x, ly, z + 0.013), 0.032, 0.024, metal_m, seg=6, r2=0.006)  # lantern cap hood


def framed_awning(p, m1, m2, frame_m, x0, x1, z, drop=0.14, out=0.25, stripes=6):
    """Realistic fabric storefront awning with slender valance, front bar, and iron side brackets."""
    # Slim fabric canopy strips
    t = 0.012
    val = 0.048
    for i in range(stripes):
        a = x0 + (x1 - x0) * i / stripes
        b = x0 + (x1 - x0) * (i + 1) / stripes
        m = m1 if i % 2 == 0 else m2
        prof = [
            (FACE + 0.01, z),
            (FACE - out, z - drop),
            (FACE - out, z - drop - val),
            (FACE - out + t, z - drop - val),
            (FACE - out + t, z - drop - t * 0.4),
            (FACE + 0.01, z - t),
        ]
        front = [p.bm.verts.new((a, yy, zz)) for yy, zz in prof]
        back = [p.bm.verts.new((b, yy, zz)) for yy, zz in prof]
        faces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
        n = len(prof)
        for k in range(n):
            j = (k + 1) % n
            faces.append(p.bm.faces.new((front[k], back[k], back[j], front[j])))
        bmesh.ops.recalc_face_normals(p.bm, faces=faces)
        p._finish(front + back, m, False)

    # Top flashing rail, front hem tube, and diagonal wrought-iron side brace arms
    p.box((x0 - 0.008, FACE - 0.016, z - 0.012), (x1 + 0.008, FACE + 0.01, z + 0.012), frame_m)
    p.cyl((x0, FACE - out + 0.014, z - drop - 0.006), 0.007, x1 - x0, frame_m, seg=6, axis="X", bevel=False)
    for sx in (x0 + 0.025, x1 - 0.025):
        # Diagonal brace rod from wall below awning out to front frame tube
        pts = [
            (FACE + 0.008, z - drop - 0.085),
            (FACE + 0.008, z - drop - 0.072),
            (FACE - out + 0.015, z - drop - 0.002),
            (FACE - out + 0.015, z - drop - 0.015),
        ]
        # Extrude along X around sx
        front = [p.bm.verts.new((sx - 0.006, yy, zz)) for yy, zz in pts]
        back = [p.bm.verts.new((sx + 0.006, yy, zz)) for yy, zz in pts]
        faces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
        for k in range(4):
            j = (k + 1) % 4
            faces.append(p.bm.faces.new((front[k], back[k], back[j], front[j])))
        bmesh.ops.recalc_face_normals(p.bm, faces=faces)
        p._finish(front + back, frame_m, False)


def clock_dial(p, P, cx, cy, cz, r, axis="Y", sign=-1.0, rim_m=None, face_m=None, hand_m=None):
    """Detailed architectural clock dial with recessed bezel, 12 hour markers, tapered hands, and crystal glass."""
    rim_m = rim_m or P["gold"]
    face_m = face_m or P["white"]
    hand_m = hand_m or P["charcoal"]
    s = sign  # outward normal sign along axis (-1 for -Y or -X, +1 for +Y or +X)

    def pt(u, v, d):
        # u: horizontal across dial, v: vertical, d: outward offset along axis
        if axis == "Y":
            return (cx + u * (-s), cy + d * s, cz + v)
        return (cx + d * s, cy + u * s, cz + v)

    # Outer metal bezel rim and recessed aged dial face
    disc(p, pt(0, 0, 0.006), r, 0.024, rim_m, axis)
    disc(p, pt(0, 0, 0.014), r * 0.88, 0.012, face_m, axis)

    # 12 radial hour markers
    for i in range(12):
        ang = math.pi * 0.5 - i * (math.pi / 6.0)
        ca, sa = math.cos(ang), math.sin(ang)
        is_card = (i % 3 == 0)
        r_in = r * (0.64 if is_card else 0.72)
        r_out = r * 0.83
        hw = r * (0.042 if is_card else 0.024)
        # Tangent perpendicular to radial direction
        tu, tv = -sa * hw, ca * hw
        u0, v0 = ca * r_in, sa * r_in
        u1, v1 = ca * r_out, sa * r_out
        d_m = 0.022
        q = [pt(u0 - tu, v0 - tv, d_m), pt(u1 - tu, v1 - tv, d_m),
             pt(u1 + tu, v1 + tv, d_m), pt(u0 + tu, v0 + tv, d_m)]
        f = p.quad(q, hand_m)
        f.normal_update()
        if (axis == "Y" and f.normal.y * s < 0) or (axis == "X" and f.normal.x * s < 0):
            f.normal_flip()

    # Tapered minute hand (10 minutes past = 2 o'clock) & hour hand (10 o'clock)
    for ang_deg, length, w0, w1, d_h in ((30.0, r * 0.68, r * 0.036, r * 0.014, 0.025),
                                         (150.0, r * 0.46, r * 0.048, r * 0.020, 0.027)):
        ang = math.radians(ang_deg)
        ca, sa = math.cos(ang), math.sin(ang)
        tu, tv = -sa, ca
        q = [
            pt(-ca * r * 0.12 - tu * w0, -sa * r * 0.12 - tv * w0, d_h),
            pt(ca * length - tu * w1, sa * length - tv * w1, d_h),
            pt(ca * length + tu * w1, sa * length + tv * w1, d_h),
            pt(-ca * r * 0.12 + tu * w0, -sa * r * 0.12 + tv * w0, d_h),
        ]
        f = p.quad(q, hand_m)
        f.normal_update()
        if (axis == "Y" and f.normal.y * s < 0) or (axis == "X" and f.normal.x * s < 0):
            f.normal_flip()

    # Center pin boss (recessed bezel rim gives realistic depth; omit double-sided glass cyl that darkens EEVEE dials)
    disc(p, pt(0, 0, 0.028), r * 0.065, 0.008, rim_m, axis)
    # Raised outer bezel lip slightly proud of the hands for crisp recessed shadow
    outer_r = shape("round", 0, -r, 2 * r, 2 * r)
    inner_r = shape("round", 0, -r * 0.87, 2 * r * 0.87, 2 * r * 0.87)
    if axis == "Y":
        pts_o = [(cx + u * (-s), cz + v) for u, v in outer_r]
        pts_i = [(cx + u * (-s), cz + v) for u, v in inner_r]
        y_a = min(cy + 0.012 * s, cy + 0.032 * s)
        y_b = max(cy + 0.012 * s, cy + 0.032 * s)
        p.ring(pts_o, pts_i, y_a, y_b, rim_m, bevel=False)


def bay_window(p, P, wall_m, trim, glass=None, w=0.72, depth=0.26, z0=0.0, z1=1.0, bow=False, sash_m=None):
    """Projecting canted (or bowed) bay with proper double-hung sash mullions, transoms, and interior depth."""
    glass = glass or P["glass"]
    sash_m = sash_m or P["white"]
    if bow:
        n = 8
        plan = [(w / 2 * math.cos(math.pi * i / n), FACE + 0.01 - depth * math.sin(math.pi * i / n)) for i in range(n + 1)]
    else:
        plan = [(w / 2, FACE + 0.01), (w * 0.3, FACE - depth), (-w * 0.3, FACE - depth), (-w / 2, FACE + 0.01)]
    # Lower apron, spandrel wall, projecting sill
    p.prism(plan, z0, z0 + 0.065, trim, plane="XY")
    p.prism(plan, z0 + 0.065, z0 + 0.29, wall_m, plane="XY")
    sill_plan = [(x * 1.03, FACE + 0.01 + (y - FACE - 0.01) * 1.08) for x, y in plan]
    p.prism(sill_plan, z0 + 0.29, z0 + 0.33, trim, plane="XY")

    # Outer glazing prism (intercepted by toon_kit.Part to build transmissive facets + bay interior + curtains)
    gz0, gz1 = z0 + 0.33, z1 - 0.10
    inset = [(x * 0.97, FACE + 0.01 + (y - FACE - 0.01) * 0.97) for x, y in plan]
    p.prism(inset, gz0, gz1, glass, bevel=False, plane="XY")

    # Corner structural mullions & double-hung sash rails/muntins on each glazed facet
    verts_mull = plan[1:-1] if not bow else plan[1:-1:2]
    for x, y in verts_mull:
        p.box((x - 0.019, y - 0.019, gz0), (x + 0.019, y + 0.019, gz1), trim)
    # Slim outer sash head/sill rails + horizontal meeting rail + vertical center muntin per facet
    z_mid = gz0 + (gz1 - gz0) * 0.48
    n_seg = len(inset) - 1
    for i in range(n_seg):
        ax, ay = inset[i]
        bx, by = inset[i + 1]
        dx, dy = bx - ax, by - ay
        seg_len = math.hypot(dx, dy)
        if seg_len < 0.04:
            continue
        # Outward normal of facet
        nx, ny = dy / seg_len, -dx / seg_len
        mx, my = 0.5 * (ax + bx), 0.5 * (ay + by)
        if nx * mx + ny * (my - (FACE + 0.05)) < 0:
            nx, ny = -nx, -ny
        ox, oy = nx * 0.008, ny * 0.008
        # Horizontal sash rails (bottom rail, meeting rail, upper rail)
        for zr, rh in ((gz0 + 0.012, 0.012), (z_mid, 0.011), (gz1 - 0.012, 0.012)):
            rail_pts = [
                (ax - ox * 0.5, ay - oy * 0.5),
                (bx - ox * 0.5, by - oy * 0.5),
                (bx + ox, by + oy),
                (ax + ox, ay + oy),
            ]
            p.prism(rail_pts, zr - rh, zr + rh, sash_m, bevel=False, plane="XY")
        # Vertical center muntin on wider front/side panels (non-bow or every other bow facet)
        if not bow and seg_len > 0.24:
            ux, uy = dx / seg_len * 0.008, dy / seg_len * 0.008
            munt_pts = [
                (mx - ux - ox * 0.4, my - uy - oy * 0.4),
                (mx + ux - ox * 0.4, my + uy - oy * 0.4),
                (mx + ux + ox, my + uy + oy),
                (mx - ux + ox, my - uy + oy),
            ]
            p.prism(munt_pts, gz0, gz1, sash_m, bevel=False, plane="XY")

    # Upper frieze and projecting cornice crown
    p.prism(plan, z1 - 0.10, z1 - 0.045, wall_m, plane="XY")
    p.prism([(x * 1.05, FACE + 0.01 + (y - FACE - 0.01) * 1.14) for x, y in plan], z1 - 0.045, z1, trim, plane="XY")


def railing(p, m, x0, x1, y, z, h=0.26, n=8, post=0.006):
    """Architectural guard rail with bottom shoe bar, slender square wrought-iron pickets, heavier end newels, and top handrail."""
    # Bottom rail slightly above slab
    p.box((x0, y - 0.007, z + 0.022), (x1, y + 0.007, z + 0.036), m, bevel=False)
    for i in range(n + 1):
        px = x0 + (x1 - x0) * i / n
        is_end = i in (0, n)
        r_p = post * (1.35 if is_end else 0.80)
        z_lo = z if is_end else z + 0.030
        p.box((px - r_p, y - r_p, z_lo), (px + r_p, y + r_p, z + h - 0.008), m, bevel=False)
    p.box((x0 - 0.009, y - 0.012, z + h - 0.012), (x1 + 0.009, y + 0.012, z + h + 0.012), m, bevel=False)


def balcony(p, slab_m, rail_m, x0, x1, depth=0.22, z=0.03, h=0.35, n=8):
    """Open cantilevered balcony with underside brackets, front railing, and open picketed side returns."""
    p.box((x0, FACE - depth, z), (x1, FACE + 0.01, z + 0.038), slab_m)
    # Underside stone/steel corbel brackets
    for bx in (x0 + 0.04, x1 - 0.04):
        p.box((bx - 0.018, FACE - depth * 0.68, z - 0.038), (bx + 0.018, FACE + 0.01, z), slab_m, bevel=False)
    rz = z + 0.038
    fy = FACE - depth + 0.014
    railing(p, rail_m, x0 + 0.012, x1 - 0.012, fy, rz, h=h, n=n)
    # Open side returns (top rail + bottom rail + 2 intermediate vertical pickets, NEVER solid walls)
    for sx in (x0 + 0.012, x1 - 0.012):
        p.box((sx - 0.009, fy, rz + h - 0.012), (sx + 0.009, FACE + 0.005, rz + h + 0.012), rail_m, bevel=False)
        p.box((sx - 0.006, fy, rz + 0.022), (sx + 0.006, FACE + 0.005, rz + 0.036), rail_m, bevel=False)
        for k in (1, 2):
            sy = fy + (FACE - fy) * k / 3.0
            p.box((sx - 0.0045, sy - 0.0045, rz + 0.030), (sx + 0.0045, sy + 0.0045, rz + h - 0.008), rail_m, bevel=False)


def statue(p, P, cx, z, m):
    """Classical draped architectural bust on a moulded fluted pedestal (replaces bowling-pin silhouette)."""
    # Moulded stone pedestal
    p.box((cx - 0.068, FACE - 0.005, z), (cx + 0.068, FACE + 0.065, z + 0.028), P["cream"])
    p.box((cx - 0.052, FACE + 0.002, z + 0.028), (cx + 0.052, FACE + 0.058, z + 0.13), P["cream"])
    p.box((cx - 0.065, FACE - 0.004, z + 0.13), (cx + 0.065, FACE + 0.064, z + 0.155), P["cream"])
    # Patinated bronze classical bust: socle, draped chest/shoulders, neck, sculpted head
    bz = z + 0.155
    cy = FACE + 0.032
    p.cyl((cx, cy, bz), 0.026, 0.022, m, seg=12, r2=0.018)
    p.sphere((cx, cy, bz + 0.062), 0.048, m, sub=2, scale=(1.15, 0.72, 0.85))  # draped shoulders
    p.cyl((cx, cy, bz + 0.095), 0.016, 0.024, m, seg=10, r2=0.015)  # neck
    p.sphere((cx, cy, bz + 0.142), 0.028, m, sub=2, scale=(0.88, 0.96, 1.12))  # head


def urn(p, P, at, m=None):
    x, y, z = at
    m = m or P["cream"]
    p.box((x - 0.05, y - 0.05, z), (x + 0.05, y + 0.05, z + 0.08), m)
    p.cyl((x, y, z + 0.08), 0.025, 0.03, m, seg=10)
    p.sphere((x, y, z + 0.15), 0.055, m, sub=2, scale=(1, 1, 0.9))
    p.cyl((x, y, z + 0.195), 0.038, 0.022, m, seg=12, r2=0.048)


def pinnacle(p, at, m, r=0.05, h=0.3):
    x, y, z = at
    p.box((x - r, y - r, z), (x + r, y + r, z + h * 0.45), m)
    p.cyl((x, y, z + h * 0.45), r * 1.25, h * 0.55, m, seg=4, r2=0.0, rot=math.pi / 4)


def fire_escape(p, iron, h_rail=0.35):
    """Open wrought-iron fire escape: slatted grate landing, open picket railings, dual stringer stairs, drop ladder."""
    x0, x1 = -0.42, 0.42
    y_out = FACE - 0.30
    z_plat = 0.025

    # Open metal-grate landing: slim perimeter angle frame + spaced slatted bars (NOT a solid slab)
    frame_t = 0.018
    p.box((x0, y_out, z_plat), (x1, y_out + frame_t, z_plat + 0.022), iron, bevel=False)
    p.box((x0, FACE - frame_t, z_plat), (x1, FACE + 0.01, z_plat + 0.022), iron, bevel=False)
    for sx in (x0, x1 - frame_t):
        p.box((sx, y_out, z_plat), (sx + frame_t, FACE + 0.01, z_plat + 0.022), iron, bevel=False)
    # 7 slatted steel grate bars running front-to-back with open daylight gaps
    for i in range(7):
        gx = x0 + 0.07 + (x1 - x0 - 0.14) * i / 6.0
        p.box((gx - 0.007, y_out + frame_t, z_plat + 0.006),
              (gx + 0.007, FACE - frame_t, z_plat + 0.018), iron, bevel=False)
    # 3 steel wall-cantilever angle brackets under the landing
    for bx in (-0.36, 0.0, 0.36):
        p.box((bx - 0.008, y_out + 0.02, z_plat - 0.016), (bx + 0.008, FACE + 0.01, z_plat), iron, bevel=False)
        # Diagonal knee brace down into wall
        brace = [(FACE + 0.008, z_plat - 0.14), (FACE + 0.008, z_plat - 0.122),
                 (y_out + 0.06, z_plat - 0.004), (y_out + 0.06, z_plat - 0.018)]
        front = [p.bm.verts.new((bx - 0.006, yy, zz)) for yy, zz in brace]
        back = [p.bm.verts.new((bx + 0.006, yy, zz)) for yy, zz in brace]
        faces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
        for k in range(4):
            j = (k + 1) % 4
            faces.append(p.bm.faces.new((front[k], back[k], back[j], front[j])))
        bmesh.ops.recalc_face_normals(p.bm, faces=faces)
        p._finish(front + back, iron, False)

    # Open guard railings at real height (h_rail = 0.35 -> 1.05 m on 3.0 m floor)
    rz = z_plat + 0.022
    railing(p, iron, x0 + 0.01, x1 - 0.01, y_out + 0.01, rz, h=h_rail, n=9, post=0.0045)
    # Mid-rail across front for authentic fire-escape lattice
    p.box((x0 + 0.01, y_out + 0.005, rz + h_rail * 0.50), (x1 - 0.01, y_out + 0.015, rz + h_rail * 0.50 + 0.009), iron, bevel=False)
    # Open picketed side returns (NEVER solid walls)
    for sx in (x0 + 0.01, x1 - 0.01):
        p.box((sx - 0.007, y_out + 0.01, rz + h_rail - 0.010), (sx + 0.007, FACE + 0.008, rz + h_rail + 0.010), iron, bevel=False)
        p.box((sx - 0.005, y_out + 0.01, rz + h_rail * 0.50), (sx + 0.005, FACE + 0.008, rz + h_rail * 0.50 + 0.009), iron, bevel=False)
        for k in (1, 2):
            sy = y_out + 0.01 + (FACE - y_out - 0.01) * k / 3.0
            p.box((sx - 0.004, sy - 0.004, rz), (sx + 0.004, sy + 0.004, rz + h_rail), iron, bevel=False)

    # Open stair flight: TWO slender parallel tilted side stringers + 7 open horizontal treads + sloped handrail
    sx0, sz0 = -0.32, rz
    sx1, sz1 = 0.28, 1.025
    sw = 0.026  # narrow stringer width in XZ
    str_pts = [(sx0 - sw, sz0), (sx0 + sw, sz0), (sx1 + sw, sz1), (sx1 - sw, sz1)]
    y_st_out, y_st_in = FACE - 0.26, FACE - 0.13
    p.prism(str_pts, y_st_out - 0.006, y_st_out + 0.006, iron, bevel=False)
    p.prism(str_pts, y_st_in - 0.006, y_st_in + 0.006, iron, bevel=False)
    # 7 thin open treads spanning between the two stringers
    n_treads = 7
    for i in range(n_treads):
        f = (i + 0.6) / (n_treads + 0.3)
        tx = sx0 + (sx1 - sx0) * f
        tz = sz0 + (sz1 - sz0) * f
        p.box((tx - 0.032, y_st_out + 0.005, tz - 0.005), (tx + 0.032, y_st_in - 0.005, tz + 0.005), iron, bevel=False)
    # Sloped stair handrail + vertical stanchions along outer stringer
    hr_pts = [(sx0, sz0 + 0.28), (sx0 + 0.016, sz0 + 0.28), (sx1 + 0.016, sz1 + 0.26), (sx1, sz1 + 0.26)]
    p.prism(hr_pts, y_st_out - 0.007, y_st_out + 0.007, iron, bevel=False)
    for f in (0.15, 0.50, 0.85):
        px = sx0 + (sx1 - sx0) * f
        pz = sz0 + (sz1 - sz0) * f
        p.box((px - 0.004, y_st_out - 0.004, pz), (px + 0.004, y_st_out + 0.004, pz + 0.27), iron, bevel=False)

    # Retractable vertical drop-ladder rail assembly on the right side (x = 0.31..0.39)
    lx0, lx1 = 0.31, 0.39
    ly = y_out + 0.025
    for lx in (lx0, lx1):
        p.box((lx - 0.0045, ly - 0.0045, z_plat - 0.06), (lx + 0.0045, ly + 0.0045, z_plat + 0.92), iron, bevel=False)
    for k in range(7):
        lz = z_plat + 0.05 + k * 0.135
        p.box((lx0, ly - 0.0035, lz - 0.0035), (lx1, ly + 0.0035, lz + 0.0035), iron, bevel=False)
    # Guide sleeve brackets locking the drop ladder to the railing
    for gz in (rz + 0.08, rz + h_rail - 0.02):
        p.box((lx0 - 0.012, y_out + 0.008, gz - 0.008), (lx1 + 0.012, ly + 0.012, gz + 0.008), iron, bevel=False)


# ---- the ten city types --------------------------------------------------------------------------------------------

def brownstone(P):
    brick = mat("Brownstone Brick", (0.24, 0.10, 0.07), brick=((0.42, 0.38, 0.34), 6.0), weathering=0.45)
    stone = mat("Brownstone Sandstone", (0.45, 0.34, 0.26), rough=0.80, archetype="ashlar", weathering=0.42)
    green = mat("Door Green", (0.075, 0.18, 0.125), rough=0.48, archetype="wood")
    iron = mat("Brownstone Iron", (0.055, 0.058, 0.062), rough=0.46, metal=0.82, archetype="painted_metal")
    flue = mat("Chimney Clay Flue", (0.38, 0.17, 0.10), rough=0.82, archetype="stucco", weathering=0.40)
    flash = mat("Roof Zinc Flashing", (0.22, 0.24, 0.26), rough=0.44, metal=0.76, archetype="brushed_metal")

    def wall(p):
        slab(p, brick)
        window(p, P, 0, 0.24, 0.34, 0.52, lintel=stone, sill=stone, flowerbox=False)
        # Subtle wrought-iron window guard bar (no cartoon flower spheres)
        p.box((-0.18, FACE - 0.045, 0.24), (0.18, FACE - 0.032, 0.252), iron, bevel=False)
        p.box((-0.18, FACE - 0.045, 0.30), (0.18, FACE - 0.032, 0.312), iron, bevel=False)
        for i in range(5):
            gx = -0.16 + i * 0.08
            p.cyl((gx, FACE - 0.038, 0.22), 0.004, 0.10, iron, seg=6, bevel=False)
        dress_band(p, stone, 0.0, 0.035, out=0.025)

    def ground(p):
        slab(p, brick)
        window(p, P, 0, 0.28, 0.36, 0.54, kind="arch", lintel=None, keystone=stone, sill=stone, muntins=(1, 2))
        window_backing(p, 0, 0.28, 0.36, 0.54, kind="arch", style="curtains", curtain_idx=0)
        dress_band(p, stone, 0.0, 0.12, out=0.022)

    def entrance(p):
        slab(p, brick)
        # 3-step brownstone stoop (rise = 0.18 -> 0.56 m) leaving full room for a 2.17 m (0.70) arched entry door
        door(p, P, 0, 0.18, 0.32, 0.70, green, kind="arch")
        dress_band(p, stone, 0.0, 0.12, out=0.022)
        for i in range(3):
            p.box((-0.24, FACE - 0.34 + i * 0.10, 0.0), (0.24, FACE + 0.01, 0.06 * (i + 1)), stone)
        # Stoop cheek walls & wrought-iron handrails (height 0.34 -> 1.05 m)
        for s in (-1, 1):
            rx = s * 0.22
            p.box((rx - 0.022, FACE - 0.35, 0.0), (rx + 0.022, FACE + 0.01, 0.18), stone)
            p.cyl((rx, FACE - 0.33, 0.12), 0.010, 0.34, iron, seg=8)
            p.cyl((rx, FACE - 0.18, 0.18), 0.006, 0.31, iron, seg=6)
            p.cyl((rx, FACE - 0.04, 0.18), 0.008, 0.34, iron, seg=8)
            p.box((rx - 0.009, FACE - 0.34, 0.45), (rx + 0.009, FACE + 0.01, 0.472), iron)
        # Carved brownstone doorway surround & pedimented entablature hood
        pilaster(p, -0.22, stone, w=0.032, out=0.04, z0=0.18, z1=0.91, cap=stone)
        pilaster(p, 0.22, stone, w=0.032, out=0.04, z0=0.18, z1=0.91, cap=stone)
        p.box((-0.27, FACE - 0.085, 0.91), (0.27, FACE + 0.01, 0.965), stone)
        # Bracketed iron wall lantern (no floating sphere)
        wall_lantern(p, P, 0.31, FACE, 0.68, iron)

    def cornice(p):
        p.box((-0.52, FACE - 0.04, 0.89), (0.52, FACE + 0.02, 0.99), stone)
        p.box((-0.53, FACE - 0.11, 0.99), (0.53, FACE + 0.06, 1.05), stone)
        brackets(p, stone, 4, 0.99, out=0.08)
        # Metal parapet counter-flashing & low gravel-stop cap
        p.box((-0.52, FACE + 0.01, 1.05), (0.52, FACE + 0.08, 1.075), flash)

    def landmark(p):
        # Twin brick chimney stacks with corbeled sandstone caps, flashing curbs, and terracotta clay flue pots
        for x in (-0.26, 0.26):
            p.box((x - 0.105, 0.12, 1.0), (x + 0.105, 0.32, 1.04), flash)
            p.box((x - 0.085, 0.14, 1.04), (x + 0.085, 0.30, 1.32), brick)
            p.box((x - 0.105, 0.12, 1.32), (x + 0.105, 0.32, 1.365), stone)
            for dx in (-0.042, 0.042):
                p.cyl((x + dx, 0.22, 1.365), 0.024, 0.10, flue, seg=8, r2=0.020)
                p.cyl((x + dx, 0.22, 1.455), 0.026, 0.016, flue, seg=8, r2=0.024)
        # Low pitched rooftop stairwell skylight / roof access hatch (replaces stick TV antenna)
        p.box((-0.14, -0.22, 1.0), (0.14, -0.02, 1.12), flash)
        p.box((-0.12, -0.20, 1.12), (0.12, -0.04, 1.14), P["glass"], bevel=False)

    def oriel(p):  # canted bay stacked up the facade
        slab(p, brick)
        bay_window(p, P, brick, stone, w=0.74, depth=0.24, sash_m=P["white"])
        dress_band(p, stone, 0.0, 0.035, out=0.025)

    def juliet(p):
        slab(p, brick)
        # 2.17 m tall French door (0.70 * 3.1 m) + 1.05 m (0.34) wrought-iron Juliet railing
        door(p, P, 0, 0.06, 0.34, 0.70, P["glass"], double=True)
        dress_band(p, stone, 0.0, 0.035, out=0.025)
        p.box((-0.26, FACE - 0.12, 0.03), (0.26, FACE + 0.01, 0.065), stone)
        railing(p, iron, -0.24, 0.24, FACE - 0.11, 0.065, h=0.34, n=9, post=0.005)
        for sx in (-0.24, 0.24):
            p.box((sx - 0.006, FACE - 0.11, 0.065 + 0.33), (sx + 0.006, FACE + 0.005, 0.065 + 0.35), iron)
        p.box((-0.24, FACE - 0.075, 0.80), (0.24, FACE + 0.01, 0.835), stone)
        p.prism([(-0.24, 0.835), (0.24, 0.835), (0.0, 0.94)], FACE - 0.075, FACE + 0.01, stone)

    def attic(p):
        slab(p, brick)
        for x in (-0.21, 0.21):
            window(p, P, x, 0.30, 0.18, 0.30, sill=stone, lintel=stone, muntins=(0, 1))
        dress_band(p, stone, 0.0, 0.035, out=0.025)
        dress_band(p, stone, 0.72, 0.78, out=0.022)

    return dict(walls=brick, wall_alt=oriel, feature=juliet, attic=attic, wall=wall, ground=ground, entrance=entrance,
                cornice=cornice, landmark=landmark,
                corner=lambda p: column(p, brick, r=0.06, quoins=stone),
                roof=lambda p: flat_roof(p, P["tar"]))


def diner(P):
    # Classic American brushed/fluted stainless-steel diner with desaturated enamel stripes
    steel = mat("Diner Stainless", (0.72, 0.74, 0.76), rough=0.26, metal=0.90, archetype="standing_seam", weathering=0.18)
    chrome = mat("Diner Chrome Trim", (0.78, 0.80, 0.82), rough=0.20, metal=0.94, archetype="brushed_metal")
    teal = mat("Diner Teal", (0.14, 0.27, 0.28), rough=0.32, coat=0.35, archetype="painted_metal")
    burgundy = mat("Diner Burgundy", (0.23, 0.055, 0.055), rough=0.30, coat=0.35, archetype="painted_metal")
    cream = mat("Diner Cream", (0.64, 0.59, 0.49), rough=0.42, archetype="painted_metal")
    truss = mat("Diner Truss Steel", (0.12, 0.13, 0.15), rough=0.45, metal=0.82, archetype="painted_metal")
    channel_red = mat("Diner Channel Red", (0.28, 0.06, 0.055), rough=0.36, metal=0.25, archetype="painted_metal")
    neon_unlit = mat("Neon Tube Unlit", (0.60, 0.64, 0.66), rough=0.15, coat=0.55, archetype="glass", transmission=0.85, ior=1.5)
    galv = mat("Diner Exhaust Steel", (0.50, 0.52, 0.54), rough=0.38, metal=0.82, archetype="brushed_metal")

    def _diner_bands(p):
        dress_band(p, chrome, 0.0, 0.09, out=0.016)
        dress_band(p, burgundy, 0.09, 0.16, out=0.022)
        dress_band(p, teal, 0.16, 0.20, out=0.018)
        dress_band(p, chrome, 0.79, 0.84, out=0.022)

    def wall(p):
        slab(p, steel)
        # Wide ribbon windows with clear transmissive glass showing interior red booths/tables (T31)
        window(p, P, 0, 0.30, 0.86, 0.42, frame=chrome, muntins=(2, 0), sill=chrome, glass=P["glass"])
        _diner_bands(p)

    def ground(p):
        wall(p)
        # Sleek brushed-stainless horizontal sun visor above storefront glazing
        p.box((-0.51, FACE - 0.13, 0.86), (0.51, FACE + 0.01, 0.89), chrome)
        p.box((-0.51, FACE - 0.135, 0.872), (0.51, FACE - 0.125, 0.884), burgundy, bevel=False)

    def entrance(p):
        slab(p, steel)
        # Recessed aluminum-frame double glass doors (0.62 * 3.8 = 2.36 m >= 2.1 m) + side window with interior OPEN sign
        door(p, P, -0.06, 0.0, 0.44, 0.62, P["glass"], double=True)
        # Horizontal stainless push bars on the double doors
        for sx in (-0.17, 0.05):
            p.box((sx - 0.08, FACE + REVEAL - 0.018, 0.28), (sx + 0.08, FACE + REVEAL - 0.004, 0.30), chrome, bevel=False)
        # Small sidelight window to the right with hanging "OPEN" plaque inside behind the glass
        window(p, P, 0.34, 0.30, 0.20, 0.36, frame=chrome, muntins=(0, 0), sill=chrome, glass=P["glass"])
        p.box((0.27, FACE + REVEAL + 0.015, 0.43), (0.41, FACE + REVEAL + 0.025, 0.51), truss, bevel=False)
        p.text("OPEN", (0.34, FACE + REVEAL + 0.012, 0.47), 0.042, 0.004, channel_red)
        # Cut all lower chrome/burgundy/teal bands cleanly around doorway & window (R9)
        _diner_bands(p)
        # Stainless vestibule canopy with dark soffit & burgundy trim pinstripe
        p.box((-0.34, FACE - 0.30, 0.72), (0.34, FACE + 0.01, 0.80), chrome)
        p.box((-0.35, FACE - 0.31, 0.745), (0.35, FACE - 0.295, 0.775), burgundy, bevel=False)

    def cornice(p):
        p.box((-0.52, FACE - 0.06, 0.91), (0.52, FACE + 0.05, 1.00), chrome)
        p.box((-0.53, FACE - 0.075, 1.00), (0.53, FACE + 0.07, 1.04), steel)
        p.box((-0.525, FACE - 0.068, 0.935), (0.525, FACE - 0.055, 0.965), burgundy, bevel=False)

    def corner(p):
        p.cyl((-0.5, -0.5, 0), 0.07, 1.0, steel, seg=20)
        p.cyl((-0.5, -0.5, 0.09), 0.075, 0.07, burgundy, seg=20)
        for z in (0.0, 0.16, 0.79):
            p.cyl((-0.5, -0.5, z), 0.076, 0.045, chrome, seg=20)

    def landmark(p):
        # Open steel truss frame holding realistic painted steel channel letters + unlit-by-day glass neon tubes
        # (NO cartoon gold star, NO glowing marble bulbs)
        for x in (-0.68, 0.0, 0.68):
            p.cyl((x, -0.04, 1.0), 0.016, 0.66, truss, seg=8)
            # Rear diagonal A-frame back-stay leg
            brace = [(-0.04, 1.62), (-0.025, 1.62), (0.28, 1.0), (0.26, 1.0)]
            front = [p.bm.verts.new((x - 0.010, yy, zz)) for yy, zz in brace]
            back = [p.bm.verts.new((x + 0.010, yy, zz)) for yy, zz in brace]
            faces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
            for k in range(4):
                j = (k + 1) % 4
                faces.append(p.bm.faces.new((front[k], back[k], back[j], front[j])))
            bmesh.ops.recalc_face_normals(p.bm, faces=faces)
            p._finish(front + back, truss, False)
        # Horizontal open steel sign stringer rails
        for z in (1.22, 1.38, 1.56):
            p.box((-0.78, -0.06, z - 0.012), (0.78, -0.02, z + 0.012), truss)
        # Brushed enamel sign raceway + painted steel channel letters + unlit glass neon stroke
        p.box((-0.76, -0.07, 1.24), (0.76, -0.03, 1.54), cream)
        p.box((-0.78, -0.085, 1.22), (0.78, -0.02, 1.255), chrome)
        p.box((-0.78, -0.085, 1.525), (0.78, -0.02, 1.56), chrome)
        p.text("DINER", (0, -0.082, 1.39), 0.24, 0.026, channel_red)
        p.text("DINER", (0, -0.096, 1.39), 0.24, 0.008, neon_unlit)

        # Realistic stainless rooftop kitchen exhaust hood fan, grease duct & compact RTU
        p.box((0.28, 0.14, 1.0), (0.48, 0.34, 1.18), galv)  # exhaust curb
        p.cyl((0.38, 0.24, 1.18), 0.15, 0.10, galv, seg=16, r2=0.11)  # mushroom exhaust hood
        p.box((-0.46, 0.12, 1.0), (-0.16, 0.38, 1.16), galv)  # HVAC RTU cabinet
        for i in range(4):
            p.box((-0.44, 0.112, 1.03 + i * 0.028), (-0.18, 0.125, 1.044 + i * 0.028), truss, bevel=False)

    def porthole(p):
        slab(p, steel)
        window(p, P, 0, 0.30, 0.38, 0.38, kind="round", frame=chrome, muntins=(0, 0), sill=False, glass=P["glass"])
        _diner_bands(p)
        for x in (-0.36, 0.36):
            p.box((x - 0.032, FACE - 0.025, 0.22), (x + 0.032, FACE + 0.01, 0.77), chrome)

    return dict(walls=steel, wall_alt=porthole, wall=wall, ground=ground, entrance=entrance, cornice=cornice,
                corner=corner, landmark=landmark,
                roof=lambda p: flat_roof(p, P["gravel"]))


def bakery(P):
    # Grounded historic European/North-American storefront palette (warm ochre lime plaster, dark slate, forest wood)
    plaster = mat("Bakery Pink", (0.58, 0.45, 0.34), rough=0.78, archetype="stucco", weathering=0.36)
    forest = mat("Shutter Mint", (0.12, 0.22, 0.16), rough=0.46, archetype="wood")
    slate = mat("Mansard Slate", (0.13, 0.14, 0.16), rough=0.78, archetype="shingles", weathering=0.35)
    trim = mat("Bakery Stone Trim", (0.64, 0.60, 0.52), rough=0.72, archetype="ashlar", weathering=0.28)
    burgundy = mat("Bakery Awning Burgundy", (0.24, 0.06, 0.07), rough=0.86, sheen=0.25, archetype="stucco")
    awning_cr = mat("Bakery Awning Cream", (0.64, 0.59, 0.49), rough=0.86, sheen=0.25, archetype="stucco")
    iron = mat("Bakery Iron", (0.055, 0.058, 0.062), rough=0.45, metal=0.84, archetype="painted_metal")
    zinc = mat("Mansard Zinc", (0.23, 0.25, 0.28), rough=0.42, metal=0.76, archetype="brushed_metal")
    ch_brick = mat("Bakery Chimney Brick", (0.27, 0.11, 0.075), brick=((0.46, 0.42, 0.36), 6.0), weathering=0.42)
    flue = mat("Bakery Clay Flue", (0.38, 0.17, 0.10), rough=0.82, archetype="stucco")

    def wall(p):
        slab(p, plaster)
        window(p, P, 0, 0.26, 0.32, 0.48, shutters=forest, flowerbox=False, sill=trim, lintel=trim)
        dress_band(p, trim, 0.0, 0.038, out=0.022)

    def storefront(p, has_door):
        slab(p, plaster)
        # Heritage painted wood storefront entablature frieze
        p.box((-0.51, FACE - 0.035, 0.78), (0.51, FACE + 0.02, 0.94), forest)
        p.box((-0.52, FACE - 0.055, 0.93), (0.52, FACE + 0.02, 0.97), trim)
        if has_door:
            # 2.16 m tall entrance door (0.72 * 3.0 m >= 2.1 m)
            door(p, P, 0, 0.0, 0.32, 0.72, forest)
            p.text("BAKERY", (0, FACE - 0.042, 0.855), 0.105, 0.010, trim)
            # Modest wrought-iron hanging shop sign blade on the right pier
            p.box((0.36, FACE - 0.22, 0.74), (0.38, FACE + 0.01, 0.755), iron)
            p.box((0.362, FACE - 0.20, 0.58), (0.378, FACE - 0.04, 0.74), forest)
            p.box((0.358, FACE - 0.205, 0.575), (0.382, FACE - 0.035, 0.588), iron, bevel=False)
        else:
            # Recessed clear storefront window (T31 builds interior wood counter + shelves; NO cartoon icosphere cakes)
            window(p, P, 0, 0.14, 0.78, 0.56, frame=forest, muntins=(2, 0), glass=P["glass"], sill=trim)
            # Paneled heritage wood bulkhead beneath display window
            p.box((-0.44, FACE - 0.022, 0.02), (0.44, FACE + 0.01, 0.13), forest)
        dress_band(p, trim, 0.0, 0.08, out=0.018)
        framed_awning(p, burgundy, awning_cr, iron, -0.50, 0.50, 0.76, drop=0.14, out=0.25, stripes=6)

    def cornice(p):
        # Moulded stone cornice + properly seated Parisian mansard dormer with zinc cheek flashing
        p.box((-0.53, FACE - 0.065, 0.92), (0.53, FACE + 0.04, 1.00), trim)
        p.box((-0.53, FACE - 0.075, 0.975), (0.53, FACE + 0.05, 1.005), zinc)
        # Dormer body pushed slightly back so cheek walls bury cleanly into the steep mansard hip slope
        p.box((-0.14, FACE + 0.04, 1.00), (0.14, FACE + 0.34, 1.33), plaster)
        # Zinc cheek wall flashing along dormer sides
        for sx in (-0.145, 0.135):
            p.box((sx, FACE + 0.05, 1.00), (sx + 0.010, FACE + 0.34, 1.33), zinc, bevel=False)
        # Pitched slate dormer gable hood with trim rake overhang
        p.prism([(-0.18, 1.32), (0.18, 1.32), (0, 1.44)], FACE + 0.01, FACE + 0.36, slate)
        p.box((-0.15, FACE + 0.025, 1.02), (0.15, FACE + 0.045, 1.055), trim)
        _dormer_window(p, P, trim, y_face=FACE + 0.04)

    def landmark(p):
        # Realistic Parisian architectural rooftop feature: brick chimney stack with clay flues + zinc skylight monitor
        # (NO giant cupcake!)
        p.box((-0.34, -0.22, 1.0), (0.34, 0.22, 1.06), zinc)
        p.box((-0.28, -0.16, 1.06), (0.28, 0.16, 1.18), trim)
        # Pitched glazed skylight monitor lantern along ridge
        p.prism([(-0.26, 1.18), (0.26, 1.18), (0.0, 1.30)], -0.15, 0.15, P["glass"], bevel=False)
        for x in (-0.26, -0.09, 0.09, 0.26):
            p.box((x - 0.008, -0.155, 1.18), (x + 0.008, 0.155, 1.29), zinc, bevel=False)
        p.box((-0.28, -0.015, 1.29), (0.28, 0.015, 1.32), zinc)
        # Masonry chimney stack beside monitor with corbeled stone cap & clay chimney pots
        p.box((0.12, -0.34, 1.0), (0.34, -0.14, 1.05), zinc)
        p.box((0.14, -0.32, 1.05), (0.32, -0.16, 1.42), ch_brick)
        p.box((0.12, -0.34, 1.42), (0.34, -0.14, 1.465), trim)
        for dx in (0.185, 0.275):
            p.cyl((dx, -0.24, 1.465), 0.024, 0.11, flue, seg=8, r2=0.020)

    def bow(p):
        slab(p, plaster)
        bay_window(p, P, plaster, trim, w=0.66, depth=0.22, bow=True, sash_m=forest)
        dress_band(p, trim, 0.0, 0.038, out=0.022)

    def flower_balcony(p):
        slab(p, plaster)
        # 2.16 m French doors (0.72 * 3.0 m) + 1.05 m (0.35) wrought-iron balcony railing (NO cartoon flower balls)
        door(p, P, 0, 0.05, 0.34, 0.72, P["glass"], double=True)
        dress_band(p, trim, 0.0, 0.038, out=0.022)
        balcony(p, trim, iron, -0.34, 0.34, depth=0.20, z=0.02, h=0.35, n=10)

    def turret(p):
        # Round corner tower with properly oriented radial corner window at -135 deg (fixes sideways ear bug!)
        cx, cy = -0.5, -0.5
        r = 0.20
        p.cyl((cx, cy, 0), r, 1.0, plaster, seg=24)
        p.cyl((cx, cy, 0), r + 0.016, 0.045, trim, seg=24)
        p.cyl((cx, cy, 0.935), r + 0.016, 0.065, trim, seg=24)
        # Flush radial arched-head window box facing outward along (-0.707, -0.707)
        d = math.sqrt(0.5)
        nx, ny = -d, -d   # outward radial normal
        tx, ty = d, -d    # tangent along turret wall
        wx, wy = cx + nx * (r - 0.008), cy + ny * (r - 0.008)
        hw = 0.068
        gz0, gz1 = 0.32, 0.72
        # Sill, jambs, lintel, and dark-backed transmissive glass oriented cleanly along tangent (tx, ty)
        def _t_box(u0, u1, d0, d1, z0, z1, m_, bev=False):
            pts = [
                (wx + tx * u0 + nx * d0, wy + ty * u0 + ny * d0),
                (wx + tx * u1 + nx * d0, wy + ty * u1 + ny * d0),
                (wx + tx * u1 + nx * d1, wy + ty * u1 + ny * d1),
                (wx + tx * u0 + nx * d1, wy + ty * u0 + ny * d1),
            ]
            p.prism(pts, z0, z1, m_, bevel=bev, plane="XY")
        _t_box(-hw - 0.02, hw + 0.02, -0.008, 0.028, gz0 - 0.03, gz0, trim, bev=True)      # sill
        _t_box(-hw - 0.018, hw + 0.018, -0.008, 0.024, gz1, gz1 + 0.032, trim, bev=True)   # lintel
        _t_box(-hw - 0.015, -hw + 0.005, -0.008, 0.018, gz0, gz1, forest)                   # left jamb
        _t_box(hw - 0.005, hw + 0.015, -0.008, 0.018, gz0, gz1, forest)                     # right jamb
        _t_box(-hw, -hw + 0.008, 0.010, 0.018, gz0, gz1, P["white"])                        # white inner sash
        _t_box(hw - 0.008, hw, 0.010, 0.018, gz0, gz1, P["white"])
        _t_box(-hw, hw, 0.004, 0.010, gz0, gz1, interior_palette()["ceiling"])              # shaded interior backing
        _t_box(-hw + 0.008, hw - 0.008, 0.009, 0.012, gz0 + 0.22, gz1 - 0.01, interior_palette()["blinds"][0])  # upper blind
        _t_box(-hw, hw, 0.012, 0.016, gz0, gz1, P["glass"])                                 # glazing
        _t_box(-hw, hw, 0.014, 0.020, 0.51, 0.525, P["white"])                              # meeting rail
        _t_box(-0.005, 0.005, 0.014, 0.019, gz0, gz1, P["white"])                           # center muntin

    def turret_cap(p):
        cx, cy = -0.5, -0.5
        p.cyl((cx, cy, 1.0), 0.235, 0.03, zinc, seg=24)
        p.cyl((cx, cy, 1.03), 0.23, 0.52, slate, seg=24, r2=0.0)
        # 8 zinc standing-seam ribs along turret cone
        for i in range(8):
            a = i * math.pi / 4
            ca, sa = math.cos(a), math.sin(a)
            rib = [(cx + 0.228 * ca, cy + 0.228 * sa, 1.03),
                   (cx + 0.236 * ca, cy + 0.236 * sa, 1.03),
                   (cx + 0.008 * ca, cy + 0.008 * sa, 1.55),
                   (cx, cy, 1.55)]
            p.quad(rib, zinc)
        p.cyl((cx, cy, 1.54), 0.010, 0.14, zinc, seg=8, r2=0.002)

    return dict(walls=plaster, roof_mat=slate, wall_alt=bow, feature=flower_balcony, roof_corner=turret_cap,
                corner=turret, wall=wall, ground=lambda p: storefront(p, False),
                entrance=lambda p: storefront(p, True), cornice=cornice, landmark=landmark,
                roof=lambda p: flat_roof(p, slate, z=1.0))


def _dormer_window(p, P, frame_m=None, y_face=FACE):
    frame_m = frame_m or P["white"]
    p.box((-0.095, y_face - 0.012, 1.055), (0.095, y_face + 0.012, 1.265), frame_m)
    p.box((-0.072, y_face - 0.016, 1.078), (0.072, y_face - 0.002, 1.242), P["glass"], bevel=False)
    # Dormer sash meeting rail & center muntin
    p.box((-0.075, y_face - 0.020, 1.155), (0.075, y_face - 0.012, 1.168), frame_m, bevel=False)
    p.box((-0.006, y_face - 0.020, 1.078), (0.006, y_face - 0.012, 1.242), frame_m, bevel=False)


def fire_station(P):
    brick = mat("Firehouse Brick", (0.28, 0.095, 0.068), brick=((0.48, 0.45, 0.40), 6.0), weathering=0.42)
    red = mat("Engine Red", (0.36, 0.058, 0.048), rough=0.38, coat=0.25, archetype="painted_metal")
    limestone = mat("Firehouse Limestone", (0.60, 0.56, 0.48), rough=0.76, archetype="ashlar", weathering=0.34)
    steel_dark = mat("Firehouse Steel", (0.12, 0.13, 0.15), rough=0.44, metal=0.80, archetype="painted_metal")
    bollard_y = mat("Safety Bollard Yellow", (0.58, 0.42, 0.07), rough=0.42, coat=0.2, archetype="painted_metal")
    roof_metal = mat("Standing Seam Firehouse", (0.15, 0.16, 0.18), rough=0.40, metal=0.74, archetype="standing_seam", weathering=0.32)
    copper = mat("Firehouse Copper", (0.19, 0.33, 0.27), rough=0.46, metal=0.68, archetype="standing_seam", weathering=0.40)

    def wall(p):
        slab(p, brick)
        window(p, P, 0, 0.20, 0.32, 0.56, kind="arch", keystone=limestone, sill=limestone, muntins=(1, 2))
        dress_band(p, limestone, 0.0, 0.042, out=0.022)

    def _engine_bay(p, bay_label):
        # Apparatus bay opening: w = 0.84 (3.53 m), h = 0.85 (3.57 m on 4.2 m floor, ~3.6 m!)
        slab(p, brick)
        bw, bh = 0.82, 0.85
        p.holes.append(("rect", 0.0, 0.0, bw, bh))
        # Deep masonry reveal surround + steel jamb channels + stone header lintel
        p.ring(shape("rect", 0, 0, bw + 0.08, bh + 0.04), shape("rect", 0, 0, bw, bh),
               FACE - 0.035, FACE + 0.075, limestone)
        for sx in (-bw * 0.5 + 0.012, bw * 0.5 - 0.012):
            p.box((sx - 0.012, FACE + 0.01, 0.0), (sx + 0.012, FACE + 0.08, bh), steel_dark, bevel=False)
        # Deeply recessed sectional apparatus door (y = FACE + 0.062 -> 0.26 m reveal depth!)
        yd = FACE + 0.062
        p.box((-bw * 0.5 + 0.02, yd - 0.008, 0.0), (bw * 0.5 - 0.02, yd + 0.015, 0.022), P["rubber"], bevel=False)
        n_rows = 5
        row_h = (bh - 0.03) / n_rows
        for r in range(n_rows):
            z = 0.022 + r * row_h
            if r == 3:
                # Row of 4 individual recessed glazed apparatus-door lights with red stiles
                p.box((-bw * 0.5 + 0.02, yd, z), (bw * 0.5 - 0.02, yd + 0.018, z + 0.022), red, bevel=False)
                p.box((-bw * 0.5 + 0.02, yd, z + row_h - 0.025), (bw * 0.5 - 0.02, yd + 0.018, z + row_h - 0.006), red, bevel=False)
                for k in range(5):
                    px = -bw * 0.5 + 0.02 + (bw - 0.04) * k / 4.0
                    p.box((px - 0.014, yd, z), (px + 0.014, yd + 0.018, z + row_h - 0.006), red, bevel=False)
                for k in range(4):
                    gx0 = -bw * 0.5 + 0.034 + (bw - 0.04) * k / 4.0
                    gx1 = -bw * 0.5 + 0.006 + (bw - 0.04) * (k + 1) / 4.0
                    p.box((gx0, yd + 0.004, z + 0.022), (gx1, yd + 0.016, z + row_h - 0.025), P["glass"], bevel=False)
            else:
                p.box((-bw * 0.5 + 0.02, yd, z), (bw * 0.5 - 0.02, yd + 0.018, z + row_h - 0.008), red)
        # Heavy carved stone header lintel + bay number plaque ("1" / "2")
        p.box((-0.47, FACE - 0.06, bh + 0.02), (0.47, FACE + 0.02, bh + 0.095), limestone)
        p.box((-0.055, FACE - 0.068, bh + 0.028), (0.055, FACE - 0.056, bh + 0.088), steel_dark, bevel=False)
        p.text(bay_label, (0.0, FACE - 0.072, bh + 0.058), 0.048, 0.006, limestone)
        # Protective steel safety bollards flanking the engine bay jambs
        for sx in (-0.455, 0.455):
            p.cyl((sx, FACE - 0.065, 0.0), 0.018, 0.22, bollard_y, seg=10)
            p.sphere((sx, FACE - 0.065, 0.22), 0.018, bollard_y, sub=1)
        dress_band(p, limestone, 0.0, 0.05, out=0.02)

    def entrance(p):
        slab(p, brick)
        # 2.35 m tall arched pedestrian entrance (0.56 * 4.2 m >= 2.1 m), completely clear of entablature & medallion
        door(p, P, 0, 0.0, 0.28, 0.56, red, kind="arch")
        p.ring(shape("arch", 0, 0.0, 0.36, 0.60), shape("arch", 0, 0.0, 0.28, 0.56), FACE - 0.045, FACE + 0.02, limestone)
        dress_band(p, limestone, 0.0, 0.05, out=0.02)
        # Carved limestone entablature frieze CLEARLY above the arch (z = 0.72..0.92)
        p.box((-0.49, FACE - 0.055, 0.72), (0.49, FACE + 0.02, 0.92), limestone)
        p.box((-0.51, FACE - 0.075, 0.90), (0.51, FACE + 0.02, 0.945), limestone)
        p.box((-0.51, FACE - 0.068, 0.71), (0.51, FACE + 0.02, 0.738), limestone)
        p.text("FIRE DEPT", (0, FACE - 0.060, 0.82), 0.088, 0.012, steel_dark)
        # Cast-bronze station medallions cleanly flanked on entablature ends (zero overlap with door arch!)
        for sx in (-0.39, 0.39):
            disc(p, (sx, FACE - 0.060, 0.82), 0.042, 0.014, P["gold"], "Y")
            disc(p, (sx, FACE - 0.068, 0.82), 0.026, 0.008, red, "Y")
        # Pair of brass firehouse sconces flanking the doorway
        for sx in (-0.26, 0.26):
            wall_lantern(p, P, sx, FACE, 0.52, steel_dark)

    def cornice(p):
        # Corbelled brick & limestone entablature ending at z=1.01 so gd_building generates clean eaves/gutters
        p.box((-0.52, FACE - 0.045, 0.90), (0.52, FACE + 0.03, 0.97), limestone)
        p.box((-0.53, FACE - 0.075, 0.97), (0.53, FACE + 0.04, 1.015), limestone)
        dentils(p, steel_dark, 0.96, n=8, out=0.055)

    def landmark(p):  # substantial masonry hose-drying tower with louvered belfry, copper roof & draped flag
        p.box((-0.28, -0.28, 1.0), (0.28, 0.28, 2.08), brick, bevel=False)
        p.box((-0.31, -0.31, 1.0), (0.31, 0.31, 1.06), limestone)
        p.box((-0.30, -0.30, 1.54), (0.30, 0.30, 1.59), limestone)
        p.box((-0.31, -0.31, 2.02), (0.31, 0.31, 2.09), limestone)
        # Louvered hose-drying vents on all 4 faces (dark recess + 5 horizontal slats)
        for nx, ny in ((0, -1), (1, 0), (0, 1), (-1, 0)):
            if nx == 0:
                y0 = ny * 0.275
                p.box((-0.11, y0 - 0.012, 1.65), (0.11, y0 + 0.012, 1.96), limestone)
                p.box((-0.09, y0 - 0.016, 1.67), (0.09, y0 + 0.016, 1.94), steel_dark, bevel=False)
                for k in range(6):
                    lz = 1.70 + k * 0.042
                    p.box((-0.09, y0 + ny * 0.014 - 0.008, lz), (0.09, y0 + ny * 0.014 + 0.008, lz + 0.012), limestone, bevel=False)
            else:
                x0 = nx * 0.275
                p.box((x0 - 0.012, -0.11, 1.65), (x0 + 0.012, 0.11, 1.96), limestone)
                p.box((x0 - 0.016, -0.09, 1.67), (x0 + 0.016, 0.09, 1.94), steel_dark, bevel=False)
                for k in range(6):
                    lz = 1.70 + k * 0.042
                    p.box((x0 + nx * 0.014 - 0.008, -0.09, lz), (x0 + nx * 0.014 + 0.008, 0.09, lz + 0.012), limestone, bevel=False)
        # Overhanging copper-clad pyramidal spire roof + draped flag
        p.box((-0.34, -0.34, 2.08), (0.34, 0.34, 2.11), copper)
        p.cyl((0, 0, 2.11), 0.46, 0.36, copper, seg=4, r2=0.0, rot=math.pi / 4)
        flag(p, P, (0, 0, 2.45), 0.38, red, dir_x=1.0, length=0.22, drop=0.12)

    def twin_arches(p):
        slab(p, brick)
        for x in (-0.18, 0.18):
            window(p, P, x, 0.20, 0.22, 0.56, kind="arch", keystone=limestone, sill=limestone, muntins=(0, 2))
        pilaster(p, 0, limestone, w=0.025, z0=0.18, z1=0.82)
        dress_band(p, limestone, 0.0, 0.042, out=0.022)

    def oculus(p):
        slab(p, brick)
        window(p, P, 0, 0.22, 0.48, 0.48, kind="round", frame=limestone, muntins=(1, 1), sill=False)
        dress_band(p, limestone, 0.0, 0.042, out=0.022)
        # Carved limestone keystone accents at 4 cardinal points around the oculus (replaces cartoon gold star)
        for a in (0, math.pi / 2, math.pi, 3 * math.pi / 2):
            kx, kz = 0.275 * math.cos(a), 0.46 + 0.275 * math.sin(a)
            p.box((kx - 0.028, FACE - 0.042, kz - 0.028), (kx + 0.028, FACE + 0.01, kz + 0.028), limestone)

    return dict(walls=brick, roof_mat=roof_metal, wall_alt=twin_arches, feature=oculus,
                wall=wall, garage=lambda p: _engine_bay(p, "1"), ground=lambda p: _engine_bay(p, "2"),
                entrance=entrance, cornice=cornice, landmark=landmark,
                corner=lambda p: column(p, brick, r=0.055, quoins=limestone),
                roof=lambda p: flat_roof(p, P["tar"]))


def library(P):
    stone = mat("Library Limestone", (0.64, 0.59, 0.49), ashlar=((0.50, 0.46, 0.38), 5.0), weathering=0.40)
    trim = mat("Library Trim Stone", (0.67, 0.63, 0.54), rough=0.74, archetype="ashlar", weathering=0.28)
    copper = mat("Copper Patina", (0.19, 0.34, 0.28), rough=0.46, metal=0.65, archetype="standing_seam", weathering=0.46)
    copper_rib = mat("Copper Standing Rib", (0.14, 0.23, 0.19), rough=0.42, metal=0.72, archetype="brushed_metal", weathering=0.45)
    oak = mat("Library Oak", (0.18, 0.10, 0.055), rough=0.58, archetype="wood")
    bronze = mat("Library Bronze", (0.30, 0.22, 0.12), rough=0.38, metal=0.84, archetype="brushed_metal")
    niche_bg = mat("Niche Shadow", (0.40, 0.36, 0.30), rough=0.88, archetype="ashlar")

    def _rusticate(p):
        # 5 ashlar rustication courses cut cleanly around every registered window & door opening (R9!)
        for i in range(5):
            dress_band(p, stone, i * 0.20 + 0.010, i * 0.20 + 0.190, out=0.024, bevel=True)

    def wall(p):
        slab(p, stone)
        pilaster(p, -0.5, trim, w=0.045, cap=trim)
        window(p, P, 0, 0.14, 0.32, 0.68, kind="arch", keystone=trim, sill=trim, muntins=(1, 2))

    def ground(p):
        slab(p, stone)
        window(p, P, 0, 0.28, 0.32, 0.46, sill=trim, lintel=trim, muntins=(1, 1))
        _rusticate(p)

    def entrance(p):
        # Do NOT call ground(p) here — avoids placing a window overlapping the entrance door!
        slab(p, stone)
        # Heavy panelled oak double doors (0.60 * 4.4 = 2.64 m >= 2.1 m) + rustication cut around door
        door(p, P, 0, 0.16, 0.40, 0.60, oak, double=True)
        p.box((-0.24, FACE - 0.055, 0.78), (0.24, FACE + 0.01, 0.83), trim)
        _rusticate(p)
        # Broad granite/limestone portico steps
        for i in range(4):
            p.box((-1.05 + i * 0.05, FACE - 0.78 + i * 0.13, 0), (1.05 - i * 0.05, FACE, 0.04 * (i + 1)), trim)
        p.box((-1.00, FACE - 0.60, 0.155), (1.00, FACE + 0.01, 0.175), trim)
        # 4 fluted classical portico columns with Attic torus bases & moulded capitals
        for x in (-0.86, -0.32, 0.32, 0.86):
            fluted_column(p, trim, P["white"], trim, x, FACE - 0.47, 0.175, 0.705, r=0.058)
        # Classical flat portico entablature & terrace deck ending cleanly at z = 0.995
        # (resolves R16 collision with 2nd-floor Palladian balcony, which now rests cleanly atop this terrace!)
        p.box((-1.02, FACE - 0.60, 0.88), (1.02, FACE + 0.01, 0.96), trim)
        p.box((-1.06, FACE - 0.64, 0.96), (1.06, FACE + 0.01, 0.998), trim)
        p.text("PUBLIC LIBRARY", (0, FACE - 0.608, 0.922), 0.072, 0.008, bronze)

    def cornice(p):
        band(p, trim, 0.86, 0.95, out=0.03)
        dentils(p, P["white"], 0.95)
        p.box((-0.53, FACE - 0.09, 0.95), (0.53, FACE + 0.04, 1.02), trim)
        p.box((-0.52, FACE - 0.01, 1.02), (0.52, FACE + 0.05, 1.10), stone)

    def landmark(p):  # classical ribbed copper dome on windowed drum
        # Drum base & main limestone drum
        p.cyl((0, 0, 1.0), 0.56, 0.05, trim, seg=32)
        p.cyl((0, 0, 1.05), 0.52, 0.27, stone, seg=32)
        # 12 alternating engaged fluted pilasters & recessed drum windows
        for i in range(12):
            a = i * math.pi / 6
            px, py = 0.525 * math.cos(a), 0.525 * math.sin(a)
            p.cyl((px, py, 1.05), 0.022, 0.27, P["white"], seg=8)
            wa = a + math.pi / 12
            ca, sa = math.cos(wa), math.sin(wa)
            tx, ty = -sa, ca
            wx, wy = 0.520 * ca, 0.520 * sa
            hw = 0.055
            # Recessed glazed window panel on drum face with shaded interior, blind & white sash muntin
            pts = [
                (wx - tx * hw - ca * 0.005, wy - ty * hw - sa * 0.005),
                (wx + tx * hw - ca * 0.005, wy + ty * hw - sa * 0.005),
                (wx + tx * hw + ca * 0.011, wy + ty * hw + sa * 0.011),
                (wx - tx * hw + ca * 0.011, wy - ty * hw + sa * 0.011),
            ]
            p.prism(pts, 1.09, 1.26, interior_palette()["ceiling"], bevel=False, plane="XY")
            gpts = [
                (wx - tx * (hw * 0.85) + ca * 0.011, wy - ty * (hw * 0.85) + sa * 0.011),
                (wx + tx * (hw * 0.85) + ca * 0.011, wy + ty * (hw * 0.85) + sa * 0.011),
                (wx + tx * (hw * 0.85) + ca * 0.015, wy + ty * (hw * 0.85) + sa * 0.015),
                (wx - tx * (hw * 0.85) + ca * 0.015, wy - ty * (hw * 0.85) + sa * 0.015),
            ]
            p.prism(gpts, 1.10, 1.25, P["glass"], bevel=False, plane="XY")
            mpts = [
                (wx - tx * 0.006 + ca * 0.013, wy - ty * 0.006 + sa * 0.013),
                (wx + tx * 0.006 + ca * 0.013, wy + ty * 0.006 + sa * 0.013),
                (wx + tx * 0.006 + ca * 0.018, wy + ty * 0.006 + sa * 0.018),
                (wx - tx * 0.006 + ca * 0.018, wy - ty * 0.006 + sa * 0.018),
            ]
            p.prism(mpts, 1.095, 1.255, P["white"], bevel=False, plane="XY")
        # Stepped drum cornice
        p.cyl((0, 0, 1.32), 0.56, 0.045, trim, seg=32)
        # Oxidized copper dome shell + 16 raised 3D radial standing-seam copper ribs
        r_dome, z_dome, z_scale = 0.49, 1.365, 0.86
        p.sphere((0, 0, z_dome), r_dome, copper, sub=3, scale=(1, 1, z_scale))
        for i in range(16):
            a = i * math.pi / 8
            ca, sa = math.cos(a), math.sin(a)
            tx, ty = -sa * 0.009, ca * 0.009
            n_arc = 7
            for k in range(n_arc):
                th0 = (k / n_arc) * (math.pi * 0.44)
                th1 = ((k + 1) / n_arc) * (math.pi * 0.44)
                r0 = (r_dome + 0.012) * math.cos(th0)
                z0 = z_dome + (r_dome + 0.012) * math.sin(th0) * z_scale
                r1 = (r_dome + 0.012) * math.cos(th1)
                z1 = z_dome + (r_dome + 0.012) * math.sin(th1) * z_scale
                p.quad([
                    (r0 * ca - tx, r0 * sa - ty, z0),
                    (r0 * ca + tx, r0 * sa + ty, z0),
                    (r1 * ca + tx, r1 * sa + ty, z1),
                    (r1 * ca - tx, r1 * sa - ty, z1),
                ], copper_rib)
        # Columned stone lantern cupola + ribbed copper cap + bronze finial
        p.cyl((0, 0, 1.76), 0.11, 0.03, trim, seg=16)
        p.cyl((0, 0, 1.79), 0.072, 0.14, interior_palette()["slab_dark"], seg=12)
        for i in range(8):
            a = i * math.pi / 4
            p.cyl((0.095 * math.cos(a), 0.095 * math.sin(a), 1.79), 0.012, 0.14, P["white"], seg=6)
        p.cyl((0, 0, 1.93), 0.115, 0.025, trim, seg=16)
        p.cyl((0, 0, 1.955), 0.11, 0.11, copper, seg=16, r2=0.0)
        p.cyl((0, 0, 2.06), 0.008, 0.09, bronze, seg=6, r2=0.002)

    def niche(p):
        slab(p, stone)
        pilaster(p, -0.5, trim, w=0.045, cap=trim)
        window(p, P, 0, 0.18, 0.28, 0.56, kind="arch", frame=trim, glass=niche_bg,
               muntins=(0, 0), sill=trim, keystone=trim)
        statue(p, P, 0, 0.19, bronze)
        for z in (0.06, 0.87):
            p.box((-0.17, FACE - 0.03, z), (0.17, FACE + 0.01, z + 0.055), trim)

    def palladian(p):
        slab(p, stone)
        pilaster(p, -0.5, trim, w=0.045, cap=trim)
        window(p, P, 0, 0.10, 0.28, 0.72, kind="arch", keystone=trim, muntins=(1, 3), sill=False)
        for x in (-0.28, 0.28):
            window(p, P, x, 0.10, 0.13, 0.44, sill=False, muntins=(0, 2))
            fluted_column(p, trim, P["white"], trim, x + (0.095 if x < 0 else -0.095), FACE - 0.03, 0.10, 0.45, r=0.018)
        # Terrace balustrade seated cleanly at z = 0.005 (flush atop portico roof!) with height 0.24 (1.056 m)
        balcony(p, trim, P["white"], -0.44, 0.44, depth=0.20, z=0.005, h=0.24, n=10)

    def attic(p):
        slab(p, stone)
        pilaster(p, -0.5, trim, w=0.045, cap=trim)
        window(p, P, 0, 0.34, 0.30, 0.32, sill=trim, lintel=trim, muntins=(1, 1))
        for x in (-0.30, 0.30):
            p.box((x - 0.10, FACE - 0.022, 0.30), (x + 0.10, FACE + 0.01, 0.62), trim)
            disc(p, (x, FACE - 0.032, 0.46), 0.058, 0.018, P["white"], "Y")
            disc(p, (x, FACE - 0.044, 0.46), 0.034, 0.012, trim, "Y")

    def corner_urn(p):
        urn(p, P, (-0.46, -0.46, 1.10), trim)

    return dict(walls=stone, roof_mat=copper, wall_alt=niche, feature=palladian, attic=attic, roof_corner=corner_urn,
                wall=wall, ground=ground, entrance=entrance, cornice=cornice, landmark=landmark,
                corner=lambda p: column(p, stone, r=0.07, quoins=trim),
                roof=lambda p: flat_roof(p, P["gravel"]))


def office_tower(P):
    glass = mat("Curtain Glass", (0.40, 0.56, 0.70), rough=0.025, coat=0.85, archetype="glass", transmission=1.0, ior=1.5)
    navy = mat("Spandrel Navy", (0.065, 0.085, 0.13), rough=0.22, coat=0.50, metal=0.20, archetype="painted_metal")
    steel = mat("Mullion Steel", (0.50, 0.53, 0.57), rough=0.28, metal=0.86, archetype="brushed_metal")
    dark_al = mat("Tower Anodized", (0.14, 0.15, 0.17), rough=0.38, metal=0.78, archetype="brushed_metal")
    granite = mat("Granite", (0.20, 0.20, 0.22), rough=0.32, coat=0.25, archetype="ashlar")
    beacon = mat("Beacon Red", (0.90, 0.08, 0.06), rough=0.22, emit=2.5, archetype="sign")

    def wall(p):
        # Full-depth curtain wall glazing block (T31 builds office floor slabs, acoustic ceilings, staggered blinds & desks)
        p.box((-0.5, FACE, 0.0), (0.5, FACE + 0.14, 1.0), glass, bevel=False)
        # Recessed spandrel panel + slab-edge head rail + intermediate aluminum transom
        p.box((-0.52, FACE - 0.012, 0.0), (0.52, FACE + 0.022, 0.18), navy)
        p.box((-0.52, FACE - 0.022, 0.175), (0.52, FACE + 0.01, 0.198), steel)
        p.box((-0.52, FACE - 0.020, 0.76), (0.52, FACE + 0.01, 0.782), steel, bevel=False)
        p.box((-0.52, FACE - 0.016, 0.96), (0.52, FACE + 0.02, 1.0), navy, bevel=False)
        for x in (-0.5, 0.0):
            p.box((x - 0.013, FACE - 0.036, 0.0), (x + 0.013, FACE + 0.02, 1.0), steel)

    def lobby(p, has_door):
        p.box((-0.5, FACE, 0.0), (0.5, FACE + 0.14, 1.0), glass, bevel=False)
        p.box((-0.52, FACE - 0.03, 0.0), (0.52, FACE + 0.02, 0.05), granite)
        p.box((-0.52, FACE - 0.035, 0.80), (0.52, FACE + 0.02, 1.0), granite)
        p.box((-0.52, FACE - 0.042, 0.79), (0.52, FACE + 0.01, 0.812), steel)
        for x in (-0.5, -0.22, 0.22):
            p.box((x - 0.024, FACE - 0.042, 0.0), (x + 0.024, FACE + 0.02, 0.80), granite)
            p.box((x - 0.012, FACE - 0.048, 0.0), (x + 0.012, FACE - 0.038, 0.80), steel, bevel=False)
        if has_door:
            # Transparent glass revolving door drum (0.68 * 3.4 = 2.31 m >= 2.1 m; T31 inserts 4 internal wings!)
            p.cyl((0, FACE - 0.11, 0.05), 0.185, 0.68, P["glass"], seg=24)
            p.cyl((0, FACE - 0.11, 0.05), 0.192, 0.025, steel, seg=24)
            p.cyl((0, FACE - 0.11, 0.71), 0.198, 0.055, steel, seg=24)
            for i in range(4):
                a = math.pi / 4 + i * math.pi / 2
                p.cyl((0.188 * math.cos(a), FACE - 0.11 + 0.188 * math.sin(a), 0.05), 0.007, 0.68, steel, seg=6, bevel=False)
            # Cantilevered glass-and-steel lobby canopy with diagonal stainless steel tension rods
            cy0, cy1 = FACE - 0.44, FACE + 0.01
            cz = 0.78
            p.box((-0.44, cy0, cz), (0.44, cy0 + 0.028, cz + 0.038), steel)
            p.box((-0.44, FACE - 0.025, cz), (0.44, cy1, cz + 0.038), steel)
            for sx in (-0.44, -0.15, 0.15, 0.44):
                p.box((sx - 0.014, cy0, cz), (sx + 0.014, cy1, cz + 0.034), steel)
            p.box((-0.42, cy0 + 0.028, cz + 0.012), (0.42, FACE - 0.025, cz + 0.024), P["glass"], bevel=False)
            # Diagonal tension rods anchored into granite fascia at z = 0.96
            for sx in (-0.36, 0.36):
                rod = [(cy0 + 0.04, cz + 0.035), (cy0 + 0.055, cz + 0.035),
                       (FACE - 0.02, 0.955), (FACE - 0.035, 0.955)]
                front = [p.bm.verts.new((sx - 0.006, yy, zz)) for yy, zz in rod]
                back = [p.bm.verts.new((sx + 0.006, yy, zz)) for yy, zz in rod]
                faces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
                for k in range(4):
                    j = (k + 1) % 4
                    faces.append(p.bm.faces.new((front[k], back[k], back[j], front[j])))
                bmesh.ops.recalc_face_normals(p.bm, faces=faces)
                p._finish(front + back, steel, False)
            p.text("SKYLINE", (0, FACE - 0.046, 0.90), 0.082, 0.010, steel)

    def cornice(p):
        # Metal coping cap + slim rooftop perimeter maintenance rail
        p.box((-0.52, FACE - 0.032, 0.90), (0.52, FACE + 0.05, 1.07), dark_al)
        p.box((-0.53, FACE - 0.042, 1.06), (0.53, FACE + 0.06, 1.095), steel)

    def landmark(p):
        # Architectural mechanical chiller/cooling-tower penthouse + maintenance rail + tapered broadcast spire
        p.box((-0.34, -0.34, 1.06), (0.34, 0.34, 1.44), dark_al)
        p.box((-0.36, -0.36, 1.44), (0.36, 0.36, 1.48), steel)
        # Flush horizontal intake louver bands on all 4 penthouse walls
        for i in range(5):
            lz = 1.13 + i * 0.055
            p.box((-0.30, -0.348, lz), (0.30, 0.348, lz + 0.016), steel, bevel=False)
            p.box((-0.348, -0.30, lz), (0.348, 0.30, lz + 0.016), steel, bevel=False)
        # Twin rooftop cooling-tower fan shrouds
        for fx in (-0.15, 0.15):
            p.cyl((fx, 0.14, 1.48), 0.105, 0.12, dark_al, seg=16, r2=0.095)
            p.cyl((fx, 0.14, 1.59), 0.088, 0.015, interior_palette()["slab_dark"], seg=16, bevel=False)
        # Upper glazed/steel elevator overrun & mast pedestal
        p.box((-0.18, -0.22, 1.48), (0.18, -0.02, 1.76), navy)
        p.box((-0.19, -0.23, 1.76), (0.19, -0.01, 1.79), steel)
        # Tapered tubular steel broadcast spire with stabilization rings & caged aviation beacon
        p.cyl((0, -0.12, 1.79), 0.065, 0.16, dark_al, seg=12, r2=0.045)
        p.cyl((0, -0.12, 1.95), 0.036, 0.65, steel, seg=12, r2=0.020)
        p.cyl((0, -0.12, 2.60), 0.020, 0.55, steel, seg=10, r2=0.008)
        for rz in (2.22, 2.58, 2.92):
            p.cyl((0, -0.12, rz), 0.045, 0.015, dark_al, seg=12)
        p.cyl((0, -0.12, 3.14), 0.024, 0.022, dark_al, seg=10)
        p.sphere((0, -0.12, 3.18), 0.026, beacon, sub=1)

    def fins(p):
        wall(p)
        for x in (-0.25, 0.25):
            p.box((x - 0.009, FACE - 0.10, 0.02), (x + 0.009, FACE, 0.98), steel, bevel=False)

    def louvres(p):
        # Flush dark anodized architectural mechanical-floor louvers (replaces chunky protruding bars)
        p.box((-0.5, FACE + 0.01, 0.0), (0.5, FACE + 0.14, 1.0), interior_palette()["slab_dark"], bevel=False)
        p.box((-0.52, FACE - 0.02, 0.0), (0.52, FACE + 0.02, 0.08), dark_al)
        p.box((-0.52, FACE - 0.02, 0.92), (0.52, FACE + 0.02, 1.0), dark_al)
        for x in (-0.5, 0.0):
            p.box((x - 0.014, FACE - 0.03, 0.0), (x + 0.014, FACE + 0.02, 1.0), steel)
        for i in range(13):
            z = 0.10 + i * 0.062
            p.box((-0.49, FACE - 0.018, z), (0.49, FACE + 0.012, z + 0.016), dark_al, bevel=False)

    return dict(walls=glass, wall_alt=fins, attic=louvres, wall=wall, ground=lambda p: lobby(p, False),
                entrance=lambda p: lobby(p, True), cornice=cornice, landmark=landmark,
                corner=lambda p: column(p, steel, r=0.03),
                roof=lambda p: flat_roof(p, P["tar"], z=1.06))


def apartments(P):
    # Aged buff/ochre urban apartment masonry with carved terracotta trim & dark ironwork
    brick = mat("Stucco Sunflower", (0.56, 0.44, 0.27), brick=((0.45, 0.41, 0.35), 6.0), weathering=0.40)
    terra = mat("Terracotta", (0.42, 0.19, 0.11), rough=0.76, archetype="ashlar", weathering=0.35)
    iron = mat("Fire Escape Black", (0.055, 0.060, 0.064), rough=0.46, metal=0.82, archetype="painted_metal", weathering=0.32)
    awning_g = mat("Awning Green", (0.10, 0.24, 0.15), rough=0.86, sheen=0.25, archetype="stucco")
    awning_c = mat("Apt Awning Cream", (0.62, 0.58, 0.48), rough=0.86, sheen=0.25, archetype="stucco")
    door_m = mat("Door Teal", (0.09, 0.23, 0.25), rough=0.48, archetype="wood")
    cedar = mat("Water Tower Cedar", (0.28, 0.19, 0.11), rough=0.78, archetype="wood_batten", weathering=0.48)
    hoops = mat("Water Tower Hoops", (0.14, 0.09, 0.07), rough=0.62, metal=0.74, archetype="metal", weathering=0.52)
    zinc = mat("Apt Roof Zinc", (0.22, 0.24, 0.26), rough=0.44, metal=0.76, archetype="brushed_metal")

    def wall(p):
        slab(p, brick)
        window(p, P, -0.08, 0.06, 0.28, 0.72, sill=False, muntins=(1, 2), frame=P["white"])
        window(p, P, 0.30, 0.38, 0.16, 0.30, sill=terra, lintel=terra, muntins=(0, 1))
        dress_band(p, terra, 0.0, 0.035, out=0.020, bevel=False)
        # OPEN balcony (R18): slab + slender front handrail ONLY at y = FACE - 0.22 + open side returns!
        # Railing height 0.35 * 3.0 m = 1.05 m (R11)! NO solid overhead tabletop!
        balcony(p, terra, iron, -0.33, 0.17, depth=0.22, z=0.025, h=0.35, n=6)

    def shop(p, has_door):
        slab(p, brick)
        if has_door:
            # 2.16 m tall entrance door (0.72 * 3.0 m >= 2.1 m) + lantern + cut base plinth
            door(p, P, 0, 0.0, 0.32, 0.72, door_m)
            dress_band(p, terra, 0.0, 0.08, out=0.020, bevel=False)
            p.box((-0.26, FACE - 0.22, 0.76), (0.26, FACE + 0.01, 0.805), terra)
            p.box((-0.07, FACE - 0.032, 0.83), (0.07, FACE + 0.01, 0.91), iron, bevel=False)
            _lowpoly_text(p, "12", (0, FACE - 0.038, 0.87), 0.058, 0.008, P["white"], res=3)
            wall_lantern(p, P, 0.25, FACE, 0.62, iron)
        else:
            # Recessed clear storefront window (T31 builds shop interior counter & shelves)
            window(p, P, 0, 0.14, 0.76, 0.54, glass=P["glass"], muntins=(1, 0), sill=terra, frame=iron)
            dress_band(p, terra, 0.0, 0.08, out=0.020, bevel=False)
            framed_awning(p, awning_g, awning_c, iron, -0.46, 0.46, 0.74, drop=0.13, out=0.24, stripes=6)
            # Legible dark-backed storefront signboard above awning
            p.box((-0.44, FACE - 0.032, 0.79), (0.44, FACE + 0.01, 0.92), iron, bevel=False)
            p.box((-0.45, FACE - 0.04, 0.91), (0.45, FACE + 0.01, 0.935), terra, bevel=False)
            _lowpoly_text(p, "CORNER SHOP", (0, FACE - 0.038, 0.855), 0.058, 0.008, P["white"], res=3)

    def cornice(p):
        parapet(p, brick, terra, h=0.11, out=0.045)
        p.box((-0.52, FACE + 0.03, 1.135), (0.52, FACE + 0.085, 1.155), zinc, bevel=False)
        for i in range(8):
            x = -0.5 + (i + 0.5) / 8
            p.box((x - 0.032, FACE - 0.032, 0.90), (x + 0.032, FACE + 0.01, 0.945), terra, bevel=False)

    def landmark(p):  # classic NYC rooftop cedar water tower on structural steel dunnage frame
        # Flat steel dunnage beams & 4 braced legs seated firmly on flat roof (z = 1.0)
        for x in (-0.24, 0.24):
            p.box((x - 0.022, -0.28, 1.0), (x + 0.022, 0.28, 1.045), iron, bevel=False)
        for y in (-0.24, 0.24):
            p.box((-0.28, y - 0.022, 1.0), (0.28, y + 0.022, 1.045), iron, bevel=False)
        legs = [(-0.20, -0.20), (0.20, -0.20), (0.20, 0.20), (-0.20, 0.20)]
        for lx, ly in legs:
            p.cyl((lx, ly, 1.04), 0.016, 0.40, iron, seg=8, bevel=False)
        # Diagonal X-bracing struts between legs on front & back
        for sy in (-0.20, 0.20):
            p.prism([(-0.19, 1.07), (-0.17, 1.07), (0.19, 1.40), (0.17, 1.40)], sy - 0.007, sy + 0.007, iron, bevel=False)
            p.prism([(0.17, 1.07), (0.19, 1.07), (-0.17, 1.40), (-0.19, 1.40)], sy - 0.007, sy + 0.007, iron, bevel=False)
        # Timber chime platform & vertical cedar-stave barrel tank
        p.box((-0.30, -0.30, 1.42), (0.30, 0.30, 1.465), cedar, bevel=False)
        p.cyl((0, 0, 1.465), 0.28, 0.54, cedar, seg=16)
        # 5 rusty steel tension hoops (closer spaced near bottom) with tension turnbuckle lugs
        for hz in (1.50, 1.58, 1.68, 1.80, 1.94):
            p.cyl((0, 0, hz), 0.289, 0.016, hoops, seg=16, bevel=False)
            p.box((-0.022, -0.308, hz - 0.006), (0.022, -0.282, hz + 0.022), hoops, bevel=False)
        # Central insulated wooden frost-box riser pipe from roof to tank bottom
        p.cyl((0, 0, 1.0), 0.068, 0.44, cedar, seg=8, bevel=False)
        for rz in (1.12, 1.28):
            p.cyl((0, 0, rz), 0.074, 0.016, hoops, seg=8, bevel=False)
        # Vertical steel access ladder on -X side from roof to tank rim
        for ly in (-0.045, 0.045):
            p.box((-0.326, ly - 0.005, 1.0), (-0.314, ly + 0.005, 2.02), iron, bevel=False)
        for k in range(7):
            lz = 1.08 + k * 0.138
            p.box((-0.324, -0.045, lz - 0.004), (-0.316, 0.045, lz + 0.004), iron, bevel=False)
        # Conical dark zinc/slate tank roof with finial
        p.cyl((0, 0, 2.005), 0.33, 0.24, zinc, seg=16, r2=0.0, bevel=False)
        p.cyl((0, 0, 2.24), 0.008, 0.08, iron, seg=6, r2=0.002, bevel=False)

    def bay(p):
        slab(p, brick)
        bay_window(p, P, brick, terra, w=0.78, depth=0.28, sash_m=P["white"])
        dress_band(p, terra, 0.0, 0.035, out=0.020, bevel=False)

    def escape(p):
        slab(p, brick)
        window(p, P, -0.16, 0.10, 0.24, 0.64, sill=terra, lintel=terra, muntins=(1, 2))
        window_backing(p, -0.16, 0.10, 0.24, 0.64, kind="rect", style="blinds", blind_idx=0)
        window(p, P, 0.24, 0.34, 0.16, 0.32, sill=terra, lintel=terra, muntins=(0, 1))
        dress_band(p, terra, 0.0, 0.035, out=0.020, bevel=False)
        # Rebuilt open lattice fire escape with 1.05 m (0.35) railings, open treads & drop ladder
        fire_escape(p, iron, h_rail=0.35)

    def attic(p):
        slab(p, brick)
        for x in (-0.22, 0.22):
            window(p, P, x, 0.28, 0.19, 0.38, kind="arch", sill=terra, keystone=terra, muntins=(0, 1))
        dress_band(p, terra, 0.0, 0.035, out=0.020, bevel=False)

    return dict(walls=brick, roof_mat=terra, wall_alt=bay, feature=escape, attic=attic, wall=wall,
                ground=lambda p: shop(p, False), entrance=lambda p: shop(p, True), cornice=cornice,
                landmark=landmark, corner=lambda p: column(p, brick, r=0.06, quoins=terra, bevel=False),
                roof=lambda p: flat_roof(p, P["tar"]))


def town_hall(P):
    marble = mat("Marble White", (0.66, 0.64, 0.60), ashlar=((0.52, 0.50, 0.46), 4.0), weathering=0.34)
    trim = mat("Town Hall Trim", (0.68, 0.66, 0.61), rough=0.72, archetype="ashlar", weathering=0.26)
    bronze = mat("Town Hall Bronze", (0.14, 0.13, 0.12), rough=0.40, metal=0.72, archetype="brushed_metal")
    slate = mat("Roof Slate", (0.16, 0.175, 0.20), rough=0.76, archetype="shingles", weathering=0.36)
    spire_m = mat("Spire Copper Zinc", (0.19, 0.28, 0.25), rough=0.44, metal=0.72, archetype="standing_seam", weathering=0.40)
    clock_face = mat("Clock Dial Ivory", (0.72, 0.70, 0.64), rough=0.45, coat=0.55, emit=0.0, archetype="stucco")
    navy = mat("Flag Navy", (0.09, 0.14, 0.32), rough=0.88, sheen=0.35)
    crimson = mat("Flag Crimson", (0.34, 0.06, 0.055), rough=0.88, sheen=0.35)

    def _rusticate(p):
        # 4 ashlar rustication courses cut cleanly around every registered arched window & door opening (R9!)
        for i in range(4):
            dress_band(p, marble, i * 0.25 + 0.010, i * 0.25 + 0.240, out=0.022, bevel=True)

    def wall(p):
        slab(p, marble)
        # Crisp painted classical ivory sash & muntins + visible half-drawn blinds & reflective depth
        window(p, P, 0, 0.18, 0.30, 0.56, pediment=trim, sill=trim, muntins=(1, 2), frame=P["white"])
        window_backing(p, 0, 0.18, 0.30, 0.56, kind="rect", style="blinds_half", blind_idx=0)
        dress_band(p, trim, 0.0, 0.032, out=0.020)

    def ground(p):
        slab(p, marble)
        window(p, P, 0, 0.24, 0.32, 0.52, kind="arch", keystone=trim, sill=trim, muntins=(1, 2), frame=P["white"])
        # Classical arch springline transom bar & radial fanlight muntins so arched glazing reads crisply
        z_sp = 0.24 + 0.52 - 0.16
        p.box((-0.16, FACE + REVEAL - 0.018, z_sp - 0.008), (0.16, FACE + REVEAL + 0.008, z_sp + 0.008),
              P["white"], bevel=False)
        for ang in (math.pi / 3, 2 * math.pi / 3):
            ca, sa = math.cos(ang), math.sin(ang)
            r_in, r_out = 0.02, 0.155
            tx, tz = -sa * 0.006, ca * 0.006
            pts = [
                (ca * r_in - tx, z_sp + sa * r_in - tz),
                (ca * r_out - tx, z_sp + sa * r_out - tz),
                (ca * r_out + tx, z_sp + sa * r_out + tz),
                (ca * r_in + tx, z_sp + sa * r_in + tz),
            ]
            p.prism(pts, FACE + REVEAL - 0.014, FACE + REVEAL + 0.006, P["white"], bevel=False)
        window_backing(p, 0, 0.24, 0.32, 0.52, kind="arch", style="blinds_half", blind_idx=0)
        _rusticate(p)

    def entrance(p):
        # Do NOT call ground(p) here — avoids overlapping window & door!
        slab(p, marble)
        door(p, P, 0, 0.10, 0.38, 0.64, P["wood"], double=True, kind="arch")
        p.ring(shape("arch", 0, 0.10, 0.48, 0.72), shape("arch", 0, 0.10, 0.38, 0.64), FACE - 0.055, FACE + 0.015, trim)
        _rusticate(p)
        for i in range(3):
            p.box((-0.48, FACE - 0.36 + i * 0.10, 0.0), (0.48, FACE + 0.01, 0.034 * (i + 1)), marble)
        # Carved stone "CITY HALL" entablature completely unobstructed by flags (R19!)
        p.box((-0.51, FACE - 0.055, 0.85), (0.51, FACE + 0.01, 0.97), trim)
        p.box((-0.52, FACE - 0.070, 0.955), (0.52, FACE + 0.01, 0.985), trim)
        p.text("CITY HALL", (0, FACE - 0.062, 0.905), 0.072, 0.008, bronze)
        # Ground-mounted civic flagpoles flanking the outer edge of the steps, fluttering outward clear of text
        for sx, col, dx in ((-0.46, navy, -1.0), (0.46, crimson, 1.0)):
            p.box((sx - 0.04, FACE - 0.36, 0.0), (sx + 0.04, FACE - 0.28, 0.10), trim)
            flag(p, P, (sx, FACE - 0.32, 0.10), 0.72, col, dir_x=dx, length=0.20, drop=0.11)

    def cornice(p):
        p.box((-0.52, FACE - 0.04, 0.88), (0.52, FACE + 0.02, 0.98), trim)
        p.box((-0.53, FACE - 0.08, 0.98), (0.53, FACE + 0.06, 1.02), trim)
        p.box((-0.52, FACE - 0.04, 1.02), (0.52, FACE + 0.02, 1.045), marble, bevel=False)
        for i in range(8):
            x = -0.5 + (i + 0.5) / 8
            p.cyl((x, FACE - 0.01, 1.045), 0.018, 0.11, trim, seg=8, r2=0.012, bevel=False)
        p.box((-0.53, FACE - 0.04, 1.155), (0.53, FACE + 0.02, 1.185), trim)

    def landmark(p):  # detailed civic clock tower with hour markers, crystal glass, louvered belfry & ribbed spire
        p.box((-0.29, -0.29, 1.0), (0.29, 0.29, 1.92), marble, bevel=False)
        for z in (1.0, 1.44):
            p.box((-0.32, -0.32, z), (0.32, 0.32, z + 0.05), trim)
        # Corner tower pilasters
        for sx in (-0.28, 0.28):
            for sy in (-0.28, 0.28):
                p.box((sx - 0.025, sy - 0.025, 1.05), (sx + 0.025, sy + 0.025, 1.92), trim)
        # 4 detailed clock faces (bezel, 12 hour markers, tapered hands, protective glass crystal)
        for nx, ny in ((0, -1), (1, 0), (0, 1), (-1, 0)):
            axis = "Y" if nx == 0 else "X"
            sign = float(ny if axis == "Y" else nx)
            clock_dial(p, P, nx * 0.29, ny * 0.29, 1.68, 0.165, axis=axis, sign=sign,
                       rim_m=P["gold"], face_m=clock_face, hand_m=bronze)
        # Belfry stage: moulded deck, corner piers, dark louvered acoustic openings
        p.box((-0.32, -0.32, 1.92), (0.32, 0.32, 1.98), trim)
        for sx in (-0.22, 0.22):
            for sy in (-0.22, 0.22):
                p.box((sx - 0.032, sy - 0.032, 1.98), (sx + 0.032, sy + 0.032, 2.26), trim)
        p.box((-0.19, -0.19, 1.98), (0.19, 0.19, 2.24), interior_palette()["slab_dark"], bevel=False)
        for k in range(5):
            lz = 2.02 + k * 0.042
            p.box((-0.20, -0.21, lz), (0.20, 0.21, lz + 0.012), bronze, bevel=False)
            p.box((-0.21, -0.20, lz), (0.21, 0.20, lz + 0.012), bronze, bevel=False)
        p.box((-0.28, -0.28, 2.26), (0.28, 0.28, 2.31), trim)
        # Ribbed weathered copper/zinc spire + bronze finial
        p.cyl((0, 0, 2.31), 0.32, 0.58, spire_m, seg=8, r2=0.0, rot=math.pi / 8)
        for i in range(8):
            a = i * math.pi / 4 + math.pi / 8
            ca, sa = math.cos(a), math.sin(a)
            tx, ty = -sa * 0.008, ca * 0.008
            p.quad([
                (0.32 * ca - tx, 0.32 * sa - ty, 2.31),
                (0.32 * ca + tx, 0.32 * sa + ty, 2.31),
                (0.01 * ca + tx, 0.01 * sa + ty, 2.89),
                (0.01 * ca - tx, 0.01 * sa - ty, 2.89),
            ], bronze)
        p.cyl((0, 0, 2.88), 0.010, 0.14, P["gold"], seg=8, r2=0.002)

    def colonnade(p):
        wall(p)
        for x in (-0.36, 0.36):
            fluted_column(p, trim, P["white"], trim, x, FACE - 0.24, 0.0, 0.95, r=0.046)
        p.box((-0.5, FACE - 0.32, 0.95), (0.5, FACE + 0.01, 1.0), trim)

    def balconette(p):
        slab(p, marble)
        door(p, P, 0, 0.06, 0.32, 0.64, P["glass"], double=True)
        # Horizontal French-door sash muntins + visible cream curtains behind glass
        for mz in (0.31, 0.51):
            p.box((-0.16, FACE + REVEAL - 0.016, mz - 0.007), (0.16, FACE + REVEAL + 0.008, mz + 0.007),
                  P["white"], bevel=False)
        window_backing(p, 0, 0.15, 0.30, 0.54, kind="rect", style="curtains", curtain_idx=0)
        dress_band(p, trim, 0.0, 0.032, out=0.020)
        # 1.05 m railing (0.25 * 4.2 m)
        balcony(p, trim, bronze, -0.32, 0.32, depth=0.15, z=0.025, h=0.25, n=6)
        pilaster(p, -0.39, trim, w=0.03, cap=trim)
        pilaster(p, 0.39, trim, w=0.03, cap=trim)

    def corner_urn(p):
        urn(p, P, (-0.46, -0.46, 1.185), trim)

    return dict(walls=marble, roof_mat=slate, wall_alt=balconette, feature=colonnade, roof_corner=corner_urn,
                wall=wall, ground=ground, entrance=entrance, cornice=cornice, landmark=landmark,
                corner=lambda p: column(p, marble, r=0.06, cap=trim),
                roof=lambda p: flat_roof(p, slate))


def cinema(P):
    # Authentic 1930s Art Deco palette: aged buff terracotta tiles, deep charcoal-burgundy glaze, patinated bronze
    terra_buff = mat("Deco Cream", (0.64, 0.58, 0.47), ashlar=((0.50, 0.45, 0.36), 4.0), weathering=0.32)
    terra_dark = mat("Deco Plum", (0.16, 0.095, 0.11), ashlar=((0.10, 0.06, 0.07), 4.0), weathering=0.28)
    teal_glaze = mat("Deco Teal Glaze", (0.09, 0.20, 0.21), rough=0.30, coat=0.45, archetype="ashlar")
    bronze = mat("Deco Patinated Bronze", (0.36, 0.27, 0.16), rough=0.40, metal=0.85, archetype="brushed_metal", weathering=0.35)
    opal = mat("Marquee Opal Glass", (0.76, 0.74, 0.68), rough=0.28, coat=0.35, emit=0.35, archetype="sign")
    letter_dark = mat("Marquee Letters", (0.055, 0.055, 0.060), rough=0.52, archetype="painted_metal")
    terrazzo = mat("Lobby Terrazzo", (0.18, 0.16, 0.15), rough=0.35, coat=0.25, archetype="ashlar")
    # Unlit vintage multi-tone poster art materials behind glass cases (no glowing neon rectangles!)
    p_art = [
        (mat("Poster Art Rust", (0.38, 0.13, 0.09), rough=0.65, emit=0.0),
         mat("Poster Art Cream", (0.66, 0.58, 0.44), rough=0.65, emit=0.0)),
        (mat("Poster Art Teal", (0.10, 0.24, 0.28), rough=0.65, emit=0.0),
         mat("Poster Art Ochre", (0.58, 0.44, 0.18), rough=0.65, emit=0.0)),
    ]

    def _marquee(p, show_text=False):
        # Cantilevered 1930s Art Deco marquee with opal attraction board, letter tracks, coffered soffit & steel tie-rods
        my0, my1 = FACE - 0.44, FACE + 0.01
        mz0, mz1 = 0.64, 0.85
        p.box((-0.52, my0 + 0.015, mz0 + 0.025), (0.52, my1, mz1 - 0.025), terra_dark)
        # Backlit white opal-glass attraction panel on front face with 3 dark aluminum letter tracks
        p.box((-0.50, my0, mz0 + 0.032), (0.50, my0 + 0.018, mz1 - 0.032), opal, bevel=False)
        for tz in (mz0 + 0.068, mz0 + 0.105, mz0 + 0.142):
            p.box((-0.50, my0 - 0.004, tz - 0.003), (0.50, my0 + 0.002, tz + 0.003), letter_dark, bevel=False)
        # Stepped patinated bronze upper & lower marquee cornices
        p.box((-0.53, my0 - 0.018, mz1 - 0.028), (0.53, my1, mz1 + 0.012), bronze)
        p.box((-0.53, my0 - 0.018, mz0 - 0.012), (0.53, my1, mz0 + 0.028), bronze)
        # Coffered underside soffit ribs
        for sx in (-0.36, -0.12, 0.12, 0.36):
            p.box((sx - 0.012, my0 + 0.02, mz0 - 0.016), (sx + 0.012, FACE, mz0), bronze, bevel=False)
        # Diagonal steel tie-rods anchored into wall escutcheons above the marquee
        for sx in (-0.42, 0.42):
            rod = [(my0 + 0.04, mz1 + 0.01), (my0 + 0.056, mz1 + 0.01),
                   (FACE - 0.01, 0.96), (FACE - 0.026, 0.96)]
            front = [p.bm.verts.new((sx - 0.006, yy, zz)) for yy, zz in rod]
            back = [p.bm.verts.new((sx + 0.006, yy, zz)) for yy, zz in rod]
            faces = [p.bm.faces.new(front), p.bm.faces.new(back[::-1])]
            for k in range(4):
                j = (k + 1) % 4
                faces.append(p.bm.faces.new((front[k], back[k], back[j], front[j])))
            bmesh.ops.recalc_face_normals(p.bm, faces=faces)
            p._finish(front + back, bronze, False)
            p.box((sx - 0.025, FACE - 0.028, 0.94), (sx + 0.025, FACE + 0.01, 0.985), bronze)
        if show_text:
            p.text("NOW SHOWING", (0, my0 - 0.008, 0.745), 0.062, 0.006, letter_dark)

    def wall(p):
        slab(p, terra_buff)
        for x in (-0.34, 0.34):
            p.box((x - 0.032, FACE - 0.032, 0.0), (x + 0.032, FACE + 0.02, 1.0), terra_dark)
            p.box((x - 0.010, FACE - 0.040, 0.0), (x + 0.010, FACE - 0.026, 1.0), bronze, bevel=False)
        window(p, P, 0, 0.24, 0.30, 0.48, frame=bronze, muntins=(1, 2), sill=bronze, lintel=bronze)
        window_backing(p, 0, 0.24, 0.30, 0.48, kind="rect", style="blinds", blind_idx=0)
        # Subtle patinated bronze Art Deco chevron relief above window
        for i in range(2):
            z = 0.80 + i * 0.055
            p.prism([(-0.16 + i * 0.03, z), (0, z + 0.045), (0.16 - i * 0.03, z), (0, z + 0.022)],
                    FACE - 0.022, FACE + 0.01, bronze)
        dress_band(p, terra_dark, 0.0, 0.05, out=0.018)

    def front(p, has_door):
        slab(p, terra_dark)
        if has_door:
            # Twin recessed bronze-and-glass lobby entry doors flanking a central octagonal glazed box office!
            # Doors: 0.56 * 4.2 = 2.35 m >= 2.1 m
            for sx in (-0.31, 0.31):
                door(p, P, sx, 0.0, 0.24, 0.56, P["glass"], double=False)
            dress_band(p, terrazzo, 0.0, 0.06, out=0.020)
            # Centered octagonal glazed-and-bronze Art Deco ticket booth (replaces glowing candle cylinder!)
            by = FACE - 0.14
            p.cyl((0.0, by, 0.0), 0.125, 0.24, terrazzo, seg=8, rot=math.pi / 8)
            p.cyl((0.0, by, 0.235), 0.134, 0.022, bronze, seg=8, rot=math.pi / 8)
            p.cyl((0.0, by, 0.257), 0.115, 0.26, P["glass"], seg=8, rot=math.pi / 8)
            for i in range(8):
                a = math.pi / 8 + i * math.pi / 4
                p.cyl((0.118 * math.cos(a), by + 0.118 * math.sin(a), 0.255), 0.007, 0.265, bronze, seg=6, bevel=False)
            p.cyl((0.0, by, 0.515), 0.136, 0.038, bronze, seg=8, rot=math.pi / 8)
            p.cyl((0.0, by, 0.553), 0.11, 0.045, teal_glaze, seg=8, r2=0.05, rot=math.pi / 8)
            p.text("TICKETS", (0, by - 0.132, 0.534), 0.030, 0.005, terra_buff)
        else:
            dress_band(p, terrazzo, 0.0, 0.06, out=0.020)
            # Twin recessed bronze-framed glass-fronted movie poster display cases with multi-tone artwork
            for i, x in enumerate((-0.24, 0.24)):
                bg_m, fg_m = p_art[i % len(p_art)]
                p.box((x - 0.155, FACE - 0.042, 0.12), (x + 0.155, FACE + 0.01, 0.58), bronze)
                p.box((x - 0.13, FACE - 0.035, 0.145), (x + 0.13, FACE - 0.015, 0.555), bg_m, bevel=False)
                # Graphic layout bands inside poster (horizon/title/illustration motif)
                p.box((x - 0.11, FACE - 0.038, 0.44), (x + 0.11, FACE - 0.032, 0.53), fg_m, bevel=False)
                p.box((x - 0.09, FACE - 0.038, 0.23), (x + 0.09, FACE - 0.032, 0.40), teal_glaze if i == 0 else terra_dark, bevel=False)
                p.box((x - 0.11, FACE - 0.038, 0.165), (x + 0.11, FACE - 0.032, 0.205), fg_m, bevel=False)
                # Protective glass front sheet over poster case
                p.quad([(x - 0.135, FACE - 0.044, 0.145), (x + 0.135, FACE - 0.044, 0.145),
                        (x + 0.135, FACE - 0.044, 0.555), (x - 0.135, FACE - 0.044, 0.555)], P["glass"])
        _marquee(p, show_text=has_door)

    def cornice(p):
        # Continuous Art Deco fluted & stepped-in-profile terracotta parapet with bronze coping
        # (full [-0.52, 0.52] bay width so adjacent bays form a sleek continuous roofline — no castle merlons!)
        # Lower dark terracotta frieze band with glazed-teal Art Deco speed-line inlay
        p.box((-0.52, FACE - 0.025, 0.91), (0.52, FACE + 0.04, 0.965), terra_dark, bevel=False)
        p.box((-0.52, FACE - 0.032, 0.930), (0.52, FACE - 0.022, 0.946), teal_glaze, bevel=False)
        # Projecting stepped bronze cornice ledge (stays clear behind blade sign y_root = FACE - 0.07)
        p.box((-0.53, FACE - 0.055, 0.965), (0.53, FACE + 0.055, 1.005), bronze)
        # Continuous buff terracotta parapet wall with stepped-back plinth & vertical Art Deco fluting
        p.box((-0.52, FACE - 0.028, 1.005), (0.52, FACE + 0.075, 1.032), terra_buff, bevel=False)
        p.box((-0.52, FACE - 0.008, 1.032), (0.52, FACE + 0.075, 1.168), terra_buff, bevel=False)
        # Continuous recessed dark terracotta shadow channel overlaid with crisp vertical Art Deco flutes
        p.box((-0.52, FACE - 0.014, 1.046), (0.52, FACE - 0.004, 1.152), terra_dark, bevel=False)
        for i in range(9):
            fx = -0.44 + i * 0.11
            is_pil = abs(abs(fx) - 0.33) < 0.02
            fw = 0.026 if is_pil else 0.015
            fy = FACE - (0.026 if is_pil else 0.020)
            p.box((fx - fw, fy, 1.036), (fx + fw, FACE - 0.004, 1.164),
                  bronze if is_pil else terra_buff, bevel=False)
            if is_pil:
                p.box((fx - 0.010, fy - 0.006, 1.055), (fx + 0.010, fy + 0.002, 1.145), teal_glaze, bevel=False)
        # Continuous overhanging stepped Art Deco bronze coping cap + recessed crown & roof flashing
        p.box((-0.53, FACE - 0.036, 1.168), (0.53, FACE + 0.090, 1.202), bronze)
        p.box((-0.52, FACE - 0.014, 1.202), (0.52, FACE + 0.082, 1.224), terra_buff, bevel=False)
        p.box((-0.52, FACE + 0.072, 1.00), (0.52, FACE + 0.086, 1.168), terra_dark, bevel=False)

    def landmark(p):
        # Realistic flat-roof auditorium HVAC / projection-booth penthouse (NO isolated roof blade sign, NO cartoon star!)
        p.box((-0.36, -0.28, 1.0), (0.36, 0.28, 1.32), terra_buff)
        p.box((-0.38, -0.30, 1.32), (0.38, 0.30, 1.36), bronze)
        for i in range(4):
            lz = 1.08 + i * 0.05
            p.box((-0.24, -0.29, lz), (0.24, -0.275, lz + 0.018), letter_dark, bevel=False)
        p.box((-0.26, 0.02, 1.36), (0.26, 0.24, 1.48), letter_dark)

    def blade(p):
        # Refined shallow fluted Art Deco side pilaster (replaces giant protruding white domino!) + clear lancet windows
        slab(p, terra_buff)
        p.box((-0.055, FACE - 0.065, 0.0), (0.055, FACE + 0.015, 1.0), terra_dark)
        p.box((-0.020, FACE - 0.075, 0.0), (0.020, FACE - 0.055, 1.0), bronze)
        for z in (0.18, 0.48, 0.78):
            p.box((-0.065, FACE - 0.072, z), (0.065, FACE - 0.048, z + 0.05), teal_glaze)
        for x in (-0.30, 0.30):
            window(p, P, x, 0.20, 0.14, 0.58, frame=bronze, muntins=(0, 3), sill=bronze, glass=P["glass"])
            window_backing(p, x, 0.20, 0.14, 0.58, kind="rect", style="blinds_half", blind_idx=0)
        dress_band(p, terra_dark, 0.0, 0.05, out=0.018)

    def front_blade_feature(p):
        # Upper front center facade above the marquee: Art Deco relief backdrop + CANTILEVERED vertical "BIJOU" blade sign!
        slab(p, terra_buff)
        p.box((-0.42, FACE - 0.025, 0.0), (0.42, FACE + 0.015, 1.0), terra_dark)
        # Subtle patinated bronze & glazed-teal vertical fluted backdrop ribs
        for sx in (-0.36, -0.24, 0.24, 0.36):
            p.box((sx - 0.022, FACE - 0.042, 0.04), (sx + 0.022, FACE + 0.01, 0.96), bronze)
        for sx in (-0.30, 0.30):
            p.box((sx - 0.018, FACE - 0.036, 0.06), (sx + 0.018, FACE + 0.01, 0.94), teal_glaze)
        # Steel mounting strut brackets anchoring the cantilevered blade sign to the front center facade
        for sz in (0.20, 0.54, 0.86):
            p.box((-0.075, FACE - 0.09, sz - 0.022), (0.075, FACE + 0.01, sz + 0.022), letter_dark)
            p.box((-0.095, FACE - 0.03, sz - 0.035), (0.095, FACE + 0.01, sz + 0.035), bronze)
        # Cantilevered vertical Art Deco "BIJOU" blade sign cabinet protruding forward above the marquee
        y_tip, y_root = FACE - 0.56, FACE - 0.07
        z_bot, z_top = 0.08, 1.08
        p.box((-0.062, y_tip, z_bot), (0.062, y_root, z_top), terra_dark)
        p.box((-0.072, y_tip - 0.018, z_bot - 0.015), (0.072, y_root + 0.01, z_bot + 0.03), bronze)
        p.box((-0.072, y_tip - 0.018, z_top - 0.03), (0.072, y_root + 0.01, z_top + 0.025), bronze)
        # Stepped Art Deco bronze finial cresting atop blade sign (NO cartoon star!)
        p.box((-0.048, y_tip + 0.06, z_top + 0.025), (0.048, y_root - 0.04, z_top + 0.085), teal_glaze)
        p.box((-0.024, y_tip + 0.14, z_top + 0.085), (0.024, y_root - 0.10, z_top + 0.155), bronze)
        # Front edge fluted bronze channel trim
        p.box((-0.032, y_tip - 0.022, z_bot + 0.03), (0.032, y_tip + 0.005, z_top - 0.03), bronze)
        # Vertical "BIJOU" opal-faced channel letters on both sides of the cantilevered blade
        ym = 0.5 * (y_tip + y_root)
        for i, ch in enumerate("BIJOU"):
            z = 0.94 - i * 0.185
            p.text(ch, (-0.068, ym, z), 0.155, 0.014, opal, facing="-X")
            p.text(ch, (0.068, ym, z), 0.155, 0.014, opal, facing="+X")

    return dict(walls=terra_buff, wall_alt=blade, feature=front_blade_feature, wall=wall,
                ground=lambda p: front(p, False), entrance=lambda p: front(p, True), cornice=cornice,
                landmark=landmark, corner=lambda p: column(p, terra_dark, r=0.05, cap=bronze),
                roof=lambda p: flat_roof(p, P["tar"]))


def school(P):
    brick = mat("Schoolhouse Brick", (0.30, 0.13, 0.08), brick=((0.50, 0.47, 0.42), 6.0), weathering=0.40)
    limestone = mat("School Limestone", (0.62, 0.58, 0.50), rough=0.76, archetype="ashlar", weathering=0.32)
    concrete = mat("Base Concrete", (0.45, 0.44, 0.41), rough=0.84, archetype="concrete", weathering=0.36)
    roof_metal = mat("School Standing Seam", (0.14, 0.16, 0.18), rough=0.40, metal=0.74, archetype="standing_seam", weathering=0.34)
    cupola_copper = mat("Cupola Green", (0.17, 0.27, 0.22), rough=0.46, metal=0.66, archetype="standing_seam", weathering=0.42)
    gutter_m = mat("School Gutter Metal", (0.16, 0.17, 0.19), rough=0.44, metal=0.76, archetype="painted_metal")
    door_blue = mat("School Door Blue", (0.11, 0.20, 0.36), rough=0.46, archetype="wood")
    clock_face = mat("Clock Dial Ivory", (0.72, 0.70, 0.64), rough=0.45, coat=0.55, emit=0.0, archetype="stucco")
    flag_navy = mat("Flag Navy", (0.09, 0.14, 0.32), rough=0.88, sheen=0.35)

    def wall(p):
        slab(p, brick)
        window(p, P, 0, 0.22, 0.72, 0.52, muntins=(3, 1), sill=limestone, lintel=limestone)
        dress_band(p, limestone, 0.0, 0.04, out=0.022)

    def ground(p):
        slab(p, brick)
        window(p, P, 0, 0.26, 0.72, 0.50, muntins=(3, 1), sill=limestone, lintel=limestone)
        dress_band(p, concrete, 0.0, 0.14, out=0.022)

    def entrance(p):
        slab(p, brick)
        # Double doors: 0.60 * 3.7 = 2.22 m >= 2.1 m
        door(p, P, 0, 0.0, 0.42, 0.60, door_blue, double=True)
        # Concrete foundation base cut cleanly around entrance door (R9!)
        dress_band(p, concrete, 0.0, 0.14, out=0.022)
        # Substantial brick-pier & steel-fascia entry canopy (replaces spindly thin rods!)
        p.box((-0.39, FACE - 0.36, 0.64), (0.39, FACE + 0.01, 0.715), limestone)
        p.box((-0.405, FACE - 0.375, 0.695), (0.405, FACE + 0.01, 0.728), gutter_m)
        for x in (-0.33, 0.33):
            p.box((x - 0.048, FACE - 0.34, 0.0), (x + 0.048, FACE - 0.244, 0.14), limestone)   # stone plinth
            p.box((x - 0.040, FACE - 0.332, 0.14), (x + 0.040, FACE - 0.252, 0.60), brick)     # brick pier
            p.box((x - 0.050, FACE - 0.342, 0.60), (x + 0.050, FACE - 0.242, 0.64), limestone) # stone cap
        p.text("SCHOOL", (0, FACE - 0.368, 0.668), 0.056, 0.008, brick)
        # Detailed entrance clock with hour markers, tapered hands & glass crystal (NO blank white circle!)
        clock_dial(p, P, 0.0, FACE - 0.018, 0.855, 0.105, axis="Y", sign=-1.0,
                   rim_m=limestone, face_m=clock_face, hand_m=P["charcoal"])

    def cornice(p):
        # Ends cleanly at z = 1.01 so gd_building._cornice_profile generates full eaves overhangs, fascia & gutters!
        # First material = limestone (Trim/Fascia/Soffit), second material = gutter_m (Gutter)!
        p.box((-0.52, FACE - 0.035, 0.89), (0.52, FACE + 0.02, 0.96), limestone)
        p.box((-0.53, FACE - 0.075, 0.96), (0.53, FACE + 0.05, 1.01), limestone)
        dentils(p, gutter_m, 0.955, n=8, out=0.05)

    def corner(p):
        column(p, brick, r=0.06, quoins=limestone)
        # Vertical metal downspout pipe along exterior corner
        p.cyl((-0.545, -0.545, 0.0), 0.014, 1.0, gutter_m, seg=8, bevel=False)
        for z in (0.25, 0.55, 0.85):
            p.box((-0.562, -0.562, z - 0.008), (-0.515, -0.515, z + 0.008), gutter_m, bevel=False)

    def landmark(p):  # bell cupola with dark copper roof + draped flagpole
        p.box((-0.26, -0.26, 1.0), (0.26, 0.26, 1.26), P["white"])
        p.box((-0.28, -0.28, 1.24), (0.28, 0.28, 1.28), limestone)
        for x in (-0.19, 0.19):
            for y in (-0.19, 0.19):
                p.box((x - 0.028, y - 0.028, 1.28), (x + 0.028, y + 0.028, 1.62), P["white"])
        # Dark bronze school bell + yoke beam
        p.box((-0.18, -0.015, 1.54), (0.18, 0.015, 1.57), P["charcoal"])
        p.cyl((0, 0, 1.38), 0.075, 0.15, P["gold"], seg=14, r2=0.032)
        p.box((-0.26, -0.26, 1.62), (0.26, 0.26, 1.67), P["white"])
        p.cyl((0, 0, 1.67), 0.34, 0.34, cupola_copper, seg=4, r2=0.0, rot=math.pi / 4)
        p.cyl((0, 0, 2.00), 0.008, 0.20, P["charcoal"], seg=6)
        p.box((-0.08, -0.005, 2.13), (0.08, 0.005, 2.145), P["charcoal"])
        flag(p, P, (0.45, 0.40, 1.0), 0.90, flag_navy, dir_x=1.0, length=0.24, drop=0.14)

    def paired(p):
        slab(p, brick)
        for x in (-0.20, 0.20):
            window(p, P, x, 0.22, 0.24, 0.52, muntins=(1, 2), sill=limestone, lintel=limestone)
        dress_band(p, limestone, 0.0, 0.04, out=0.022)
        p.box((-0.06, FACE - 0.02, 0.08), (0.06, FACE + 0.01, 0.16), concrete)

    def stair_tower(p):
        # CRITICAL R21 FIX: full-width `slab(p, brick)` seals the entire [-0.5, 0.5] cell so ZERO vertical gaps exist!
        slab(p, brick)
        dress_band(p, limestone, 0.0, 0.04, out=0.022)
        # Projecting brick stair-tower bay with recessed glazed stairwell window + limestone band trim
        p.box((-0.34, FACE - 0.12, 0.0), (-0.19, FACE + 0.01, 1.0), brick, bevel=False)
        p.box((0.19, FACE - 0.12, 0.0), (0.34, FACE + 0.01, 1.0), brick, bevel=False)
        p.box((-0.19, FACE - 0.12, 0.0), (0.19, FACE + 0.01, 0.07), brick, bevel=False)
        p.box((-0.19, FACE - 0.12, 0.95), (0.19, FACE + 0.01, 1.0), brick, bevel=False)
        # Limestone quoined belt courses on stair tower projection
        p.box((-0.355, FACE - 0.135, 0.0), (0.355, FACE + 0.01, 0.042), limestone)
        p.box((-0.21, FACE - 0.142, 0.045), (0.21, FACE - 0.10, 0.072), limestone)
        # Shaded stairwell interior wall + diagonal stair flight & landing behind transmissive glazing
        IP = interior_palette()
        p.box((-0.19, FACE - 0.075, 0.07), (0.19, FACE + 0.005, 0.95), IP["walls"][1], bevel=False)
        p.box((-0.18, FACE - 0.098, 0.48), (0.18, FACE - 0.075, 0.53), IP["shelf_wood"], bevel=False)
        p.prism([(-0.18, 0.10), (-0.12, 0.10), (0.18, 0.48), (0.18, 0.53)],
                FACE - 0.098, FACE - 0.078, IP["blinds"][0], bevel=False)
        p.quad([(-0.19, FACE - 0.110, 0.07), (0.19, FACE - 0.110, 0.07),
                (0.19, FACE - 0.110, 0.95), (-0.19, FACE - 0.110, 0.95)], P["glass"])
        for z in (0.07, 0.36, 0.66, 0.95):
            p.box((-0.20, FACE - 0.132, z - 0.012), (0.20, FACE - 0.095, z + 0.012), P["white"])
        for x in (-0.195, 0.0, 0.195):
            p.box((x - 0.012, FACE - 0.132, 0.07), (x + 0.012, FACE - 0.095, 0.95), P["white"])

    return dict(walls=brick, roof_mat=roof_metal, wall_alt=paired, feature=stair_tower, wall=wall, ground=ground,
                entrance=entrance, cornice=cornice, landmark=landmark, corner=corner,
                roof=lambda p: flat_roof(p, P["gravel"]))


# name, role, motif, builder, cell (width, floor height), size ranges, massing (setback, height noise), roof height,
# lot weight
TYPES = [
    dict(name="Brownstone", role="Housing for families", motif="stoops, quoins, bracketed cornice, bay windows",
         build=brownstone, cell=(3.0, 3.1), nx=(2, 3), ny=(3, 4), nz=(3, 5), setback=0.0, noise=0.0, weight=3,
         footprints=("rect", "L"), roofs=("flat",)),
    dict(name="Diner", role="Food and gathering", motif="stainless steel cladding, ribbon windows, truss roof sign",
         build=diner, cell=(3.2, 3.8), nx=(4, 5), ny=(3, 3), nz=(1, 1), setback=0.0, noise=0.0, weight=1,
         footprints=("rect",), roofs=("flat",)),
    dict(name="Bakery", role="Neighbourhood shop", motif="framed canvas awning, slate mansard with dormers, turret",
         build=bakery, cell=(3.0, 3.0), nx=(2, 3), ny=(3, 3), nz=(2, 3), setback=0.0, noise=0.0, weight=2,
         footprints=("rect", "L"), roofs=("hip",), pitch=1.6, rise=0.5),
    dict(name="Fire Station", role="Emergency services", motif="recessed engine bays, arched windows, hose tower",
         build=fire_station, cell=(4.2, 4.2), nx=(3, 3), ny=(4, 4), nz=(2, 3), setback=0.0, noise=0.0, weight=1,
         footprints=("rect", "L", "T"), roofs=("gable", "hip"), pitch=0.5, rise=1.0),
    dict(name="Library", role="Learning and culture", motif="fluted portico, rusticated base, ribbed copper dome",
         build=library, cell=(3.6, 4.4), nx=(5, 7), ny=(5, 6), nz=(2, 3), setback=0.25, noise=0.0, weight=1,
         footprints=("U", "T", "courtyard"), roofs=("flat", "hip"), pitch=0.3, rise=0.5, wing=(0, 1)),
    dict(name="Office Tower", role="Commerce and finance", motif="curtain wall, setbacks, penthouse spire",
         build=office_tower, cell=(3.2, 3.4), nx=(4, 6), ny=(4, 6), nz=(9, 15), setback=0.55, noise=0.15, weight=2, roof_z=1.06,
         footprints=("rect", "L", "T"), roofs=("flat",), wing=(2, 5)),
    dict(name="Apartments", role="Housing for renters", motif="open balconies, fire escape, corner shop, water tower",
         build=apartments, cell=(3.2, 3.0), nx=(4, 6), ny=(4, 6), nz=(5, 8), setback=0.15, noise=0.25, weight=3,
         footprints=("L", "U", "courtyard"), roofs=("flat",), wing=(0, 2), bevel_segments=1),
    dict(name="Town Hall", role="Local government", motif="symmetry, balustrade, flanking flags, clock tower",
         build=town_hall, cell=(3.6, 4.2), nx=(5, 7), ny=(4, 4), nz=(3, 4), setback=0.35, noise=0.0, weight=1,
         footprints=("U", "T"), roofs=("hip",), pitch=0.35, rise=0.9, wing=(1, 1)),
    dict(name="Cinema", role="Entertainment", motif="art deco terracotta, opal marquee, cantilevered blade sign",
         build=cinema, cell=(3.4, 4.2), nx=(4, 5), ny=(5, 5), nz=(2, 2), setback=0.0, noise=0.0, weight=1,
         footprints=("rect", "T"), roofs=("flat",)),
    dict(name="School", role="Education", motif="wide multi-pane windows, brick canopy, bell cupola, stair tower",
         build=school, cell=(3.6, 3.7), nx=(5, 7), ny=(4, 4), nz=(2, 3), setback=0.0, noise=0.0, weight=1,
         footprints=("L", "U", "T"), roofs=("gable", "hip"), pitch=0.45, rise=1.2, wing=(0, 1)),
]

SLOTS = ("ground", "garage", "entrance", "wall", "wall_alt", "feature", "attic", "corner", "cornice", "roof", "roof_corner",
         "landmark")
FALLBACK = {"garage": "ground", "wall_alt": "wall", "feature": "wall", "attic": "wall"}  # missing variants reuse the plain one


def build_modules(P, coll, types=None):
    """Create every type's module objects (city TYPES unless `types` is given, e.g. suburban or rural types).
    Returns {type name: {slot: object, "roof_mat", "gable_mat"}}."""
    out = {}
    for t in types or TYPES:
        fns = t["build"](P)
        mods = {}
        uv_sc = (t["cell"][0], t["cell"][0], t["cell"][1])
        bevel_segs = t.get("bevel_segments", 3)
        for slot in SLOTS:
            if slot in fns:
                p = Part(uv_scale=uv_sc, building_module=True)
                fns[slot](p)
                mods[slot] = p.obj(f"{t['name']} {slot.replace('_', ' ').title()}", coll, segments=bevel_segs)
            elif slot in FALLBACK:
                mods[slot] = mods[FALLBACK[slot]]
            else:  # nothing to place (e.g. no roof-corner ornament)
                mods[slot] = bpy.data.objects.new(f"{t['name']} {slot} (none)", bpy.data.meshes.new("empty"))
                coll.objects.link(mods[slot])
        mods["roof_mat"] = fns.get("roof_mat", P["tar"])
        # gable walls are built in building space (metres), so wall patterns are rescaled from unit cells
        mods["gable_mat"] = rescaled(fns["walls"], 1.0 / t["cell"][0])
        out[t["name"]] = mods
    return out
