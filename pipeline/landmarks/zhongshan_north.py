"""桂林市中山中学（城北校区） `way/978095574` — massing-level campus (IDOK-668).

Footprints, track, pitches and campus outline are OSM geometry checked building by building against
Esri World Imagery (2025-03-25); see docs/layout/zhongshan-north.md. Floor counts are estimates from the
relative roof lean in that image. The gate is a closed generalized portal at the mapped opening on 春江北路:
no lettering, guard room, turnstile, camera or interior. Paving follows the terrain triangles exactly.
"""
import math
import sys
from pathlib import Path

import numpy as np
import shapely
import shapely.affinity
import shapely.ops
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from osm_campus import palette, signs
from school_kit import export_school_glb, mrr_stats
from seam_streets import Streets

PALETTE = palette(wall_main='#e9e3d6', wall_sub='#d8cfbd', wall_accent='#b9b4a8', wall_base='#9a958b',
                  win_frame='#e9e6de', roof_tile='#c9c5ba',
                  pave_dark='#b3afa5', has_ac=False)
SIGNS = signs('', '', '')  # no school name, motto or plaque is drawn

CAMPUS = [(-62.29, -93.17), (-76.72, -86.44), (-138.29, 79.86), (-131.88, 89.99), (79.27, 81.43), (99.17, 67.67), (140.3, -25.32)]
# OSM way/1474631007 crosses the east boundary here.
GATE = (123.0, 11.9)
GATE_WIDTH = 8.0

# (OSM id, estimated floors, floor height, roof, ring). Teaching blocks split relation/20180541 at its bends.
TEACHING = [(-10.73, -26.67), (32.73, -11.88), (30.37, -4.27), (42.77, .15), (45.83, -7.31), (99.74, 13.16),
            (94.86, 26.44), (84.69, 22.15), (71.19, 57.28), (27.86, 41.38), (-28.13, 19.94)]
COURTYARD = [(3.17, -6.72), (-4.73, 14.55), (18.49, 23.05), (16.86, 27.46), (31.33, 32.75), (32.79, 28.78), (70., 42.39), (78.06, 20.68)]
BUILDINGS = [
    ('relation/20180541', 5, 3.4, 'flat', [(-10.73, -26.67), (32.73, -11.88), (30.37, -4.27), (27.65, 2.26), (3.17, -6.72), (-4.73, 14.55), (-28.13, 19.94)]),
    ('relation/20180541', 4, 3.4, 'flat', [(30.37, -4.27), (42.77, .15), (40.2, 6.83), (27.65, 2.26)]),
    ('relation/20180541', 5, 3.4, 'flat', [(42.77, .15), (45.83, -7.31), (99.74, 13.16), (94.86, 26.44), (84.69, 22.15), (78.06, 20.68), (40.2, 6.83)]),
    ('relation/20180541', 4, 3.4, 'flat', [(84.69, 22.15), (71.19, 57.28), (70., 42.39), (78.06, 20.68)]),
    ('relation/20180541', 5, 3.4, 'flat', [(-28.13, 19.94), (-4.73, 14.55), (18.49, 23.05), (16.86, 27.46), (31.33, 32.75), (27.86, 41.38)]),
    ('relation/20180541', 5, 3.4, 'flat', [(27.86, 41.38), (31.33, 32.75), (32.79, 28.78), (70., 42.39), (71.19, 57.28)]),
    ('way/1474631003', 4, 3.4, 'flat', [(-53.11, 47.77), (-51.72, 81.19), (-1.81, 79.15), (-3.2, 45.72)]),
    ('way/1474631004', 3, 3.2, 'flat', [(26.65, 69.3), (27.26, 81.15), (58.55, 79.57), (57.94, 67.72)]),
    ('way/1474631008', 3, 3.6, 'flat', [(2.87, -69.39), (-6.24, -45.03), (23.06, -34.21), (32.17, -58.57)]),
    ('way/1474631009', 3, 3.4, 'flat_pergola', [(40.91, -54.13), (33.15, -33.99), (74.4, -18.32), (82.16, -38.46)]),
    ('way/1474631010', 3, 3.4, 'flat_pergola', [(89.89, -38.84), (82.29, -18.78), (121.13, -4.29), (128.73, -24.37)]),
    ('way/1474631002', 1, 3.2, 'flat', [(-67.15, 74.62), (-67.12, 84.32), (-63.09, 84.31), (-63.11, 74.6)]),
    ('way/1474631005', 1, 3.2, 'flat', [(87.2, 61.61), (96.69, 62.57), (95.84, 70.93), (83.06, 69.64), (83.79, 62.6), (86.65, 62.88)]),
]
PORTAL = [(116.15, 3.81), (106.9, 28.15), (110.99, 29.68), (120.24, 5.34)]  # way/1474631006 「东门」
TRACK = [(-18.64, -72.41), (-66.08, 54.41), (-73.48, 51.77), (-70.57, 44.06), (-75.42, 45.74), (-81.48, 46.35), (-86.34, 46.35), (-93.73, 45.39), (-99.55, 42.26), (-103.07, 39.85), (-106.83, 35.76), (-108.81, 31.77), (-111.11, 26.86), (-111.87, 21.33), (-111.81, 15.39), (-111.69, 12.82), (-113.76, 12.3), (-78.85, -81.91), (-75.73, -80.56), (-73.56, -82.03), (-71.03, -83.55), (-66.9, -85.46), (-62.37, -86.72), (-57.28, -87.54), (-54.49, -87.83), (-51.61, -87.67), (-47.24, -86.52), (-44.68, -85.65), (-41.76, -84.18), (-38.8, -82.03), (-34.53, -78.18), (-32.44, -75.23), (-30.44, -72.06), (-28.52, -68.97), (-28., -67.82), (-25.16, -75.12)]
FIELD = [(-75.83, -64.66), (-103.79, 9.98), (-62.11, 25.51), (-34.1, -49.28)]
COURTS = [[(-124.92, 56.03), (-125.02, 83.95), (-109.5, 84.01), (-109.4, 56.08)],
          [(-106.26, 56.47), (-106.36, 84.4), (-90.83, 84.46), (-90.74, 56.53)],
          [(-88.31, 56.58), (-88.41, 84.5), (-72.9, 84.56), (-72.8, 56.64)]]
