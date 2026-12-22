"""Shared GLB export, texture externalization/deduplication, and metrics utilities for scripts/blender/.

Follows the externalized SHA-256 WebP texture approach from `cfg_export.py`, extended with:
  - Per-category max texture resolution downscaling (e.g. 1K for props/vehicles, 2K for buildings)
    with tangent-space normal-map re-normalization on resize.
  - Intra-GLB `images` deduplication so duplicate image references (e.g. ORM maps bound to both
    metallic-roughness and occlusion) collapse to one external URI per GLB.
  - Grounded metric hierarchy preparation for both Geometry Nodes instanced assemblies
    (`gd_building.py`) and standalone meshes (`building_types.py`, `suburbs.py`, `rural.py`,
    `roads.py`, `ts_assets.py`), preserving glTF mesh instancing across repeated building modules.
  - Direct binary GLB inspection for exact bounds, triangle counts (rendered and unique),
    materials, and external texture lists matching three.js `GLTFLoader`.
"""

import hashlib
import io
import json
import math
import os
import re
import struct

import numpy as np

GLB_MAGIC = 0x46546C67
CHUNK_JSON = 0x4E4F534A
CHUNK_BIN = 0x004E4942

_COMP_DTYPE = {
    5120: np.int8,
    5121: np.uint8,
    5122: np.int16,
    5123: np.uint16,
    5125: np.uint32,
    5126: np.float32,
}
_TYPE_COUNT = {
    "SCALAR": 1,
    "VEC2": 2,
    "VEC3": 3,
    "VEC4": 4,
    "MAT2": 4,
    "MAT3": 9,
    "MAT4": 16,
}


def read_glb(glb_path):
    """Parse a GLB file and return `(gltf_dict, bin_bytes, version)`."""
    with open(glb_path, "rb") as f:
        data = f.read()
    if len(data) < 20:
        raise ValueError(f"Invalid GLB (too short): {glb_path}")
    magic, version, _total = struct.unpack("<III", data[:12])
    if magic != GLB_MAGIC:
        raise ValueError(f"Invalid GLB magic in {glb_path}: 0x{magic:08x}")
    j_len, j_type = struct.unpack("<II", data[12:20])
    if j_type != CHUNK_JSON:
        raise ValueError(f"Expected JSON chunk in {glb_path}: 0x{j_type:08x}")
    gltf = json.loads(data[20:20 + j_len].decode("utf-8"))
    pos = 20 + j_len
    bin_buf = b""
    if pos + 8 <= len(data):
        b_len, b_type = struct.unpack("<II", data[pos:pos + 8])
        if b_type == CHUNK_BIN:
            bin_buf = data[pos + 8:pos + 8 + b_len]
    return gltf, bin_buf, version


def write_glb(glb_path, gltf, bin_bytes, version=2):
    """Write `(gltf_dict, bin_bytes)` as a 4-byte-aligned GLB binary."""
    jb = json.dumps(gltf, separators=(",", ":")).encode("utf-8")
    pad_j = (-len(jb)) % 4
    if pad_j:
        jb += b" " * pad_j

    if bin_bytes:
        bb = bytes(bin_bytes)
        pad_b = (-len(bb)) % 4
        if pad_b:
            bb += b"\x00" * pad_b
        total_len = 12 + 8 + len(jb) + 8 + len(bb)
    else:
        bb = b""
        total_len = 12 + 8 + len(jb)

    os.makedirs(os.path.dirname(os.path.abspath(glb_path)), exist_ok=True)
    with open(glb_path, "wb") as f:
        f.write(struct.pack("<III", GLB_MAGIC, version, total_len))
        f.write(struct.pack("<II", len(jb), CHUNK_JSON))
        f.write(jb)
        if bb:
            f.write(struct.pack("<II", len(bb), CHUNK_BIN))
            f.write(bb)


def _normal_image_indices(gltf):
    """Return the set of `images` indices referenced as `normalTexture` in any material."""
    tex_indices = set()
    for mat in gltf.get("materials", []):
        nt = mat.get("normalTexture")
        if isinstance(nt, dict) and "index" in nt:
            tex_indices.add(nt["index"])
    img_indices = set()
    textures = gltf.get("textures", [])
    for ti in tex_indices:
        if 0 <= ti < len(textures):
            tex = textures[ti]
            if "source" in tex:
                img_indices.add(tex["source"])
            ext_webp = tex.get("extensions", {}).get("EXT_texture_webp")
            if isinstance(ext_webp, dict) and "source" in ext_webp:
                img_indices.add(ext_webp["source"])
    return img_indices


