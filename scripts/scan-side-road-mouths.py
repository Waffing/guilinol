"""IDOK-772: find side roads whose asphalt stops at a main road's roadside strips.

OSM often ends a side way a few metres short of the main road, so the bake never joins them: the main road's
sidewalk, cycle lane and planter strip run straight across the mouth and the side road looks like a dead end.
This scan reads a built world (road graph + GL04 street paths) and lists every such mouth for
web/src/side-road-mouths.ts, which cuts the strips and paves the mouth at runtime.

    uv run --no-project --with shapely python scripts/scan-side-road-mouths.py public/world web/src/side-road-mouths.json

A mouth qualifies when, walking from a dead-end node along its way:
  * the side road's own asphalt covers the node;
  * the asphalt is followed by at most 2 m of bare ground and then only roadside strips
    (sidewalk 1, verge 4, cycle 5, tactile 6), at most 16 m in total;
  * asphalt resumes for at least 1.5 m, and a non-service motor road runs there across the side road's
    direction at about the same height.
"""
import glob
import gzip
import json
import math
import re
import struct
import sys
from collections import defaultdict

from shapely import STRtree
from shapely.geometry import LineString, Point, Polygon

STEP = .25
BAND = {1, 4, 5, 6}
MAX_LEAD_M = 2
MAX_GAP_M = 16
# Airport car-park aisles end at the terminal kerb by design.
SKIP_MAIN_STREETS = {'接客通道', '送客通道'}
# 山水大道 junction: this "mouth" is the refuge island between two zebras.
SKIP_NODES = {14138855977}

world = sys.argv[1]
target = sys.argv[2]
manifest = json.load(open(f'{world}/manifest.json'))
chunks = {(int(c['x']), int(c['z'])): c['file'] for c in manifest['chunks']}

lanes, nodes = {}, {}
for path in glob.glob(f'{world}/roads/*.json.gz'):
    if not re.search(r'/-?\d+_-?\d+\.json\.gz$', path):
        continue
    cell = json.load(gzip.open(path))
    for node in cell['nodes']:
        nodes[node['id']] = node
    for lane in cell['lanes']:
        lanes[lane['id']] = lane
adj = defaultdict(dict)
edge_lanes = defaultdict(list)
for lane in lanes.values():
    edge_lanes[frozenset((lane['from'], lane['to']))].append(lane)
for lane in lanes.values():
    if lane['kind'] == 'motor' and lane['from'] in nodes and lane['to'] in nodes:
        adj[lane['from']][lane['to']] = lane
        adj[lane['to']][lane['from']] = lane

tiles = {}


def tile(tx, tz):
    if (tx, tz) in tiles:
        return tiles[tx, tz]
    found = None
    name = chunks.get((tx, tz))
    if name:
        data = open(f'{world}/{name}', 'rb').read()
        if data[:2] == b'\x1f\x8b':
            data = gzip.decompress(data)
        vertices, count, collision = struct.unpack('<3I', data[4:16])
        offset = 24 + 8450 * 2 + vertices * 9 + count * 4
        paths = json.loads(data[offset:offset + collision])[1][0]
        polygons, kinds = [], []
        for kind, *rings in paths:
            try:
                shape = Polygon([(x / 100 + tx, z / 100 + tz) for x, z in rings[0]],
                                [[(x / 100 + tx, z / 100 + tz) for x, z in ring] for ring in rings[1:]])
                if not shape.is_valid:
                    shape = shape.buffer(0)
            except Exception:
                continue
            polygons.append(shape)
            kinds.append(kind)
        found = (STRtree(polygons), polygons, kinds)
    tiles[tx, tz] = found
    return found


def code(x, z):
    found = tile(math.floor(x / 256) * 256, math.floor(z / 256) * 256)
    if not found:
        return '?'
    point = Point(x, z)
    kinds = {found[2][i] for i in found[0].query(point) if found[1][i].contains(point)}
    if not kinds:
        return '.'
    if 0 in kinds:
        return '#'
    return 'b' if kinds & BAND else 'x'


