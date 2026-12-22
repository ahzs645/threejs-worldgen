"""Photoreal 3D Wave Function Collapse (WFC) building tileset generator for Blender 5.3.

Generates 65 base tiles (1 `air` + 64 meshed GLBs) covering:
  - Air & solid interior fill (`air`, `fill_ground`, `fill_upper`);
  - Ground-floor facades (plain, arched window, 2 storefronts, 2 entrances, 2 garages, outer/inner corners,
    1-cell wing end, narrow middle, wing T-junction);
  - Upper-floor facades in 3 architectural families (Historic Brick with windows/balconies/bays/wings,
    Civic Limestone with arched & Palladian bays, Residential Clapboard Siding with shutters & ganged windows);
  - Transitions (classical cornice bands + flat-roof setback ledges);
  - Roof pieces (flat parapet roofs with HVAC & skylight + wing roofs, pitched 6:12 gable/hip slopes,
    dormers, gable corners & peaks, hip corners, valley corners, ridges, chimney ridge, hip ends, L/T ridges).

All building facade details are copied and adapted read-only from `building_types.py`, `suburban_types.py`,
`rural_types.py`, and `city_street.py`, using `toon_kit.mat()` GLB-safe baked PBR materials and cell-periodic
metric UVs. Never edits those source scripts.

Usage:
    blender -b --factory-startup --python scripts/blender/wfc_tiles.py -- \\
        --out scripts/blender/assets/wfc \\
        --renders /tmp/gdshots/wfc41 \\
        --seed 42 \\
        --validate \\
        --roundtrip
"""

import argparse
import json
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import building_types as B  # noqa: E402
import cfg_kit as CK  # noqa: E402
import city_street as C  # noqa: E402
import rural_types as R  # noqa: E402
import suburban_types as S  # noqa: E402
import toon_kit as K  # noqa: E402
import wfc_profiles as WP  # noqa: E402
import wfc_render as WR  # noqa: E402
import wfc_validate as WV  # noqa: E402

CELL_W = WP.CELL_W
CELL_H = WP.CELL_H
HALF_W = WP.HALF_W
WALL_FACE = WP.WALL_FACE
WALL_INSET = WP.WALL_INSET
WALL_PIER_X = WP.WALL_PIER_X
ROOF_DECK_H = WP.ROOF_DECK_H
PARAPET_THICK = WP.PARAPET_THICK
PARAPET_TOP_Z = WP.PARAPET_TOP_Z
COPING_TOP_Z = WP.COPING_TOP_Z
ROOF_EAVE_Z = WP.ROOF_EAVE_Z
ROOF_PITCH = WP.ROOF_PITCH
ROOF_SOFFIT_Z = WP.ROOF_SOFFIT_Z
Z_SLOPE1 = WP.Z_SLOPE1
Z_RIDGE = WP.Z_RIDGE
BAND_Z_EPS = WP.BAND_Z_EPS


# ---- Source module builder cache (imported read-only from existing scripts) ----------------------------------------

def _source_builders(P):
    """Instantiate the read-only slot-builder dicts from building_types, suburban_types, and rural_types."""
    return {
        "brownstone": B.brownstone(P),
        "diner": B.diner(P),
        "bakery": B.bakery(P),
        "fire_station": B.fire_station(P),
        "library": B.library(P),
        "apartments": B.apartments(P),
        "town_hall": B.town_hall(P),
        "school": B.school(P),
        "ranch": S.ranch(P),
        "colonial": S.colonial(P),
        "craftsman": S.craftsman(P),
        "cape_cod": S.cape_cod(P),
        "farmhouse": R.farmhouse(P),
    }


def _remap_for_family(M, family):
    """Map legacy module material names onto our unified cell-periodic WFC PBR palette while preserving
    all rich glass, interior room, wood door, metal, awning, and shutter detail materials.
    """
    wall_m = M[family]
    trim_m = M["trim_stone"] if family != "clapboard" else M["trim_white"]
    return {
        "Brownstone Brick": wall_m,
        "Bakery Pink": wall_m,
        "Diner Teal": wall_m,
        "Firehouse Brick": wall_m,
        "Library Limestone": wall_m,
        "Stucco Sunflower": wall_m,
        "Marble White": wall_m,
        "Schoolhouse Brick": wall_m,
        "Ranch Siding Tan": wall_m,
        "Ranch Brick": wall_m,
        "Colonial Siding Blue": wall_m,
        "Craftsman Sage": wall_m,
        "Fieldstone": wall_m,
        "Farmhouse White": wall_m,
        "Clapboard Shadow": wall_m,
        "Stone Cream": trim_m,
        "Trim White": M["trim_white"],
        "Base Concrete": trim_m,
        "Craftsman Trim": M["trim_white"],
        "Shutter Mint": M["shutter_green"],
        "Shutter Brown": M["shutter_green"],
        "Shutter Black": M["iron"],
        "Shutter Hunter Green": M["shutter_green"],
        "Door Green": M["door_green"],
        "Door Red": M["door_wood"],
        "Door Oak": M["door_wood"],
        "Wood Brown": M["door_wood"],
        "Terracotta": M["terracotta"],
        "Railing Green": M["iron"],
        "Charcoal": M["iron"],
        "Diner Cream": M["trim_stone"],
        "Signal Red": M["awning_red"],
    }


# ---- Tile helper builders -------------------------------------------------------------------------------------------

def _build_facade_tile(
    p, M, *,
    wall_mat,
    profile_key,
    src_fn=None,
    src_label="WFC Facade",
    family_remap=None,
    sx=2.84,
    sy_front=1.12,
    sy_back=2.15,
    z0_out=0.0,
    sz=CELL_H,
    clip_z_min=0.03,
    clip_z_max=CELL_H - 0.03,
    drop_bottom_band_z=0.05,
    drop_top_band_z=None,
    drop_edge_pilasters=False,
    drop_clapboard_laps=False,
    skip_bottom_range=None,
    extra_remap=None,
    has_center_cutout=True,
):
    WP.add_wall_backing(p, M, wall_mat, z0=0.0, z1=CELL_H, has_center_cutout=has_center_cutout)
    if src_fn is not None:
        rm = _remap_for_family(M, family_remap or "brick")
        if extra_remap:
            rm.update(extra_remap)
        WP.copy_module_facade(
            p,
            src_fn,
            src_label,
            mat_remap=rm,
            sx=sx,
            sy_front=sy_front,
            sy_back=sy_back,
            z0_out=z0_out,
            sz=sz,
            clip_x=WALL_PIER_X,
            clip_y_min=-HALF_W + 0.005,
            clip_y_max=WP.WALL_CORE_Y - 0.005,
            clip_z_min=clip_z_min,
            clip_z_max=clip_z_max,
            drop_aprons=True,
            drop_bottom_band_z=drop_bottom_band_z,
            drop_top_band_z=drop_top_band_z,
            drop_edge_pilasters=drop_edge_pilasters,
            drop_clapboard_laps=drop_clapboard_laps,
        )
    WP.add_wall_courses(p, M, profile_key, skip_bottom_range=skip_bottom_range)


def _add_side_window_relief(p, M, face, cx_along, z0, w, h, *, frame_m=None, sill_m=None, kind="rect"):
    """Add an inset framed glazed window with dark interior backing on `-X` or `+X` or `-Y` face of a wing/corner."""
    frame_m = frame_m or M["trim_white"]
    sill_m = sill_m or M["trim_stone"]
    dark_m = K.interior_palette()["slab_dark"]
    glass_m = M["glass"]
    ft = 0.07

    if face == "pz":
        # Centered at x = cx_along on y = WALL_FACE
        p.box((cx_along - w * 0.5 - ft, WALL_FACE - 0.05, z0 - ft), (cx_along + w * 0.5 + ft, WALL_FACE + 0.02, z0 + h + ft), frame_m, bevel=True)
        p.box((cx_along - w * 0.5, WALL_FACE - 0.055, z0), (cx_along + w * 0.5, WALL_FACE - 0.02, z0 + h), dark_m, bevel=False)
        p.quad([(cx_along - w * 0.5, WALL_FACE - 0.056, z0), (cx_along + w * 0.5, WALL_FACE - 0.056, z0),
                (cx_along + w * 0.5, WALL_FACE - 0.056, z0 + h), (cx_along - w * 0.5, WALL_FACE - 0.056, z0 + h)], glass_m)
        # Mullions
        p.box((cx_along - 0.022, WALL_FACE - 0.068, z0), (cx_along + 0.022, WALL_FACE - 0.045, z0 + h), frame_m, bevel=False)
        p.box((cx_along - w * 0.5, WALL_FACE - 0.068, z0 + h * 0.52 - 0.02), (cx_along + w * 0.5, WALL_FACE - 0.045, z0 + h * 0.52 + 0.02), frame_m, bevel=False)
        # Sill & lintel
        p.box((cx_along - w * 0.5 - ft - 0.05, WALL_FACE - 0.11, z0 - ft - 0.07), (cx_along + w * 0.5 + ft + 0.05, WALL_FACE + 0.02, z0 - ft), sill_m, bevel=True)
        p.box((cx_along - w * 0.5 - ft - 0.05, WALL_FACE - 0.09, z0 + h + ft), (cx_along + w * 0.5 + ft + 0.05, WALL_FACE + 0.02, z0 + h + ft + 0.12), sill_m, bevel=True)
    elif face in ("nx", "px"):
        sx = -1.0 if face == "nx" else 1.0
        wx = WALL_FACE if face == "nx" else -WALL_FACE
        # Helper ordered min/max along X
        def bx(a, b):
            return (min(wx + sx * a, wx + sx * b), max(wx + sx * a, wx + sx * b))

        x0, x1 = bx(-0.02, 0.05)
        p.box((x0, cx_along - w * 0.5 - ft, z0 - ft), (x1, cx_along + w * 0.5 + ft, z0 + h + ft), frame_m, bevel=True)
        x0, x1 = bx(0.02, 0.055)
        p.box((x0, cx_along - w * 0.5, z0), (x1, cx_along + w * 0.5, z0 + h), dark_m, bevel=False)
        xg = wx + sx * 0.056
        if face == "nx":
            p.quad([(xg, cx_along + w * 0.5, z0), (xg, cx_along - w * 0.5, z0),
                    (xg, cx_along - w * 0.5, z0 + h), (xg, cx_along + w * 0.5, z0 + h)], glass_m)
        else:
            p.quad([(xg, cx_along - w * 0.5, z0), (xg, cx_along + w * 0.5, z0),
                    (xg, cx_along + w * 0.5, z0 + h), (xg, cx_along - w * 0.5, z0 + h)], glass_m)
        x0, x1 = bx(0.045, 0.068)
        p.box((x0, cx_along - 0.022, z0), (x1, cx_along + 0.022, z0 + h), frame_m, bevel=False)
        p.box((x0, cx_along - w * 0.5, z0 + h * 0.52 - 0.02), (x1, cx_along + w * 0.5, z0 + h * 0.52 + 0.02), frame_m, bevel=False)
        x0, x1 = bx(-0.02, 0.11)
        p.box((x0, cx_along - w * 0.5 - ft - 0.05, z0 - ft - 0.07), (x1, cx_along + w * 0.5 + ft + 0.05, z0 - ft), sill_m, bevel=True)
        x0, x1 = bx(-0.02, 0.09)
        p.box((x0, cx_along - w * 0.5 - ft - 0.05, z0 + h + ft), (x1, cx_along + w * 0.5 + ft + 0.05, z0 + h + ft + 0.12), sill_m, bevel=True)


# ---- Pitched roof helpers (exact Chebyshev straight-skeleton surfaces, 0.000 mm border alignment!) -----------------

def _add_eave_trim_pz(p, M, x0=-HALF_W, x1=HALF_W):
    """Subtle non-coplanar dark zinc drip-edge flashing tucked at the top of the eave fascia on pz."""
    # Recessed 1 mm inside Y=-HALF_W and raised cleanly along the upper fascia rim (no coplanar Z-fighting!)
    p.box((x0, -HALF_W + 0.002, ROOF_EAVE_Z - 0.018), (x1, -HALF_W + 0.032, ROOF_EAVE_Z + 0.002), M["roof_flash"], bevel=False)


def _add_eave_trim_nx(p, M, y0=-HALF_W, y1=HALF_W):
    """Subtle non-coplanar dark zinc drip-edge flashing tucked at the top of the eave fascia on nx."""
    p.box((-HALF_W + 0.002, y0, ROOF_EAVE_Z - 0.018), (-HALF_W + 0.032, y1, ROOF_EAVE_Z + 0.002), M["roof_flash"], bevel=False)


def _build_roof_eave_base(p, M, wall_mat):
    """Canonical 6:12 eave slope rising from pz (Y=-1.50, Z=0.10) to nz (Y=+1.50, Z=1.60)."""
    def z_top(x, y):
        return ROOF_EAVE_Z + ROOF_PITCH * (y + HALF_W)

    # Solid attic body on Y in [-1.25, +1.50], Z in [0, z_top]
    WP.add_heightfield_solid(p, ([-HALF_W, HALF_W], [WALL_FACE, HALF_W]), z_top, M["shingles"], wall_mat, M["interior_core"], z_base=0.0)
    # Boxed eave overhang on Y in [-1.50, -1.25], Z in [ROOF_SOFFIT_Z, z_top]
    WP.add_heightfield_solid(p, ([-HALF_W, HALF_W], [-HALF_W, WALL_FACE]), z_top, M["shingles"], M["trim_white"], M["trim_white"], z_base=ROOF_SOFFIT_Z)
    _add_eave_trim_pz(p, M)


