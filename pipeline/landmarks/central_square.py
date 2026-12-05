"""Guilin Central Square (桂林中心广场: 音乐喷泉、石碑、小香港商业城、桂林市体育馆).

Anchor [110.2916053, 25.2779019] (-845.0, 232.0) covers the civic superblock
bounded by Middle Zhongshan Rd on the west, Yiren Rd on the north, Guilin
Gymnasium (OSM way/675177179) on the east, and Wenhua Palace / 杉湖 north road on
the south, including the underground Xiao Xiang Gang Commercial Market
(小香港商业城, way/1521982963) and node/3121657314.

Proportions and heights follow OSM footprints and 2020–2026 aerial/ground
references (Ctrip 108723 aerials & ground views, 2026 Wikimedia Commons CC BY
4.0 Central Square Fire Station series):
- Guilin Gymnasium (way/675177179): faceted silver-white arena 18.6 m cornice /
  22.4 m standing-seam roof ridge, twin entrance stair pylons, dark glossy
  18.4 x 8.4 m SMD LED screen, '呵护未成年人 少年强则国强' slogan frieze, and
  rooftop '体 育 馆' gold lettering.
- Circular Musical Fountain Plaza: 80 m granite inlay circle, concentric dry
  fountain nozzle rings & water jets (restored Oct 2024), crescent lawns, two
  18 m lattice floodlight masts, and 5-globe post lamps with banner frames.
- Xiao Xiang Gang Underground Mall: two steel-framed glass pyramid skylights,
  four sunken granite stair portals ('小香港商业城'), geodesic dome skylight,
  and silver ventilation turrets.
- West Axial Promenade: 5-step dark red granite flagpole plinth (21 m mast),
  floral-emblem parterre, 2x3 symmetric shrub planters, rows of date palms,
  '桂林山水甲天下' karst boulder stele, flanking halls, and the 2-storey Central
  Square Fire Rescue Station ('中国消防救援 CHINA FIRE AND RESCUE').
"""
import json
import math
from pathlib import Path
import numpy as np
import shapely
import trimesh

from c_kit import landmark_surface
from nikoniko import Builder, export_landmark
from plaza_seam import civic_plaza, polygons


GYM_675177179 = [
    (96.69, 5.58), (113.64, 11.96), (133.55, 19.54), (154.44, 28.21),
    (158.32, 18.14), (165.29, 20.26), (133.92, 106.08), (126.98, 103.58),
    (129.29, 97.46), (114.52, 92.37), (113.73, 95.02), (107.91, 93.18),
    (87.73, 85.92), (69.09, 79.39), (73.10, 68.32), (76.85, 57.96),
    (89.71, 23.86), (93.68, 13.47),
]

NE_HALL = json.loads(Path(__file__).with_name('central_square_ne_hall.json').read_text())
NE_HALL_1493030771 = NE_HALL['footprint']

# West lawns traced from OSM landuse=grass, landmark-local (x, z).
LAWN_679990101 = [
    (-108.13, -58.57), (-97.59, -90.56), (-37.69, -69.30), (-48.93, -37.12),
    (-62.68, -42.00), (-54.36, -64.23), (-86.20, -75.69), (-93.81, -53.63),
]
LAWN_1009773239 = [
    (-127.37, -4.85), (-113.38, -0.03), (-119.96, 18.74), (-90.01, 29.95),
    (-83.73, 11.20), (-68.71, 16.00), (-77.74, 43.12), (-136.15, 20.20),
]

SE_ANNEX_675106655 = [
    (90.51, 102.12), (125.32, 127.11), (111.90, 168.48), (51.20, 140.05), (64.88, 100.76),
]

# Civic square master axis: WNW -> ESE along (+0.938, +0.346), perpendicular to Zhongshan Rd
AXIS_YAW = math.atan2(-0.938, -0.346)


def _ax_pt(along_east, across_south):
    """Convert square-axial coordinates (0 at anchor; +along toward Gym ESE) to local (x, z)."""
    ex, ez = 0.938, 0.346
    sx, sz = -0.346, 0.938
    return along_east * ex + across_south * sx, along_east * ez + across_south * sz


