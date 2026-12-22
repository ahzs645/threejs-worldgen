"""Automated name-driven export pipeline for the corner-configuration (dual-grid) tileset.

Implements Phantom Brigade Part 2 workflow in Blender 5.3:
  1. Builds the reusable linked component kit (`cfg_kit.py`) and all 55 canonical base configs,
     subtypes, and 4 multi-blocks (`cfg_tiles.py`) as holder Empty hierarchies.
  2. Parses holder Empty names (`cfg_<bits8>__<category>_<index>` and `mb_<name>`).
  3. Validates completeness (all 55 canonical configs present; warns on missing configs/subtypes).
  4. Realizes linked component instances per holder, merges sub-meshes cleanly per material,
     deduplicates materials against the shared PBR reference library, enforces sharp spot borders,
     and applies world metric UVs.
  5. Exports one `.glb` per meshed (configuration, subtype) and multi-block with WebP textures,
     then post-processes every `.glb` to externalize and content-hash deduplicate all shared
     textures into `<out>/textures/` (strict texture budget, zero image duplication across GLBs).
  6. Writes `<out>/configset.json` with the binding Guide Section 2 schema plus the full
     256-entry `symmetry` lookup table (for Ticket 46's TS diff test) and `multiBlocks`.
  7. Optionally runs `cfg_validate` (256x6 border closedness + symmetry table + GLB round-trip)
     and `cfg_render` (55-config contact sheet, subtype sheets, 3 test buildings, 1 m close-ups).

Usage:
    blender -b --factory-startup --python scripts/blender/cfg_export.py -- \\
        --out scripts/blender/assets/cfg \\
        --renders /tmp/claude-1000/.../renders/45 \\
        --validate --roundtrip
"""

import argparse
import hashlib
import json
import os
import re
import struct
import sys

import bmesh
import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import cfg_kit as CK  # noqa: E402
import cfg_math as CM  # noqa: E402
import cfg_tiles as CT  # noqa: E402
import cfg_validate as CV  # noqa: E402
import toon_kit as K  # noqa: E402

RECOMMENDED_MIN_SUBTYPES = {
    51: ("wall", 8),
    15: ("roof/ground-deck", 10),
    17: ("outer corner", 2),
    119: ("inner corner", 2),
    3: ("parapet edge", 2),
}


# ---- Step 1: Parse holder names & validate completeness ------------------------------------------------------------

def parse_and_validate_holders(holders_coll):
    """Parse all Empty holders in `holders_coll`, returning `(parsed_cfg, parsed_mb, warnings, errors)`."""
    parsed_cfg = {}  # canonical_byte -> list of (holder, bits_str, category, index)
    parsed_mb = {}   # mb_id -> holder
    warnings = []
    errors = []

    for ob in holders_coll.objects:
        if ob.type != "EMPTY" or ob.parent is not None:
            continue
        m_cfg = CM.CFG_NAME_RE.match(ob.name)
        if m_cfg:
            bits_str, cat, idx_str = m_cfg.groups()
            byte = CM.parse_bits8(bits_str)
            if byte not in CM.CANONICAL_SET:
                c = CM.CONFIG_TABLE[byte]["canonical"]
                warnings.append(f"{ob.name}: non-canonical byte {bits_str} (canonical is {CM.bits8(c)}) — skipping")
                continue
            parsed_cfg.setdefault(byte, []).append((ob, bits_str, cat, int(idx_str)))
            continue
        m_mb = CM.MB_NAME_RE.match(ob.name)
        if m_mb:
            parsed_mb[ob.name] = ob
            continue
        warnings.append(f"Unrecognized top-level Empty name: {ob.name!r}")

    # Sort subtypes deterministically: `base` first, then category alphabetical, then numeric index
    for byte in parsed_cfg:
        parsed_cfg[byte].sort(key=lambda item: (0 if item[2] == "base" else 1, item[2], item[3]))

    # Cross-check against all 55 canonical configurations
    missing_canons = sorted(CM.CANONICAL_SET - set(parsed_cfg.keys()))
    if missing_canons:
        msg = f"Missing {len(missing_canons)}/55 canonical configs: {[CM.bits8(b) for b in missing_canons[:10]]}"
        warnings.append(msg)
        errors.append(msg)

    for c_byte, (label, min_cnt) in RECOMMENDED_MIN_SUBTYPES.items():
        got = len(parsed_cfg.get(c_byte, []))
        if got < min_cnt:
            warnings.append(f"Config {CM.bits8(c_byte)} ({label}): only {got} subtypes (recommended >= {min_cnt})")

    return parsed_cfg, parsed_mb, warnings, errors