def _build_roof_dormer(p, M, wall_mat):
    """Gabled Cape Cod dormer rising cleanly out of the canonical 6:12 eave slope (adapted from suburban_types.cape_cod)."""
    _build_roof_eave_base(p, M, wall_mat)
    # Dormer cheeks & front face centered at X=0, Y in [-0.85, +0.45], sitting on the roof slope
    dx0, dx1 = -0.62, 0.62
    dy0, dy1 = -0.82, 0.45
    z_eave = 1.62
    z_peak = 2.02
    # Main dormer box (sunk down into slope so there is never an undercut gap)
    p.box((dx0, dy0, 0.55), (dx1, dy1, z_eave), M["clapboard"], bevel=False)
    # Gabled dormer roof prism sloping slightly back to join main roof
    p.prism([(dx0 - 0.12, z_eave), (dx1 + 0.12, z_eave), (0.0, z_peak)], dy0 - 0.12, dy1 + 0.10, M["shingles"], bevel=False, plane="XZ")
    # Gable pediment front fill & white rake trim
    p.prism([(dx0, z_eave), (dx1, z_eave), (0.0, z_peak - 0.06)], dy0 - 0.01, dy0 + 0.04, M["trim_white"], bevel=False, plane="XZ")
    # Dormer window frame (ring), recessed dark backing, transmissive glass & muntins
    wx0, wx1 = -0.38, 0.38
    wz0, wz1 = 0.82, 1.50
    p.box((wx0 - 0.06, dy0 - 0.045, wz0 - 0.06), (wx1 + 0.06, dy0 + 0.02, wz1 + 0.06), M["trim_white"], bevel=True)
    p.box((wx0, dy0 - 0.055, wz0), (wx1, dy0 - 0.035, wz1), K.interior_palette()["slab_dark"], bevel=False)
    p.quad([(wx0, dy0 - 0.058, wz0), (wx1, dy0 - 0.058, wz0), (wx1, dy0 - 0.058, wz1), (wx0, dy0 - 0.058, wz1)], M["glass"])
    p.box((-0.02, dy0 - 0.072, wz0), (0.02, dy0 - 0.048, wz1), M["trim_white"], bevel=False)
    p.box((wx0, dy0 - 0.072, 1.14), (wx1, dy0 - 0.048, 1.18), M["trim_white"], bevel=False)
    p.box((wx0 - 0.09, dy0 - 0.10, wz0 - 0.11), (wx1 + 0.09, dy0 + 0.02, wz0 - 0.05), M["trim_white"], bevel=True)


def _build_roof_hip_corner(p, M, wall_mat):
    """Convex 90-deg hip corner: z(x, y) = 0.10 + 0.50 * min(x + 1.50, y + 1.50)."""
    def z_top(x, y):
        return ROOF_EAVE_Z + ROOF_PITCH * min(x + HALF_W, y + HALF_W)

    # Diagonal crease lies along x == y, so using symmetric grids with both WALL_FACE and 0 captures it EXACTLY!
    WP.add_heightfield_solid(p, ([WALL_FACE, HALF_W], [WALL_FACE, HALF_W]), z_top, M["shingles"], wall_mat, M["interior_core"], z_base=0.0)
    # Front eave overhang (Y in [-1.50, -1.25], full X) + West eave overhang (X in [-1.50, -1.25], Y >= -1.25)
    WP.add_heightfield_solid(p, ([-HALF_W, WALL_FACE, HALF_W], [-HALF_W, WALL_FACE]), z_top, M["shingles"], M["trim_white"], M["trim_white"], z_base=ROOF_SOFFIT_Z)
    WP.add_heightfield_solid(p, ([-HALF_W, WALL_FACE], [WALL_FACE, HALF_W]), z_top, M["shingles"], M["trim_white"], M["trim_white"], z_base=ROOF_SOFFIT_Z)
    _add_eave_trim_pz(p, M)
    _add_eave_trim_nx(p, M)
    # Sculpted zinc hip ridge cap along diagonal, miter-tapered flush at both cell corners (stays strictly inside +-1.492 m)
    WP.add_ridge_cap_beam(
        p, M, (-1.488, -1.488, z_top(-1.488, -1.488)), (1.488, 1.488, z_top(1.488, 1.488)),
        half_w=0.072, h=0.048, taper_a=True, taper_b=True, taper_len=0.20, clip_xy=1.492,
    )


def _build_roof_valley_corner(p, M, wall_mat):
    """Concave 90-deg valley corner: z(x, y) = 0.10 + 0.50 * max(x + 1.50, y + 1.50).

    Bottom footprint at Z=0 is exact vicorner_0 (`[-1.50, +1.50]^2 \\ [-1.50, -1.25)^2`), while the
    `[-1.50, -1.25]^2` corner notch hovers at `ROOF_SOFFIT_Z = 0.02` matching `reave_p` / `reave_pf`!
    """
    def z_top(x, y):
        return ROOF_EAVE_Z + ROOF_PITCH * max(x + HALF_W, y + HALF_W)

    # Solid vicorner_0 footprint (2 abutting rectangles covering Z_bot = 0.0)
    WP.add_heightfield_solid(p, ([WALL_FACE, HALF_W], [-HALF_W, WALL_FACE, HALF_W]), z_top, M["shingles"], wall_mat, M["interior_core"], z_base=0.0)
    WP.add_heightfield_solid(p, ([-HALF_W, WALL_FACE], [WALL_FACE, HALF_W]), z_top, M["shingles"], wall_mat, M["interior_core"], z_base=0.0)
    # Corner eave notch [-1.50, -1.25]^2 with soffit bottom at ROOF_SOFFIT_Z = 0.02
    WP.add_heightfield_solid(p, ([-HALF_W, WALL_FACE], [-HALF_W, WALL_FACE]), z_top, M["shingles"], M["trim_white"], M["trim_white"], z_base=ROOF_SOFFIT_Z)
    # Flush sheet-metal valley flashing channel along diagonal, miter-tapered cleanly at both corners
    WP.add_ridge_cap_beam(
        p, M, (-1.488, -1.488, z_top(-1.488, -1.488)), (1.488, 1.488, z_top(1.488, 1.488)),
        half_w=0.075, h=0.014, valley=True, taper_a=True, taper_b=True, taper_len=0.22, clip_xy=1.492,
    )


def _add_rake_drip_pz(p, M, x0, x1, z_fn):
    """Crisp dark zinc rake drip-edge flashing along the top edge of the pz gable bargeboard (Y = -HALF_W)."""
    WP.add_heightfield_solid(
        p, ([x0, x1], [-HALF_W + 0.001, -HALF_W + 0.032]),
        lambda x, y: z_fn(x, y) + 0.004,
        M["roof_flash"], M["roof_flash"], M["roof_flash"],
        z_bot_fn=lambda x, y: z_fn(x, y) - 0.022,
    )


def _add_rake_drip_nx(p, M, y0, y1, z_fn):
    """Crisp dark zinc rake drip-edge flashing along the top edge of the nx gable bargeboard (X = -HALF_W)."""
    WP.add_heightfield_solid(
        p, ([-HALF_W + 0.001, -HALF_W + 0.032], [y0, y1]),
        lambda x, y: z_fn(x, y) + 0.004,
        M["roof_flash"], M["roof_flash"], M["roof_flash"],
        z_bot_fn=lambda x, y: z_fn(x, y) - 0.022,
    )


def _build_roof_gable_corner_a(p, M, wall_mat):
    """Gable corner A: eave on pz (Y=-1.50), gable wall on nx (X=-1.25) with rake overhang to X=-1.50,
    slope continues on px (reave_p), gable half-join on nz (rgable1f).
    """
    def z_top(x, y):
        return ROOF_EAVE_Z + ROOF_PITCH * (y + HALF_W)

    def z_rake_bot(x, y):
        return max(ROOF_SOFFIT_Z, z_top(x, y) - 0.16)

    # Solid vcorner_0 attic/gable-wall body (X in [-1.25, +1.50], Y in [-1.25, +1.50], Z in [0, z_top])
    WP.add_heightfield_solid(p, ([WALL_FACE, HALF_W], [WALL_FACE, HALF_W]), z_top, M["shingles"], wall_mat, M["interior_core"], z_base=0.0)
    # Front eave overhang (full X, Y in [-1.50, -1.25], Z_bot = ROOF_SOFFIT_Z)
    WP.add_heightfield_solid(p, ([-HALF_W, WALL_FACE, HALF_W], [-HALF_W, WALL_FACE]), z_top, M["shingles"], M["trim_white"], M["trim_white"], z_base=ROOF_SOFFIT_Z)
    # West sloped rake overhang (X in [-1.50, -1.248] embedded 2 mm into gable wall to eliminate coplanar backface!)
    WP.add_heightfield_solid(p, ([-HALF_W, WALL_FACE + 0.002], [WALL_FACE, HALF_W]), z_top, M["shingles"], M["trim_white"], M["trim_white"], z_bot_fn=z_rake_bot)
    _add_eave_trim_pz(p, M)
    _add_rake_drip_nx(p, M, WALL_FACE, HALF_W, z_top)


def _build_roof_gable_corner_b(p, M, wall_mat):
    """Gable corner B (mirror of A across x=y): eave on nx (X=-1.50), gable wall on pz (Y=-1.25)
    with rake overhang to Y=-1.50, slope continues on nz (reave_pf), gable half-join on px (rgable1).
    """
    def z_top(x, y):
        return ROOF_EAVE_Z + ROOF_PITCH * (x + HALF_W)

    def z_rake_bot(x, y):
        return max(ROOF_SOFFIT_Z, z_top(x, y) - 0.16)

    # Solid vcorner_0 attic/gable-wall body
    WP.add_heightfield_solid(p, ([WALL_FACE, HALF_W], [WALL_FACE, HALF_W]), z_top, M["shingles"], wall_mat, M["interior_core"], z_base=0.0)
    # West eave overhang (X in [-1.50, -1.25], full Y)
    WP.add_heightfield_solid(p, ([-HALF_W, WALL_FACE], [-HALF_W, WALL_FACE, HALF_W]), z_top, M["shingles"], M["trim_white"], M["trim_white"], z_base=ROOF_SOFFIT_Z)
    # South sloped rake overhang (X in [-1.25, +1.50], Y in [-1.50, -1.248] embedded 2 mm into gable wall)
    WP.add_heightfield_solid(p, ([WALL_FACE, HALF_W], [-HALF_W, WALL_FACE + 0.002]), z_top, M["shingles"], M["trim_white"], M["trim_white"], z_bot_fn=z_rake_bot)
    _add_eave_trim_nx(p, M)
    _add_rake_drip_pz(p, M, WALL_FACE, HALF_W, z_top)


def _build_roof_gable_peak(p, M, wall_mat):
    """Center gable-end peak wall facing pz (Y=-1.25) with rake overhang to Y=-1.50, attic oculus window,
    px=rgable1, nx=rgable1f, nz=rridge_cap_s, ny=vwall_0.
    """
    def z_top(x, y):
        return Z_RIDGE - ROOF_PITCH * abs(x)

    def z_rake_bot(x, y):
        return z_top(x, y) - 0.16

    # Solid vwall_0 gable wall & attic body (X in [-1.50, 0, +1.50], Y in [-1.25, +1.50])
    WP.add_heightfield_solid(p, ([-HALF_W, 0.0, HALF_W], [WALL_FACE, HALF_W]), z_top, M["shingles"], wall_mat, M["interior_core"], z_base=0.0)
    # South sloped rake overhang (X in [-1.50, 0, +1.50], Y in [-1.50, -1.248] embedded 2 mm into gable wall)
    WP.add_heightfield_solid(p, ([-HALF_W, 0.0, HALF_W], [-HALF_W, WALL_FACE + 0.002]), z_top, M["shingles"], M["trim_white"], M["trim_white"], z_bot_fn=z_rake_bot)
    _add_rake_drip_pz(p, M, -HALF_W, 0.0, z_top)
    _add_rake_drip_pz(p, M, 0.0, HALF_W, z_top)
    # Ridge cap running from Y = -1.50 to Y = +1.50 (matches rridge_cap_s on nz!)
    WP.add_ridge_cap_beam(p, M, (0.0, -HALF_W, Z_RIDGE), (0.0, HALF_W, Z_RIDGE))
    # Classical round attic oculus louver / window on the gable wall face at Y = WALL_FACE
    r_out, r_in = 0.42, 0.32
    zc = 1.15
    outer = K.shape("round", 0.0, zc - r_out, 2 * r_out, 2 * r_out, n=12)
    inner = K.shape("round", 0.0, zc - r_in, 2 * r_in, 2 * r_in, n=12)
    p.ring(outer, inner, WALL_FACE - 0.06, WALL_FACE + 0.02, M["trim_white"], bevel=True)
    p.prism(inner, WALL_FACE - 0.025, WALL_FACE + 0.01, K.interior_palette()["slab_dark"], bevel=False, plane="XZ")
    p.sheet(inner, WALL_FACE - 0.03, M["glass"])
    # Cross muntins inside attic oculus
    p.box((-0.02, WALL_FACE - 0.045, zc - r_in), (0.02, WALL_FACE - 0.015, zc + r_in), M["trim_white"], bevel=False)
    p.box((-r_in, WALL_FACE - 0.045, zc - 0.02), (r_in, WALL_FACE - 0.015, zc + 0.02), M["trim_white"], bevel=False)