RING_ROAD = [(108.46, 6.57), (74.28, -5.99), (24.82, -24.17), (-9.78, -36.89), (-14.59, -35.46), (-38.11, 28.73),
             (-36.03, 30.63), (63.51, 65.74), (70.86, 66.85), (81.26, 61.77), (90.38, 55.1), (108.46, 6.57)]
# Blue canopy beside the home straight: visible in the image, absent from OSM; traced and un-leaned.
STAND = ((-20.8, -43.), (-46.8, 29.))
STAND_DEPTH = 7.2


class Grade:
    """Campus ground. Pavement around the campus is packed 0.3–1.7 m above the terrain, so the model banks up
    from the terrain to the pavement along the wall and at the gate. Away from both it is the bare terrain."""
    BANK, REACH = 6., 3.6
    AXIS = np.array([-.939, -.343])  # OSM way/1474631007 heading into the campus

    def __init__(self, b, fence, streets, pavement):
        self.terrain, self.fence, self.ring = b.ground, fence, fence.exterior
        surf, count = b.surface, math.ceil(self.ring.length / 2)
        self.step = self.ring.length / count
        rise = np.zeros(count)
        here = [self.ring.interpolate(i * self.step) for i in range(count)]
        for i, point in enumerate(here):
            near = pavement.intersection(point.buffer(self.REACH))
            if not near.is_empty:
                at = shapely.ops.nearest_points(point, near)[1]
                way = np.array([at.x - point.x, at.y - point.y])
                way = way / max(np.linalg.norm(way), 1e-6) * .15
                height = streets.at(at.x + way[0] + surf.x, at.y + way[1] + surf.z)[0] - surf.y
                rise[i] = max(0., height - b.ground(point.x, point.y))
        # Run out along the wall at 1:6 where the pavement turns away.
        for _ in range(2):
            for order in (range(count), range(count - 1, -1, -1)):
                for i in order:
                    side = (i - 1) % count if order.step > 0 else (i + 1) % count
                    rise[i] = max(rise[i], rise[side] - self.step / 6)
        self.top = np.array([b.ground(p.x, p.y) for p in here]) + rise
        self.rise = rise
        gate = np.array(GATE) - self.AXIS * 2
        self.gate_top = streets.at(gate[0] - self.AXIS[0] * 1.5 + surf.x, gate[1] - self.AXIS[1] * 1.5 + surf.z)[0] - surf.y
        apron = LineString([np.array(GATE) - self.AXIS * 6, np.array(GATE) + self.AXIS * 42]).buffer(20, cap_style=2)
        low = [LineString([here[i], here[(i + 1) % count]]).buffer(self.BANK + .4) for i in range(count) if max(rise[i], rise[(i + 1) % count]) > .01]
        self.zone = unary_union([apron, *low])

    def along(self, values, x, z):
        at = self.ring.project(Point(x, z)) / self.step
        i = int(at) % len(values)
        return values[i] + (values[(i + 1) % len(values)] - values[i]) * (at - int(at))

    def __call__(self, x, z):
        terrain = self.terrain(x, z)
        point = Point(x, z)
        if not self.zone.intersects(point):
            return terrain
        away = self.ring.distance(point) if self.fence.contains(point) else 0.
        height = terrain
        if self.along(self.rise, x, z) > .005:
            height = max(height, terrain + (self.along(self.top, x, z) - terrain) * max(0., 1 - max(0., away - .3) / self.BANK))
        offset = np.array([x, z]) - GATE
        into, side = float(offset @ self.AXIS), abs(float(offset @ [-self.AXIS[1], self.AXIS[0]]))
        weight = min(1., max(0., (42 - into) / 24)) * min(1., max(0., (20 - side) / 5.5))
        return max(height, terrain + (self.gate_top - terrain) * weight)