def _renormalize_tangent_normal_pil(pil_im):
    """Re-normalize tangent-space RGB normal map pixels to unit length after downscaling."""
    from PIL import Image as PILImage

    arr = np.asarray(pil_im.convert("RGB"), dtype=np.float32)
    n = arr / 127.5 - 1.0
    n[..., 2] = np.maximum(n[..., 2], 0.05)
    length = np.linalg.norm(n, axis=-1, keepdims=True)
    n = n / np.maximum(length, 1e-6)
    out = np.clip((n * 0.5 + 0.5) * 255.0 + 0.5, 0.0, 255.0).astype(np.uint8)
    return PILImage.fromarray(out, mode="RGB")


def externalize_glb_textures(
    glb_path,
    textures_dir,
    tex_registry,
    *,
    max_dim=2048,
    webp_quality=88,
    normal_quality=92,
):
    """Strip embedded image bufferViews from `glb_path`, downscale if above `max_dim`, convert each
    unique image once to WebP in `textures_dir` (deduped by SHA-256), deduplicate `gltf["images"]`
    within the GLB, rewrite URIs using `EXT_texture_webp`, and repack the binary chunk tightly.

    `tex_registry` is a caller-owned dict persisting across GLBs:
        key: `(raw_sha256_12, effective_cap)` -> `(filename, mime_type, width, height)`
    where `effective_cap` is `None` when the source image already fits `<= max_dim` (so identical
    <=1K textures are shared globally across 1K-capped props and 2K-capped buildings).

    Returns `(referenced_filenames, max_tex_dim)`.
    """
    gltf, bin_buf, version = read_glb(glb_path)
    images = gltf.get("images", [])
    if not images:
        return [], 0

    from PIL import Image as PILImage

    os.makedirs(textures_dir, exist_ok=True)
    rel_tex_prefix = os.path.relpath(os.path.abspath(textures_dir), os.path.dirname(os.path.abspath(glb_path)))
    rel_tex_prefix = rel_tex_prefix.replace(os.sep, "/")

    normal_imgs = _normal_image_indices(gltf)
    img_bvs = set()
    img_resolved = []  # parallel to `images`: (fname, mime, w, h, name)

    for idx, im in enumerate(images):
        if "bufferView" not in im:
            uri = im.get("uri", "")
            img_resolved.append((os.path.basename(uri), im.get("mimeType", "image/webp"), 0, 0, im.get("name")))
            continue
        bv_i = im.pop("bufferView")
        img_bvs.add(bv_i)
        bv = gltf["bufferViews"][bv_i]
        off = bv.get("byteOffset", 0)
        raw = bin_buf[off:off + bv["byteLength"]]
        digest = hashlib.sha256(raw).hexdigest()[:12]

        raw_name = im.get("name") or f"tex_{idx}"
        slug = re.sub(r"[^a-zA-Z0-9_-]+", "_", raw_name).strip("_").lower()[:40] or "tex"
        is_normal = (idx in normal_imgs) or ("_normal" in slug) or slug.endswith("_nor")

        # Fast path: already processed at native size (fits inside max_dim) or at this cap.
        native_key = (digest, None)
        capped_key = (digest, max_dim)
        hit = tex_registry.get(native_key)
        if hit is not None and max(hit[2], hit[3]) <= max_dim:
            fname_out, mime_out, w_out, h_out = hit
        elif capped_key in tex_registry:
            fname_out, mime_out, w_out, h_out = tex_registry[capped_key]
        else:
            pil_im = PILImage.open(io.BytesIO(raw))
            w0, h0 = pil_im.size
            resized = False
            if max_dim and max(w0, h0) > max_dim:
                scale = max_dim / float(max(w0, h0))
                nw = max(1, int(round(w0 * scale)))
                nh = max(1, int(round(h0 * scale)))
                pil_im = pil_im.resize((nw, nh), PILImage.Resampling.LANCZOS)
                if is_normal:
                    pil_im = _renormalize_tangent_normal_pil(pil_im)
                resized = True

            w_out, h_out = pil_im.size
            suffix = f"_{max_dim}" if resized else ""
            fname_out = f"{slug}_{digest}{suffix}.webp"
            out_tex = os.path.join(textures_dir, fname_out)

            has_alpha = pil_im.mode in ("RGBA", "LA", "PA") or (
                pil_im.mode == "P" and "transparency" in pil_im.info
            )
            if has_alpha:
                pil_save = pil_im.convert("RGBA")
                pil_save.save(out_tex, format="WEBP", quality=normal_quality if is_normal else webp_quality, alpha_quality=95)
            else:
                pil_save = pil_im.convert("RGB")
                pil_save.save(out_tex, format="WEBP", quality=normal_quality if is_normal else webp_quality)
            mime_out = "image/webp"

            reg_key = capped_key if resized else native_key
            tex_registry[reg_key] = (fname_out, mime_out, w_out, h_out)

        img_resolved.append((fname_out, mime_out, w_out, h_out, im.get("name")))

    # Deduplicate `gltf["images"]` entries that resolved to the exact same external filename.
    new_images = []
    old_img_to_new = {}
    fname_to_new_idx = {}
    referenced_files = []
    max_tex_dim = 0

    for old_i, (fname_out, mime_out, w_out, h_out, orig_name) in enumerate(img_resolved):
        max_tex_dim = max(max_tex_dim, w_out, h_out)
        if fname_out in fname_to_new_idx:
            old_img_to_new[old_i] = fname_to_new_idx[fname_out]
            continue
        new_i = len(new_images)
        fname_to_new_idx[fname_out] = new_i
        old_img_to_new[old_i] = new_i
        entry = {
            "uri": f"{rel_tex_prefix}/{fname_out}",
            "mimeType": mime_out,
        }
        if orig_name:
            entry["name"] = orig_name
        new_images.append(entry)
        referenced_files.append(fname_out)

    gltf["images"] = new_images

    # Remap texture image sources and attach EXT_texture_webp for WebP images.
    webp_indices = {i for i, im in enumerate(new_images) if im.get("mimeType") == "image/webp"}
    if webp_indices:
        used_ext = list(gltf.get("extensionsUsed", []))
        if "EXT_texture_webp" not in used_ext:
            used_ext.append("EXT_texture_webp")
            gltf["extensionsUsed"] = used_ext

    for tex in gltf.get("textures", []):
        src_old = None
        if "source" in tex:
            src_old = tex.pop("source")
        else:
            ext_w = tex.get("extensions", {}).get("EXT_texture_webp")
            if isinstance(ext_w, dict) and "source" in ext_w:
                src_old = ext_w["source"]
        if src_old is None:
            continue
        src_new = old_img_to_new[src_old]
        if src_new in webp_indices:
            tex.setdefault("extensions", {})["EXT_texture_webp"] = {"source": src_new}
        else:
            tex["source"] = src_new

    if not img_bvs:
        write_glb(glb_path, gltf, bin_buf, version)
        return sorted(set(referenced_files)), max_tex_dim

    # Repack remaining geometry bufferViews tightly (4-byte aligned).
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

    write_glb(glb_path, gltf, bytes(new_bin), version)
    return sorted(set(referenced_files)), max_tex_dim


