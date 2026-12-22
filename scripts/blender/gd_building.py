"""Building Geometry Nodes: a gradient-descent grid decides where each designed module may appear.

The grid is scaffolding only. Each cell carries an occupancy value x in [0, 1], and a Repeat Zone runs projected
gradient descent on

    E(x) = a * sum (x - t)^2                follow the massing target t (setbacks plus seeded height noise)
         + s * sum_neighbours (x_i - x_j)^2  smooth, coherent volumes
         + g * sum x_i * (1 - x_below)       every mass wants support (overhangs cost energy)
         + b * sum x (1 - x)                 binarise (annealed in over the iterations)

The ground floor is pinned solid, and a second pass removes any cell with nothing under it, so buildings always stand
on their lot. The converged field never shows up as cubes. It only gates the modules:

    Ground    exposed front face, ground floor          Entrance  the same, centre bay only
    Wall      every other exposed face                  Corner    where two exposed faces meet (convex corner)
    Cornice   exposed face with open sky above          Roof      cap of every roof cell
    Landmark  roof of the centre column                 Clutter   random rooftop kit (AC units, vents, ...)

Pitched roofs (gable and hip) are built from the exact L-infinity (Chebyshev) straight-skeleton distance to the
designated exterior eave segments on each roof level, evaluated on a 5x5 diagonal-split cell mesh whose edges match
every ridge, hip, valley, and Roof Max Rise truncation line. Eave/rake overhangs, soffits, fascia, gutters, ridge/hip
caps, closed gable-end walls, ridge-seated landmarks, and metre-scale slope-aligned UVs are generated in modular
sub-node-groups so the tree stays compact and fast to construct.

Module conventions are in building_types.py. Buildings face -Y; the lot's front edge is at local y = 0.
"""

from collections import deque
import math
import random

import bpy

GROUP = "GD Building"
MODULE_SOCKETS = ("Ground", "Garage", "Entrance", "Wall", "Wall Alt", "Feature", "Attic", "Corner", "Cornice", "Roof", "Roof Corner",
                  "Landmark")
FOOTPRINTS = ("rect", "L", "U", "T", "courtyard")
ROOF_STYLES = ("flat", "gable", "hip")
FACES = ((0, -1), (1, 0), (0, 1), (-1, 0))  # rotation k * 90 deg turns a -Y facing module to face k


class Tree:
    """Tiny node-wiring helper: values become default_value, sockets become links."""

    def __init__(self, ng):
        self.ng, self.nodes, self.links = ng, ng.nodes, ng.links

    def set(self, sock, v):
        if isinstance(v, bpy.types.NodeSocket):
            self.links.new(v, sock)
        else:
            sock.default_value = v

    @staticmethod
    def _in_sock(n, k):
        if isinstance(k, str):
            for s in n.inputs:
                if s.name == k and s.enabled:
                    return s
        return n.inputs[k]

    @staticmethod
    def _out_sock(n, name=None):
        if name is not None:
            for s in n.outputs:
                if s.name == name and s.enabled:
                    return s
            return n.outputs[name]
        for s in n.outputs:
            if s.enabled:
                return s
        return n.outputs[0]

    def node(self, kind, ins=None, **props):
        n = self.nodes.new(kind)
        for k, v in props.items():
            setattr(n, k, v)
        for k, v in (ins or {}).items():
            self.set(self._in_sock(n, k), v)
        return n

    def math(self, op, a, b=0.0, c=0.0, clamp=False):
        return self.node("ShaderNodeMath", {0: a, 1: b, 2: c}, operation=op, use_clamp=clamp).outputs[0]

    def vmath(self, op, a, b=(0.0, 0.0, 0.0), scale=1.0):
        ins = {0: a}
        if op == "SCALE":
            ins[3] = scale
        elif op not in ("NORMALIZE", "LENGTH"):
            ins[1] = b
        n = self.node("ShaderNodeVectorMath", ins, operation=op)
        return n.outputs["Value"] if op in ("DOT_PRODUCT", "LENGTH", "DISTANCE") else n.outputs["Vector"]

    def add(self, a, b): return self.math("ADD", a, b)
    def sub(self, a, b): return self.math("SUBTRACT", a, b)
    def mul(self, a, b): return self.math("MULTIPLY", a, b)
    def div(self, a, b): return self.math("DIVIDE", a, b)
    def mn(self, a, b): return self.math("MINIMUM", a, b)
    def mx(self, a, b): return self.math("MAXIMUM", a, b)
    def abs(self, a): return self.math("ABSOLUTE", a)
    def lt(self, a, b): return self.math("LESS_THAN", a, b)
    def gt(self, a, b): return self.math("GREATER_THAN", a, b)
    def eq(self, a, b): return self.math("COMPARE", a, b, 0.25)
    def fma(self, a, b, c): return self.math("MULTIPLY_ADD", a, b, c)  # a*b + c
    def mix(self, m, yes, no): return self.fma(m, self.sub(yes, no), no)  # m ? yes : no, for m in {0, 1}
    def inv(self, a): return self.math("SUBTRACT", 1.0, a)
    def xyz(self, x=0.0, y=0.0, z=0.0): return self.node("ShaderNodeCombineXYZ", {"X": x, "Y": y, "Z": z}).outputs[0]

    def vmix(self, m, yes, no):
        ax, ay, az = self.sep(yes)
        bx, by, bz = self.sep(no)
        return self.xyz(self.mix(m, ax, bx), self.mix(m, ay, by), self.mix(m, az, bz))

    def sum(self, socks):
        acc = socks[0]
        for s in socks[1:]:
            acc = self.add(acc, s)
        return acc

    def join(self, geos):
        j = self.node("GeometryNodeJoinGeometry")
        for g_ in reversed(geos):
            self.links.new(g_, j.inputs[0])
        return j.outputs[0]

    def rand(self, seed, ident=None, kind="FLOAT", lo=0.0, hi=1.0):
        ins = {"Seed": seed}
        if ident is not None:
            ins["ID"] = ident
        if kind == "INT":
            ins.update(Min=lo, Max=hi)
        return self._out_sock(self.node("FunctionNodeRandomValue", ins, data_type=kind), "Value")

    def store(self, geo, name, value, kind="FLOAT", domain="POINT"):
        n = self.node("GeometryNodeStoreNamedAttribute", {"Geometry": geo, "Name": name, "Value": value},
                      data_type=kind, domain=domain)
        return self._out_sock(n)

    def attr(self, name, kind="FLOAT"):
        return self._out_sock(self.node("GeometryNodeInputNamedAttribute", {"Name": name}, data_type=kind), "Attribute")

    def sep(self, v):
        return self.node("ShaderNodeSeparateXYZ", {0: v}).outputs

    def pos(self):
        return self.node("GeometryNodeInputPosition").outputs[0]

    def field_on(self, value, domain="FACE", kind="FLOAT_VECTOR"):
        return self._out_sock(self.node("GeometryNodeFieldOnDomain", {"Value": value}, domain=domain, data_type=kind))

    def sample(self, geo, value, index, kind="FLOAT", domain="POINT"):
        n = self.node("GeometryNodeSampleIndex", {"Geometry": geo, "Value": value, "Index": index},
                      data_type=kind, domain=domain)
        return self._out_sock(n, "Value")

    def switch(self, index, values):
        n = self.node("GeometryNodeIndexSwitch", {"Index": index}, data_type="FLOAT")
        for _ in range(len(values) - 2):
            n.index_switch_items.new()
        for i, v in enumerate(values):
            self.set(n.inputs[i + 1], v)
        return n.outputs[0]

    def repeat(self, iterations, geo):
        rin, rout = self.node("GeometryNodeRepeatInput"), self.node("GeometryNodeRepeatOutput")
        rin.pair_with_output(rout)
        self.set(rin.inputs["Iterations"], iterations)
        self.set(rin.inputs["Geometry"], geo)
        return rin, rout

    def cap_split_s(self, pitch, max_rise):
        """Fractional coordinate s in (0, 0.5) matching any Roof Max Rise truncation line inside a unit cell."""
        cap_c = self.div(max_rise, self.mx(pitch, 1e-4))
        cap_f = self.sub(cap_c, self.math("FLOOR", cap_c))
        s_raw = self.abs(self.sub(0.5, cap_f))
        s_valid = self.mul(self.gt(s_raw, 0.015), self.lt(s_raw, 0.485))
        return self.mix(s_valid, s_raw, 0.25)

    def remap_5(self, v_coord, s_val):
        """Remap 5-point uniform coordinates {-0.5, -0.25, 0, +0.25, +0.5} -> {-0.5, -s_val, 0, +s_val, +0.5}."""
        av = self.abs(v_coord)
        is_mid = self.mul(self.gt(av, 0.1), self.lt(av, 0.4))
        sgn = self.mix(self.gt(v_coord, 0.0), 1.0, -1.0)
        return self.mix(is_mid, self.mul(sgn, s_val), v_coord)

    def rise_from_rd(self, rd_m, W, H, pitch, max_rise):
        """Convert Chebyshev eave distance (metres) to roof rise (metres), capped by Roof Max Rise."""
        d_cells = self.div(rd_m, self.mx(W, 1e-4))
        return self.mul(self.mn(self.mul(d_cells, pitch), max_rise), H)

    def apply_slope_uvs(self, geo):
        """Store metre-scale slope-aligned UVMap (U along eave/horizontal, V up slope/vertical) on CORNER domain."""
        nrm = self.field_on(self.node("GeometryNodeInputNormal").outputs["True Normal"], domain="FACE", kind="FLOAT_VECTOR")
        nx, ny, nz = self.sep(nrm)
        h2 = self.add(self.mul(nx, nx), self.mul(ny, ny))
        h = self.math("SQRT", self.mx(h2, 1e-12))
        sloped = self.gt(h, 1e-3)
        hs = self.mx(h, 1e-4)
        u_vec = self.vmix(sloped, self.xyz(self.div(self.mul(ny, -1.0), hs), self.div(nx, hs), 0.0), self.xyz(1.0, 0.0, 0.0))
        v_vec = self.vmix(sloped, self.xyz(self.div(self.mul(self.mul(nx, nz), -1.0), hs),
                                           self.div(self.mul(self.mul(ny, nz), -1.0), hs), h),
                          self.xyz(0.0, 1.0, 0.0))
        p = self.pos()
        uv = self.xyz(self.vmath("DOT_PRODUCT", p, u_vec), self.vmath("DOT_PRODUCT", p, v_vec), 0.0)
        return self.store(geo, "UVMap", uv, kind="FLOAT2", domain="CORNER")


