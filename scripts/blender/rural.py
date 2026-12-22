"""Rural zone: farms along a country road, beyond the suburbs.

    build_rural(P, area, seed, road_y=0.0) -> counts   area = (x0, x1, y_min, y_max), metres; the road strip
                                                       |y - road_y| < 9 stays clear (world.py builds the road)

Each 150 m stretch of road gets a farmstead on one side (farmhouse, barn, machine shed, chicken coop, silo, gravel
drive and yard, cow and sheep pastures, a pig pen and a chicken yard, a corn field, a wheat field, a tractor in the yard
and one on the headland, a windbreak) and a big field on the other. Farm buildings are gradient-descent buildings
(rural_types.py); corn and wheat are instanced by the "GD Crop Rows" node group; animals, fences, trees and tractors
are linked copies sharing one mesh each.
"""

import math
import random

import bpy

import building_types as B
import gd_building as G
import rural_types as R
import ts_assets as TS
from toon_kit import Part, mat

FARM_WIDTH = 150.0
ROAD_CLEAR = 9.0


# ---- organic baked PBR & sculpting helpers (ticket 36) ---------------------------------------------------------------

def _write_png_rgba(path, arr_u8):
    """Write an (H, W, 4) uint8 RGBA array to an exact PNG file (no Blender color-space conversion)."""
    import os
    import struct
    import zlib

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