# ---- Step 2: Realize linked instances, merge per material, dedupe materials ----------------------------------------

def _dedupe_material(mat, ref_lib_by_name):
    """Map any duplicate Blender material (e.g. `Foo.001`) back to its canonical shared PBR reference."""
    if mat is None:
        return None
    if mat.name in ref_lib_by_name:
        return ref_lib_by_name[mat.name]
    base_name = re.sub(r"\.\d{3}$", "", mat.name)
    if base_name in ref_lib_by_name:
        return ref_lib_by_name[base_name]
    return mat


def realize_and_merge_holder(holder, ref_lib_by_name, target_coll, half_x=CM.HALF_W, half_y=CM.HALF_W, z_max=CM.CELL_H):
    """Realize all linked child mesh instances of `holder` into ONE merged, material-deduped mesh object.

    Returns `None` if the holder has 0 geometry (e.g. `00000000` empty and `11111111` full interior).
    """
    children = [ch for ch in holder.children if ch.type == "MESH" and ch.data is not None and len(ch.data.polygons) > 0]
    if not children:
        return None

    # Accumulate all realized child geometry into a single bmesh with deduped shared material indices
    bm = bmesh.new()
    bw_layer = bm.edges.layers.float.new("bevel_weight_edge")
    uv_layer = bm.loops.layers.uv.new("UVMap")
    mats = []

    def get_mi(m):
        dm = _dedupe_material(m, ref_lib_by_name)
        if dm not in mats:
            mats.append(dm)
        return mats.index(dm)

    inv_holder = holder.matrix_world.inverted()
    for ch in children:
        rel_mtx = inv_holder @ ch.matrix_world
        det = rel_mtx.determinant()

        tmp = bmesh.new()
        tmp.from_mesh(ch.data)
        bmesh.ops.transform(tmp, matrix=rel_mtx, verts=tmp.verts)
        if det < 0.0:
            bmesh.ops.reverse_faces(tmp, faces=tmp.faces)

        src_bw = tmp.edges.layers.float.get("bevel_weight_edge")
        ch_mats = list(ch.data.materials)

        vmap = {v: bm.verts.new(v.co) for v in tmp.verts}
        for f in tmp.faces:
            verts = [vmap[v] for v in f.verts]
            if len(set(verts)) < 3:
                continue
            try:
                nf = bm.faces.new(verts)
            except ValueError:
                continue
            src_m = ch_mats[f.material_index] if f.material_index < len(ch_mats) else None
            nf.material_index = get_mi(src_m)
            nf.smooth = f.smooth
        if src_bw is not None:
            for e in tmp.edges:
                nv0, nv1 = vmap.get(e.verts[0]), vmap.get(e.verts[1])
                if nv0 and nv1 and nv0 != nv1:
                    de = bm.edges.get((nv0, nv1))
                    if de is not None:
                        de[bw_layer] = e[src_bw]
                        de.smooth = e.smooth
        tmp.free()

    bm.normal_update()

    # Enforce sharp zero-bevel edges on all spot boundary planes (critical for <1 mm closedness!)
    eps = 0.008
    for e in bm.edges:
        v0, v1 = e.verts[0].co, e.verts[1].co
        on_x = (abs(abs(v0.x) - half_x) < eps) and (abs(abs(v1.x) - half_x) < eps)
        on_y = (abs(abs(v0.y) - half_y) < eps) and (abs(abs(v1.y) - half_y) < eps)
        on_z0 = (abs(v0.z) < eps) and (abs(v1.z) < eps)
        on_z1 = (abs(v0.z - z_max) < eps) and (abs(v1.z - z_max) < eps)
        if on_x or on_y or on_z0 or on_z1:
            e[bw_layer] = 0.0
            e.smooth = False

    # Re-project exact world metric UVs (1 UV unit = 1 metre) on the unified merged mesh so
    # adjacent components & adjacent spots share seamless brick/stone courses!
    for f in bm.faces:
        f.normal_update()
        n = f.normal
        ax, ay, az = abs(n.x), abs(n.y), abs(n.z)
        if az >= ax and az >= ay:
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

    # Enforce clean analytical flat normals on planar architectural faces touching spot borders
    # (prevents bevel/smooth-normal leakage from creating normal discontinuities across adjacent tiles!).
    for f in bm.faces:
        f.normal_update()
        n = f.normal
        if max(abs(n.x), abs(n.y), abs(n.z)) > 0.995:
            f.smooth = False
        for v in f.verts:
            if (abs(abs(v.co.x) - half_x) < eps or abs(abs(v.co.y) - half_y) < eps
                    or abs(v.co.z) < eps or abs(v.co.z - z_max) < eps):
                f.smooth = False
                break

    # Sort faces by material_index so glTF exports exactly ONE primitive per unique material
    bm.faces.sort(key=lambda f: f.material_index)

    me = bpy.data.meshes.new(f"Merged_{holder.name}")
    bm.to_mesh(me)
    bm.free()
    for m in mats:
        if m is not None:
            me.materials.append(m)

    ob = bpy.data.objects.new(holder.name, me)
    target_coll.objects.link(ob)

    # Apply subtle architectural bevel ONLY on interior weighted trim edges (never on boundaries,
    # and harden_normals=False so border faces retain exact analytical flat normals!).
    bv = ob.modifiers.new("Bevel", "BEVEL")
    bv.limit_method = "WEIGHT"
    bv.width = 0.008
    bv.segments = 2
    bv.harden_normals = False
    bv.use_clamp_overlap = True

    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    bpy.ops.object.modifier_apply(modifier="Bevel")
    return ob