def drape(b, grade, shape, region, lift=.03):
    """Cover `shape` with pieces of the rendered terrain triangles (2 m cells on the banks): nothing dips or floats."""
    surf = b.surface
    world, ox, oz = surf.surface, surf.x, surf.z
    if shape.is_empty:
        return
    u0, v0, u1, v1 = b.atlas._rect_uv_bounds(region, pad_px=4.)
    x0, z0, x1, z1 = shape.bounds

    def cells(part, step):
        if part.is_empty:
            return
        a0, c0, a1, c1 = part.bounds
        shapely.prepare(part)
        for i in range(math.floor((a0 + ox) / step), math.floor((a1 + ox) / step) + 1):
            for j in range(math.floor((c0 + oz) / step), math.floor((c1 + oz) / step) + 1):
                cx, cz = i * step - ox, j * step - oz
                p, q, r, t = (cx, cz), (cx + step, cz), (cx, cz + step), (cx + step, cz + step)
                for tri in (Polygon((p, q, r)), Polygon((q, t, r))):
                    if part.intersects(tri):
                        yield part.intersection(tri)

    stride = world.tile((math.floor(ox / world.size) * world.size, math.floor(oz / world.size) * world.size))[2]
    for banked, part, step in ((False, shape.difference(grade.zone), stride), (True, shape.intersection(grade.zone), 2)):
        for cell in cells(part, step):
            for piece in shapely.get_parts(shapely.constrained_delaunay_triangles(cell)):
                if piece.area < .004:
                    continue
                pts = [(x, grade(x, z) + lift, z) for x, z in list(piece.exterior.coords)[:3]]
                p, q, r = pts
                if (q[2] - p[2]) * (r[0] - p[0]) - (q[0] - p[0]) * (r[2] - p[2]) < 0:
                    pts.reverse()
                base = len(b.atlas.v)
                for x, y, z in pts:
                    b.atlas.v.append((x, y, z))
                    b.atlas.uv.append((u0 + (u1 - u0) * (x - x0) / max(x1 - x0, 1), v0 + (v1 - v0) * (z - z0) / max(z1 - z0, 1)))
                b.atlas.f.append((base, base + 1, base + 2))
                if b.collide and banked and max(y - b.ground(x, z) for x, y, z in pts) > lift + .02:
                    base = len(b.hit_v)
                    b.hit_v.extend(pts)
                    b.hit_f.append((base, base + 1, base + 2))


def streets_inside(b, streets, area):
    """Packed public pavement around the mapped boundary, and the two packed spurs inside it."""
    surf = b.surface
    size = surf.surface.size
    x0, z0, x1, z1 = area.bounds
    edge, spurs = [], []
    campus = Polygon(CAMPUS)
    for tx in range(math.floor((x0 + surf.x) / size), math.floor((x1 + surf.x) / size) + 1):
        for tz in range(math.floor((z0 + surf.z) / size), math.floor((z1 + surf.z) / size) + 1):
            tree, kinds, _ = streets.tile((tx * size, tz * size))
            for shape, kind in zip(tree.geometries, kinds):
                shape = shapely.affinity.translate(shapely.make_valid(shape), -surf.x, -surf.z)
                if shape.intersects(area):
                    (spurs if kind == 0 and campus.contains(shape.representative_point()) else edge).append(shape)
    return unary_union(edge), unary_union(spurs)