def _baked_organic_mat(
    name,
    base_lin,
    ao,
    rough_map,
    metal_map,
    normal_xyz,
    *,
    tile=(1.0, 1.0),
    coat=0.0,
    coat_rough=0.06,
    sheen=0.0,
    sheen_rough=0.55,
    spec_level=0.5,
    normal_strength=0.85,
    alpha_map=None,
    alpha_cutoff=0.45,
    double_sided=False,
    transmission=0.0,
    ior=1.45,
    tag="rural36v2",
    size=None,
):
    """Build a 1:1 glTF-exportable Principled BSDF material with optional RGBA alpha MASK, sheen, and transmission.

    `base_lin` may be a callable returning (base_lin, ao, rough, metal, normal[, alpha]) with `size` given: it then
    only runs when the cached PNGs are missing (pass `alpha_map=True` when it returns an alpha map)."""
    import hashlib
    import os
    import numpy as np
    import bake as BAKE
    import toon_kit as K

    if name in K._mats:
        cached = K._mats[name]
        try:
            if cached.name in bpy.data.materials:
                return cached
        except ReferenceError:
            pass
        K._mats.pop(name, None)

    lazy = callable(base_lin)
    h, w = (size, size) if lazy else base_lin.shape[:2]
    has_alpha = alpha_map is not None
    key = hashlib.sha256(
        f"{tag}:{name}:{w}x{h}:{tile}:{coat:.2f}:{sheen:.2f}:{transmission:.2f}:{has_alpha}:{alpha_cutoff:.2f}".encode("utf-8")
    ).hexdigest()[:12]
    stem = f"{BAKE._slug(name)}_{key}"
    p_base = os.path.join(BAKE.BAKED_DIR, f"{stem}_basecolor.png")
    p_orm = os.path.join(BAKE.BAKED_DIR, f"{stem}_orm.png")
    p_norm = os.path.join(BAKE.BAKED_DIR, f"{stem}_normal.png")

    if not (os.path.exists(p_base) and os.path.exists(p_orm) and os.path.exists(p_norm)):
        if lazy:
            base_lin, ao, rough_map, metal_map, normal_xyz, *rest = base_lin()
            alpha_map = rest[0] if rest else alpha_map
        base_srgb = BAKE._linear_to_srgb(np.clip(base_lin, 0.015, 0.90))
        if has_alpha:
            rgba = np.concatenate([base_srgb, np.clip(alpha_map, 0.0, 1.0)[:, :, None]], axis=-1)
            _write_png_rgba(p_base, np.round(rgba * 255.0).astype(np.uint8))
        else:
            BAKE._write_png_rgb(p_base, np.round(base_srgb * 255.0).astype(np.uint8))
        orm = np.stack([
            np.clip(ao, 0.0, 1.0),
            np.clip(rough_map, 0.02, 0.98),
            np.clip(metal_map, 0.0, 1.0),
        ], axis=-1)
        BAKE._write_png_rgb(p_orm, np.round(orm * 255.0).astype(np.uint8))
        n_enc = np.clip(normal_xyz * 0.5 + 0.5, 0.0, 1.0)
        BAKE._write_png_rgb(p_norm, np.round(n_enc * 255.0).astype(np.uint8))

    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    use_map = abs(tile[0] - 1.0) > 1e-4 or abs(tile[1] - 1.0) > 1e-4
    tc = nt.nodes.new("ShaderNodeTexCoord")
    uv_out = tc.outputs["UV"]
    if use_map:
        mp = nt.nodes.new("ShaderNodeMapping")
        mp.inputs["Scale"].default_value = (1.0 / max(tile[0], 1e-3), 1.0 / max(tile[1], 1e-3), 1.0)
        nt.links.new(uv_out, mp.inputs["Vector"])
        uv_out = mp.outputs["Vector"]

    tex_col = nt.nodes.new("ShaderNodeTexImage")
    tex_col.name = "BaseColorTex"
    tex_col.image = K._load_baked_image(p_base, "sRGB")
    nt.links.new(uv_out, tex_col.inputs["Vector"])
    nt.links.new(tex_col.outputs["Color"], bsdf.inputs["Base Color"])

    if has_alpha:
        clip = nt.nodes.new("ShaderNodeMath")
        clip.operation = "GREATER_THAN"
        clip.inputs[1].default_value = float(alpha_cutoff)
        nt.links.new(tex_col.outputs["Alpha"], clip.inputs[0])
        nt.links.new(clip.outputs[0], bsdf.inputs["Alpha"])
        if hasattr(m, "surface_render_method"):
            m.surface_render_method = "DITHERED"
        if hasattr(m, "use_transparent_shadow"):
            m.use_transparent_shadow = True
        m.use_backface_culling = False
    else:
        m.use_backface_culling = not double_sided

    tex_orm = nt.nodes.new("ShaderNodeTexImage")
    tex_orm.name = "ORMTex"
    tex_orm.image = K._load_baked_image(p_orm, "Non-Color")
    nt.links.new(uv_out, tex_orm.inputs["Vector"])
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    sep.mode = "RGB"
    nt.links.new(tex_orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    gltf_out = nt.nodes.new("ShaderNodeGroup")
    gltf_out.node_tree = K._get_gltf_output_group()
    nt.links.new(sep.outputs["Red"], gltf_out.inputs["Occlusion"])

    tex_nor = nt.nodes.new("ShaderNodeTexImage")
    tex_nor.name = "NormalTex"
    tex_nor.image = K._load_baked_image(p_norm, "Non-Color")
    nt.links.new(uv_out, tex_nor.inputs["Vector"])
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.space = "TANGENT"
    nmap.inputs["Strength"].default_value = normal_strength
    nt.links.new(tex_nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    bsdf.inputs["IOR"].default_value = float(ior)
    if "Specular IOR Level" in bsdf.inputs:
        bsdf.inputs["Specular IOR Level"].default_value = float(spec_level)
    if coat > 0.0:
        bsdf.inputs["Coat Weight"].default_value = float(coat)
        bsdf.inputs["Coat Roughness"].default_value = float(coat_rough)
    if sheen > 0.0 and "Sheen Weight" in bsdf.inputs:
        # Canonical glTF KHR_materials_sheen representation: Weight=1.0 with Sheen Tint=(s, s, s, 1.0)
        # so Blender's glTF exporter/importer round-trips sheen with 100% identical appearance.
        if "Sheen Tint" in bsdf.inputs:
            bsdf.inputs["Sheen Weight"].default_value = 1.0
            bsdf.inputs["Sheen Tint"].default_value = (float(sheen), float(sheen), float(sheen), 1.0)
        else:
            bsdf.inputs["Sheen Weight"].default_value = float(sheen)
        if "Sheen Roughness" in bsdf.inputs:
            bsdf.inputs["Sheen Roughness"].default_value = float(sheen_rough)
    if transmission > 0.0:
        bsdf.inputs["Transmission Weight"].default_value = float(transmission)
        if hasattr(m, "use_raytrace_refraction"):
            m.use_raytrace_refraction = True
    bsdf.inputs["Emission Strength"].default_value = 0.0
    K._mats[name] = m
    return m


def _cached_mat(name):
    import toon_kit as K
    if name in K._mats:
        try:
            if K._mats[name].name in bpy.data.materials:
                return K._mats[name]
        except ReferenceError:
            pass
    return None


def _add_tapered_limb(
    bm,
    uv_layer,
    mi,
    joints,
    seg=10,
    cap_start=True,
    cap_end=True,
    uv_u_range=(0.0, 1.0),
    uv_v_range=(0.0, 1.0),
    smooth=True,
):
    """Sweep a smooth elliptical tapered limb/tail/horn along `joints = [(pos, rx_fore, ry_lat), ...]`."""
    import bmesh
    from mathutils import Vector

    n_pts = len(joints)
    if n_pts < 2:
        return
    pts = [Vector(j[0]) for j in joints]
    cum = [0.0]
    for i in range(1, n_pts):
        cum.append(cum[-1] + (pts[i] - pts[i - 1]).length)
    tot = max(cum[-1], 1e-5)

    rings = []
    prev_lat = Vector((0.0, 1.0, 0.0))
    for i, (pos, rx, ry) in enumerate(joints):
        p = pts[i]
        if i == 0:
            t = (pts[1] - p).normalized()
        elif i == n_pts - 1:
            t = (p - pts[i - 1]).normalized()
        else:
            t = (pts[i + 1] - pts[i - 1]).normalized()
        if t.length < 1e-6:
            t = Vector((0.0, 0.0, -1.0))
        lat = prev_lat - t * prev_lat.dot(t)
        if lat.length < 1e-4:
            ref = Vector((0.0, 1.0, 0.0)) if abs(t.y) < 0.85 else Vector((1.0, 0.0, 0.0))
            lat = ref - t * ref.dot(t)
        lat.normalize()
        fore = lat.cross(t).normalized()
        prev_lat = lat
        ring = []
        for s in range(seg):
            a = s * math.tau / seg
            v_pos = p + fore * (rx * math.cos(a)) + lat * (ry * math.sin(a))
            ring.append(bm.verts.new(v_pos))
        rings.append(ring)

    faces = []
    u0_r, u1_r = uv_u_range
    v0_r, v1_r = uv_v_range
    for i in range(n_pts - 1):
        r0, r1 = rings[i], rings[i + 1]
        u0 = u0_r + (u1_r - u0_r) * (cum[i] / tot)
        u1 = u0_r + (u1_r - u0_r) * (cum[i + 1] / tot)
        for s in range(seg):
            sn = (s + 1) % seg
            v0 = v0_r + (v1_r - v0_r) * (s / seg)
            v1 = v0_r + (v1_r - v0_r) * ((s + 1) / seg)
            f = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            f.material_index = mi
            f.smooth = smooth
            faces.append(f)
            for lp, uv in zip(f.loops, ((u0, v0), (u0, v1), (u1, v1), (u1, v0))):
                lp[uv_layer].uv = uv

    if cap_start:
        f = bm.faces.new(rings[0][::-1])
        f.material_index = mi
        f.smooth = False
        faces.append(f)
        for lp in f.loops:
            lp[uv_layer].uv = (u0_r, 0.5)
    if cap_end:
        f = bm.faces.new(rings[-1])
        f.material_index = mi
        f.smooth = False
        faces.append(f)
        for lp in f.loops:
            lp[uv_layer].uv = (u1_r, 0.5)

    bmesh.ops.recalc_face_normals(bm, faces=faces)


def _add_sculpted_ear(bm, uv_layer, mi_out, mi_in, base, length, width, thickness, yaw, pitch, roll, cup=0.35, droop=0.12):
    """Add a smooth, cupped, leaf-shaped mammalian ear anchored at `base`."""
    import bmesh
    from mathutils import Euler, Vector

    rot = Euler((roll, pitch, yaw), "XYZ").to_matrix()
    b_v = Vector(base)
    n_l = 5
    n_w = 4
    grid_out = []
    grid_in = []
    for i in range(n_l + 1):
        u = i / n_l
        # Broad leaf silhouette tapering cleanly to base & rounded tip
        hw = width * 0.5 * math.sin(math.pi * (0.14 + 0.84 * u)) ** 0.72
        if u > 0.98:
            hw = 0.002
        row_o, row_i = [], []
        for j in range(n_w + 1):
            v = -1.0 + 2.0 * (j / n_w)  # -1..+1 across ear width
            lx = u * length
            ly = v * hw
            # Cupping along cross-section + slight longitudinal droop
            cup_z = cup * hw * (v * v - 0.5) - droop * length * (u * u)
            th = thickness * (1.0 - 0.65 * u) * max(0.25, 1.0 - 0.75 * v * v)
            p_o = b_v + rot @ Vector((lx, ly, cup_z - th * 0.5))
            p_i = b_v + rot @ Vector((lx, ly, cup_z + th * 0.5))
            row_o.append(bm.verts.new(p_o))
            row_i.append(bm.verts.new(p_i))
        grid_out.append(row_o)
        grid_in.append(row_i)

    faces = []
    for i in range(n_l):
        u0, u1 = i / n_l, (i + 1) / n_l
        for j in range(n_w):
            v0, v1 = j / n_w, (j + 1) / n_w
            fo = bm.faces.new((grid_out[i][j], grid_out[i + 1][j], grid_out[i + 1][j + 1], grid_out[i][j + 1]))
            fo.material_index = mi_out
            fo.smooth = True
            faces.append(fo)
            for lp, uv in zip(fo.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                lp[uv_layer].uv = uv
            fi = bm.faces.new((grid_in[i][j], grid_in[i][j + 1], grid_in[i + 1][j + 1], grid_in[i + 1][j]))
            fi.material_index = mi_in
            fi.smooth = True
            faces.append(fi)
            for lp, uv in zip(fi.loops, ((u0, v0), (u0, v1), (u1, v1), (u1, v0))):
                lp[uv_layer].uv = uv
    # Stitch rim edges cleanly
    for i in range(n_l):
        for edge_j, flip in ((0, False), (n_w, True)):
            quad = (
                (grid_out[i][edge_j], grid_in[i][edge_j], grid_in[i + 1][edge_j], grid_out[i + 1][edge_j])
                if not flip else
                (grid_out[i][edge_j], grid_out[i + 1][edge_j], grid_in[i + 1][edge_j], grid_in[i][edge_j])
            )
            fr = bm.faces.new(quad)
            fr.material_index = mi_out
            fr.smooth = True
            faces.append(fr)
            for lp in fr.loops:
                lp[uv_layer].uv = (i / n_l, 0.5)
    for j in range(n_w):
        for edge_i, flip in ((0, True), (n_l, False)):
            quad = (
                (grid_out[edge_i][j], grid_in[edge_i][j], grid_in[edge_i][j + 1], grid_out[edge_i][j + 1])
                if not flip else
                (grid_out[edge_i][j], grid_out[edge_i][j + 1], grid_in[edge_i][j + 1], grid_in[edge_i][j])
            )
            fr = bm.faces.new(quad)
            fr.material_index = mi_out
            fr.smooth = True
            faces.append(fr)
            for lp in fr.loops:
                lp[uv_layer].uv = (0.5, j / n_w)
    bmesh.ops.recalc_face_normals(bm, faces=faces)


def _add_cloven_hoof(bm, uv_layer, mi, cx, cy, size=1.0, yaw=0.0, dew=True):
    """Two wedge-shaped claws (sloped dorsal wall, low heel bulb, flat facing inner walls) on z = 0, toes along +X.

    size 1.0 is a cow (13 cm long, 7.5 cm at the toe); sheep ~0.45, pigs ~0.55."""
    import bmesh

    ca, sa = math.cos(yaw), math.sin(yaw)
    n_pt = 10
    h_toe, h_heel, setback = 0.075 * size, 0.034 * size, 0.042 * size
    ax, by = 0.062 * size, 0.029 * size

    def world(lx, ly, z):
        return bm.verts.new((cx + lx * ca - ly * sa, cy + lx * sa + ly * ca, z))

    for side in (-1.0, 1.0):
        y0 = side * (0.032 * size)
        rings = []
        for t, z_of, shrink in ((0.0, 0.0, 0.95), (0.08, None, 1.0), (0.55, None, 0.97), (1.0, None, 0.86)):
            ring = []
            for i in range(n_pt):
                u = i * math.tau / n_pt
                cu, su = math.cos(u), math.sin(u)
                front = max(cu, 0.0)
                lx = ax * cu + 0.006 * size
                ly = by * su * (1.0 - 0.42 * front)
                if su * side < 0.0:  # inner (axial) wall faces the other claw: flatter
                    ly *= 0.55
                ly -= side * 0.010 * size * front * front  # toes turn slightly inward
                h = h_heel + (h_toe - h_heel) * (0.5 + 0.5 * cu)
                z = 0.0 if z_of == 0.0 else t * h
                lx -= setback * t * front  # sloped dorsal wall
                ring.append(world(lx * shrink, y0 + ly * shrink, z))
            rings.append(ring)
        faces = []
        for k in range(len(rings) - 1):
            r0, r1 = rings[k], rings[k + 1]
            for i in range(n_pt):
                j = (i + 1) % n_pt
                f = bm.faces.new((r0[i], r0[j], r1[j], r1[i]))
                f.material_index, f.smooth = mi, True
                faces.append(f)
                for lp, uv in zip(f.loops, ((i / n_pt, k / 3), ((i + 1) / n_pt, k / 3), ((i + 1) / n_pt, (k + 1) / 3),
                                            (i / n_pt, (k + 1) / 3))):
                    lp[uv_layer].uv = uv
        for ring, flip in ((rings[0], True), (rings[-1], False)):
            f = bm.faces.new(ring[::-1] if flip else ring)
            f.material_index, f.smooth = mi, False
            faces.append(f)
            for lp in f.loops:
                lp[uv_layer].uv = (0.5, 0.5)
        bmesh.ops.recalc_face_normals(bm, faces=faces)
        if dew:
            p0 = (cx + (-0.085 * ca - side * 0.026 * sa) * size, cy + (-0.085 * sa + side * 0.026 * ca) * size, 0.112 * size)
            p1 = (cx + (-0.10 * ca - side * 0.030 * sa) * size, cy + (-0.10 * sa + side * 0.030 * ca) * size, 0.086 * size)
            _add_tapered_limb(bm, uv_layer, mi, [(p0, 0.012 * size, 0.011 * size), (p1, 0.006 * size, 0.005 * size)],
                              seg=6, cap_start=True, cap_end=True)


def _add_uv_ellipsoid(bm, uv_layer, mi, center, radii, rot_euler=(0.0, 0.0, 0.0), seg_u=12, seg_v=8, smooth=True):
    """Add a smooth UV-mapped ellipsoid (for glossy eyes, nostrils, udder lobes, switch tufts)."""
    import bmesh
    from mathutils import Euler, Vector

    c = Vector(center)
    rx, ry, rz = radii
    rot = Euler(rot_euler, "XYZ").to_matrix()
    rings = []
    for iv in range(1, seg_v):
        phi = -math.pi * 0.5 + math.pi * (iv / seg_v)
        cp, sp = math.cos(phi), math.sin(phi)
        ring = []
        for iu in range(seg_u):
            th = iu * math.tau / seg_u
            p = c + rot @ Vector((rx * cp * math.cos(th), ry * cp * math.sin(th), rz * sp))
            ring.append(bm.verts.new(p))
        rings.append(ring)
    v_bot = bm.verts.new(c + rot @ Vector((0.0, 0.0, -rz)))
    v_top = bm.verts.new(c + rot @ Vector((0.0, 0.0, rz)))
    faces = []
    for iu in range(seg_u):
        iun = (iu + 1) % seg_u
        u0, u1 = iu / seg_u, (iu + 1) / seg_u
        fb = bm.faces.new((v_bot, rings[0][iun], rings[0][iu]))
        fb.material_index = mi
        fb.smooth = smooth
        faces.append(fb)
        for lp, uv in zip(fb.loops, (((u0 + u1) * 0.5, 0.0), (u1, 1.0 / seg_v), (u0, 1.0 / seg_v))):
            lp[uv_layer].uv = uv
        ft = bm.faces.new((v_top, rings[-1][iu], rings[-1][iun]))
        ft.material_index = mi
        ft.smooth = smooth
        faces.append(ft)
        for lp, uv in zip(ft.loops, (((u0 + u1) * 0.5, 1.0), (u0, 1.0 - 1.0 / seg_v), (u1, 1.0 - 1.0 / seg_v))):
            lp[uv_layer].uv = uv
    for iv in range(len(rings) - 1):
        r0, r1 = rings[iv], rings[iv + 1]
        v0, v1 = (iv + 1) / seg_v, (iv + 2) / seg_v
        for iu in range(seg_u):
            iun = (iu + 1) % seg_u
            u0, u1 = iu / seg_u, (iu + 1) / seg_u
            fq = bm.faces.new((r0[iu], r0[iun], r1[iun], r1[iu]))
            fq.material_index = mi
            fq.smooth = smooth
            faces.append(fq)
            for lp, uv in zip(fq.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                lp[uv_layer].uv = uv
    bmesh.ops.recalc_face_normals(bm, faces=faces)


def _finalize_organic_bm(bm, mats, name, coll):
    bm.normal_update()
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    return ob


# ---- SDF anatomy sculpting & surface baking (ticket 36, anatomy pass) -------------------------------------------------
#
# An animal body is a signed-distance field on a regular grid: bones, muscles, fat and fleece are smooth-unioned
# ellipsoids and round cones, so muscle groups blend like real ones instead of reading as lofted tubes. OpenVDB (bundled
# with Blender) polygonises the zero set, the Decimate modifier cuts it to the triangle budget, and the SDF gradient
# becomes the shading normals. Coat patterns, AO and the full-resolution SDF normal are evaluated in 3D at every texel
# of a Smart UV atlas, so they bake seamlessly into plain glTF PBR textures (no shader nodes survive or are needed).

def _smin(a, b, k):
    """Polynomial smooth minimum (blend radius k metres)."""
    import numpy as np
    if k <= 0.0:
        return np.minimum(a, b)
    h = np.clip(0.5 + 0.5 * (b - a) / k, 0.0, 1.0)
    return b + (a - b) * h - k * h * (1.0 - h)


def _frame(axis):
    """Orthonormal frame (x along `axis`, y as lateral as possible, z completing it)."""
    from mathutils import Vector
    x = Vector(axis).normalized()
    ref = Vector((0.0, 1.0, 0.0)) if abs(x.y) < 0.9 else Vector((1.0, 0.0, 0.0))
    y = (ref - x * x.dot(ref)).normalized()
    return x, y, x.cross(y)


class _Sculpt:
    """Signed-distance sculpt on a regular grid (negative inside) with a per-voxel part label."""

    def __init__(self, lo, hi, h):
        import numpy as np
        self.h = float(h)
        self.lo = np.asarray(lo, dtype=np.float32)
        self.n = tuple(int(math.ceil((hi[i] - lo[i]) / h)) + 1 for i in range(3))
        self.d = np.full(self.n, 1.0, dtype=np.float32)
        self.lab = np.zeros(self.n, dtype=np.uint8)
        self.ax = [self.lo[i] + np.arange(self.n[i], dtype=np.float32) * self.h for i in range(3)]

    def _apply(self, fn, bmin, bmax, k, label, sub):
        import numpy as np
        m = k + 2.0 * self.h
        sl = []
        for i in range(3):
            i0 = max(0, int((bmin[i] - m - self.lo[i]) / self.h))
            i1 = min(self.n[i], int(math.ceil((bmax[i] + m - self.lo[i]) / self.h)) + 1)
            if i1 <= i0:
                return
            sl.append(slice(i0, i1))
        sl = tuple(sl)
        dp = np.broadcast_to(fn(self.ax[0][sl[0]][:, None, None], self.ax[1][sl[1]][None, :, None],
                                self.ax[2][sl[2]][None, None, :]), self.d[sl].shape)
        cur = self.d[sl]
        if sub:
            self.d[sl] = -_smin(-cur, dp, k)
            return
        if label is not None:
            self.lab[sl] = np.where(dp < cur, np.uint8(label), self.lab[sl])
        self.d[sl] = _smin(cur, dp, k)

    def ell(self, c, r, axis=(1.0, 0.0, 0.0), k=0.03, label=None, sub=False):
        """Ellipsoid with radii r = (along axis, lateral, third)."""
        import numpy as np
        ex, ey, ez = _frame(axis)
        r0, r1, r2 = (float(v) for v in r)

        def fn(X, Y, Z):
            dx, dy, dz = X - c[0], Y - c[1], Z - c[2]
            px = (dx * ex.x + dy * ex.y + dz * ex.z) / r0
            py = (dx * ey.x + dy * ey.y + dz * ey.z) / r1
            pz = (dx * ez.x + dy * ez.y + dz * ez.z) / r2
            k0 = np.sqrt(px * px + py * py + pz * pz)
            k1 = np.sqrt((px / r0) ** 2 + (py / r1) ** 2 + (pz / r2) ** 2)
            return k0 * (k0 - 1.0) / np.maximum(k1, 1e-6)

        R = max(r0, r1, r2)
        self._apply(fn, [c[i] - R for i in range(3)], [c[i] + R for i in range(3)], k, label, sub)

    def cone(self, a, b, ra, rb, k=0.03, label=None, sub=False):
        """Round cone (capsule with radius ra at a and rb at b)."""
        import numpy as np
        ba = [b[i] - a[i] for i in range(3)]
        l2 = ba[0] ** 2 + ba[1] ** 2 + ba[2] ** 2
        rr = ra - rb
        a2 = l2 - rr * rr
        il2 = 1.0 / l2
        srr = math.copysign(1.0, rr) * rr * rr

        def fn(X, Y, Z):
            px, py, pz = X - a[0], Y - a[1], Z - a[2]
            y = px * ba[0] + py * ba[1] + pz * ba[2]
            z = y - l2
            qx, qy, qz = px * l2 - ba[0] * y, py * l2 - ba[1] * y, pz * l2 - ba[2] * y
            x2 = qx * qx + qy * qy + qz * qz
            y2, z2 = y * y * l2, z * z * l2
            kk = srr * x2
            d_b = np.sqrt(x2 + z2) * il2 - rb
            d_a = np.sqrt(x2 + y2) * il2 - ra
            d_s = (np.sqrt(np.maximum(x2 * a2 * il2, 0.0)) + y * rr) * il2 - ra
            return np.where(np.sign(z) * a2 * z2 > kk, d_b, np.where(np.sign(y) * a2 * y2 < kk, d_a, d_s))

        R = max(ra, rb)
        self._apply(fn, [min(a[i], b[i]) - R for i in range(3)], [max(a[i], b[i]) + R for i in range(3)], k, label, sub)

    def chain(self, pts, k=0.03, label=None):
        """Round cones through [(point, radius), ...]."""
        for (p0, r0), (p1, r1) in zip(pts, pts[1:]):
            self.cone(p0, p1, r0, r1, k=k, label=label)

    def warp(self, fn, band=0.04):
        """Displace the surface: d += fn(P, label) for voxels within `band` of it (positive pushes inward)."""
        import numpy as np
        idx = np.nonzero(np.abs(self.d) < band)
        P = np.stack([self.ax[0][idx[0]], self.ax[1][idx[1]], self.ax[2][idx[2]]], axis=-1)
        self.d[idx] += fn(P, self.lab[idx]).astype(np.float32)

    def sample(self, P, grid=None):
        """Trilinear samples of the distance (or another grid) at world points P (n, 3)."""
        import numpy as np
        from scipy import ndimage
        g = self.d if grid is None else grid
        coords = ((P - self.lo[None, :]) / self.h).T
        return ndimage.map_coordinates(g, coords, order=1, mode="nearest").astype(np.float32)

    def normals(self, P, eps=None):
        import numpy as np
        e = self.h if eps is None else eps
        g = np.stack([self.sample(P + o) - self.sample(P - o) for o in np.eye(3, dtype=np.float32) * e], axis=-1)
        return g / np.maximum(np.linalg.norm(g, axis=-1, keepdims=True), 1e-8)

    def labels(self, P):
        import numpy as np
        ijk = np.clip(np.round((P - self.lo[None, :]) / self.h).astype(np.int64), 0, np.array(self.n) - 1)
        return self.lab[ijk[:, 0], ijk[:, 1], ijk[:, 2]]

    def ao(self, P, N, steps=None):
        """SDF ambient occlusion: how much nearby anatomy closes in along the normal (1 = open). Probe distances scale
        with the grid step (a cow at h = 11 mm probes 1.5-25 cm)."""
        import numpy as np
        if steps is None:
            steps = tuple(self.h * m for m in (1.36, 3.64, 7.27, 13.6, 22.7))
        occ = np.zeros(len(P), dtype=np.float32)
        wsum = 0.0
        for i, s in enumerate(steps):
            w = 0.62 ** i
            occ += w * np.clip((s - self.sample(P + N * s)) / s, 0.0, 1.0)
            wsum += w
        return np.clip(1.0 - occ / wsum * 1.6, 0.0, 1.0)


def _hash3(ix, iy, iz, seed):
    import numpy as np
    h = (ix.astype(np.uint32) * np.uint32(0x8DA6B343)) ^ (iy.astype(np.uint32) * np.uint32(0xD8163841)) \
        ^ (iz.astype(np.uint32) * np.uint32(0xCB1AB31F)) ^ np.uint32((seed * 0x9E3779B1) & 0xFFFFFFFF)
    h ^= h >> np.uint32(13)
    h *= np.uint32(0x5BD1E995)
    h ^= h >> np.uint32(15)
    return (h & np.uint32(0xFFFFFF)).astype(np.float32) / float(0xFFFFFF)


def _vnoise3(P, freq, seed):
    """Smooth 3D value noise in [0, 1] at points P (n, 3)."""
    import numpy as np
    q = P * np.float32(freq)
    i = np.floor(q)
    f = q - i
    i = i.astype(np.int64)
    u = f * f * (3.0 - 2.0 * f)
    out = np.zeros(len(P), dtype=np.float32)
    for dx in (0, 1):
        wx = u[:, 0] if dx else 1.0 - u[:, 0]
        for dy in (0, 1):
            wy = wx * (u[:, 1] if dy else 1.0 - u[:, 1])
            for dz in (0, 1):
                w = wy * (u[:, 2] if dz else 1.0 - u[:, 2])
                out += w * _hash3(i[:, 0] + dx, i[:, 1] + dy, i[:, 2] + dz, seed)
    return out


def _fbm3(P, freq, octaves, seed, gain=0.5):
    """3D fBm in roughly [0, 1] (centred on 0.5)."""
    s, a, norm = 0.0, 1.0, 0.0
    for o in range(octaves):
        s = s + a * _vnoise3(P, freq * (2.03 ** o), seed + 101 * o)
        norm += a
        a *= gain
    return s / norm


def _worley3(P, freq, seed):
    """3D cellular noise at points P (n, 3): F1, F2 (cell units), offset from the nearest feature point (cell units)
    and that cell's random id in [0, 1]. F2 - F1 is ~0 along cell borders (wool lock creases, feather edges)."""
    import numpy as np
    q = P * np.float32(freq)
    base = np.floor(q).astype(np.int64)
    n = len(P)
    f1 = np.full(n, 9.0, dtype=np.float32)
    f2 = np.full(n, 9.0, dtype=np.float32)
    off = np.zeros((n, 3), dtype=np.float32)
    cid = np.zeros(n, dtype=np.float32)
    for dx in (-1, 0, 1):
        for dy in (-1, 0, 1):
            for dz in (-1, 0, 1):
                c = base + np.array((dx, dy, dz))
                hc = _hash3(c[:, 0], c[:, 1], c[:, 2], seed)
                jit = np.stack([hc, (hc * 251.0) % 1.0, (hc * 4093.0) % 1.0], axis=-1)
                d = (q - c - jit).astype(np.float32)
                r = np.linalg.norm(d, axis=-1)
                nearer = r < f1
                f2 = np.where(nearer, f1, np.minimum(f2, r))
                f1 = np.where(nearer, r, f1)
                off[nearer] = d[nearer]
                cid = np.where(nearer, (hc * 65537.0) % 1.0, cid)
    return f1, f2, off, cid


def _aniso(P, flow, f_across, f_along):
    """Stretch points so noise sampled there streaks along the unit `flow` vectors (hair, feather barbs)."""
    import numpy as np
    along = np.sum(P * flow, axis=-1, keepdims=True)
    return P * np.float32(f_across) + flow * along * np.float32(f_along - f_across)


def _smooth(e0, e1, x):
    import numpy as np
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def _with_temp_scene(ob, fn):
    """Run fn(scene) with `ob` linked into a throwaway scene, so modifiers and edit-mode ops work wherever the
    caller keeps its (possibly hidden) library collections."""
    sc = bpy.data.scenes.new("_rural_sculpt_tmp")
    sc.collection.objects.link(ob)
    try:
        return fn(sc)
    finally:
        sc.collection.objects.unlink(ob)
        bpy.data.scenes.remove(sc)


def _sculpt_mesh(sc, name, target_tris):
    """Polygonise the sculpt's zero set (OpenVDB), decimate to ~target_tris and Smart-UV-project it."""
    import numpy as np
    import openvdb

    g = openvdb.FloatGrid(1.0)
    g.copyFromArray(sc.d)
    pts, quads = g.convertToQuads(0.0)
    pts = sc.lo[None, :] + pts.astype(np.float32) * np.float32(sc.h)
    quads = quads.astype(np.int32)  # wound outward for a negative-inside field

    raw = bpy.data.meshes.new(f"{name} raw")
    raw.vertices.add(len(pts))
    raw.vertices.foreach_set("co", pts.ravel())
    raw.loops.add(quads.size)
    raw.loops.foreach_set("vertex_index", quads.ravel())
    raw.polygons.add(len(quads))
    raw.polygons.foreach_set("loop_start", np.arange(0, quads.size, 4, dtype=np.int32))
    raw.update(calc_edges=True)

    ob = bpy.data.objects.new(f"{name} raw", raw)
    mod = ob.modifiers.new("Decimate", "DECIMATE")
    mod.ratio = min(1.0, target_tris / max(1.0, 2.0 * len(quads)))
    mod.use_collapse_triangulate = True

    def _decimate(scene):
        with bpy.context.temp_override(scene=scene, view_layer=scene.view_layers[0]):
            dg = bpy.context.evaluated_depsgraph_get()
            return bpy.data.meshes.new_from_object(ob.evaluated_get(dg))

    me = _with_temp_scene(ob, _decimate)
    bpy.data.objects.remove(ob)
    bpy.data.meshes.remove(raw)
    me.name = name

    me.polygons.foreach_set("select", np.ones(len(me.polygons), dtype=bool))
    me.uv_layers.new(name="UVMap")
    uv_ob = bpy.data.objects.new(f"{name} uv", me)

    def _unwrap(scene):
        vl = scene.view_layers[0]
        with bpy.context.temp_override(scene=scene, view_layer=vl, active_object=uv_ob, object=uv_ob,
                                       selected_objects=[uv_ob], selected_editable_objects=[uv_ob]):
            vl.objects.active = uv_ob
            bpy.ops.object.mode_set(mode="EDIT")
            with bpy.context.temp_override(edit_object=uv_ob):
                bpy.ops.uv.smart_project(angle_limit=math.radians(72.0), island_margin=0.006, area_weight=0.0,
                                         correct_aspect=True, scale_to_bounds=False)
            bpy.ops.object.mode_set(mode="OBJECT")

    _with_temp_scene(uv_ob, _unwrap)
    bpy.data.objects.remove(uv_ob)
    return me


def _surface_texels(me, size):
    """Rasterise the UV atlas: per covered texel its triangle, 3D position, interpolated vertex normal and tangent frame.

    Row 0 is the top of the image (v = 1), matching the PNG writers and Blender's image orientation."""
    import numpy as np

    me.calc_loop_triangles()
    nt = len(me.loop_triangles)
    tl = np.empty(nt * 3, dtype=np.int32)
    tv = np.empty(nt * 3, dtype=np.int32)
    me.loop_triangles.foreach_get("loops", tl)
    me.loop_triangles.foreach_get("vertices", tv)
    tl, tv = tl.reshape(nt, 3), tv.reshape(nt, 3)
    uv = np.empty(len(me.loops) * 2, dtype=np.float32)
    me.uv_layers.active.data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    co = np.empty(len(me.vertices) * 3, dtype=np.float32)
    me.vertices.foreach_get("co", co)
    co = co.reshape(-1, 3)

    tuv = uv[tl]  # (nt, 3, 2)
    px = tuv[:, :, 0] * size - 0.5
    py = (1.0 - tuv[:, :, 1]) * size - 0.5
    tid = np.full((size, size), -1, dtype=np.int32)
    bary = np.zeros((size, size, 3), dtype=np.float32)
    for t in range(nt):
        x0, x1, x2 = px[t]
        y0, y1, y2 = py[t]
        den = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(den) < 1e-10:
            continue
        c0, c1 = max(0, int(math.floor(min(x0, x1, x2)))), min(size - 1, int(math.ceil(max(x0, x1, x2))))
        r0, r1 = max(0, int(math.floor(min(y0, y1, y2)))), min(size - 1, int(math.ceil(max(y0, y1, y2))))
        X = np.arange(c0, c1 + 1, dtype=np.float32)[None, :]
        Y = np.arange(r0, r1 + 1, dtype=np.float32)[:, None]
        w0 = ((y1 - y2) * (X - x2) + (x2 - x1) * (Y - y2)) / den
        w1 = ((y2 - y0) * (X - x2) + (x0 - x2) * (Y - y2)) / den
        w2 = 1.0 - w0 - w1
        inside = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
        if not inside.any():
            continue
        blk = tid[r0:r1 + 1, c0:c1 + 1]
        blk[inside] = t
        bb = bary[r0:r1 + 1, c0:c1 + 1]
        bb[inside] = np.stack([w0, w1, w2], axis=-1)[inside]

    mask = tid >= 0
    t = tid[mask]
    b = bary[mask]
    P = np.einsum("ni,nij->nj", b, co[tv[t]])

    # Per-triangle tangent (dP/du) and bitangent (dP/dv) in Blender's UV convention.
    p0, p1, p2 = co[tv[:, 0]], co[tv[:, 1]], co[tv[:, 2]]
    e1, e2 = p1 - p0, p2 - p0
    d1, d2 = tuv[:, 1] - tuv[:, 0], tuv[:, 2] - tuv[:, 0]
    det = d1[:, 0] * d2[:, 1] - d2[:, 0] * d1[:, 1]
    det = np.where(np.abs(det) < 1e-12, 1e-12, det)
    T = (e1 * d2[:, 1:2] - e2 * d1[:, 1:2]) / det[:, None]
    B = (e2 * d1[:, 0:1] - e1 * d2[:, 0:1]) / det[:, None]
    return {"mask": mask, "tri": t, "bary": b, "P": P, "T": T[t], "B": B[t], "tv": tv[t], "area": float(
        0.5 * np.linalg.norm(np.cross(e1, e2), axis=-1).sum())}


def _fill_gutters(img, mask):
    """Copy the nearest covered texel into every uncovered one so bilinear/mip filtering never bleeds background."""
    from scipy import ndimage
    _, (ri, ci) = ndimage.distance_transform_edt(~mask, return_indices=True)
    return img[ri, ci]


def _bake_surface(sc, me, vnorm, size, shade):
    """Bake (base_lin, ao, rough, metal, normal) maps for a sculpted body.

    `shade(P, N, lab, ao)` returns (base_lin (n, 3), rough (n,), micro_height (n,) metres). The normal map carries the
    full-resolution SDF normal (detail the decimated mesh lost) plus the micro height, in the tangent frame of the
    interpolated vertex normals that the renderer uses."""
    import numpy as np
    import bake as BAKE

    tx = _surface_texels(me, size)
    mask, P = tx["mask"], tx["P"]
    Ng = np.einsum("ni,nij->nj", tx["bary"], vnorm[tx["tv"]])
    Ng /= np.maximum(np.linalg.norm(Ng, axis=-1, keepdims=True), 1e-8)
    Nf = sc.normals(P)
    lab = sc.labels(P)
    ao = sc.ao(P, Nf)
    base, rough, micro = shade(P, Nf, lab, ao)

    def img(vals, ch):
        out = np.zeros((size, size, ch) if ch > 1 else (size, size), dtype=np.float32)
        out[mask] = vals
        return _fill_gutters(out, mask)

    # Tangent-space normal of the SDF surface, then micro relief on top (texel-space slope, RNM blend).
    T = tx["T"] - Ng * np.sum(tx["T"] * Ng, axis=-1, keepdims=True)
    T /= np.maximum(np.linalg.norm(T, axis=-1, keepdims=True), 1e-8)
    Bs = np.cross(Ng, T)
    Bs *= np.where(np.sum(Bs * tx["B"], axis=-1, keepdims=True) < 0.0, -1.0, 1.0)
    n_ts = np.stack([np.sum(Nf * T, -1), np.sum(Nf * Bs, -1), np.sum(Nf * Ng, -1)], axis=-1)
    n_ts /= np.maximum(np.linalg.norm(n_ts, axis=-1, keepdims=True), 1e-8)
    texel = math.sqrt(tx["area"] / max(1, int(mask.sum())))
    micro_n = BAKE._height_to_normal(img(micro, 1), texel * size, texel * size, strength=1.0)
    nrm = BAKE._blend_normals_rnm(img(n_ts, 3), micro_n)
    return img(base, 3), img(ao, 1), img(rough, 1), np.zeros((size, size), dtype=np.float32), nrm


def _code_key(co):
    """Bytecode, names and constants of a function (recursing into nested code), without its file path or line
    numbers, so a texture cache key changes when the shading changes but not when unrelated code moves."""
    parts = [co.co_code, repr(co.co_names).encode()]
    for c in co.co_consts:
        parts.append(_code_key(c) if hasattr(c, "co_code") else repr(c).encode())
    return b"".join(parts)


def _deps_key(roots, *params):
    """Cache key of a build: `params`, the Blender version (OpenVDB, Decimate, Smart UV, numpy and Python live there)
    and the bytecode, default arguments and closure values of `roots` and of every function, class and constant of
    this module they reach by name. Editing code the build runs changes the key; editing unrelated code does not."""
    import hashlib

    def names(co):
        out = set(co.co_names)
        for c in co.co_consts:
            if hasattr(c, "co_code"):
                out |= names(c)
        return out

    found, seen, todo = [repr((bpy.app.version_string, params)).encode()], set(), list(roots)
    while todo:
        ob = todo.pop()
        if id(ob) in seen:
            continue
        seen.add(id(ob))
        if isinstance(ob, type):
            todo += [v for v in vars(ob).values() if hasattr(v, "__code__")]
            continue
        found.append(_code_key(ob.__code__) + repr((ob.__defaults__, ob.__kwdefaults__)).encode())
        for cell in ob.__closure__ or ():
            v = cell.cell_contents
            if hasattr(v, "__code__") or isinstance(v, type):
                todo.append(v)
            else:
                found.append(repr(v).encode())
        for n in sorted(names(ob.__code__)):
            g = globals().get(n)
            if hasattr(g, "__code__") or isinstance(g, type):
                if getattr(g, "__module__", None) == __name__:
                    todo.append(g)
            elif isinstance(g, (bool, int, float, str, tuple)):
                found.append(f"{n}={g!r}".encode())
    return hashlib.sha1(b"\0".join(sorted(found))).hexdigest()[:12]


# Mesh attribute type -> (components, foreach_get/set key, numpy dtype).
_ATTR_IO = {"FLOAT": (1, "value", "f4"), "INT": (1, "value", "i4"), "INT8": (1, "value", "i4"),
            "BOOLEAN": (1, "value", "?"), "FLOAT2": (2, "vector", "f4"), "FLOAT_VECTOR": (3, "vector", "f4"),
            "INT32_2D": (2, "value", "i4"), "INT16_2D": (2, "value", "i4"), "FLOAT_COLOR": (4, "color", "f4"),
            "BYTE_COLOR": (4, "color", "f4")}


def _save_mesh(path, me, **meta):
    """Write every attribute of `me` (topology, UVs, custom normals, material indices, sharp flags) plus `meta`
    strings to an .npz that _load_mesh turns back into the identical mesh. Selection state is skipped."""
    import os
    import numpy as np

    arrs = {"counts": np.array([len(me.vertices), len(me.edges), len(me.loops), len(me.polygons)], np.int64)}
    arrs["loop_start"] = np.empty(len(me.polygons), np.int32)
    me.polygons.foreach_get("loop_start", arrs["loop_start"])
    for a in me.attributes:
        if a.name.startswith((".select", ".uv_select")):
            continue
        if a.data_type not in _ATTR_IO:
            return  # an attribute this cache can't carry: never write a lossy entry
        w, prop, dt = _ATTR_IO[a.data_type]
        buf = np.empty(len(a.data) * w, dt)
        a.data.foreach_get(prop, buf)
        arrs[f"a:{a.domain}:{a.data_type}:{a.name}"] = buf
    arrs.update({f"m:{k}": np.array(v) for k, v in meta.items()})
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = f"{path}.{os.getpid()}.tmp"
    with open(tmp, "wb") as f:
        np.savez(f, **arrs)
    os.replace(tmp, path)


def _load_mesh(path, name):
    """(mesh, meta) rebuilt from a _save_mesh file, or (None, None) when there is none."""
    import os
    import numpy as np

    if not os.path.exists(path):
        return None, None
    d = np.load(path)
    nv, ne, nl, npoly = (int(x) for x in d["counts"])
    me = bpy.data.meshes.new(name)
    me.vertices.add(nv)
    me.edges.add(ne)
    me.loops.add(nl)
    me.polygons.add(npoly)
    me.polygons.foreach_set("loop_start", d["loop_start"])
    meta = {}
    for k in d.files:
        kind, _, rest = k.partition(":")
        if kind == "m":
            meta[rest] = str(d[k])
        elif kind == "a":
            domain, dtype, aname = rest.split(":", 2)
            a = me.attributes.get(aname) or me.attributes.new(aname, dtype, domain)
            a.data.foreach_set(_ATTR_IO[dtype][1], d[k])
    me.update()
    return me, meta


def _assemble_animal(sculpt, body_target, size, hide_name, hide_kwargs, parts, mats_extra, scale, coll, name):
    """Mesh + bake a sculpt, add bmesh detail parts (eyes, ears, hooves...) and return the finished animal object.

    `sculpt()` returns (sculpt grid, landmarks, shade); `parts(bm, uv_layer, landmarks)` adds the detail geometry, whose
    material indices start at 1 (`mats_extra`, in order). The finished mesh is cached next to the baked textures
    (key: _deps_key), so a warm build skips the sculpt, OpenVDB meshing, decimation and unwrap altogether."""
    import hashlib
    import os

    import bmesh
    import numpy as np
    import bake as BAKE

    def body():
        sc, lm, shade = sculpt()
        me = _sculpt_mesh(sc, f"{name} body", body_target)
        co = np.empty(len(me.vertices) * 3, dtype=np.float32)
        me.vertices.foreach_get("co", co)
        return sc, lm, shade, me, co, sc.normals(co.reshape(-1, 3))

    key = _deps_key([sculpt, parts, _assemble_animal], body_target, scale)
    path = os.path.join(BAKE.BAKED_DIR, f"{BAKE._slug(hide_name)}_{key}_mesh.npz")
    out, meta = _load_mesh(path, name)
    built = None
    if out is None:
        built = sc, lm, shade, me, co, vnorm = body()
        nb = len(me.vertices)
        uv = np.empty(len(me.loops) * 2, dtype=np.float32)
        me.uv_layers.active.data.foreach_get("uv", uv)
        # The atlas only fits this exact mesh + UV layout and shading code, so all three key the texture cache.
        meta = {"geo": hashlib.sha1(np.round(co, 4).tobytes() + np.round(uv, 5).tobytes()
                                    + _code_key(shade.__code__)).hexdigest()[:10]}

        bm = bmesh.new()
        bm.from_mesh(me)
        uv_layer = bm.loops.layers.uv.active
        for f in bm.faces:
            f.smooth = True
            f.material_index = 0
        parts(bm, uv_layer, lm)
        bm.normal_update()
        if scale != 1.0:
            bmesh.ops.scale(bm, vec=(scale, scale, scale), verts=bm.verts)
        out = bpy.data.meshes.new(name)
        bm.to_mesh(out)
        bm.free()

        # Body corners take the SDF gradient (smooth anatomy, no decimation facets); detail parts keep their own normals.
        loops_v = np.empty(len(out.loops), dtype=np.int32)
        out.loops.foreach_get("vertex_index", loops_v)
        cn = np.empty(len(out.loops) * 3, dtype=np.float32)
        out.corner_normals.foreach_get("vector", cn)
        cn = cn.reshape(-1, 3)
        on_body = loops_v < nb
        cn[on_body] = vnorm[loops_v[on_body]]
        out.normals_split_custom_set(cn)
        _save_mesh(path, out, **meta)

    def bake():
        # A cache hit whose textures are gone re-sculpts; the build is deterministic, so the atlas still fits.
        sc, lm, shade, me, _, vnorm = built or body()
        maps = _bake_surface(sc, me, vnorm, size, shade)
        if not built:
            bpy.data.meshes.remove(me)
        return maps

    kw = dict(hide_kwargs, tag=f"{hide_kwargs.get('tag', '')}:{meta['geo']}")
    hide = _baked_organic_mat(hide_name, bake, None, None, None, None, size=size, **kw)
    if built:
        bpy.data.meshes.remove(built[3])
    for m in [hide] + list(mats_extra):
        out.materials.append(m)

    ob = bpy.data.objects.new(name, out)
    coll.objects.link(ob)
    return ob


# ---- baked livestock & crop materials (ticket 36) --------------------------------------------------------------------

def _animal_common_mats():
    """Shared small anatomical PBR materials (eyes, hooves, horns, skin details)."""
    import numpy as np
    import bake as BAKE

    out = {}

    # Glossy dark-brown animal eye
    m = _cached_mat("Animal Eye")
    if m is None:
        sz = 64
        col = np.full((sz, sz, 3), (0.022, 0.016, 0.012), dtype=np.float32)
        ao = np.ones((sz, sz), dtype=np.float32)
        rough = np.full((sz, sz), 0.05, dtype=np.float32)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = np.zeros((sz, sz, 3), dtype=np.float32)
        nrm[:, :, 2] = 1.0
        m = _baked_organic_mat("Animal Eye", col, ao, rough, metal, nrm, coat=0.95, coat_rough=0.02, spec_level=0.85, normal_strength=0.1)
    out["eye"] = m

    # Dark keratin hoof / trotter
    m = _cached_mat("Animal Hoof")
    if m is None:
        sz = 128
        fib = BAKE._tileable_fbm(sz, base_freq=10, octaves=3, seed=401, stretch=(3.5, 0.4))
        col = np.array([0.055, 0.048, 0.042], dtype=np.float32).reshape(1, 1, 3) * (0.78 + 0.42 * fib[:, :, None])
        ao = np.clip(0.70 + 0.30 * fib, 0.45, 1.0)
        rough = np.clip(0.50 + (1.0 - fib) * 0.16, 0.38, 0.72)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(fib * 0.0025, 0.25, 0.25, strength=0.8)
        m = _baked_organic_mat("Animal Hoof", col, ao, rough, metal, nrm, normal_strength=0.65)
    out["hoof"] = m

    # Bone / keratin horn
    m = _cached_mat("Animal Horn")
    if m is None:
        sz = 128
        u = (np.arange(sz, dtype=np.float32) + 0.5) / sz
        v = (np.arange(sz, dtype=np.float32) + 0.5) / sz
        U, V = np.meshgrid(u, v)
        rings = 0.5 + 0.5 * np.sin(U * 38.0 * math.pi + BAKE._tileable_fbm(sz, 6, 2, 409) * 3.0)
        tip = np.clip((U - 0.55) / 0.45, 0.0, 1.0)[:, :, None]
        bone = np.array([0.52, 0.45, 0.33], dtype=np.float32).reshape(1, 1, 3)
        dark = np.array([0.16, 0.13, 0.09], dtype=np.float32).reshape(1, 1, 3)
        col = (bone * (1.0 - tip * 0.65) + dark * (tip * 0.65)) * (0.90 + 0.18 * rings[:, :, None])
        ao = np.clip(0.75 + 0.25 * rings, 0.55, 1.0)
        rough = np.clip(0.46 + (1.0 - rings) * 0.14, 0.35, 0.68)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(rings * 0.002, 0.2, 0.2, strength=0.9)
        m = _baked_organic_mat("Animal Horn", col, ao, rough, metal, nrm, normal_strength=0.65)
    out["horn"] = m

    return out


def _corn_mats():
    """Baked GLB-safe corn materials: cane stalk, alpha-masked veined leaf, ribbed husk, alpha-masked tassel."""
    import numpy as np
    import bake as BAKE

    st_m = _cached_mat("Corn Stalk PBR")
    lf_m = _cached_mat("Corn Leaf Alpha")
    hk_m = _cached_mat("Corn Husk PBR")
    ts_m = _cached_mat("Corn Tassel Alpha")

    if st_m is None:
        sz = 256
        u = (np.arange(sz, dtype=np.float32) + 0.5) / sz
        v = (np.arange(sz, dtype=np.float32) + 0.5) / sz
        U, V = np.meshgrid(u, v)
        fib = BAKE._tileable_fbm(sz, base_freq=18, octaves=3, seed=1103, stretch=(3.5, 0.25))
        node_band = np.exp(-((((V * 4.0) % 1.0) - 0.5) / 0.06) ** 2)
        base = np.array([0.13, 0.22, 0.062], dtype=np.float32).reshape(1, 1, 3)
        node_c = np.array([0.24, 0.28, 0.10], dtype=np.float32).reshape(1, 1, 3)
        col = (base * (1.0 - node_band[:, :, None] * 0.55) + node_c * (node_band[:, :, None] * 0.55)) * (0.86 + 0.26 * fib[:, :, None])
        ao = np.clip(0.75 + 0.25 * fib - node_band * 0.12, 0.50, 1.0)
        rough = np.clip(0.56 + (1.0 - fib) * 0.16, 0.42, 0.78)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(fib * 0.0016 + node_band * 0.0022, 0.3, 0.6, strength=0.9)
        st_m = _baked_organic_mat("Corn Stalk PBR", col, ao, rough, metal, nrm, normal_strength=0.65)

    if lf_m is None:
        sz = 512
        u = (np.arange(sz, dtype=np.float32) + 0.5) / sz  # 0..1 across width
        v = 1.0 - (np.arange(sz, dtype=np.float32) + 0.5) / sz  # 0 at base (bottom), 1 at tip (top)
        U, V = np.meshgrid(u, v)

        # Botanical corn blade silhouette with wavy ruffled margins & long acuminate tip
        du = np.abs(U - 0.5)
        wavy = 0.022 * np.sin(V * 24.0 * math.pi + 0.5) * np.sin(V * math.pi)
        sin_v = np.maximum(1e-6, np.sin(math.pi * (0.08 + 0.88 * V)))
        half_w = 0.45 * (sin_v ** 0.58) * (1.0 - 0.82 * (V ** 2.3)) + 0.02 + wavy
        half_w = np.clip(half_w, 0.0, 0.48)
        edge_dist = half_w - du
        # Soft anti-aliased alpha around 0.5 so glTF MASK cutoff=0.45 gives crisp botanical blade edges
        alpha = np.clip(0.5 + edge_dist / 0.024, 0.0, 1.0)
        alpha = np.where((V < 0.01) | (V > 0.992), 0.0, alpha)

        # Pale central midrib + parallel longitudinal venation + subtle tip yellowing
        midrib_w = 0.052 * (1.0 - 0.65 * V) + 0.008
        midrib = np.exp(-((du / np.maximum(midrib_w, 0.005)) ** 2))
        veins = 0.5 + 0.5 * np.sin(du * 120.0 * math.pi)
        var_n = BAKE._tileable_fbm(sz, base_freq=5, octaves=3, seed=1117)
        td = np.clip((V - 0.78) / 0.22, 0.0, 1.0)
        tip_dry = td * np.sqrt(td)

        green = np.array([0.088, 0.178, 0.042], dtype=np.float32).reshape(1, 1, 3)
        rib_c = np.array([0.27, 0.36, 0.14], dtype=np.float32).reshape(1, 1, 3)
        dry_c = np.array([0.28, 0.27, 0.09], dtype=np.float32).reshape(1, 1, 3)
        col = green * (0.84 + 0.24 * var_n[:, :, None] + 0.10 * veins[:, :, None])
        col = col * (1.0 - midrib[:, :, None] * 0.78) + rib_c * (midrib[:, :, None] * 0.78)
        col = col * (1.0 - tip_dry[:, :, None] * 0.42) + dry_c * (tip_dry[:, :, None] * 0.42)

        ao = np.clip(0.78 + 0.16 * veins + 0.06 * midrib, 0.60, 1.0)
        rough = np.clip(0.44 + (1.0 - veins) * 0.10 + tip_dry * 0.18, 0.34, 0.76)
        metal = np.zeros((sz, sz), dtype=np.float32)
        h = midrib * 0.0030 + veins * 0.0008
        nrm = BAKE._height_to_normal(h, 0.16, 0.85, strength=1.1)
        lf_m = _baked_organic_mat(
            "Corn Leaf Alpha", col, ao, rough, metal, nrm,
            alpha_map=alpha, alpha_cutoff=0.45, double_sided=True,
            transmission=0.14, ior=1.45, spec_level=0.55, normal_strength=0.75,
        )

    if hk_m is None:
        sz = 256
        u = (np.arange(sz, dtype=np.float32) + 0.5) / sz
        v = 1.0 - (np.arange(sz, dtype=np.float32) + 0.5) / sz
        U, V = np.meshgrid(u, v)
        ribs = 0.5 + 0.5 * np.sin(U * 48.0 * math.pi + BAKE._tileable_fbm(sz, 8, 2, 1129) * 2.0)
        tip = np.clip((V - 0.65) / 0.35, 0.0, 1.0)[:, :, None]
        g_husk = np.array([0.21, 0.29, 0.085], dtype=np.float32).reshape(1, 1, 3)
        d_husk = np.array([0.45, 0.37, 0.17], dtype=np.float32).reshape(1, 1, 3)
        col = (g_husk * (1.0 - tip * 0.72) + d_husk * (tip * 0.72)) * (0.86 + 0.26 * ribs[:, :, None])
        ao = np.clip(0.72 + 0.28 * ribs, 0.50, 1.0)
        rough = np.clip(0.68 + tip[:, :, 0] * 0.16, 0.55, 0.90)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(ribs * 0.0018, 0.22, 0.30, strength=1.0)
        hk_m = _baked_organic_mat("Corn Husk PBR", col, ao, rough, metal, nrm, normal_strength=0.75)

    if ts_m is None:
        sz = 256
        u = (np.arange(sz, dtype=np.float32) + 0.5) / sz
        v = 1.0 - (np.arange(sz, dtype=np.float32) + 0.5) / sz
        U, V = np.meshgrid(u, v)
        du = np.abs(U - 0.5)
        # Central panicle rachis + feathery alternating spikelet clusters
        stem_m = np.clip((0.045 * (1.0 - 0.55 * V) - du) / 0.02, 0.0, 1.0)
        floret_w = (0.34 * np.sin(math.pi * np.clip(V, 0.05, 0.98)) ** 0.7) * (0.55 + 0.45 * np.sin(V * 46.0 * math.pi + np.sign(U - 0.5) * 1.4))
        floret_m = np.clip((floret_w - du) / 0.035, 0.0, 1.0) * (V > 0.04) * (V < 0.98)
        grain = BAKE._tileable_fbm(sz, base_freq=22, octaves=2, seed=1151)
        alpha = np.clip(np.maximum(stem_m, floret_m * (0.55 + 0.65 * grain)), 0.0, 1.0)
        tan_c = np.array([0.48, 0.39, 0.19], dtype=np.float32).reshape(1, 1, 3)
        amber_c = np.array([0.34, 0.24, 0.10], dtype=np.float32).reshape(1, 1, 3)
        col = tan_c * (0.78 + 0.36 * grain[:, :, None]) * (1.0 - stem_m[:, :, None] * 0.25) + amber_c * (stem_m[:, :, None] * 0.25)
        ao = np.clip(0.65 + 0.35 * grain, 0.45, 1.0)
        rough = np.full((sz, sz), 0.84, dtype=np.float32)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(alpha * 0.002 + grain * 0.001, 0.15, 0.35, strength=0.9)
        ts_m = _baked_organic_mat(
            "Corn Tassel Alpha", col, ao, rough, metal, nrm,
            alpha_map=alpha, alpha_cutoff=0.45, double_sided=True, sheen=0.20, normal_strength=0.65,
        )

    return st_m, lf_m, hk_m, ts_m


def _wheat_mats():
    """Baked GLB-safe wheat materials: golden culm straw stem + alpha-masked bearded wheat spikelets & awns."""
    import numpy as np
    import bake as BAKE

    st_m = _cached_mat("Wheat Stem PBR")
    hd_m = _cached_mat("Wheat Head Awns Alpha")

    if st_m is None:
        sz = 256
        u = (np.arange(sz, dtype=np.float32) + 0.5) / sz
        v = 1.0 - (np.arange(sz, dtype=np.float32) + 0.5) / sz
        U, V = np.meshgrid(u, v)
        fib = BAKE._tileable_fbm(sz, base_freq=16, octaves=3, seed=1201, stretch=(3.5, 0.3))
        gold = np.array([0.56, 0.44, 0.19], dtype=np.float32).reshape(1, 1, 3)
        olive = np.array([0.42, 0.35, 0.16], dtype=np.float32).reshape(1, 1, 3)
        base_t = np.clip((0.28 - V) / 0.28, 0.0, 1.0)[:, :, None]
        col = (gold * (1.0 - base_t * 0.45) + olive * (base_t * 0.45)) * (0.86 + 0.26 * fib[:, :, None])
        ao = np.clip(0.74 + 0.26 * fib, 0.50, 1.0)
        rough = np.clip(0.80 + (1.0 - fib) * 0.12, 0.68, 0.94)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(fib * 0.0014, 0.12, 0.85, strength=0.85)
        st_m = _baked_organic_mat("Wheat Stem PBR", col, ao, rough, metal, nrm, double_sided=True, normal_strength=0.60)

    if hd_m is None:
        sz = 512
        u = (np.arange(sz, dtype=np.float32) + 0.5) / sz  # 0..1 width
        v = 1.0 - (np.arange(sz, dtype=np.float32) + 0.5) / sz  # 0 bottom (stem attachment) .. 1 top (awn tips)
        U, V = np.meshgrid(u, v)

        # Build braided 2-row bearded wheat ear (v in 0.02..0.64) + fine needle-like awns (whiskers) up to v = 0.98
        ear_h = np.zeros((sz, sz), dtype=np.float32)
        ear_a = np.zeros((sz, sz), dtype=np.float32)
        awn_a = np.zeros((sz, sz), dtype=np.float32)

        # 16 alternating plump grain spikelets (8 left, 8 right)
        n_sp = 16
        for i in range(n_sp):
            t = i / (n_sp - 1)
            side = -1.0 if (i % 2 == 0) else 1.0
            vc = 0.06 + t * 0.54
            taper = math.sin(math.pi * (0.14 + 0.82 * t)) ** 0.55
            uc = 0.5 + side * (0.075 * taper)
            # Angled plump ovoid glume/kernel
            ang = side * 0.34
            du = (U - uc) * math.cos(ang) + (V - vc) * math.sin(ang)
            dv = -(U - uc) * math.sin(ang) + (V - vc) * math.cos(ang)
            rw = 0.105 * taper + 0.032
            rh = 0.062 * taper + 0.020
            d2 = (du / rw) ** 2 + (dv / rh) ** 2
            sp_h = np.where(d2 < 1.0, np.power(np.maximum(1.0 - d2, 1e-7), 0.65), 0.0)
            sp_m = np.clip((1.05 - d2) / 0.14, 0.0, 1.0)
            ear_h = np.maximum(ear_h, sp_h * (0.84 + 0.16 * (i % 3 == 0)))
            ear_a = np.maximum(ear_a, sp_m)

            # Fine bearded awn (whisker) sprouting upward & slightly outward from each spikelet tip
            a_u0 = uc + side * rw * 0.55
            a_v0 = vc + rh * 0.45
            a_len = 0.33 + 0.06 * math.sin(i * 1.7)
            a_u1 = a_u0 + side * (0.12 + 0.06 * (1.0 - t))
            a_v1 = min(0.985, a_v0 + a_len)
            # Distance to line segment (a_u0, a_v0) -> (a_u1, a_v1)
            lx, ly = a_u1 - a_u0, a_v1 - a_v0
            l2 = max(lx * lx + ly * ly, 1e-6)
            proj = np.clip(((U - a_u0) * lx + (V - a_v0) * ly) / l2, 0.0, 1.0)
            dist = np.hypot(U - (a_u0 + proj * lx), V - (a_v0 + proj * ly))
            aw_w = 0.0125 * (1.0 - 0.42 * proj)
            aw_m = np.clip((aw_w - dist) / 0.0050, 0.0, 1.0)
            awn_a = np.maximum(awn_a, aw_m)

        # Central stem stalk base entering bottom of ear
        base_stem = np.clip((0.035 - np.abs(U - 0.5)) / 0.012, 0.0, 1.0) * (V < 0.14)
        alpha = np.clip(np.maximum(np.maximum(ear_a, awn_a), base_stem), 0.0, 1.0)

        grain_n = BAKE._tileable_fbm(sz, base_freq=26, octaves=2, seed=1217)
        amber = np.array([0.64, 0.49, 0.21], dtype=np.float32).reshape(1, 1, 3)
        gold_hi = np.array([0.74, 0.60, 0.28], dtype=np.float32).reshape(1, 1, 3)
        crev = np.array([0.34, 0.24, 0.095], dtype=np.float32).reshape(1, 1, 3)

        is_awn = (awn_a > ear_a).astype(np.float32)[:, :, None]
        col = amber * (0.76 + 0.36 * ear_h[:, :, None]) * (0.90 + 0.18 * grain_n[:, :, None])
        col = col * (1.0 - np.clip(0.55 - ear_h, 0.0, 0.55)[:, :, None]) + crev * np.clip(0.55 - ear_h, 0.0, 0.55)[:, :, None]
        col = col * (1.0 - is_awn) + gold_hi * (0.86 + 0.20 * grain_n[:, :, None]) * is_awn

        ao = np.clip(0.48 + 0.52 * np.maximum(ear_h, awn_a * 0.85), 0.40, 1.0)
        rough = np.clip(0.82 - ear_h * 0.08, 0.68, 0.92)
        metal = np.zeros((sz, sz), dtype=np.float32)
        nrm = BAKE._height_to_normal(ear_h * 0.0045 + awn_a * 0.0012, 0.06, 0.18, strength=1.15)
        hd_m = _baked_organic_mat(
            "Wheat Head Awns Alpha", col, ao, rough, metal, nrm,
            alpha_map=alpha, alpha_cutoff=0.42, double_sided=True, sheen=0.25, normal_strength=0.80,
        )

    return st_m, hd_m


# ---- plants ----------------------------------------------------------------------------------------------------------

def leaf(p, m, base, azimuth, length, width, rise=0.45, droop=0.55, segs=6):
    """A long curved V-creased blade from `base`: rises, then droops, tapering to the tip with clean UVs."""
    ca, sa = math.cos(azimuth), math.sin(azimuth)
    left, mid, right = [], [], []
    uv_layer = p.bm.loops.layers.uv.verify()
    mi = p._mat(m)
    for i in range(segs + 1):
        t = i / segs
        r = length * 0.88 * t
        z = base[2] + length * (rise * t - droop * t * t)
        # Keep blade card full enough for alpha-masked leaf texture while still tapering naturally
        w = width * (0.55 + 0.50 * math.sin(math.pi * (0.15 + 0.85 * t))) * (1.0 - 0.25 * t * t)
        v_dip = 0.14 * w * math.sin(math.pi * t)
        cx, cy = base[0] + ca * r, base[1] + sa * r
        left.append(p.bm.verts.new((cx - sa * w * 0.5, cy + ca * w * 0.5, z + v_dip)))
        mid.append(p.bm.verts.new((cx, cy, z)))
        right.append(p.bm.verts.new((cx + sa * w * 0.5, cy - ca * w * 0.5, z + v_dip)))
    for i in range(segs):
        v0, v1 = i / segs, (i + 1) / segs
        f1 = p.bm.faces.new((left[i], mid[i], mid[i + 1], left[i + 1]))
        f2 = p.bm.faces.new((mid[i], right[i], right[i + 1], mid[i + 1]))
        for f, u_pair in ((f1, (0.0, 0.5)), (f2, (0.5, 1.0))):
            f.material_index = mi
            f.smooth = True
            u0, u1 = u_pair
            for lp, uv in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                lp[uv_layer].uv = uv


def corn_stalk(coll, name, height, seed):
    """Instancing-friendly photorealistic corn plant: segmented cane stalk with node rings, brace roots,
    11 arching V-creased alpha-masked leaves, 2 angled husk ears with drooping silk, and a branched pollen tassel."""
    import bmesh
    from mathutils import Vector

    rng = random.Random(seed)
    stalk_m, leaf_m, husk_m, tassel_m = _corn_mats()

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = [stalk_m, leaf_m, husk_m, tassel_m]
    m_stalk, m_leaf, m_husk, m_tassel = 0, 1, 2, 3

    # Subtle natural lean/bow along stalk
    lean_a = rng.uniform(0.0, math.tau)
    lean_amp = rng.uniform(0.025, 0.065)
    lc, ls = math.cos(lean_a), math.sin(lean_a)

    def stalk_xy(z):
        t = z / max(height, 0.1)
        off = lean_amp * (t * t)
        return (lc * off, ls * off)

    # 1. Segmented cane stalk with subtle swollen node rings (6-sided smooth -> ~108 tris)
    n_seg = 6
    n_nodes = 9
    stalk_rings = []
    ring_zs = []
    for i in range(n_nodes + 1):
        t = i / n_nodes
        z = height * t
        r = 0.024 * (1.0 - 0.62 * t) + (0.0032 if 0 < i < n_nodes else 0.0)
        sx, sy = stalk_xy(z)
        ring = []
        for s in range(n_seg):
            a = s * math.tau / n_seg
            ring.append(bm.verts.new((sx + r * math.cos(a), sy + r * math.sin(a), z)))
        stalk_rings.append(ring)
        ring_zs.append(z)
    for i in range(n_nodes):
        r0, r1 = stalk_rings[i], stalk_rings[i + 1]
        v0, v1 = ring_zs[i] / height, ring_zs[i + 1] / height
        for s in range(n_seg):
            sn = (s + 1) % n_seg
            f = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            f.material_index = m_stalk
            f.smooth = True
            for lp, uv in zip(f.loops, ((s / n_seg, v0), ((s + 1) / n_seg, v0), ((s + 1) / n_seg, v1), (s / n_seg, v1))):
                lp[uv_layer].uv = uv

    # 4 short angled brace (prop) roots flaring into z=0 at stalk base
    for k in range(4):
        ra = k * math.tau / 4.0 + rng.uniform(-0.3, 0.3)
        rc, rsn = math.cos(ra), math.sin(ra)
        _add_tapered_limb(
            bm, uv_layer, m_stalk,
            [((rc * 0.014, rsn * 0.014, 0.11), 0.007, 0.007), ((rc * 0.055, rsn * 0.055, 0.0), 0.004, 0.004)],
            seg=4, cap_start=False, cap_end=False,
        )

    # 2. 13 arching V-creased leaves with alpha-masked veined leaf texture (3D spiral phyllotaxis for full volume)
    az = rng.uniform(0.0, math.tau)
    n_leaves = 13
    for i in range(n_leaves):
        frac = 0.12 + 0.80 * (i / (n_leaves - 1))
        hz = height * frac
        sx, sy = stalk_xy(hz)
        # Alternating opposite sides with ~28 deg spiral precession so foliage fills 360 deg around stalk
        az += math.pi + 0.48 + rng.uniform(-0.22, 0.22)
        ca, sa = math.cos(az), math.sin(az)
        length = rng.uniform(0.74, 0.98) * (0.82 + 0.34 * math.sin(math.pi * frac))
        width = rng.uniform(0.125, 0.160) * (0.86 + 0.24 * math.sin(math.pi * frac))
        rise = rng.uniform(0.42, 0.62) * (0.85 + 0.35 * frac)
        droop = rng.uniform(0.58, 0.80) * (1.08 - 0.25 * frac)
        segs_l = 4
        # Slight lateral twist/curl so leaves look wind-sculpted
        twist = rng.uniform(-0.18, 0.18)
        left, mid, right = [], [], []
        for j in range(segs_l + 1):
            t = j / segs_l
            r_out = length * 0.88 * t
            z_cur = hz + length * (rise * t - droop * t * t)
            # Keep quad width full along mid-blade so the alpha texture controls the botanical taper/ruffle
            hw = width * 0.56 * (0.65 + 0.45 * math.sin(math.pi * (0.12 + 0.84 * t)))
            v_lift = 0.18 * hw * math.sin(math.pi * t)
            tw = twist * t
            ctw, stw = math.cos(tw), math.sin(tw)
            # Clasping base starts right at stalk radius
            cx = sx + ca * (0.012 + r_out)
            cy = sy + sa * (0.012 + r_out)
            lx = -sa * hw * ctw
            ly = ca * hw * ctw
            lz = hw * stw
            left.append(bm.verts.new((cx + lx, cy + ly, z_cur + v_lift + lz)))
            mid.append(bm.verts.new((cx, cy, z_cur)))
            right.append(bm.verts.new((cx - lx, cy - ly, z_cur + v_lift - lz)))
        for j in range(segs_l):
            v0, v1 = j / segs_l, (j + 1) / segs_l
            f1 = bm.faces.new((left[j], mid[j], mid[j + 1], left[j + 1]))
            f2 = bm.faces.new((mid[j], right[j], right[j + 1], mid[j + 1]))
            for f, (u0, u1) in ((f1, (0.0, 0.5)), (f2, (0.5, 1.0))):
                f.material_index = m_leaf
                f.smooth = True
                for lp, uv in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                    lp[uv_layer].uv = uv

    # 3. 2 tapered husk-wrapped corn ears angled naturally from mid-stalk nodes + drooping silk tuft
    ear_specs = [(height * rng.uniform(0.40, 0.46), az + 0.85), (height * rng.uniform(0.53, 0.59), az + 3.95)]
    for e_idx, (ez, ea) in enumerate(ear_specs):
        ec, es = math.cos(ea), math.sin(ea)
        sx, sy = stalk_xy(ez)
        ear_len = rng.uniform(0.28, 0.33)
        tilt = rng.uniform(0.46, 0.62)  # clearly angled outward from stalk node
        st, ct = math.sin(tilt), math.cos(tilt)
        # Tapered cob/husk profile along ear axis
        ear_joints = []
        for k, (frac_e, rad_e) in enumerate(((0.0, 0.022), (0.22, 0.044), (0.55, 0.046), (0.82, 0.030), (1.0, 0.010))):
            px = sx + ec * (0.016 + ear_len * frac_e * st)
            py = sy + es * (0.016 + ear_len * frac_e * st)
            pz = ez + ear_len * frac_e * ct
            ear_joints.append(((px, py, pz), rad_e, rad_e))
        _add_tapered_limb(bm, uv_layer, m_husk, ear_joints, seg=6, cap_start=False, cap_end=True)
        # Drooping corn silk ribbon tuft at the ear tip (2 crossed slim cards)
        tip_p = Vector(ear_joints[-1][0])
        for sk in range(2):
            sa_s = ea + sk * math.pi * 0.5
            sc_s, ss_s = math.cos(sa_s), math.sin(sa_s)
            w_s = 0.028
            p0 = tip_p
            p1 = tip_p + Vector((ec * 0.042, es * 0.042, 0.015))
            p2 = tip_p + Vector((ec * 0.088, es * 0.088, -0.075))
            v_l = [bm.verts.new(p + Vector((-ss_s * w_s * (1.0 - 0.3 * i), sc_s * w_s * (1.0 - 0.3 * i), 0.0))) for i, p in enumerate((p0, p1, p2))]
            v_r = [bm.verts.new(p + Vector((ss_s * w_s * (1.0 - 0.3 * i), -sc_s * w_s * (1.0 - 0.3 * i), 0.0))) for i, p in enumerate((p0, p1, p2))]
            for j in range(2):
                f = bm.faces.new((v_l[j], v_r[j], v_r[j + 1], v_l[j + 1]))
                f.material_index = m_tassel
                f.smooth = True
                v0, v1 = j * 0.5, (j + 1) * 0.5
                for lp, uv in zip(f.loops, ((0.0, v0), (1.0, v0), (1.0, v1), (0.0, v1))):
                    lp[uv_layer].uv = uv

    # 4. Branched panicle corn tassel at top (central crossed spike + 6 angled side pollen branches)
    tx, ty = stalk_xy(height)
    top_p = Vector((tx, ty, height - 0.02))
    # Central vertical panicle (2 crossed alpha cards)
    t_h = rng.uniform(0.34, 0.42)
    for k in range(2):
        ta = az + k * math.pi * 0.5
        tc_t, ts_t = math.cos(ta), math.sin(ta)
        hw = 0.052
        pts_z = (0.0, t_h * 0.5, t_h)
        vl = [bm.verts.new(top_p + Vector((-ts_t * hw, tc_t * hw, dz))) for dz in pts_z]
        vr = [bm.verts.new(top_p + Vector((ts_t * hw, -tc_t * hw, dz))) for dz in pts_z]
        for j in range(2):
            f = bm.faces.new((vl[j], vr[j], vr[j + 1], vl[j + 1]))
            f.material_index = m_tassel
            f.smooth = True
            for lp, uv in zip(f.loops, ((0.0, j * 0.5), (1.0, j * 0.5), (1.0, (j + 1) * 0.5), (0.0, (j + 1) * 0.5))):
                lp[uv_layer].uv = uv
    # 6 outward-arching side tassel branches
    for k in range(6):
        ba = az + k * math.tau / 6.0 + rng.uniform(-0.22, 0.22)
        bc, bs = math.cos(ba), math.sin(ba)
        b_len = rng.uniform(0.22, 0.30)
        hw = 0.036
        p0 = top_p + Vector((0.0, 0.0, 0.04 + 0.025 * (k % 2)))
        p1 = p0 + Vector((bc * b_len * 0.52, bs * b_len * 0.52, b_len * 0.56))
        p2 = p0 + Vector((bc * b_len * 1.0, bs * b_len * 1.0, b_len * 0.40))
        vl = [bm.verts.new(p + Vector((-bs * hw, bc * hw, 0.0))) for p in (p0, p1, p2)]
        vr = [bm.verts.new(p + Vector((bs * hw, -bc * hw, 0.0))) for p in (p0, p1, p2)]
        for j in range(2):
            f = bm.faces.new((vl[j], vr[j], vr[j + 1], vl[j + 1]))
            f.material_index = m_tassel
            f.smooth = True
            for lp, uv in zip(f.loops, ((0.0, j * 0.5), (1.0, j * 0.5), (1.0, (j + 1) * 0.5), (0.0, (j + 1) * 0.5))):
                lp[uv_layer].uv = uv

    return _finalize_organic_bm(bm, mats, name, coll)


def wheat_tuft(coll, name, seed):
    """Dense 30-stem photorealistic wheat clump: 3D tubular curved culms, directly attached braided grain heads
    with delicate golden alpha-masked awns (whiskers), and curling golden flag leaves."""
    import bmesh
    from mathutils import Vector

    rng = random.Random(seed)
    stem_m, head_m = _wheat_mats()

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = [stem_m, head_m]
    m_stem, m_head = 0, 1

    # Wind-lean bias for natural clump coherence
    wind_a = rng.uniform(0.0, math.tau)
    n_stems = 30
    for idx in range(n_stems):
        # Phyllotactic / jittered disk distribution across r <= 0.17 m (0.34 m diameter tuft)
        rad_d = 0.17 * math.sqrt((idx + 0.5) / n_stems)
        ang_d = idx * 2.39996 + rng.uniform(-0.25, 0.25)
        x0 = rad_d * math.cos(ang_d)
        y0 = rad_d * math.sin(ang_d)

        h = rng.uniform(0.76, 1.02)
        # Natural bend direction: outward from clump center mixed with subtle wind lean
        bend_a = math.atan2(y0 + 0.08 * math.sin(wind_a), x0 + 0.08 * math.cos(wind_a)) + rng.uniform(-0.55, 0.55)
        bc, bs = math.cos(bend_a), math.sin(bend_a)
        bend_r = rng.uniform(0.08, 0.18) * (0.75 + 0.5 * (rad_d / 0.17))

        # 4-segment smooth 3D tubular curved stem (3-sided prism tube -> never vanishes edge-on!)
        n_st = 4
        stem_pts = []
        for k in range(n_st + 1):
            t = k / n_st
            r_k = bend_r * (t ** 1.85)
            z_k = h * (t - 0.06 * (t ** 3.2))
            stem_pts.append(Vector((x0 + bc * r_k, y0 + bs * r_k, z_k)))

        r_base, r_tip = 0.0038, 0.0022
        rings = []
        for k, pt in enumerate(stem_pts):
            t = k / n_st
            rad_s = r_base * (1.0 - t) + r_tip * t
            ring = []
            for s in range(3):
                a = bend_a + s * math.tau / 3.0
                ring.append(bm.verts.new((pt.x + rad_s * math.cos(a), pt.y + rad_s * math.sin(a), pt.z)))
            rings.append(ring)
        for k in range(n_st):
            r0, r1 = rings[k], rings[k + 1]
            v0, v1 = k / n_st, (k + 1) / n_st
            for s in range(3):
                sn = (s + 1) % 3
                f = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
                f.material_index = m_stem
                f.smooth = True
                for lp, uv in zip(f.loops, ((s / 3.0, v0), ((s + 1) / 3.0, v0), ((s + 1) / 3.0, v1), (s / 3.0, v1))):
                    lp[uv_layer].uv = uv

        # EXACT attached wheat ear & awns starting 1 cm inside the terminal stem vertex along exact stem tangent!
        p_end = stem_pts[-1]
        tang = (stem_pts[-1] - stem_pts[-2]).normalized()
        # Ripe wheat head nods gently further along the bend direction under grain weight
        nod = Vector((bc * 0.34, bs * 0.34, -0.10))
        ear_dir = (tang + nod).normalized()
        lat1 = Vector((-bs, bc, 0.0))
        lat2 = ear_dir.cross(lat1).normalized()

        # Total card length covers braided grain spike (0..0.64) + delicate golden awns (0.64..1.0)
        head_len = rng.uniform(0.175, 0.220)
        head_w = rng.uniform(0.046, 0.058)
        p_start = p_end - tang * 0.012  # 1.2 cm overlap guarantees zero detachment from any angle!
        p_mid = p_start + ear_dir * (head_len * 0.52)
        p_tip = p_mid + (ear_dir + nod * 0.45).normalized() * (head_len * 0.48)

        # Two crossed alpha-masked bearded spikelet+awn cards (4 quads = 8 tris per ear)
        for axis_v in (lat1, lat2):
            hw = head_w * 0.5
            vl = [bm.verts.new(p - axis_v * hw) for p in (p_start, p_mid, p_tip)]
            vr = [bm.verts.new(p + axis_v * hw) for p in (p_start, p_mid, p_tip)]
            for j in range(2):
                f = bm.faces.new((vl[j], vr[j], vr[j + 1], vl[j + 1]))
                f.material_index = m_head
                f.smooth = True
                v0, v1 = j * 0.5, (j + 1) * 0.5
                for lp, uv in zip(f.loops, ((0.0, v0), (1.0, v0), (1.0, v1), (0.0, v1))):
                    lp[uv_layer].uv = uv

        # Slender curling golden flag leaf on every second stem (fills mid-canopy naturally)
        if idx % 2 == 0:
            fl_p = stem_pts[2]  # mid-upper stem node
            fa = bend_a + rng.uniform(-1.3, 1.3)
            fc, fs = math.cos(fa), math.sin(fa)
            fl_len = rng.uniform(0.16, 0.24)
            fl_w = 0.011
            fpts = [
                fl_p,
                fl_p + Vector((fc * fl_len * 0.55, fs * fl_len * 0.55, fl_len * 0.28)),
                fl_p + Vector((fc * fl_len, fs * fl_len, -fl_len * 0.18)),
            ]
            vl = [bm.verts.new(p + Vector((-fs * fl_w * (1.0 - 0.42 * j), fc * fl_w * (1.0 - 0.42 * j), 0.0))) for j, p in enumerate(fpts)]
            vr = [bm.verts.new(p + Vector((fs * fl_w * (1.0 - 0.42 * j), -fc * fl_w * (1.0 - 0.42 * j), 0.0))) for j, p in enumerate(fpts)]
            for j in range(2):
                f = bm.faces.new((vl[j], vr[j], vr[j + 1], vl[j + 1]))
                f.material_index = m_stem
                f.smooth = True
                for lp, uv in zip(f.loops, ((0.0, j * 0.5), (1.0, j * 0.5), (1.0, (j + 1) * 0.5), (0.0, (j + 1) * 0.5))):
                    lp[uv_layer].uv = uv

    return _finalize_organic_bm(bm, mats, name, coll)


# ---- livestock (metres, facing +X, standing on z = 0) ----------------------------------------------------------------

# Part labels stored in the sculpt grid (drive per-region hair flow, colour and roughness).
_BODY, _HEAD, _MUZZLE, _UDDER, _TEAT, _SWITCH, _LEG, _TAIL = range(1, 9)


def _cow_sculpt(holstein, rng):
    """Anatomical cow sculpt in canonical metres (head +X, ground z = 0, hooves added separately).

    Dairy (Holstein): angular frame, prominent hooks/pins/spine and ribs, deep barrel, large udder, lean thighs.
    Beef (brown): wider, rounder muscling over shoulders, loin and thighs, small udder."""
    from mathutils import Matrix, Vector

    sc = _Sculpt((-1.08, -0.47, 0.035), (1.58, 0.47, 1.66), 0.011)
    W = 1.0 if holstein else 1.09   # body width
    M = 0.85 if holstein else 1.22  # muscling
    Bn = 1.0 if holstein else 0.40  # bony landmarks
    U = 1.0 if holstein else 0.30   # udder
    yaw = rng.uniform(-0.28, 0.28)
    drop = rng.uniform(-0.08, 0.16)
    sway = rng.uniform(-0.06, 0.06)
    stride = rng.uniform(-0.05, 0.05)

    piv = Vector((0.58, 0.0, 1.20))
    rot = Matrix.Rotation(yaw, 3, "Z") @ Matrix.Rotation(drop, 3, "Y")

    def hp(p):
        return tuple(piv + rot @ (Vector(p) - piv))

    # Barrel (ribs + rumen), hanging belly, thorax/brisket.
    sc.ell((-0.02, 0.0, 1.03), (0.74, 0.33 * W, 0.40), k=0.10, label=_BODY)
    sc.ell((-0.22, 0.0, 0.89), (0.52, 0.355 * W, 0.28), k=0.14, label=_BODY)
    sc.ell((0.40, 0.0, 1.06), (0.34, 0.27 * W, 0.40), k=0.10, label=_BODY)
    # Topline: withers, back, loin, sacrum, tail head (spine shows on a dairy cow).
    sc.chain([((0.64, 0.0, 1.33), 0.08), ((0.46, 0.0, 1.38), 0.09), ((0.10, 0.0, 1.32), 0.10 + 0.02 * (M - 1.0)),
              ((-0.32, 0.0, 1.33), 0.11 + 0.03 * (M - 1.0)), ((-0.58, 0.0, 1.38), 0.10), ((-0.86, 0.0, 1.36), 0.07)],
             k=0.05 + 0.05 * (1.0 - Bn), label=_BODY)
    # Pelvis / rump.
    sc.ell((-0.60, 0.0, 1.30), (0.33, 0.25 * W, 0.18), k=0.10, label=_BODY)
    for s in (-1.0, 1.0):
        sc.ell((-0.50, s * 0.245 * W, 1.355), (0.075 * (0.35 + 0.65 * Bn), 0.065 * (0.5 + 0.5 * Bn),
                                               0.045 * (0.5 + 0.5 * Bn)), axis=(1.0, 0.35, 0.0), k=0.05, label=_BODY)  # hooks
        sc.ell((-0.88, s * 0.085, 1.33), (0.06, 0.045, 0.055), k=0.04, label=_BODY)  # pins
        sc.ell((-0.70, s * 0.215 * W, 1.21), (0.08, 0.065, 0.07), k=0.06, label=_BODY)  # thurl
        # Shoulder: scapula with its muscles, point of shoulder, upper arm / triceps.
        sc.cone((0.44, s * 0.13 * W, 1.35), (0.66, s * 0.19 * W, 1.00), 0.075, 0.095 * (1.0 + 0.25 * (M - 1.0)), k=0.09,
                label=_BODY)
        sc.ell((0.69, s * 0.18 * W, 0.99), (0.07, 0.06, 0.07), k=0.07, label=_BODY)
        sc.cone((0.68, s * 0.20 * W, 0.97), (0.47, s * 0.21 * W, 0.78), 0.095 * (1.0 + 0.3 * (M - 1.0)), 0.088, k=0.09,
                label=_BODY)
        sc.ell((0.44, s * 0.205 * W, 0.80), (0.07, 0.06, 0.07), k=0.04, label=_BODY)  # elbow
        # Hindquarter: quadriceps/thigh, hamstrings, stifle.
        sc.cone((-0.66, s * 0.18 * W, 1.24), (-0.50, s * 0.225 * W, 0.86), 0.16 * M, 0.115 * M, k=0.08, label=_BODY)
        sc.cone((-0.83, s * 0.13, 1.22), (-0.75, s * 0.19, 0.82), 0.08 * M, 0.085 * M, k=0.06, label=_BODY)
        sc.ell((-0.47, s * 0.235 * W, 0.86), (0.075, 0.065, 0.085), k=0.05, label=_BODY)

        # Front leg: forearm (muscle belly in front), knee, cannon + flexor tendon, fetlock, pastern.
        fx = 0.50 + stride * s
        sc.chain([((0.47, s * 0.21, 0.80), 0.085), ((fx, s * 0.20, 0.47), 0.05)], k=0.05, label=_LEG)
        sc.ell((fx + 0.012, s * 0.205, 0.63), (0.13, 0.052, 0.06), axis=(0.06, 0.0, -1.0), k=0.03, label=_LEG)
        sc.ell((fx + 0.01, s * 0.20, 0.43), (0.06, 0.05, 0.058), k=0.03, label=_LEG)
        sc.cone((fx + 0.01, s * 0.20, 0.42), (fx + 0.015, s * 0.20, 0.15), 0.038, 0.034, k=0.02, label=_LEG)
        sc.cone((fx - 0.028, s * 0.20, 0.40), (fx - 0.018, s * 0.20, 0.16), 0.025, 0.025, k=0.02, label=_LEG)
        sc.ell((fx + 0.005, s * 0.20, 0.125), (0.05, 0.045, 0.046), k=0.02, label=_LEG)
        sc.cone((fx + 0.01, s * 0.20, 0.12), (fx + 0.045, s * 0.20, 0.065), 0.04, 0.045, k=0.015, label=_LEG)
        # Hind leg: gaskin, Achilles tendon to the point of hock, hock, cannon + tendon, fetlock, pastern.
        hx = -0.72 - stride * s
        sc.cone((-0.53, s * 0.225, 0.84), (hx + 0.02, s * 0.215, 0.56), 0.10 * M, 0.055, k=0.05, label=_LEG)
        sc.cone((-0.70, s * 0.21, 0.90), (hx - 0.075, s * 0.215, 0.53), 0.04, 0.03, k=0.04, label=_LEG)
        sc.ell((hx - 0.03, s * 0.215, 0.51), (0.07, 0.048, 0.06), k=0.03, label=_LEG)
        sc.cone((hx - 0.02, s * 0.215, 0.48), (hx + 0.015, s * 0.215, 0.15), 0.04, 0.035, k=0.02, label=_LEG)
        sc.cone((hx - 0.062, s * 0.215, 0.46), (hx - 0.017, s * 0.215, 0.16), 0.026, 0.025, k=0.02, label=_LEG)
        sc.ell((hx + 0.01, s * 0.215, 0.125), (0.05, 0.045, 0.046), k=0.02, label=_LEG)
        sc.cone((hx + 0.012, s * 0.215, 0.12), (hx + 0.045, s * 0.215, 0.065), 0.04, 0.045, k=0.015, label=_LEG)


    # Udder (fore and rear attachment), median groove, four teats.
    u_bot = 0.67 + 0.05 * (1.0 - U) - (0.13 * U + 0.02)
    sc.ell((-0.47, 0.0, 0.67 + 0.05 * (1.0 - U)), (0.21 * U + 0.04, 0.16 * U + 0.03, 0.13 * U + 0.02), k=0.09,
           label=_UDDER)
    sc.ell((-0.66, 0.0, 0.78), (0.13 * U + 0.03, 0.14 * U + 0.03, 0.17 * U + 0.02), k=0.08, label=_UDDER)
    sc.ell((-0.56, 0.0, u_bot), (0.24, 0.012, 0.06 * U + 0.01), k=0.02, sub=True)
    for tx in (-0.40, -0.58):
        for s in (-1.0, 1.0):
            sc.cone((tx, s * 0.075 * (0.5 + 0.5 * U), u_bot + 0.03), (tx, s * 0.08 * (0.5 + 0.5 * U), u_bot - 0.05 * U - 0.015),
                    0.017, 0.013, k=0.012, label=_TEAT)

    # Neck, crest, dewlap.
    sc.cone((0.52, 0.0, 1.17), hp((0.93, 0.0, 1.29)), 0.27 + 0.03 * (M - 1.0), 0.165, k=0.10, label=_BODY)
    sc.cone((0.48, 0.0, 1.34), hp((0.95, 0.0, 1.37)), 0.10 + 0.04 * (M - 1.0), 0.08, k=0.08, label=_BODY)
    t0, t1 = Vector(hp((0.92, 0.0, 1.10))), Vector((0.62, 0.0, 0.80))
    sc.ell(tuple((t0 + t1) * 0.5 + Vector((0.0, 0.0, -0.02))), ((t1 - t0).length * 0.50, 0.035, 0.05 + 0.04 * (1.0 - Bn)),
           axis=tuple(t1 - t0), k=0.09, label=_BODY)

    # Head in its own frame: poll -> muzzle axis a, lateral side, forehead normal f.
    p0, mz = Vector(hp((1.03, 0.0, 1.40))), Vector(hp((1.43, 0.0, 0.99)))
    a = (mz - p0).normalized()
    L = (mz - p0).length
    side = (rot @ Vector((0.0, 1.0, 0.0))).normalized()
    f = a.cross(side).normalized()

    def hl(t, lat, fr):
        return tuple(p0 + a * (t * L) + side * lat + f * fr)

    A = tuple(a)
    sc.ell(hl(0.12, 0.0, -0.01), (0.14, 0.115, 0.12), axis=A, k=0.05, label=_HEAD)  # cranium / poll
    sc.ell(hl(0.36, 0.0, 0.0), (0.22, 0.105, 0.085), axis=A, k=0.05, label=_HEAD)  # broad flat forehead
    sc.cone(hl(0.20, 0.0, -0.10), hl(0.80, 0.0, -0.075), 0.075, 0.05, k=0.05, label=_HEAD)  # mandible
    sc.cone(hl(0.45, 0.0, -0.01), hl(0.82, 0.0, -0.01), 0.085, 0.068, k=0.05, label=_HEAD)  # nasal bridge
    sc.ell(hl(0.02, 0.0, 0.035), (0.05, 0.10, 0.05), axis=A, k=0.04, label=_HEAD)  # poll ridge
    sc.ell(hl(0.90, 0.0, -0.035), (0.08, 0.095, 0.09), axis=A, k=0.04, label=_MUZZLE)
    eyes = []
    for s in (-1.0, 1.0):
        sc.ell(hl(0.36, s * 0.075, -0.07), (0.12, 0.05, 0.075), axis=A, k=0.04, label=_HEAD)  # cheek (masseter)
        sc.ell(hl(0.215, s * 0.095, 0.035), (0.045, 0.03, 0.028), axis=A, k=0.03, label=_HEAD)  # brow ridge
        sc.ell(hl(0.245, s * 0.104, 0.0), (0.021, 0.021, 0.021), k=0.008, sub=True)  # eye socket
        sc.ell(hl(0.985, s * 0.045, -0.012), (0.028, 0.014, 0.022), axis=A, k=0.006, sub=True)  # nostril
        sc.cone(hl(0.80, s * 0.058, -0.105), hl(0.985, s * 0.02, -0.11), 0.006, 0.006, k=0.004, sub=True)  # mouth
        eyes.append(hl(0.245, s * 0.098, 0.0))

    # Tail: head, dock, switch.
    sc.cone((-0.80, 0.0, 1.43), (-0.93, 0.0, 1.38), 0.06, 0.042, k=0.04, label=_TAIL)
    sc.chain([((-0.93, 0.0, 1.38), 0.040), ((-0.966, sway * 0.3, 1.20), 0.031), ((-0.976, sway * 0.7, 0.92), 0.022),
              ((-0.972, sway, 0.66), 0.017)], k=0.006, label=_TAIL)
    sc.chain([((-0.972, sway, 0.66), 0.024), ((-0.972, sway * 1.05, 0.52), 0.042), ((-0.968, sway * 1.1, 0.40), 0.03),
              ((-0.962, sway * 1.12, 0.33), 0.012)], k=0.015, label=_SWITCH)

    def detail(P, lab):
        import numpy as np
        x, y, z = P[:, 0], P[:, 1], P[:, 2]
        out = np.zeros(len(P), dtype=np.float32)
        body = lab == _BODY
        # Intercostal grooves: ribs sweep down and slightly forward over the barrel.
        env = _smooth(-0.28, -0.05, x) * _smooth(0.42, 0.26, x) * _smooth(0.86, 1.0, z) * _smooth(1.30, 1.16, z) \
            * _smooth(0.16, 0.24, np.abs(y)) * (0.55 + 0.45 * _smooth(-0.05, 0.25, x))
        ph = (x + 0.22 * (1.32 - z)) / 0.092
        rib = np.clip(np.cos(ph * math.tau), 0.0, 1.0)
        out += body * env * 0.0026 * Bn * rib * rib * rib  # (float32 0.0 ** 3 warns "invalid" on numpy 2.5)
        # Milk veins along the belly (dairy).
        vy = 0.16 + 0.015 * np.sin(x * 23.0)
        vein = np.exp(-((np.abs(y) - vy) / 0.016) ** 2) * _smooth(-0.38, -0.28, x) * _smooth(0.18, 0.05, x) \
            * _smooth(0.80, 0.68, z)
        out -= body * vein * 0.009 * U
        # Loose skin folds down the neck sides.
        nk = _smooth(0.56, 0.66, x) * _smooth(1.0, 0.86, x) * _smooth(0.95, 1.05, z)
        out += body * nk * 0.0025 * np.clip(np.sin(x * 52.0 + np.sin(z * 9.0) * 1.5), 0.0, 1.0) ** 2
        # Switch: coarse hair locks.
        sw = lab == _SWITCH
        out[sw] += (_fbm3(P[sw] * np.float32([1.0, 1.0, 0.2]), 70.0, 2, 7) - 0.5) * 0.035
        return out

    sc.warp(detail, band=0.03)
    lm = {"p0": p0, "a": a, "L": L, "side": side, "f": f, "eyes": eyes, "U": U, "hl": hl, "yaw": yaw,
          "hooves": [(0.50 + 0.055 + stride * s, s * 0.20) for s in (-1.0, 1.0)]
          + [(-0.72 + 0.055 - stride * s, s * 0.215) for s in (-1.0, 1.0)]}
    return sc, lm


def _cow_shade(holstein, seed, lm):
    """Per-texel coat: Holstein piebald with ragged hair-feathered edges, white legs/belly/switch and a face blaze;
    or a red-gold beef coat with pale eye rings, muzzle and belly. Plus hair streaks, manure on the legs, AO."""
    import numpy as np

    rng = random.Random(seed * 7 + 3)
    black_frac = rng.uniform(0.42, 0.62)
    blaze = rng.uniform(0.6, 1.7)
    p0 = np.float32(lm["p0"])
    a, side, f, L = np.float32(lm["a"]), np.float32(lm["side"]), np.float32(lm["f"]), float(lm["L"])
    eyes = [np.float32(e) for e in lm["eyes"]]

    def shade(P, N, lab, ao):
        n = len(P)
        x, y, z = P[:, 0], P[:, 1], P[:, 2]
        head = (lab == _HEAD) | (lab == _MUZZLE)
        legs = (lab == _LEG)
        skin = (lab == _UDDER) | (lab == _TEAT)

        flow = np.tile(np.float32([-1.0, 0.0, -0.35]), (n, 1))
        flow[legs | (lab == _TAIL) | (lab == _SWITCH)] = (0.0, 0.0, -1.0)
        flow[head] = a
        flow -= N * np.sum(flow * N, axis=-1, keepdims=True)
        flow /= np.maximum(np.linalg.norm(flow, axis=-1, keepdims=True), 1e-6)
        streak = _fbm3(_aniso(P, flow, 260.0, 22.0), 1.0, 2, seed + 31)
        clump = _fbm3(_aniso(P, flow, 40.0, 8.0), 1.0, 2, seed + 37)
        tone = 0.88 + 0.22 * (streak - 0.5) + 0.30 * (clump - 0.5) + 0.16 * (_fbm3(P, 14.0, 2, seed + 39) - 0.5)

        rel = P - p0
        ht = rel @ a / L
        hlat = rel @ side
        hfr = rel @ f
        eye_d = np.min(np.stack([np.linalg.norm(P - e, axis=-1) for e in eyes]), axis=0)

        if holstein:
            warp = np.stack([_fbm3(P, 1.4, 2, seed + k) for k in (1, 2, 3)], axis=-1) - 0.5
            field = _fbm3(P + warp * 0.30, 1.7, 3, seed + 5) + 0.12 * (_fbm3(P + warp * 0.1, 3.6, 2, seed + 6) - 0.5)
            edge = _fbm3(P + warp * 0.05, 7.0, 3, seed + 7) - 0.5
            fringe = _fbm3(_aniso(P, flow, 140.0, 14.0), 1.0, 1, seed + 9) - 0.5
            bias = -0.30 * _smooth(0.86, 0.62, z) * (~head)  # white belly
            bias -= 1.0 * _smooth(0.52, 0.40, z)  # white socks below knees and hocks
            bias += 0.30 * head + 0.10 * _smooth(1.10, 1.30, z) * (x > 0.55)  # black head, darker neck crest
            face = head & (hfr > 0.02) & (ht > 0.10) & (ht < 0.97)
            wob = _fbm3(P, 9.0, 2, seed + 13) - 0.5
            bw = (0.016 + 0.032 * np.clip(ht, 0.0, 1.0)) * blaze * (1.0 + 0.9 * wob) + 0.010 * edge
            bias -= 1.2 * face * _smooth(bw + 0.006, bw - 0.006, np.abs(hlat))
            bias -= 1.0 * ((lab == _SWITCH) | ((lab == _TAIL) & (z < 0.75)))
            v = field + 0.075 * edge + 0.010 * fringe + bias
            upper = (lab == _BODY) & (z > 0.9)
            thr = float(np.quantile(v[upper], 1.0 - black_frac)) if upper.any() else 0.5
            black = _smooth(thr - 0.010, thr + 0.010, v)
            white_c = np.float32([0.62, 0.60, 0.55]) * (1.0 - 0.12 * _smooth(0.45, 0.10, z))[:, None]
            base = white_c * (1.0 - black[:, None]) + np.float32([0.020, 0.019, 0.021]) * black[:, None]
            rough = 0.80 - 0.12 * black
        else:
            gold = np.float32([0.15, 0.060, 0.025])
            pale = np.float32([0.28, 0.16, 0.085])
            dark = np.float32([0.060, 0.025, 0.012])
            macro = _fbm3(P, 3.0, 3, seed + 11) + 0.35 * (_fbm3(P, 11.0, 2, seed + 12) - 0.5)
            light = 0.85 * _smooth(-0.15, -0.6, N[:, 2]) * _smooth(0.95, 0.75, z) * (~head)  # belly
            light = np.maximum(light, 0.45 * _smooth(0.06, 0.035, eye_d))  # faint pale eye rings
            light = np.maximum(light, 0.8 * head * _smooth(0.80, 0.88, ht))  # muzzle ring
            light = np.maximum(light, legs * 0.6 * _smooth(0.10, 0.03, np.abs(np.abs(y) - 0.12)))  # inner legs
            darken = 0.40 * _smooth(1.25, 1.45, z) * _smooth(0.4, 0.8, N[:, 2]) + 0.45 * (macro - 0.5) \
                + 0.55 * _smooth(0.55, 0.25, z) * legs + 0.30 * head * _smooth(0.35, 0.1, ht)
            base = gold * (1.0 - light[:, None]) + pale * light[:, None]
            base = base * (1.0 - np.clip(darken, 0.0, 1.0)[:, None]) + dark * np.clip(darken, 0.0, 1.0)[:, None]
            base[lab == _SWITCH] = (0.05, 0.03, 0.02)
            rough = np.full(n, 0.76, dtype=np.float32)

        base = base * tone[:, None]
        micro = (streak - 0.5) * 0.0006 + (clump - 0.5) * 0.0012

        # Nose pad: moist, pebbled, mottled.
        pad = (lab == _MUZZLE) & (ht > 0.93)
        peb = _fbm3(P, 320.0, 2, seed + 41)
        mott = _fbm3(P, 22.0, 2, seed + 43)
        pad_c = (np.float32([0.05, 0.045, 0.05]) if holstein else np.float32([0.17, 0.085, 0.06]))
        pad_c = pad_c * (0.8 + 0.4 * mott[:, None]) * (0.85 + 0.3 * peb[:, None])
        if holstein:
            pad_c = pad_c * (1.0 - _smooth(0.55, 0.7, mott)[:, None]) + np.float32([0.36, 0.24, 0.24]) * _smooth(0.55, 0.7, mott)[:, None]
        base[pad] = pad_c[pad]
        rough[pad] = 0.30 + 0.1 * peb[pad]
        micro[pad] = (peb[pad] - 0.5) * 0.0012

        # Udder and teats: thin-haired pink skin.
        sk_c = np.float32([0.52, 0.35, 0.31]) if holstein else np.float32([0.46, 0.28, 0.20])
        base[skin] = (sk_c * (0.85 + 0.3 * mott[:, None]))[skin]
        rough[skin] = 0.52
        micro[skin] = (peb[skin] - 0.5) * 0.0003

        # Dark lashes / lids around the eyes.
        lid = _smooth(0.040, 0.027, eye_d)
        base = base * (1.0 - 0.75 * lid[:, None])

        # Manure and mud on the lower legs and hocks, dust on the belly.
        blot = _fbm3(P, 9.0, 3, seed + 51)
        dirt = _smooth(0.38, 0.07, z) * _smooth(0.35, 0.65, blot) * 0.9
        dirt = np.maximum(dirt, 0.35 * _smooth(-0.3, -0.8, N[:, 2]) * _smooth(0.4, 0.6, blot) * (~skin))
        # Where she lies down: dried mud smears low on the barrel side and over the hip.
        lie = _smooth(0.55, 0.8, np.abs(N[:, 1])) * _smooth(0.62, 0.8, z) * _smooth(1.25, 1.0, z) * (x < 0.3)
        dirt = np.maximum(dirt, 0.40 * lie * _smooth(0.55, 0.75, _fbm3(P, 5.0, 3, seed + 53)) * (~skin))
        dirt_c = np.float32([0.10, 0.075, 0.045]) * (0.8 + 0.4 * blot[:, None])
        base = base * (1.0 - dirt[:, None]) + dirt_c * dirt[:, None]
        rough = np.clip(rough + 0.10 * dirt, 0.2, 0.95)

        base = base * (0.30 + 0.70 * ao)[:, None]
        return base.astype(np.float32), rough.astype(np.float32), micro.astype(np.float32)

    return shade


def _ear_mats(prefix, outer_c, skin_c, fringe_c):
    """Small baked ear materials: hairy outer face and the thinly haired inner skin with a paler hair fringe."""
    import numpy as np
    import bake as BAKE

    out = []
    for face in ("Outer", "Inner"):
        name = f"{prefix} Ear {face}"
        m = _cached_mat(name)
        if m is None:
            sz = 128
            hair = BAKE._tileable_fbm(sz, base_freq=18, octaves=3, seed=719, stretch=(0.25, 4.0))
            V = ((np.arange(sz, dtype=np.float32) + 0.5) / sz)[:, None] * np.ones((1, sz), np.float32)
            if face == "Outer":
                c = np.float32(outer_c)
            else:
                t = 0.7 * _smooth(0.09, 0.02, np.minimum(V, 1.0 - V))[:, :, None]
                c = np.float32(skin_c) * (1.0 - t) + np.float32(fringe_c) * t
            col = (np.ones((sz, sz, 3), np.float32) * c) * (0.85 + 0.3 * hair[:, :, None])
            ao = np.clip(0.8 + 0.2 * hair, 0.6, 1.0)
            rough = np.clip(0.74 + 0.1 * (1.0 - hair), 0.6, 0.9)
            nrm = BAKE._height_to_normal(hair * 0.0012, 0.25, 0.25, strength=0.8)
            m = _baked_organic_mat(name, col, ao, rough, np.zeros((sz, sz), np.float32), nrm, sheen=0.08,
                                   normal_strength=0.5, tag=f"rural36-sdf-ear:{outer_c}:{skin_c}:{fringe_c}")
        out.append(m)
    return out


def cow(P, coll, name, holstein, seed):
    """Anatomical cow (Holstein dairy ~1.47 m at the withers, or a red-gold beef cow ~1.40 m): SDF-sculpted skeleton,
    muscles and udder, baked 3D coat (patches, hair, manure, AO, full-res normals), glossy eyes, ears, cloven hooves.
    ~6.5k triangles."""
    def sculpt():
        sc, lm = _cow_sculpt(holstein, random.Random(seed))
        return sc, lm, _cow_shade(holstein, seed, lm)

    comm = _animal_common_mats()
    ear_out, ear_in = (_ear_mats("Cow Holstein", (0.022, 0.021, 0.023), (0.075, 0.05, 0.046), (0.42, 0.40, 0.36))
                       if holstein else
                       _ear_mats("Cow Brown", (0.14, 0.058, 0.024), (0.07, 0.035, 0.02), (0.40, 0.26, 0.14)))
    scale = 1.0 if holstein else 0.95
    m_eye, m_hoof, m_ear_out, m_ear_in, m_horn = 1, 2, 3, 4, 5

    def parts(bm, uv, lm):
        hl = lm["hl"]
        for i, s in enumerate((-1.0, 1.0)):
            e = lm["eyes"][i]
            _add_uv_ellipsoid(bm, uv, m_eye, e, (0.0165, 0.014, 0.0155), rot_euler=(0.0, 0.0, lm["yaw"]), seg_u=10,
                              seg_v=8)
            _add_sculpted_ear(bm, uv, m_ear_out, m_ear_in, hl(0.07, s * 0.115, -0.015), length=0.21, width=0.115,
                              thickness=0.022, yaw=lm["yaw"] + s * 1.42, pitch=0.12, roll=s * 0.25, cup=0.70, droop=0.10)
            if not holstein:
                hj = [(hl(0.03, s * 0.085, 0.05), 0.030, 0.030), (hl(0.0, s * 0.15, 0.07), 0.024, 0.024),
                      (hl(-0.02, s * 0.20, 0.11), 0.016, 0.016), (hl(0.02, s * 0.225, 0.16), 0.006, 0.006)]
                _add_tapered_limb(bm, uv, m_horn, hj, seg=8, cap_start=False, cap_end=True)
        for hx, hy in lm["hooves"]:
            _add_cloven_hoof(bm, uv, m_hoof, hx, hy)

    tag = "rural36-sdf-v1"
    return _assemble_animal(
        sculpt, 6000, 1024,
        f"Cow Hide {'Holstein' if holstein else 'Brown'} s{seed}",
        dict(sheen=0.18, sheen_rough=0.55, spec_level=0.42, normal_strength=1.0, tag=tag),
        parts, [comm["eye"], comm["hoof"], ear_out, ear_in, comm["horn"]], scale, coll, name)


def _head_frame(p0, mz, side0):
    """Head-local frame from poll p0 to muzzle mz: unit axis a, length L, lateral side, forehead normal f and the
    mapping hl(t, lat, fr) -> world point (t along the head, lat to the side, fr off the forehead)."""
    a = (mz - p0).normalized()
    L = (mz - p0).length
    side = side0.normalized()
    f = a.cross(side).normalized()

    def hl(t, lat, fr):
        return tuple(p0 + a * (t * L) + side * lat + f * fr)

    return a, L, side, f, hl


def _sheep_sculpt(rng, suffolk):
    """Sheep in full fleece (~0.75 m at the withers, head +X, ground z = 0): blocky woolly barrel, square rounded
    hindquarters, wool to the knees and hocks, bare slender legs and a long Roman-nosed face. Cauliflower fleece
    locks are displaced into the surface."""
    from mathutils import Matrix, Vector

    sc = _Sculpt((-0.72, -0.36, 0.022), (0.92, 0.36, 0.98), 0.006)
    yaw = rng.uniform(-0.30, 0.30)
    drop = rng.uniform(-0.10, 0.40)  # some graze head-down
    stride = rng.uniform(-0.04, 0.04)
    W = rng.uniform(0.94, 1.06)  # fleece fullness
    piv = Vector((0.40, 0.0, 0.68))
    rot = Matrix.Rotation(yaw, 3, "Z") @ Matrix.Rotation(drop, 3, "Y")

    def hp(p):
        return tuple(piv + rot @ (Vector(p) - piv))

    # Fleece: barrel, broad flat back, square hindquarters, shoulders, brisket, neck.
    sc.ell((-0.02, 0.0, 0.58), (0.46, 0.24 * W, 0.22), k=0.08, label=_BODY)
    sc.ell((-0.05, 0.0, 0.70), (0.44, 0.21 * W, 0.09), k=0.08, label=_BODY)
    sc.ell((-0.36, 0.0, 0.60), (0.21, 0.235 * W, 0.20), k=0.10, label=_BODY)
    sc.ell((0.28, 0.0, 0.59), (0.22, 0.21 * W, 0.21), k=0.10, label=_BODY)
    sc.ell((0.36, 0.0, 0.47), (0.11, 0.15, 0.11), k=0.08, label=_BODY)
    sc.cone((0.36, 0.0, 0.64), hp((0.53, 0.0, 0.78)), 0.16, 0.095, k=0.08, label=_BODY)
    sc.cone((-0.55, 0.0, 0.70), (-0.63, 0.0, 0.58), 0.055, 0.045, k=0.04, label=_TAIL)  # docked tail
    for s in (-1.0, 1.0):
        sc.cone((0.29, s * 0.12, 0.50), (0.30, s * 0.11, 0.34), 0.085, 0.048, k=0.06, label=_BODY)  # forearm wool
        sc.cone((-0.38, s * 0.13, 0.52), (-0.41, s * 0.11, 0.33), 0.11, 0.052, k=0.06, label=_BODY)  # thigh wool

    # Bare legs (small blend radius keeps a crisp fleece line).
    hooves = []
    for s in (-1.0, 1.0):
        fx = 0.30 + stride * s
        sc.cone((0.30, s * 0.11, 0.37), (fx, s * 0.11, 0.28), 0.030, 0.025, k=0.010, label=_LEG)
        sc.ell((fx + 0.004, s * 0.11, 0.25), (0.024, 0.021, 0.027), k=0.010, label=_LEG)  # knee
        sc.cone((fx + 0.004, s * 0.11, 0.24), (fx + 0.008, s * 0.11, 0.075), 0.016, 0.014, k=0.008, label=_LEG)
        sc.cone((fx - 0.010, s * 0.11, 0.23), (fx - 0.004, s * 0.11, 0.08), 0.009, 0.009, k=0.006, label=_LEG)
        sc.ell((fx + 0.008, s * 0.11, 0.066), (0.019, 0.017, 0.019), k=0.008, label=_LEG)  # fetlock
        sc.cone((fx + 0.008, s * 0.11, 0.06), (fx + 0.022, s * 0.11, 0.030), 0.015, 0.017, k=0.006, label=_LEG)
        hx = -0.42 - stride * s
        sc.cone((-0.40, s * 0.115, 0.37), (hx - 0.022, s * 0.11, 0.25), 0.034, 0.020, k=0.010, label=_LEG)  # gaskin
        sc.ell((hx - 0.024, s * 0.11, 0.245), (0.028, 0.019, 0.024), k=0.008, label=_LEG)  # hock
        sc.cone((hx - 0.020, s * 0.11, 0.24), (hx + 0.006, s * 0.11, 0.075), 0.016, 0.014, k=0.008, label=_LEG)
        sc.ell((hx + 0.006, s * 0.11, 0.066), (0.019, 0.017, 0.019), k=0.008, label=_LEG)
        sc.cone((hx + 0.006, s * 0.11, 0.06), (hx + 0.020, s * 0.11, 0.030), 0.015, 0.017, k=0.006, label=_LEG)
        hooves += [(fx + 0.026, s * 0.11), (hx + 0.024, s * 0.11)]

    # Head: long narrow face, convex (Roman) nasal bridge, prominent lateral eyes; wool cap on the poll.
    a, L, side, f, hl = _head_frame(Vector(hp((0.55, 0.0, 0.84))), Vector(hp((0.74, 0.0, 0.66))),
                                    rot @ Vector((0.0, 1.0, 0.0)))
    A = tuple(a)
    sc.ell(hl(0.14, 0.0, -0.01), (0.09, 0.060, 0.068), axis=A, k=0.03, label=_HEAD)  # cranium
    sc.cone(hl(0.22, 0.0, -0.005), hl(0.84, 0.0, -0.014), 0.057, 0.040, k=0.03, label=_HEAD)  # face
    sc.ell(hl(0.55, 0.0, 0.012), (0.10, 0.032, 0.030), axis=A, k=0.03, label=_HEAD)  # Roman nose
    sc.cone(hl(0.20, 0.0, -0.062), hl(0.78, 0.0, -0.052), 0.048, 0.028, k=0.035, label=_HEAD)  # deep jaw
    sc.ell(hl(0.90, 0.0, -0.028), (0.060, 0.036, 0.046), axis=A, k=0.025, label=_MUZZLE)  # blunt muzzle / lips
    eyes = []
    for s in (-1.0, 1.0):
        sc.ell(hl(0.38, s * 0.038, -0.040), (0.12, 0.024, 0.040), axis=A, k=0.02, label=_HEAD)  # cheek
        sc.ell(hl(0.27, s * 0.050, 0.014), (0.032, 0.019, 0.017), axis=A, k=0.015, label=_HEAD)  # brow
        sc.ell(hl(0.30, s * 0.060, 0.004), (0.012, 0.012, 0.012), k=0.004, sub=True)  # eye socket
        eyes.append(hl(0.30, s * 0.055, 0.004))
    sc.ell(hl(0.02, 0.0, 0.025), (0.065, 0.062, 0.052), axis=A, k=0.015, label=_BODY)  # wool cap

    def detail(P, lab):
        import numpy as np
        out = np.zeros(len(P), dtype=np.float32)
        wool = (lab == _BODY) | (lab == _TAIL)
        Pw = P[wool]
        f1, f2, _, _ = _worley3(Pw, 22.0, 17)  # staples ~4.5 cm
        g1, g2, _, _ = _worley3(Pw, 58.0, 19)  # crimped curls
        lock = np.sqrt(_smooth(0.0, 0.7, f2 - f1))
        curl = _smooth(0.0, 0.35, g2 - g1)
        out[wool] = -(0.0065 * lock + 0.002 * curl + 0.016 * (_fbm3(Pw, 3.5, 3, 23) - 0.5))
        return out

    sc.warp(detail, band=0.02)
    return sc, {"a": a, "L": L, "side": side, "f": f, "hl": hl, "p0": Vector(hl(0.0, 0.0, 0.0)), "eyes": eyes,
                "yaw": yaw, "hooves": hooves}


def _sheep_shade(suffolk, seed, lm):
    """Per-texel fleece (cream locks, dark lanolin creases, dusty weathered tips, dung-stained britch and belly) and
    velvety short hair on the face and legs: black (Suffolk type) or white with a pink nose."""
    import numpy as np

    rng = random.Random(seed * 5 + 1)
    dirt_lvl = rng.uniform(0.7, 1.2)
    cream = np.float32([0.56, 0.52, 0.42]) * rng.uniform(0.9, 1.05)
    p0, a, side, f = (np.float32(lm[k]) for k in ("p0", "a", "side", "f"))
    L = float(lm["L"])
    eyes = [np.float32(e) for e in lm["eyes"]]

    def shade(P, N, lab, ao):
        n = len(P)
        x, z = P[:, 0], P[:, 2]
        wool = (lab == _BODY) | (lab == _TAIL)
        face = (lab == _HEAD) | (lab == _MUZZLE)
        legs = lab == _LEG

        f1, f2, _, cid = _worley3(P, 22.0, 17)
        g1, g2, _, _ = _worley3(P, 58.0, 19)
        lock = np.sqrt(_smooth(0.0, 0.7, f2 - f1))
        curl = _smooth(0.0, 0.35, g2 - g1)
        fib = _fbm3(P, 260.0, 2, seed + 3)
        # Fleece: cream lock bodies, dark greasy creases, tips weathered grey-brown on top.
        crease = np.float32([0.10, 0.085, 0.06])
        wc = cream * (0.86 + 0.28 * cid[:, None]) * (0.85 + 0.25 * fib[:, None])
        wc = crease + (wc - crease) * (0.55 + 0.45 * lock * (0.75 + 0.25 * curl))[:, None]
        top = _smooth(0.3, 0.9, N[:, 2]) * (0.35 + 0.4 * _fbm3(P, 4.0, 2, seed + 5))
        wc = wc * (1.0 - top[:, None] * 0.30) + np.float32([0.28, 0.24, 0.18]) * (top[:, None] * 0.30)

        # Short velvety hair on face and legs.
        if suffolk:
            hc = np.float32([0.020, 0.018, 0.017]) * (0.8 + 0.5 * _fbm3(P, 30.0, 2, seed + 7))[:, None]
            nose_c = np.float32([0.030, 0.026, 0.026])
        else:
            hc = np.float32([0.44, 0.42, 0.37]) * (0.85 + 0.25 * _fbm3(P, 30.0, 2, seed + 7))[:, None]
            nose_c = np.float32([0.28, 0.20, 0.18])
        rel = P - p0
        ht = rel @ a / L
        hlat = rel @ side
        hfr = rel @ f
        nose = face * _smooth(0.91, 0.98, ht)
        hc = hc * (1.0 - nose[:, None]) + nose_c * nose[:, None]
        # Nostril slits and mouth line, drawn dark.
        nost = face * _smooth(0.010, 0.004, np.abs(np.abs(hlat) - 0.017)) * _smooth(0.012, 0.004, np.abs(hfr + 0.002)) \
            * _smooth(0.93, 0.96, ht)
        mouth = face * _smooth(0.006, 0.002, np.abs(hfr + 0.045)) * _smooth(0.80, 0.86, ht)
        hc = hc * (1.0 - 0.85 * np.maximum(nost, mouth)[:, None])
        eye_d = np.min(np.stack([np.linalg.norm(P - e, axis=-1) for e in eyes]), axis=0)
        hc = hc * (1.0 - 0.6 * _smooth(0.020, 0.013, eye_d)[:, None])

        base = np.where(wool[:, None], wc, hc)
        rough = np.where(wool, 0.93, 0.62 - 0.2 * nose).astype(np.float32)
        streak = _fbm3(P, 300.0, 1, seed + 11)
        micro = np.where(wool, (fib - 0.5) * 0.0018 + lock * 0.0012, (streak - 0.5) * 0.0003).astype(np.float32)

        # Dung-stained britch, belly and lower fleece; mud on the lower legs.
        blot = _fbm3(P, 8.0, 3, seed + 13)
        dirt = dirt_lvl * _smooth(-0.40, -0.58, x) * _smooth(0.62, 0.42, z) * _smooth(0.40, 0.65, blot) * wool
        dirt = np.maximum(dirt, dirt_lvl * 0.7 * _smooth(-0.2, -0.7, N[:, 2]) * _smooth(0.35, 0.6, blot) * wool)
        dirt = np.maximum(dirt, 0.8 * _smooth(0.16, 0.05, z) * _smooth(0.3, 0.6, blot) * legs)
        dirt_c = np.float32([0.11, 0.08, 0.05]) * (0.8 + 0.4 * blot[:, None])
        base = base * (1.0 - dirt[:, None]) + dirt_c * dirt[:, None]

        base = base * (0.30 + 0.70 * ao)[:, None]
        return base.astype(np.float32), rough, micro

    return shade


def sheep(P, coll, name, seed):
    """Sheep in full fleece (~0.78 m at the back, ~1.45 m nose to tail): SDF-sculpted fleece with cauliflower locks over
    a lean frame, bare velvety face and legs (Suffolk-type black on odd seeds, white-faced on even), baked 3D fleece
    (lock creases, weathered tips, dung, AO, full-res normals), eyes, drooping ears and small cloven hooves."""
    suffolk = seed % 2 == 1

    def sculpt():
        sc, lm = _sheep_sculpt(random.Random(seed), suffolk)
        return sc, lm, _sheep_shade(suffolk, seed, lm)

    comm = _animal_common_mats()
    ear_out, ear_in = (_ear_mats("Sheep Suffolk", (0.020, 0.018, 0.017), (0.035, 0.028, 0.027), (0.03, 0.026, 0.025))
                       if suffolk else
                       _ear_mats("Sheep Whiteface", (0.50, 0.47, 0.41), (0.42, 0.27, 0.24), (0.50, 0.47, 0.41)))
    m_eye, m_hoof, m_ear_out, m_ear_in = 1, 2, 3, 4

    def parts(bm, uv, lm):
        hl = lm["hl"]
        for i, s in enumerate((-1.0, 1.0)):
            _add_uv_ellipsoid(bm, uv, m_eye, lm["eyes"][i], (0.0105, 0.0085, 0.0095),
                              rot_euler=(0.0, 0.0, lm["yaw"]), seg_u=10, seg_v=8)
            _add_sculpted_ear(bm, uv, m_ear_out, m_ear_in, hl(0.13, s * 0.050, -0.004), length=0.13 if suffolk else 0.11,
                              width=0.055, thickness=0.010, yaw=lm["yaw"] + s * 1.75, pitch=0.55 if suffolk else 0.25,
                              roll=s * 0.30, cup=0.55, droop=0.15)
        for hx, hy in lm["hooves"]:
            _add_cloven_hoof(bm, uv, m_hoof, hx, hy, size=0.45)

    return _assemble_animal(
        sculpt, 4500, 1024,
        f"Sheep Fleece {'Suffolk' if suffolk else 'Whiteface'} s{seed}",
        dict(sheen=0.45, sheen_rough=0.5, spec_level=0.3, normal_strength=1.0, tag="rural36-sdf-v1"),
        parts, [comm["eye"], comm["hoof"], ear_out, ear_in], 1.0, coll, name)


def _pig_sculpt(rng):
    """Large White type sow (~0.74 m at the back, head +X, ground z = 0): long level barrel, deep rounded hams, heavy
    shoulders and jowl, short legs, two rows of teats, a long straight snout with a flat disc and erect ears."""
    from mathutils import Matrix, Vector

    sc = _Sculpt((-0.80, -0.31, 0.022), (1.04, 0.31, 0.83), 0.0075)
    yaw = rng.uniform(-0.30, 0.30)
    drop = rng.uniform(-0.05, 0.30)
    stride = rng.uniform(-0.04, 0.04)
    piv = Vector((0.50, 0.0, 0.55))
    rot = Matrix.Rotation(yaw, 3, "Z") @ Matrix.Rotation(drop, 3, "Y")

    def hp(p):
        return tuple(piv + rot @ (Vector(p) - piv))

    # Barrel, near-level topline/loin, belly, rump.
    sc.ell((-0.04, 0.0, 0.505), (0.55, 0.228, 0.20), k=0.10, label=_BODY)
    sc.chain([((0.42, 0.0, 0.595), 0.105), ((0.05, 0.0, 0.64), 0.12), ((-0.33, 0.0, 0.635), 0.12),
              ((-0.58, 0.0, 0.55), 0.10)], k=0.12, label=_BODY)  # one gentle arch from withers to tail
    sc.ell((0.02, 0.0, 0.385), (0.42, 0.19, 0.10), k=0.12, label=_BODY)  # belly, tucked up before the hams
    sc.ell((-0.59, 0.0, 0.51), (0.12, 0.16, 0.16), k=0.10, label=_BODY)
    for s in (-1.0, 1.0):
        sc.ell((-0.48, s * 0.12, 0.48), (0.21, 0.135, 0.21), k=0.10, label=_BODY)  # ham
        sc.ell((0.33, s * 0.11, 0.49), (0.17, 0.125, 0.18), k=0.10, label=_BODY)  # shoulder
    sc.ell((-0.71, 0.0, 0.42), (0.06, 0.02, 0.14), k=0.04, sub=True)  # cleft between the hams
    # Two rows of teats along the belly.
    for i in range(6):
        tx = -0.30 + i * 0.11
        for s in (-1.0, 1.0):
            sc.ell((tx, s * 0.075, 0.29), (0.012, 0.012, 0.016), k=0.012, label=_TEAT)

    # Short legs: forearm/gaskin, knee/hock, cannon, pastern into the trotters.
    hooves = []
    for s in (-1.0, 1.0):
        fx = 0.36 + stride * s
        sc.cone((0.36, s * 0.13, 0.38), (fx, s * 0.125, 0.19), 0.065, 0.040, k=0.05, label=_LEG)
        sc.ell((fx + 0.005, s * 0.125, 0.18), (0.040, 0.035, 0.040), k=0.02, label=_LEG)
        sc.cone((fx + 0.005, s * 0.125, 0.175), (fx + 0.012, s * 0.125, 0.085), 0.032, 0.028, k=0.015, label=_LEG)
        sc.cone((fx + 0.012, s * 0.125, 0.085), (fx + 0.026, s * 0.125, 0.04), 0.028, 0.030, k=0.010, label=_LEG)
        hx = -0.46 - stride * s
        sc.cone((-0.46, s * 0.13, 0.37), (hx - 0.03, s * 0.125, 0.20), 0.080, 0.040, k=0.05, label=_LEG)
        sc.ell((hx - 0.03, s * 0.125, 0.19), (0.040, 0.030, 0.035), k=0.02, label=_LEG)
        sc.cone((hx - 0.025, s * 0.125, 0.18), (hx + 0.005, s * 0.125, 0.085), 0.030, 0.027, k=0.015, label=_LEG)
        sc.cone((hx + 0.005, s * 0.125, 0.085), (hx + 0.022, s * 0.125, 0.04), 0.027, 0.030, k=0.010, label=_LEG)
        hooves += [(fx + 0.04, s * 0.125), (hx + 0.036, s * 0.125)]

    # Neck and jowl.
    sc.cone((0.40, 0.0, 0.50), hp((0.60, 0.0, 0.50)), 0.18, 0.15, k=0.10, label=_BODY)
    sc.ell(hp((0.58, 0.0, 0.40)), (0.12, 0.11, 0.08), k=0.08, label=_BODY)

    # Head: slightly dished face tapering into a long cylindrical snout with a flat, rimmed disc.
    p0, mz = Vector(hp((0.62, 0.0, 0.62))), Vector(hp((0.98, 0.0, 0.40)))
    a, L, side, f, hl = _head_frame(p0, mz, rot @ Vector((0.0, 1.0, 0.0)))
    A = tuple(a)
    sc.ell(hl(0.12, 0.0, -0.02), (0.12, 0.105, 0.11), axis=A, k=0.05, label=_HEAD)  # cranium
    sc.cone(hl(0.18, 0.0, -0.02), hl(0.84, 0.0, -0.005), 0.10, 0.048, k=0.05, label=_HEAD)  # face
    sc.ell(hl(0.42, 0.0, 0.075), (0.11, 0.06, 0.02), axis=A, k=0.04, sub=True)  # dish
    sc.cone(hl(0.25, 0.0, -0.09), hl(0.82, 0.0, -0.06), 0.06, 0.03, k=0.04, label=_HEAD)  # lower jaw
    sc.cone(hl(0.78, 0.0, 0.0), hl(0.99, 0.0, 0.0), 0.047, 0.052, k=0.02, label=_MUZZLE)  # snout
    sc.ell(tuple(mz + a * 0.23), (0.20, 0.20, 0.20), k=0.006, sub=True)  # flat disc
    eyes = []
    for s in (-1.0, 1.0):
        sc.ell(hl(0.30, s * 0.06, -0.07), (0.13, 0.05, 0.07), axis=A, k=0.05, label=_HEAD)  # cheek / jowl
        sc.ell(hl(0.33, s * 0.072, 0.055), (0.040, 0.030, 0.020), axis=A, k=0.025, label=_HEAD)  # hooded brow
        sc.ell(hl(0.36, s * 0.084, 0.026), (0.011, 0.011, 0.011), k=0.004, sub=True)  # eye socket
        sc.ell(tuple(mz + a * 0.03 + side * (s * 0.020) - f * 0.004), (0.015, 0.008, 0.011), axis=A, k=0.004,
               sub=True)  # nostril
        eyes.append(hl(0.36, s * 0.081, 0.026))

    def detail(P, lab):
        import numpy as np
        x, z = P[:, 0], P[:, 2]
        out = np.zeros(len(P), dtype=np.float32)
        body = lab == _BODY
        # Skin folds around the neck and jowl, wrinkles over the knees and hocks.
        nk = _smooth(0.42, 0.52, x) * _smooth(0.72, 0.60, x) * body
        out += nk * _smooth(0.55, 0.42, z) * 0.0018 * np.clip(np.sin(x * 70.0 + np.sin(z * 11.0) * 1.2), 0.0, 1.0) ** 2
        lg = (lab == _LEG) * _smooth(0.26, 0.16, z) * _smooth(0.08, 0.14, z)
        out += lg * 0.0015 * np.clip(np.sin(z * 260.0), 0.0, 1.0) ** 2
        return out

    sc.warp(detail, band=0.02)
    return sc, {"a": a, "L": L, "side": side, "f": f, "hl": hl, "p0": p0, "mz": mz, "eyes": eyes, "yaw": yaw,
                "hooves": hooves}


def _pig_shade(seed, lm):
    """Per-texel Large White skin: pink with vascular flush on the ears, snout, joints and belly, sparse pale bristles,
    pores, a moist snout disc, mud on the legs and belly and dried mud smears on the flanks."""
    import numpy as np

    rng = random.Random(seed * 3 + 11)
    mud_lvl = rng.uniform(0.6, 1.2)
    p0, a, side, f, mz = (np.float32(lm[k]) for k in ("p0", "a", "side", "f", "mz"))
    L = float(lm["L"])
    eyes = [np.float32(e) for e in lm["eyes"]]

    def shade(P, N, lab, ao):
        n = len(P)
        x, z = P[:, 0], P[:, 2]
        head = (lab == _HEAD) | (lab == _MUZZLE)
        legs = lab == _LEG
        flow = np.tile(np.float32([-1.0, 0.0, -0.4]), (n, 1))
        flow[legs] = (0.0, 0.0, -1.0)
        flow[head] = a
        flow -= N * np.sum(flow * N, axis=-1, keepdims=True)
        flow /= np.maximum(np.linalg.norm(flow, axis=-1, keepdims=True), 1e-6)

        skin = np.float32([0.60, 0.40, 0.33])
        flush = np.float32([0.58, 0.29, 0.24])
        mott = _fbm3(P, 6.0, 3, seed + 3)
        red = 0.35 * _smooth(0.45, 0.75, mott) + 0.45 * _smooth(-0.2, -0.7, N[:, 2]) * (~legs)
        red = np.maximum(red, 0.5 * legs * _smooth(0.24, 0.14, z))
        base = skin * (1.0 - red[:, None]) + flush * red[:, None]
        base = base * (0.90 + 0.18 * _fbm3(P, 22.0, 2, seed + 5))[:, None]
        # Sparse pale bristles streaking along the body.
        br = _smooth(0.62, 0.80, _fbm3(_aniso(P, flow, 520.0, 45.0), 1.0, 2, seed + 7))
        base = base * (1.0 - 0.35 * br[:, None]) + np.float32([0.78, 0.70, 0.62]) * (0.35 * br[:, None])
        pores = _fbm3(P, 420.0, 2, seed + 9)
        rough = (0.56 + 0.10 * pores).astype(np.float32)
        micro = ((pores - 0.5) * 0.00025 + br * 0.0003).astype(np.float32)

        # Snout disc: moist, darker pink, nostrils.
        rel = P - mz
        dz = rel @ a
        disc = (lab == _MUZZLE) * _smooth(-0.01, 0.0, dz)
        base = base * (1.0 - disc[:, None]) + np.float32([0.50, 0.26, 0.23]) * (0.9 + 0.2 * pores[:, None]) * disc[:, None]
        rough = rough * (1.0 - disc) + 0.33 * disc
        lat = rel @ side
        fr = rel @ f
        nost = disc * _smooth(0.016, 0.009, np.sqrt(((np.abs(lat) - 0.020) / 1.0) ** 2 + ((fr + 0.004) / 1.3) ** 2))
        base = base * (1.0 - 0.8 * nost[:, None])
        # Mouth line and eye lids.
        hrel = P - p0
        ht = hrel @ a / L
        mouth = head * _smooth(0.006, 0.002, np.abs(hrel @ f + 0.085 - 0.03 * ht)) * _smooth(0.55, 0.65, ht) \
            * _smooth(0.97, 0.90, ht)
        eye_d = np.min(np.stack([np.linalg.norm(P - e, axis=-1) for e in eyes]), axis=0)
        base = base * (1.0 - 0.7 * mouth[:, None]) * (1.0 - 0.35 * _smooth(0.018, 0.011, eye_d)[:, None])

        # Wet mud on the legs and belly, dried mud smears on the flanks.
        blot = _fbm3(P, 7.0, 3, seed + 13)
        mud = mud_lvl * _smooth(0.22, 0.08, z) * _smooth(0.3, 0.55, blot)
        mud = np.maximum(mud, mud_lvl * 0.7 * _smooth(-0.3, -0.8, N[:, 2]) * _smooth(0.45, 0.65, blot) * (lab != _TEAT))
        dry = mud_lvl * 0.6 * _smooth(0.55, 0.85, np.abs(N[:, 1])) * _smooth(0.68, 0.78, blot) * _smooth(0.62, 0.42, z)
        base = base * (1.0 - mud[:, None]) + np.float32([0.08, 0.06, 0.04]) * mud[:, None]
        base = base * (1.0 - dry[:, None]) + np.float32([0.36, 0.29, 0.21]) * dry[:, None]
        rough = np.clip(rough + 0.25 * dry - 0.15 * mud, 0.25, 0.95)
        micro = micro + (dry * 0.0008 * (_fbm3(P, 90.0, 2, seed + 17) - 0.5)).astype(np.float32)

        base = base * (0.35 + 0.65 * ao)[:, None]
        return base.astype(np.float32), rough.astype(np.float32), micro.astype(np.float32)

    return shade


def pig(P, coll, name):
    """Large White type sow (~0.74 m at the back, ~1.6 m snout to rump): SDF-sculpted barrel, hams, shoulders, jowl,
    teats and snout disc; baked pink skin (vascular flush, bristles, pores, mud, AO, full-res normals); small hooded
    eyes, erect ears, a curly tail and split trotters."""
    seed = 23

    def sculpt():
        sc, lm = _pig_sculpt(random.Random(seed))
        return sc, lm, _pig_shade(seed, lm)

    comm = _animal_common_mats()
    ear_out, ear_in = _ear_mats("Pig", (0.56, 0.36, 0.30), (0.52, 0.27, 0.23), (0.70, 0.60, 0.52))
    m_eye, m_hoof, m_ear_out, m_ear_in = 1, 2, 3, 4

    def parts(bm, uv, lm):
        hl, yaw = lm["hl"], lm["yaw"]
        for i, s in enumerate((-1.0, 1.0)):
            _add_uv_ellipsoid(bm, uv, m_eye, lm["eyes"][i], (0.0085, 0.0065, 0.007), rot_euler=(0.0, 0.0, yaw),
                              seg_u=8, seg_v=6)
            _add_sculpted_ear(bm, uv, m_ear_out, m_ear_in, hl(0.06, s * 0.075, 0.07), length=0.17, width=0.12,
                              thickness=0.012, yaw=yaw + s * 0.55, pitch=-0.85, roll=math.pi + s * 0.35, cup=0.45,
                              droop=0.05)
        for hx, hy in lm["hooves"]:
            _add_cloven_hoof(bm, uv, m_hoof, hx, hy, size=0.55)
        # Curly tail: a corkscrew out of the rump.
        from mathutils import Vector
        root, d = Vector((-0.68, 0.0, 0.60)), Vector((-0.80, 0.0, -0.60)).normalized()
        u, v = Vector((0.0, 1.0, 0.0)), d.cross(Vector((0.0, 1.0, 0.0)))
        joints = []
        for i in range(12):
            t = i / 11
            th = 2.4 * math.pi * t
            p = root + d * (0.13 * t) + (u * math.sin(th) + v * (1.0 - math.cos(th))) * (0.022 * min(1.0, t * 3.0))
            joints.append((tuple(p), 0.012 - 0.007 * t, 0.012 - 0.007 * t))
        _add_tapered_limb(bm, uv, m_ear_out, joints, seg=8, cap_start=False, cap_end=True)

    return _assemble_animal(
        sculpt, 4500, 1024, "Pig Skin Large White",
        dict(sheen=0.22, sheen_rough=0.5, spec_level=0.45, normal_strength=1.0, tag="rural36-sdf-v1"),
        parts, [comm["eye"], comm["hoof"], ear_out, ear_in], 1.0, coll, name)


_WING, _COMB, _NECK = 9, 10, 11


def _chicken_sculpt(rng):
    """Hen (~0.37 m to the comb, head +X, feet added separately): egg-shaped body tilted nose-up, full breast, fluffy
    abdomen and thighs, folded wings with crisp edges, hackled neck, small head with a modest single comb, wattles and
    earlobes, and a raised, laterally compressed tail."""
    from mathutils import Matrix, Vector

    sc = _Sculpt((-0.24, -0.11, 0.07), (0.20, 0.11, 0.395), 0.0022)
    yaw = rng.uniform(-0.45, 0.45)
    drop = rng.uniform(-0.10, 0.35)
    piv = Vector((0.07, 0.0, 0.25))
    rot = Matrix.Rotation(yaw, 3, "Z") @ Matrix.Rotation(drop, 3, "Y")

    def hp(p):
        return tuple(piv + rot @ (Vector(p) - piv))

    sc.ell((0.0, 0.0, 0.20), (0.125, 0.080, 0.085), axis=(1.0, 0.0, 0.25), k=0.03, label=_BODY)
    sc.ell((0.06, 0.0, 0.18), (0.075, 0.074, 0.080), k=0.04, label=_BODY)  # breast
    sc.cone((-0.02, 0.0, 0.25), (-0.11, 0.0, 0.285), 0.062, 0.042, k=0.04, label=_BODY)  # back / saddle
    sc.ell((-0.06, 0.0, 0.165), (0.07, 0.066, 0.05), k=0.04, label=_BODY)  # fluffy abdomen
    for s in (-1.0, 1.0):
        sc.ell((-0.01, s * 0.045, 0.14), (0.040, 0.030, 0.040), k=0.03, label=_BODY)  # thigh fluff
        sc.ell((-0.02, s * 0.066, 0.215), (0.105, 0.017, 0.052), axis=(1.0, 0.0, -0.2), k=0.014, label=_WING)
        sc.ell((-0.14, s * 0.009, 0.31), (0.066, 0.009, 0.032), axis=(-0.65, 0.0, 0.76), k=0.012, label=_TAIL)
    sc.ell((-0.12, 0.0, 0.29), (0.05, 0.035, 0.035), axis=(-0.65, 0.0, 0.76), k=0.03, label=_TAIL)  # coverts
    sc.cone((0.07, 0.0, 0.25), hp((0.11, 0.0, 0.315)), 0.046, 0.026, k=0.03, label=_NECK)  # hackles

    hc = Vector(hp((0.122, 0.0, 0.330)))
    a = (rot @ Vector((1.0, 0.0, -0.15))).normalized()
    up = (rot @ Vector((0.0, 0.0, 1.0))).normalized()
    side = (rot @ Vector((0.0, 1.0, 0.0))).normalized()

    def hl(fw, lat, z):
        return tuple(hc + a * fw + side * lat + up * z)

    sc.ell(tuple(hc), (0.030, 0.021, 0.024), axis=tuple(a), k=0.015, label=_HEAD)
    # Single comb: low blade with five short points; wattles and earlobes.
    sc.ell(hl(0.002, 0.0, 0.022), (0.022, 0.0035, 0.008), axis=tuple(a), k=0.004, label=_COMB)
    for i, fw in enumerate((-0.016, -0.007, 0.002, 0.011, 0.019)):
        hgt = 0.036 - 0.004 * abs(i - 2)
        sc.cone(hl(fw, 0.0, 0.024), hl(fw - 0.003, 0.0, hgt), 0.0042, 0.0026, k=0.003, label=_COMB)
    eyes = []
    for s in (-1.0, 1.0):
        sc.ell(hl(0.019, s * 0.006, -0.020), (0.007, 0.0035, 0.010), k=0.003, label=_COMB)  # wattle
        sc.ell(hl(-0.010, s * 0.020, -0.006), (0.005, 0.002, 0.006), k=0.002, label=_COMB)  # earlobe
        sc.ell(hl(0.008, s * 0.0215, 0.006), (0.004, 0.004, 0.004), k=0.002, sub=True)  # eye socket
        eyes.append(hl(0.008, s * 0.0185, 0.006))
    return sc, {"hc": hc, "a": a, "up": up, "side": side, "hl": hl, "eyes": eyes, "yaw": yaw, "drop": drop}


def _chicken_shade(white, seed, lm):
    """Per-texel plumage: overlapping feathers (cellular noise stretched along the feather flow, tips lit, bases
    shadowed, barbs), white or red-brown with golden hackles, dark tail and cream-edged flight feathers; red comb,
    wattles and bare face skin."""
    import numpy as np

    hc, a, up = np.float32(lm["hc"]), np.float32(lm["a"]), np.float32(lm["up"])
    eyes = [np.float32(e) for e in lm["eyes"]]

    def shade(P, N, lab, ao):
        n = len(P)
        x, z = P[:, 0], P[:, 2]
        comb = lab == _COMB
        head = lab == _HEAD
        neck = lab == _NECK
        wing = lab == _WING
        tail = lab == _TAIL

        flow = np.tile(np.float32([-1.0, 0.0, -0.25]), (n, 1))
        flow[(lab == _BODY) & (x > 0.03)] = (-0.2, 0.0, -1.0)  # breast feathers fall downward
        flow[neck | head] = -a * 0.45 - up * 0.9  # hackles hang down the neck
        flow[tail] = (-0.65, 0.0, 0.76)
        flow[wing] = (-1.0, 0.0, 0.2)
        flow -= N * np.sum(flow * N, axis=-1, keepdims=True)
        flow /= np.maximum(np.linalg.norm(flow, axis=-1, keepdims=True), 1e-6)

        fsize = np.where(neck | head, 0.55, np.where(wing | tail, 1.5, 0.85)).astype(np.float32)
        Q = _aniso(P, flow, 1.0, 0.62) / (0.011 * fsize[:, None])
        f1, f2, off, cid = _worley3(Q, 1.0, seed + 3)
        t = np.sum(off * flow, axis=-1)  # >0 toward the visible feather tip
        tipl = _smooth(-0.6, 0.5, t)
        edge = _smooth(0.10, 0.0, f2 - f1) * _smooth(0.0, 0.3, t)  # only the overlapping tip edge shows
        barb = _fbm3(_aniso(P, flow, 2200.0, 90.0), 1.0, 1, seed + 5)

        if white:
            col = np.float32([0.70, 0.69, 0.64]) * (0.93 + 0.10 * cid[:, None])[:, :]
            col = col * (0.88 + 0.12 * tipl[:, None])
            col = col * (1.0 - 0.05 * edge[:, None])
        else:
            body_c = np.float32([0.25, 0.085, 0.030])
            col = np.tile(body_c, (n, 1)) * (0.85 + 0.3 * cid[:, None])
            gold = np.float32([0.46, 0.22, 0.075])
            hk = (neck | head).astype(np.float32) * (0.6 + 0.4 * tipl)
            col = col * (1.0 - hk[:, None]) + gold * hk[:, None]
            col[tail] = np.float32([0.045, 0.030, 0.022]) * (0.8 + 0.4 * cid[tail, None])
            # Flight feathers: darker vanes with cream edges near the wing tip.
            wt = wing * _smooth(-0.02, -0.09, x)
            col = col * (1.0 - 0.45 * wt[:, None]) + np.float32([0.55, 0.50, 0.40]) * (0.5 * wt * edge)[:, None]
            col = col * (0.80 + 0.20 * tipl[:, None]) * (1.0 - 0.12 * edge[:, None])
        col = col * (0.90 + 0.14 * barb[:, None])

        # Bare red face skin in front of and around the eye, comb, wattles (white hens keep white earlobes).
        rel = P - hc
        face = head * _smooth(-0.004, 0.006, rel @ a) * _smooth(0.012, 0.004, rel @ up)
        red = np.float32([0.40, 0.035, 0.03]) * (0.85 + 0.3 * _fbm3(P, 400.0, 2, seed + 7))[:, None]
        lobe = comb & (np.abs(rel @ np.float32(lm["side"])) > 0.017) & (rel @ a < 0.0)
        skin = np.maximum(comb.astype(np.float32), face)
        col = col * (1.0 - skin[:, None]) + red * skin[:, None]
        if white:
            col[lobe] = (0.66, 0.64, 0.60)
        eye_d = np.min(np.stack([np.linalg.norm(P - e, axis=-1) for e in eyes]), axis=0)
        col = col * (1.0 - 0.5 * _smooth(0.0065, 0.0045, eye_d)[:, None])

        rough = np.where(comb | (face > 0.5), 0.45, 0.72 - 0.08 * tipl).astype(np.float32)
        micro = np.where(comb, (_fbm3(P, 500.0, 2, seed + 9) - 0.5) * 0.0002,
                         tipl * 0.0003 - edge * 0.0002 + (barb - 0.5) * 0.00008).astype(np.float32)
        # Dust and droppings on the lower fluff.
        dirt = 0.5 * _smooth(0.15, 0.10, z) * _smooth(0.4, 0.7, _fbm3(P, 30.0, 2, seed + 11)) * (~comb)
        col = col * (1.0 - dirt[:, None]) + np.float32([0.12, 0.10, 0.07]) * dirt[:, None]

        col = col * (0.35 + 0.65 * ao)[:, None]
        return col.astype(np.float32), rough, micro

    return shade


def _chicken_part_mats():
    """Small baked materials: scaly yellow shanks and toes, horn beak, and an eye with an orange iris and a pupil at
    the +V pole."""
    import numpy as np
    import bake as BAKE

    out = []
    m = _cached_mat("Chicken Leg Scales")
    if m is None:
        sz = 128
        u = (np.arange(sz, dtype=np.float32) + 0.5) / sz
        U, V = np.meshgrid(u, u)
        scales = 0.5 + 0.5 * np.sin(U * 34.0 * math.pi + np.sin(V * 6.0 * math.pi) * 0.8)
        col = np.array([0.55, 0.38, 0.12], dtype=np.float32).reshape(1, 1, 3) * (0.84 + 0.28 * scales[:, :, None])
        ao = np.clip(0.72 + 0.28 * scales, 0.52, 1.0)
        rough = np.clip(0.56 + (1.0 - scales) * 0.14, 0.44, 0.75)
        nrm = BAKE._height_to_normal(scales * 0.0012, 0.10, 0.10, strength=1.0)
        m = _baked_organic_mat("Chicken Leg Scales", col, ao, rough, np.zeros((sz, sz), np.float32), nrm,
                               normal_strength=0.70)
    out.append(m)
    for name, sz, fn in (("Chicken Beak Horn", 64, lambda V: np.float32([0.56, 0.40, 0.13]) * (0.75 + 0.3 * V)),
                         ("Chicken Eye", 64, lambda V: np.where(V > 0.86, 0.0, np.where(V > 0.55, 1.0, 0.3)) *
                          np.float32([0.55, 0.22, 0.03]) + np.float32([0.01, 0.008, 0.006]))):
        m = _cached_mat(name)
        if m is None:
            V = (1.0 - (np.arange(sz, dtype=np.float32) + 0.5) / sz)[:, None, None] * np.ones((1, sz, 1), np.float32)
            col = (fn(V) * np.ones((sz, sz, 3), np.float32)).astype(np.float32)
            nrm = np.zeros((sz, sz, 3), dtype=np.float32)
            nrm[:, :, 2] = 1.0
            eye = name.endswith("Eye")
            m = _baked_organic_mat(name, col, np.ones((sz, sz), np.float32),
                                   np.full((sz, sz), 0.05 if eye else 0.40, np.float32), np.zeros((sz, sz), np.float32),
                                   nrm, coat=0.9 if eye else 0.18, coat_rough=0.03, normal_strength=0.1,
                                   tag="rural36-sdf-v1")
        out.append(m)
    return out


def chicken(P, coll, name, feather):
    """Hen (~0.37 m to the comb): SDF-sculpted body, wings, hackles, tail, comb and wattles; baked 3D plumage
    (overlapping feathers, barbs, AO, full-res normals), white or red-brown by `feather`; beak, orange-iris eyes and
    scaly four-toed feet on z = 0."""
    white = sum(feather) > 2.0
    seed = 31 if white else 37

    def sculpt():
        sc, lm = _chicken_sculpt(random.Random(seed))
        return sc, lm, _chicken_shade(white, seed, lm)

    leg_m, beak_m, eye_m = _chicken_part_mats()
    m_leg, m_beak, m_eye = 1, 2, 3

    def parts(bm, uv, lm):
        hl = lm["hl"]
        _add_tapered_limb(bm, uv, m_beak, [(hl(0.024, 0.0, 0.0), 0.0075, 0.0065), (hl(0.036, 0.0, -0.003), 0.0045, 0.004),
                                           (hl(0.046, 0.0, -0.009), 0.0012, 0.0012)], seg=8, cap_start=False)
        for i, s in enumerate((-1.0, 1.0)):
            _add_uv_ellipsoid(bm, uv, m_eye, lm["eyes"][i], (0.0042, 0.0042, 0.0040),
                              rot_euler=(-s * math.pi * 0.5, 0.0, lm["yaw"]), seg_u=8, seg_v=6)
            # Scaly shank and four toes (three forward, one back).
            fx, fy = 0.005, s * 0.040
            _add_tapered_limb(bm, uv, m_leg, [((-0.006, s * 0.036, 0.120), 0.0075, 0.0075),
                                              ((fx, fy, 0.016), 0.0058, 0.0058)], seg=8, cap_start=False)
            for ang, ln in ((-0.42, 0.048), (0.0, 0.058), (0.42, 0.048), (math.pi, 0.026)):
                d = (math.cos(ang + s * 0.12), math.sin(ang + s * 0.12))
                _add_tapered_limb(bm, uv, m_leg, [((fx, fy, 0.012), 0.0045, 0.0045),
                                                  ((fx + d[0] * ln * 0.6, fy + d[1] * ln * 0.6, 0.006), 0.0036, 0.0036),
                                                  ((fx + d[0] * ln, fy + d[1] * ln, 0.002), 0.0012, 0.0012)],
                                  seg=6, cap_start=True)

    return _assemble_animal(
        sculpt, 2600, 1024,
        f"Chicken Plumage {'White' if white else 'Brown'}",
        dict(sheen=0.35, sheen_rough=0.45, spec_level=0.35, normal_strength=1.0, tag="rural36-sdf-v1"),
        parts, [leg_m, beak_m, eye_m], 1.0, coll, f"Chicken {name}")


# ---- farm structures -------------------------------------------------------------------------------------------------

def _baked_pbr_mat(name, base_lin, ao, rough_map, metal_map, normal_xyz, tile=(1.0, 1.0), coat=0.0, normal_strength=0.9):
    """Build a 1:1 glTF-exportable Principled BSDF material from numpy arrays cached to baked PNGs."""
    import hashlib
    import os
    import numpy as np
    import bake as BAKE
    import toon_kit as K

    if name in K._mats:
        cached = K._mats[name]
        try:
            if cached.name in bpy.data.materials:
                return cached
        except ReferenceError:
            pass
        K._mats.pop(name, None)

    h, w = base_lin.shape[:2]
    key = hashlib.sha256(f"rural51v4:{name}:{w}x{h}:{tile}:{coat:.2f}".encode("utf-8")).hexdigest()[:12]
    stem = f"{BAKE._slug(name)}_{key}"
    p_base = os.path.join(BAKE.BAKED_DIR, f"{stem}_basecolor.png")
    p_orm = os.path.join(BAKE.BAKED_DIR, f"{stem}_orm.png")
    p_norm = os.path.join(BAKE.BAKED_DIR, f"{stem}_normal.png")

    if not (os.path.exists(p_base) and os.path.exists(p_orm) and os.path.exists(p_norm)):
        base_srgb = BAKE._linear_to_srgb(np.clip(base_lin, 0.015, 0.92))
        BAKE._write_png_rgb(p_base, np.round(base_srgb * 255.0).astype(np.uint8))
        orm = np.stack([
            np.clip(ao, 0.0, 1.0),
            np.clip(rough_map, 0.02, 0.98),
            np.clip(metal_map, 0.0, 1.0),
        ], axis=-1)
        BAKE._write_png_rgb(p_orm, np.round(orm * 255.0).astype(np.uint8))
        n_enc = np.clip(normal_xyz * 0.5 + 0.5, 0.0, 1.0)
        BAKE._write_png_rgb(p_norm, np.round(n_enc * 255.0).astype(np.uint8))

    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])

    tc = nt.nodes.new("ShaderNodeTexCoord")
    mp = nt.nodes.new("ShaderNodeMapping")
    mp.inputs["Scale"].default_value = (1.0 / max(tile[0], 1e-3), 1.0 / max(tile[1], 1e-3), 1.0)
    nt.links.new(tc.outputs["UV"], mp.inputs["Vector"])

    tex_col = nt.nodes.new("ShaderNodeTexImage")
    tex_col.name = "BaseColorTex"
    tex_col.image = K._load_baked_image(p_base, "sRGB")
    nt.links.new(mp.outputs["Vector"], tex_col.inputs["Vector"])
    nt.links.new(tex_col.outputs["Color"], bsdf.inputs["Base Color"])

    tex_orm = nt.nodes.new("ShaderNodeTexImage")
    tex_orm.name = "ORMTex"
    tex_orm.image = K._load_baked_image(p_orm, "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_orm.inputs["Vector"])
    sep = nt.nodes.new("ShaderNodeSeparateColor")
    sep.mode = "RGB"
    nt.links.new(tex_orm.outputs["Color"], sep.inputs["Color"])
    nt.links.new(sep.outputs["Green"], bsdf.inputs["Roughness"])
    nt.links.new(sep.outputs["Blue"], bsdf.inputs["Metallic"])

    gltf_out = nt.nodes.new("ShaderNodeGroup")
    gltf_out.node_tree = K._get_gltf_output_group()
    nt.links.new(sep.outputs["Red"], gltf_out.inputs["Occlusion"])

    tex_nor = nt.nodes.new("ShaderNodeTexImage")
    tex_nor.name = "NormalTex"
    tex_nor.image = K._load_baked_image(p_norm, "Non-Color")
    nt.links.new(mp.outputs["Vector"], tex_nor.inputs["Vector"])
    nmap = nt.nodes.new("ShaderNodeNormalMap")
    nmap.space = "TANGENT"
    nmap.inputs["Strength"].default_value = normal_strength
    nt.links.new(tex_nor.outputs["Color"], nmap.inputs["Color"])
    nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])

    if coat > 0.0:
        bsdf.inputs["Coat Weight"].default_value = coat
        bsdf.inputs["Coat Roughness"].default_value = 0.04
    bsdf.inputs["Emission Strength"].default_value = 0.0
    K._mats[name] = m
    return m


# Real pressure-graded tension-rod elevations (metres) for the 14 m concrete stave silo:
# dense near base (0.36-0.50 m spacing where silage lateral pressure peaks), sparser near top (1.12-1.50 m).
_SILO_CONCRETE_Z_BOT = 0.48
_SILO_CONCRETE_Z_TOP = 14.00
_SILO_CONCRETE_HOOP_ZS = (
    0.68, 1.04, 1.40, 1.78, 2.18, 2.60, 3.06, 3.56,
    4.12, 4.74, 5.44, 6.22, 7.10, 8.08, 9.20, 10.45, 11.85, 13.35,
)


def _silo_concrete_mat():
    """Weathered grey precast concrete stave material with real stave joints, height-mapped weathering,
    CC0 scanned concrete grain, and organic rust drips directly beneath the pressure-graded steel hoops."""
    import numpy as np
    import bake as BAKE
    import toon_kit as K

    name = "Silo Concrete Staves"
    if name in K._mats:
        try:
            if K._mats[name].name in bpy.data.materials:
                return K._mats[name]
        except ReferenceError:
            pass

    size = 1024
    # U wraps 2x seamlessly around the 2*pi*2.80 m circumference (8.796 m/tile);
    # V spans the full 13.52 m silo wall height (0.48..14.00 m) so rust drips align with exact hoop elevations.
    z_bot, z_top = _SILO_CONCRETE_Z_BOT, _SILO_CONCRETE_Z_TOP
    wall_h = z_top - z_bot
    tile = (math.tau * 2.80 / 2.0, wall_h)

    u = (np.arange(size, dtype=np.float32) + 0.5) / size
    v = (np.arange(size, dtype=np.float32) + 0.5) / size
    U, V = np.meshgrid(u, v)  # V=0 at top of silo (z=z_top), V=1 at bottom (z=z_bot)
    z_m = z_top - V * wall_h

    # Real precast concrete silo staves: ~0.26 m wide x ~0.75 m tall (10" x 30"), half-staggered
    cols, rows = 34, 18
    ru = U * cols
    ix = np.floor(ru).astype(np.int32) % cols
    rv = V * rows + (ix % 2) * 0.5
    iy = np.floor(rv).astype(np.int32) % rows
    fu = ru - np.floor(ru)
    fv = rv - np.floor(rv)

    # Subtle weathering irregularity along stave joint edges (crisp flat-faced precast staves, narrow mortar seams)
    edge_n = BAKE._tileable_fbm(size, base_freq=28, octaves=2, seed=109)
    ju_w = 0.036 + (edge_n - 0.5) * 0.014
    jv_w = 0.018 + (edge_n - 0.5) * 0.007
    du = np.minimum(fu, 1.0 - fu)
    dv_s = np.minimum(fv, 1.0 - fv)
    ju = np.clip((ju_w - du) / 0.018, 0.0, 1.0)
    jv = np.clip((jv_w - dv_s) / 0.010, 0.0, 1.0)
    joint = np.maximum(ju, jv)
    # Narrow micro-chamfer flanking each stave joint so staves stay flat-faced (not pillowed) while joints stay crisp
    bevel_u = np.clip((0.062 - du) / 0.026, 0.0, 1.0) * (1.0 - ju)
    bevel_v = np.clip((0.032 - dv_s) / 0.014, 0.0, 1.0) * (1.0 - jv)
    bevel = np.maximum(bevel_u, bevel_v)

    stave_var = BAKE._cell_hash(ix, iy, 107)
    stave_warm = BAKE._cell_hash(ix, iy, 139) - 0.5
    macro = BAKE._tileable_fbm(size, base_freq=4, octaves=3, seed=111)
    fine = BAKE._tileable_fbm(size, base_freq=24, octaves=3, seed=113)
    streak = BAKE._tileable_fbm(size, base_freq=10, octaves=3, seed=127, stretch=(5.0, 0.28))
    drip_n = BAKE._tileable_fbm(size, base_freq=18, octaves=3, seed=131, stretch=(6.5, 0.30))

    # Blend scanned CC0 brushed concrete (tiled 4x4 seamlessly across 1024x1024) for photographic concrete grain
    cc0 = BAKE._load_cc0_set("concrete", 256)
    cc0_lum = np.ones((size, size), dtype=np.float32)
    cc0_rough = np.full((size, size), 0.86, dtype=np.float32)
    cc0_ao = np.ones((size, size), dtype=np.float32)
    cc0_norm = None
    if cc0 is not None:
        if cc0["color"] is not None:
            c_tile = np.tile(cc0["color"], (4, 4, 1))
            lum = 0.2126 * c_tile[:, :, 0] + 0.7152 * c_tile[:, :, 1] + 0.0722 * c_tile[:, :, 2]
            cc0_lum = np.clip(lum / max(float(lum.mean()), 1e-4), 0.72, 1.28)
        if cc0["rough"] is not None:
            cc0_rough = np.tile(cc0["rough"], (4, 4))
        if cc0["ao"] is not None:
            cc0_ao = np.tile(cc0["ao"], (4, 4))
        if cc0["normal"] is not None:
            cc0_norm = np.tile(cc0["normal"], (4, 4, 1))

    # Height-dependent natural agricultural concrete weathering
    # 1) Rain-wash darkening & mineral grime streaking down from dome overhang (top 2.2 m)
    top_wash = np.exp(-np.maximum(0.0, z_top - z_m) / 1.45) * np.clip(0.45 + 0.85 * streak, 0.0, 1.0)
    # 2) Damp splash & darker aged concrete near base (bottom 3.0 m)
    bot_damp = np.exp(-np.maximum(0.0, z_m - z_bot) / 2.20) * np.clip(0.55 + 0.65 * macro, 0.0, 1.0)
    # 3) Subtle vertical silage-acid / mineral staining along scattered stave seams in lower half
    lower_mask = np.clip((7.5 - z_m) / 5.0, 0.0, 1.0)
    seam_stain = np.clip((streak - 0.56) * 2.4, 0.0, 1.0) * lower_mask * (0.35 + 0.65 * np.clip(ju + bevel_u * 0.7, 0.0, 1.0))

    # 4) Organic rust drips & oxidation stains directly below the REAL tension-rod heights
    rust_drip = np.zeros((size, size), dtype=np.float32)
    hoop_stain = np.zeros((size, size), dtype=np.float32)
    rng_r = np.random.default_rng(5103)
    for h_idx, zh in enumerate(_SILO_CONCRETE_HOOP_ZS):
        # Distance downward below hoop in metres (positive below hoop)
        dz_down = zh - z_m
        below = dz_down >= -0.015
        # Tight dark contact-oxidation line right under each steel rod
        hoop_stain += np.where(below, np.exp(-np.maximum(0.0, dz_down) / 0.045), 0.0) * 0.24
        # Continuous irregular rust wash weeping down from weathered rods (stronger on mid/lower hoops)
        h_strength = 0.62 + 0.38 * (1.0 - (zh - z_bot) / wall_h)
        wash_len = 0.28 + 0.38 * streak
        wash = np.where(below, np.exp(-np.maximum(0.0, dz_down) / wash_len), 0.0)
        wash *= np.clip((drip_n - 0.40) * 2.4, 0.0, 1.0) * 0.48 * h_strength
        rust_drip += wash
        # Discrete prominent rust drip plumes (e.g. under turnbuckles, corroded spots, stave joints)
        n_plumes = 8 if zh < 6.5 else 5
        for _ in range(n_plumes):
            u0 = float(rng_r.uniform(0.0, 1.0))
            w_u = float(rng_r.uniform(0.006, 0.018))
            d_len = float(rng_r.uniform(0.32, 1.05)) * (0.85 + 0.35 * h_strength)
            amp = float(rng_r.uniform(0.34, 0.74)) * h_strength
            # Periodic distance in U so plumes never clip at U=0/1 seam
            du_p = np.abs(((U - u0 + 0.5) % 1.0) - 0.5)
            # Slight downward taper + streak break-up
            taper = 1.0 + np.maximum(0.0, dz_down) * 0.65
            plume = np.where(
                below & (dz_down < d_len * 2.5),
                np.exp(-((du_p / (w_u * taper)) ** 2)) * np.exp(-np.maximum(0.0, dz_down) / d_len),
                0.0,
            )
            rust_drip += plume * amp * (0.62 + 0.52 * drip_n)

    rust_drip = np.clip(rust_drip, 0.0, 0.85)
    hoop_stain = np.clip(hoop_stain, 0.0, 0.55)

    # Physical weathered outdoor grey concrete palette (cool-neutral weathered Portland grey, NOT white!)
    base = np.array([0.275, 0.274, 0.266], dtype=np.float32).reshape(1, 1, 3)
    warm_shift = np.stack([stave_warm * 0.020, stave_warm * 0.009, -stave_warm * 0.017], axis=-1)
    mortar = np.array([0.140, 0.139, 0.134], dtype=np.float32).reshape(1, 1, 3)
    grime = np.array([0.130, 0.134, 0.124], dtype=np.float32).reshape(1, 1, 3)
    rust_col = np.array([0.22, 0.082, 0.032], dtype=np.float32).reshape(1, 1, 3)
    efflor = np.array([0.38, 0.375, 0.355], dtype=np.float32).reshape(1, 1, 3)

    # Combine per-stave variation, CC0 concrete grain, and subtle macro mottling
    tone = (0.87 + stave_var * 0.22) * (0.76 + 0.24 * cc0_lum) * (0.92 + fine * 0.14) * (0.92 + macro * 0.16)
    col = (base + warm_shift) * tone[:, :, None]

    # Apply weathering overlays
    grime_amt = np.clip(top_wash * 0.42 + bot_damp * 0.36 + hoop_stain * 0.30 + np.maximum(streak - 0.48, 0.0) * 0.28, 0.0, 0.65)
    col = col * (1.0 - grime_amt[:, :, None]) + grime * grime_amt[:, :, None]
    col = col * (1.0 - seam_stain[:, :, None] * 0.28) + efflor * (seam_stain[:, :, None] * 0.28)
    col = col * (1.0 - rust_drip[:, :, None] * 0.80) + rust_col * (rust_drip[:, :, None] * 0.80)
    col = col * (1.0 - joint[:, :, None] * 0.78) + mortar * (joint[:, :, None] * 0.78)

    ao = np.clip((0.82 + 0.18 * cc0_ao) * (1.0 - joint * 0.50 - bevel * 0.08 - hoop_stain * 0.20 - rust_drip * 0.14), 0.28, 1.0)
    col = np.clip(col * (0.78 + 0.22 * ao[:, :, None]), 0.035, 0.70)

    rough = np.clip(
        0.78 + (cc0_rough - 0.75) * 0.35 + (fine - 0.5) * 0.10 + joint * 0.11 + rust_drip * 0.08 + bot_damp * 0.04,
        0.68, 0.97,
    )
    metal = np.zeros((size, size), dtype=np.float32)

    # Flat-faced precast stave relief + RNM blend with scanned CC0 concrete micro-normals
    height = (1.0 - joint) * 0.0048 - bevel * 0.0010 + stave_var * 0.0010 + fine * 0.0014
    proc_norm = BAKE._height_to_normal(height, tile[0], tile[1], strength=1.10)
    if cc0_norm is not None:
        # Soften CC0 normal slightly so scanned grain complements stave joints without noisy sparkle
        cn = cc0_norm.copy()
        cn[:, :, 0] *= 0.45
        cn[:, :, 1] *= 0.45
        cn = cn / np.maximum(np.linalg.norm(cn, axis=-1, keepdims=True), 1e-5)
        normal = BAKE._blend_normals_rnm(proc_norm, cn)
    else:
        normal = proc_norm

    return _baked_pbr_mat(name, col, ao, rough, metal, normal, tile=tile, coat=0.0, normal_strength=0.95)


def _silo_harvestore_mat():
    """Deep cobalt-navy glass-fused-to-steel bolted silo panels with subtle seam & bolt relief."""
    import numpy as np
    import bake as BAKE
    import toon_kit as K

    name = "Silo Harvestore Panels"
    if name in K._mats:
        try:
            if K._mats[name].name in bpy.data.materials:
                return K._mats[name]
        except ReferenceError:
            pass

    size = 512
    tile = (2.4, 1.45)
    u = (np.arange(size, dtype=np.float32) + 0.5) / size
    v = (np.arange(size, dtype=np.float32) + 0.5) / size
    U, V = np.meshgrid(u, v)

    # Bolted rectangular glass-enamel sheets (2 panels across x 1 course tall per tile)
    cols = 2
    ru = U * cols
    ix = np.floor(ru).astype(np.int32) % cols
    fu = ru - np.floor(ru)
    fv = V
    su = np.clip((0.014 - np.minimum(fu, 1.0 - fu)) / 0.007, 0.0, 1.0)
    sv = np.clip((0.022 - np.minimum(fv, 1.0 - fv)) / 0.010, 0.0, 1.0)
    seam = np.maximum(su, sv)

    # Bolt heads spaced along horizontal & vertical overlap seams
    nb_u, nb_v = 16, 10
    bu = ((U * nb_u) % 1.0) - 0.5
    bv_h = ((V - 0.032) * nb_v)
    bv_h2 = ((V - 0.968) * nb_v)
    bolt_h = np.exp(-((bu / 0.14) ** 2 + (bv_h / 0.16) ** 2)) + np.exp(-((bu / 0.14) ** 2 + (bv_h2 / 0.16) ** 2))
    bv = ((V * nb_v) % 1.0) - 0.5
    bu_v = ((fu - 0.032) * nb_u / cols)
    bu_v2 = ((fu - 0.968) * nb_u / cols)
    bolt_v = np.exp(-((bu_v / 0.14) ** 2 + (bv / 0.16) ** 2)) + np.exp(-((bu_v2 / 0.14) ** 2 + (bv / 0.16) ** 2))
    bolts = np.clip(bolt_h + bolt_v, 0.0, 1.0)

    wav = BAKE._tileable_fbm(size, base_freq=3, octaves=2, seed=211)
    panel_var = BAKE._cell_hash(ix, np.zeros_like(ix), 223)
    base = np.array([0.032, 0.088, 0.245], dtype=np.float32).reshape(1, 1, 3)
    bolt_col = np.array([0.28, 0.30, 0.33], dtype=np.float32).reshape(1, 1, 3)
    col = base * (0.94 + panel_var[:, :, None] * 0.10 + (wav[:, :, None] - 0.5) * 0.06)
    col = col * (1.0 - seam[:, :, None] * 0.38)
    col = col * (1.0 - bolts[:, :, None] * 0.55) + bolt_col * (bolts[:, :, None] * 0.55)

    ao = np.clip(1.0 - seam * 0.35, 0.50, 1.0)
    rough = np.clip(0.22 + (wav - 0.5) * 0.06 + seam * 0.18 + bolts * 0.12, 0.14, 0.55)
    metal = np.clip(0.42 + bolts * 0.40, 0.0, 0.90)
    height = (1.0 - seam) * 0.002 + bolts * 0.0035 + wav * 0.0004
    normal = BAKE._height_to_normal(height, tile[0], tile[1], strength=1.0)
    return _baked_pbr_mat(name, col, ao, rough, metal, normal, tile=tile, coat=0.88, normal_strength=0.85)


def _hay_bale_mats():
    """Return (side_mat, end_mat) baked GLB-safe PBR hay textures (circumferential fibers & spiral windrow ends)."""
    import numpy as np
    import bake as BAKE
    import toon_kit as K

    side_name, end_name = "Hay Bale Side", "Hay Bale End"
    cached_ok = True
    for nm in (side_name, end_name):
        if nm not in K._mats:
            cached_ok = False
        else:
            try:
                if K._mats[nm].name not in bpy.data.materials:
                    cached_ok = False
            except ReferenceError:
                cached_ok = False
    if cached_ok:
        return K._mats[side_name], K._mats[end_name]

    size = 512
    u = (np.arange(size, dtype=np.float32) + 0.5) / size
    v = (np.arange(size, dtype=np.float32) + 0.5) / size
    U, V = np.meshgrid(u, v)

    # 1) Circumferential wrapped straw fibers (running horizontally along U)
    tile_s = (1.25, 1.25)
    warp = BAKE._tileable_fbm(size, base_freq=4, octaves=2, seed=307) * 0.045
    fib_coarse = BAKE._tileable_fbm(size, base_freq=6, octaves=3, seed=311, stretch=(0.18, 3.6))
    fib_fine = BAKE._tileable_fbm(size, base_freq=18, octaves=3, seed=317, stretch=(0.14, 5.2))
    straw_band = 0.5 + 0.5 * np.sin((V + warp) * 140.0 * math.pi + fib_coarse * 5.0)
    straw_h = 0.45 * fib_coarse + 0.35 * fib_fine + 0.20 * straw_band
    # Draw crisp layered golden/olive/sun-bleached stalks for unmistakable hay texture
    rng = np.random.default_rng(353)
    stalk_h = straw_h.copy()
    stalk_hue = BAKE._tileable_fbm(size, base_freq=5, octaves=3, seed=331, stretch=(0.35, 2.0))
    for _ in range(420):
        y0 = int(rng.integers(0, size))
        x0 = int(rng.integers(0, size))
        length = int(rng.integers(55, 190))
        slope = float(rng.uniform(-0.07, 0.07))
        val = float(rng.uniform(0.55, 1.0))
        thick = int(rng.integers(1, 3))
        xs = (x0 + np.arange(length)) % size
        ys = (np.round(y0 + np.arange(length) * slope).astype(np.int32)) % size
        for dt in range(thick):
            stalk_h[(ys + dt) % size, xs] = np.maximum(stalk_h[(ys + dt) % size, xs], val)

    gold = np.array([0.48, 0.37, 0.15], dtype=np.float32).reshape(1, 1, 3)
    bleached = np.array([0.58, 0.48, 0.24], dtype=np.float32).reshape(1, 1, 3)
    olive = np.array([0.33, 0.29, 0.13], dtype=np.float32).reshape(1, 1, 3)
    shadow = np.array([0.16, 0.12, 0.055], dtype=np.float32).reshape(1, 1, 3)

    t_olive = np.clip((stalk_hue - 0.52) * 2.2, 0.0, 0.55)[:, :, None]
    t_bleach = np.clip((0.46 - stalk_hue) * 2.0, 0.0, 0.45)[:, :, None]
    col_s = gold * (1.0 - t_olive - t_bleach) + olive * t_olive + bleached * t_bleach
    crevice = np.clip((0.48 - stalk_h) * 2.2, 0.0, 0.72)[:, :, None]
    col_s = col_s * (0.72 + 0.46 * stalk_h[:, :, None]) * (1.0 - crevice) + shadow * crevice
    ao_s = np.clip(0.45 + 0.55 * stalk_h, 0.30, 1.0)
    col_s = np.clip(col_s, 0.04, 0.72)
    rough_s = np.clip(0.92 - stalk_h * 0.07, 0.80, 0.97)
    metal_s = np.zeros((size, size), dtype=np.float32)
    norm_s = BAKE._height_to_normal(stalk_h * 0.014, tile_s[0], tile_s[1], strength=1.25)
    side_mat = _baked_pbr_mat(side_name, col_s, ao_s, rough_s, metal_s, norm_s, tile=tile_s, normal_strength=1.0)

    # 2) Irregular windrow spiral end face (1024x1024 mapped [0,1]x[0,1] onto circular bale end)
    # Real round-baler windrow ends have bold, irregular overlapping hay layers with strongly varying width,
    # deep broken dark folds that open/close/fork, tangled core, and bundled + loose cross-bridging straw stems.
    esize = 1024
    eu = (np.arange(esize, dtype=np.float32) + 0.5) / esize
    ev = (np.arange(esize, dtype=np.float32) + 0.5) / esize
    EU, EV = np.meshgrid(eu, ev)

    # Slightly off-center bale core (real round bales never roll mathematically centered)
    dx = (EU - 0.53) * 2.0
    dy = (EV - 0.48) * 2.0
    rad = np.sqrt(dx * dx + dy * dy)
    ang = np.arctan2(dy, dx)

    # Multi-scale organic domain warping & intermittency fields
    warp_lo = BAKE._tileable_fbm(esize, base_freq=3, octaves=3, seed=359)
    noise_e = BAKE._tileable_fbm(esize, base_freq=7, octaves=3, seed=367)
    noise_f = BAKE._tileable_fbm(esize, base_freq=22, octaves=3, seed=373)
    break_lo = BAKE._tileable_fbm(esize, base_freq=4, octaves=3, seed=379)
    break_hi = BAKE._tileable_fbm(esize, base_freq=10, octaves=2, seed=383)
    pocket_n = BAKE._tileable_fbm(esize, base_freq=8, octaves=3, seed=397)
    fork_mask_n = BAKE._tileable_fbm(esize, base_freq=5, octaves=2, seed=401)

    # Non-uniform radial layer density (monotone integral -> individual windrow layers vary ~2.8x in width!)
    r_lut = np.linspace(0.0, 1.35, 512, dtype=np.float32)
    layer_dens = (
        1.0
        + 0.52 * np.sin(r_lut * 11.2 + 0.5)
        + 0.36 * np.cos(r_lut * 19.5 - 1.4)
        + 0.24 * np.sin(r_lut * 29.0 + 2.2)
    )
    layer_dens = np.clip(layer_dens, 0.38, 2.15)
    cum_t = np.cumsum(layer_dens)
    cum_t = (cum_t - cum_t[0]) / max(float(cum_t[int(511 / 1.35)] - cum_t[0]), 1e-4) * 5.6

    # Strong organic radial bulge/pinch by angle + spatial domain warp so layers thicken & pinch organically
    r_distorted = np.clip(
        rad
        + 0.068 * np.cos(2.0 * ang + 0.4) * np.clip(rad, 0.0, 1.0)
        + 0.044 * np.sin(3.0 * ang - 1.0) * np.clip(rad, 0.0, 1.0)
        + 0.025 * np.cos(5.0 * ang + 1.7) * np.clip(rad, 0.0, 1.0)
        + (warp_lo - 0.5) * 0.19,
        0.0, 1.34,
    )
    turns_r = np.interp(r_distorted, r_lut, cum_t).astype(np.float32)

    # Primary irregular spiral + secondary splitting/forking fold so windrow layers visually tuck and branch
    sp_phase = turns_r - ang / math.tau + (warp_lo - 0.5) * 0.92 + (noise_e - 0.5) * 0.52
    sp_frac = sp_phase - np.floor(sp_phase)
    d_seam = np.minimum(sp_frac, 1.0 - sp_frac)

    # Genuine breaks: crevice drops cleanly to 0.0 across ~35% of each turn (no continuous pastry spiral!)
    break_field = break_lo * 0.64 + break_hi * 0.36
    gap_lin = np.clip((break_field - 0.34) / 0.32, 0.0, 1.0)
    gap_mask = gap_lin * np.sqrt(np.maximum(gap_lin, 1e-6)) * (gap_lin > 0.0)
    core_fade = np.clip((rad - 0.11) / 0.18, 0.0, 1.0)
    rim_fade = np.clip((1.05 - rad) / 0.13, 0.0, 1.0)

    # Spatially varying crevice width (tight pinch vs wide dark folded gap)
    seam_w = 0.065 + 0.145 * noise_e
    sp_seam = np.exp(-((d_seam / seam_w) ** 2)) * gap_mask * core_fade * rim_fade

    # Secondary tucked/forking sub-folds (appear only where fork_mask_n > 0.55)
    sp2_frac = (sp_phase + 0.48 + (noise_e - 0.5) * 0.25) % 1.0
    d_seam2 = np.minimum(sp2_frac, 1.0 - sp2_frac)
    fork_m = np.clip((fork_mask_n - 0.52) / 0.32, 0.0, 1.0)
    sp_fork = np.exp(-((d_seam2 / (0.06 + 0.09 * pocket_n)) ** 2)) * fork_m * core_fade * rim_fade * 0.72

    # Organic matted compression pockets + chaotic inner core folds (independent of main spiral)
    pock_lin = np.clip((0.38 - pocket_n) / 0.26, 0.0, 1.0)
    pockets = pock_lin * pock_lin * 0.65
    core_folds = (1.0 - core_fade) * np.clip((0.46 - noise_e) / 0.30, 0.0, 1.0) * 0.70

    crevice_base = np.clip(np.maximum(sp_seam, sp_fork) * 0.96 + pockets * 0.48 + core_folds * 0.65, 0.0, 0.96)

    # Asymmetric overlapping windrow ridge (pure organic noise + layer crown, no sine-wave fingerprint ripples)
    layer_crown = np.sin(np.clip(sp_frac, 0.0, 1.0) * math.pi) * (0.55 + 0.45 * warp_lo)
    micro_n = BAKE._tileable_fbm(esize, base_freq=48, octaves=2, seed=409)
    end_h = np.clip(
        (0.28 + 0.24 * layer_crown + 0.24 * noise_f + 0.14 * micro_n) * (1.0 - crevice_base * 0.78),
        0.04, 0.84,
    )

    # Rich golden/amber/olive/sun-bleached hay base (deep warm crevice shadows so windrow reads clearly from 3-10 m!)
    deep_shadow = np.array([0.085, 0.062, 0.024], dtype=np.float32).reshape(1, 1, 3)
    t_oe = np.clip((noise_e - 0.45) * 2.0, 0.0, 0.52)[:, :, None]
    t_be = np.clip((0.46 - warp_lo) * 1.9, 0.0, 0.46)[:, :, None]
    col_e = gold * (1.0 - t_oe - t_be) + olive * t_oe + bleached * t_be
    col_e = col_e * (0.56 + 0.58 * end_h[:, :, None])

    # Pass 1 & 2: Paint ~780 dense bundled windrow straw wisps (each bundle = 4-6 parallel flowing stalks)
    # BEFORE applying the deepest windrow crevices, so the fibrous hay lives INSIDE each rolled layer!
    rng_e = np.random.default_rng(5189)
    half_e = esize * 0.5
    cx_e = esize * 0.53
    cy_e = esize * 0.48
    stem_palette = np.array([
        [0.49, 0.37, 0.15],   # warm golden straw
        [0.58, 0.48, 0.22],   # sun-bleached pale straw
        [0.40, 0.30, 0.115],  # deep amber hay
        [0.33, 0.28, 0.125],  # dried olive grass
        [0.53, 0.43, 0.21],   # sunlit buff straw
    ], dtype=np.float32)

    def _paint_stems(count, r_lo, r_hi, ajit, l_lo, l_hi, h_lo, h_hi, thick_rng, smult, cross_frac, bundle_n, bridge_crevice):
        u_r = rng_e.uniform(0.0, 1.0, size=count)
        rrs = r_lo + (r_hi - r_lo) * np.sqrt(u_r)
        aas = rng_e.uniform(0.0, math.tau, size=count)
        is_cross = rng_e.uniform(0.0, 1.0, size=count) < cross_frac
        da_rand = rng_e.uniform(-ajit, ajit, size=count)
        da_cross = rng_e.uniform(-1.35, 1.35, size=count)
        slens = rng_e.integers(l_lo, l_hi + 1, size=count)
        curvs = rng_e.uniform(-0.007, 0.007, size=count)
        hvals = rng_e.uniform(h_lo, h_hi, size=count).astype(np.float32)
        p_idx = rng_e.integers(0, len(stem_palette), size=count)
        tones = rng_e.uniform(0.82, 1.16, size=count).astype(np.float32) * smult

        for k in range(count):
            rr = float(rrs[k])
            aa = float(aas[k])
            sx0 = cx_e + rr * half_e * math.cos(aa)
            sy0 = cy_e + rr * half_e * math.sin(aa)
            if rr < 0.17 or is_cross[k]:
                tang0 = aa + math.pi * 0.5 + float(da_cross[k])
            else:
                tang0 = aa + math.pi * 0.5 + float(da_rand[k])
            slen0 = int(slens[k])
            n_sub = int(rng_e.integers(bundle_n[0], bundle_n[1] + 1))
            base_col = stem_palette[p_idx[k]] * float(tones[k])
            ca0, sa0 = math.cos(tang0), math.sin(tang0)
            for bi in range(n_sub):
                lat = (bi - (n_sub - 1) * 0.5) * float(rng_e.uniform(2.2, 3.8))
                sx = sx0 + (-sa0) * lat + float(rng_e.uniform(-4.0, 4.0))
                sy = sy0 + ca0 * lat + float(rng_e.uniform(-4.0, 4.0))
                tang_a = tang0 + float(rng_e.uniform(-0.10, 0.10))
                ca, sa = math.cos(tang_a), math.sin(tang_a)
                slen = max(16, int(slen0 * float(rng_e.uniform(0.75, 1.15))))
                ts = np.arange(slen, dtype=np.float32) - (slen - 1) * 0.5
                curve = (0.0038 / max(rr, 0.24)) + float(curvs[k])
                bend = (ts * ts) * curve * 0.085
                xs = np.round(sx + ts * ca - bend * sa).astype(np.int32)
                ys = np.round(sy + ts * sa + bend * ca).astype(np.int32)
                valid = (xs >= 2) & (xs < esize - 2) & (ys >= 2) & (ys < esize - 2)
                xs, ys = xs[valid], ys[valid]
                if xs.size == 0:
                    continue
                hv = float(hvals[k]) * float(rng_e.uniform(0.90, 1.08))
                scol = base_col * float(rng_e.uniform(0.86, 1.12))
                taper_h = 0.85 + 0.15 * np.sin(np.linspace(0.15, math.pi - 0.15, xs.size, dtype=np.float32))
                hv_arr = hv * taper_h
                if not bridge_crevice:
                    # Keep layer-internal bundles recessed inside open crevices so windrow gaps stay crisp!
                    crev_here = crevice_base[ys, xs]
                    hv_arr = hv_arr * (1.0 - crev_here * 0.72)
                    scol_px = scol[None, :] * (1.0 - crev_here[:, None] * 0.72) + deep_shadow[0, 0][None, :] * (crev_here[:, None] * 0.72)
                else:
                    scol_px = np.broadcast_to(scol[None, :], (xs.size, 3))
                # Soft dark contact shadow 1-2 px beside each stalk
                ox, oy = int(round(-sa * 1.4)), int(round(ca * 1.4))
                col_e[ys + oy, xs + ox] *= 0.80
                thick = int(rng_e.integers(thick_rng[0], thick_rng[1] + 1))
                for dt in range(thick):
                    off = dt - (thick - 1) * 0.5
                    px_x = xs + int(round(off * (-sa)))
                    px_y = ys + int(round(off * ca))
                    mask = hv_arr >= end_h[px_y, px_x] - 0.08
                    if np.any(mask):
                        my, mx = px_y[mask], px_x[mask]
                        end_h[my, mx] = np.maximum(end_h[my, mx], hv_arr[mask])
                        blend = 0.78 if dt == 0 else 0.56
                        col_e[my, mx] = col_e[my, mx] * (1.0 - blend) + scol_px[mask] * blend

    # 1) Dense bundled hay layers covering 100% of the end face along the irregular rolled windrow
    _paint_stems(1350, 0.01, 1.04, 0.32, 38, 138, 0.40, 0.80, (2, 4), 0.96, 0.14, (4, 6), bridge_crevice=False)
    # 1b) Chaotic tangled core hay mass (rad < 0.26) so the center reads as real compressed hay, not a swirl
    _paint_stems(220, 0.00, 0.26, 1.35, 22, 68, 0.44, 0.82, (2, 3), 0.94, 0.85, (2, 4), bridge_crevice=False)

    # Apply strong shadowed windrow crevices & pockets onto the bundled mat so the irregular spiral reads clearly!
    col_e = col_e * (1.0 - crevice_base[:, :, None] * 0.76) + deep_shadow * (crevice_base[:, :, None] * 0.76)
    end_h = np.clip(end_h * (1.0 - crevice_base * 0.64), 0.03, 0.90)

    # 2) Loose surface & cross-cutting straw stems painted OVER the crevices (physically bridging breaks & fraying rim/core!)
    _paint_stems(620, 0.00, 1.05, 0.58, 30, 118, 0.58, 0.88, (2, 3), 1.05, 0.46, (1, 2), bridge_crevice=True)

    # Soft organic darkening in tangled core without a neat bullseye dot
    core_dim = 1.0 - 0.14 * np.exp(-(rad / 0.22) ** 2) * (0.45 + 0.55 * noise_e)
    col_e = col_e * core_dim[:, :, None]
    ao_e = np.clip((0.34 + 0.66 * end_h) * (1.0 - crevice_base * 0.36), 0.20, 1.0)
    col_e = np.clip(col_e, 0.036, 0.72)
    rough_e = np.clip(0.95 - end_h * 0.07, 0.83, 0.98)
    metal_e = np.zeros((esize, esize), dtype=np.float32)
    # Light 3x3 binomial anti-aliasing on heightfield before normal derivation to eliminate diagonal pixel-step jaggies
    h_x = 0.25 * np.roll(end_h, -1, axis=1) + 0.50 * end_h + 0.25 * np.roll(end_h, 1, axis=1)
    h_aa = 0.25 * np.roll(h_x, -1, axis=0) + 0.50 * h_x + 0.25 * np.roll(h_x, 1, axis=0)
    norm_e = BAKE._height_to_normal((0.40 * end_h + 0.60 * h_aa) * 0.018, 1.5, 1.5, strength=1.18)
    end_mat = _baked_pbr_mat(end_name, col_e, ao_e, rough_e, metal_e, norm_e, tile=(1.0, 1.0), normal_strength=0.95)
    return side_mat, end_mat


def _add_tube_path(bm, uv_layer, mi, pts, radius, seg=8, closed=False, cap=True):
    """Sweep a smooth circular tube of `radius` along 3D polyline `pts` directly into `bm`."""
    from mathutils import Vector

    n_pts = len(pts)
    if n_pts < 2:
        return
    rings = []
    cum_len = [0.0]
    for i in range(1, n_pts):
        cum_len.append(cum_len[-1] + (Vector(pts[i]) - Vector(pts[i - 1])).length)

    prev_n = None
    for i in range(n_pts):
        p = Vector(pts[i])
        if closed:
            t = (Vector(pts[(i + 1) % n_pts]) - Vector(pts[(i - 1) % n_pts])).normalized()
        elif i == 0:
            t = (Vector(pts[1]) - p).normalized()
        elif i == n_pts - 1:
            t = (p - Vector(pts[i - 1])).normalized()
        else:
            t = (Vector(pts[i + 1]) - Vector(pts[i - 1])).normalized()
        if t.length < 1e-6:
            t = Vector((0.0, 0.0, 1.0))
        if prev_n is None:
            ref = Vector((0.0, 0.0, 1.0)) if abs(t.z) < 0.9 else Vector((1.0, 0.0, 0.0))
            n = t.cross(ref).normalized()
        else:
            n = prev_n - t * prev_n.dot(t)
            if n.length < 1e-5:
                ref = Vector((0.0, 0.0, 1.0)) if abs(t.z) < 0.9 else Vector((1.0, 0.0, 0.0))
                n = t.cross(ref).normalized()
            else:
                n.normalize()
        b = t.cross(n).normalized()
        prev_n = n
        ring = []
        for s in range(seg):
            a = s * math.tau / seg
            v_pos = p + (n * math.cos(a) + b * math.sin(a)) * radius
            ring.append(bm.verts.new(v_pos))
        rings.append(ring)

    n_spans = n_pts if closed else (n_pts - 1)
    for i in range(n_spans):
        r0 = rings[i]
        r1 = rings[(i + 1) % n_pts]
        v0 = cum_len[i]
        v1 = cum_len[(i + 1) % n_pts] if not closed else (cum_len[i] + (Vector(pts[(i + 1) % n_pts]) - Vector(pts[i])).length)
        for s in range(seg):
            sn = (s + 1) % seg
            f = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            f.material_index = mi
            f.smooth = True
            u0 = s * (math.tau * radius / seg)
            u1 = (s + 1) * (math.tau * radius / seg)
            uvs = ((u0, v0), (u1, v0), (u1, v1), (u0, v1))
            for loop, uv in zip(f.loops, uvs):
                loop[uv_layer].uv = uv
    if not closed and cap:
        for ring, flip in ((rings[0], True), (rings[-1], False)):
            f = bm.faces.new(ring[::-1] if flip else ring)
            f.material_index = mi
            f.smooth = False
            for loop in f.loops:
                loop[uv_layer].uv = (loop.vert.co.x, loop.vert.co.y)


def _add_rect_arc(bm, uv_layer, mi, pts, width, height):
    """Sweep a flat rectangular bar (width radial/in-plane, height Z) along horizontal 3D polyline `pts`."""
    from mathutils import Vector

    n_pts = len(pts)
    if n_pts < 2:
        return
    rings = []
    cum_len = [0.0]
    for i in range(1, n_pts):
        cum_len.append(cum_len[-1] + (Vector(pts[i]) - Vector(pts[i - 1])).length)
    up = Vector((0.0, 0.0, 1.0))
    hw, hh = width * 0.5, height * 0.5
    for i in range(n_pts):
        p = Vector(pts[i])
        if i == 0:
            t = (Vector(pts[1]) - p).normalized()
        elif i == n_pts - 1:
            t = (p - Vector(pts[i - 1])).normalized()
        else:
            t = (Vector(pts[i + 1]) - Vector(pts[i - 1])).normalized()
        rad = t.cross(up)
        if rad.length < 1e-5:
            rad = Vector((1.0, 0.0, 0.0))
        else:
            rad.normalize()
        ring = [
            bm.verts.new(p - rad * hw - up * hh),
            bm.verts.new(p + rad * hw - up * hh),
            bm.verts.new(p + rad * hw + up * hh),
            bm.verts.new(p - rad * hw + up * hh),
        ]
        rings.append(ring)

    faces = []
    for i in range(n_pts - 1):
        r0, r1 = rings[i], rings[i + 1]
        for s in range(4):
            sn = (s + 1) % 4
            f = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            f.material_index = mi
            f.smooth = False
            faces.append(f)
            for loop in f.loops:
                loop[uv_layer].uv = (cum_len[i], loop.vert.co.z)
    for ring, flip in ((rings[0], True), (rings[-1], False)):
        f = bm.faces.new(ring[::-1] if flip else ring)
        f.material_index = mi
        f.smooth = False
        faces.append(f)
        for loop in f.loops:
            loop[uv_layer].uv = (loop.vert.co.x, loop.vert.co.y)
    import bmesh
    bmesh.ops.recalc_face_normals(bm, faces=faces)


def _add_box_direct(bm, uv_layer, mi, lo, hi):
    """Add an axis-aligned sharp-edged box with metric box UVs directly into `bm`."""
    import bmesh

    verts = bmesh.ops.create_cube(bm, size=1.0)["verts"]
    size = [max(h - l, 1e-4) for l, h in zip(lo, hi)]
    from mathutils import Matrix
    bmesh.ops.scale(bm, vec=size, verts=verts)
    bmesh.ops.translate(bm, vec=[(l + h) * 0.5 for l, h in zip(lo, hi)], verts=verts)
    faces = {f for v in verts for f in v.link_faces}
    for f in faces:
        f.material_index = mi
        f.smooth = False
        f.normal_update()
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        for loop in f.loops:
            co = loop.vert.co
            if az >= ax and az >= ay:
                loop[uv_layer].uv = (co.x, co.y)
            elif ay >= ax:
                loop[uv_layer].uv = (co.x, co.z)
            else:
                loop[uv_layer].uv = (co.y, co.z)


def _add_lathe(bm, uv_layer, mi, profile_rz, seg=36, smooth_z=True, cap_bottom=False, cap_top=False):
    """Build a revolved surface around Z from `profile_rz = [(r, z), ...]` with seamless cylindrical metric UVs."""
    rings = []
    v_acc = [0.0]
    for i in range(1, len(profile_rz)):
        dr = profile_rz[i][0] - profile_rz[i - 1][0]
        dz = profile_rz[i][1] - profile_rz[i - 1][1]
        v_acc.append(v_acc[-1] + math.hypot(dr, dz))

    for r, z in profile_rz:
        if r <= 1e-5:
            rings.append([bm.verts.new((0.0, 0.0, z))])
        else:
            ring = []
            for s in range(seg):
                a = s * math.tau / seg
                ring.append(bm.verts.new((r * math.cos(a), r * math.sin(a), z)))
            rings.append(ring)

    r_ref = max(max(r for r, _ in profile_rz), 0.1)
    for i in range(len(profile_rz) - 1):
        r0, r1 = rings[i], rings[i + 1]
        v0, v1 = v_acc[i], v_acc[i + 1]
        if len(r0) == 1 and len(r1) == seg:
            for s in range(seg):
                sn = (s + 1) % seg
                f = bm.faces.new((r0[0], r1[s], r1[sn]))
                f.material_index = mi
                f.smooth = smooth_z
                for loop, uv in zip(f.loops, ((s * math.tau * r_ref / seg, v0), (s * math.tau * r_ref / seg, v1), ((s + 1) * math.tau * r_ref / seg, v1))):
                    loop[uv_layer].uv = uv
        elif len(r1) == 1 and len(r0) == seg:
            for s in range(seg):
                sn = (s + 1) % seg
                f = bm.faces.new((r0[s], r0[sn], r1[0]))
                f.material_index = mi
                f.smooth = smooth_z
                for loop, uv in zip(f.loops, ((s * math.tau * r_ref / seg, v0), ((s + 1) * math.tau * r_ref / seg, v0), (s * math.tau * r_ref / seg, v1))):
                    loop[uv_layer].uv = uv
        elif len(r0) == seg and len(r1) == seg:
            for s in range(seg):
                sn = (s + 1) % seg
                f = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
                f.material_index = mi
                f.smooth = smooth_z
                u0 = s * math.tau * r_ref / seg
                u1 = (s + 1) * math.tau * r_ref / seg
                for loop, uv in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                    loop[uv_layer].uv = uv

    if cap_bottom and len(rings[0]) == seg:
        f = bm.faces.new(rings[0][::-1])
        f.material_index = mi
        f.smooth = False
        for loop in f.loops:
            loop[uv_layer].uv = (loop.vert.co.x, loop.vert.co.y)
    if cap_top and len(rings[-1]) == seg:
        f = bm.faces.new(rings[-1])
        f.material_index = mi
        f.smooth = False
        for loop in f.loops:
            loop[uv_layer].uv = (loop.vert.co.x, loop.vert.co.y)


def silo(P, coll, name, blue):
    """Photorealistic farm silo (concrete stave or Harvestore): foundation pad, smooth flanged dome, hollow ladder cage,
    sheet-metal unloader discharge chute, and curved galvanized forage blower pipe."""
    import bmesh
    from mathutils import Matrix

    wall_m = _silo_harvestore_mat() if blue else _silo_concrete_mat()
    base_m = mat("Silo Foundation", (0.28, 0.275, 0.26), rough=0.90, archetype="concrete", weathering=0.60)
    galv_m = mat("Silo Galvanized", (0.52, 0.54, 0.56), rough=0.40, metal=0.82, archetype="brushed_metal", weathering=0.48)
    chute_m = mat("Silo Chute Sheet", (0.48, 0.50, 0.52), rough=0.44, metal=0.78, archetype="corrugated_metal", weathering=0.48)
    band_m = mat("Silo Band", (0.38, 0.39, 0.40), rough=0.46, metal=0.78, archetype="brushed_metal", weathering=0.50)
    hoop_m = mat("Silo Hoop Rod", (0.34, 0.31, 0.28), rough=0.60, metal=0.72, archetype="brushed_metal", weathering=0.65)
    dome_m = mat("Silo Dome White", (0.68, 0.67, 0.65), rough=0.24, metal=0.05, coat=0.68, archetype="gelcoat", weathering=0.18) if blue else \
        mat("Silo Dome", (0.56, 0.58, 0.60), rough=0.34, metal=0.84, archetype="brushed_metal", weathering=0.38)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = []

    def mi(m):
        if m not in mats:
            mats.append(m)
        return mats.index(m)

    seg = 36
    R = 2.80
    H = 14.00

    # 1. Chamfered poured-concrete foundation base pad (z = 0..0.52 m)
    _add_lathe(bm, uv_layer, mi(base_m), [(3.06, 0.0), (3.06, 0.42), (2.94, 0.52), (2.78, 0.52)], seg=seg, smooth_z=True, cap_bottom=True)

    # 2. Main silo cylinder (exact 36-vertex ring shared with dome!)
    if blue:
        _add_lathe(bm, uv_layer, mi(wall_m), [(R, 0.48), (R, 13.45)], seg=seg, smooth_z=True)
        # Iconic Harvestore white upper breather collar band
        _add_lathe(bm, uv_layer, mi(dome_m), [(R + 0.015, 13.45), (R + 0.015, H)], seg=seg, smooth_z=True)
        # 9 bolted panel seam flange rings
        for i in range(9):
            zh = 1.45 + i * 1.45
            if zh < 13.4:
                _add_lathe(bm, uv_layer, mi(band_m), [(R, zh - 0.02), (R + 0.025, zh - 0.02), (R + 0.025, zh + 0.02), (R, zh + 0.02)], seg=seg, smooth_z=False)
    else:
        _add_lathe(bm, uv_layer, mi(wall_m), [(R, _SILO_CONCRETE_Z_BOT), (R, H)], seg=seg, smooth_z=True)
        # 18 pressure-graded galvanized/weathered steel tension rods (~20 mm round rod profile, denser low / sparser high)
        for zh in _SILO_CONCRETE_HOOP_ZS:
            _add_lathe(
                bm, uv_layer, mi(hoop_m),
                [(R - 0.002, zh - 0.009), (R + 0.011, zh - 0.010), (R + 0.018, zh),
                 (R + 0.011, zh + 0.010), (R - 0.002, zh + 0.009)],
                seg=seg, smooth_z=True,
            )
            # Compact cast spreader / turnbuckle lug on front-right seam
            _add_box_direct(bm, uv_layer, mi(hoop_m), (R - 0.005, -0.042, zh - 0.028), (R + 0.048, 0.042, zh + 0.028))

    # 3. Flanged eave overhang drip lip + smooth 36-segment UV lathe dome (zero scalloped seam!)
    _add_lathe(
        bm, uv_layer, mi(galv_m),
        [(R, H - 0.06), (R + 0.14, H - 0.04), (R + 0.14, H + 0.05), (R + 0.08, H + 0.05)],
        seg=seg, smooth_z=False,
    )
    dome_prof = []
    n_lat = 10
    r_dome, h_dome = R + 0.09, 1.62
    for i in range(n_lat + 1):
        phi = (math.pi * 0.44) * (i / n_lat)
        dome_prof.append((r_dome * math.cos(phi), H + 0.04 + h_dome * math.sin(phi)))
    _add_lathe(bm, uv_layer, mi(dome_m), dome_prof, seg=seg, smooth_z=True, cap_top=True)

    # 18 radial standing-seam ribs sweeping smoothly up the dome
    for k in range(18):
        ang = k * math.tau / 18.0
        ca, sa = math.cos(ang), math.sin(ang)
        rib_pts = [
            ((r_dome + 0.015) * math.cos(phi) * ca, (r_dome + 0.015) * math.cos(phi) * sa, H + 0.04 + (h_dome + 0.015) * math.sin(phi))
            for phi in [(math.pi * 0.43) * (j / 8.0) for j in range(9)]
        ]
        _add_tube_path(bm, uv_layer, mi(galv_m), rib_pts, 0.016, seg=5, cap=True)

    # Top central distributor collar + conical breather cap + side roof inspection hatch
    _add_lathe(
        bm, uv_layer, mi(galv_m),
        [(0.46, H + h_dome - 0.06), (0.46, H + h_dome + 0.34), (0.60, H + h_dome + 0.34), (0.0, H + h_dome + 0.56)],
        seg=18, smooth_z=False,
    )
    # Dormer-style roof access hatch near ladder top (-Y dome slope)
    _add_box_direct(bm, uv_layer, mi(galv_m), (-0.34, -1.75, H + 1.05), (0.34, -1.05, H + 1.48))
    _add_box_direct(bm, uv_layer, mi(band_m), (-0.38, -1.79, H + 1.46), (0.38, -1.01, H + 1.52))

    # 4. Climbable vertical ladder + HOLLOW open semicircular safety cage on -Y face
    ly = -(R + 0.16)
    for sx in (-0.22, 0.22):
        _add_tube_path(bm, uv_layer, mi(band_m), [(sx, ly, 0.48), (sx, ly, H + 0.20), (sx, ly + 0.42, H + 0.72)], 0.022, seg=6)
        # Wall standoff anchor brackets every 1.8 m
        for bz in [1.0 + j * 1.8 for j in range(8)]:
            _add_box_direct(bm, uv_layer, mi(band_m), (sx - 0.02, ly, bz - 0.025), (sx + 0.02, -R + 0.04, bz + 0.025))
    # Ladder rungs
    for i in range(45):
        rz = 0.65 + i * 0.30
        if rz <= H + 0.08:
            _add_tube_path(bm, uv_layer, mi(band_m), [(-0.22, ly, rz), (0.22, ly, rz)], 0.014, seg=6, cap=False)
    # 11 hollow semicircular safety hoops (z = 2.6..14.0 m) + 5 vertical cage flat-bar straps
    hoop_cage_zs = [2.60 + i * 1.14 for i in range(11)]
    cage_cy = ly - 0.08
    for idx_h, hz in enumerate(hoop_cage_zs):
        rc = 0.45 if idx_h == 0 else 0.39  # bottom entry hoop flared slightly like real OSHA cages
        arc_pts = [
            (-0.22, ly, hz),
            *[
                (rc * math.cos(a), cage_cy + rc * math.sin(a), hz)
                for a in [math.pi + (math.pi * j / 12.0) for j in range(13)]
            ],
            (0.22, ly, hz),
        ]
        _add_rect_arc(bm, uv_layer, mi(band_m), arc_pts, width=0.016, height=0.048)
    for a_deg in (-150.0, -120.0, -90.0, -60.0, -30.0):
        a = math.radians(a_deg)
        vx = 0.39 * math.cos(a)
        vy = cage_cy + 0.39 * math.sin(a)
        _add_tube_path(bm, uv_layer, mi(band_m), [(vx, vy, 2.60), (vx, vy, 14.00)], 0.015, seg=5)

    # 5. Full-height arched sheet-metal unloader discharge chute (at angle = -126 deg, front-left flank)
    ch_ang = math.radians(-126.0)
    ch_ca, ch_sa = math.cos(ch_ang), math.sin(ch_ang)
    # Local basis: out = (ch_ca, ch_sa), tang = (-ch_sa, ch_ca)
    ch_r = 0.46
    ch_z0, ch_z1 = 2.35, H - 0.06
    ch_segs = 10
    ch_rings = []
    for cz in (ch_z0, ch_z1):
        ring = []
        for j in range(ch_segs + 1):
            a = -math.pi * 0.5 + math.pi * (j / ch_segs)
            # Arched semi-cylindrical sheet projecting out from silo wall R - 0.05 to R + 0.78
            r_out = (R - 0.05) + 0.36 + ch_r * math.cos(a)
            t_off = ch_r * math.sin(a)
            ring.append(bm.verts.new((r_out * ch_ca - t_off * ch_sa, r_out * ch_sa + t_off * ch_ca, cz)))
        ch_rings.append(ring)
    for j in range(ch_segs):
        f = bm.faces.new((ch_rings[0][j], ch_rings[0][j + 1], ch_rings[1][j + 1], ch_rings[1][j]))
        f.material_index = mi(chute_m)
        f.smooth = True
        u0, u1 = j * 0.14, (j + 1) * 0.14
        for loop, uv in zip(f.loops, ((u0, ch_z0), (u1, ch_z0), (u1, ch_z1), (u0, ch_z1))):
            loop[uv_layer].uv = uv
    # Top & bottom chute end caps + angled bottom discharge hopper hood
    for ring, flip in ((ch_rings[0], True), (ch_rings[1], False)):
        f = bm.faces.new(ring[::-1] if flip else ring)
        f.material_index = mi(galv_m)
        f.smooth = False
        for loop in f.loops:
            loop[uv_layer].uv = (loop.vert.co.x, loop.vert.co.y)
    # Horizontal reinforcing flange ribs along the unloader chute
    for rz in [2.4 + i * 1.45 for i in range(9)]:
        if rz < ch_z1:
            rib_pts = []
            for j in range(ch_segs + 1):
                a = -math.pi * 0.5 + math.pi * (j / ch_segs)
                r_out = (R - 0.04) + 0.36 + (ch_r + 0.025) * math.cos(a)
                t_off = (ch_r + 0.025) * math.sin(a)
                rib_pts.append((r_out * ch_ca - t_off * ch_sa, r_out * ch_sa + t_off * ch_ca, rz))
            _add_rect_arc(bm, uv_layer, mi(galv_m), rib_pts, width=0.032, height=0.045)
    # Bottom tapered discharge spout/hopper hanging below chute (z = 1.65..2.35 m)
    hop_top = []
    hop_bot = []
    for j in range(ch_segs + 1):
        a = -math.pi * 0.5 + math.pi * (j / ch_segs)
        r_t = (R - 0.04) + 0.36 + ch_r * math.cos(a)
        t_t = ch_r * math.sin(a)
        r_b = (R + 0.18) + 0.24 * math.cos(a)
        t_b = 0.24 * math.sin(a)
        hop_top.append(bm.verts.new((r_t * ch_ca - t_t * ch_sa, r_t * ch_sa + t_t * ch_ca, ch_z0)))
        hop_bot.append(bm.verts.new((r_b * ch_ca - t_b * ch_sa, r_b * ch_sa + t_b * ch_ca, 1.68)))
    for j in range(ch_segs):
        f = bm.faces.new((hop_bot[j], hop_bot[j + 1], hop_top[j + 1], hop_top[j]))
        f.material_index = mi(galv_m)
        f.smooth = True
        for loop in f.loops:
            loop[uv_layer].uv = (loop.vert.co.x, loop.vert.co.z)

    # 6. Curved 0.22 m galvanized forage blower filler pipe sweeping smoothly over the dome into the apex cap
    p_ang = math.radians(-162.0)
    p_ca, p_sa = math.cos(p_ang), math.sin(p_ang)
    pipe_r = 0.11  # 0.22 m diameter
    r_pipe = R + 0.22
    pipe_pts = [(r_pipe * p_ca, r_pipe * p_sa, 0.55), (r_pipe * p_ca, r_pipe * p_sa, H - 0.05)]
    # Smooth gooseneck sweep curving up over the dome drip lip and into the central apex hood
    arc_steps = 12
    for i in range(1, arc_steps + 1):
        t = i / arc_steps
        rad_cur = r_pipe * (1.0 - t) ** 1.15 + 0.18 * t
        z_cur = (H - 0.05) + (h_dome + 0.32) * math.sin(t * math.pi * 0.5) + 0.42 * math.sin(t * math.pi) * (1.0 - 0.35 * t)
        pipe_pts.append((rad_cur * p_ca, rad_cur * p_sa, z_cur))
    _add_tube_path(bm, uv_layer, mi(galv_m), pipe_pts, pipe_r, seg=12, cap=True)
    # Pipe wall clamp brackets + bottom blower inlet elbow flange
    for bz in [1.6 + j * 2.1 for j in range(6)]:
        _add_tube_path(
            bm, uv_layer, mi(band_m),
            [((R - 0.02) * p_ca, (R - 0.02) * p_sa, bz), ((r_pipe + 0.04) * p_ca, (r_pipe + 0.04) * p_sa, bz)],
            0.032, seg=6, cap=True,
        )
    # Bottom blower inlet elbow grounded solidly onto a steel foot flange at z = 0.0
    _add_tube_path(
        bm, uv_layer, mi(galv_m),
        [(r_pipe * p_ca, r_pipe * p_sa, 0.65), ((r_pipe + 0.24) * p_ca, (r_pipe + 0.24) * p_sa, 0.36),
         ((r_pipe + 0.24) * p_ca, (r_pipe + 0.24) * p_sa, 0.0)],
        pipe_r * 1.12, seg=12, cap=True,
    )

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    ob = bpy.data.objects.new(name, me)
    coll.objects.link(ob)
    return ob


def _stadium_pts(half_len, radius, n_arc=16):
    """CCW closed perimeter points (x, y) of an oval-ended stadium shape."""
    pts = []
    for i in range(n_arc + 1):
        a = -math.pi * 0.5 + math.pi * (i / n_arc)
        pts.append((half_len + radius * math.cos(a), radius * math.sin(a)))
    for i in range(n_arc + 1):
        a = math.pi * 0.5 + math.pi * (i / n_arc)
        pts.append((-half_len + radius * math.cos(a), radius * math.sin(a)))
    return pts


def trough(coll):
    """Hollow corrugated galvanized oval stock watering trough with rolled tubular rim, float-valve hood,
    interior mineral waterline, and rippled transmissive water surface."""
    import bmesh
    from mathutils import Vector

    galv_out = mat("Trough Steel", (0.54, 0.56, 0.58), rough=0.40, metal=0.84, archetype="metal", weathering=0.48)
    galv_in = mat("Trough Interior", (0.32, 0.34, 0.33), rough=0.58, metal=0.72, archetype="metal", weathering=0.65)
    algae_band = mat("Trough Waterline", (0.19, 0.23, 0.16), rough=0.82, metal=0.18, archetype="concrete", weathering=0.70)
    water_m = mat("Trough Water", (0.14, 0.27, 0.25), rough=0.03, coat=0.45, archetype="glass", transmission=0.90, ior=1.333)
    brass_m = mat("Trough Valve Brass", (0.56, 0.42, 0.18), rough=0.35, metal=0.88, archetype="metal", weathering=0.30)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = []

    def mi(m):
        if m not in mats:
            mats.append(m)
        return mats.index(m)

    half_len = 0.77
    rad = 0.42
    wall_t = 0.022
    h_tot = 0.59
    base_pts = _stadium_pts(half_len, rad, n_arc=16)
    n_p = len(base_pts)

    # Compute outward unit normals + arc-length U coordinate around the stadium perimeter
    normals = []
    u_arc = [0.0]
    for i in range(n_p):
        p_prev = Vector((*base_pts[(i - 1) % n_p], 0.0))
        p_next = Vector((*base_pts[(i + 1) % n_p], 0.0))
        tang = (p_next - p_prev).normalized()
        normals.append(Vector((tang.y, -tang.x, 0.0)).normalized())
        if i > 0:
            u_arc.append(u_arc[-1] + (Vector((*base_pts[i], 0.0)) - Vector((*base_pts[i - 1], 0.0))).length)

    # 1. Outer corrugated wall (24 vertical rings with 4 horizontal swaged stiffening ribs)
    n_z = 24
    out_rings = []
    in_rings = []
    zs = [h_tot * (k / n_z) for k in range(n_z + 1)]
    for z in zs:
        # 4 smooth horizontal corrugation beads at z = 0.11, 0.23, 0.35, 0.47 m
        corr = 0.0
        for zc in (0.11, 0.23, 0.35, 0.47):
            corr += 0.011 * math.exp(-((z - zc) / 0.024) ** 2)
        if z < 0.03:
            corr += 0.008 * (1.0 - z / 0.03)  # bottom rolled chime lip
        # Subtle outward draft taper (real stock tanks flare ~2 cm from base to rim)
        flare = 0.022 * (z / h_tot)
        ro_ring, ri_ring = [], []
        for i, (px, py) in enumerate(base_pts):
            nx, ny = normals[i].x, normals[i].y
            off_o = flare + corr
            off_i = flare + corr * 0.55 - wall_t
            ro_ring.append(bm.verts.new((px + nx * off_o, py + ny * off_o, z)))
            if z >= 0.028:
                ri_ring.append(bm.verts.new((px + nx * off_i, py + ny * off_i, z)))
        out_rings.append(ro_ring)
        if z >= 0.028:
            in_rings.append((z, ri_ring))

    m_out = mi(galv_out)
    for k in range(n_z):
        r0, r1 = out_rings[k], out_rings[k + 1]
        z0, z1 = zs[k], zs[k + 1]
        for i in range(n_p):
            inext = (i + 1) % n_p
            f = bm.faces.new((r0[i], r0[inext], r1[inext], r1[i]))
            f.material_index = m_out
            f.smooth = True
            u0 = u_arc[i]
            u1 = u_arc[inext] if inext > 0 else (u_arc[-1] + 0.05)
            for loop, uv in zip(f.loops, ((u0, z0), (u1, z0), (u1, z1), (u0, z1))):
                loop[uv_layer].uv = uv

    # 2. Inner corrugated basin wall (with mineral/algae waterline ring around z = 0.43..0.50 m)
    m_in = mi(galv_in)
    m_alg = mi(algae_band)
    for k in range(len(in_rings) - 1):
        z0, r0 = in_rings[k]
        z1, r1 = in_rings[k + 1]
        zmid = (z0 + z1) * 0.5
        mat_i = m_alg if 0.42 <= zmid <= 0.50 else (m_in if zmid < 0.48 else m_out)
        for i in range(n_p):
            inext = (i + 1) % n_p
            f = bm.faces.new((r0[inext], r0[i], r1[i], r1[inext]))
            f.material_index = mat_i
            f.smooth = True
            u0 = u_arc[i]
            u1 = u_arc[inext] if inext > 0 else (u_arc[-1] + 0.05)
            for loop, uv in zip(f.loops, ((u1, z0), (u0, z0), (u0, z1), (u1, z1))):
                loop[uv_layer].uv = uv

    # 3. Bottom floor (outer bottom & recessed inner basin floor)
    f_bot_out = bm.faces.new(out_rings[0][::-1])
    f_bot_out.material_index = m_out
    f_bot_out.smooth = False
    for loop in f_bot_out.loops:
        loop[uv_layer].uv = (loop.vert.co.x, loop.vert.co.y)
    f_bot_in = bm.faces.new(in_rings[0][1])
    f_bot_in.material_index = m_in
    f_bot_in.smooth = False
    for loop in f_bot_in.loops:
        loop[uv_layer].uv = (loop.vert.co.x, loop.vert.co.y)

    # 4. Tubular rolled top rim swept cleanly around the stadium lip at z = 0.595 m
    rim_pts = [
        (base_pts[i][0] + normals[i].x * (0.022 - wall_t * 0.45),
         base_pts[i][1] + normals[i].y * (0.022 - wall_t * 0.45),
         h_tot + 0.008)
        for i in range(n_p)
    ]
    _add_tube_path(bm, uv_layer, m_out, rim_pts, radius=0.023, seg=10, closed=True)

    # 5. Galvanized float-valve guard box & brass supply elbow clamped onto one end (+X)
    _add_box_direct(bm, uv_layer, m_out, (0.94, -0.13, 0.44), (1.17, 0.13, 0.655))
    _add_box_direct(bm, uv_layer, m_out, (0.92, -0.145, 0.645), (1.20, 0.145, 0.668))
    _add_tube_path(bm, uv_layer, mi(brass_m), [(1.17, 0.0, 0.56), (1.27, 0.0, 0.56), (1.27, 0.0, 0.0)], 0.018, seg=8)

    # 6. Rippled transmissive water surface visibly recessed inside the open basin (z = 0.47 m)
    z_water = 0.47
    m_wat = mi(water_m)
    w_rings = []
    n_wr = 6
    for r_idx in range(1, n_wr + 1):
        frac = r_idx / n_wr
        ring = []
        for i, (px, py) in enumerate(base_pts):
            # Shrink inward from inner wall radius at z=0.47
            wx = (px + normals[i].x * (0.016 - wall_t)) * frac
            wy = (py + normals[i].y * (0.016 - wall_t)) * frac
            # Gentle organic micro-ripple wave (damped to 0 right at the basin wall)
            damp = math.sin(frac * math.pi)
            dz = damp * (
                0.0044 * math.sin(wx * 12.0 + wy * 8.0)
                + 0.0028 * math.cos(wx * 19.0 - wy * 14.0)
            )
            ring.append(bm.verts.new((wx, wy, z_water + dz)))
        w_rings.append(ring)
    w_center = bm.verts.new((0.0, 0.0, z_water + 0.0015))
    for i in range(n_p):
        inext = (i + 1) % n_p
        f = bm.faces.new((w_center, w_rings[0][i], w_rings[0][inext]))
        f.material_index = m_wat
        f.smooth = True
        for loop in f.loops:
            loop[uv_layer].uv = (loop.vert.co.x, loop.vert.co.y)
    for r_idx in range(n_wr - 1):
        r0, r1 = w_rings[r_idx], w_rings[r_idx + 1]
        for i in range(n_p):
            inext = (i + 1) % n_p
            f = bm.faces.new((r0[i], r1[i], r1[inext], r0[inext]))
            f.material_index = m_wat
            f.smooth = True
            for loop in f.loops:
                loop[uv_layer].uv = (loop.vert.co.x, loop.vert.co.y)

    bm.normal_update()
    me = bpy.data.meshes.new("Water Trough")
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    ob = bpy.data.objects.new("Water Trough", me)
    coll.objects.link(ob)
    return ob


def hay_bale(coll):
    """Organic slumped round hay bale with baked circumferential straw fibers, spiral windrow end faces,
    sisal baling twine wraps, and subtle stray straw wisps."""
    import bmesh

    side_m, end_m = _hay_bale_mats()
    twine_m = mat("Bale Twine", (0.20, 0.14, 0.075), rough=0.92, archetype="wood", weathering=0.55)

    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = [side_m, end_m, twine_m]
    m_side, m_end, m_twine = 0, 1, 2

    seg = 40
    n_ax = 14
    R = 0.75
    L = 1.25
    zc = 0.715  # slightly settled center height so bottom contact patch rests flat on z = 0

    twine_yns = (-0.76, -0.46, -0.15, 0.15, 0.46, 0.76)

    def bale_pt(theta, y_norm, r_extra=0.0):
        """Point on the slumped organic round bale (axis along Y, resting flat on z=0)."""
        # Organic multi-harmonic irregularity
        irreg = (
            0.014 * math.sin(3.0 * theta + y_norm * 2.1)
            + 0.009 * math.cos(5.0 * theta - y_norm * 3.4)
            + 0.007 * math.sin(2.0 * theta + y_norm * 4.7)
        )
        # Pillowed shoulder rounding near axial ends |y_norm| -> 1
        ay = abs(y_norm)
        shoulder = 1.0 - 0.075 * max(0.0, (ay - 0.74) / 0.26) ** 1.8
        # Slight side haunch bulge near lower sides
        haunch = 1.0 + 0.045 * math.exp(-((math.sin(theta) + 0.45) / 0.45) ** 2) * (math.cos(theta) ** 2)
        # Subtle cinch groove where sisal twine compresses the hay wrap
        cinch = 0.0
        for ty in twine_yns:
            cinch += 0.0045 * math.exp(-((y_norm - ty) / 0.045) ** 2)
        rad = (R * haunch + irreg) * shoulder - cinch + r_extra
        x = rad * math.cos(theta)
        z = zc + rad * math.sin(theta)
        # Soft bottom ground-contact flattening onto z = 0
        if z < 0.07:
            t_flat = max(0.0, (0.07 - z) / 0.14)
            z = max(0.0, z * (1.0 - t_flat * 0.75))
        y = y_norm * (L * 0.5)
        return (x, y, z)

    # 1. Circumferential barrel rings with cylindrical straw UVs
    ax_rings = []
    ys_norm = [-1.0 + 2.0 * (i / n_ax) for i in range(n_ax + 1)]
    for yn in ys_norm:
        ring = [bm.verts.new(bale_pt(s * math.tau / seg, yn)) for s in range(seg)]
        ax_rings.append(ring)

    circum = math.tau * R
    for i in range(n_ax):
        r0, r1 = ax_rings[i], ax_rings[i + 1]
        v0 = (ys_norm[i] + 1.0) * 0.5 * L
        v1 = (ys_norm[i + 1] + 1.0) * 0.5 * L
        for s in range(seg):
            sn = (s + 1) % seg
            f = bm.faces.new((r0[s], r0[sn], r1[sn], r1[s]))
            f.material_index = m_side
            f.smooth = True
            u0 = s * circum / seg
            u1 = (s + 1) * circum / seg
            for loop, uv in zip(f.loops, ((u0, v0), (u1, v0), (u1, v1), (u0, v1))):
                loop[uv_layer].uv = uv

    # 2. Organic matted end faces on both ends (y = -L/2 and y = +L/2) — irregular lumpiness, no uniform rings
    n_er = 10
    for end_sign, outer_ring in ((-1.0, ax_rings[0]), (1.0, ax_rings[-1])):
        y_base = end_sign * (L * 0.5)
        end_rings = []
        ph = 0.0 if end_sign < 0 else 1.9
        # Slightly offset core matching the off-center texture core
        core_ox = 0.032 * R * (-1.0 if end_sign < 0 else 0.7)
        core_oz = -0.022 * R
        for rk in range(1, n_er):
            frac = rk / n_er
            ring = []
            for s in range(seg):
                theta = s * math.tau / seg
                ox, _, oz = bale_pt(theta, end_sign)
                ex = core_ox * (1.0 - frac) + ox * frac
                ez = (zc + core_oz) * (1.0 - frac) + oz * frac
                if ez < 0.005:
                    ez = 0.005
                # Irregular matted hay-chamber compression lumpiness (non-concentric, asymmetric)
                lump = (
                    0.011 * math.sin(2.0 * theta + frac * 3.4 + ph)
                    + 0.008 * math.cos(3.0 * theta - frac * 5.1 + ph * 1.3)
                    + 0.005 * math.sin(5.0 * theta + frac * 4.2 - ph)
                ) * frac * (1.0 - 0.35 * frac)
                core_dip = -0.026 * math.exp(-((frac / 0.24) ** 2))
                bulge = (1.0 - frac * frac) * 0.020 + lump + core_dip
                ey = y_base + end_sign * bulge
                ring.append(bm.verts.new((ex, ey, ez)))
            end_rings.append(ring)
        end_rings.append(outer_ring)
        center_v = bm.verts.new((core_ox, y_base - end_sign * 0.016, zc + core_oz))

        uv_rot = 0.0 if end_sign < 0 else 1.15
        c_ur, s_ur = math.cos(uv_rot), math.sin(uv_rot)

        def end_uv(co):
            ux = co.x / (R * 1.04)
            uz = (co.z - zc) / (R * 1.04)
            rx = ux * c_ur - uz * s_ur
            rz = ux * s_ur + uz * c_ur
            return (0.5 + 0.47 * rx, 0.5 + 0.47 * rz)

        # Center fan
        r_in = end_rings[0]
        for s in range(seg):
            sn = (s + 1) % seg
            verts_f = (center_v, r_in[sn], r_in[s]) if end_sign < 0 else (center_v, r_in[s], r_in[sn])
            f = bm.faces.new(verts_f)
            f.material_index = m_end
            f.smooth = True
            for loop in f.loops:
                loop[uv_layer].uv = end_uv(loop.vert.co)
        # Concentric mesh topology carrying the irregular matted end relief
        for rk in range(len(end_rings) - 1):
            r0, r1 = end_rings[rk], end_rings[rk + 1]
            for s in range(seg):
                sn = (s + 1) % seg
                verts_f = (r0[s], r0[sn], r1[sn], r1[s]) if end_sign < 0 else (r0[sn], r0[s], r1[s], r1[sn])
                f = bm.faces.new(verts_f)
                f.material_index = m_end
                f.smooth = True
                for loop in f.loops:
                    loop[uv_layer].uv = end_uv(loop.vert.co)

    # 3. Six taut sisal baling twine strands seated snugly around the slumped circumference
    for yn in twine_yns:
        t_pts = [bale_pt(s * math.tau / seg, yn, r_extra=0.005) for s in range(seg)]
        _add_tube_path(bm, uv_layer, m_twine, t_pts, radius=0.0055, seg=6, closed=True)

    # 4. Loose stray straw wisps around barrel shoulders/sides AND across both end faces
    rng = random.Random(6101)
    for _ in range(36):
        theta = rng.uniform(0.0, math.tau)
        yn = rng.uniform(-0.96, 0.96)
        px, py, pz = bale_pt(theta, yn, r_extra=-0.008)
        if pz < 0.16:
            continue
        nx, nz = math.cos(theta), math.sin(theta)
        tx, tz = -nz, nx
        wlen = rng.uniform(0.06, 0.15)
        ang_w = rng.uniform(-0.65, 0.65)
        dx = (nx * 0.42 + tx * math.cos(ang_w)) * wlen
        dy = math.sin(ang_w) * wlen * 0.85
        dz = (nz * 0.42 + tz * math.cos(ang_w)) * wlen
        w_w = rng.uniform(0.0045, 0.0075)
        v0 = bm.verts.new((px - tx * w_w, py - w_w, pz - tz * w_w))
        v1 = bm.verts.new((px + tx * w_w, py + w_w, pz + tz * w_w))
        v2 = bm.verts.new((px + dx, py + dy, max(0.03, pz + dz)))
        f = bm.faces.new((v0, v1, v2))
        f.material_index = m_side
        f.smooth = False
        u_s = rng.uniform(0.1, 0.9)
        for loop in f.loops:
            loop[uv_layer].uv = (u_s, 0.35)

    # Delicate 3D stray straw stems protruding around frayed end rims & hugging across end faces
    # (3-sided slender tubes so they never go pitch-black edge-on to sunlight!)
    for end_sign in (-1.0, 1.0):
        y_face = end_sign * (L * 0.5)
        for idx_w in range(38):
            # Bias 65% toward frayed outer rim (0.72..0.97 R) and 35% loosely across face/core
            if idx_w < 25:
                rr = rng.uniform(0.72, 0.96) * R
                out_y = end_sign * rng.uniform(0.014, 0.048)
            else:
                rr = math.sqrt(rng.uniform(0.02, 0.68)) * R
                out_y = end_sign * rng.uniform(0.005, 0.016)
            aa = rng.uniform(0.0, math.tau)
            px = rr * math.cos(aa)
            pz = zc + rr * math.sin(aa)
            if pz < 0.14:
                continue
            py = y_face + end_sign * rng.uniform(-0.004, 0.006)
            tang = aa + math.pi * 0.5 + rng.uniform(-0.95, 0.95)
            wlen = rng.uniform(0.07, 0.17)
            ca, sa = math.cos(tang), math.sin(tang)
            rad_drift = rng.uniform(-0.02, 0.045) if idx_w < 25 else rng.uniform(-0.02, 0.02)
            p0 = (px, py, pz)
            p1 = (px + ca * wlen * 0.52 + math.cos(aa) * rad_drift * 0.4,
                  py + out_y * 0.52,
                  max(0.03, pz + sa * wlen * 0.52 + math.sin(aa) * rad_drift * 0.4))
            p2 = (px + ca * wlen + math.cos(aa) * rad_drift,
                  py + out_y,
                  max(0.03, pz + sa * wlen + math.sin(aa) * rad_drift))
            _add_tube_path(bm, uv_layer, m_side, [p0, p1, p2], radius=rng.uniform(0.0022, 0.0036), seg=4, cap=True)

    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.normal_update()
    me = bpy.data.meshes.new("Round Bale")
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        me.materials.append(m)
    ob = bpy.data.objects.new("Round Bale", me)
    coll.objects.link(ob)
    return ob


# ---- crop rows node group --------------------------------------------------------------------------------------------

def crop_group():
    """Geometry Nodes crop field generator (R11/R57/R58 + common 87 biome modes): supports dense row crops,
    broadcast/drilled grains & hay meadows, staggered orchards/olive groves, aligned vineyard/hedgerow bays,
    and tilled soil furrows with metric UVs."""
    ng = bpy.data.node_groups.get("GD Crop Rows") or bpy.data.node_groups.new("GD Crop Rows", "GeometryNodeTree")
    ng.nodes.clear()
    ng.interface.clear()
    t = G.Tree(ng)
    F, I, B = "NodeSocketFloat", "NodeSocketInt", "NodeSocketBool"
    G.add_inputs(ng, [("Size X", F, 60.0, 1.0, 1000.0), ("Size Y", F, 80.0, 1.0, 1000.0),
                      ("Row Spacing", F, 0.76, 0.1, 20.0), ("Plant Spacing", F, 0.27, 0.05, 20.0),
                      ("Jitter", F, 0.25, 0.0, 1.0), ("Height Min", F, 0.85, 0.1, 2.0), ("Height Max", F, 1.12, 0.1, 2.0),
                      ("Seed", I, 1, 0, 100000), ("Plants", "NodeSocketCollection"), ("Soil", "NodeSocketMaterial"),
                      ("Align Rows", B, False), ("Row Stagger", F, 0.0, 0.0, 1.0),
                      ("Furrow Depth", F, -1.0, -1.0, 0.5), ("Wind Lean", F, -1.0, -1.0, 0.5)])
    ng.interface.new_socket("Geometry", in_out="OUTPUT", socket_type="NodeSocketGeometry")
    g = t.node("NodeGroupInput").outputs

    # Distinguish row crops (corn: Row Spacing > 0.65 m) from broadcast/drilled grains (wheat: <= 0.65 m)
    is_row_crop = t.gt(g["Row Spacing"], 0.65)
    eff_ps = g["Plant Spacing"]
    eff_rs = g["Row Spacing"]
    align = g["Align Rows"]
    f_amp = t.mix(t.gt(g["Furrow Depth"], -0.5), g["Furrow Depth"], t.mix(is_row_crop, 0.024, 0.005))
    w_amp = t.mix(t.gt(g["Wind Lean"], -0.5), g["Wind Lean"], t.mix(is_row_crop, 0.018, 0.085))
    has_furrow = t.gt(f_amp, 0.008)

    nx = t.add(t.math("FLOOR", t.math("DIVIDE", g["Size X"], eff_ps)), 1)
    ny = t.add(t.math("FLOOR", t.math("DIVIDE", g["Size Y"], eff_rs)), 1)
    grid = t.node("GeometryNodeMeshGrid", {"Size X": g["Size X"], "Size Y": g["Size Y"], "Vertices X": nx, "Vertices Y": ny}).outputs[0]
    pts = t.node("GeometryNodeMeshToPoints", {"Mesh": grid}).outputs[0]

    # Optional odd-row quincunx stagger computed from row Y coordinate (independent of MeshGrid vertex order)
    _, gy, _ = t.sep(t.pos())
    row_i = t.math("ROUND", t.div(t.add(gy, t.mul(g["Size Y"], 0.5)), eff_rs))
    odd_row = t.math("MODULO", row_i, 2.0)
    stagger_x = t.mul(t.mul(odd_row, g["Row Stagger"]), eff_ps)

    # Tight cross-row jitter for aligned/row crops, broader organic scatter for meadows/grains/rangeland
    jx = t.add(t.mul(t.sub(t.rand(g["Seed"]), 0.5), t.mul(g["Jitter"], eff_ps)), stagger_x)
    jy_amp = t.mix(align, 0.02, t.mix(has_furrow, 0.05, t.mul(g["Jitter"], t.mul(eff_rs, 0.65))))
    jy = t.mul(t.sub(t.rand(t.add(g["Seed"], 1)), 0.5), jy_amp)
    jz = t.add(0.015, t.mix(has_furrow, t.mul(f_amp, 1.5), 0.0))
    pts = t.node("GeometryNodeSetPosition", {"Geometry": pts, "Offset": t.xyz(jx, jy, jz)}).outputs[0]

    # Subtle natural lean + wind-wave ripple (suppressed for upright trees, trellises and hedgerows)
    px, py, _ = t.sep(t.pos())
    wind_phase = t.add(t.mul(px, 0.28), t.mul(py, 0.19))
    wind_lean = t.mul(t.math("SINE", wind_phase), w_amp)
    tilt_amp = t.mix(align, 0.025, t.mix(t.gt(w_amp, 0.001), t.mix(is_row_crop, 0.11, 0.14), 0.04))
    rx = t.add(t.mul(t.sub(t.rand(t.add(g["Seed"], 5)), 0.5), tilt_amp), wind_lean)
    ry = t.add(t.mul(t.sub(t.rand(t.add(g["Seed"], 6)), 0.5), tilt_amp), t.mul(wind_lean, 0.5))
    rz_free = t.mul(t.rand(t.add(g["Seed"], 4)), math.tau)
    rz_aligned = t.mul(t.sub(t.rand(t.add(g["Seed"], 4)), 0.5), 0.04)
    rz = t.mix(align, rz_aligned, rz_free)

    kit = t.node("GeometryNodeCollectionInfo", {"Collection": g["Plants"], "Separate Children": True, "Reset Children": True}).outputs[0]
    h = t.fma(t.rand(t.add(g["Seed"], 2)), t.sub(g["Height Max"], g["Height Min"]), g["Height Min"])
    girth = t.mix(align, 1.0, t.fma(t.rand(t.add(g["Seed"], 7)), 0.24, 0.88))
    plants = t.node("GeometryNodeInstanceOnPoints", {
        "Points": pts, "Instance": kit, "Pick Instance": True,
        "Instance Index": t.rand(t.add(g["Seed"], 3), kind="INT", lo=0, hi=1000),
        "Rotation": t.xyz(rx, ry, rz),
        "Scale": t.xyz(t.mul(t.fma(h, 0.25, 0.75), girth), t.mul(t.fma(h, 0.25, 0.75), girth), h)}).outputs[0]

    # Tilled soil bed with optional cosine furrow ridges under row crops & metric UVs
    soil_ny = t.mix(has_furrow, t.add(t.mul(ny, 2), 1), 6)
    soil = t.node("GeometryNodeMeshGrid", {"Size X": g["Size X"], "Size Y": g["Size Y"], "Vertices X": 6, "Vertices Y": soil_ny}).outputs[0]
    spx, spy, _ = t.sep(t.pos())
    furrow_ang = t.mul(t.div(t.add(spy, t.mul(g["Size Y"], 0.5)), eff_rs), math.tau)
    furrow_h = t.mul(t.add(t.math("COSINE", furrow_ang), 1.0), f_amp)
    soil = t.node("GeometryNodeSetPosition", {"Geometry": soil, "Offset": t.xyz(z=t.add(0.015, furrow_h))}).outputs[0]
    soil = t.store(soil, "UVMap", t.xyz(spx, spy, 0.0), kind="FLOAT2", domain="CORNER")
    soil = t.node("GeometryNodeSetShadeSmooth", {"Mesh": soil, "Shade Smooth": True}).outputs[0]
    soil = t.node("GeometryNodeSetMaterial", {"Geometry": soil, "Material": g["Soil"]}).outputs[0]

    join = t.node("GeometryNodeJoinGeometry")
    for geo in (plants, soil):
        t.links.new(geo, join.inputs[0])
    t.links.new(join.outputs[0], t.node("NodeGroupOutput").inputs["Geometry"])
    G.layout(ng)
    return ng


# Re-export biome farmland crop generators & field modes (common 87) so callers can import everything from `rural`.
from rural_crops import (  # noqa: E402, F401
    BIOME_CROP_MODES,
    apple_tree,
    banana_plant,
    crop_field,
    date_palm,
    hay_meadow_tuft,
    hedgerow_section,
    oasis_crop,
    olive_tree,
    rangeland_tuft,
    vineyard_vine,
)


# ---- layout ----------------------------------------------------------------------------------------------------------

class Farmer:
    """Places everything for build_rural; keeps counts and the shared templates."""

    def __init__(self, P, seed, road_y):
        self.P, self.rng, self.road_y = P, random.Random(seed), road_y
        self.coll = bpy.data.collections.get("Rural") or bpy.data.collections.new("Rural")
        if self.coll.name not in bpy.context.scene.collection.children:
            bpy.context.scene.collection.children.link(self.coll)
        self.lib = self._hidden("Rural Library", bpy.context.scene.collection)
        self.counts = {}
        self.modules = B.build_modules(P, self._hidden("Farm Modules", self.lib), types=R.TYPES)
        self.kinds = {t["name"]: t for t in R.TYPES}
        self.no_clutter = self._hidden("Farm Clutter (none)", self.lib)
        self.corn = self._hidden("Corn Plants", self.lib)
        for i, h in enumerate((2.3, 2.5, 2.2)):
            corn_stalk(self.corn, f"Corn Stalk {i}", h, seed + i)
        self.wheat = self._hidden("Wheat Plants", self.lib)
        for i in range(2):
            wheat_tuft(self.wheat, f"Wheat Tuft {i}", seed + 10 + i)
        animals = self._hidden("Livestock", self.lib)
        self.cows = [cow(P, animals, "Cow Holstein", True, seed + 1), cow(P, animals, "Cow Holstein B", True, seed + 2),
                     cow(P, animals, "Cow Brown", False, seed + 3)]
        self.sheep = [sheep(P, animals, "Sheep", seed + 4), sheep(P, animals, "Sheep B", seed + 5)]
        self.pigs = [pig(P, animals, "Pig")]
        self.chickens = [chicken(P, animals, "White", (0.92, 0.9, 0.85)), chicken(P, animals, "Brown", (0.55, 0.28, 0.12))]
        structures = self._hidden("Farm Structures", self.lib)
        self.silos = [silo(P, structures, "Silo Concrete", False), silo(P, structures, "Silo Harvestore", True)]
        self.trough, self.bale = trough(structures), hay_bale(structures)
        ts = self._hidden("Farm TS Assets", self.lib)
        self.tractors = TS.load_tractors(ts)
        props = {p["name"]: p for p in TS.data()["props"]}
        self.fence_rail = TS._mesh_object(props["Fence Rail"], ts)
        self.fence_picket = TS._mesh_object(props["Fence Picket"], ts)
        trees = bpy.data.collections.get("Trees")
        self.trees = [o for o in trees.objects] if trees and len(trees.objects) else TS.load_trees(ts)
        self.gravel = mat("Farm Gravel", (0.55, 0.52, 0.47), rough=0.95)
        self.mud = mat("Pen Mud", (0.3, 0.22, 0.15), rough=0.9)
        self.dirt = mat("Coop Dirt", (0.5, 0.4, 0.28), rough=0.95)
        self.soil = mat("Field Soil", (0.32, 0.24, 0.16), rough=0.95)
        self.stubble = mat("Wheat Stubble", (0.6, 0.5, 0.28), rough=0.95)
        self.crop_ng = crop_group()

    @staticmethod
    def _hidden(name, parent):
        c = bpy.data.collections.new(name)
        parent.children.link(c)
        c.hide_render = c.hide_viewport = True
        return c

    def count(self, kind, n=1):
        self.counts[kind] = self.counts.get(kind, 0) + n

    def copy(self, src, loc, rot=0.0, scale=1.0, kind=None):
        """Linked duplicate: a new object sharing the template's mesh."""
        ob = src.copy()
        ob.location, ob.rotation_euler, ob.scale = loc, (0, 0, rot), (scale, scale, scale)
        self.coll.objects.link(ob)
        if kind:
            self.count(kind)
        return ob

    def slab(self, name, x0, x1, y0, y1, m, z=0.03):
        p = Part()
        p.box((min(x0, x1), min(y0, y1), -0.05), (max(x0, x1), max(y0, y1), z), m, bevel=False)
        return p.obj(name, self.coll, bevel=0.0, segments=1)

    def fence(self, x0, y0, x1, y1, picket=False, gate=None):
        """Fence segments around a rectangle; `gate` = edge index (0 = the road side) left open in the middle."""
        corners = [(x0, y0), (x1, y0), (x1, y1), (x0, y1)]
        src = self.fence_picket if picket else self.fence_rail
        for e in range(4):
            (ax, ay), (bx, by) = corners[e], corners[(e + 1) % 4]
            length = math.hypot(bx - ax, by - ay)
            n = max(1, round(length / 3.0))
            rot = math.atan2(by - ay, bx - ax)
            for i in range(n):
                if gate == e and i == n // 2:
                    continue
                t = (i + 0.5) / n
                self.copy(src, (ax + (bx - ax) * t, ay + (by - ay) * t, 0.0), rot, kind="fence segments")

    def field(self, name, cx, cy, sx, sy, crop):
        ob = bpy.data.objects.new(name, bpy.data.meshes.new(name))
        ob.location = (cx, cy, 0.0)
        self.coll.objects.link(ob)
        mod = ob.modifiers.new("Crop Rows", "NODES")
        mod.node_group = self.crop_ng
        corn = crop == "corn"
        spacing = (0.76, 0.27) if corn else (0.34, 0.34)
        values = {"Size X": sx, "Size Y": sy, "Row Spacing": spacing[0], "Plant Spacing": spacing[1],
                  "Seed": self.rng.randint(0, 9999), "Plants": self.corn if corn else self.wheat,
                  "Soil": self.soil if corn else self.stubble, "Height Min": 0.85 if corn else 0.8, "Height Max": 1.12 if corn else 1.1}
        for k, v in values.items():
            G.set_input(ob, mod, k, v)
        self.count(f"{crop} fields")
        self.count(f"{crop} plants", (int(sx / spacing[1]) + 1) * (int(sy / spacing[0]) + 1))
        return ob

    def scatter(self, templates, kind, n, x0, x1, y0, y1, margin=1.5):
        for _ in range(n):
            self.copy(self.rng.choice(templates), (self.rng.uniform(x0 + margin, x1 - margin),
                                                   self.rng.uniform(y0 + margin, y1 - margin), 0.0),
                      self.rng.uniform(0, math.tau), self.rng.uniform(0.92, 1.08), kind=kind)

    def building(self, kind_name, x, v, side, index):
        kind = self.kinds[kind_name]
        size = tuple(self.rng.randint(*kind[k]) for k in ("nx", "ny", "nz"))
        ob = G.make_building(f"Farm {index} {kind_name}", kind, self.modules[kind_name], self.no_clutter,
                             self.rng.randint(0, 99999), size, self.coll)
        ob.location = (x, self.road_y + side * v, 0.0)
        ob.rotation_euler.z = 0.0 if side > 0 else math.pi  # buildings front onto the road
        self.count(kind_name.lower())
        return ob


def build_rural(P, area, seed, road_y=0.0):
    """Farms along the country road in `area` = (x0, x1, y_min, y_max). Returns counts per kind."""
    x_min, x_max, y_min, y_max = area
    f = Farmer(P, seed, road_y)
    depth = min(y_max - road_y, road_y - y_min)
    n = max(1, int((x_max - x_min) // FARM_WIDTH))
    opposite = ("corn", "cows", "wheat", "corn", "sheep")
    for k in range(n):
        s = 1 if k % 2 == 0 else -1
        X = x_min + k * FARM_WIDTH

        def at(u, v, side=s):
            return X + u, road_y + side * v

        def rect(u0, u1, v0, v1, side=s):
            (ax, ay), (bx, by) = at(u0, v0, side), at(u1, v1, side)
            return min(ax, bx), max(ax, bx), min(ay, by), max(ay, by)

        # farmstead: buildings face the road
        f.building("Farmhouse", X + 18, 16, s, k)
        f.building("Barn", X + 60, 40, s, k)
        f.building("Machine Shed", X + 98, 40, s, k)
        f.building("Chicken Coop", X + 128, 30, s, k)
        f.copy(f.silos[k % 2], (*at(80, 54), 0.0), 0.0, kind="silos")
        f.copy(f.silos[(k + 1) % 2], (*at(80, 62), 0.0), 0.0, 0.8, kind="silos")
        f.slab(f"Farm {k} Drive", *rect(32, 36, ROAD_CLEAR - 1, 38), f.gravel)
        f.slab(f"Farm {k} Yard", *rect(30, 112, 36, 64), f.gravel, z=0.025)
        # animals
        x0, x1, y0, y1 = rect(5, 55, 70, 128)
        f.fence(x0, y0, x1, y1, gate=0)
        f.scatter(f.cows, "cows", 7, x0, x1, y0, y1, margin=3)
        f.copy(f.trough, (x0 + 6, (y0 + y1) / 2, 0.0), math.pi / 2)
        f.copy(f.bale, (x1 - 5, (y0 + y1) / 2 + 4, 0.0), 0.3)
        x0, x1, y0, y1 = rect(60, 108, 70, 100)
        f.fence(x0, y0, x1, y1, gate=0)
        f.scatter(f.sheep, "sheep", 9, x0, x1, y0, y1, margin=2)
        x0, x1, y0, y1 = rect(116, 142, 48, 64)
        f.slab(f"Farm {k} Pig Pen", x0, x1, y0, y1, f.mud)
        f.fence(x0, y0, x1, y1)
        f.scatter(f.pigs, "pigs", 5, x0, x1, y0, y1)
        f.copy(f.trough, ((x0 + x1) / 2, y0 + 2, 0.0), 0.0)
        x0, x1, y0, y1 = rect(116, 142, 24, 44)
        f.slab(f"Farm {k} Chicken Yard", x0, x1, y0, y1, f.dirt)
        f.fence(x0, y0, x1, y1, picket=True, gate=0)
        f.scatter(f.chickens, "chickens", 14, x0, x1, y0, y1, margin=1.0)
        # fields, machines and a windbreak
        x0, x1, y0, y1 = rect(60, 145, 110, 196)
        f.field(f"Farm {k} Corn", (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, "corn")
        x0, x1, y0, y1 = rect(5, 55, 136, 196)
        f.field(f"Farm {k} Wheat", (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, "wheat")
        f.copy(f.tractors[0], (*at(88, 58), 0.0), 0.0, kind="tractors")
        f.copy(f.tractors[1 + k % 2], (*at(70, 104), 0.0), 0.0, kind="tractors")
        for i in range(15):
            f.copy(f.rng.choice(f.trees), (*at(5 + i * 10 + f.rng.uniform(-1.5, 1.5), min(208, depth - 6)), 0.0),
                   f.rng.uniform(0, math.tau), f.rng.uniform(0.9, 1.25), kind="trees")
        # the other side of the road: one big field or pasture
        use = opposite[(k + seed) % len(opposite)]
        x0, x1, y0, y1 = rect(6, 144, 16, min(150, depth - 10), -s)
        if use in ("corn", "wheat"):
            f.field(f"Farm {k} Far {use.title()}", (x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0, use)
        else:
            f.fence(x0, y0, x1, y1)
            f.scatter(f.cows if use == "cows" else f.sheep, use, 14, x0, x1, y0, y1, margin=3)
            f.copy(f.trough, ((x0 + x1) / 2, (y0 + y1) / 2, 0.0), 0.0)
    return f.counts


REQUIRED = ("farmhouse", "barn", "machine shed", "chicken coop", "silos", "corn fields", "corn plants", "wheat fields",
            "cows", "sheep", "pigs", "chickens", "tractors", "fence segments", "trees")


def check_rural(result):
    missing = [k for k in REQUIRED if result.get(k, 0) <= 0]
    assert not missing, f"rural zone is missing {missing}: {result}"
    print("rural:", result)


# Cameras for the default area (900, 1500, -260, 260) with the road on y = 0. Farm 0 sits north of the road at x 900.
RURAL_SHOTS = {
    "farm-aerial": dict(eye=(870, -60, 75), target=(975, 90, 0), lens=30),
    "farmyard": dict(eye=(925, 12, 3.2), target=(965, 55, 6), lens=26),
    "pasture": dict(eye=(902, 60, 4.0), target=(935, 110, 0.5), lens=32),
    "corn": dict(eye=(956, 103, 2.4), target=(985, 135, 1.0), lens=28),
    "coop": dict(eye=(1012, 14, 3.0), target=(1030, 40, 0.3), lens=30),
}