def _glass_pyramid(m: Builder, cx, cz, yaw, base_w=7.6, h=4.6):
    """Louvre-style steel-framed glass pyramid skylight over Xiao Xiang Gang."""
    m.pose = (cx, 0.0, cz, yaw)
    m.box(0, 0.0, 0, base_w + 0.8, 0.52, base_w + 0.8, 'dark', collide=True)
    hw = base_w / 2.0
    apex = (0.0, 0.52 + h, 0.0)
    corners = [(-hw, 0.52, -hw), (hw, 0.52, -hw), (hw, 0.52, hw), (-hw, 0.52, hw)]
    for i in range(4):
        c0 = corners[i]
        c1 = corners[(i + 1) % 4]
        m.mesh([c0, c1, apex], [[0, 1, 2]], 'glass')
        if m.detail:
            m.beam(c0, apex, 0.055, 'alum', sections=4)
            for frac in (0.35, 0.68):
                p0 = [c0[k] + (apex[k] - c0[k]) * frac for k in range(3)]
                p1 = [c1[k] + (apex[k] - c1[k]) * frac for k in range(3)]
                m.beam(p0, p1, 0.038, 'alum', sections=4)
    m.pose = (0.0, 0.0, 0.0, 0.0)


# Walk-in stairwell geometry. Mirrors web/src/xiaoxianggang/frame.ts XXG_STAIRWELL
# item for item (scripts/xiaoxianggang/xxg-scripts.test.mjs compares them):
# change one, change both. Portal-local frame: x across the well, +z toward the
# opening, -z down the stairs; y relative to the plaza grade.
XXG_STAIR_DEPTH = 4.2
XXG_STAIR_RISERS = 25
XXG_STAIR_RISER = 0.168
XXG_STAIR_TREAD = 0.30
XXG_STAIR_Z_TOP = 4.05
XXG_STAIR_Z_BACK = -3.97
XXG_STAIR_HALF_WIDTH = 2.27
XXG_DOOR_HALF_WIDTH = 1.6
XXG_DOOR_HEIGHT = 2.5
# Plaza grade in landmark-local y at the portals: world 153.868 - origin 153.8.
XXG_PORTAL_GRADE = 0.068
# (along, across, yaw offset from AXIS_YAW) for E1, E2, W1, W2.
XXG_PORTAL_AXIAL = (
    (-22.0, 26.5, 0.0),
    (-22.0, -26.5, math.pi),
    (-78.0, 19.5, 0.0),
    (-78.0, -19.5, 0.0),
)


def _xxg_portals():
    return [(*_ax_pt(along, across), AXIS_YAW + turn) for along, across, turn in XXG_PORTAL_AXIAL]


def _portal_hole_ring(cx, cz, yaw):
    """Plaza deck opening of one stairwell, in landmark-local (x, z) (Builder._transform rotation)."""
    hw = XXG_STAIR_HALF_WIDTH
    c, s = math.cos(yaw), math.sin(yaw)
    corners = [(-hw, XXG_STAIR_Z_BACK), (hw, XXG_STAIR_Z_BACK), (hw, XXG_STAIR_Z_TOP), (-hw, XXG_STAIR_Z_TOP)]
    return [(lx * c + lz * s + cx, -lx * s + lz * c + cz) for lx, lz in corners]