def optimize_glb_geometry(glb_path):
    """Losslessly weld identical per-primitive vertices (matching position, normal, UV, and color)
    and compact `[0, 1]` float `COLOR_0` attributes to glTF-standard normalized `UNSIGNED_SHORT`.

    Eliminates triangle-soup vertex duplication (e.g. `ts_assets` vehicles/props) with zero visual
    change, keeping every hard normal seam, UV seam, and vertex-color boundary intact.
    """
    gltf, bin_buf, version = read_glb(glb_path)
    meshes = gltf.get("meshes", [])
    if not meshes or not bin_buf:
        return

    # Only operate on GLBs whose images are already externalized and have no morph targets / skinning.
    if any("bufferView" in im for im in gltf.get("images", [])):
        return
    if gltf.get("skins") or gltf.get("animations"):
        return

    accessors = gltf.get("accessors", [])
    if any("sparse" in acc for acc in accessors):
        return

    # Map each accessor -> new numpy array + metadata, or keep unchanged.
    # For safety, only touch accessors owned by a single primitive.
    acc_ref_count = {}
    for mesh in meshes:
        for prim in mesh.get("primitives", []):
            if "indices" in prim:
                acc_ref_count[prim["indices"]] = acc_ref_count.get(prim["indices"], 0) + 1
            for ai in prim.get("attributes", {}).values():
                acc_ref_count[ai] = acc_ref_count.get(ai, 0) + 1

    modified = False
    new_acc_data = {}  # acc_idx -> (np.ndarray, comp_type, acc_type, normalized, min_list, max_list, target)

    for mesh in meshes:
        for prim in mesh.get("primitives", []):
            if prim.get("targets") or prim.get("mode", 4) != 4:
                continue
            attrs = prim.get("attributes", {})
            if "POSITION" not in attrs:
                continue
            attr_ids = list(attrs.values())
            idx_id = prim.get("indices")
            all_ids = attr_ids + ([idx_id] if idx_id is not None else [])
            if any(acc_ref_count.get(i, 0) != 1 for i in all_ids):
                continue

            arrays = {name: _read_accessor(gltf, bin_buf, ai) for name, ai in attrs.items()}
            pos = arrays["POSITION"]
            n_verts = len(pos)
            if n_verts == 0:
                continue

            # Build quantized integer key per vertex across all attributes for lossless welding
            key_cols = []
            for name in sorted(arrays.keys()):
                arr = arrays[name]
                if arr.ndim == 1:
                    arr = arr[:, None]
                if name == "POSITION":
                    key_cols.append(np.round(arr.astype(np.float64) * 1e4).astype(np.int32))
                elif name in ("NORMAL", "TANGENT"):
                    key_cols.append(np.round(arr.astype(np.float64) * 1e3).astype(np.int32))
                elif name.startswith("TEXCOORD_"):
                    key_cols.append(np.round(arr.astype(np.float64) * 1e4).astype(np.int32))
                elif name.startswith("COLOR_"):
                    if np.issubdtype(arr.dtype, np.floating):
                        key_cols.append(np.round(np.clip(arr, 0.0, 1.0) * 1024.0).astype(np.int32))
                    else:
                        key_cols.append(arr.astype(np.int32))
                else:
                    key_cols.append(np.round(arr.astype(np.float64) * 1e4).astype(np.int32))

            key_mat = np.ascontiguousarray(np.hstack(key_cols))
            row_view = key_mat.view(np.dtype((np.void, key_mat.dtype.itemsize * key_mat.shape[1]))).ravel()
            _, uniq_idx, inv_idx = np.unique(row_view, return_index=True, return_inverse=True)
            n_uniq = len(uniq_idx)

            do_weld = (idx_id is not None) and (n_uniq < int(n_verts * 0.90))

            # Check if COLOR_0 float can be compacted to normalized UNSIGNED_SHORT
            col_id = attrs.get("COLOR_0")
            compact_color = False
            if col_id is not None:
                c_acc = accessors[col_id]
                c_arr = arrays["COLOR_0"]
                if (
                    c_acc["componentType"] == 5126
                    and c_acc["type"] in ("VEC3", "VEC4")
                    and np.all(c_arr >= -1e-4)
                    and np.all(c_arr <= 1.0 + 1e-4)
                ):
                    compact_color = True

            if not do_weld and not compact_color:
                continue

            modified = True
            if do_weld:
                # Reorder uniq_idx deterministically in order of first appearance
                order = np.argsort(uniq_idx)
                kept = uniq_idx[order]
                remap = np.empty(n_uniq, dtype=np.uint32)
                remap[order] = np.arange(n_uniq, dtype=np.uint32)
                old_to_new_v = remap[inv_idx]

                old_indices = _read_accessor(gltf, bin_buf, idx_id).astype(np.uint32)
                new_indices = old_to_new_v[old_indices]
                if n_uniq <= 65535:
                    idx_arr = new_indices.astype(np.uint16)
                    idx_ct = 5123
                else:
                    idx_arr = new_indices.astype(np.uint32)
                    idx_ct = 5125
                new_acc_data[idx_id] = (idx_arr, idx_ct, "SCALAR", False, None, None, 34963)
            else:
                kept = None

            for name, ai in attrs.items():
                acc = accessors[ai]
                arr = arrays[name]
                if kept is not None:
                    arr = arr[kept]
                if name == "COLOR_0" and compact_color:
                    arr_u16 = np.round(np.clip(arr, 0.0, 1.0) * 65535.0).astype(np.uint16)
                    new_acc_data[ai] = (arr_u16, 5123, acc["type"], True, None, None, 34962)
                elif kept is not None:
                    min_v = [float(v) for v in arr.min(axis=0)] if name == "POSITION" else None
                    max_v = [float(v) for v in arr.max(axis=0)] if name == "POSITION" else None
                    new_acc_data[ai] = (
                        np.ascontiguousarray(arr),
                        acc["componentType"],
                        acc["type"],
                        bool(acc.get("normalized", False)),
                        min_v,
                        max_v,
                        34962,
                    )

    if not modified:
        return

    # Rebuild bufferViews and binary chunk cleanly for all accessors (modified and unmodified).
    new_bin = bytearray()
    new_bvs = []

    # Preserve any bufferViews not referenced by accessors (unlikely after externalization).
    acc_bvs = {acc["bufferView"] for acc in accessors if "bufferView" in acc}
    untracked_bv_map = {}
    for bi, bv in enumerate(gltf.get("bufferViews", [])):
        if bi not in acc_bvs:
            while len(new_bin) % 4:
                new_bin.append(0)
            untracked_bv_map[bi] = len(new_bvs)
            off = bv.get("byteOffset", 0)
            ln = bv["byteLength"]
            nbv = dict(bv)
            nbv["byteOffset"] = len(new_bin)
            new_bin.extend(bin_buf[off:off + ln])
            new_bvs.append(nbv)

    for ai, acc in enumerate(accessors):
        if ai in new_acc_data:
            arr, ct, atype, norm, mn, mx, target = new_acc_data[ai]
            raw = np.ascontiguousarray(arr).tobytes()
            while len(new_bin) % 4:
                new_bin.append(0)
            bv_idx = len(new_bvs)
            new_bvs.append({
                "buffer": 0,
                "byteOffset": len(new_bin),
                "byteLength": len(raw),
                "target": target,
            })
            new_bin.extend(raw)
            acc["bufferView"] = bv_idx
            acc.pop("byteOffset", None)
            acc["componentType"] = ct
            acc["type"] = atype
            acc["count"] = int(len(arr))
            if norm:
                acc["normalized"] = True
            else:
                acc.pop("normalized", None)
            if mn is not None and mx is not None:
                acc["min"] = mn
                acc["max"] = mx
            else:
                acc.pop("min", None)
                acc.pop("max", None)
        elif "bufferView" in acc:
            # Copy existing accessor slice tightly into its own 4-byte-aligned bufferView
            old_bv = gltf["bufferViews"][acc["bufferView"]]
            arr = _read_accessor(gltf, bin_buf, ai)
            raw = np.ascontiguousarray(arr).tobytes()
            while len(new_bin) % 4:
                new_bin.append(0)
            bv_idx = len(new_bvs)
            nbv = {
                "buffer": 0,
                "byteOffset": len(new_bin),
                "byteLength": len(raw),
            }
            if "target" in old_bv:
                nbv["target"] = old_bv["target"]
            new_bvs.append(nbv)
            new_bin.extend(raw)
            acc["bufferView"] = bv_idx
            acc.pop("byteOffset", None)

    while len(new_bin) % 4:
        new_bin.append(0)
    gltf["bufferViews"] = new_bvs
    if gltf.get("buffers"):
        gltf["buffers"][0]["byteLength"] = len(new_bin)

    write_glb(glb_path, gltf, bytes(new_bin), version)


