"""IDOK-701: derive the four wide Shizijie corner pavements, their kerb lines and the pedestrian core.

Run once against the pinned world; writes web/src/shizijie-kerb.json, which the client (decode-time
surface patch, rail colliders, NPC core) and the landmark builders (aprons, visible rails) both read.
All coordinates are Shizijie-local metres (x east, z south).
"""
import gzip
import json
import struct
import sys
from pathlib import Path

import numpy as np
import shapely
from shapely import LineString, Point, Polygon
from shapely.ops import linemerge, unary_union

ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / 'web/src/shizijie-kerb.json'
ORIGIN = (-879.7502021582604, -169.62604470000713)
TILE = (-1024, -256)

# Corner envelope (clipped to the carriageway kerb) and the cycle-lane mouths left as asphalt.
CORNERS = {
    'sw': {
        'envelope': [(-76.3, 3.8), (-70, 7.5), (-64.5, 8.9), (-47, 10), (-30, 25), (-28, 38), (-33.5, 50), (-39.2, 51.5),
                     (-41, 48.5), (-42.5, 42), (-41, 33), (-40, 28), (-42, 23.5), (-60, 18.5), (-66.5, 18), (-75, 8.2)],
        'mouths': [[(-80, 3.2), (-79, -.1), (-73.4, .9), (-72, 4), (-64, 9.2), (-70, 7.5), (-76.3, 3.8)],
                   [(-39.2, 51.5), (-33.5, 50), (-34, 64), (-38.6, 64), (-40.4, 53.5)]],
    },
    'nw': {
        'envelope': [(-71.5, -33.2), (-73.2, -31.2), (-72.6, -27), (-69.5, -24.5), (-66.5, -23), (-62, -20), (-28, -17), (-12, -22), (-1, -34), (-2.5, -42),
                     (-7.1, -46.4), (-10, -46.4), (-16, -27), (-44, -32.5), (-56, -35), (-69, -37)],
        'mouths': [[(-7.1, -46.4), (-2.5, -42), (2, -40), (2, -54), (-4, -54), (-7, -49)]],
    },
    'se': {
        'envelope': [(-.2, 62.6), (-2.2, 60), (-5, 60.4), (-6, 52), (4, 38), (18, 30), (30, 25), (40, 24.8), (43, 29.8),
                     (41, 34.5), (14, 36.5), (10.5, 40), (1.5, 62.6)],
        'mouths': [[(-10, 70.5), (-11.5, 64), (-8, 61), (-5, 60.4), (-2.2, 60), (-.2, 62.6), (-3.2, 64.8), (-5.5, 69)],
                   [(43, 29.8), (40, 24.8), (52, 25), (52, 27.5), (49, 30.5)]],
    },
    'ne': {
        'envelope': [(30.7, -37.4), (27.3, -33.4), (24, -32), (24, -22), (30, -15), (40, -2), (46, 3.5), (52.6, 6.2), (56.6, 1.5),
                     (44, -1.6), (46, -5.5), (41, -13), (36, -21), (31.5, -24)],
        'mouths': [[(56.6, 1.5), (52.6, 6.2), (62, 10.5), (62, 4.2)],
                   [(30.7, -37.4), (27.3, -33.4), (24, -32), (24, -46), (29, -46)]],
    },
}
# The grass strip runs on to the carriageway corner around its last street tree.
VERGES = [[(-79, -.1), (-79, -3.2), (-73.2, -2.2), (-73.4, .9)]]
# Arms keep their baked cross-section: (points before the corner kerb, points after it).
ARMS = {
    'nw': ([(-98, -40), (-76.4, -35.6), (-71.9, -33.8), (-72.3, -31)], [(-7.6, -46.4), (3.9, -86.4)]),
    'ne': ([(44.2, -86.4), (31.2, -36.6)], [(55.9, 1.8), (88.5, 9.91)]),
    'se': ([(-4.97, 72), (-2.5, 64.8)], [(85.5, 40.9)]),
    'sw': ([(-102, -1)], [(-40.2, 52.3), (-49.5, 79.5)]),
}
EXTRA_RAILS = [[(108, 14.76), (111.8, 15.7), (124, 18.7)], [(103.5, 45.2), (124, 50.3)]]
RAIL_INSET = .3


def street_paths(file):
    data = gzip.decompress(Path(file).read_bytes())
    _, vertices, indices, length = struct.unpack_from('<4s3I', data)
    start = 24 + 65*65*4 + vertices*9 + indices*4
    shift = np.array(TILE) - ORIGIN
    for kind, *loops in json.loads(data[start:start+length])[1][0]:
        rings = [np.array(loop)/100 + shift for loop in loops]
        yield kind, shapely.make_valid(Polygon(rings[0], rings[1:]))


def middle(shape):
    part = max(shapely.get_parts(shape), key=lambda p: p.area)
    return Point(np.mean(np.array(part.exterior.coords[:-1]), axis=0))


def parts(shape, least=.04):
    return [p for p in shapely.get_parts(shape) if p.geom_type == 'Polygon' and p.area > least]