def _underground_portal(m: Builder, cx, cz, yaw):
    """Open granite stairwell down to the '小香港商业城' B1 doors.

    The plaza deck is cut open above it (civic_plaza holes). Treads are visual
    only: the runtime walks the player on an invisible ramp registered by
    web/src/tunnels.ts, so the walls collide and the steps do not.
    """
    m.pose = (cx, 0.0, cz, yaw)
    grade = XXG_PORTAL_GRADE
    y_b1 = grade - XXG_STAIR_DEPTH
    y_base = y_b1 - 0.30
    wall_top = grade + 1.08
    wall_t = 0.36
    well_w = 2.0 * XXG_STAIR_HALF_WIDTH
    wall_x = XXG_STAIR_HALF_WIDTH + 0.5 * wall_t
    back_z = XXG_STAIR_Z_BACK - 0.5 * wall_t
    wall_z0, wall_z1 = XXG_STAIR_Z_BACK - wall_t, 4.30
    z_bot = XXG_STAIR_Z_TOP - (XXG_STAIR_RISERS - 1) * XXG_STAIR_TREAD
    nosing, glow = 'bronze', 'beige_lit'

    # 25 risers x 0.168 m, 24 treads x 0.30 m; each tread's inner edge carries a bronze nosing.
    thk, nose_w = 0.016, 0.05
    m.box(0.0, y_base, XXG_STAIR_Z_TOP + 0.05, well_w, grade - thk - y_base, 0.10, 'beige')
    m.box(0.0, grade - thk, XXG_STAIR_Z_TOP + 0.5 * nose_w, well_w, thk + 0.004, nose_w, nosing)
    for i in range(XXG_STAIR_RISERS - 1):
        top = grade - (i + 1) * XXG_STAIR_RISER
        outer = XXG_STAIR_Z_TOP - i * XXG_STAIR_TREAD
        inner = outer - XXG_STAIR_TREAD
        m.box(0.0, y_base, 0.5 * (outer + inner), well_w, top - thk - y_base, XXG_STAIR_TREAD, 'beige')
        m.box(0.0, top - thk, outer - 0.5 * (XXG_STAIR_TREAD - nose_w), well_w, thk, XXG_STAIR_TREAD - nose_w, 'pave')
        m.box(0.0, top - thk, inner + 0.5 * nose_w, well_w, thk + 0.004, nose_w, nosing)
    m.box(0.0, y_base, 0.5 * (XXG_STAIR_Z_BACK + z_bot), well_w, y_b1 - y_base, z_bot - XXG_STAIR_Z_BACK, 'pave')

    # Side walls and the back wall rise 1.08 m above the plaza as parapets.
    m.box(-wall_x, y_base, 0.5 * (wall_z0 + wall_z1), wall_t, wall_top - y_base, wall_z1 - wall_z0, 'beige', collide=True)
    m.box(wall_x, y_base, 0.5 * (wall_z0 + wall_z1), wall_t, wall_top - y_base, wall_z1 - wall_z0, 'beige', collide=True)
    door_top = y_b1 + XXG_DOOR_HEIGHT
    pier_w = XXG_STAIR_HALF_WIDTH - XXG_DOOR_HALF_WIDTH
    door_w = 2.0 * XXG_DOOR_HALF_WIDTH
    for sx in (-1.0, 1.0):
        m.box(sx * (XXG_DOOR_HALF_WIDTH + 0.5 * pier_w), y_base, back_z, pier_w, door_top - y_base, wall_t, 'beige', collide=True)
    m.box(0.0, y_base, back_z, door_w, y_b1 - y_base, wall_t, 'beige', collide=True)
    m.box(0.0, door_top, back_z, well_w, wall_top - door_top, wall_t, 'beige', collide=True)

    # B1 doors: aluminium frame, two closed glass leaves, warm lit lobby panel behind.
    frame_w, frame_d, sill_h = 0.08, 0.12, 0.04
    inner_w = door_w - 2.0 * frame_w
    inner_h = XXG_DOOR_HEIGHT - frame_w - sill_h
    for sx in (-1.0, 1.0):
        m.box(sx * (XXG_DOOR_HALF_WIDTH - 0.5 * frame_w), y_b1, back_z, frame_w, XXG_DOOR_HEIGHT, frame_d, 'alum', collide=True)
    m.box(0.0, door_top - frame_w, back_z, inner_w, frame_w, frame_d, 'alum')
    m.box(0.0, y_b1, back_z, inner_w, sill_h, frame_d, 'alum')
    stile_w, gap = 0.06, 0.01
    leaf_w = (XXG_DOOR_HALF_WIDTH - frame_w) - (gap + stile_w)
    for sx in (-1.0, 1.0):
        m.box(sx * (gap + 0.5 * stile_w), y_b1 + sill_h, back_z, stile_w, inner_h, 0.08, 'alum')
        m.box(sx * (gap + stile_w + 0.5 * leaf_w), y_b1 + sill_h, back_z, leaf_w, inner_h, 0.04, 'glass', collide=True)
        m.beam([sx * 0.16, y_b1 + 0.85, back_z + 0.08], [sx * 0.16, y_b1 + 1.45, back_z + 0.08], 0.02, 'alum', sections=6)
    m.box(0.0, y_b1 - 0.10, back_z - 0.25, door_w + 0.40, XXG_DOOR_HEIGHT + 0.20, 0.06, glow)
    m.sign_quad(0.0, door_top + 0.15, XXG_STAIR_Z_BACK + 0.02, door_w, 0.50, 'xiaoxianggang')

    # Handrails 0.90 m over the nosing line, wall brackets, and a lit strip below them.
    rail_x = XXG_STAIR_HALF_WIDTH - 0.10
    slope_end = z_bot - XXG_STAIR_TREAD
    rail_back = XXG_STAIR_Z_BACK + 0.12
    strip_x = XXG_STAIR_HALF_WIDTH - 0.015
    lo, hi = 0.70, 0.76
    for sx in (-1.0, 1.0):
        rx, wx = sx * rail_x, sx * XXG_STAIR_HALF_WIDTH
        m.beam([rx, grade + 0.90, XXG_STAIR_Z_TOP], [rx, y_b1 + 0.90, slope_end], 0.03, 'alum', sections=6)
        m.beam([rx, y_b1 + 0.90, slope_end], [rx, y_b1 + 0.90, rail_back], 0.03, 'alum', sections=6)
        for frac in (0.04, 0.36, 0.68, 1.0):
            bz = XXG_STAIR_Z_TOP + (slope_end - XXG_STAIR_Z_TOP) * frac
            by = grade + 0.90 + (y_b1 - grade) * frac
            m.beam([rx, by, bz], [wx, by, bz], 0.018, 'alum', sections=4)
        lx = sx * strip_x
        verts = [
            (lx, grade + lo, XXG_STAIR_Z_TOP), (lx, y_b1 + lo, slope_end), (lx, y_b1 + lo, rail_back),
            (lx, y_b1 + hi, rail_back), (lx, y_b1 + hi, slope_end), (lx, grade + hi, XXG_STAIR_Z_TOP),
        ]
        faces = [[0, 1, 4], [0, 4, 5], [1, 2, 3], [1, 3, 4]] if sx < 0 else [[0, 4, 1], [0, 5, 4], [1, 3, 2], [1, 4, 3]]
        m.mesh(verts, faces, glow)

    # Sign pylons stand on the back wall instead of over the open well.
    for sx in (-1.0, 1.0):
        m.beam([sx * wall_x, wall_top, back_z], [sx * wall_x, grade + 3.10, back_z], 0.14, 'alum', sections=6, collide=True)
    m.box(0.0, grade + 2.55, back_z, 5.26, 0.88, 0.24, 'dark')
    m.sign_quad(0.0, grade + 2.57, back_z + 0.15, 4.95, 0.84, 'xiaoxianggang', double_sided=True)
    m.pose = (0.0, 0.0, 0.0, 0.0)