def _read_accessor(gltf, bin_buf, acc_idx):
    acc = gltf["accessors"][acc_idx]
    dtype = _COMP_DTYPE[acc["componentType"]]
    ncomp = _TYPE_COUNT[acc["type"]]
    count = acc["count"]
    if "bufferView" not in acc:
        return np.zeros((count, ncomp) if ncomp > 1 else (count,), dtype=dtype)
    bv = gltf["bufferViews"][acc["bufferView"]]
    base_off = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
    elem_bytes = np.dtype(dtype).itemsize * ncomp
    stride = bv.get("byteStride", elem_bytes)
    if stride == elem_bytes:
        arr = np.frombuffer(bin_buf, dtype=dtype, count=count * ncomp, offset=base_off)
        return arr.reshape((count, ncomp)) if ncomp > 1 else arr.copy()
    out = np.empty((count, ncomp), dtype=dtype)
    for i in range(count):
        off = base_off + i * stride
        out[i] = np.frombuffer(bin_buf, dtype=dtype, count=ncomp, offset=off)
    return out[:, 0] if ncomp == 1 else out


def _node_local_matrix(node):
    if "matrix" in node:
        return np.array(node["matrix"], dtype=np.float64).reshape(4, 4).T
    t = node.get("translation", [0.0, 0.0, 0.0])
    r = node.get("rotation", [0.0, 0.0, 0.0, 1.0])
    s = node.get("scale", [1.0, 1.0, 1.0])
    x, y, z, w = r
    rot = np.array([
        [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), 0.0],
        [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), 0.0],
        [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), 0.0],
        [0.0, 0.0, 0.0, 1.0],
    ], dtype=np.float64)
    sc = np.diag([s[0], s[1], s[2], 1.0]).astype(np.float64)
    tr = np.eye(4, dtype=np.float64)
    tr[0, 3], tr[1, 3], tr[2, 3] = t[0], t[1], t[2]
    return tr @ rot @ sc