def oriented(b, cx, cz, yaw):
    b.pose = (cx, 0., cz, yaw)


def stand(b):
    (ax, az), (cx, cz) = STAND
    length = math.dist(*STAND)
    yaw = math.atan2(-(cz - az), cx - ax)
    bays = 18
    step = length / bays
    for i in range(bays):
        t = (i + .5) / bays
        mx, mz = ax + (cx - ax) * t, az + (cz - az) * t
        c, s = math.cos(yaw), math.sin(yaw)
        corners = [b.ground(mx + u * c + v * s, mz - u * s + v * c) for u in (-step / 2, step / 2) for v in (-3, 0, 3)]
        low, high = min(corners), max(corners)
        oriented(b, mx, mz, yaw)
        for tier in range(3):  # local +z faces the track
            b.box(0, low - .04, -1.6 + tier * 1.1 - 1.1, step + .01, high - low + .04 + .4 * (3 - tier), 1.1, 'pave_grey', collide=True)
        if i % 3 == 0 and b.lod < 2:
            for v in (-3., 2.6):
                px, pz = mx + v * s, mz + v * c
                g = b.ground(px, pz)
                b.box(0, g - .04, v, .22, low + 4.3 - g, .22, 'white', collide=True)
        b.box(0, low + 4.2, 0, step + .02, .14, STAND_DEPTH, 'roof_blue', cap_region='roof_blue', bottom=True)
        b.pose = (0., 0., 0., 0.)


def portal(b, grade):
    """Closed, unlettered frame on the mapped 「东门」 footprint: cream fluted beam with one red field."""
    cx, cz, length, width, ang = mrr_stats(PORTAL)
    yaw = math.atan2(-(PORTAL[1][1] - PORTAL[0][1]), PORTAL[1][0] - PORTAL[0][0])
    c, s = math.cos(yaw), math.sin(yaw)
    half = length / 2
    ends = (-half + 1.5, -5., 5., half - 1.5)
    top = max(grade(cx + u * c, cz - u * s) for u in ends) + 5.2
    oriented(b, cx, cz, yaw)
    for u in ends:
        low = min(b.ground(cx + (u + du) * c + dv * s, cz - (u + du) * s + dv * c) for du in (-1.4, 1.4) for dv in (-width / 2, width / 2))
        b.box(u, low - .04, 0, 2.6, top - low + .04, width - .1, 'cream', cap_region='white', collide=True)
    b.box(0, top, 0, length, 1.8, width, 'cream', cap_region='white', bottom=True)
    b.box(0, top + 1.8, 0, 9.6, 1.5, width * .6, 'cinnabar', cap_region='white')
    if b.detail:
        for side in (-1, 1):
            for k in range(int(length / .8)):
                b.box(-half + .4 + k * .8, top + .2, side * (width / 2 + .06), .3, 1.4, .12, 'white')
    b.pose = (0., 0., 0., 0.)
    # Both side openings are closed by railings, the middle one by the leaf gate.
    for lo, hi, gate in ((ends[0], ends[1], False), (ends[1], ends[2], True), (ends[2], ends[3], False)):
        mid, clear = (lo + hi) / 2, hi - lo - 2.6
        gx, gz = cx + mid * c, cz - mid * s
        oriented(b, gx, gz, yaw)
        if clear > .8:
            b.retractable_gate(clear, gate_h=1.6 if gate else 2.1, y0=grade(gx, gz), iron_grille=not gate)
        b.pose = (0., 0., 0., 0.)