def _water_column(m: Builder, x, y0, z, h, r_base, r_top):
    """Tapering translucent jet: wide at the nozzle, thinner at the crest."""
    segs = 5 if m.detail else 3
    for k in range(segs):
        t0, t1 = k / segs, (k + 1) / segs
        ra = r_base + (r_top - r_base) * t0
        rb = r_base + (r_top - r_base) * t1
        m.beam([x, y0 + h * t0, z], [x, y0 + h * t1, z], (ra + rb) / 2, 'water_jet', sections=7 if m.detail else 4)


def _water_arc(m: Builder, x, y0, z, yaw, peak, reach):
    """Parabolic water stream that leaves the nozzle slanting outward and lands back in the basin."""
    n = 8
    dx, dz = math.cos(yaw), math.sin(yaw)
    pts = []
    for k in range(n + 1):
        t = k / n
        out = reach * t
        up = peak * 4.0 * t * (1.0 - t)
        pts.append([x + dx * out, y0 + up, z + dz * out])
    for k in range(n):
        r = 0.045 + 0.03 * (1.0 - abs(2.0 * (k + 0.5) / n - 1.0))
        m.beam(pts[k], pts[k + 1], r, 'water_jet', sections=5)


def _lattice_floodlight_mast(m: Builder, cx, cz):
    """18 m white steel lattice plaza floodlight tower."""
    m.box(cx, 0.0, cz, 1.6, 0.75, 1.6, 'beige', collide=True)
    if not m.detail:
        m.beam([cx, 0.75, cz], [cx, 18.2, cz], 0.32, 'white', sections=5, collide=True)
        m.box(cx, 18.2, cz, 2.2, 0.85, 0.8, 'white_lit')
        return
    for sx in (-0.48, 0.48):
        for sz in (-0.48, 0.48):
            m.beam([cx + sx, 0.75, cz + sz], [cx + sx * 0.55, 18.0, cz + sz * 0.55], 0.065, 'white', sections=4, collide=True)
    for lv in range(1, 9):
        y = 0.75 + lv * 2.1
        sc = 1.0 - 0.42 * (lv / 9.0)
        m.box(cx, y, cz, 1.02 * sc, 0.07, 1.02 * sc, 'white')
    m.box(cx, 18.0, cz, 2.4, 0.75, 0.65, 'alum')
    for lx in (-0.8, 0.0, 0.8):
        m.box(cx + lx, 18.12, cz, 0.48, 0.44, 0.75, 'white_lit')