# ---- Per-building KHR_materials_variants setup (4 restrained architectural palettes) -------------------------------

CFG_MATERIAL_VARIANT_NAMES = ["default", "brownstone", "limestone", "industrial"]


def build_cfg_material_variants(M):
    """Pre-bake 4 clearly distinct architectural KHR_materials_variants palettes:
      - default: classic historic red brick, warm civic limestone base & carved cream trim
      - brownstone: rich chocolate-brown sandstone walls AND matching carved brownstone trim
      - limestone: pale warm buff/cream civic limestone walls & light sun-faded trim (unchanged)
      - industrial: darker red-brown warehouse brick, dark structural steel lintels/sashes & cool grey trim

    Returns `variant_table: dict[base_mat_name -> list[bpy.types.Material]]` aligned with
    `CFG_MATERIAL_VARIANT_NAMES`. All variant textures are externalized and SHA-256 deduplicated
    into `textures/`, adding minimal disk overhead.
    """
    # Keep limestone palette identical to round 1 (accepted in coordinator review)
    limestone_brick = K.material_variants(M["brick"], variants=("brick_buff",))["brick_buff"]
    limestone_trim = K.material_variants(M["trim_stone"], variants=("sun_faded",))["sun_faded"]
    limestone_plinth = K.material_variants(M["plinth_granite"], variants=("cool",))["cool"]
    limestone_shutter = K.material_variants(M["shutter_green"], variants=("paint_slate",))["paint_slate"]

    # Brownstone palette: dressed Triassic brownstone sandstone with real grain & running-bond block joints
    bs_wall = CK.make_brownstone_sandstone_material(
        "CFG Brownstone Sandstone", (0.245, 0.138, 0.088), mortar_rgb=(0.125, 0.082, 0.058),
        blocks=True, rusticated=False, tile=(1.5, 1.6), size=512,
    )
    bs_base = CK.make_brownstone_sandstone_material(
        "CFG Brownstone Base", (0.195, 0.112, 0.072), mortar_rgb=(0.102, 0.066, 0.046),
        blocks=True, rusticated=True, tile=(1.5, 1.6), size=512,
    )
    bs_trim = CK.make_brownstone_sandstone_material(
        "CFG Brownstone Trim", (0.285, 0.168, 0.108),
        blocks=False, tile=(1.5, 1.6), size=512,
    )
    bs_plinth = CK.make_brownstone_sandstone_material(
        "CFG Brownstone Plinth", (0.145, 0.092, 0.064),
        blocks=False, tile=(1.5, 1.6), size=512,
    )
    bs_sash = K.mat(
        "CFG Brownstone Sash", (0.16, 0.105, 0.072), rough=0.46,
        archetype="wood", tile=(1.2, 1.2), weathering=0.22, tex_size=256,
    )
    bs_shutter = K.mat(
        "CFG Brownstone Shutter", (0.075, 0.062, 0.055), rough=0.56,
        archetype="wood", tile=(1.2, 1.2), weathering=0.24, tex_size=256,
    )
    bs_awning = K.mat(
        "CFG Brownstone Awning", (0.082, 0.19, 0.125), rough=0.86, sheen=0.35,
        archetype="stucco", tile=(1.2, 1.2), weathering=0.40, tex_size=256,
    )

    # Industrial palette: darker red-brown warehouse brick, dark structural steel lintels, cool grey trim
    ind_brick = K.mat(
        "CFG Industrial Dark Brick", (0.155, 0.062, 0.044), rough=0.88,
        brick=((0.20, 0.195, 0.19), 6.0), tile=(1.5, 1.6), weathering=0.48,
    )
    ind_base = K.mat(
        "CFG Industrial Concrete Base", (0.28, 0.295, 0.315), rough=0.84,
        ashlar=((0.20, 0.21, 0.225), 1.0), archetype="concrete_panel", tile=(0.75, 0.533333), weathering=0.38,
    )
    ind_trim = K.mat(
        "CFG Industrial Grey Trim", (0.36, 0.38, 0.41), rough=0.82,
        archetype="concrete", tile=(1.5, 1.6), weathering=0.34,
    )
    ind_lintel = K.mat(
        "CFG Industrial Steel Lintel", (0.12, 0.135, 0.155), rough=0.40, metal=0.82,
        archetype="metal", tile=(1.5, 1.5), weathering=0.38,
    )
    ind_plinth = K.mat(
        "CFG Industrial Charcoal Plinth", (0.17, 0.18, 0.195), rough=0.85,
        archetype="concrete", tile=(1.5, 1.6), weathering=0.38,
    )
    ind_sash = K.mat(
        "CFG Industrial Steel Sash", (0.13, 0.145, 0.165), rough=0.44, metal=0.76,
        archetype="metal", tile=(1.5, 1.5), weathering=0.34, tex_size=256,
    )
    ind_shutter = K.mat(
        "CFG Industrial Slate Shutter", (0.14, 0.16, 0.185), rough=0.58,
        archetype="metal", tile=(1.2, 1.2), weathering=0.32, tex_size=256,
    )
    ind_awning = K.mat(
        "CFG Industrial Navy Awning", (0.085, 0.125, 0.20), rough=0.86, sheen=0.35,
        archetype="stucco", tile=(1.2, 1.2), weathering=0.42, tex_size=256,
    )

    mapping = {
        "brick": [M["brick"], bs_wall, limestone_brick, ind_brick],
        "limestone": [M["limestone"], bs_base, M["limestone"], ind_base],
        "trim_stone": [M["trim_stone"], bs_trim, limestone_trim, ind_trim],
        "lintel_stone": [M["lintel_stone"], bs_trim, limestone_trim, ind_lintel],
        "plinth_granite": [M["plinth_granite"], bs_plinth, limestone_plinth, ind_plinth],
        "trim_white": [M["trim_white"], bs_sash, M["trim_white"], ind_sash],
        "shutter_green": [M["shutter_green"], bs_shutter, limestone_shutter, ind_shutter],
        "awning_red": [M["awning_red"], bs_awning, M["awning_red"], ind_awning],
    }
    return {M[k].name: mats for k, mats in mapping.items() if k in M and M[k] is not None}


