"""Independent recheck: IDOK-279 paving infill must never land on bridges, tunnels, railways or water.

Rebuilds the no-pave zones from scratch (OSM tags at their real widths, grade-separated graph lanes,
and each tile's own water mask) instead of reusing paving_coverage's keepouts, then intersects every
added patch with them. Usage: audit_infill_keepouts.py <world> <additions.json>
"""
import argparse
from collections import Counter
import gzip
import json
import math
from pathlib import Path

import numpy as np
from shapely import LineString, Polygon, STRtree, box, make_valid, union_all

from common import load_osm
from features import area, points, polygons

LIMIT_M2 = .25


def width_of(tags, fallback):
    for key in ('width', 'est_width'):
        try:
            return float(tags[key])
        except (KeyError, ValueError):
            pass
    try:
        return int(tags['lanes']) * 3
    except (KeyError, ValueError):
        return fallback


def osm_zones():
    zones = []
    for way in load_osm():
        tags = way.get('tags', {})
        if way['type'] == 'node':
            continue
        label = ('bridge' if tags.get('bridge', 'no') != 'no' else
                 'tunnel' if tags.get('tunnel', 'no') != 'no' else
                 'railway' if 'railway' in tags or tags.get('landuse') == 'railway' else
                 'water' if ('waterway' in tags or 'water' in tags or tags.get('natural') in ('water', 'wetland')) else
                 'layer' if tags.get('layer', '0') not in ('0', '') else None)
        if not label:
            continue
        footprint = area(way)
        if footprint.is_empty and way['type'] == 'way' and len(coords := points(way)) > 1:
            fallback = {'railway': 3.0, 'water': 4.0}.get(label, 6.0)
            footprint = LineString(coords).buffer(width_of(tags, fallback) / 2, cap_style='flat')
        for part in polygons(make_valid(footprint)):
            if part.area:
                zones.append((label, part))
    return zones


def graph_zones(world):
    graph = json.loads(gzip.decompress((world / 'roads/graph.json.gz').read_bytes()))
    nodes = {node['id']: (node['x'], node['z']) for node in graph['nodes']}
    zones = []
    for lane in graph['lanes']:
        if not lane.get('gradeSeparated'):
            continue
        (x0, z0), (x1, z1) = nodes[lane['from']], nodes[lane['to']]
        length = math.hypot(x1 - x0, z1 - z0)
        if length < .01:
            continue
        nx, nz = -(z1 - z0) / length, (x1 - x0) / length
        lo, hi = lane['offset'] - lane['width'] / 2, lane['offset'] + lane['width'] / 2
        zones.append(('grade-separated lane', Polygon([(x0 + nx * lo, z0 + nz * lo), (x1 + nx * lo, z1 + nz * lo),
                                                       (x1 + nx * hi, z1 + nz * hi), (x0 + nx * hi, z0 + nz * hi)])))
    return zones


def water_cells(world, tile):
    raw = gzip.decompress((world / tile['file']).read_bytes())
    wet = np.frombuffer(raw, '<i2', 65 ** 2, 24 + 8450).reshape(65, 65) != -32768
    cells = []
    for row, col in zip(*np.nonzero(wet)):
        # Water heights are sampled on a 4 m grid; treat each wet sample's +-2 m cell as water.
        cells.append(('tile water', box(tile['x'] + col * 4 - 2, tile['z'] + row * 4 - 2,
                                        tile['x'] + col * 4 + 2, tile['z'] + row * 4 + 2)))
    return cells


def audit(world, additions):
    manifest = json.loads((world / 'manifest.json').read_bytes())
    tiles = {f"{tile['x']},{tile['z']}": tile for tile in manifest['chunks']}
    zones = osm_zones() + graph_zones(world)
    index = STRtree([shape for _, shape in zones])
    hits, totals, checked = [], Counter(), 0
    for key, patches in additions.items():
        tile = tiles[key]
        local = water_cells(world, tile)
        local_index = STRtree([shape for _, shape in local]) if local else None
        for patch in patches:
            shell, *holes = patch['gap']
            face = make_valid(Polygon([(tile['x'] + e / 100, tile['z'] + s / 100) for e, s in shell],
                                      [[(tile['x'] + e / 100, tile['z'] + s / 100) for e, s in hole] for hole in holes]))
            checked += 1
            for source, tree in ((zones, index), (local, local_index)):
                if tree is None:
                    continue
                overlap = Counter()
                for idx in tree.query(face, predicate='intersects'):
                    overlap[source[idx][0]] += face.intersection(source[idx][1]).area
                for label, size in overlap.items():
                    totals[label] += size
                    if size > LIMIT_M2:
                        centre = face.centroid
                        hits.append(dict(tile=key, kind=patch['kind'], zone=label, m2=round(size, 2),
                                         x=round(centre.x, 1), z=round(centre.y, 1)))
    return dict(patches=checked, zones=Counter(label for label, _ in zones),
                overlapM2={k: round(v, 2) for k, v in totals.items()}, violations=len(hits),
                worst=sorted(hits, key=lambda hit: -hit['m2'])[:20])


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('world', type=Path)
    parser.add_argument('additions', type=Path)
    args = parser.parse_args()
    print(json.dumps(audit(args.world, json.loads(args.additions.read_bytes())), ensure_ascii=False, indent=1))