def _karst_stele(m: Builder, cx, cz, yaw):
    """'桂林山水甲天下' natural karst landscape stone stele on stepped granite plinth."""
    m.pose = (cx, 0.0, cz, yaw)
    m.box(0, 0.0, 0, 4.6, 0.36, 2.8, 'beige', collide=True)
    m.box(0, 0.36, 0, 3.6, 0.38, 2.0, 'dark', collide=True)
    boulder_profile = [
        (-1.45, -0.48), (1.42, -0.45), (1.55, 0.12),
        (1.18, 0.52), (-1.22, 0.48), (-1.58, 0.05),
    ]
    m.prism(boulder_profile, 0.74, 2.45, 'karst', collide=True, cap_mat='karst')
    upper_peak = [(-1.05, -0.36), (0.95, -0.34), (0.68, 0.36), (-0.82, 0.34)]
    m.prism(upper_peak, 3.19, 0.95, 'karst')
    m.box(-0.22, 4.14, 0.0, 0.95, 0.42, 0.48, 'karst')
    # Engraved vertical calligraphy '桂林山水甲天下' on front (+Z) & back (-Z)
    m.sign_quad(0.0, 0.98, 0.54, 1.48, 2.25, 'stele_guilin')
    m.pose = (cx, 0.0, cz, yaw + math.pi)
    m.sign_quad(0.0, 0.98, 0.50, 1.48, 2.25, 'stele_guilin')
    m.pose = (0.0, 0.0, 0.0, 0.0)


def _fire_station(m: Builder, cx, cz, yaw):
    """2-storey Guilin Central Square Fire Rescue Station (2026 Commons 00..02-2026.jpg)."""
    m.pose = (cx, 0.0, cz, yaw)
    m.box(0, -1.5, 0, 15.6, 9.9, 10.5, 'alum', collide=True, footing=True)
    m.box(0, 4.22, 5.30, 15.8, 1.26, 0.22, 'dark')
    m.sign_quad(0, 4.24, 5.44, 15.6, 1.22, 'fire_fascia')
    m.box(-4.8, 0.1, 5.26, 4.4, 4.05, 0.12, 'terra', footing=True)
    m.box(5.2, 2.35, 5.26, 3.8, 1.80, 0.12, 'red')
    m.box(0.3, 0.1, 3.2, 4.8, 4.0, 3.8, 'dark', footing=True)
    m.box(-2.35, 0.95, 5.36, 0.46, 2.65, 0.10, 'yellow_pave')
    if m.detail:
        for wx in (-4.6, 0.2, 4.4):
            m.box(wx, 5.85, 5.28, 2.4, 1.65, 0.10, 'glass')
        m.box(0, 9.35, 1.2, 15.0, 0.16, 7.2, 'alum')
        for px in (-6.5, -2.2, 2.2, 6.5):
            m.beam([px, 8.4, 4.4], [px, 9.35, 4.4], 0.08, 'alum', sections=4)
            m.beam([px, 8.4, -2.0], [px, 9.35, -2.0], 0.08, 'alum', sections=4)
        m.box(0.3, 0.45, 3.8, 2.25, 2.15, 3.2, 'red')
        m.box(0.3, 1.45, 5.42, 1.95, 0.78, 0.08, 'glass')
        m.box(0.3, 2.62, 4.6, 1.35, 0.18, 0.35, 'blue_lit')
    m.pose = (0.0, 0.0, 0.0, 0.0)


def _west_lawns(block, wells):
    """OSM lawns clipped to the block and kept clear of the open stairwells."""
    keep = block.buffer(-2.1).difference(shapely.union_all(wells).buffer(1.6))
    return [shapely.Polygon(ring).intersection(keep) for ring in (LAWN_679990101, LAWN_1009773239)]


def _lawn(m: Builder, lawn, level):
    """Granite kerb flush with its turf, both following the deck in 4 m cells."""
    turf = lawn.buffer(-0.22, join_style='mitre')
    edge = lawn.boundary.buffer(1e-4)

    def drape(region, mat):
        west, north, east, south = region.bounds
        # World-aligned cells split on the terrain diagonal, as in civic_plaza.
        for col in range(math.floor((west + m.surface.x) / 4), math.ceil((east + m.surface.x) / 4)):
            for row in range(math.floor((north + m.surface.z) / 4), math.ceil((south + m.surface.z) / 4)):
                x, z = col * 4 - m.surface.x, row * 4 - m.surface.z
                for half in ([(x, z), (x + 4, z), (x, z + 4)], [(x + 4, z), (x + 4, z + 4), (x, z + 4)]):
                    for part in polygons(region.intersection(shapely.Polygon(half))):
                        for tri in shapely.constrained_delaunay_triangles(part).geoms:
                            xz = list(shapely.orient_polygons(tri, exterior_cw=True).exterior.coords)[:3]
                            m.mesh([(px, level(px, pz) + 0.14, pz) for px, pz in xz], [[0, 1, 2]], mat, collide=True)
                        outline = list(shapely.orient_polygons(part, exterior_cw=False).exterior.coords)
                        for a, b in zip(outline, outline[1:]):
                            if not edge.covers(shapely.LineString([a, b])):
                                continue
                            # The deck rises to meet the sidewalk; the kerb foot still reaches the terrain below it.
                            foot = [(px, m.surface.ground(px, pz) - 0.04, pz) for px, pz in (a, b)]
                            head = [(px, level(px, pz) + 0.14, pz) for px, pz in (b, a)]
                            m.mesh([*foot, *head], [[0, 2, 1], [0, 3, 2]], 'beige', collide=True)

    drape(turf, 'hedge')
    drape(lawn.difference(turf), 'beige')