def add_inputs(ng, specs):
    for name, kind, *rest in specs:
        s = ng.interface.new_socket(name, in_out="INPUT", socket_type=kind)
        if rest:
            s.default_value = rest[0]
        if len(rest) == 3:
            s.min_value, s.max_value = rest[1], rest[2]


def _fresh_group(name):
    ng = bpy.data.node_groups.get(name) or bpy.data.node_groups.new(name, "GeometryNodeTree")
    ng.nodes.clear()
    ng.interface.clear()
    return ng


def build_slope_uv_group():
    """Sub-group: store metre-scale slope-aligned UVMap (U along eave, V up slope) on CORNER domain."""
    ng = _fresh_group(f"{GROUP} Slope UVs")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    t = Tree(ng)
    gin = t.node("NodeGroupInput").outputs
    t.links.new(t.apply_slope_uvs(gin["Geometry"]), t.node("NodeGroupOutput").inputs["Geometry"])
    layout(ng)
    return ng


def build_roof_dist_group():
    """Sub-group: exact L-infinity (Chebyshev) distance in metres (`rd`) to same-level eave segments."""
    ng = _fresh_group(f"{GROUP} Roof Dist")
    ng.interface.new_socket("Geometry", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Eave Segs", in_out="INPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    t = Tree(ng)
    gin = t.node("NodeGroupInput").outputs
    eave_segs = gin["Eave Segs"]
    n_eaves = t.node("GeometryNodeAttributeDomainSize", {"Geometry": eave_segs}, component="MESH").outputs["Edge Count"]
    g0 = t.store(gin["Geometry"], "rd", 1e6)
    din, dout = t.repeat(n_eaves, g0)
    cur, it = din.outputs["Geometry"], din.outputs["Iteration"]
    ev = t.node("GeometryNodeInputMeshEdgeVertices")
    p1 = t.sample(eave_segs, ev.outputs["Position 1"], it, kind="FLOAT_VECTOR", domain="EDGE")
    p2 = t.sample(eave_segs, ev.outputs["Position 2"], it, kind="FLOAT_VECTOR", domain="EDGE")
    erz = t.sample(eave_segs, t.attr("rz"), it, kind="FLOAT", domain="EDGE")
    x1, y1, _ = t.sep(p1)
    x2, y2, _ = t.sep(p2)
    px, py, _ = t.sep(t.pos())
    dx = t.mx(t.mx(t.sub(t.mn(x1, x2), px), t.sub(px, t.mx(x1, x2))), 0.0)
    dy = t.mx(t.mx(t.sub(t.mn(y1, y2), py), t.sub(py, t.mx(y1, y2))), 0.0)
    d_m = t.mx(dx, dy)
    same_lvl = t.lt(t.abs(t.sub(t.attr("rz"), erz)), 0.5)
    t.set(dout.inputs["Geometry"], t.store(cur, "rd", t.mn(t.attr("rd"), t.mix(same_lvl, d_m, 1e6))))
    t.links.new(dout.outputs["Geometry"], t.node("NodeGroupOutput").inputs["Geometry"])
    layout(ng)
    return ng


def build_eave_side_group():
    """Sub-group: generate mitered eave overhang, soffit, fascia, and U-channel gutter for one face direction k."""
    ng = _fresh_group(f"{GROUP} Eave Side")
    F = "NodeSocketFloat"
    add_inputs(ng, [
        ("Points", "NodeSocketGeometry"),
        ("Half W", F, 1.6), ("Eave Out", F, 0.42), ("Thickness", F, 0.2),
        ("Z Wall", F, 3.2), ("Z Eave", F, 3.0),
        ("Cos K", F, 1.0), ("Sin K", F, 0.0),
    ])
    for nm in ("Eave Surf", "Soffit", "Fascia", "Gutter"):
        ng.interface.new_socket(nm, in_out="OUTPUT", socket_type="NodeSocketGeometry")

    t = Tree(ng)
    gin = t.node("NodeGroupInput").outputs
    gout = t.node("NodeGroupOutput")
    pts = gin["Points"]
    half_w, eo, thick = gin["Half W"], gin["Eave Out"], gin["Thickness"]
    z_wall, z_eave, c_k, s_k = gin["Z Wall"], gin["Z Eave"], gin["Cos K"], gin["Sin K"]

    eave_quad_tpl = t.node("GeometryNodeMeshGrid", {"Size X": 1.0, "Size Y": 1.0, "Vertices X": 2, "Vertices Y": 2}).outputs["Mesh"]
    eave_quad_tpl = t.store(eave_quad_tpl, "lp", t.pos(), kind="FLOAT_VECTOR")
    box_tpl = t.node("GeometryNodeMeshCube", {"Size": (1.0, 1.0, 1.0)}).outputs["Mesh"]
    box_tpl = t.store(box_tpl, "lp", t.pos(), kind="FLOAT_VECTOR")
    gut_tpl = t.node("GeometryNodeMeshGrid", {"Size X": 1.0, "Size Y": 1.0, "Vertices X": 2, "Vertices Y": 6}).outputs["Mesh"]
    gpx, gpy, _ = t.sep(t.pos())
    tp = t.math("ROUND", t.mul(t.add(gpy, 0.5), 5.0))
    prof_out = t.switch(tp, [0.0, 0.0, 0.025, 0.085, 0.11, 0.11])
    prof_z = t.switch(tp, [0.095, 0.015, 0.0, 0.0, 0.025, 0.095])
    gut_tpl = t.store(gut_tpl, "lp", t.xyz(gpx, prof_out, prof_z), kind="FLOAT_VECTOR")

    def place_mapped(tpl, map_fn):
        ins = t.node("GeometryNodeInstanceOnPoints", {"Points": pts, "Selection": t.attr("esel"), "Instance": tpl}).outputs[0]
        real = t.node("GeometryNodeRealizeInstances", {"Geometry": ins}).outputs[0]
        lx, ly, lz = map_fn()
        wx = t.sub(t.mul(lx, c_k), t.mul(ly, s_k))
        wy = t.add(t.mul(lx, s_k), t.mul(ly, c_k))
        ccx, ccy, ccz = t.sep(t.attr("cc", "FLOAT_VECTOR"))
        return t.node("GeometryNodeSetPosition", {
            "Geometry": real, "Position": t.xyz(t.add(ccx, wx), t.add(ccy, wy), t.add(ccz, lz)),
        }).outputs[0]

    neg_hw = t.mul(half_w, -1.0)
    y_out = t.sub(neg_hw, eo)

    def map_eave():
        qpx, qpy, _ = t.sep(t.attr("lp", "FLOAT_VECTOR"))
        is_R, is_wall = t.gt(qpx, 0.0), t.gt(qpy, 0.0)
        lx = t.mix(is_wall, t.mix(is_R, t.attr("uwR"), t.attr("uwL")), t.mix(is_R, t.attr("uoR"), t.attr("uoL")))
        return lx, t.mix(is_wall, neg_hw, y_out), t.mix(is_wall, z_wall, z_eave)

    def map_soffit():
        bpx, bpy_, bpz = t.sep(t.attr("lp", "FLOAT_VECTOR"))
        is_R, is_wall, is_top = t.gt(bpx, 0.0), t.gt(bpy_, 0.0), t.gt(bpz, 0.0)
        lx = t.mix(is_wall, t.mix(is_R, t.attr("uwR"), t.attr("uwL")), t.mix(is_R, t.attr("uoR"), t.attr("uoL")))
        return lx, t.mix(is_wall, t.add(neg_hw, 0.02), y_out), t.mix(is_top, t.add(z_eave, 0.01), t.sub(z_eave, 0.025))

    def map_fascia():
        bpx, bpy_, bpz = t.sep(t.attr("lp", "FLOAT_VECTOR"))
        is_R, is_in, is_top = t.gt(bpx, 0.0), t.gt(bpy_, 0.0), t.gt(bpz, 0.0)
        d_out = t.mix(is_in, -0.025, 0.035)
        lx_L = t.sub(t.fma(t.attr("mL"), d_out, t.attr("uoL")), t.mul(t.attr("lgb"), 0.035))
        lx_R = t.add(t.fma(t.attr("mR"), d_out, t.attr("uoR")), t.mul(t.attr("rgb"), 0.035))
        return t.mix(is_R, lx_R, lx_L), t.sub(y_out, d_out), t.mix(is_top, t.add(z_eave, t.add(thick, 0.015)), t.sub(z_eave, 0.045))

    def map_gutter():
        g_x, g_out, g_z = t.sep(t.attr("lp", "FLOAT_VECTOR"))
        is_R = t.gt(g_x, 0.0)
        d_out = t.add(0.035, g_out)
        lx_L = t.fma(t.attr("mL"), d_out, t.attr("uoL"))
        lx_R = t.fma(t.attr("mR"), d_out, t.attr("uoR"))
        return t.mix(is_R, lx_R, lx_L), t.sub(y_out, d_out), t.add(t.sub(z_eave, 0.015), g_z)

    t.links.new(place_mapped(eave_quad_tpl, map_eave), gout.inputs["Eave Surf"])
    t.links.new(place_mapped(box_tpl, map_soffit), gout.inputs["Soffit"])
    t.links.new(place_mapped(box_tpl, map_fascia), gout.inputs["Fascia"])
    t.links.new(place_mapped(gut_tpl, map_gutter), gout.inputs["Gutter"])
    layout(ng)
    return ng


def build_landmark_group(dist_ng):
    """Sub-group: snap landmark onto the true ridge peak (even or odd NY/NX, any footprint) and add a curb plinth."""
    ng = _fresh_group(f"{GROUP} Landmark")
    F = "NodeSocketFloat"
    add_inputs(ng, [
        ("Landmark Point", "NodeSocketGeometry"),
        ("Eave Segs", "NodeSocketGeometry"),
        ("Landmark", "NodeSocketObject"),
        ("Cell Width", F, 3.2), ("Floor Height", F, 3.2), ("Flat", F, 1.0),
        ("Roof Pitch", F, 0.45), ("Roof Max Rise", F, 1.5), ("Roof Thickness", F, 0.2), ("Eave Lift", F, 0.0),
        ("Trim Material", "NodeSocketMaterial"),
    ])
    ng.interface.new_socket("Landmark Inst", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Curb Mesh", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    t = Tree(ng)
    gin = t.node("NodeGroupInput").outputs
    gout = t.node("NodeGroupOutput")
    lm_pt, eave_segs = gin["Landmark Point"], gin["Eave Segs"]
    W, H, flat = gin["Cell Width"], gin["Floor Height"], gin["Flat"]
    pitch, max_rise, thickness, eave_lift = gin["Roof Pitch"], gin["Roof Max Rise"], gin["Roof Thickness"], gin["Eave Lift"]

    cand_grid = t.node("GeometryNodeMeshGrid", {"Size X": 1.0, "Size Y": 1.0, "Vertices X": 3, "Vertices Y": 3}).outputs["Mesh"]
    cand_grid = t.store(cand_grid, "lo", t.pos(), kind="FLOAT_VECTOR")
    lm_cands = t.node("GeometryNodeRealizeInstances", {
        "Geometry": t.node("GeometryNodeInstanceOnPoints", {"Points": lm_pt, "Instance": cand_grid, "Scale": t.xyz(W, W, 1.0)}).outputs[0]
    }).outputs[0]
    lm_cands = t.node("GeometryNodeGroup", {"Geometry": lm_cands, "Eave Segs": eave_segs}, node_tree=dist_ng).outputs["Geometry"]
    lm_off = t.attr("lo", "FLOAT_VECTOR")
    lox, loy, _ = t.sep(lm_off)
    cand_score = t.sub(t.attr("rd"), t.mul(t.add(t.mul(lox, lox), t.mul(loy, loy)), 0.002))
    lm_seed_pt = t.store(t.store(lm_pt, "best_s", -1e9), "best_off", t.xyz(0.0, 0.0, 0.0), kind="FLOAT_VECTOR")
    lm_seed_pt = t.store(lm_seed_pt, "best_rd", 0.0)
    lin, lout = t.repeat(9, lm_seed_pt)
    lcur, lit = lin.outputs["Geometry"], lin.outputs["Iteration"]
    cs = t.sample(lm_cands, cand_score, lit, kind="FLOAT", domain="POINT")
    crd = t.sample(lm_cands, t.attr("rd"), lit, kind="FLOAT", domain="POINT")
    coff = t.sample(lm_cands, lm_off, lit, kind="FLOAT_VECTOR", domain="POINT")
    lcur = t.store(lcur, "tmp_b", t.gt(cs, t.attr("best_s")))
    tb = t.attr("tmp_b")
    lcur = t.store(lcur, "best_s", t.mix(tb, cs, t.attr("best_s")))
    lcur = t.store(lcur, "best_rd", t.mix(tb, crd, t.attr("best_rd")))
    lcur = t.store(lcur, "best_off", t.vmix(tb, coff, t.attr("best_off", "FLOAT_VECTOR")), kind="FLOAT_VECTOR")
    t.set(lout.inputs["Geometry"], lcur)
    lm_solved = lout.outputs["Geometry"]

    bx_c, by_c, _ = t.sep(t.attr("best_off", "FLOAT_VECTOR"))
    not_flat = t.inv(flat)
    lm_dx = t.mul(not_flat, t.mul(bx_c, W))
    lm_dy = t.mul(not_flat, t.mul(by_c, W))
    lm_rise = t.rise_from_rd(t.attr("best_rd"), W, H, pitch, max_rise)
    lm_dz = t.mul(not_flat, t.add(t.add(lm_rise, eave_lift), t.mul(thickness, 0.5)))

    obj_inst = t.node("GeometryNodeObjectInfo", {"Object": gin["Landmark"], "As Instance": True}).outputs["Geometry"]
    lm = t.node("GeometryNodeInstanceOnPoints", {
        "Points": lm_solved, "Selection": True, "Instance": obj_inst, "Scale": t.xyz(W, W, H),
    }).outputs[0]
    lm = t.node("GeometryNodeTranslateInstances", {
        "Instances": lm, "Local Space": False, "Translation": t.xyz(lm_dx, lm_dy, lm_dz),
    }).outputs[0]

    # Flashing plinth/curb under surface-mounted pitched-roof landmarks (cupolas, towers, domes; skipped for chimneys).
    lm_raw = t.node("GeometryNodeObjectInfo", {"Object": gin["Landmark"], "As Instance": False}).outputs["Geometry"]
    lm_bb = t.node("GeometryNodeBoundBox", {"Geometry": lm_raw})
    bb_min_x, bb_min_y, bb_min_z = t.sep(lm_bb.outputs["Min"])
    bb_max_x, bb_max_y, _ = t.sep(lm_bb.outputs["Max"])
    curb_hx = t.mn(t.mn(t.abs(bb_min_x), t.abs(bb_max_x)), 0.30)
    curb_hy = t.mn(t.mn(t.abs(bb_min_y), t.abs(bb_max_y)), 0.30)
    needs_curb = t.mul(not_flat, t.mul(t.gt(bb_min_z, 0.90), t.gt(t.mn(curb_hx, curb_hy), 0.08)))
    curb_drop = t.mx(t.mul(t.mul(t.mx(curb_hx, curb_hy), 1.4), t.mul(pitch, H)), 0.22)
    curb_cube = t.node("GeometryNodeMeshCube", {"Size": (1.0, 1.0, 1.0)}).outputs["Mesh"]
    curb_cube = t.node("GeometryNodeTransform", {"Geometry": curb_cube, "Translation": (0.0, 0.0, -0.5)}).outputs[0]
    curb_inst = t.node("GeometryNodeInstanceOnPoints", {
        "Points": lm_solved, "Selection": needs_curb, "Instance": curb_cube,
        "Scale": t.xyz(t.mul(t.mul(curb_hx, 1.8), W), t.mul(t.mul(curb_hy, 1.8), W), curb_drop),
    }).outputs[0]
    curb_inst = t.node("GeometryNodeTranslateInstances", {
        "Instances": curb_inst, "Local Space": False,
        "Translation": t.xyz(lm_dx, lm_dy, t.add(H, t.add(lm_dz, 0.02))),
    }).outputs[0]
    curb_mesh = t.node("GeometryNodeRealizeInstances", {"Geometry": curb_inst}).outputs[0]
    curb_mesh = t.node("GeometryNodeSetMaterial", {"Geometry": curb_mesh, "Material": gin["Trim Material"]}).outputs[0]
    curb_mesh = t.node("GeometryNodeSetShadeSmooth", {"Mesh": curb_mesh, "Shade Smooth": False}).outputs[0]

    t.links.new(lm, gout.inputs["Landmark Inst"])
    t.links.new(curb_mesh, gout.inputs["Curb Mesh"])
    layout(ng)
    return ng


def build_rake_gable_group(dist_ng):
    """Sub-group: rake overhangs, sloped bargeboards, and closed gable-end walls across all 4 directions."""
    ng = _fresh_group(f"{GROUP} Rakes & Gables")
    F = "NodeSocketFloat"
    add_inputs(ng, [
        ("Field", "NodeSocketGeometry"),
        ("Eave Segs", "NodeSocketGeometry"),
        ("Cell Width", F, 3.2), ("Floor Height", F, 3.2),
        ("Roof Pitch", F, 0.45), ("Roof Max Rise", F, 1.5), ("Roof Thickness", F, 0.2),
        ("Eave Overhang", F, 0.42), ("Rake Overhang", F, 0.30), ("Eave Lift", F, 0.0),
        ("Trim Material", "NodeSocketMaterial"), ("Gable Material", "NodeSocketMaterial"),
    ])
    for nm in ("Rake Mesh", "Barge Mesh", "Gable Mesh"):
        ng.interface.new_socket(nm, in_out="OUTPUT", socket_type="NodeSocketGeometry")

    t = Tree(ng)
    gin = t.node("NodeGroupInput").outputs
    gout = t.node("NodeGroupOutput")
    field, eave_segs = gin["Field"], gin["Eave Segs"]
    W, H, pitch, max_rise = gin["Cell Width"], gin["Floor Height"], gin["Roof Pitch"], gin["Roof Max Rise"]
    thickness, eave_out, rake_out, eave_lift = gin["Roof Thickness"], gin["Eave Overhang"], gin["Rake Overhang"], gin["Eave Lift"]
    has_eave, has_rake = t.gt(eave_out, 0.005), t.gt(rake_out, 0.005)
    slope_m = t.div(t.mul(pitch, H), t.mx(W, 1e-4))
    s_val = t.cap_split_s(pitch, max_rise)

    def eval_dist(geo_in):
        return t.node("GeometryNodeGroup", {"Geometry": geo_in, "Eave Segs": eave_segs}, node_tree=dist_ng).outputs["Geometry"]

    # Rake overhang strips: sample wall-line height at y=-0.5, then displace outer row outward along gable normal.
    rake_tpl = t.node("GeometryNodeMeshGrid", {"Size X": 1.0, "Size Y": 1.0, "Vertices X": 5, "Vertices Y": 2}).outputs["Mesh"]
    rx, ry, _ = t.sep(t.pos())
    rake_tpl = t.store(rake_tpl, "is_out", t.lt(ry, 0.0))
    rake_tpl = t.node("GeometryNodeSetPosition", {"Geometry": rake_tpl, "Position": t.xyz(t.remap_5(rx, s_val), -0.5, 0.0)}).outputs[0]

    rake_insts = []
    for k in range(4):
        dx_k, dy_k = FACES[k]
        rf = t.store(field, "rnrm", t.xyz(float(dx_k), float(dy_k), 0.0), kind="FLOAT_VECTOR")
        rake_insts.append(t.node("GeometryNodeInstanceOnPoints", {
            "Points": rf, "Selection": t.mul(t.attr(f"g{k}"), has_rake), "Instance": rake_tpl,
            "Rotation": t.xyz(z=k * math.pi / 2), "Scale": t.xyz(W, W, 1.0),
        }).outputs[0])
    rake_real = t.node("GeometryNodeRealizeInstances", {
        "Geometry": t.node("GeometryNodeTranslateInstances", {
            "Instances": t.join(rake_insts), "Translation": t.xyz(z=H), "Local Space": False,
        }).outputs[0]
    }).outputs[0]
    rake_real = eval_dist(rake_real)
    rake_z = t.add(t.rise_from_rd(t.attr("rd"), W, H, pitch, max_rise), eave_lift)
    rake_out_off = t.vmath("SCALE", t.attr("rnrm", "FLOAT_VECTOR"), scale=t.mul(t.attr("is_out"), rake_out))
    rake_mesh = t.node("GeometryNodeSetPosition", {
        "Geometry": rake_real, "Offset": t.vmath("ADD", rake_out_off, t.xyz(z=rake_z)),
    }).outputs[0]

    # Sloped bargeboard trim along outer rake edges (extends down to eave fascia corner when adjacent side is an eave).
    barge_tpl = t.node("GeometryNodeMeshGrid", {"Size X": 1.0, "Size Y": 1.0, "Vertices X": 5, "Vertices Y": 2}).outputs["Mesh"]
    brx, bry, _ = t.sep(t.pos())
    barge_tpl = t.store(barge_tpl, "is_top", t.gt(bry, 0.0))
    barge_tpl = t.store(barge_tpl, "bu", t.remap_5(brx, s_val))
    barge_tpl = t.node("GeometryNodeSetPosition", {"Geometry": barge_tpl, "Position": t.xyz(t.remap_5(brx, s_val), -0.5, 0.0)}).outputs[0]

    barge_insts = []
    for k in range(4):
        k_L, k_R = (k + 3) % 4, (k + 1) % 4
        dx_k, dy_k = FACES[k]
        tx_k, ty_k = round(math.cos(k * math.pi / 2)), round(math.sin(k * math.pi / 2))
        bf = t.store(field, "bnrm", t.xyz(float(dx_k), float(dy_k), 0.0), kind="FLOAT_VECTOR")
        bf = t.store(bf, "btan", t.xyz(float(tx_k), float(ty_k), 0.0), kind="FLOAT_VECTOR")
        bf = t.store(bf, "ble", t.attr(f"e{k_L}"))
        bf = t.store(bf, "bre", t.attr(f"e{k_R}"))
        barge_insts.append(t.node("GeometryNodeInstanceOnPoints", {
            "Points": bf, "Selection": t.mul(t.attr(f"g{k}"), has_rake), "Instance": barge_tpl,
            "Rotation": t.xyz(z=k * math.pi / 2), "Scale": t.xyz(W, W, 1.0),
        }).outputs[0])
    barge_real = t.node("GeometryNodeRealizeInstances", {
        "Geometry": t.node("GeometryNodeTranslateInstances", {
            "Instances": t.join(barge_insts), "Translation": t.xyz(z=H), "Local Space": False,
        }).outputs[0]
    }).outputs[0]
    barge_real = eval_dist(barge_real)
    bu = t.attr("bu")
    ext_L = t.mul(t.mul(t.lt(bu, -0.49), t.attr("ble")), has_eave)
    ext_R = t.mul(t.mul(t.gt(bu, 0.49), t.attr("bre")), has_eave)
    ext_tan = t.mul(t.sub(ext_R, ext_L), t.add(eave_out, 0.035))
    ext_drop = t.mul(t.add(ext_L, ext_R), t.mul(t.add(eave_out, 0.035), slope_m))
    bz_base = t.sub(t.add(t.rise_from_rd(t.attr("rd"), W, H, pitch, max_rise), eave_lift), ext_drop)
    bz = t.mix(t.attr("is_top"), t.add(bz_base, t.add(thickness, 0.015)), t.sub(bz_base, 0.045))
    b_off = t.vmath("ADD",
                    t.vmath("SCALE", t.attr("bnrm", "FLOAT_VECTOR"), scale=t.add(rake_out, 0.002)),
                    t.vmath("SCALE", t.attr("btan", "FLOAT_VECTOR"), scale=ext_tan))
    barge_sheet = t.node("GeometryNodeSetPosition", {
        "Geometry": barge_real, "Offset": t.vmath("ADD", b_off, t.xyz(z=bz)),
    }).outputs[0]
    barge_ext = t.node("GeometryNodeExtrudeMesh", {
        "Mesh": barge_sheet, "Offset": t.attr("bnrm", "FLOAT_VECTOR"), "Offset Scale": 0.035, "Individual": False,
    }, mode="FACES").outputs["Mesh"]
    barge_mesh = t.join([barge_ext, t.node("GeometryNodeFlipFaces", {"Mesh": barge_sheet}).outputs[0]])
    barge_mesh = t.node("GeometryNodeMergeByDistance", {"Geometry": barge_mesh, "Distance": 0.001}).outputs[0]
    barge_mesh = t.node("GeometryNodeSetMaterial", {"Geometry": barge_mesh, "Material": gin["Trim Material"]}).outputs[0]
    barge_mesh = t.node("GeometryNodeSetShadeSmooth", {"Mesh": barge_mesh, "Shade Smooth": False}).outputs[0]

    # Closed solid gable-end walls on all 4 directions, matching exact 5-point roof profile.
    end_tpl = t.node("GeometryNodeMeshGrid", {"Size X": 1.0, "Size Y": 1.0, "Vertices X": 5, "Vertices Y": 2}).outputs["Mesh"]
    ex, ey, _ = t.sep(t.pos())
    end_tpl = t.store(end_tpl, "is_top", t.gt(ey, 0.0))
    end_tpl = t.node("GeometryNodeSetPosition", {"Geometry": end_tpl, "Position": t.xyz(t.remap_5(ex, s_val), ey, 0.0)}).outputs[0]
    end_tpl = t.node("GeometryNodeTransform", {
        "Geometry": end_tpl, "Rotation": (math.pi / 2, 0.0, 0.0), "Translation": (0.0, -0.5, 0.0),
    }).outputs[0]
    epx, epy, _ = t.sep(t.pos())
    end_tpl = t.node("GeometryNodeSetPosition", {
        "Geometry": end_tpl, "Position": t.xyz(epx, epy, t.mix(t.attr("is_top"), 0.0, -0.02)),
    }).outputs[0]

    end_insts = []
    for k in range(4):
        dx_k, dy_k = FACES[k]
        gf = t.store(field, "gnrm", t.xyz(float(-dx_k), float(-dy_k), 0.0), kind="FLOAT_VECTOR")
        end_insts.append(t.node("GeometryNodeInstanceOnPoints", {
            "Points": gf, "Selection": t.attr(f"g{k}"), "Instance": end_tpl,
            "Rotation": t.xyz(z=k * math.pi / 2), "Scale": t.xyz(W, W, 1.0),
        }).outputs[0])
    end_real = t.node("GeometryNodeRealizeInstances", {
        "Geometry": t.node("GeometryNodeTranslateInstances", {
            "Instances": t.join(end_insts), "Translation": t.xyz(z=H), "Local Space": False,
        }).outputs[0]
    }).outputs[0]
    end_real = eval_dist(end_real)
    tuck = t.mn(0.04, t.mul(thickness, 0.35))
    end_rise = t.add(t.add(t.rise_from_rd(t.attr("rd"), W, H, pitch, max_rise), eave_lift), tuck)
    end_sheet = t.node("GeometryNodeSetPosition", {
        "Geometry": end_real, "Offset": t.xyz(z=t.mul(t.attr("is_top"), end_rise)),
    }).outputs[0]
    end_ext = t.node("GeometryNodeExtrudeMesh", {
        "Mesh": end_sheet, "Offset": t.attr("gnrm", "FLOAT_VECTOR"), "Offset Scale": 0.14, "Individual": False,
    }, mode="FACES").outputs["Mesh"]
    end_mesh = t.join([end_ext, t.node("GeometryNodeFlipFaces", {"Mesh": end_sheet}).outputs[0]])
    end_mesh = t.node("GeometryNodeMergeByDistance", {"Geometry": end_mesh, "Distance": 0.002}).outputs[0]
    end_mesh = t.node("GeometryNodeSetShadeSmooth", {"Mesh": end_mesh, "Shade Smooth": False}).outputs[0]
    end_mesh = t.node("GeometryNodeSetMaterial", {"Geometry": end_mesh, "Material": gin["Gable Material"]}).outputs[0]

    t.links.new(rake_mesh, gout.inputs["Rake Mesh"])
    t.links.new(barge_mesh, gout.inputs["Barge Mesh"])
    t.links.new(end_mesh, gout.inputs["Gable Mesh"])
    layout(ng)
    return ng


def build_roof_shell_group(dist_ng):
    """Sub-group: exact 5x5 diagonal-split roof surface, vertical slab extrusion, and convex ridge/hip caps."""
    ng = _fresh_group(f"{GROUP} Roof Shell")
    F = "NodeSocketFloat"
    add_inputs(ng, [
        ("Field", "NodeSocketGeometry"),
        ("Eave Segs", "NodeSocketGeometry"),
        ("Overhang Surfs", "NodeSocketGeometry"),
        ("Cell Width", F, 3.2), ("Floor Height", F, 3.2),
        ("Roof Pitch", F, 0.45), ("Roof Max Rise", F, 1.5), ("Roof Thickness", F, 0.2), ("Eave Lift", F, 0.0),
        ("Roof Material", "NodeSocketMaterial"), ("Ridge Material", "NodeSocketMaterial"),
    ])
    ng.interface.new_socket("Roof Mesh", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    ng.interface.new_socket("Ridge Mesh", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    t = Tree(ng)
    gin = t.node("NodeGroupInput").outputs
    gout = t.node("NodeGroupOutput")
    field, eave_segs, overhangs = gin["Field"], gin["Eave Segs"], gin["Overhang Surfs"]
    W, H, pitch, max_rise = gin["Cell Width"], gin["Floor Height"], gin["Roof Pitch"], gin["Roof Max Rise"]
    thickness, eave_lift = gin["Roof Thickness"], gin["Eave Lift"]
    s_val = t.cap_split_s(pitch, max_rise)

    cell_grid = t.node("GeometryNodeMeshGrid", {"Size X": 1.0, "Size Y": 1.0, "Vertices X": 5, "Vertices Y": 5}).outputs["Mesh"]
    gx, gy, _ = t.sep(t.pos())
    cell_grid = t.node("GeometryNodeSetPosition", {
        "Geometry": cell_grid, "Position": t.xyz(t.remap_5(gx, s_val), t.remap_5(gy, s_val), 0.0),
    }).outputs[0]
    fc_x, fc_y, _ = t.sep(t.field_on(t.pos(), domain="FACE", kind="FLOAT_VECTOR"))
    q_prod = t.mul(fc_x, fc_y)
    cell_grid = t.node("GeometryNodeTriangulate", {
        "Mesh": cell_grid, "Selection": t.gt(q_prod, 0.0), "Quad Method": "Fixed",
    }).outputs["Mesh"]
    cell_grid = t.node("GeometryNodeTriangulate", {
        "Mesh": cell_grid, "Selection": t.lt(q_prod, 0.0), "Quad Method": "Fixed Alternate",
    }).outputs["Mesh"]

    int_inst = t.node("GeometryNodeInstanceOnPoints", {
        "Points": field, "Selection": t.attr("pr"), "Instance": cell_grid, "Scale": t.xyz(W, W, 1.0),
    }).outputs[0]
    int_inst = t.node("GeometryNodeTranslateInstances", {"Instances": int_inst, "Translation": t.xyz(z=H), "Local Space": False}).outputs[0]
    int_mesh = t.node("GeometryNodeGroup", {
        "Geometry": t.node("GeometryNodeRealizeInstances", {"Geometry": int_inst}).outputs[0],
        "Eave Segs": eave_segs,
    }, node_tree=dist_ng).outputs["Geometry"]
    int_mesh = t.node("GeometryNodeSetPosition", {
        "Geometry": int_mesh, "Offset": t.xyz(z=t.add(t.rise_from_rd(t.attr("rd"), W, H, pitch, max_rise), eave_lift)),
    }).outputs[0]

    roof_surf = t.node("GeometryNodeMergeByDistance", {"Geometry": t.join([int_mesh, overhangs]), "Distance": 0.004}).outputs[0]

    # Ridge & hip caps along every interior convex crease (Face Count == 2 and Signed Angle > 0.08 rad).
    edge_faces = t.node("GeometryNodeInputMeshEdgeNeighbors").outputs["Face Count"]
    edge_ang = t.node("GeometryNodeInputMeshEdgeAngle").outputs["Signed Angle"]
    is_ridge_hip = t.mul(t.eq(edge_faces, 2.0), t.gt(edge_ang, 0.08))
    ridge_edges = t.node("GeometryNodeSeparateGeometry", {
        "Geometry": roof_surf, "Selection": is_ridge_hip,
    }, domain="EDGE").outputs["Selection"]
    ridge_curves = t.node("GeometryNodeMeshToCurve", {"Mesh": ridge_edges}).outputs["Curve"]
    scn = t.node("GeometryNodeSetCurveNormal", {"Curve": ridge_curves})
    if "Mode" in scn.inputs:
        scn.inputs["Mode"].default_value = "Z Up"
    else:
        scn.mode = "Z_UP"
    ridge_curves = t.node("GeometryNodeSetPosition", {
        "Geometry": scn.outputs["Curve"], "Offset": t.xyz(z=t.add(thickness, 0.01)),
    }).outputs[0]
    cap_prof = t.node("GeometryNodeCurvePrimitiveCircle", {"Resolution": 6, "Radius": 0.12}).outputs["Curve"]
    cap_prof = t.node("GeometryNodeTransform", {"Geometry": cap_prof, "Scale": (0.45, 1.0, 1.0)}).outputs[0]
    ridge_mesh = t.node("GeometryNodeCurveToMesh", {
        "Curve": ridge_curves, "Profile Curve": cap_prof, "Fill Caps": True,
    }).outputs["Mesh"]
    ridge_mesh = t.node("GeometryNodeSetMaterial", {"Geometry": ridge_mesh, "Material": gin["Ridge Material"]}).outputs[0]
    ridge_mesh = t.node("GeometryNodeSetShadeSmooth", {"Mesh": ridge_mesh, "Shade Smooth": False}).outputs[0]

    roof_top_sides = t.node("GeometryNodeExtrudeMesh", {
        "Mesh": roof_surf, "Offset": (0.0, 0.0, 1.0), "Offset Scale": thickness, "Individual": False,
    }, mode="FACES").outputs["Mesh"]
    roof_mesh = t.join([roof_top_sides, t.node("GeometryNodeFlipFaces", {"Mesh": roof_surf}).outputs[0]])
    roof_mesh = t.node("GeometryNodeMergeByDistance", {"Geometry": roof_mesh, "Distance": 0.002}).outputs[0]
    roof_mesh = t.node("GeometryNodeSetShadeSmooth", {"Mesh": roof_mesh, "Shade Smooth": False}).outputs[0]
    roof_mesh = t.node("GeometryNodeSetMaterial", {"Geometry": roof_mesh, "Material": gin["Roof Material"]}).outputs[0]

    t.links.new(roof_mesh, gout.inputs["Roof Mesh"])
    t.links.new(ridge_mesh, gout.inputs["Ridge Mesh"])
    layout(ng)
    return ng


def build_group():
    uv_ng = build_slope_uv_group()
    dist_ng = build_roof_dist_group()
    eave_ng = build_eave_side_group()
    lm_ng = build_landmark_group(dist_ng)
    rake_ng = build_rake_gable_group(dist_ng)
    shell_ng = build_roof_shell_group(dist_ng)

    ng = _fresh_group(GROUP)
    t = Tree(ng)
    I, F = "NodeSocketInt", "NodeSocketFloat"
    add_inputs(ng, [
        ("Seed", I, 7, 0, 100000),
        ("Size X", I, 5, 1, 64), ("Size Y", I, 4, 1, 64), ("Size Z", I, 4, 1, 64),
        ("Cell Width", F, 3.2, 0.1, 100.0), ("Floor Height", F, 3.2, 0.1, 100.0), ("Roof Height", F, 1.0, 0.5, 3.0),
        ("Setback", F, 0.0, 0.0, 1.0), ("Height Noise", F, 0.0, 0.0, 1.0), ("Noise Scale", F, 3.0, 0.5, 64.0),
        ("Footprint", I, 0, 0, len(FOOTPRINTS) - 1), ("Wing Drop", I, 0, 0, 32),
        ("Roof Style", I, 0, 0, len(ROOF_STYLES) - 1), ("Roof Pitch", F, 0.45, 0.0, 4.0), ("Roof Max Rise", F, 1.5, 0.0, 10.0),
        ("Roof Thickness", F, 0.2, 0.0, 2.0),
        ("Iterations", I, 30, 0, 500), ("Step Size", F, 0.1, 0.0, 1.0),
        ("Target Weight", F, 1.0, 0.0, 10.0), ("Smoothness", F, 0.25, 0.0, 10.0),
        ("Support", F, 1.0, 0.0, 10.0), ("Binarize", F, 0.5, 0.0, 10.0),
        ("Clutter Density", F, 0.3, 0.0, 1.0),
    ] + [(m, "NodeSocketObject") for m in MODULE_SOCKETS] + [
        ("Clutter", "NodeSocketCollection"),
        ("Roof Material", "NodeSocketMaterial"),
        ("Gable Material", "NodeSocketMaterial"),
        ("Eave Overhang", F, 0.42, 0.0, 1.5),
        ("Rake Overhang", F, 0.30, 0.0, 1.5),
        ("Eave Lift", F, 0.0, 0.0, 1.0),
        ("Trim Material", "NodeSocketMaterial"),
        ("Gutter Material", "NodeSocketMaterial"),
        ("Ridge Material", "NodeSocketMaterial"),
    ])
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")

    g = t.node("NodeGroupInput").outputs
    out = t.node("NodeGroupOutput")
    NX, NY, NZ, W, H, seed = g["Size X"], g["Size Y"], g["Size Z"], g["Cell Width"], g["Floor Height"], g["Seed"]

    # Cell coordinates from the point index: i = cx + cy*NX + cz*NX*NY.
    idx = t.node("GeometryNodeInputIndex").outputs[0]
    nxny = t.mul(NX, NY)
    cx = t.math("MODULO", idx, NX)
    cy = t.math("MODULO", t.math("FLOOR", t.div(idx, NX)), NY)
    cz = t.math("FLOOR", t.div(idx, nxny))
    coord = {0: (cx, NX), 1: (cy, NY), 2: (cz, NZ)}
    ground = t.lt(cz, 0.5)

    def nb(geo, value, d, oob):
        """value at cell + d, sampled from geo; oob outside the grid."""
        off = t.add(t.add(d[0], t.mul(d[1], NX)), t.mul(d[2], nxny))
        s = t.sample(geo, value, t.add(idx, off), kind="FLOAT", domain="POINT")
        valid = 1.0
        for axis, k in enumerate(d):
            if k:
                c, n = coord[axis]
                c2 = t.add(c, k)
                valid = t.mul(valid, t.mul(t.gt(c2, -0.5), t.lt(c2, t.sub(n, 0.5))))
        return t.mix(valid, s, oob)

    # Grid points at each cell's bottom centre: X centred, front edge of the lot at y = 0.
    hx, hy = t.mul(t.sub(NX, 1), 0.5), t.mul(t.sub(NY, 1), 0.5)
    pos = t.xyz(t.mul(t.sub(cx, hx), W), t.mul(t.add(cy, 0.5), W), t.mul(cz, H))
    pts = t.node("GeometryNodePoints", {"Count": t.mul(nxny, NZ), "Position": pos, "Radius": 0.2}).outputs[0]

    # Massing target: column height falls off toward the lot edge (setbacks) plus seeded height noise.
    u = t.div(t.abs(t.sub(cx, hx)), t.mx(hx, 0.5))
    v = t.div(t.abs(t.sub(cy, hy)), t.mx(hy, 0.5))
    edge = t.mx(u, v)
    nvec = t.vmath("SCALE", t.xyz(cx, cy), scale=t.div(1.0, g["Noise Scale"]))
    noise = t.node("ShaderNodeTexNoise", {"Vector": nvec, "W": t.mul(seed, 1.618), "Scale": 1.0, "Detail": 0.0},
                   noise_dimensions="4D").outputs["Factor"]
    hcol = t.mul(NZ, t.inv(t.mul(g["Setback"], edge)))
    hcol = t.fma(t.mul(t.sub(noise, 0.5), g["Height Noise"]), t.mul(NZ, 2.0), hcol)
    fx = t.div(cx, t.mx(t.sub(NX, 1), 1))
    fy = t.div(cy, t.mx(t.sub(NY, 1), 1))
    back, mid_band = t.gt(fy, 0.45), t.mul(t.gt(fx, 0.3), t.lt(fx, 0.7))
    in_right = t.gt(fx, 0.55)
    court = t.mul(t.mul(t.gt(fx, 0.2), t.lt(fx, 0.8)), t.mul(t.gt(fy, 0.3), t.lt(fy, 0.75)))
    mask = t.switch(g["Footprint"], [1.0, t.inv(t.mul(in_right, back)), t.inv(t.mul(mid_band, back)),
                                     t.inv(t.mul(t.inv(mid_band), back)), t.inv(court)])
    wing = t.gt(t.abs(t.sub(fx, 0.5)), 0.26)
    hcol = t.sub(hcol, t.mul(wing, g["Wing Drop"]))
    footing = t.mul(ground, mask)
    target = t.mul(mask, t.mx(t.math("SUBTRACT", hcol, cz, clamp=True), ground))
    geo = t.store(t.store(pts, "target", target), "occ", target)

    # ---- gradient descent ----------------------------------------------------------------------------------------
    rin, rout = t.repeat(g["Iterations"], geo)
    zg, x = rin.outputs["Geometry"], t.attr("occ")
    dirs6 = [(1, 0, 0), (-1, 0, 0), (0, 1, 0), (0, -1, 0), (0, 0, 1), (0, 0, -1)]
    oob = {(0, 0, -1): 1.0, (0, 0, 1): 0.0}
    n6 = {d: nb(zg, x, d, oob.get(d, x)) for d in dirs6}
    lap = t.sub(t.mul(x, 6.0), t.sum(list(n6.values())))
    anneal = t.div(t.add(rin.outputs["Iteration"], 1.0), t.mx(g["Iterations"], 1.0))
    grad = t.mul(t.mul(g["Target Weight"], 2.0), t.sub(x, t.attr("target")))
    grad = t.fma(t.mul(g["Smoothness"], 2.0), lap, grad)
    grad = t.fma(g["Support"], t.sub(t.inv(n6[(0, 0, -1)]), n6[(0, 0, 1)]), grad)
    grad = t.fma(t.mul(g["Binarize"], anneal), t.math("MULTIPLY_ADD", x, -2.0, 1.0), grad)
    step = t.math("MULTIPLY_ADD", grad, t.mul(g["Step Size"], -1.0), x, clamp=True)
    t.set(rout.inputs["Geometry"], t.store(zg, "occ", t.mul(t.mx(step, footing), mask)))

    # ---- grounding: drop any cell with nothing under it (one level per iteration) ----------------------------------
    gin, gout = t.repeat(NZ, t.store(rout.outputs["Geometry"], "solid", t.gt(t.attr("occ"), 0.5)))
    s_attr = t.attr("solid")
    t.set(gout.inputs["Geometry"], t.store(gin.outputs["Geometry"], "solid",
                                           t.mul(s_attr, nb(gin.outputs["Geometry"], s_attr, (0, 0, -1), 1.0))))
    field = gout.outputs["Geometry"]

    # ---- rules & exterior eave/gable classification --------------------------------------------------------------
    solid = t.attr("solid")
    roof = t.mul(solid, t.inv(nb(field, solid, (0, 0, 1), 0.0)))
    exposed = [t.mul(solid, t.inv(nb(field, solid, (dx, dy, 0), 0.0))) for dx, dy in FACES]
    style, pitch, max_rise = g["Roof Style"], g["Roof Pitch"], g["Roof Max Rise"]
    thickness = g["Roof Thickness"]
    eave_out, rake_out, eave_lift = g["Eave Overhang"], g["Rake Overhang"], g["Eave Lift"]
    flat, gable = t.lt(style, 0.5), t.eq(style, 1)
    pitched_roof = t.mul(roof, t.inv(flat))
    slope_m = t.div(t.mul(pitch, H), t.mx(W, 1e-4))

    fp = g["Footprint"]
    g_dir = [
        t.switch(fp, [0.0, t.inv(in_right), 0.0, 0.0, 0.0]),         # k=0 (-Y front): gable on L left wing
        t.switch(fp, [1.0, in_right, 0.0, t.inv(back), 0.0]),        # k=1 (+X right): rect, L right wing, T front bar
        t.switch(fp, [0.0, t.inv(in_right), back, back, 0.0]),       # k=2 (+Y back): L left wing, U rear wings, T rear stem
        t.switch(fp, [1.0, 0.0, 0.0, t.inv(back), 0.0]),             # k=3 (-X left): rect, T front bar
    ]
    gable_edge, eave_edge = [], []
    for k in range(4):
        ext_k = t.mul(pitched_roof, exposed[k])
        is_g = t.mul(gable, g_dir[k])
        gable_edge.append(t.mul(ext_k, is_g))
        eave_edge.append(t.mul(ext_k, t.inv(is_g)))

    field = t.store(field, "rz", cz)
    field = t.store(field, "pr", pitched_roof)
    field = t.store(field, "cc", t.pos(), kind="FLOAT_VECTOR")
    for k in range(4):
        field = t.store(field, f"e{k}", eave_edge[k])
        field = t.store(field, f"g{k}", gable_edge[k])

    unit_edge = t.node("GeometryNodeMeshLine", {"Count": 2, "Start Location": (-0.5, -0.5, 0.0), "Offset": (1.0, 0.0, 0.0)}).outputs[0]
    eave_seg_insts = [t.node("GeometryNodeInstanceOnPoints", {
        "Points": field, "Selection": t.attr(f"e{k}"), "Instance": unit_edge,
        "Rotation": t.xyz(z=k * math.pi / 2), "Scale": t.xyz(W, W, 1.0),
    }).outputs[0] for k in range(4)]
    eave_segs = t.node("GeometryNodeRealizeInstances", {"Geometry": t.join(eave_seg_insts)}).outputs[0]

    # ---- standard module placement -------------------------------------------------------------------------------
    mid_x = t.math("FLOOR", t.mul(NX, 0.5))
    centre_bay = t.eq(cx, mid_x)
    front_ground = t.mul(t.mul(exposed[0], ground), t.eq(cy, 0))
    upper = t.inv(ground)
    alt_x = t.math("MODULO", t.math("FLOOR", t.add(t.abs(t.sub(cx, hx)), 0.01)), 2)
    alt_y = t.math("MODULO", t.math("FLOOR", t.add(t.abs(t.sub(cy, hy)), 0.01)), 2)
    feature = t.mul(upper, centre_bay)
    attic = t.mul(roof, upper)
    mid_y = t.math("FLOOR", t.mul(NY, 0.5))
    centre_built = t.sample(field, solid, t.fma(mid_y, NX, mid_x), kind="FLOAT", domain="POINT")
    landmark = t.mul(roof, t.mul(centre_bay, t.eq(cy, t.mul(mid_y, centre_built))))
    scale = t.xyz(W, W, H)

    def place(module, sel, k=0):
        obj = t.node("GeometryNodeObjectInfo", {"Object": g[module], "As Instance": True}).outputs["Geometry"]
        return t.node("GeometryNodeInstanceOnPoints", {"Points": field, "Selection": sel, "Instance": obj,
                                                       "Rotation": t.xyz(z=k * math.pi / 2), "Scale": scale}).outputs[0]

    lm_pt = t.node("GeometryNodeSeparateGeometry", {"Geometry": field, "Selection": landmark}, domain="POINT").outputs["Selection"]
    lm_node = t.node("GeometryNodeGroup", {
        "Landmark Point": lm_pt, "Eave Segs": eave_segs, "Landmark": g["Landmark"],
        "Cell Width": W, "Floor Height": H, "Flat": flat,
        "Roof Pitch": pitch, "Roof Max Rise": max_rise, "Roof Thickness": thickness, "Eave Lift": eave_lift,
        "Trim Material": g["Trim Material"],
    }, node_tree=lm_ng)

    garage = t.mul(t.mul(front_ground, t.eq(cx, 0)), t.mul(t.gt(NX, 2.5), t.inv(centre_bay)))
    parts = [place("Ground", t.mul(t.mul(front_ground, t.inv(centre_bay)), t.inv(garage))), place("Garage", garage),
             place("Entrance", t.mul(front_ground, centre_bay)),
             place("Roof", t.mul(roof, flat)), lm_node.outputs["Landmark Inst"]]
    for k in range(4):
        e = exposed[k] if k else t.mul(exposed[0], t.inv(front_ground))
        f = t.mul(e, feature) if k == 0 else 0.0
        rest = t.sub(e, f)
        a_ = t.mul(rest, attic)
        rest = t.sub(rest, a_)
        alt = t.mul(rest, alt_x if k % 2 == 0 else alt_y)
        parts += [place("Wall", t.sub(rest, alt), k), place("Wall Alt", alt, k), place("Attic", a_, k),
                  place("Cornice", t.mul(exposed[k], roof), k), place("Corner", t.mul(exposed[k], exposed[k - 1]), k),
                  place("Roof Corner", t.mul(t.mul(exposed[k], exposed[k - 1]), roof), k)]
        if k == 0:
            parts.append(place("Feature", f, k))

    # ---- pitched roof assembly (eaves, soffits, fascia, gutters, rakes, gable walls, shell, ridge caps, UVs) -----
    has_eave, has_rake = t.gt(eave_out, 0.005), t.gt(rake_out, 0.005)
    z_wall_off = t.add(H, eave_lift)
    z_eave_off = t.sub(z_wall_off, t.mul(eave_out, slope_m))
    half_w = t.mul(W, 0.5)
    eff_ro = t.mul(has_rake, rake_out)

    eave_surf_parts, soffit_parts, fascia_parts, gutter_parts = [], [], [], []
    for k in range(4):
        k_L, k_R = (k + 3) % 4, (k + 1) % 4
        dx_k, dy_k = FACES[k]
        dx_L, dy_L = FACES[k_L]
        dx_R, dy_R = FACES[k_R]
        pr_attr = t.attr("pr")
        l_eave, r_eave = t.attr(f"e{k_L}"), t.attr(f"e{k_R}")
        l_gable, r_gable = t.attr(f"g{k_L}"), t.attr(f"g{k_R}")
        l_reen = t.mul(nb(field, pr_attr, (dx_L, dy_L, 0), 0.0), nb(field, pr_attr, (dx_k + dx_L, dy_k + dy_L, 0), 0.0))
        r_reen = t.mul(nb(field, pr_attr, (dx_R, dy_R, 0), 0.0), nb(field, pr_attr, (dx_k + dx_R, dy_k + dy_R, 0), 0.0))
        u_wL = t.sub(t.mul(half_w, -1.0), t.mul(l_gable, eff_ro))
        u_wR = t.add(half_w, t.mul(r_gable, eff_ro))
        u_oL = t.add(t.sub(u_wL, t.mul(l_eave, eave_out)), t.mul(l_reen, eave_out))
        u_oR = t.sub(t.add(u_wR, t.mul(r_eave, eave_out)), t.mul(r_reen, eave_out))

        ef = t.store(field, "esel", t.mul(t.attr(f"e{k}"), has_eave))
        ef = t.store(ef, "uwL", u_wL)
        ef = t.store(ef, "uwR", u_wR)
        ef = t.store(ef, "uoL", u_oL)
        ef = t.store(ef, "uoR", u_oR)
        ef = t.store(ef, "mL", t.sub(l_reen, l_eave))
        ef = t.store(ef, "mR", t.sub(r_eave, r_reen))
        ef = t.store(ef, "lgb", l_gable)
        ef = t.store(ef, "rgb", r_gable)
        es = t.node("GeometryNodeGroup", {
            "Points": ef, "Half W": half_w, "Eave Out": eave_out, "Thickness": thickness,
            "Z Wall": z_wall_off, "Z Eave": z_eave_off,
            "Cos K": float(round(math.cos(k * math.pi / 2))),
            "Sin K": float(round(math.sin(k * math.pi / 2))),
        }, node_tree=eave_ng)
        eave_surf_parts.append(es.outputs["Eave Surf"])
        soffit_parts.append(es.outputs["Soffit"])
        fascia_parts.append(es.outputs["Fascia"])
        gutter_parts.append(es.outputs["Gutter"])

    rake_node = t.node("GeometryNodeGroup", {
        "Field": field, "Eave Segs": eave_segs,
        "Cell Width": W, "Floor Height": H, "Roof Pitch": pitch, "Roof Max Rise": max_rise,
        "Roof Thickness": thickness, "Eave Overhang": eave_out, "Rake Overhang": rake_out, "Eave Lift": eave_lift,
        "Trim Material": g["Trim Material"], "Gable Material": g["Gable Material"],
    }, node_tree=rake_ng)

    shell_node = t.node("GeometryNodeGroup", {
        "Field": field, "Eave Segs": eave_segs,
        "Overhang Surfs": t.join([rake_node.outputs["Rake Mesh"]] + eave_surf_parts),
        "Cell Width": W, "Floor Height": H, "Roof Pitch": pitch, "Roof Max Rise": max_rise,
        "Roof Thickness": thickness, "Eave Lift": eave_lift,
        "Roof Material": g["Roof Material"], "Ridge Material": g["Ridge Material"],
    }, node_tree=shell_ng)

    soffit_mesh = t.node("GeometryNodeMergeByDistance", {"Geometry": t.join(soffit_parts), "Distance": 0.002}).outputs[0]
    soffit_mesh = t.node("GeometryNodeSetMaterial", {"Geometry": soffit_mesh, "Material": g["Trim Material"]}).outputs[0]
    soffit_mesh = t.node("GeometryNodeSetShadeSmooth", {"Mesh": soffit_mesh, "Shade Smooth": False}).outputs[0]

    fascia_mesh = t.node("GeometryNodeMergeByDistance", {"Geometry": t.join(fascia_parts), "Distance": 0.002}).outputs[0]
    fascia_mesh = t.node("GeometryNodeSetMaterial", {"Geometry": fascia_mesh, "Material": g["Trim Material"]}).outputs[0]
    fascia_mesh = t.node("GeometryNodeSetShadeSmooth", {"Mesh": fascia_mesh, "Shade Smooth": False}).outputs[0]

    gut_sheet = t.node("GeometryNodeMergeByDistance", {"Geometry": t.join(gutter_parts), "Distance": 0.002}).outputs[0]
    gut_ext = t.node("GeometryNodeExtrudeMesh", {"Mesh": gut_sheet, "Offset Scale": 0.015, "Individual": False}, mode="FACES").outputs["Mesh"]
    gutter_mesh = t.join([gut_ext, t.node("GeometryNodeFlipFaces", {"Mesh": gut_sheet}).outputs[0]])
    gutter_mesh = t.node("GeometryNodeMergeByDistance", {"Geometry": gutter_mesh, "Distance": 0.001}).outputs[0]
    gutter_mesh = t.node("GeometryNodeSetMaterial", {"Geometry": gutter_mesh, "Material": g["Gutter Material"]}).outputs[0]
    gutter_mesh = t.node("GeometryNodeSetShadeSmooth", {"Mesh": gutter_mesh, "Shade Smooth": False}).outputs[0]

    gen_roof = t.node("GeometryNodeGroup", {
        "Geometry": t.join([
            shell_node.outputs["Roof Mesh"], shell_node.outputs["Ridge Mesh"],
            rake_node.outputs["Gable Mesh"], rake_node.outputs["Barge Mesh"],
            soffit_mesh, fascia_mesh, gutter_mesh, lm_node.outputs["Curb Mesh"],
        ]),
    }, node_tree=uv_ng).outputs["Geometry"]
    parts.append(gen_roof)

    # Rooftop clutter on flat roofs: random pick and quarter turn, never on the landmark's cell.
    kit = t.node("GeometryNodeCollectionInfo", {"Collection": g["Clutter"], "Separate Children": True,
                                                "Reset Children": True}).outputs[0]
    sel = t.mul(t.mul(t.mul(roof, flat), t.inv(landmark)), t.lt(t.rand(t.add(seed, 101)), g["Clutter Density"]))
    clutter = t.node("GeometryNodeInstanceOnPoints", {
        "Points": field, "Selection": sel, "Instance": kit, "Pick Instance": True,
        "Instance Index": t.rand(t.add(seed, 202), kind="INT", lo=0, hi=1000),
        "Rotation": t.xyz(z=t.mul(t.rand(t.add(seed, 303), kind="INT", lo=0, hi=3), math.pi / 2))}).outputs[0]
    parts.append(t.node("GeometryNodeTranslateInstances", {
        "Instances": clutter, "Translation": t.xyz(z=t.mul(H, g["Roof Height"])), "Local Space": False}).outputs[0])

    t.links.new(t.join(parts), out.inputs["Geometry"])
    layout(ng)
    return ng


def layout(ng):
    """Spread nodes by link depth in O(V + E) topological order so the tree is readable when opened."""
    nodes = list(ng.nodes)
    adj = {n: [] for n in nodes}
    indeg = {n: 0 for n in nodes}
    for link in ng.links:
        u, v = link.from_node, link.to_node
        if u in adj and v in indeg:
            adj[u].append(v)
            indeg[v] += 1
    depth = {n: 0 for n in nodes}
    q = deque(n for n, d in indeg.items() if d == 0)
    while q:
        u = q.popleft()
        du = depth[u] + 1
        for v in adj[u]:
            if du > depth[v]:
                depth[v] = du
            indeg[v] -= 1
            if indeg[v] == 0:
                q.append(v)
    rows = {}
    for n, d in depth.items():
        n.location = (d * 220, -rows.get(d, 0) * 180)
        rows[d] = rows.get(d, 0) + 1


def set_input(ob, mod, name, value):
    """Blender 5.x: modifier inputs live at mod.properties.inputs.<identifier>.value."""
    for item in mod.node_group.interface.items_tree:
        if item.item_type == "SOCKET" and item.in_out == "INPUT" and item.name == name:
            getattr(mod.properties.inputs, item.identifier).value = value
            ob.update_tag()
            return
    raise KeyError(name)


def _cornice_profile(modules, w, h, nz, pitch, thickness):
    """Inspect the building's cornice (and top-floor projecting features/porches) to infer eave/rake overhangs,
    heel lift, and trim/gutter materials.

    Parapet/balustrade/mansard-dormer cornices (rising above z = 1.03 right at the outer wall face y < -0.42) keep
    their pitched roof tucked cleanly inside the parapet with zero overhang; residential and rural eaves get full
    overhanging eaves, soffits, fascia, gutters, and rake bargeboards sized to clear the cornice and any top-floor
    projecting beams or 1-storey entry porch roofs cleanly.
    """
    cornice_ob = modules.get("cornice")
    me = cornice_ob.data if cornice_ob and cornice_ob.type == "MESH" else None
    if not me or not len(me.vertices):
        return 0.42, 0.30, 0.0, None, None
    mats = list(me.materials)
    trim_mat = mats[0] if mats else None
    gutter_mat = mats[1] if len(mats) > 1 else trim_mat
    parapet_z = max((v.co.z for v in me.vertices if v.co.y < -0.42), default=1.0)
    if parapet_z > 1.03:
        return 0.0, 0.0, 0.0, trim_mat, gutter_mat
    out_cells = max((-0.5 - v.co.y for v in me.vertices if v.co.z > 0.94), default=0.0)
    out_m = max(0.0, out_cells * w)
    eave_out = max(0.42, out_m + 0.08)
    rake_out = 0.30
    slope_m = pitch * h / max(w, 1e-4)
    eave_lift = min(0.22, max(0.0, out_m * slope_m - thickness + 0.02))

    # Clear upper-floor projecting features right below the eave (e.g., barn hayloft hoist beam).
    if nz >= 2:
        feat_ob = modules.get("feature")
        fme = feat_ob.data if feat_ob and feat_ob.type == "MESH" else None
        if fme and len(fme.vertices):
            feat_z = max((v.co.z for v in fme.vertices if v.co.y < -0.62 and v.co.z > 0.88), default=0.0)
            if feat_z > 0.90:
                eave_out = min(eave_out, 0.38)
                req_lift = (feat_z - 1.0) * h + eave_out * slope_m + 0.06
                eave_lift = max(eave_lift, min(0.36, req_lift))

    # Clear 1-storey entry porch gable roofs that rise to/above the wall plate right under the eave/rake.
    if nz == 1:
        ent_ob = modules.get("entrance")
        eme = ent_ob.data if ent_ob and ent_ob.type == "MESH" else None
        if eme and len(eme.vertices):
            ent_z = max((v.co.z for v in eme.vertices if v.co.y < -0.62 and v.co.z > 0.95), default=0.0)
            if ent_z > 0.98:
                eave_lift = max(eave_lift, min(0.28, (ent_z - 1.0) * h + 0.14))

    return eave_out, rake_out, eave_lift, trim_mat, gutter_mat


def make_building(name, kind, modules, clutter, seed, size, coll, form=None):
    """One building object of type `kind` (an entry of building_types.TYPES) on a size = (nx, ny, nz) lot. `form`
    overrides inputs per building (Footprint, Wing Drop, Roof Style, Roof Pitch, Roof Max Rise, materials)."""
    form = form or {}
    ob = bpy.data.objects.new(name, bpy.data.meshes.new(name))
    coll.objects.link(ob)
    mod = ob.modifiers.new("Building", "NODES")
    mod.node_group = bpy.data.node_groups.get(GROUP) or build_group()
    w, h = kind["cell"]
    values = {"Seed": seed, "Size X": size[0], "Size Y": size[1], "Size Z": size[2], "Cell Width": w,
              "Floor Height": h, "Roof Height": kind.get("roof_z", 1.0), "Setback": kind["setback"],
              "Height Noise": kind["noise"], "Clutter": clutter,
              "Clutter Density": kind.get("clutter_density", 0.3)}
    values.update({s: modules[s.lower().replace(" ", "_")] for s in MODULE_SOCKETS})
    rng = random.Random(seed * 7919 + 13)  # the form is part of the building's seed
    footprint = rng.choice(kind.get("footprints", ("rect",)))
    roof = rng.choice(kind.get("roofs", ("flat",)))
    pitch = kind.get("pitch", 0.45)
    thickness = form.get("Roof Thickness", 0.2)
    eave_out, rake_out, eave_lift, trim_mat, gutter_mat = _cornice_profile(modules, w, h, size[2], pitch, thickness)
    values.update({"Footprint": FOOTPRINTS.index(footprint), "Roof Style": ROOF_STYLES.index(roof),
                   "Roof Pitch": pitch, "Roof Max Rise": kind.get("rise", 1.5),
                   "Wing Drop": rng.randint(*kind.get("wing", (0, 0))),
                   "Roof Material": modules["roof_mat"], "Gable Material": modules["gable_mat"],
                   "Eave Overhang": eave_out, "Rake Overhang": rake_out, "Eave Lift": eave_lift,
                   "Trim Material": trim_mat or modules["gable_mat"],
                   "Gutter Material": gutter_mat or trim_mat or modules["gable_mat"],
                   "Ridge Material": modules["roof_mat"]})
    values.update(form)
    ob["footprint"], ob["roof"] = footprint, roof
    for k, v in values.items():
        set_input(ob, mod, k, v)
    ob["building_type"], ob["size"] = kind["name"], list(size)
    return ob


# ---- standalone: one building --------------------------------------------------------------------------------------
#
#     blender -b --factory-startup --python scripts/blender/gd_building.py -- --type "Office Tower" --seed 7 \
#         --check --render /tmp/gd.png --save /tmp/gd.blend
#
# Uses the city street's materials, clutter kit, lighting and checks, so a lone building matches the street.

def main():
    import argparse
    import os
    import sys

    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    import building_types as B
    import city_street as CS
    import toon_kit as K

    names = [t["name"] for t in B.TYPES]
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
    ap = argparse.ArgumentParser()
    ap.add_argument("--type", default="Office Tower", choices=names)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--save")
    ap.add_argument("--render", help="PNG path")
    ap.add_argument("--check", action="store_true")
    a = ap.parse_args(argv)

    for ob in list(bpy.data.objects):  # start from an empty scene
        bpy.data.objects.remove(ob)
    kind = B.TYPES[names.index(a.type)]
    P = K.palette()
    lib = CS.collection("Building Library")
    modules = B.build_modules(P, CS.collection("Building Modules", lib), [kind])
    clutter = CS.collection("Rooftop Clutter", lib)
    CS.build_clutter(P, clutter)
    rng = random.Random(a.seed)
    size = tuple(rng.randint(*kind[k]) for k in ("nx", "ny", "nz"))
    building = make_building(kind["name"], kind, modules[kind["name"]], clutter, a.seed, size,
                             CS.collection("Buildings", hidden=False))
    ground = bpy.data.objects.new("Ground", bpy.data.meshes.new("Ground"))
    p = K.Part()
    p.box((-200, -200, -0.4), (200, 200, -0.02), K.mat("Paving", (0.62, 0.6, 0.57), rough=0.85), bevel=False)
    p.bm.to_mesh(ground.data)
    ground.data.materials.append(p.mats[0])
    bpy.context.scene.collection.objects.link(ground)
    cam = CS.setup_scene()

    if a.check:
        c = CS.instance_counts(building)
        for slot in ("Entrance", "Wall", "Cornice", "Landmark") + (("Roof",) if building["roof"] == "flat" else ()):
            assert c.get(f"{kind['name']} {slot}", 0) > 0, f"no {slot}: {c}"
        assert c[f"{kind['name']} Landmark"] == 1 and c[f"{kind['name']} Entrance"] == 1, c
        assert CS.instance_counts(building) == c, "same seed must give the same building"
        print("building:", kind["name"], "size", size, "form", (building["footprint"], building["roof"]))
        print("instances:", c)
        print("check: ok")
    if a.render:
        w, h = kind["cell"]
        span = max(size[0] * w, size[1] * w, size[2] * h)
        target = (0.0, size[1] * w / 2, size[2] * h * 0.45)
        d = 1.25 * span + 6  # front-left three-quarter view; fits the largest extent at lens 35
        CS.look_at(cam, (target[0] - 0.5 * d, target[1] - 0.8 * d, target[2] + 0.33 * d), target)
        cam.data.lens, cam.data.clip_end = 35, 3000
        sc = bpy.context.scene
        sc.render.resolution_x, sc.render.resolution_y = 1280, 1280
        sc.render.filepath = a.render
        bpy.ops.render.render(write_still=True)
    if a.save:
        bpy.ops.wm.save_as_mainfile(filepath=a.save)


if __name__ == "__main__":
    main()