def setup_scene_gltf_variants(variant_names):
    """Enable Blender 5.3 native KHR_materials_variants extension and register `variant_names` on the scene."""
    prefs = bpy.context.preferences.addons["io_scene_gltf2"].preferences
    prefs.KHR_materials_variants_ui = True
    sc = bpy.context.scene
    sc.gltf2_KHR_materials_variants_variants.clear()
    for idx, vname in enumerate(variant_names):
        v = sc.gltf2_KHR_materials_variants_variants.add()
        # Set variant_idx BEFORE name to avoid Blender 5.3's on_variant_name_update uniqueness recursion
        v.variant_idx = idx
        v.name = vname


def attach_mesh_gltf_variants(ob, variant_names, variant_table):
    """Attach native `KHR_materials_variants` slot mappings onto `ob.data` in STRICT canonical variant order.

    Note: Blender 5.3's glTF exporter emits `extensions.KHR_materials_variants.variants` in order of
    first encounter across `me.gltf2_variant_mesh_data` entries! Emitting one entry per variant index
    `vi = 0..len(variant_names)-1` guarantees EVERY GLB exports the exact same canonical variant list
    `["default", "brownstone", "limestone", "industrial"]` with zero index swapping!
    """
    me = ob.data
    me.gltf2_variant_mesh_data.clear()
    attached = False
    for slot_idx, base_m in enumerate(me.materials):
        if base_m is None or base_m.name not in variant_table:
            continue
        v_mats = variant_table[base_m.name]
        for vi, vm in enumerate(v_mats):
            entry = me.gltf2_variant_mesh_data.add()
            entry.material_slot_index = slot_idx
            entry.material = vm
            vp = entry.variants.add()
            vp.variant.variant_idx = vi
            vp.variant.name = variant_names[vi]
        attached = True
    return attached