def inspect_glb_metrics(glb_path, root_dir=None):
    """Read a GLB binary directly and compute exact glTF-space metrics matching three.js `GLTFLoader`.

    Returns dict with:
      - `bounds`: `{min: [x,y,z], max: [x,y,z], size: [dx,dy,dz]}`
      - `triangles`: total rendered triangles across all scene instances
      - `uniqueTriangles`: triangles across unique `meshes` definitions
      - `instances`: number of mesh-bearing nodes in the default scene
      - `meshes`: number of unique `meshes` in the GLB
      - `materials`: list of material names
      - `textures`: sorted unique texture paths (relative to `root_dir` if provided)
      - `fileSize`: file size in bytes
    """
    gltf, bin_buf, _version = read_glb(glb_path)
    nodes = gltf.get("nodes", [])
    meshes = gltf.get("meshes", [])
    scenes = gltf.get("scenes", [])
    scene_idx = gltf.get("scene", 0)
    root_nodes = scenes[scene_idx].get("nodes", []) if scenes else list(range(len(nodes)))

    # Pre-cache vertex arrays and triangle counts per glTF mesh index.
    mesh_positions = []
    mesh_tris = []
    for mesh in meshes:
        pos_list = []
        tri_total = 0
        for prim in mesh.get("primitives", []):
            attrs = prim.get("attributes", {})
            if "POSITION" not in attrs:
                continue
            pos = _read_accessor(gltf, bin_buf, attrs["POSITION"]).astype(np.float64)
            pos_list.append(pos)
            mode = prim.get("mode", 4)
            if "indices" in prim:
                icount = gltf["accessors"][prim["indices"]]["count"]
            else:
                icount = len(pos)
            if mode == 4:  # TRIANGLES
                tri_total += icount // 3
            elif mode in (5, 6):  # TRIANGLE_STRIP / TRIANGLE_FAN
                tri_total += max(0, icount - 2)
        mesh_positions.append(np.vstack(pos_list) if pos_list else np.empty((0, 3), dtype=np.float64))
        mesh_tris.append(tri_total)

    mins = np.array([math.inf, math.inf, math.inf], dtype=np.float64)
    maxs = np.array([-math.inf, -math.inf, -math.inf], dtype=np.float64)
    rendered_tris = 0
    instance_count = 0

    def visit(ni, parent_mtx):
        nonlocal mins, maxs, rendered_tris, instance_count
        node = nodes[ni]
        world_mtx = parent_mtx @ _node_local_matrix(node)
        if "mesh" in node:
            mi = node["mesh"]
            instance_count += 1
            rendered_tris += mesh_tris[mi]
            pts = mesh_positions[mi]
            if len(pts) > 0:
                rot_scale = world_mtx[:3, :3]
                trans = world_mtx[:3, 3]
                wpts = pts @ rot_scale.T + trans
                mins = np.minimum(mins, wpts.min(axis=0))
                maxs = np.maximum(maxs, wpts.max(axis=0))
        for ch in node.get("children", []):
            visit(ch, world_mtx)

    ident = np.eye(4, dtype=np.float64)
    for rn in root_nodes:
        visit(rn, ident)

    if not np.all(np.isfinite(mins)):
        mins = np.zeros(3, dtype=np.float64)
        maxs = np.zeros(3, dtype=np.float64)

    size = maxs - mins
    materials = [m.get("name", f"Material_{i}") for i, m in enumerate(gltf.get("materials", []))]

    glb_dir = os.path.dirname(os.path.abspath(glb_path))
    tex_paths = []
    for im in gltf.get("images", []):
        uri = im.get("uri")
        if not uri:
            continue
        abs_t = os.path.normpath(os.path.join(glb_dir, uri))
        if root_dir is not None:
            rel_t = os.path.relpath(abs_t, os.path.abspath(root_dir)).replace(os.sep, "/")
            tex_paths.append(rel_t)
        else:
            tex_paths.append(uri)

    return {
        "bounds": {
            "min": [round(float(v), 5) for v in mins],
            "max": [round(float(v), 5) for v in maxs],
            "size": [round(float(v), 5) for v in size],
        },
        "triangles": int(rendered_tris),
        "uniqueTriangles": int(sum(mesh_tris)),
        "instances": int(instance_count),
        "meshes": int(len(meshes)),
        "materials": materials,
        "textures": sorted(set(tex_paths)),
        "fileSize": int(os.path.getsize(glb_path)),
    }