def build(b):
    campus = Polygon(CAMPUS)
    streets = Streets(b.surface.surface)
    edge, spurs = streets_inside(b, streets, campus.buffer(8))
    fence = campus.difference(edge.buffer(.5)).buffer(-.6).buffer(.6)
    fence = max(shapely.get_parts(fence), key=lambda p: p.area).simplify(.25)
    grade = Grade(b, fence, streets, edge)
    ring = b._clean_ring_ccw(list(fence.exterior.coords)[:-1])
    gate_point = Point(GATE)
    index = min(range(len(ring)), key=lambda i: LineString([ring[i], ring[(i + 1) % len(ring)]]).distance(gate_point))
    p0, p1 = np.array(ring[index]), np.array(ring[(index + 1) % len(ring)])
    length = np.linalg.norm(p1 - p0)
    centre = float((np.array(GATE) - p0) @ (p1 - p0) / length ** 2)
    half = (GATE_WIDTH / 2 + 1.4) / length
    terrain_ground = b.ground
    b.ground = grade
    b.perimeter_fence(ring, gate_edge=index, gate_t0=centre - half, gate_t1=centre + half, wall_h=2.3,
                      base_reg='wall_base', post_reg='white', drop_steep_bays=True)
    b.ground = terrain_ground
    # Footing from the bank down to the terrain.
    count = math.ceil(fence.exterior.length / 2)
    marks = [np.array(fence.exterior.interpolate(i / count, normalized=True).coords[0]) for i in range(count)]
    for a, c in zip(marks, marks[1:] + marks[:1]):
        tops, feet = [grade(*a), grade(*c)], [b.ground(*a), b.ground(*c)]
        if max(t - f for t, f in zip(tops, feet)) > .06:
            b._sloped_beam(tuple(a), feet[0] - .04, tops[0] + .02, tuple(c), feet[1] - .04, tops[1] + .02, .3, 'wall_base', 'wall_base')
    q = p0 + (p1 - p0) * centre
    yaw = math.atan2(-(p1[1] - p0[1]), p1[0] - p0[0])
    oriented(b, *q, yaw)
    for side in (-1, 1):
        u = side * (GATE_WIDTH / 2 + .7)
        spot = q[0] + u * math.cos(yaw), q[1] - u * math.sin(yaw)
        g = b.ground(*spot)
        b.box(u, g - .04, 0, 1.2, grade(*spot) - g + 3.2, 1.2, 'cream', cap_region='white', collide=True)
    b.retractable_gate(GATE_WIDTH, gate_h=1.6, y0=grade(*q))
    b.pose = (0., 0., 0., 0.)

    footprints = unary_union([Polygon(r) for *_, r in BUILDINGS])
    track, field = Polygon(TRACK), Polygon(FIELD)
    courts = [Polygon(r) for r in COURTS]
    yard = Polygon(COURTYARD).buffer(-1.6).difference(footprints.buffer(.4))
    road = LineString(RING_ROAD).buffer(2., cap_style=2).union(LineString([RING_ROAD[0], GATE]).buffer(3., cap_style=2))
    inside = fence.buffer(-.2)
    sports = unary_union([track, *courts])
    road = road.intersection(inside).difference(unary_union([footprints, spurs, sports]))
    # West and north verges are planted in the image.
    verge = inside.difference(fence.buffer(-5)).difference(unary_union([footprints.buffer(1), sports.buffer(1), road, spurs]))
    verge = verge.difference(Point(GATE).buffer(13)).difference(Polygon(PORTAL).buffer(3))
    turf = [field]
    # Strip between the wall and the pavement outside, where the bank meets it.
    outer = unary_union([LineString([marks[i], marks[(i + 1) % count]]).buffer(grade.REACH) for i in range(count)
                         if grade.along(grade.rise, *marks[i]) > .12]).difference(fence.buffer(-.2)).difference(edge)
    outer = outer.intersection(edge.buffer(grade.REACH)).buffer(-.05).buffer(.05)
    mouth = outer.intersection(LineString([np.array(GATE) - Grade.AXIS * 6, GATE]).buffer(7, cap_style=2))
    grade.zone = grade.zone.union(outer)
    green = unary_union([verge, yard, outer.difference(mouth)])
    pave = inside.difference(unary_union([footprints, sports, road, spurs, green]))
    drape(b, grade, pave, 'pave_grey')
    drape(b, grade, road.union(mouth), 'pave_road')
    drape(b, grade, green, 'lawn')
    lanes = []
    if b.detail:
        # 300 m track: lane lines are insets of the mapped kerb line.
        kerb = Polygon(INNER)
        lanes = [kerb.buffer(1.22 * n).exterior.buffer(.05) for n in range(1, 5)]
        lanes = [line.intersection(track) for line in lanes]
    lines = unary_union(lanes) if lanes else Polygon()
    marks = field.exterior.buffer(.08).intersection(field) if b.detail else Polygon()
    if b.detail:
        a, c, d, e = map(np.array, FIELD)
        marks = marks.union(LineString([(a + c) / 2, (d + e) / 2]).buffer(.07)).union(
            Point(*((a + c + d + e) / 4)).buffer(6).exterior.buffer(.07)).intersection(field)
    drape(b, grade, track.difference(unary_union([field, lines, footprints])), 'track_red')
    drape(b, grade, lines, 'white')
    for shape in turf:
        a, c, d, e = map(np.array, FIELD)
        for k in range(8):
            t0, t1 = k / 8, (k + 1) / 8
            stripe = Polygon([a + (c - a) * t0, e + (d - e) * t0, e + (d - e) * t1, a + (c - a) * t1])
            drape(b, grade, stripe.intersection(shape).difference(marks), 'turf_a' if k % 2 else 'turf_b')
    drape(b, grade, marks, 'white')
    for court in courts:
        a, c, d, e = (np.array(p) for p in list(court.exterior.coords)[:4])
        inner = court.buffer(-1., join_style=2)
        line = Polygon()
        if b.detail:
            line = unary_union([inner.exterior.buffer(.06), LineString([(a + c) / 2, (d + e) / 2]).buffer(.06).intersection(inner)])
        drape(b, grade, court.difference(inner).difference(line), 'track_red')
        drape(b, grade, inner.difference(line), 'court_a')
        drape(b, grade, line, 'white')
        if b.lod < 2:
            for end, other in (((a + e) / 2, (c + d) / 2), ((c + d) / 2, (a + e) / 2)):
                way = (other - end) / np.linalg.norm(other - end)
                x, z = end + way * .9
                from school_kit import make_hoop_template
                yaw = math.atan2(-way[1], way[0])
                b.add_instance(f'hoop_{b.lod}', lambda l=b.lod: make_hoop_template(lod=l), x, b.ground(x, z), z, yaw=yaw, use_pose=False)

    # Walls standing on the bank start from the bank, so the pavement outside meets the plinth.
    b.ground = grade
    for index, (source, floors, height, roof, outline) in enumerate(BUILDINGS):
        extra = {} if floors <= 2 else dict(parapet_reg='wall_accent', top_parapet_reg='white')
        b.footprint_building(outline, bid=f'B{index + 1}', source_id=source, floors=floors, floor_h=height, roof=roof,
                             instanced_windows=False, low_plinth=True, **extra)
    b.ground = terrain_ground
    portal(b, grade)
    stand(b)

    (ax, az), (cx, cz) = STAND
    blocked = unary_union([footprints.buffer(3.2), sports.buffer(2.5), road.buffer(1.5), spurs.buffer(2), Point(GATE).buffer(14),
                           Polygon(PORTAL).buffer(4), grade.zone, LineString([(ax, az), (cx, cz)]).buffer(6)])
    free = fence.buffer(-2.2).difference(blocked)
    count = 0
    for row, z in enumerate(np.arange(-92, 92, 10.5)):
        for x in np.arange(-136 + 5 * (row % 2), 140, 10.5):
            x_, z_ = x + math.sin(x * 12.9 + z * 78.2) * 2, z + math.cos(x * 39.3 + z * 11.1) * 2
            if count < 60 and free.contains(Point(x_, z_)):
                b.tree(x_, z_, species=('camphor', 'osmanthus', 'camphor', 'banyan')[count % 4], scale=.8 + .08 * (count % 3), yaw=x * .37 + z * .21)
                count += 1


INNER = [(-76.27, -63.73), (-103.79, 9.98), (-104.99, 13.16), (-105.71, 17.21), (-105.71, 20.62), (-104.91, 25.47), (-103.12, 29.01), (-101.07, 32.38), (-99.23, 34.1), (-97.23, 35.83), (-95.86, 36.82), (-94.44, 37.71), (-90.73, 39.23), (-86.89, 40.17), (-82.4, 40.44), (-77.91, 39.75), (-73.69, 38.34), (-70.84, 36.71), (-67.83, 34.3), (-64.76, 31.31), (-63.23, 28.58), (-62.11, 25.51), (-61.81, 24.71), (-34.1, -49.28), (-33.05, -53.68), (-32.36, -57.93), (-33.05, -61.71), (-35.9, -68.62), (-39.43, -73.34), (-43.71, -76.59), (-44.6, -77.17), (-46.98, -78.37), (-50.52, -79.1), (-54.32, -79.62), (-58.27, -79.52), (-61.65, -78.84), (-66.88, -76.85), (-70.31, -74.13), (-73.16, -70.3), (-75.83, -64.66)]


if __name__ == '__main__':
    export_school_glb('zhongshan_north', PALETTE, SIGNS, build, seed=2101)