def build_central_square(m: Builder):
    m.surface = landmark_surface('central_square')
    # ------------------------------------------------------------------
    # 1. Master Granite Civic Plaza Deck
    # ------------------------------------------------------------------
    plaza_ring = [
        _ax_pt(-118.0, -68.0),
        _ax_pt(92.0, -68.0),
        _ax_pt(92.0, 68.0),
        _ax_pt(-118.0, 68.0),
    ]
    import json
    from landmark_layout import polygon
    catalog = json.loads((Path(__file__).resolve().parents[1]/'landmarks.json').read_text())
    mask = polygon(next(entry['flatten']['polygon'] for entry in catalog if entry['id']=='central_square'))
    frontage = mask.difference(mask.buffer(-4))
    portals = _xxg_portals()
    # Pave the block up to the gymnasium: the axial rectangle alone leaves bare terrain wedges inside the street frontage.
    block = shapely.affinity.translate(mask, -m.surface.x, -m.surface.z)
    west = shapely.Polygon([_ax_pt(a, c) for a, c in ((-150, -90), (92, -90), (92, 90), (-150, 90))])
    paved = shapely.Polygon(plaza_ring).union(block.intersection(west))
    wells = [shapely.Polygon(_portal_hole_ring(*p)) for p in portals]
    lawns = _west_lawns(block, wells)
    # The deck stops just inside each lawn kerb, so the two surfaces never overlap.
    holes = [*(lawn.buffer(-0.25) for lawn in lawns), *(wells if m.detail else [])]
    zhongshan_side = shapely.Polygon([_ax_pt(a, c) for a, c in ((-150, -70), (-100, -70), (-100, 75), (-150, 75))])
    level = civic_plaza(m, paved, frontage, holes=holes, match_terrain=True, close_gaps=zhongshan_side)
    for lawn in lawns:
        _lawn(m, lawn, level)

    # ------------------------------------------------------------------
    # 2. Circular Musical Fountain Assembly Plaza (center at along=+22, across=0)
    # ------------------------------------------------------------------
    fcx, fcz = _ax_pt(22.0, 0.0)
    m.cylinder_y(fcx, 0.06, 0.04, fcz, 39.5, 'beige', sections=32 if m.detail else 14)
    m.cylinder_y(fcx, 0.10, 0.03, fcz, 35.5, 'pave', sections=32 if m.detail else 14)
    # Dry-deck nozzle field + shallow basin: the water is translucent liquid (arched
    # streams, a rising centre column, spray mist), never a solid pillar.
    m.cylinder_y(fcx, 0.13, 0.08, fcz, 12.5, 'dark', sections=24 if m.detail else 10)
    m.cylinder_y(fcx, 0.21, 0.04, fcz, 9.2, 'water', sections=20 if m.detail else 10)
    _water_column(m, fcx, 0.25, fcz, 4.6, 0.24, 0.11)
    if m.detail:
        for ring_r, jet_h, count in ((3.6, 2.3, 8), (7.4, 1.35, 14)):
            for i in range(count):
                ang = i * (2 * math.pi / count)
                jx = fcx + math.cos(ang) * ring_r
                jz = fcz + math.sin(ang) * ring_r
                m.cylinder_y(jx, 0.21, 0.08, jz, 0.22, 'bronze', sections=6)
                _water_arc(m, jx, 0.29, jz, ang, jet_h, 0.9 + jet_h * 0.55)
    else:
        for i in range(6):
            ang = i * math.pi / 3.0
            _water_arc(m, fcx + math.cos(ang) * 5.0, 0.29, fcz + math.sin(ang) * 5.0, ang, 1.8, 1.6)

    for side in (-1, 1):
        crescent = []
        for ang in np.linspace(-0.95, 0.95, 9 if m.detail else 4):
            crescent.append(_ax_pt(22.0 + math.sin(ang) * 41.5, side * (math.cos(ang) * 41.5)))
        crescent.extend([
            _ax_pt(62.0, side * 56.0),
            _ax_pt(-18.0, side * 56.0),
        ])
        m.prism(crescent, 0.06, 0.24, 'beige', collide=True, cap_mat='hedge')
        if m.detail:
            for seg in range(-2, 3):
                hx, hz = _ax_pt(22.0 + seg * 11.5, side * (46.5 - abs(seg) * 1.8))
                m.cylinder_y(hx, 0.30, 0.65, hz, 2.4, 'leaf', sections=8)

    for side in (-1, 1):
        tx, tz = _ax_pt(-22.0, side * 54.0)
        _lattice_floodlight_mast(m, tx, tz)

    if m.detail:
        for side in (-1, 1):
            for along in (-56.0, -34.0, -14.0, 8.0, 36.0, 56.0):
                across = side * (18.5 if along < -8.0 else 41.5)
                lx, lz = _ax_pt(along, across)
                m.box(lx, 0.06, lz, 2.4, 0.46, 2.4, 'beige', collide=True)
                m.box(lx, 0.52, lz, 1.8, 0.22, 1.8, 'hedge')
                m.cluster_lamp(lx, 0.52, lz, height=6.6, globes=5, collide=True)

    # ------------------------------------------------------------------
    # 3. West Axial Promenade: Flagpole Plinth, Floral Parterre & Karst Stele
    # ------------------------------------------------------------------
    fpx, fpz = _ax_pt(-26.0, 0.0)
    m.pose = (fpx, 0.06, fpz, AXIS_YAW)
    for step in range(5):
        w = 6.8 - step * 0.85
        m.box(0, step * 0.18, 0, w, 0.18, w, 'red', collide=True)
    m.beam([0, 0.90, 0], [0, 21.5, 0], 0.13, 'alum', sections=8, collide=True)
    m.pose = (0.0, 0.0, 0.0, 0.0)

    pcx, pcz = _ax_pt(-58.0, 0.0)
    m.pose = (pcx, 0.06, pcz, AXIS_YAW)
    m.box(0, 0.0, 0, 19.5, 0.36, 32.0, 'beige', collide=True)
    m.box(0, 0.36, 0, 17.8, 0.16, 30.2, 'hedge' if not m.detail else 'wood')
    if m.detail:
        for sx in (-8.2, 8.2):
            m.box(sx, 0.52, 0, 1.4, 0.48, 29.6, 'hedge')
        for sz in (-14.2, 14.2):
            m.box(0, 0.52, sz, 17.8, 0.48, 1.4, 'hedge')
        m.cylinder_y(0, 0.52, 0.55, 0, 2.2, 'yellow_pave', sections=10)
        for petal in range(6):
            ang = petal * math.pi / 3.0
            m.cylinder_y(math.cos(ang) * 4.4, 0.52, 0.48, math.sin(ang) * 4.4, 2.35, 'hedge', sections=8)
    m.pose = (0.0, 0.0, 0.0, 0.0)

    if m.detail:
        for side in (-1, 1):
            for row in (-46.0, -60.0, -74.0):
                # col 26 (not 24) keeps the row -74 planters clear of the open W1/W2 stairwells.
                for col in (26.0, 36.0):
                    if side < 0 and row < -50.0:
                        continue  # OSM lawn way/679990101 covers these beds.
                    bx, bz = _ax_pt(row, side * col)
                    m.pose = (bx, 0.06, bz, AXIS_YAW)
                    m.box(0, 0.0, 0, 6.6, 0.38, 6.6, 'beige', collide=True)
                    m.box(0, 0.38, 0, 5.8, 0.24, 5.8, 'hedge')
                    m.cylinder_y(0, 0.62, 1.15, 0, 1.85, 'leaf', sections=7)
                    m.pose = (0.0, 0.0, 0.0, 0.0)

    stx, stz = _ax_pt(-84.0, 0.0)
    _karst_stele(m, stx, stz, AXIS_YAW)

    # ------------------------------------------------------------------
    # 4. Xiao Xiang Gang Underground Mall Skylights, Portals & Dome
    # ------------------------------------------------------------------
    for side in (-1, 1):
        px, pz = _ax_pt(-38.0, side * 28.0)
        _glass_pyramid(m, px, pz, AXIS_YAW, base_w=7.8, h=4.8)
    if m.detail:
        for ux, uz, uyaw in portals:
            _underground_portal(m, ux, uz, uyaw)

    dx_dome, dz_dome = _ax_pt(-32.0, -56.0)
    ico = trimesh.creation.icosphere(subdivisions=2 if m.detail else 1, radius=4.2)
    dome_v = ico.vertices.copy()
    dome_v[:, 1] = np.maximum(0.0, dome_v[:, 1] * 0.85) + 0.15
    dome_v[:, 0] += dx_dome
    dome_v[:, 2] += dz_dome
    for vertex in dome_v:
        if vertex[1] <= .15:
            vertex[1] = m.feet_at_grade([vertex])[0]-.035
    m.mesh(dome_v, ico.faces, 'glass', collide=True)
    m.cylinder_y(dx_dome, 0.06, 0.45, dz_dome, 4.4, 'dark', sections=12, collide=True)

    if m.detail:
        for side in (-1, 1):
            for along in np.linspace(-92.0, 12.0, 8):
                tx, tz = _ax_pt(along, side * 50.5)
                m.street_tree(tx, 0.08, tz, height=9.6, spread=3.8, kind='palm', collide=True)

    # ------------------------------------------------------------------
    # 5. Guilin Gymnasium (桂林市体育馆, exact OSM way/675177179)
    # ------------------------------------------------------------------
    m.prism(GYM_675177179, -2.2, 6.2, 'beige', collide=True, cap_mat='alum', footing=True)
    m.prism(GYM_675177179, 4.0, 14.6, 'alum', collide=True, cap_mat='roof')
    gcx, gcz = _ax_pt(96.5, 16.5)
    m.pose = (gcx, 0.0, gcz, AXIS_YAW)
    crown_v = [
        (-36.0, 18.6, -24.0), (36.0, 18.6, -24.0), (36.0, 18.6, 24.0), (-36.0, 18.6, 24.0),
        (-26.0, 22.6, 0.0), (26.0, 22.6, 0.0),
    ]
    m.mesh(crown_v, [[0, 4, 5], [0, 5, 1], [1, 5, 2], [2, 5, 4], [2, 4, 3], [3, 4, 0]], 'roof')

    for st in range(7):
        m.box(0, 0, 29.8 - st * 0.65, 24.0, st * 0.17 + 0.18, 0.72, 'pave', collide=True, footing=True)
    for side in (-1, 1):
        m.box(side * 13.8, 0.0, 26.5, 6.4, 20.2, 6.2, 'alum', collide=True)
        m.box(side * 13.8, 1.2, 29.7, 4.2, 3.6, 0.25, 'dark')

    # Giant dark glossy SMD LED screen + red slogan frieze + rooftop gold '体育馆'
    m.box(0, .2, 24.9, 22, 20.55, 1.7, 'alum', collide=True, footing=True)
    m.box(0, 4.8, 25.8, 19.6, 9.4, 0.85, 'dark')
    m.sign_quad(0, 5.25, 26.28, 18.4, 8.4, 'led_screen')
    m.box(0, 15.15, 25.6, 20.5, 1.45, 0.35, 'alum')
    m.sign_quad(0, 15.22, 25.82, 19.2, 1.30, 'gym_slogan')
    m.box(0, 18.6, 25.7, 9.8, 2.15, 0.28, 'dark')
    m.sign_quad(0, 18.66, 25.88, 9.5, 2.02, 'gym_title')
    m.pose = (0.0, 0.0, 0.0, 0.0)

    # ------------------------------------------------------------------
    # 6. Flanking North & South Civic/Commercial Halls + Fire Rescue Station
    # ------------------------------------------------------------------
    hcx, hcz = _ax_pt(-54.0, -76.0)
    m.pose = (hcx, 0.0, hcz, AXIS_YAW + math.pi / 2.0)
    m.box(0, -2.0, 3.5, 56.0, 22.8, 9.5, 'wood', collide=True, footing=True)
    m.box(0, 4.5, 8.35, 52.0, 14.8, 0.28, 'glass')
    m.box(0, 20.8, 3.5, 57.2, 1.8, 10.4, 'roof')
    if m.detail:
        for px in np.linspace(-24.0, 24.0, 9):
            m.box(px, 0.0, 8.45, 0.75, 20.8, 0.45, 'dark')
        m.box(4.0, 22.6, 8.0, 14.0, 1.6, 0.24, 'hedge')
    m.pose = (0.0, 0.0, 0.0, 0.0)

    m.prism(NE_HALL_1493030771, NE_HALL['base'], NE_HALL['cornice'] - NE_HALL['base'], 'white', collide=True, cap_mat='roof', footing=True)
    m.prism(NE_HALL_1493030771, NE_HALL['cornice'], NE_HALL['roof'] - NE_HALL['cornice'], 'terra', collide=False, cap_mat='roof')
    m.prism(SE_ANNEX_675106655, -2.0, 16.4, 'white', collide=True, cap_mat='roof', footing=True)

    fsx, fsz = _ax_pt(52.0, -68.0)
    _fire_station(m, fsx, fsz, AXIS_YAW + math.pi)


if __name__ == '__main__':
    export_landmark('central_square', build_central_square, reuse_atlas=True)