# ---- Blender-side grounded export helpers ---------------------------------------------------------------------------

def _mesh_z_min(me, mtx=None):
    """Exact minimum world Z across all vertices of Blender mesh `me` (optionally transformed by `mtx`)."""
    n = len(me.vertices)
    if n == 0:
        return math.inf
    coords = np.empty(n * 3, dtype=np.float64)
    me.vertices.foreach_get("co", coords)
    pts = coords.reshape(n, 3)
    if mtx is not None:
        m = np.array(mtx, dtype=np.float64)
        zs = pts @ m[2, :3] + m[2, 3]
        return float(zs.min())
    return float(pts[:, 2].min())


def export_blender_asset_to_glb(
    src_obj,
    glb_path,
    textures_dir,
    tex_registry,
    *,
    export_name=None,
    cell_scale=None,
    max_tex_dim=2048,
    ground=True,
    root_dir=None,
):
    """Export any Blender object (plain mesh, modifier-driven road, Geometry Nodes instanced building,
    or unit-cell building module with `cell_scale=(w, w, h)`) to a grounded, metric, +Y-up GLB with
    shared externalized WebP textures.

    Returns `(metrics_dict, ground_offset_y)` where `ground_offset_y` is the original Blender Z minimum
    (in metres) that was subtracted to seat the asset on `y = 0` in glTF space.
    """
    import bpy
    from mathutils import Matrix

    name = export_name or src_obj.name
    tmp_coll = bpy.data.collections.new(f"TmpGLB_{name}")
    bpy.context.scene.collection.children.link(tmp_coll)
    created_objs = []
    created_meshes = []

    try:
        bpy.context.view_layer.update()
        dg = bpy.context.evaluated_depsgraph_get()

        has_modifiers = len(src_obj.modifiers) > 0
        is_gn = any(m.type == "NODES" for m in src_obj.modifiers)

        if cell_scale is not None:
            # Building module authored in unit cell space -> bake exact metric scale (w, w, h) and ground.
            w, wy, h = cell_scale
            if has_modifiers:
                ev = src_obj.evaluated_get(dg)
                me = bpy.data.meshes.new_from_object(ev)
            else:
                me = src_obj.data.copy()
            me.name = name
            created_meshes.append(me)
            me.transform(Matrix.Diagonal((w, wy, h, 1.0)))
            min_z = _mesh_z_min(me)
            if not math.isfinite(min_z):
                min_z = 0.0
            if ground and abs(min_z) > 1e-6:
                me.transform(Matrix.Translation((0.0, 0.0, -min_z)))
                ground_offset_y = min_z
            else:
                ground_offset_y = 0.0
            ob = bpy.data.objects.new(name, me)
            tmp_coll.objects.link(ob)
            created_objs.append(ob)

        elif not has_modifiers and src_obj.type == "MESH":
            # Plain mesh (RVs, cars, tractors, props, farm structures, crops, clutter): copy lossless!
            me = src_obj.data.copy()
            me.name = name
            created_meshes.append(me)
            # Bake any non-identity object transform on the source object into metric vertex coords.
            mtx = src_obj.matrix_world.copy()
            if mtx != Matrix.Identity(4):
                me.transform(mtx)
                if mtx.determinant() < 0.0:
                    me.flip_normals()
            min_z = _mesh_z_min(me)
            if not math.isfinite(min_z):
                min_z = 0.0
            if ground and abs(min_z) > 1e-6:
                me.transform(Matrix.Translation((0.0, 0.0, -min_z)))
                ground_offset_y = min_z
            else:
                ground_offset_y = 0.0
            ob = bpy.data.objects.new(name, me)
            tmp_coll.objects.link(ob)
            created_objs.append(ob)

        elif is_gn:
            # Geometry Nodes asset (full building with instanced modules + generated roof, or road mesh).
            inst_entries = []
            mesh_cache = {}
            for inst in dg.object_instances:
                is_match = (
                    (inst.is_instance and inst.parent is not None and inst.parent.original == src_obj)
                    or (not inst.is_instance and inst.object.original == src_obj)
                )
                if not is_match:
                    continue
                ev = inst.object
                if ev.type != "MESH" or ev.data is None or len(ev.data.polygons) == 0:
                    continue
                mtx = inst.matrix_world.copy()
                loc, rot, scl = mtx.decompose()
                scl_key = (round(scl.x, 4), round(scl.y, 4), round(scl.z, 4))

                if inst.is_instance:
                    key = (ev.original.as_pointer(), scl_key)
                    me = mesh_cache.get(key)
                    if me is None:
                        me = bpy.data.meshes.new_from_object(ev)
                        if any(abs(c - 1.0) > 1e-4 for c in scl_key):
                            me.transform(Matrix.Diagonal((scl.x, scl.y, scl.z, 1.0)))
                            if scl.x * scl.y * scl.z < 0.0:
                                me.flip_normals()
                        mesh_cache[key] = me
                        created_meshes.append(me)
                    rigid_mtx = Matrix.Translation(loc) @ rot.to_matrix().to_4x4()
                else:
                    me = bpy.data.meshes.new_from_object(ev)
                    if any(abs(c - 1.0) > 1e-4 for c in scl_key):
                        me.transform(Matrix.Diagonal((scl.x, scl.y, scl.z, 1.0)))
                        if scl.x * scl.y * scl.z < 0.0:
                            me.flip_normals()
                    created_meshes.append(me)
                    rigid_mtx = Matrix.Translation(loc) @ rot.to_matrix().to_4x4()

                inst_entries.append((me, rigid_mtx))

            if not inst_entries:
                raise RuntimeError(f"Geometry Nodes object {name!r} evaluated to 0 mesh instances")

            min_z = min(_mesh_z_min(me, rmtx) for me, rmtx in inst_entries)
            if not math.isfinite(min_z):
                min_z = 0.0
            z_shift = -min_z if (ground and abs(min_z) > 1e-6) else 0.0
            ground_offset_y = min_z if (ground and abs(min_z) > 1e-6) else 0.0

            if len(inst_entries) == 1:
                me, rmtx = inst_entries[0]
                me.name = name
                final_mtx = Matrix.Translation((0.0, 0.0, z_shift)) @ rmtx
                if final_mtx != Matrix.Identity(4):
                    me.transform(final_mtx)
                ob = bpy.data.objects.new(name, me)
                tmp_coll.objects.link(ob)
                created_objs.append(ob)
            else:
                root = bpy.data.objects.new(name, None)
                tmp_coll.objects.link(root)
                created_objs.append(root)
                shift_mtx = Matrix.Translation((0.0, 0.0, z_shift))
                for idx, (me, rmtx) in enumerate(inst_entries):
                    ch = bpy.data.objects.new(f"{name}_{idx:03d}", me)
                    ch.parent = root
                    ch.matrix_world = shift_mtx @ rmtx
                    tmp_coll.objects.link(ch)
                    created_objs.append(ch)
        else:
            # Non-GN modifier mesh fallback.
            ev = src_obj.evaluated_get(dg)
            me = bpy.data.meshes.new_from_object(ev)
            me.name = name
            created_meshes.append(me)
            mtx = src_obj.matrix_world.copy()
            if mtx != Matrix.Identity(4):
                me.transform(mtx)
                if mtx.determinant() < 0.0:
                    me.flip_normals()
            min_z = _mesh_z_min(me)
            if not math.isfinite(min_z):
                min_z = 0.0
            if ground and abs(min_z) > 1e-6:
                me.transform(Matrix.Translation((0.0, 0.0, -min_z)))
                ground_offset_y = min_z
            else:
                ground_offset_y = 0.0
            ob = bpy.data.objects.new(name, me)
            tmp_coll.objects.link(ob)
            created_objs.append(ob)

        bpy.context.view_layer.update()
        bpy.ops.object.select_all(action="DESELECT")
        for o in created_objs:
            o.select_set(True)
        bpy.context.view_layer.objects.active = created_objs[0]

        os.makedirs(os.path.dirname(os.path.abspath(glb_path)), exist_ok=True)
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
    finally:
        for o in created_objs:
            bpy.data.objects.remove(o, do_unlink=True)
        for m in created_meshes:
            if m.users == 0:
                bpy.data.meshes.remove(m)
        bpy.data.collections.remove(tmp_coll)

    _refs, max_tex_seen = externalize_glb_textures(
        glb_path,
        textures_dir,
        tex_registry,
        max_dim=max_tex_dim,
    )
    optimize_glb_geometry(glb_path)
    metrics = inspect_glb_metrics(glb_path, root_dir=root_dir)
    metrics["maxTextureDim"] = int(max_tex_seen)
    return metrics, float(ground_offset_y)