def _build_roof_ridge(p, M, with_chimney=False):
    """Straight 3-wide roof ridge running along Y (pz=nz=rridge_cap_s, px=nx=rslope1_s, ny=vfill_i)."""
    def z_top(x, y):
        return Z_RIDGE - ROOF_PITCH * abs(x)

    WP.add_heightfield_solid(p, ([-HALF_W, 0.0, HALF_W], [-HALF_W, HALF_W]), z_top, M["shingles"], M["interior_core"], M["interior_core"], z_base=0.0)
    WP.add_ridge_cap_beam(p, M, (0.0, -HALF_W, Z_RIDGE), (0.0, HALF_W, Z_RIDGE))
    if with_chimney:
        # Photoreal brick chimney with lead cricket flashing, stone cap & clay flue pots (adapted from suburban_types.chimney)
        cx, cy = 0.45, 0.10
        p.box((cx - 0.38, cy - 0.38, 1.50), (cx + 0.38, cy + 0.38, 2.90), M["brick"], bevel=False)
        # Zinc step flashing collar around base
        p.box((cx - 0.42, cy - 0.42, 1.85), (cx + 0.42, cy + 0.42, 2.18), M["roof_flash"], bevel=False)
        # Corbelled stone crown & cap
        p.box((cx - 0.44, cy - 0.44, 2.90), (cx + 0.44, cy + 0.44, 3.00), M["trim_stone"], bevel=True)
        # Twin terracotta flue pots
        for fy in (cy - 0.16, cy + 0.16):
            p.cyl((cx, fy, 3.00), 0.095, 0.17, M["terracotta"], seg=14, r2=0.085, bevel=True)


def _build_roof_hip_ridge_end(p, M):
    """Hipped ridge end-cap: ridge enters on pz (rridge_cap_s), slopes down on nz, px, nx (rslope1_s)."""
    def z_top(x, y):
        if y <= 0.0:
            return Z_RIDGE - ROOF_PITCH * abs(x)
        return Z_RIDGE - ROOF_PITCH * max(abs(x), y)

    WP.add_heightfield_solid(p, ([-HALF_W, 0.0, HALF_W], [-HALF_W, 0.0, HALF_W]), z_top, M["shingles"], M["interior_core"], M["interior_core"], z_base=0.0)
    WP.add_ridge_cap_beam(p, M, (0.0, -HALF_W, Z_RIDGE), (0.0, 0.0, Z_RIDGE))
    WP.add_ridge_cap_beam(p, M, (0.0, 0.0, Z_RIDGE), (-1.488, 1.488, z_top(-1.488, 1.488)), half_w=0.072, h=0.048, taper_b=True, taper_len=0.20, clip_xy=1.492)
    WP.add_ridge_cap_beam(p, M, (0.0, 0.0, Z_RIDGE), (1.488, 1.488, z_top(1.488, 1.488)), half_w=0.072, h=0.048, taper_b=True, taper_len=0.20, clip_xy=1.492)


def _build_roof_hip_peak(p, M):
    """Pyramidal 4-way hip peak over vfill_i (all 4 horiz = rslope1_s) with low architectural hip-apex cap."""
    def z_top(x, y):
        return Z_RIDGE - ROOF_PITCH * max(abs(x), abs(y))

    WP.add_heightfield_solid(p, ([-HALF_W, 0.0, HALF_W], [-HALF_W, 0.0, HALF_W]), z_top, M["shingles"], M["interior_core"], M["interior_core"], z_base=0.0)
    for sx in (-1.488, 1.488):
        for sy in (-1.488, 1.488):
            WP.add_ridge_cap_beam(
                p, M, (0.0, 0.0, Z_RIDGE), (sx, sy, z_top(sx, sy)),
                half_w=0.072, h=0.048, taper_b=True, taper_len=0.20, clip_xy=1.492,
            )
    # Clean low 4-way zinc/copper hip-apex junction cap (replaces tall thin vertical pin-point finial)
    p.cyl((0.0, 0.0, Z_RIDGE - 0.025), 0.145, 0.078, M["roof_flash"], seg=8, r2=0.048, bevel=True)
    p.cyl((0.0, 0.0, Z_RIDGE + 0.053), 0.048, 0.024, M["roof_flash"], seg=8, r2=0.018, bevel=True)


def _build_roof_hip_deck(p, M):
    """Truncated flat-top gravel crown deck for wide (4+, 5+) hipped roofs (all 4 horiz = rslope1_s)."""
    p.box((-HALF_W, -HALF_W, 0.0), (HALF_W, HALF_W, Z_SLOPE1), M["roof_deck"], bevel=False)
    # Low, corner-mitered perimeter metal gravel-stop flashing (strictly inside +-1.492 m, trimmed cleanly
    # at 45-deg corners so valley/hip corners never meet in chunky vertical blocks or pin-points!)
    z0, z1 = Z_SLOPE1 - 0.004, Z_SLOPE1 + 0.026
    o_ed, i_ed, c_cut = 1.488, 1.432, 1.418
    p.box((-c_cut, -o_ed, z0), (c_cut, -i_ed, z1), M["roof_flash"], bevel=False)
    p.box((-c_cut, i_ed, z0), (c_cut, o_ed, z1), M["roof_flash"], bevel=False)
    p.box((-o_ed, -c_cut, z0), (-i_ed, c_cut, z1), M["roof_flash"], bevel=False)
    p.box((i_ed, -c_cut, z0), (o_ed, c_cut, z1), M["roof_flash"], bevel=False)
    # Four 45-deg chamfered corner miter bridges closing the perimeter curb cleanly back from (+-1.50, +-1.50)
    for sx in (-1.0, 1.0):
        for sy in (-1.0, 1.0):
            poly = [
                (sx * c_cut, sy * o_ed),
                (sx * o_ed, sy * c_cut),
                (sx * i_ed, sy * c_cut),
                (sx * c_cut, sy * i_ed),
            ]
            if sx * sy < 0:
                poly.reverse()
            WP.add_poly_prism(p, poly, z0, z1, M["roof_flash"])


def _build_roof_ridge_l(p, M):
    """L-corner ridge junction: pz=rridge_cap_s, px=rridge_cap_s, nz=rslope1_s, nx=rslope1_s, ny=vfill_i."""
    def z_top(x, y):
        if x >= 0.0 and y <= 0.0:
            return Z_RIDGE - ROOF_PITCH * min(x, -y)
        if x <= 0.0 and y <= 0.0:
            return Z_RIDGE - ROOF_PITCH * (-x)
        if x >= 0.0 and y >= 0.0:
            return Z_RIDGE - ROOF_PITCH * y
        return Z_RIDGE - ROOF_PITCH * max(-x, y)

    WP.add_heightfield_solid(p, ([-HALF_W, 0.0, HALF_W], [-HALF_W, 0.0, HALF_W]), z_top, M["shingles"], M["interior_core"], M["interior_core"], z_base=0.0)
    WP.add_ridge_cap_beam(p, M, (0.0, -HALF_W, Z_RIDGE), (0.0, 0.0, Z_RIDGE))
    WP.add_ridge_cap_beam(p, M, (0.0, 0.0, Z_RIDGE), (HALF_W, 0.0, Z_RIDGE))
    # Outer hip crease (-1.488, +1.488) and inner valley flashing (+1.488, -1.488), tapered cleanly at corner miters
    WP.add_ridge_cap_beam(p, M, (0.0, 0.0, Z_RIDGE), (-1.488, 1.488, z_top(-1.488, 1.488)), half_w=0.072, h=0.048, taper_b=True, taper_len=0.20, clip_xy=1.492)
    WP.add_ridge_cap_beam(p, M, (0.0, 0.0, Z_RIDGE), (1.488, -1.488, z_top(1.488, -1.488)), half_w=0.075, h=0.014, valley=True, taper_b=True, taper_len=0.22, clip_xy=1.492)


def _build_roof_ridge_t(p, M):
    """T-junction ridge: pz=px=nx=rridge_cap_s, nz=rslope1_s, ny=vfill_i."""
    def z_top(x, y):
        if y >= 0.0:
            return Z_RIDGE - ROOF_PITCH * y
        return Z_RIDGE - ROOF_PITCH * min(abs(x), -y)

    WP.add_heightfield_solid(p, ([-HALF_W, 0.0, HALF_W], [-HALF_W, 0.0, HALF_W]), z_top, M["shingles"], M["interior_core"], M["interior_core"], z_base=0.0)
    WP.add_ridge_cap_beam(p, M, (-HALF_W, 0.0, Z_RIDGE), (HALF_W, 0.0, Z_RIDGE))
    WP.add_ridge_cap_beam(p, M, (0.0, -HALF_W, Z_RIDGE), (0.0, 0.0, Z_RIDGE))
    for sx in (-1.488, 1.488):
        WP.add_ridge_cap_beam(p, M, (0.0, 0.0, Z_RIDGE), (sx, -1.488, z_top(sx, -1.488)), half_w=0.075, h=0.014, valley=True, taper_b=True, taper_len=0.22, clip_xy=1.492)


# ---- Complete 65-tile definition table -----------------------------------------------------------------------------