# ---- Step 3: Export GLB + Externalize & Deduplicate Shared WebP Textures -------------------------------------------

def _externalize_glb_textures(glb_path, textures_dir, rel_tex_prefix, tex_registry):
    """Strip embedded image bufferViews from `glb_path`, write each unique image once to `textures_dir`
    (deduped by SHA-256 content hash), and rewrite `images[i].uri` to `<rel_tex_prefix>/<file>`.

    Repacks the GLB binary chunk so geometry-only GLBs stay tiny (~10-50 KB) with zero duplicate textures.
    """
    with open(glb_path, "rb") as f:
        data = f.read()
    magic, version, _total = struct.unpack("<III", data[:12])
    assert magic == 0x46546C67
    j_len, j_type = struct.unpack("<II", data[12:20])
    assert j_type == 0x4E4F534A
    gltf = json.loads(data[20:20 + j_len].decode("utf-8"))
    pos = 20 + j_len
    bin_buf = b""
    if pos + 8 <= len(data):
        b_len, b_type = struct.unpack("<II", data[pos:pos + 8])
        if b_type == 0x004E4942:
            bin_buf = data[pos + 8:pos + 8 + b_len]

    images = gltf.get("images", [])
    if not images:
        return

    os.makedirs(textures_dir, exist_ok=True)
    img_bvs = set()
    for idx, im in enumerate(images):
        if "bufferView" not in im:
            continue
        bv_i = im.pop("bufferView")
        img_bvs.add(bv_i)
        bv = gltf["bufferViews"][bv_i]
        off = bv.get("byteOffset", 0)
        raw = bin_buf[off:off + bv["byteLength"]]
        digest = hashlib.sha256(raw).hexdigest()[:12]
        if digest not in tex_registry:
            raw_name = im.get("name") or f"tex_{idx}"
            slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", raw_name).strip("_").lower()[:40] or "tex"
            # Convert each unique image to WebP ONCE via Pillow (10-20x faster than Blender re-encoding per GLB!)
            try:
                import io
                from PIL import Image as PILImage
                pil_im = PILImage.open(io.BytesIO(raw))
                fname = f"{slug}_{digest}.webp"
                out_tex = os.path.join(textures_dir, fname)
                pil_im.save(out_tex, format="WEBP", quality=90)
                tex_registry[digest] = (fname, "image/webp")
            except Exception:
                mime = im.get("mimeType", "image/png")
                ext = "webp" if "webp" in mime else ("jpg" if "jpeg" in mime else "png")
                fname = f"{slug}_{digest}.{ext}"
                out_tex = os.path.join(textures_dir, fname)
                with open(out_tex, "wb") as tf:
                    tf.write(raw)
                tex_registry[digest] = (fname, mime)
        fname_out, mime_out = tex_registry[digest]
        im["uri"] = f"{rel_tex_prefix}/{fname_out}"
        im["mimeType"] = mime_out

    # Ensure glTF 2.0 spec compliance for WebP textures via EXT_texture_webp
    webp_img_indices = {i for i, im in enumerate(images) if im.get("mimeType") == "image/webp"}
    if webp_img_indices:
        used_ext = list(gltf.get("extensionsUsed", []))
        if "EXT_texture_webp" not in used_ext:
            used_ext.append("EXT_texture_webp")
            gltf["extensionsUsed"] = used_ext
        for tex in gltf.get("textures", []):
            if "source" in tex and tex["source"] in webp_img_indices:
                src_i = tex.pop("source")
                tex.setdefault("extensions", {})["EXT_texture_webp"] = {"source": src_i}

    if not img_bvs:
        return

    # Repack remaining geometry bufferViews tightly (4-byte aligned)
    new_bin = bytearray()
    old_to_new = {}
    new_bvs = []
    for i, bv in enumerate(gltf.get("bufferViews", [])):
        if i in img_bvs:
            continue
        old_to_new[i] = len(new_bvs)
        off = bv.get("byteOffset", 0)
        ln = bv["byteLength"]
        while len(new_bin) % 4:
            new_bin.append(0)
        nbv = dict(bv)
        nbv["byteOffset"] = len(new_bin)
        new_bin.extend(bin_buf[off:off + ln])
        new_bvs.append(nbv)
    while len(new_bin) % 4:
        new_bin.append(0)

    gltf["bufferViews"] = new_bvs
    for acc in gltf.get("accessors", []):
        if "bufferView" in acc:
            acc["bufferView"] = old_to_new[acc["bufferView"]]
        if "sparse" in acc:
            sp = acc["sparse"]
            if "indices" in sp and "bufferView" in sp["indices"]:
                sp["indices"]["bufferView"] = old_to_new[sp["indices"]["bufferView"]]
            if "values" in sp and "bufferView" in sp["values"]:
                sp["values"]["bufferView"] = old_to_new[sp["values"]["bufferView"]]
    if gltf.get("buffers"):
        gltf["buffers"][0]["byteLength"] = len(new_bin)

    jb = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    while len(jb) % 4:
        jb += b" "
    total_len = 12 + 8 + len(jb) + (8 + len(new_bin) if new_bin else 0)
    with open(glb_path, "wb") as f:
        f.write(struct.pack("<III", 0x46546C67, version, total_len))
        f.write(struct.pack("<II", len(jb), 0x4E4F534A))
        f.write(jb)
        if new_bin:
            f.write(struct.pack("<II", len(new_bin), 0x004E4942))
            f.write(new_bin)