def build(file):
    from shizijie_underpass import STAIRWELLS, stair_opening_ring
    layers = {k: [] for k in (0, 1, 4, 5, 6)}
    stub_shapes = []
    for kind, shape in street_paths(file):
        if kind in (4, 5):
            stub_shapes.append(shape)
        if kind in layers:
            layers[kind].append(shape)
    layers = {k: unary_union(v) for k, v in layers.items()}
    # Pinholes and hairline notches in the carriageway must not pull the kerb line inward.
    layers[0] = layers[0].buffer(.6, join_style=2).buffer(-1.2, join_style=2).buffer(.6, join_style=2)
    road, walk = layers[0], layers[1].union(layers[6])
    stairs = unary_union([Polygon(stair_opening_ring(s, ORIGIN, margin=.05)) for s in STAIRWELLS])
    out = {'cuts': [], 'pave': [], 'road': [], 'verge': [], 'rails': [], 'core': []}
    kerbs = {}
    for key, corner in CORNERS.items():
        envelope = Polygon(corner['envelope'])
        out['cuts'].append([list(p) for p in corner['envelope']])
        # Snap shut slivers that a digitised edge leaves beside the carriageway.
        pave = envelope.difference(road).difference(stairs)
        pave = unary_union([p for p in parts(pave, 2)])
        stubs = unary_union([s for s in stub_shapes if envelope.contains(middle(s))])
        gap = pave.difference(walk).difference(stubs).buffer(-.02).buffer(.02)
        # Lap the neighbouring paving so no hairline of landmark plaza is left standing in the joint.
        gap = gap.buffer(.06, join_style=2).difference(road).difference(stairs).difference(layers[6])
        mouths = unary_union([Polygon(m) for m in corner['mouths']]).difference(road).difference(walk).difference(
            layers[4].union(layers[5]).difference(envelope)).difference(envelope).buffer(-.02).buffer(.02)
        out['pave'] += [ring(p) for p in parts(gap)]
        out['road'] += [ring(p) for p in parts(mouths)]
        outside = road.union(mouths).buffer(.06)
        kerb = linemerge(shapely.get_parts(pave.exterior.intersection(outside)).tolist() if pave.geom_type == 'Polygon'
                         else shapely.get_parts(unary_union([p.exterior for p in pave.geoms]).intersection(outside)).tolist())
        lines = sorted(shapely.get_parts(kerb), key=lambda l: -l.length)
        before, after = ARMS[key]
        line = join([l for l in lines if l.length > 1.5], Point(before[-1]))
        kerbs[key] = line
        solid = pave.union(walk)
        rail = LineString(line).simplify(.12)
        rail = max(shapely.get_parts(rail.parallel_offset(RAIL_INSET, inside_side(rail, solid), join_style=2)), key=lambda l: l.length)
        coords = list(rail.coords)
        if Point(coords[0]).distance(Point(before[-1])) > Point(coords[-1]).distance(Point(before[-1])):
            coords.reverse()
        out['rails'].append(rounded([*before, *coords, *after]))
        kerbs[key] = list(LineString(line).simplify(.12).coords)
        print(key, 'pave', round(gap.area, 1), 'mouth', round(mouths.area, 1), 'kerb', [round(l.length, 1) for l in lines])
    taken = unary_union(list(layers.values()))
    out['verge'] = [ring(p) for v in VERGES for p in parts(Polygon(v).difference(taken).buffer(-.02).buffer(.02))]
    out['rails'] += [rounded(r) for r in EXTRA_RAILS]
    core = [(-6.3, -46.2), *kerbs['nw'][::-1], (-72, -31), (-71.6, -33.4), (-76.1, -34.6), (-102, -39.5), (-102, -.5), (-76.3, 3.3), *kerbs['sw'], (-39, 52.3), (-48.9, 81), (-10, 82), (-3.2, 64.5),
            *kerbs['se'], (85, 40.2), (85, 9.8), (55.5, 2.5), *kerbs['ne'][::-1], (30.4, -36.6), (43.3, -86.5), (4.6, -86.5)]
    core = Polygon(core)
    print('core valid', core.is_valid, round(core.area), shapely.is_valid_reason(core))
    out['core'] = rounded(core.exterior.coords[:-1])
    OUTPUT.write_text(json.dumps(out, separators=(',', ':')) + '\n')


def patch_paths(paths, origin):
    """Same surface patch as web/src/shizijie-kerb.ts, on tile-local centimetre rings."""
    if tuple(origin) != TILE:
        return paths
    data = json.loads(OUTPUT.read_text())
    shift = np.array(ORIGIN) - TILE
    envelopes = [Polygon(np.array(e) + shift) for e in data['cuts']]
    # Re-kind in place: manifest roadbeds and grade-separated ranges refer to path indices.
    kept = [[1, *p[1:]] if p[0] in (4, 5) and any(
        e.contains(Point(np.mean(np.array(p[1])/100, axis=0))) for e in envelopes) else p for p in paths]
    local = lambda shape: [np.round((np.array(r) + shift)*100).astype(int).tolist() for r in shape]
    return [*kept, *([1, *local(s)] for s in data['pave']), *([0, *local(s)] for s in data['road']), *([4, *local(s)] for s in data['verge'])]


def join(lines, start):
    here, todo, coords = start, list(lines), []
    while todo:
        best = min(todo, key=lambda l: min(here.distance(Point(l.coords[0])), here.distance(Point(l.coords[-1]))))
        todo.remove(best)
        c = list(best.coords)
        if here.distance(Point(c[-1])) < here.distance(Point(c[0])):
            c.reverse()
        coords += c
        here = Point(c[-1])
    return coords


def inside_side(line, solid):
    left = line.parallel_offset(RAIL_INSET, 'left').intersection(solid).length
    right = line.parallel_offset(RAIL_INSET, 'right').intersection(solid).length
    return 'left' if left > right else 'right'


def rounded(points):
    return [[round(float(x), 2), round(float(z), 2)] for x, z in points]


def ring(poly):
    return [rounded(poly.exterior.coords[:-1]), *[rounded(r.coords[:-1]) for r in poly.interiors]]


if __name__ == '__main__':
    build(sys.argv[1] if len(sys.argv) > 1 else ROOT / 'public/world/101_38.glc')