def define_tiles(P, M, src, clutter_objs):
    """Return ordered list of all 65 WFC tile specifications `(meta_dict, builder_fn_or_None)`."""
    R4 = [0, 1, 2, 3]
    R2 = [0, 1]
    R1 = [0]

    def spec(tid, sockets, *, weight=1.0, rotations=R4, tags=(), levels=None, build=None):
        meta = {
            "id": tid,
            "mesh": None if build is None else f"tiles/{tid}.glb",
            "weight": float(weight),
            "rotations": list(rotations),
            "sockets": dict(sockets),
            "tags": list(tags),
        }
        if levels is not None:
            meta["levels"] = dict(levels)
        return meta, build

    tiles = []

    # =========================================================================
    # A. AIR & INTERIOR FILL (3 tiles)
    # =========================================================================
    tiles.append(spec(
        "air",
        {"px": "-1", "nx": "-1", "pz": "-1", "nz": "-1", "py": "-1", "ny": "-1"},
        weight=2.0, rotations=R1, tags=["air"], build=None,
    ))
    tiles.append(spec(
        "fill_ground",
        {"px": "fill_s", "nx": "fill_s", "pz": "fill_s", "nz": "fill_s", "py": "vfill_i", "ny": "-1"},
        weight=1.0, rotations=R1, tags=["fill", "ground"], levels={"min": 0, "max": 0},
        build=lambda p: WP.add_fill_shell(p, M),
    ))
    tiles.append(spec(
        "fill_upper",
        {"px": "fill_s", "nx": "fill_s", "pz": "fill_s", "nz": "fill_s", "py": "vfill_i", "ny": "vfill_i"},
        weight=1.0, rotations=R1, tags=["fill", "upper"], levels={"min": 1},
        build=lambda p: WP.add_fill_shell(p, M),
    ))

    # =========================================================================
    # B. GROUND-FLOOR FACADES & CORNERS & WINGS (13 tiles)
    # =========================================================================
    gnd_wall_socks = {"px": "w_base", "nx": "w_basef", "pz": "-1", "nz": "fill_s", "py": "vwall_0", "ny": "-1"}

    def _gnd_plain(p):
        # Clean dressed limestone ashlar wall (zero protruding double-scale slabs stopping short of borders!)
        WP.add_wall_backing(p, M, M["base_masonry"], has_center_cutout=False)
        # Subtle recessed architectural blind-panel tablet strictly centered inside [-0.72, +0.72]
        p.box((-0.72, WALL_FACE - 0.02, 0.72), (0.72, WALL_FACE + 0.02, 2.52), M["trim_stone"], bevel=True)
        p.box((-0.60, WALL_FACE - 0.025, 0.84), (0.60, WALL_FACE + 0.01, 2.40), M["base_masonry"], bevel=False)
        WP.add_wall_courses(p, M, "w_base")

    tiles.append(spec(
        "ground_plain", gnd_wall_socks, weight=0.9, tags=["ground", "wall", "plain"], levels={"min": 0, "max": 0},
        build=_gnd_plain,
    ))

    tiles.append(spec(
        "ground_window_paired", gnd_wall_socks, weight=1.1, tags=["ground", "wall", "window"], levels={"min": 0, "max": 0},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["base_masonry"], profile_key="w_base",
            src_fn=src["school"]["ground"], src_label="School Ground",
            family_remap="base_masonry", drop_bottom_band_z=0.14,
        ),
    ))

    tiles.append(spec(
        "ground_window_arch", gnd_wall_socks, weight=1.4, tags=["ground", "wall", "window"], levels={"min": 0, "max": 0},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["base_masonry"], profile_key="w_base",
            src_fn=src["brownstone"]["ground"], src_label="Brownstone Ground",
            family_remap="base_masonry", drop_bottom_band_z=0.12,
        ),
    ))

    tiles.append(spec(
        "ground_storefront_shop", gnd_wall_socks, weight=1.2, tags=["ground", "wall", "storefront"], levels={"min": 0, "max": 0},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["base_masonry"], profile_key="w_base",
            src_fn=src["bakery"]["ground"], src_label="Bakery Ground",
            family_remap="base_masonry", sx=2.76, sy_front=0.92,
            drop_bottom_band_z=0.14,
            extra_remap={"Bakery Pink": M["base_masonry"], "Trim White": M["awning_cream"], "Cupcake Wrapper": M["awning_red"]},
        ),
    ))

    tiles.append(spec(
        "ground_storefront_cafe", gnd_wall_socks, weight=0.9, tags=["ground", "wall", "storefront"], levels={"min": 0, "max": 0},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["base_masonry"], profile_key="w_base",
            src_fn=src["diner"]["ground"], src_label="Diner Ground",
            family_remap="base_masonry", sx=2.80, sy_front=1.10,
            drop_bottom_band_z=0.18,
            extra_remap={"Diner Teal": M["base_masonry"], "Signal Red": M["awning_red"]},
        ),
    ))

    tiles.append(spec(
        "ground_entrance_stoop", gnd_wall_socks, weight=0.7, tags=["ground", "wall", "entrance"], levels={"min": 0, "max": 0},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["base_masonry"], profile_key="w_base",
            src_fn=src["brownstone"]["entrance"], src_label="Brownstone Entrance",
            family_remap="base_masonry", sx=2.84, sy_front=0.65,
            clip_z_min=0.005, drop_bottom_band_z=0.12, skip_bottom_range=(-0.72, 0.72),
        ),
    ))

    tiles.append(spec(
        "ground_entrance_civic", gnd_wall_socks, weight=0.7, tags=["ground", "wall", "entrance"], levels={"min": 0, "max": 0},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["base_masonry"], profile_key="w_base",
            src_fn=src["town_hall"]["entrance"], src_label="Town Hall Entrance",
            family_remap="base_masonry", sx=2.84, sy_front=0.64,
            clip_z_min=0.005, drop_bottom_band_z=0.12, skip_bottom_range=(-1.12, 1.12),
            extra_remap={"Marble White": M["base_masonry"]},
        ),
    ))

    tiles.append(spec(
        "ground_garage_sectional", gnd_wall_socks, weight=0.6, tags=["ground", "wall", "garage"], levels={"min": 0, "max": 0},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["base_masonry"], profile_key="w_base",
            src_fn=src["ranch"]["garage"], src_label="Ranch House Garage",
            family_remap="base_masonry", sx=2.84, sy_front=1.0,
            clip_z_min=0.005, drop_bottom_band_z=0.35, skip_bottom_range=(-1.28, 1.28),
        ),
    ))

    tiles.append(spec(
        "ground_garage_carriage", gnd_wall_socks, weight=0.6, tags=["ground", "wall", "garage"], levels={"min": 0, "max": 0},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["base_masonry"], profile_key="w_base",
            src_fn=src["craftsman"]["garage"], src_label="Craftsman Garage",
            family_remap="base_masonry", sx=2.84, sy_front=1.0,
            clip_z_min=0.005, drop_bottom_band_z=0.22, skip_bottom_range=(-1.28, 1.28),
        ),
    ))

    def _gnd_corner_outer(p):
        WP.add_outer_corner_shell(p, M, M["base_masonry"])
        WP.add_outer_corner_courses(p, M, "w_base")
        WP.add_corner_quoins(p, M, z0=0.44, z1=3.00, n=7, mat_key="trim_stone")

    tiles.append(spec(
        "ground_corner_outer",
        {"px": "w_base", "nx": "-1", "pz": "-1", "nz": "w_basef", "py": "vcorner_0", "ny": "-1"},
        weight=1.0, tags=["ground", "corner", "outer_corner"], levels={"min": 0, "max": 0},
        build=_gnd_corner_outer,
    ))

    def _gnd_corner_inner(p):
        WP.add_inner_corner_shell(p, M, M["base_masonry"])
        WP.add_inner_corner_courses(p, M, "w_base")
        WP.add_inner_corner_trim(p, M, z0=0.42, z1=3.02, mat_key="trim_stone")

    tiles.append(spec(
        "ground_corner_inner",
        {"px": "fill_s", "nx": "w_basef", "pz": "w_base", "nz": "fill_s", "py": "vicorner_0", "ny": "-1"},
        weight=1.0, tags=["ground", "corner", "inner_corner"], levels={"min": 0, "max": 0},
        build=_gnd_corner_inner,
    ))

    def _gnd_wall_end(p):
        WP.add_wing_end_shell(p, M, M["base_masonry"])
        WP.add_wing_end_courses(p, M, "w_base")
        WP.add_corner_quoins(p, M, z0=0.44, z1=3.00, n=7, mat_key="trim_stone")
        # Mirror quoins on right front corner (+1.25, -1.25)
        step = (3.00 - 0.44) / 7
        for i in range(7):
            zb = 0.44 + i * step + 0.015
            zt = 0.44 + (i + 1) * step - 0.015
            lx = 0.36 if i % 2 == 0 else 0.22
            ly = 0.22 if i % 2 == 0 else 0.36
            p.box((-WALL_FACE - lx, WALL_FACE - 0.035, zb), (-WALL_FACE + 0.035, WALL_FACE + 0.02, zt), M["trim_stone"], bevel=True)
            p.box((-WALL_FACE - 0.02, WALL_FACE + 0.02, zb), (-WALL_FACE + 0.035, WALL_FACE + ly, zt), M["trim_stone"], bevel=True)
        _add_side_window_relief(p, M, "pz", 0.0, 0.92, 0.92, 1.50, frame_m=M["trim_white"], sill_m=M["trim_stone"])
        _add_side_window_relief(p, M, "nx", 0.35, 0.92, 0.86, 1.50, frame_m=M["trim_white"], sill_m=M["trim_stone"])
        _add_side_window_relief(p, M, "px", 0.35, 0.92, 0.86, 1.50, frame_m=M["trim_white"], sill_m=M["trim_stone"])

    tiles.append(spec(
        "ground_wall_end",
        {"px": "-1", "nx": "-1", "pz": "-1", "nz": "wing_base_s", "py": "vwing_e_0", "ny": "-1"},
        weight=0.7, tags=["ground", "wall_end", "wing"], levels={"min": 0, "max": 0},
        build=_gnd_wall_end,
    ))

    def _gnd_wall_narrow(p):
        WP.add_wing_mid_shell(p, M, M["base_masonry"])
        WP.add_wing_mid_courses(p, M, "w_base")
        _add_side_window_relief(p, M, "nx", 0.0, 0.92, 1.00, 1.50, frame_m=M["trim_white"], sill_m=M["trim_stone"])
        _add_side_window_relief(p, M, "px", 0.0, 0.92, 1.00, 1.50, frame_m=M["trim_white"], sill_m=M["trim_stone"])

    tiles.append(spec(
        "ground_wall_narrow",
        {"px": "-1", "nx": "-1", "pz": "wing_base_s", "nz": "wing_base_s", "py": "vwing_m_0", "ny": "-1"},
        weight=0.7, rotations=R2, tags=["ground", "wing"], levels={"min": 0, "max": 0},
        build=_gnd_wall_narrow,
    ))

    def _gnd_wing_junc(p):
        WP.add_wing_junc_shell(p, M, M["base_masonry"])
        WP.add_wing_junc_courses(p, M, "w_base")
        WP.add_inner_corner_trim(p, M, z0=0.42, z1=3.02, mat_key="trim_stone")
        p.box((-WALL_FACE - 0.02, WALL_FACE - 0.03, 0.42), (-WALL_FACE + 0.03, WALL_FACE + 0.02, 3.02), M["trim_stone"], bevel=False)

    tiles.append(spec(
        "ground_wing_junction",
        {"px": "w_base", "nx": "w_basef", "pz": "wing_base_s", "nz": "fill_s", "py": "vwjunc_0", "ny": "-1"},
        weight=0.6, tags=["ground", "wing", "junction"], levels={"min": 0, "max": 0},
        build=_gnd_wing_junc,
    ))

    # =========================================================================
    # C. UPPER-FLOOR FACADES — HISTORIC BRICK FAMILY (12 tiles)
    # =========================================================================
    brick_socks = {"px": "w_brick", "nx": "w_brickf", "pz": "-1", "nz": "fill_s", "py": "vwall_0", "ny": "vwall_0"}

    def _upper_brick_plain(p):
        WP.add_wall_backing(p, M, M["brick"], has_center_cutout=False)
        WP.add_wall_courses(p, M, "w_brick")
        # Subtle recessed blind-arch brickwork panel for architectural realism
        p.box((-0.68, WALL_FACE - 0.02, 0.55), (0.68, WALL_FACE + 0.02, 2.55), M["brick"], bevel=True)
        p.box((-0.74, WALL_FACE - 0.045, 0.46), (0.74, WALL_FACE + 0.02, 0.55), M["trim_stone"], bevel=True)

    tiles.append(spec(
        "upper_brick_plain", brick_socks, weight=0.6, tags=["upper", "wall", "brick", "plain"], levels={"min": 1},
        build=_upper_brick_plain,
    ))

    tiles.append(spec(
        "upper_brick_window_a", brick_socks, weight=1.5, tags=["upper", "wall", "brick", "window"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["brick"], profile_key="w_brick",
            src_fn=src["brownstone"]["wall"], src_label="Brownstone Wall",
            family_remap="brick", sy_front=1.15,
        ),
    ))

    tiles.append(spec(
        "upper_brick_window_shutter", brick_socks, weight=1.2, tags=["upper", "wall", "brick", "window"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["brick"], profile_key="w_brick",
            src_fn=src["bakery"]["wall"], src_label="Bakery Wall",
            family_remap="brick", sy_front=1.15,
        ),
    ))

    tiles.append(spec(
        "upper_brick_window_paired", brick_socks, weight=1.2, tags=["upper", "wall", "brick", "window"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["brick"], profile_key="w_brick",
            src_fn=src["school"]["wall_alt"], src_label="School Wall Alt",
            family_remap="brick", sy_front=1.15,
        ),
    ))

    tiles.append(spec(
        "upper_brick_window_arch", brick_socks, weight=1.1, tags=["upper", "wall", "brick", "window"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["brick"], profile_key="w_brick",
            src_fn=src["fire_station"]["wall"], src_label="Fire Station Wall",
            family_remap="brick", sy_front=1.12,
        ),
    ))

    tiles.append(spec(
        "upper_brick_fire_escape", brick_socks, weight=0.7, tags=["upper", "wall", "brick", "fire_escape"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["brick"], profile_key="w_brick",
            src_fn=src["apartments"]["feature"], src_label="Apartments Fire Escape",
            family_remap="brick", sy_front=0.90,
        ),
    ))

    tiles.append(spec(
        "upper_brick_balcony_juliet", brick_socks, weight=0.9, tags=["upper", "wall", "brick", "balcony"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["brick"], profile_key="w_brick",
            src_fn=src["brownstone"]["feature"], src_label="Brownstone Feature",
            family_remap="brick", sy_front=1.15,
        ),
    ))

    tiles.append(spec(
        "upper_brick_balcony_terrace", brick_socks, weight=0.8, tags=["upper", "wall", "brick", "balcony"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["brick"], profile_key="w_brick",
            src_fn=src["apartments"]["wall"], src_label="Apartments Wall",
            family_remap="brick", sy_front=1.02,
        ),
    ))

    tiles.append(spec(
        "upper_brick_bay", brick_socks, weight=0.8, tags=["upper", "wall", "brick", "bay"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["brick"], profile_key="w_brick",
            src_fn=src["brownstone"]["wall_alt"], src_label="Brownstone Wall Alt",
            family_remap="brick", sy_front=0.92, z0_out=0.05, sz=CELL_H - 0.10,
            clip_z_min=0.04, clip_z_max=CELL_H - 0.04,
        ),
    ))

    def _upper_brick_corner_outer(p):
        WP.add_outer_corner_shell(p, M, M["brick"])
        WP.add_outer_corner_courses(p, M, "w_brick")
        WP.add_corner_quoins(p, M, z0=0.14, z1=3.14, n=8, mat_key="trim_stone")

    tiles.append(spec(
        "upper_brick_corner_outer",
        {"px": "w_brick", "nx": "-1", "pz": "-1", "nz": "w_brickf", "py": "vcorner_0", "ny": "vcorner_0"},
        weight=1.0, tags=["upper", "corner", "outer_corner", "brick"], levels={"min": 1},
        build=_upper_brick_corner_outer,
    ))

    def _upper_brick_corner_inner(p):
        WP.add_inner_corner_shell(p, M, M["brick"])
        WP.add_inner_corner_courses(p, M, "w_brick")
        WP.add_inner_corner_trim(p, M, z0=0.12, z1=3.16, mat_key="trim_stone")

    tiles.append(spec(
        "upper_brick_corner_inner",
        {"px": "fill_s", "nx": "w_brickf", "pz": "w_brick", "nz": "fill_s", "py": "vicorner_0", "ny": "vicorner_0"},
        weight=1.0, tags=["upper", "corner", "inner_corner", "brick"], levels={"min": 1},
        build=_upper_brick_corner_inner,
    ))

    def _upper_brick_wall_end(p):
        WP.add_wing_end_shell(p, M, M["brick"])
        WP.add_wing_end_courses(p, M, "w_brick")
        WP.add_corner_quoins(p, M, z0=0.14, z1=3.14, n=8, mat_key="trim_stone")
        step = (3.14 - 0.14) / 8
        for i in range(8):
            zb = 0.14 + i * step + 0.015
            zt = 0.14 + (i + 1) * step - 0.015
            lx = 0.36 if i % 2 == 0 else 0.22
            ly = 0.22 if i % 2 == 0 else 0.36
            p.box((-WALL_FACE - lx, WALL_FACE - 0.035, zb), (-WALL_FACE + 0.035, WALL_FACE + 0.02, zt), M["trim_stone"], bevel=True)
            p.box((-WALL_FACE - 0.02, WALL_FACE + 0.02, zb), (-WALL_FACE + 0.035, WALL_FACE + ly, zt), M["trim_stone"], bevel=True)
        _add_side_window_relief(p, M, "pz", 0.0, 0.85, 0.92, 1.56, frame_m=M["trim_white"], sill_m=M["trim_stone"])
        _add_side_window_relief(p, M, "nx", 0.35, 0.85, 0.86, 1.56, frame_m=M["trim_white"], sill_m=M["trim_stone"])
        _add_side_window_relief(p, M, "px", 0.35, 0.85, 0.86, 1.56, frame_m=M["trim_white"], sill_m=M["trim_stone"])

    tiles.append(spec(
        "upper_brick_wall_end",
        {"px": "-1", "nx": "-1", "pz": "-1", "nz": "wing_brick_s", "py": "vwing_e_0", "ny": "vwing_e_0"},
        weight=0.7, tags=["upper", "wall_end", "wing", "brick"], levels={"min": 1},
        build=_upper_brick_wall_end,
    ))

    def _upper_brick_wall_narrow(p):
        WP.add_wing_mid_shell(p, M, M["brick"])
        WP.add_wing_mid_courses(p, M, "w_brick")
        _add_side_window_relief(p, M, "nx", 0.0, 0.85, 1.00, 1.56, frame_m=M["trim_white"], sill_m=M["trim_stone"])
        _add_side_window_relief(p, M, "px", 0.0, 0.85, 1.00, 1.56, frame_m=M["trim_white"], sill_m=M["trim_stone"])

    tiles.append(spec(
        "upper_brick_wall_narrow",
        {"px": "-1", "nx": "-1", "pz": "wing_brick_s", "nz": "wing_brick_s", "py": "vwing_m_0", "ny": "vwing_m_0"},
        weight=0.7, rotations=R2, tags=["upper", "wing", "brick"], levels={"min": 1},
        build=_upper_brick_wall_narrow,
    ))

    def _upper_brick_wing_junc(p):
        WP.add_wing_junc_shell(p, M, M["brick"])
        WP.add_wing_junc_courses(p, M, "w_brick")
        WP.add_inner_corner_trim(p, M, z0=0.12, z1=3.16, mat_key="trim_stone")
        p.box((-WALL_FACE - 0.02, WALL_FACE - 0.03, 0.12), (-WALL_FACE + 0.03, WALL_FACE + 0.02, 3.16), M["trim_stone"], bevel=False)

    tiles.append(spec(
        "upper_brick_wing_junction",
        {"px": "w_brick", "nx": "w_brickf", "pz": "wing_brick_s", "nz": "fill_s", "py": "vwjunc_0", "ny": "vwjunc_0"},
        weight=0.6, tags=["upper", "wing", "junction", "brick"], levels={"min": 1},
        build=_upper_brick_wing_junc,
    ))

    # =========================================================================
    # D. UPPER-FLOOR FACADES — CIVIC LIMESTONE & RESIDENTIAL SIDING (8 tiles)
    # =========================================================================
    stone_socks = {"px": "w_stone", "nx": "w_stonef", "pz": "-1", "nz": "fill_s", "py": "vwall_0", "ny": "vwall_0"}

    tiles.append(spec(
        "upper_stone_arch", stone_socks, weight=1.3, tags=["upper", "wall", "stone", "window"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["limestone"], profile_key="w_stone",
            src_fn=src["library"]["wall"], src_label="Library Wall",
            family_remap="limestone", sx=2.84, sy_front=1.15,
            clip_z_min=0.14, clip_z_max=3.04, drop_edge_pilasters=True,
        ),
    ))

    tiles.append(spec(
        "upper_stone_palladian", stone_socks, weight=0.9, tags=["upper", "wall", "stone", "balcony"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["limestone"], profile_key="w_stone",
            src_fn=src["library"]["feature"], src_label="Library Feature",
            family_remap="limestone", sx=2.84, sy_front=1.15,
            clip_z_min=0.14, clip_z_max=3.04, drop_edge_pilasters=True,
        ),
    ))

    def _upper_stone_plain(p):
        WP.add_wall_backing(p, M, M["limestone"], has_center_cutout=False)
        WP.add_wall_courses(p, M, "w_stone")
        p.box((-0.66, WALL_FACE - 0.02, 0.62), (0.66, WALL_FACE + 0.02, 2.54), M["trim_stone"], bevel=True)
        p.box((-0.54, WALL_FACE - 0.025, 0.74), (0.54, WALL_FACE + 0.01, 2.42), M["limestone"], bevel=False)

    tiles.append(spec(
        "upper_stone_plain", stone_socks, weight=0.7, tags=["upper", "wall", "stone", "plain"], levels={"min": 1},
        build=_upper_stone_plain,
    ))

    def _upper_stone_corner_outer(p):
        WP.add_outer_corner_shell(p, M, M["limestone"])
        WP.add_outer_corner_courses(p, M, "w_stone")
        WP.add_corner_pilasters(p, M, z0=0.14, z1=3.04, w=0.22, mat_key="trim_stone")

    tiles.append(spec(
        "upper_stone_corner_outer",
        {"px": "w_stone", "nx": "-1", "pz": "-1", "nz": "w_stonef", "py": "vcorner_0", "ny": "vcorner_0"},
        weight=1.0, tags=["upper", "corner", "outer_corner", "stone"], levels={"min": 1},
        build=_upper_stone_corner_outer,
    ))

    def _upper_stone_corner_inner(p):
        WP.add_inner_corner_shell(p, M, M["limestone"])
        WP.add_inner_corner_courses(p, M, "w_stone")
        WP.add_inner_corner_trim(p, M, z0=0.14, z1=3.04, mat_key="trim_stone")

    tiles.append(spec(
        "upper_stone_corner_inner",
        {"px": "fill_s", "nx": "w_stonef", "pz": "w_stone", "nz": "fill_s", "py": "vicorner_0", "ny": "vicorner_0"},
        weight=1.0, tags=["upper", "corner", "inner_corner", "stone"], levels={"min": 1},
        build=_upper_stone_corner_inner,
    ))

    siding_socks = {"px": "w_siding", "nx": "w_sidingf", "pz": "-1", "nz": "fill_s", "py": "vwall_0", "ny": "vwall_0"}

    tiles.append(spec(
        "upper_siding_window", siding_socks, weight=1.3, tags=["upper", "wall", "siding", "window"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["clapboard"], profile_key="w_siding",
            src_fn=src["colonial"]["wall"], src_label="Colonial Wall",
            family_remap="clapboard", sy_front=1.15,
            clip_z_min=0.10, clip_z_max=3.06,
        ),
    ))

    tiles.append(spec(
        "upper_siding_ganged", siding_socks, weight=1.0, tags=["upper", "wall", "siding", "window"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["clapboard"], profile_key="w_siding",
            src_fn=src["farmhouse"]["wall_alt"], src_label="Farmhouse Wall Alt",
            family_remap="clapboard", sy_front=1.15,
            clip_z_min=0.10, clip_z_max=3.06, drop_clapboard_laps=True,
        ),
    ))

    tiles.append(spec(
        "upper_siding_bay", siding_socks, weight=0.8, tags=["upper", "wall", "siding", "window"], levels={"min": 1},
        build=lambda p: _build_facade_tile(
            p, M, wall_mat=M["clapboard"], profile_key="w_siding",
            src_fn=src["colonial"]["feature"], src_label="Colonial Feature Window",
            family_remap="clapboard", sy_front=1.12,
            clip_z_min=0.10, clip_z_max=3.06,
        ),
    ))

    def _upper_siding_corner_outer(p):
        WP.add_outer_corner_shell(p, M, M["clapboard"])
        WP.add_outer_corner_courses(p, M, "w_siding")
        WP.add_corner_boards(p, M, z0=0.10, z1=3.06, w=0.14, mat_key="trim_white")

    tiles.append(spec(
        "upper_siding_corner_outer",
        {"px": "w_siding", "nx": "-1", "pz": "-1", "nz": "w_sidingf", "py": "vcorner_0", "ny": "vcorner_0"},
        weight=1.0, tags=["upper", "corner", "outer_corner", "siding"], levels={"min": 1},
        build=_upper_siding_corner_outer,
    ))

    def _upper_siding_corner_inner(p):
        WP.add_inner_corner_shell(p, M, M["clapboard"])
        WP.add_inner_corner_courses(p, M, "w_siding")
        WP.add_inner_corner_trim(p, M, z0=0.10, z1=3.06, mat_key="trim_white")

    tiles.append(spec(
        "upper_siding_corner_inner",
        {"px": "fill_s", "nx": "w_sidingf", "pz": "w_siding", "nz": "fill_s", "py": "vicorner_0", "ny": "vicorner_0"},
        weight=1.0, tags=["upper", "corner", "inner_corner", "siding"], levels={"min": 1},
        build=_upper_siding_corner_inner,
    ))

    # =========================================================================
    # E. TRANSITIONS — CORNICE BANDS & SETBACK LEDGES (6 tiles)
    # =========================================================================
    def _trans_cornice_wall(p):
        _build_facade_tile(
            p, M, wall_mat=M["brick"], profile_key="w_cornice",
            src_fn=src["brownstone"]["attic"], src_label="Brownstone Attic",
            family_remap="brick", sy_front=1.15,
            clip_z_min=0.12, clip_z_max=2.72,
        )
        WP.add_cornice_brackets(p, M, x0=-1.30, x1=1.30, n=4)

    tiles.append(spec(
        "trans_cornice_wall",
        {"px": "w_cornice", "nx": "w_cornicef", "pz": "-1", "nz": "fill_s", "py": "vwall_0", "ny": "vwall_0"},
        weight=0.8, tags=["transition", "cornice", "upper"], levels={"min": 1},
        build=_trans_cornice_wall,
    ))

    def _trans_cornice_corner(p):
        WP.add_outer_corner_shell(p, M, M["brick"])
        WP.add_outer_corner_courses(p, M, "w_cornice")
        WP.add_corner_quoins(p, M, z0=0.14, z1=2.70, n=6, mat_key="trim_stone")
        # Brackets along front (-Y) and left (-X)
        for x in (-0.75, 0.05, 0.85):
            p.box((x - 0.055, WALL_FACE - 0.15, 2.58), (x + 0.055, WALL_FACE + 0.01, 2.88), M["trim_stone"], bevel=True)
        for y in (-0.75, 0.05, 0.85):
            p.box((WALL_FACE - 0.15, y - 0.055, 2.58), (WALL_FACE + 0.01, y + 0.055, 2.88), M["trim_stone"], bevel=True)

    tiles.append(spec(
        "trans_cornice_corner",
        {"px": "w_cornice", "nx": "-1", "pz": "-1", "nz": "w_cornicef", "py": "vcorner_0", "ny": "vcorner_0"},
        weight=0.8, tags=["transition", "cornice", "corner", "upper"], levels={"min": 1},
        build=_trans_cornice_corner,
    ))

    def _trans_cornice_icorner(p):
        WP.add_inner_corner_shell(p, M, M["brick"])
        WP.add_inner_corner_courses(p, M, "w_cornice")
        WP.add_inner_corner_trim(p, M, z0=0.12, z1=2.72, mat_key="trim_stone")

    tiles.append(spec(
        "trans_cornice_icorner",
        {"px": "fill_s", "nx": "w_cornicef", "pz": "w_cornice", "nz": "fill_s", "py": "vicorner_0", "ny": "vicorner_0"},
        weight=0.8, tags=["transition", "cornice", "corner", "upper"], levels={"min": 1},
        build=_trans_cornice_icorner,
    ))

    def _trans_setback_wall(p):
        # Continuous flat terrace deck across full [-1.5, +1.5]^2 at Z in [0.00, 0.20] (matches ny=vfill_i & pz=rflat_s!)
        p.box((-HALF_W, -HALF_W, 0.0), (HALF_W, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        # Upper brick setback wall standing on top of the deck (Z in [0.20, 3.20])
        WP.add_wall_backing(p, M, M["brick"], z0=ROOF_DECK_H, z1=CELL_H, has_center_cutout=True)
        WP.copy_module_facade(
            p, src["brownstone"]["wall"], "Brownstone Setback Wall",
            mat_remap=_remap_for_family(M, "brick"),
            sx=2.84, sy_front=1.12, sy_back=2.15,
            z0_out=ROOF_DECK_H, sz=CELL_H - ROOF_DECK_H,
            clip_x=WALL_PIER_X, clip_y_min=-HALF_W + 0.005, clip_y_max=WP.WALL_CORE_Y - 0.005,
            clip_z_min=ROOF_DECK_H + 0.04, clip_z_max=CELL_H - 0.03,
            drop_aprons=True, drop_bottom_band_z=0.05,
        )
        WP.add_wall_courses(p, M, "w_setback")

    tiles.append(spec(
        "trans_setback_wall",
        {"px": "w_setback", "nx": "w_setbackf", "pz": "rflat_s", "nz": "fill_s", "py": "vwall_0", "ny": "vfill_i"},
        weight=0.6, tags=["transition", "setback", "upper"], levels={"min": 2},
        build=_trans_setback_wall,
    ))

    def _trans_setback_corner(p):
        # Full [-1.5, +1.5]^2 terrace deck at Z in [0.00, 0.20] (matches ny=vfill_i, pz=rflat_s, nx=rflat_s!)
        p.box((-HALF_W, -HALF_W, 0.0), (HALF_W, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        WP.add_outer_corner_shell(p, M, M["brick"], z0=ROOF_DECK_H, z1=CELL_H)
        WP.add_outer_corner_courses(p, M, "w_setback")
        WP.add_corner_quoins(p, M, z0=0.38, z1=3.14, n=7, mat_key="trim_stone")

    tiles.append(spec(
        "trans_setback_corner",
        {"px": "w_setback", "nx": "rflat_s", "pz": "rflat_s", "nz": "w_setbackf", "py": "vcorner_0", "ny": "vfill_i"},
        weight=0.6, tags=["transition", "setback", "corner", "upper"], levels={"min": 2},
        build=_trans_setback_corner,
    ))

    def _trans_setback_icorner(p):
        # Full [-1.5, +1.5]^2 deck base at Z in [0.00, 0.20] (matches ny=vfill_i!)
        p.box((-HALF_W, -HALF_W, 0.0), (HALF_W, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        WP.add_inner_corner_shell(p, M, M["brick"], z0=ROOF_DECK_H, z1=CELL_H)
        WP.add_inner_corner_courses(p, M, "w_setback")
        WP.add_inner_corner_trim(p, M, z0=0.36, z1=3.16, mat_key="trim_stone")

    tiles.append(spec(
        "trans_setback_icorner",
        {"px": "fill_s", "nx": "w_setbackf", "pz": "w_setback", "nz": "fill_s", "py": "vicorner_0", "ny": "vfill_i"},
        weight=0.5, tags=["transition", "setback", "corner", "upper"], levels={"min": 2},
        build=_trans_setback_icorner,
    ))

    # =========================================================================
    # F1. FLAT ROOF PIECES WITH PARAPET (10 tiles)
    # =========================================================================
    def _roof_flat_edge(p):
        p.box((-HALF_W, WALL_FACE + PARAPET_THICK, 0.0), (HALF_W, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        WP.add_flat_roof_parapet_run_pz(p, M)

    tiles.append(spec(
        "roof_flat_edge",
        {"px": "rflat_p", "nx": "rflat_pf", "pz": "-1", "nz": "rflat_s", "py": "-1", "ny": "vwall_0"},
        weight=1.2, tags=["roof", "flat_roof"], levels={"min": 1},
        build=_roof_flat_edge,
    ))

    def _roof_flat_corner(p):
        p.box((WALL_FACE + PARAPET_THICK, WALL_FACE + PARAPET_THICK, 0.0), (HALF_W, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        # Mitered cornice lip covering full slab edge up to ROOF_DECK_H
        p.box((WALL_FACE - 0.15, WALL_FACE - 0.15, BAND_Z_EPS), (HALF_W, WALL_FACE + 0.02, ROOF_DECK_H), M["trim_stone"], bevel=False)
        p.box((WALL_FACE - 0.15, WALL_FACE + 0.02, BAND_Z_EPS), (WALL_FACE + 0.02, HALF_W, ROOF_DECK_H), M["trim_stone"], bevel=False)
        # Mitered brick parapet from Z=0.0 up to PARAPET_TOP_Z (no exposed gravel on outer wall face!)
        p.box((WALL_FACE, WALL_FACE, 0.0), (HALF_W, WALL_FACE + PARAPET_THICK, PARAPET_TOP_Z), M["brick"], bevel=False)
        p.box((WALL_FACE, WALL_FACE + PARAPET_THICK, 0.0), (WALL_FACE + PARAPET_THICK, HALF_W, PARAPET_TOP_Z), M["brick"], bevel=False)
        # Mitered stone coping
        p.box((WALL_FACE - 0.08, WALL_FACE - 0.08, PARAPET_TOP_Z), (HALF_W, WALL_FACE + PARAPET_THICK + 0.04, COPING_TOP_Z), M["trim_stone"], bevel=False)
        p.box((WALL_FACE - 0.08, WALL_FACE + PARAPET_THICK + 0.04, PARAPET_TOP_Z), (WALL_FACE + PARAPET_THICK + 0.04, HALF_W, COPING_TOP_Z), M["trim_stone"], bevel=False)

    tiles.append(spec(
        "roof_flat_corner",
        {"px": "rflat_p", "nx": "-1", "pz": "-1", "nz": "rflat_pf", "py": "-1", "ny": "vcorner_0"},
        weight=1.2, tags=["roof", "flat_roof", "corner"], levels={"min": 1},
        build=_roof_flat_corner,
    ))

    def _roof_flat_icorner(p):
        # Deck strictly inboard of brick parapet so gravel is NEVER exposed on outer notch wall faces!
        p.box((WALL_FACE + PARAPET_THICK, -HALF_W, 0.0), (HALF_W, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        p.box((-HALF_W, WALL_FACE + PARAPET_THICK, 0.0), (WALL_FACE + PARAPET_THICK, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        # Concave cornice lip up to ROOF_DECK_H
        p.box((WALL_FACE - 0.15, -HALF_W, BAND_Z_EPS), (WALL_FACE + 0.02, WALL_FACE + 0.02, ROOF_DECK_H), M["trim_stone"], bevel=False)
        p.box((-HALF_W, WALL_FACE - 0.15, BAND_Z_EPS), (WALL_FACE - 0.15, WALL_FACE + 0.02, ROOF_DECK_H), M["trim_stone"], bevel=False)
        # Concave brick parapet from Z=0.0 up to PARAPET_TOP_Z
        p.box((WALL_FACE, -HALF_W, 0.0), (WALL_FACE + PARAPET_THICK, WALL_FACE + PARAPET_THICK, PARAPET_TOP_Z), M["brick"], bevel=False)
        p.box((-HALF_W, WALL_FACE, 0.0), (WALL_FACE, WALL_FACE + PARAPET_THICK, PARAPET_TOP_Z), M["brick"], bevel=False)
        # Concave stone coping
        p.box((WALL_FACE - 0.08, -HALF_W, PARAPET_TOP_Z), (WALL_FACE + PARAPET_THICK + 0.04, WALL_FACE + PARAPET_THICK + 0.04, COPING_TOP_Z), M["trim_stone"], bevel=False)
        p.box((-HALF_W, WALL_FACE - 0.08, PARAPET_TOP_Z), (WALL_FACE - 0.08, WALL_FACE + PARAPET_THICK + 0.04, COPING_TOP_Z), M["trim_stone"], bevel=False)

    tiles.append(spec(
        "roof_flat_icorner",
        {"px": "rflat_s", "nx": "rflat_pf", "pz": "rflat_p", "nz": "rflat_s", "py": "-1", "ny": "vicorner_0"},
        weight=1.0, tags=["roof", "flat_roof", "corner"], levels={"min": 1},
        build=_roof_flat_icorner,
    ))

    tiles.append(spec(
        "roof_flat_center",
        {"px": "rflat_s", "nx": "rflat_s", "pz": "rflat_s", "nz": "rflat_s", "py": "-1", "ny": "vfill_i"},
        weight=1.5, rotations=R1, tags=["roof", "flat_roof"], levels={"min": 1},
        build=lambda p: p.box((-HALF_W, -HALF_W, 0.0), (HALF_W, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False),
    ))

    def _roof_flat_hvac(p):
        p.box((-HALF_W, -HALF_W, 0.0), (HALF_W, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        # Copy real commercial HVAC condensing unit from city_street.build_clutter!
        ac_ob = clutter_objs.get("Clutter AC")
        if ac_ob is not None:
            WP.copy_object_mesh(p, ac_ob, scale=(1.15, 1.15, 1.15), offset=(0.0, 0.0, ROOF_DECK_H))
        else:
            p.box((-0.6, -0.45, ROOF_DECK_H), (0.6, 0.45, ROOF_DECK_H + 0.78), M["roof_flash"], bevel=True)

    tiles.append(spec(
        "roof_flat_center_hvac",
        {"px": "rflat_s", "nx": "rflat_s", "pz": "rflat_s", "nz": "rflat_s", "py": "-1", "ny": "vfill_i"},
        weight=0.5, rotations=R4, tags=["roof", "flat_roof", "mechanical"], levels={"min": 1},
        build=_roof_flat_hvac,
    ))

    def _roof_flat_skylight(p):
        p.box((-HALF_W, -HALF_W, 0.0), (HALF_W, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        # Raised flashed curb + pitched glazed skylight with dark interior well
        p.box((-0.90, -0.70, ROOF_DECK_H), (0.90, 0.70, ROOF_DECK_H + 0.24), M["roof_flash"], bevel=True)
        p.box((-0.78, -0.58, ROOF_DECK_H + 0.05), (0.78, 0.58, ROOF_DECK_H + 0.25), K.interior_palette()["slab_dark"], bevel=False)
        # Pitched skylight glass prism
        p.prism([(-0.84, ROOF_DECK_H + 0.24), (0.84, ROOF_DECK_H + 0.24), (0.0, ROOF_DECK_H + 0.62)], -0.64, 0.64, M["glass"], bevel=False, plane="XZ")
        # Aluminum mullions & ridge bar
        for y in (-0.64, -0.22, 0.22, 0.64):
            p.prism([(-0.86, ROOF_DECK_H + 0.23), (0.86, ROOF_DECK_H + 0.23), (0.0, ROOF_DECK_H + 0.64)], y - 0.025, y + 0.025, M["iron"], bevel=False, plane="XZ")
        p.box((-0.03, -0.66, ROOF_DECK_H + 0.59), (0.03, 0.66, ROOF_DECK_H + 0.66), M["iron"], bevel=False)

    tiles.append(spec(
        "roof_flat_center_skylight",
        {"px": "rflat_s", "nx": "rflat_s", "pz": "rflat_s", "nz": "rflat_s", "py": "-1", "ny": "vfill_i"},
        weight=0.5, rotations=R2, tags=["roof", "flat_roof", "skylight"], levels={"min": 1},
        build=_roof_flat_skylight,
    ))

    def _roof_flat_solar(p):
        p.box((-HALF_W, -HALF_W, 0.0), (HALF_W, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        # Two angled photovoltaic arrays on galvanized ballast rails
        import cfg_kit as CK
        solar_m = K.mat(
            "WFC Solar Photovoltaic", (0.045, 0.068, 0.125), rough=0.08, metal=0.25, coat=0.75,
            archetype="metal", tile=(0.6, 0.6), weathering=0.08, tex_size=256,
        )
        tilt = math.radians(24)
        for ry in (-0.60, 0.56):
            for bx in (-0.86, 0.0, 0.86):
                p.box((bx - 0.12, ry - 0.32, ROOF_DECK_H), (bx + 0.12, ry + 0.32, ROOF_DECK_H + 0.08), M["trim_stone"], bevel=False)
            for px in (-0.58, 0.58):
                CK.add_angled_box(p, (px, ry, ROOF_DECK_H + 0.32), (1.10, 0.82, 0.036), (tilt, 0.0, 0.0), M["roof_flash"])
                CK.add_angled_box(p, (px, ry - 0.008, ROOF_DECK_H + 0.336), (1.02, 0.74, 0.014), (tilt, 0.0, 0.0), solar_m)

    tiles.append(spec(
        "roof_flat_center_solar",
        {"px": "rflat_s", "nx": "rflat_s", "pz": "rflat_s", "nz": "rflat_s", "py": "-1", "ny": "vfill_i"},
        weight=0.5, rotations=R4, tags=["roof", "flat_roof", "solar"], levels={"min": 1},
        build=_roof_flat_solar,
    ))

    def _roof_flat_wing_end(p):
        p.box((WALL_FACE + PARAPET_THICK, WALL_FACE + PARAPET_THICK, 0.0), (-WALL_FACE - PARAPET_THICK, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        # Front parapet + cornice + coping
        p.box((WALL_FACE - 0.15, WALL_FACE - 0.15, BAND_Z_EPS), (-WALL_FACE + 0.15, WALL_FACE + 0.02, ROOF_DECK_H), M["trim_stone"], bevel=False)
        p.box((WALL_FACE, WALL_FACE, 0.0), (-WALL_FACE, WALL_FACE + PARAPET_THICK, PARAPET_TOP_Z), M["brick"], bevel=False)
        p.box((WALL_FACE - 0.08, WALL_FACE - 0.08, PARAPET_TOP_Z), (-WALL_FACE + 0.08, WALL_FACE + PARAPET_THICK + 0.04, COPING_TOP_Z), M["trim_stone"], bevel=False)
        # Left & right side parapets up to Y = +HALF_W
        for sx in (-1, 1):
            if sx < 0:
                p.box((WALL_FACE - 0.15, WALL_FACE + 0.02, BAND_Z_EPS), (WALL_FACE + 0.02, HALF_W, ROOF_DECK_H), M["trim_stone"], bevel=False)
                p.box((WALL_FACE, WALL_FACE + PARAPET_THICK, 0.0), (WALL_FACE + PARAPET_THICK, HALF_W, PARAPET_TOP_Z), M["brick"], bevel=False)
                p.box((WALL_FACE - 0.08, WALL_FACE + PARAPET_THICK + 0.04, PARAPET_TOP_Z), (WALL_FACE + PARAPET_THICK + 0.04, HALF_W, COPING_TOP_Z), M["trim_stone"], bevel=False)
            else:
                p.box((-WALL_FACE - 0.02, WALL_FACE + 0.02, BAND_Z_EPS), (-WALL_FACE + 0.15, HALF_W, ROOF_DECK_H), M["trim_stone"], bevel=False)
                p.box((-WALL_FACE - PARAPET_THICK, WALL_FACE + PARAPET_THICK, 0.0), (-WALL_FACE, HALF_W, PARAPET_TOP_Z), M["brick"], bevel=False)
                p.box((-WALL_FACE - PARAPET_THICK - 0.04, WALL_FACE + PARAPET_THICK + 0.04, PARAPET_TOP_Z), (-WALL_FACE + 0.08, HALF_W, COPING_TOP_Z), M["trim_stone"], bevel=False)

    tiles.append(spec(
        "roof_flat_wing_end",
        {"px": "-1", "nx": "-1", "pz": "-1", "nz": "rflat_wing_s", "py": "-1", "ny": "vwing_e_0"},
        weight=0.7, tags=["roof", "flat_roof", "wing"], levels={"min": 1},
        build=_roof_flat_wing_end,
    ))

    def _roof_flat_wing_mid(p):
        p.box((WALL_FACE + PARAPET_THICK, -HALF_W, 0.0), (-WALL_FACE - PARAPET_THICK, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        # Left & right side parapets from Z=0.0 up to PARAPET_TOP_Z
        p.box((WALL_FACE - 0.15, -HALF_W, BAND_Z_EPS), (WALL_FACE + 0.02, HALF_W, ROOF_DECK_H), M["trim_stone"], bevel=False)
        p.box((WALL_FACE, -HALF_W, 0.0), (WALL_FACE + PARAPET_THICK, HALF_W, PARAPET_TOP_Z), M["brick"], bevel=False)
        p.box((WALL_FACE - 0.08, -HALF_W, PARAPET_TOP_Z), (WALL_FACE + PARAPET_THICK + 0.04, HALF_W, COPING_TOP_Z), M["trim_stone"], bevel=False)
        p.box((-WALL_FACE - 0.02, -HALF_W, BAND_Z_EPS), (-WALL_FACE + 0.15, HALF_W, ROOF_DECK_H), M["trim_stone"], bevel=False)
        p.box((-WALL_FACE - PARAPET_THICK, -HALF_W, 0.0), (-WALL_FACE, HALF_W, PARAPET_TOP_Z), M["brick"], bevel=False)
        p.box((-WALL_FACE - PARAPET_THICK - 0.04, -HALF_W, PARAPET_TOP_Z), (-WALL_FACE + 0.08, HALF_W, COPING_TOP_Z), M["trim_stone"], bevel=False)

    tiles.append(spec(
        "roof_flat_wing_mid",
        {"px": "-1", "nx": "-1", "pz": "rflat_wing_s", "nz": "rflat_wing_s", "py": "-1", "ny": "vwing_m_0"},
        weight=0.7, rotations=R2, tags=["roof", "flat_roof", "wing"], levels={"min": 1},
        build=_roof_flat_wing_mid,
    ))

    def _roof_flat_wing_junc(p):
        # Deck strictly inboard of brick parapet
        p.box((-HALF_W, WALL_FACE + PARAPET_THICK, 0.0), (HALF_W, HALF_W, ROOF_DECK_H), M["roof_deck"], bevel=False)
        p.box((WALL_FACE + PARAPET_THICK, -HALF_W, 0.0), (-WALL_FACE - PARAPET_THICK, WALL_FACE + PARAPET_THICK, ROOF_DECK_H), M["roof_deck"], bevel=False)
        # Left concave parapet corner
        p.box((WALL_FACE - 0.15, -HALF_W, BAND_Z_EPS), (WALL_FACE + 0.02, WALL_FACE + 0.02, ROOF_DECK_H), M["trim_stone"], bevel=False)
        p.box((-HALF_W, WALL_FACE - 0.15, BAND_Z_EPS), (WALL_FACE - 0.15, WALL_FACE + 0.02, ROOF_DECK_H), M["trim_stone"], bevel=False)
        p.box((WALL_FACE, -HALF_W, 0.0), (WALL_FACE + PARAPET_THICK, WALL_FACE + PARAPET_THICK, PARAPET_TOP_Z), M["brick"], bevel=False)
        p.box((-HALF_W, WALL_FACE, 0.0), (WALL_FACE, WALL_FACE + PARAPET_THICK, PARAPET_TOP_Z), M["brick"], bevel=False)
        p.box((WALL_FACE - 0.08, -HALF_W, PARAPET_TOP_Z), (WALL_FACE + PARAPET_THICK + 0.04, WALL_FACE + PARAPET_THICK + 0.04, COPING_TOP_Z), M["trim_stone"], bevel=False)
        p.box((-HALF_W, WALL_FACE - 0.08, PARAPET_TOP_Z), (WALL_FACE - 0.08, WALL_FACE + PARAPET_THICK + 0.04, COPING_TOP_Z), M["trim_stone"], bevel=False)
        # Right concave parapet corner (mirror across X=0)
        p.box((-WALL_FACE - 0.02, -HALF_W, BAND_Z_EPS), (-WALL_FACE + 0.15, WALL_FACE + 0.02, ROOF_DECK_H), M["trim_stone"], bevel=False)
        p.box((-WALL_FACE + 0.15, WALL_FACE - 0.15, BAND_Z_EPS), (HALF_W, WALL_FACE + 0.02, ROOF_DECK_H), M["trim_stone"], bevel=False)
        p.box((-WALL_FACE - PARAPET_THICK, -HALF_W, 0.0), (-WALL_FACE, WALL_FACE + PARAPET_THICK, PARAPET_TOP_Z), M["brick"], bevel=False)
        p.box((-WALL_FACE, WALL_FACE, 0.0), (HALF_W, WALL_FACE + PARAPET_THICK, PARAPET_TOP_Z), M["brick"], bevel=False)
        p.box((-WALL_FACE - PARAPET_THICK - 0.04, -HALF_W, PARAPET_TOP_Z), (-WALL_FACE + 0.08, WALL_FACE + PARAPET_THICK + 0.04, COPING_TOP_Z), M["trim_stone"], bevel=False)
        p.box((-WALL_FACE + 0.08, WALL_FACE - 0.08, PARAPET_TOP_Z), (HALF_W, WALL_FACE + PARAPET_THICK + 0.04, COPING_TOP_Z), M["trim_stone"], bevel=False)

    tiles.append(spec(
        "roof_flat_wing_junc",
        {"px": "rflat_p", "nx": "rflat_pf", "pz": "rflat_wing_s", "nz": "rflat_s", "py": "-1", "ny": "vwjunc_0"},
        weight=0.6, tags=["roof", "flat_roof", "wing", "junction"], levels={"min": 1},
        build=_roof_flat_wing_junc,
    ))

    # =========================================================================
    # F2. PITCHED ROOF PIECES — EAVE, DORMER, GABLE, HIP, VALLEY, RIDGE (14 tiles)
    # =========================================================================
    tiles.append(spec(
        "roof_eave_slope",
        {"px": "reave_p", "nx": "reave_pf", "pz": "-1", "nz": "rslope1_s", "py": "-1", "ny": "vwall_0"},
        weight=1.4, tags=["roof", "pitched_roof", "eave"], levels={"min": 1},
        build=lambda p: _build_roof_eave_base(p, M, M["clapboard"]),
    ))

    tiles.append(spec(
        "roof_eave_dormer",
        {"px": "reave_p", "nx": "reave_pf", "pz": "-1", "nz": "rslope1_s", "py": "-1", "ny": "vwall_0"},
        weight=0.6, tags=["roof", "pitched_roof", "eave", "dormer"], levels={"min": 1},
        build=lambda p: _build_roof_dormer(p, M, M["clapboard"]),
    ))

    tiles.append(spec(
        "roof_hip_corner",
        {"px": "reave_p", "nx": "-1", "pz": "-1", "nz": "reave_pf", "py": "-1", "ny": "vcorner_0"},
        weight=1.2, tags=["roof", "pitched_roof", "hip", "corner"], levels={"min": 1},
        build=lambda p: _build_roof_hip_corner(p, M, M["clapboard"]),
    ))

    tiles.append(spec(
        "roof_valley_corner",
        {"px": "rslope1_s", "nx": "reave_pf", "pz": "reave_p", "nz": "rslope1_s", "py": "-1", "ny": "vicorner_0"},
        weight=1.0, tags=["roof", "pitched_roof", "valley", "corner"], levels={"min": 1},
        build=lambda p: _build_roof_valley_corner(p, M, M["clapboard"]),
    ))

    tiles.append(spec(
        "roof_gable_corner_a",
        {"px": "reave_p", "nx": "-1", "pz": "-1", "nz": "rgable1f", "py": "-1", "ny": "vcorner_0"},
        weight=0.9, tags=["roof", "pitched_roof", "gable", "corner"], levels={"min": 1},
        build=lambda p: _build_roof_gable_corner_a(p, M, M["clapboard"]),
    ))

    tiles.append(spec(
        "roof_gable_corner_b",
        {"px": "rgable1", "nx": "-1", "pz": "-1", "nz": "reave_pf", "py": "-1", "ny": "vcorner_0"},
        weight=0.9, tags=["roof", "pitched_roof", "gable", "corner"], levels={"min": 1},
        build=lambda p: _build_roof_gable_corner_b(p, M, M["clapboard"]),
    ))

    tiles.append(spec(
        "roof_gable_peak",
        {"px": "rgable1", "nx": "rgable1f", "pz": "-1", "nz": "rridge_cap_s", "py": "-1", "ny": "vwall_0"},
        weight=0.9, tags=["roof", "pitched_roof", "gable"], levels={"min": 1},
        build=lambda p: _build_roof_gable_peak(p, M, M["clapboard"]),
    ))

    tiles.append(spec(
        "roof_ridge",
        {"px": "rslope1_s", "nx": "rslope1_s", "pz": "rridge_cap_s", "nz": "rridge_cap_s", "py": "-1", "ny": "vfill_i"},
        weight=1.2, rotations=R2, tags=["roof", "pitched_roof", "ridge"], levels={"min": 1},
        build=lambda p: _build_roof_ridge(p, M, with_chimney=False),
    ))

    tiles.append(spec(
        "roof_ridge_chimney",
        {"px": "rslope1_s", "nx": "rslope1_s", "pz": "rridge_cap_s", "nz": "rridge_cap_s", "py": "-1", "ny": "vfill_i"},
        weight=0.4, rotations=R4, tags=["roof", "pitched_roof", "ridge", "chimney"], levels={"min": 1},
        build=lambda p: _build_roof_ridge(p, M, with_chimney=True),
    ))

    tiles.append(spec(
        "roof_hip_ridge_end",
        {"px": "rslope1_s", "nx": "rslope1_s", "pz": "rridge_cap_s", "nz": "rslope1_s", "py": "-1", "ny": "vfill_i"},
        weight=1.0, tags=["roof", "pitched_roof", "hip", "ridge"], levels={"min": 1},
        build=lambda p: _build_roof_hip_ridge_end(p, M),
    ))

    tiles.append(spec(
        "roof_hip_peak",
        {"px": "rslope1_s", "nx": "rslope1_s", "pz": "rslope1_s", "nz": "rslope1_s", "py": "-1", "ny": "vfill_i"},
        weight=0.8, rotations=R1, tags=["roof", "pitched_roof", "hip"], levels={"min": 1},
        build=lambda p: _build_roof_hip_peak(p, M),
    ))

    tiles.append(spec(
        "roof_hip_deck",
        {"px": "rslope1_s", "nx": "rslope1_s", "pz": "rslope1_s", "nz": "rslope1_s", "py": "-1", "ny": "vfill_i"},
        weight=0.7, rotations=R1, tags=["roof", "pitched_roof", "hip"], levels={"min": 1},
        build=lambda p: _build_roof_hip_deck(p, M),
    ))

    tiles.append(spec(
        "roof_ridge_l",
        {"px": "rridge_cap_s", "nx": "rslope1_s", "pz": "rridge_cap_s", "nz": "rslope1_s", "py": "-1", "ny": "vfill_i"},
        weight=0.7, tags=["roof", "pitched_roof", "ridge"], levels={"min": 1},
        build=lambda p: _build_roof_ridge_l(p, M),
    ))

    tiles.append(spec(
        "roof_ridge_t",
        {"px": "rridge_cap_s", "nx": "rridge_cap_s", "pz": "rridge_cap_s", "nz": "rslope1_s", "py": "-1", "ny": "vfill_i"},
        weight=0.6, tags=["roof", "pitched_roof", "ridge"], levels={"min": 1},
        build=lambda p: _build_roof_ridge_t(p, M),
    ))

    return tiles


# ---- Build, export GLBs (with KHR_materials_variants + deduplicated WebP textures), validate, render ---------------

WFC_MATERIAL_VARIANT_NAMES = ["default", "brownstone", "limestone", "industrial"]


def _build_wfc_material_variants(M):
    """Build 4 clearly distinct architectural KHR_materials_variants palettes for WFC socket tiles:
      - default: classic historic red brick, warm civic limestone base & cream trim
      - brownstone: rich chocolate-brown sandstone walls AND matching carved brownstone trim
      - limestone: pale warm buff/cream civic limestone walls & sun-faded trim (unchanged)
      - industrial: dark aged red-brown warehouse brick, dark steel frames/trim accents & cool grey concrete trim
    """
    limestone_brick = K.material_variants(M["brick"], variants=("brick_buff",))["brick_buff"]
    limestone_trim = K.material_variants(M["trim_stone"], variants=("sun_faded",))["sun_faded"]
    limestone_siding = K.material_variants(M["clapboard"], variants=("paint_cream",))["paint_cream"]
    limestone_shutter = K.material_variants(M["shutter_green"], variants=("paint_slate",))["paint_slate"]

    # Brownstone palette: genuine Triassic brownstone sandstone with real grain & running-bond block joints
    bs_wall = CK.make_brownstone_sandstone_material(
        "WFC Brownstone Sandstone", (0.245, 0.138, 0.088), mortar_rgb=(0.125, 0.082, 0.058),
        blocks=True, rusticated=False, tile=(1.5, 1.6), size=512,
    )
    bs_base = CK.make_brownstone_sandstone_material(
        "WFC Brownstone Base", (0.195, 0.112, 0.072), mortar_rgb=(0.102, 0.066, 0.046),
        blocks=True, rusticated=True, tile=(1.5, 1.6), size=512,
    )
    bs_trim = CK.make_brownstone_sandstone_material(
        "WFC Brownstone Trim", (0.285, 0.168, 0.108),
        blocks=False, tile=(1.5, 1.6), size=512,
    )
    bs_siding = K.mat(
        "WFC Brownstone Clapboard", (0.34, 0.24, 0.17), rough=0.68,
        siding=((0.24, 0.17, 0.12), 1.0), tile=(1.5, 1.6), weathering=0.30,
    )
    bs_trim_w = K.mat(
        "WFC Brownstone Sash", (0.16, 0.105, 0.072), rough=0.48,
        archetype="wood", tile=(1.2, 1.2), weathering=0.22, tex_size=256,
    )
    bs_shutter = K.mat(
        "WFC Brownstone Shutter", (0.075, 0.062, 0.055), rough=0.56,
        archetype="wood", tile=(1.2, 1.2), weathering=0.24, tex_size=256,
    )
    bs_awning = K.mat(
        "WFC Brownstone Awning", (0.082, 0.19, 0.125), rough=0.86, sheen=0.35,
        archetype="stucco", tile=(1.2, 1.2), weathering=0.40, tex_size=256,
    )

    # Industrial palette: darker red-brown warehouse brick, cool grey concrete trim, dark steel sashes
    ind_brick = K.mat(
        "WFC Industrial Dark Brick", (0.145, 0.062, 0.045), rough=0.88,
        brick=((0.24, 0.23, 0.22), 6.0), tile=(1.5, 1.6), weathering=0.48,
    )
    ind_base = K.mat(
        "WFC Industrial Concrete Base", (0.28, 0.295, 0.315), rough=0.84,
        ashlar=((0.20, 0.21, 0.225), 1.0), archetype="concrete_panel", tile=(0.75, 0.533333), weathering=0.38,
    )
    ind_trim = K.mat(
        "WFC Industrial Grey Trim", (0.34, 0.355, 0.375), rough=0.82,
        archetype="concrete", tile=(1.5, 1.6), weathering=0.34,
    )
    ind_siding = K.mat(
        "WFC Industrial Slate Siding", (0.28, 0.31, 0.35), rough=0.66,
        siding=((0.20, 0.22, 0.25), 1.0), tile=(1.5, 1.6), weathering=0.34,
    )
    ind_steel_trim = K.mat(
        "WFC Industrial Steel Trim", (0.13, 0.145, 0.165), rough=0.42, metal=0.80,
        archetype="metal", tile=(1.5, 1.5), weathering=0.36, tex_size=256,
    )
    ind_shutter = K.mat(
        "WFC Industrial Slate Shutter", (0.14, 0.16, 0.185), rough=0.58,
        archetype="metal", tile=(1.2, 1.2), weathering=0.32, tex_size=256,
    )
    ind_awning = K.mat(
        "WFC Industrial Navy Awning", (0.085, 0.125, 0.20), rough=0.86, sheen=0.35,
        archetype="stucco", tile=(1.2, 1.2), weathering=0.42, tex_size=256,
    )

    mapping = {
        "brick": [M["brick"], bs_wall, limestone_brick, ind_brick],
        "base_masonry": [M["base_masonry"], bs_base, M["base_masonry"], ind_base],
        "limestone": [M["limestone"], bs_wall, M["limestone"], ind_base],
        "clapboard": [M["clapboard"], bs_siding, limestone_siding, ind_siding],
        "trim_stone": [M["trim_stone"], bs_trim, limestone_trim, ind_trim],
        "trim_white": [M["trim_white"], bs_trim_w, M["trim_white"], ind_steel_trim],
        "shutter_green": [M["shutter_green"], bs_shutter, limestone_shutter, ind_shutter],
        "awning_red": [M["awning_red"], bs_awning, M["awning_red"], ind_awning],
    }
    return {M[k].name: mats for k, mats in mapping.items() if k in M and M[k] is not None}


def _finalize_wfc_tile_object(p, name, tile_coll, slope_roof_mats):
    """Finalize `Part` `p` into a Blender mesh object WITHOUT clobbering sloped-roof UVs or border normals.

    Unlike `toon_kit.Part.obj()`, this preserves `WP.apply_world_metric_uvs()` (critical for hip/valley/ridge
    shingle continuity!) and enforces flat border normals with `harden_normals=False` so eave corners and
    adjacent walls have zero shading discontinuities.
    """
    p._build_slabs()
    p._build_interiors(name)
    p.bm.normal_update()
    WP.clear_boundary_bevel(p)

    # Enforce exact flat normals on planar architectural faces & any face touching a cell boundary
    eps = 0.008
    has_weighted_bevel = False
    for e in p.bm.edges:
        if e[p.bw] > 0.01:
            has_weighted_bevel = True
            break
    for f in p.bm.faces:
        f.normal_update()
        n = f.normal
        if max(abs(n.x), abs(n.y), abs(n.z)) > 0.995:
            f.smooth = False
        for v in f.verts:
            if (abs(abs(v.co.x) - HALF_W) < eps or abs(abs(v.co.y) - HALF_W) < eps
                    or abs(v.co.z) < eps or abs(v.co.z - CELL_H) < eps):
                f.smooth = False
                break

    WP.apply_world_metric_uvs(p, slope_roof_mats=slope_roof_mats)
    p.bm.faces.sort(key=lambda f: f.material_index)

    me = bpy.data.meshes.new(name)
    p.bm.to_mesh(me)
    p.bm.free()
    for m in p.mats:
        # Guarantee every non-glass material exports strictly OPAQUE (alpha=1.0, transmission=0.0, no BLENDED)
        if m is not None and "glass" not in m.name.lower() and m.use_nodes:
            bsdf = m.node_tree.nodes.get("Principled BSDF")
            if bsdf is not None:
                if "Alpha" in bsdf.inputs and not bsdf.inputs["Alpha"].is_linked:
                    bsdf.inputs["Alpha"].default_value = 1.0
                if "Transmission Weight" in bsdf.inputs and not bsdf.inputs["Transmission Weight"].is_linked:
                    bsdf.inputs["Transmission Weight"].default_value = 0.0
            if hasattr(m, "surface_render_method"):
                m.surface_render_method = "DITHERED"
        me.materials.append(m)

    ob = bpy.data.objects.new(name, me)
    tile_coll.objects.link(ob)

    if has_weighted_bevel:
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


def export_tile_glb(ob, glb_path, textures_dir, tex_registry):
    """Export one tile Blender object as a Y-up metric GLB with deduplicated externalized WebP textures."""
    import cfg_export as CE  # noqa: E402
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
    CE._externalize_glb_textures(glb_path, textures_dir, "../textures", tex_registry)


def generate_tileset(out_dir, renders_dir=None, seed=42, do_validate=True, do_roundtrip=True):
    """Build all WFC tiles, export GLBs + `tileset.json`, run validator, render sheets/buildings, and round-trip."""
    import cfg_export as CE  # noqa: E402
    bpy.ops.wm.read_factory_settings(use_empty=True)
    K._mats.clear()
    K.set_daylight(True)

    P = K.palette()
    M = WP.make_wfc_materials()
    variant_table = _build_wfc_material_variants(M)
    CE.setup_scene_gltf_variants(WFC_MATERIAL_VARIANT_NAMES)
    src = _source_builders(P)

    # Build rooftop clutter library (hidden) so we can copy the real HVAC unit mesh read-only
    clutter_coll = bpy.data.collections.new("WFC Clutter Source")
    bpy.context.scene.collection.children.link(clutter_coll)
    C.build_clutter(P, clutter_coll)
    clutter_objs = {o.name: o for o in clutter_coll.objects}
    clutter_coll.hide_viewport = clutter_coll.hide_render = True

    tile_coll = bpy.data.collections.new("WFC Tiles")
    bpy.context.scene.collection.children.link(tile_coll)

    specs = define_tiles(P, M, src, clutter_objs)
    tiles_dir = os.path.join(out_dir, "tiles")
    textures_dir = os.path.join(out_dir, "textures")
    os.makedirs(tiles_dir, exist_ok=True)
    os.makedirs(textures_dir, exist_ok=True)
    for old in os.listdir(textures_dir):
        if old.endswith((".webp", ".png", ".jpg")):
            os.remove(os.path.join(textures_dir, old))

    tex_registry = {}
    tile_objs = {}
    manifest_tiles = []

    print(f"Building and exporting {len(specs)} WFC base tiles (seed={seed})...")
    for meta, build_fn in specs:
        manifest_tiles.append(meta)
        tid = meta["id"]
        if build_fn is None:
            continue
        p = K.Part(uv_scale=(1.0, 1.0, 1.0))
        build_fn(p)
        ob = _finalize_wfc_tile_object(p, f"WFC_{tid}", tile_coll, slope_roof_mats=(M["shingles"],))
        CE.attach_mesh_gltf_variants(ob, WFC_MATERIAL_VARIANT_NAMES, variant_table)
        tile_objs[tid] = ob

        glb_path = os.path.join(tiles_dir, f"{tid}.glb")
        export_tile_glb(ob, glb_path, textures_dir, tex_registry)

    # Hide raw source collection before rendering stage
    tile_coll.hide_viewport = tile_coll.hide_render = True

    total_tex_bytes = sum(os.path.getsize(os.path.join(textures_dir, fn)) for fn, _m in tex_registry.values())
    manifest = {
        "name": "photoreal-buildings",
        "version": 1,
        "cellSize": [CELL_W, CELL_H, CELL_W],
        "materialVariants": list(WFC_MATERIAL_VARIANT_NAMES),
        "textureBudget": {
            "format": "image/webp",
            "externalizedDir": "textures",
            "uniqueTextures": len(tex_registry),
            "totalTextureBytes": total_tex_bytes,
        },
        "tiles": manifest_tiles,
    }
    manifest_path = os.path.join(out_dir, "tileset.json")
    with open(manifest_path, "w", encoding="utf-8") as f:
        json.dump(manifest, f, indent=2)
    print(
        f"Wrote {manifest_path} ({len(manifest_tiles)} base tiles, {len(tile_objs)} GLBs, "
        f"{len(tex_registry)} deduped WebP textures, {total_tex_bytes / (1024 * 1024):.2f} MB)"
    )

    val_ok = True
    val_report = None
    if do_validate:
        val_ok, val_report = WV.validate_tileset(manifest_path, verbose=True)

    rendered_paths = []
    if renders_dir:
        os.makedirs(renders_dir, exist_ok=True)
        groups = [
            ("sheet-01-ground-and-fill", [
                "fill_ground", "fill_upper",
                "ground_plain", "ground_window_arch", "ground_window_paired",
                "ground_storefront_shop", "ground_storefront_cafe",
                "ground_entrance_stoop", "ground_entrance_civic", "ground_garage_sectional", "ground_garage_carriage",
                "ground_corner_outer", "ground_corner_inner",
                "ground_wall_end", "ground_wall_narrow", "ground_wing_junction",
            ]),
            ("sheet-02-upper-brick", [
                "upper_brick_plain", "upper_brick_window_a", "upper_brick_window_shutter", "upper_brick_window_paired",
                "upper_brick_window_arch", "upper_brick_balcony_juliet", "upper_brick_balcony_terrace",
                "upper_brick_bay", "upper_brick_fire_escape",
                "upper_brick_corner_outer", "upper_brick_corner_inner",
                "upper_brick_wall_end", "upper_brick_wall_narrow", "upper_brick_wing_junction",
            ]),
            ("sheet-03-stone-siding-transitions", [
                "upper_stone_plain", "upper_stone_arch", "upper_stone_palladian",
                "upper_stone_corner_outer", "upper_stone_corner_inner",
                "upper_siding_window", "upper_siding_ganged", "upper_siding_bay",
                "upper_siding_corner_outer", "upper_siding_corner_inner",
                "trans_cornice_wall", "trans_cornice_corner", "trans_cornice_icorner",
                "trans_setback_wall", "trans_setback_corner", "trans_setback_icorner",
            ]),
            ("sheet-04-roofs", [
                "roof_flat_edge", "roof_flat_corner", "roof_flat_icorner",
                "roof_flat_center", "roof_flat_center_hvac", "roof_flat_center_skylight", "roof_flat_center_solar",
                "roof_flat_wing_end", "roof_flat_wing_mid", "roof_flat_wing_junc",
                "roof_eave_slope", "roof_eave_dormer", "roof_hip_corner", "roof_valley_corner",
                "roof_gable_corner_a", "roof_gable_corner_b", "roof_gable_peak",
                "roof_ridge", "roof_ridge_chimney", "roof_hip_ridge_end",
                "roof_hip_peak", "roof_hip_deck", "roof_ridge_l", "roof_ridge_t",
            ]),
        ]
        rendered_paths.extend(WR.render_contact_sheets(tile_objs, groups, renders_dir))
        rendered_paths.extend(WR.render_test_buildings(manifest, tile_objs, renders_dir))

    rt_results = None
    if do_roundtrip:
        sample = [
            "ground_storefront_shop",
            "upper_brick_bay",
            "upper_brick_balcony_terrace",
            "trans_cornice_corner",
            "roof_hip_corner",
            "roof_flat_center_hvac",
        ]
        rt_png = os.path.join(renders_dir, "roundtrip-check.png") if renders_dir else None
        rt_results = WR.verify_glb_roundtrip(tiles_dir, sample, out_png=rt_png)
        if rt_png:
            rendered_paths.append(rt_png)
        print("GLB round-trip verification: PASS")
        for r in rt_results:
            print(f"  {r['id']}: {r['verts']} verts, {r['textured_materials']}/{r['materials']} textured PBR mats ({r['normal_mapped']} normal-mapped)")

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
    ap = argparse.ArgumentParser(description="Generate photoreal WFC building tileset in Blender")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.abspath(__file__)), "assets", "wfc"))
    ap.add_argument("--renders", default="/tmp/gdshots/wfc41")
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--no-validate", action="store_true")
    ap.add_argument("--no-roundtrip", action="store_true")
    ap.add_argument("--no-render", action="store_true")
    args = ap.parse_args(argv)
    generate_tileset(
        out_dir=args.out,
        renders_dir=None if args.no_render else args.renders,
        seed=args.seed,
        do_validate=not args.no_validate,
        do_roundtrip=not args.no_roundtrip,
    )


if __name__ == "__main__":
    main()