def export_merged_glb(ob, glb_path, textures_dir, tex_registry):
    """Export one realized, material-merged object to Y-up GLB with deduplicated externalized WebP textures."""
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob
    os.makedirs(os.path.dirname(glb_path), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=glb_path,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=True,
        export_texcoords=True,
        export_normals=True,
        export_materials="EXPORT",
        export_image_format="AUTO",
    )
    _externalize_glb_textures(glb_path, textures_dir, "../textures", tex_registry)


# ---- Main automated pipeline ----------------------------------------------------------------------------------------

def run_export_pipeline(out_dir, renders_dir=None, do_validate=True, do_roundtrip=True, seed=45):
    """Build kit + 55 configs + subtypes + multi-blocks, merge/dedupe, export GLBs + `configset.json`,
    validate, render contact sheets & 3 test buildings, and run Blender GLB round-trip check.
    """
    bpy.ops.wm.read_factory_settings(use_empty=True)
    K._mats.clear()
    K.set_daylight(True)

    # 1. Build shared PBR reference material library, architectural KHR_materials_variants & linked kit
    M = CK.make_cfg_materials()
    ref_lib_by_name = {m.name: m for m in M.values() if m is not None}
    variant_table = build_cfg_material_variants(M)
    setup_scene_gltf_variants(CFG_MATERIAL_VARIANT_NAMES)
    kit = CK.build_kit_meshes(M)

    holders_coll = bpy.data.collections.new("CFG_Holders")
    bpy.context.scene.collection.children.link(holders_coll)
    merged_coll = bpy.data.collections.new("CFG_Exported")
    bpy.context.scene.collection.children.link(merged_coll)

    subtype_meta, multiblock_specs = CT.build_all_holders(M, kit, holders_coll)
    bpy.context.view_layer.update()

    # 2. Parse holder names & validate completeness
    parsed_cfg, parsed_mb, parse_warns, parse_errs = parse_and_validate_holders(holders_coll)
    for w in parse_warns:
        print(f"  [WARN] {w}")
    if parse_errs:
        raise RuntimeError("Holder validation failed:\n  " + "\n  ".join(parse_errs))

    meshes_dir = os.path.join(out_dir, "meshes")
    textures_dir = os.path.join(out_dir, "textures")
    os.makedirs(meshes_dir, exist_ok=True)
    os.makedirs(textures_dir, exist_ok=True)
    # Clean stale textures from earlier runs
    for old in os.listdir(textures_dir):
        if old.endswith((".webp", ".png", ".jpg")):
            os.remove(os.path.join(textures_dir, old))

    tex_registry = {}
    exported_objs = {}  # id -> merged Blender object
    configurations_json = []

    print(f"Exporting 55 canonical configs + subtypes + {len(multiblock_specs)} multi-blocks to {out_dir}...")
    for c_byte in CM.CANONICAL_BYTES:
        bstr = CM.bits8(c_byte)
        items = parsed_cfg[c_byte]
        subtypes_json = []
        for holder, _bits_str, cat, idx in items:
            sid = holder.name
            meta = subtype_meta.get(sid, {"weight": 1.0, "tags": []})
            merged_ob = realize_and_merge_holder(holder, ref_lib_by_name, merged_coll)
            if merged_ob is not None:
                attach_mesh_gltf_variants(merged_ob, CFG_MATERIAL_VARIANT_NAMES, variant_table)
                glb_rel = f"meshes/{sid}.glb"
                export_merged_glb(merged_ob, os.path.join(out_dir, glb_rel), textures_dir, tex_registry)
                exported_objs[sid] = merged_ob
            else:
                glb_rel = None
            sub_entry = {
                "id": sid,
                "category": cat,
                "index": idx,
                "mesh": glb_rel,
                "weight": float(meta.get("weight", 1.0)),
            }
            if meta.get("sockets"):
                sub_entry["sockets"] = meta["sockets"]
            if meta.get("tags"):
                sub_entry["tags"] = list(meta["tags"])
            if meta.get("levels"):
                sub_entry["levels"] = dict(meta["levels"])
            subtypes_json.append(sub_entry)

        configurations_json.append({
            "bits": bstr,
            "canonical": c_byte,
            "symmetry": CM.symmetry_ids(c_byte),
            "symmetryMask": CM.symmetry_mask(c_byte),
            "subtypes": subtypes_json,
        })

    # Export multi-blocks
    for mb in multiblock_specs:
        mb_id = mb["id"]
        holder = parsed_mb[mb_id]
        sx, sy, sz = mb["size"]
        merged_ob = realize_and_merge_holder(
            holder, ref_lib_by_name, merged_coll,
            half_x=sx * CM.HALF_W, half_y=sz * CM.HALF_W, z_max=sy * CM.CELL_H,
        )
        assert merged_ob is not None, f"Multi-block {mb_id} produced empty mesh"
        attach_mesh_gltf_variants(merged_ob, CFG_MATERIAL_VARIANT_NAMES, variant_table)
        export_merged_glb(merged_ob, os.path.join(out_dir, mb["mesh"]), textures_dir, tex_registry)
        exported_objs[mb_id] = merged_ob

    # Hide source & merged collections before rendering
    holders_coll.hide_viewport = holders_coll.hide_render = True
    merged_coll.hide_viewport = merged_coll.hide_render = True

    # Build 256-entry symmetry/lookup table for TS diff test
    symmetry_table = [
        {
            "byte": e["byte"],
            "bits": e["bits"],
            "canonical": e["canonical"],
            "canonicalBits": e["canonicalBits"],
            "k": e["k"],
            "mirror": e["mirror"],
            "symmetryMask": e["symmetryMask"],
            "symmetry": e["symmetry"],
        }
        for e in CM.CONFIG_TABLE
    ]

    total_tex_bytes = sum(os.path.getsize(os.path.join(textures_dir, fn)) for fn, _m in tex_registry.values())
    manifest = {
        "name": "photoreal-corner-configurations",
        "version": 1,
        "cellSize": list(CM.CELL_SIZE),
        "conventions": {
            "axes": "glTF +Y up, metres",
            "bitIndex": "b = x + 2*z + 4*y (MSB-first b7..b0)",
            "R": "(x, z) -> (1 - z, x)",
            "M": "x -> 1 - x",
            "group": "{R^k, M*R^k}, k=0..3, transformId = k + 4*mirror",
            "canonical": "min over G (55 canonicals)",
        },
        "configurations": configurations_json,
        "symmetry": symmetry_table,
        "multiBlocks": multiblock_specs,
        "materialVariants": list(CFG_MATERIAL_VARIANT_NAMES),
        "textureBudget": {
            "format": "image/webp",
            "externalizedDir": "textures",
            "uniqueTextures": len(tex_registry),
            "totalTextureBytes": total_tex_bytes,
            "sharedMaterials": len(ref_lib_by_name),
            "kitComponents": len(kit),
        },
    }
    manifest_path = os.path.join(out_dir, "configset.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)

    print(
        f"Wrote {manifest_path}: 55 canonicals, {len(exported_objs)} GLBs "
        f"({len(tex_registry)} deduped WebP textures, {total_tex_bytes / (1024 * 1024):.2f} MB)"
    )

    val_ok = True
    val_report = None
    if do_validate:
        val_ok, val_report = CV.validate_configset(manifest_path, verbose=True)

    rendered_paths = []
    if renders_dir:
        import cfg_render as CR  # noqa: E402
        os.makedirs(renders_dir, exist_ok=True)
        rendered_paths.extend(CR.render_all_deliverables(manifest, exported_objs, renders_dir))

    rt_results = None
    if do_roundtrip:
        rt_png = os.path.join(renders_dir, "roundtrip-10-subtypes.png") if renders_dir else None
        rt_results = CV.verify_glb_roundtrip_blender(manifest_path, sample_count=10, seed=seed, out_png=rt_png)
        if rt_png:
            rendered_paths.append(rt_png)
        print(f"=== Blender GLB Round-Trip ({len(rt_results)} random subtypes, seed={seed}): PASS ===")
        for r in rt_results:
            print(f"  {r['id']}: {r['tris']} tris, {r['textured_materials']}/{r['materials']} textured PBR mats ({r['normal_mapped']} normal-mapped)")

    if do_validate and not val_ok:
        raise SystemExit(1)

    return {
        "manifest": manifest_path,
        "validation": val_report,
        "renders": rendered_paths,
        "roundtrip": rt_results,
    }


def main():
    argv = sys.argv[1:]
    if "--" in argv:
        argv = argv[argv.index("--") + 1:]
    ap = argparse.ArgumentParser(description="Export corner-configuration photoreal tileset from Blender")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "cfg"))
    ap.add_argument("--renders", default=None)
    ap.add_argument("--seed", type=int, default=45)
    ap.add_argument("--no-validate", action="store_true")
    ap.add_argument("--no-roundtrip", action="store_true")
    args = ap.parse_args(argv)

    run_export_pipeline(
        out_dir=args.out,
        renders_dir=args.renders,
        do_validate=not args.no_validate,
        do_roundtrip=not args.no_roundtrip,
        seed=args.seed,
    )


if __name__ == "__main__":
    main()