def asphalt_reach(x, z, nx, nz):
    reach = 0
    for i in range(1, 40):
        if code(x + nx * i * STEP, z + nz * i * STEP) != '#':
            break
        reach = i * STEP
    return reach


edges = {}
for a, near in adj.items():
    for b, lane in near.items():
        edges[tuple(sorted((a, b)))] = lane
edge_list = list(edges.items())
edge_lines = [LineString([(nodes[a]['x'], nodes[a]['z']), (nodes[b]['x'], nodes[b]['z'])]) for (a, b), _ in edge_list]
edge_tree = STRtree(edge_lines)

mouths = []
for node_id, near in sorted(adj.items()):
    if len(near) != 1 or node_id in SKIP_NODES:
        continue
    other, lane = next(iter(near.items()))
    node, prev = nodes[node_id], nodes[other]
    dx, dz = node['x'] - prev['x'], node['z'] - prev['z']
    length = math.hypot(dx, dz)
    if length < 1:
        continue
    ux, uz = dx / length, dz / length
    nx, nz = -uz, ux
    stations = [i * STEP for i in range(-16, 121)]
    walk = ''.join(code(node['x'] + ux * s, node['z'] + uz * s) for s in stations)
    if walk[12] != '#':
        continue
    i = 16
    while i < len(walk) and walk[i] == '#':
        i += 1
    j = i
    while j < len(walk) and walk[j] in '.b':
        j += 1
    if i >= len(walk) or j >= len(walk) or walk[j] != '#' or walk[j:j + 6] != '######':
        continue
    gap = walk[i:j]
    lead = (len(gap) - len(gap.lstrip('.'))) * STEP
    if 'b' not in gap or lead > MAX_LEAD_M or gap.count('.') * STEP > MAX_LEAD_M + .5:
        continue
    s0, s1 = stations[i], stations[j]
    if s1 - s0 > MAX_GAP_M:
        continue
    probe = Point(node['x'] + ux * (s1 + 1), node['z'] + uz * (s1 + 1))
    best = None
    for k in edge_tree.query(probe.buffer(16)):
        (a, b), main = edge_list[k]
        if node_id in (a, b) or other in (a, b) or main['cls'] == 'service':
            continue
        line = edge_lines[k]
        distance = line.distance(probe)
        if distance > 16:
            continue
        A, B = nodes[a], nodes[b]
        tx, tz = B['x'] - A['x'], B['z'] - A['z']
        tl = math.hypot(tx, tz)
        if tl < .5 or abs(tx * ux + tz * uz) / tl > .8:
            continue
        y = A['y'] + (B['y'] - A['y']) * line.project(probe, normalized=True)
        if abs(y - node['y']) > 2.5:
            continue
        if best is None or distance < best[0]:
            best = (distance, main, (tx / tl, tz / tl))
    if not best or best[1]['street'] in SKIP_MAIN_STREETS:
        continue
    left = right = 0
    for back in (1.5, 2.5, 3.5):
        cx, cz = node['x'] + ux * (s0 - back), node['z'] + uz * (s0 - back)
        left = max(left, asphalt_reach(cx, cz, -nx, -nz))
        right = max(right, asphalt_reach(cx, cz, nx, nz))
    # The probe can run on into a neighbouring paved area; the lanes say how wide the road is.
    half = sum(l['width'] for l in edge_lanes[frozenset((node_id, other))]) / 2
    cap = max(1.75, half + .75)
    left, right = min(left, cap), min(right, cap)
    if left + right < 2.5:
        continue
    tx, tz = best[2]
    mouths.append({
        'node': node_id,
        'street': lane['street'],
        'main': best[1]['street'],
        'p': [round(node['x'] + ux * s0, 2), round(node['z'] + uz * s0, 2)],
        'u': [round(ux, 4), round(uz, 4)],
        't': [round(tx, 4), round(tz, 4)],
        'depth': round(s1 - s0, 2),
        'left': min(left, 7),
        'right': min(right, 7),
    })

with open(target, 'w') as out:
    out.write('[\n' + ',\n'.join(json.dumps(m, ensure_ascii=False, separators=(',', ':')) for m in mouths) + '\n]\n')
print(f'{len(mouths)} mouths -> {target}')
