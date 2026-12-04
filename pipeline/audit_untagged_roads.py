"""IDOK-279: report drivable roads the infill deliberately skips because OSM gives them no width.

For every at-grade graph lane whose OSM way has neither `width` nor `lanes`, take the 3 m band either
side of the way's centreline, drop everything a street face or bridge deck already covers, and count
the ground-texture pixels (1 px = 1 m^2) that still show soil or grass. Writes a JSON summary and,
with --sheet, a top-down contact sheet of the worst 20 ways (ground texture, street faces, centreline).
Usage: audit_untagged_roads.py <world> <out.json> [--sheet out.png]
"""
import argparse
from collections import defaultdict
import gzip
import io
import json
from pathlib import Path
import struct

import numpy as np
from PIL import Image, ImageDraw
from shapely import LineString, Polygon, STRtree, box, contains_xy, make_valid, union_all
from shapely.affinity import translate

from common import load_osm
from features import points, polygons
from paving_coverage import infill

SOIL, GRASS = (179, 177, 156), (138, 163, 124)
BAND = 3.0


def untagged_ways(world):
    graph = json.loads(gzip.decompress((world/'roads/graph.json.gz').read_bytes()))
    lanes = {(min(lane['from'], lane['to']), max(lane['from'], lane['to'])) for lane in graph['lanes']
             if not lane.get('gradeSeparated')}
    ways = []
    for way in load_osm():
        tags = way.get('tags', {})
        if way['type'] != 'way' or not tags.get('highway') or 'width' in tags or 'lanes' in tags:
            continue
        if tags.get('layer', '0') != '0' or any(tags.get(key, 'no') != 'no' for key in ('bridge', 'tunnel', 'indoor')):
            continue
        refs = way.get('nodes', [])
        if not any((min(a, b), max(a, b)) in lanes for a, b in zip(refs, refs[1:])):
            continue
        coords = points(way)
        if len(coords) > 1:
            ways.append((way['id'], tags.get('highway'), LineString(coords)))
    return ways


def tile_layers(world, tile):
    raw = gzip.decompress((world/tile['file']).read_bytes())
    vertices, indices, size, png, decks = struct.unpack_from('<5I', raw, 4)
    start = 24+16900+9*vertices+4*indices
    streets = json.loads(raw[start:start+size])[1]
    faces = [*streets[0], *infill(streets)]
    shapes = [make_valid(Polygon(shell, holes)) for _, shell, *holes in faces]
    deck = np.frombuffer(raw, '<i2', decks*9, start+size+png).reshape(-1, 3, 3)
    shapes.extend(Polygon(face[:, [0, 2]]) for face in deck)
    covered = union_all([part for shape in shapes for part in polygons(shape) if part.area]) if shapes else Polygon()
    pixels = np.asarray(Image.open(io.BytesIO(raw[start+size:start+size+png])).convert('RGB'))
    exposed = (pixels == SOIL).all(axis=2) | (pixels == GRASS).all(axis=2)
    return pixels, exposed, covered, faces


def audit(world):
    manifest = json.loads((world/'manifest.json').read_bytes())
    tiles = {(tile['x'], tile['z']): tile for tile in manifest['chunks']}
    ways = untagged_ways(world)
    bands = [line.buffer(BAND, cap_style='flat') for _, _, line in ways]
    index = STRtree(bands)
    per_way, per_tile, band_area = defaultdict(float), defaultdict(float), 0.0
    centres = np.mgrid[0:256, 0:256].astype(float) + .5   # [south, east] pixel centres in metres
    for (west, north), tile in tiles.items():
        hits = index.query(box(west, north, west+256, north+256), predicate='intersects')
        if not len(hits):
            continue
        _, exposed, covered, _ = tile_layers(world, tile)
        for idx in hits:
            band = translate(bands[idx].intersection(box(west, north, west+256, north+256)), -west, -north)
            if band.is_empty:
                continue
            band_area += band.area
            x0, z0, x1, z1 = (int(v) for v in band.bounds)
            east, south = centres[1][z0:z1+1, x0:x1+1], centres[0][z0:z1+1, x0:x1+1]
            inside = contains_xy(band, east, south) & ~contains_xy(covered, east*100, south*100)
            count = float((inside & exposed[z0:z1+1, x0:x1+1]).sum())
            if count:
                per_way[idx] += count
                per_tile[(west, north)] += count
    worst = sorted(per_way.items(), key=lambda item: -item[1])[:20]
    return dict(untaggedWays=len(ways), bandM2=round(band_area), exposedM2=round(sum(per_way.values())),
                exposedWays=len(per_way), exposedTiles=len(per_tile),
                worst=[dict(way=ways[idx][0], highway=ways[idx][1], m2=round(m2),
                            x=round(ways[idx][2].interpolate(.5, normalized=True).x, 1),
                            z=round(ways[idx][2].interpolate(.5, normalized=True).y, 1)) for idx, m2 in worst])


def sheet(world, worst, output, span=64, scale=4):
    manifest = json.loads((world/'manifest.json').read_bytes())
    tiles = {(tile['x'], tile['z']): tile for tile in manifest['chunks']}
    ways = {way: line for way, _, line in untagged_ways(world)}
    cells = []
    for rank, entry in enumerate(worst, 1):
        cx, cz = entry['x'], entry['z']
        canvas = Image.new('RGB', (span*scale, span*scale), (40, 40, 40))
        draw = ImageDraw.Draw(canvas)
        x0, z0 = cx-span/2, cz-span/2
        to_px = lambda x, z: ((x-x0)*scale, (z-z0)*scale)
        for west in range(int(np.floor(x0/256))*256, int(x0+span)+1, 256):
            for north in range(int(np.floor(z0/256))*256, int(z0+span)+1, 256):
                tile = tiles.get((west, north))
                if not tile:
                    continue
                pixels, _, _, faces = tile_layers(world, tile)
                image = Image.fromarray(pixels).resize((256*scale, 256*scale), Image.NEAREST)
                canvas.paste(image, (int((west-x0)*scale), int((north-z0)*scale)))
                for kind, shell, *_ in faces:
                    ring = [to_px(west+e/100, north+s/100) for e, s in shell]
                    draw.polygon(ring, fill=None, outline=(70, 70, 200) if kind == 0 else (230, 230, 230))
        line = ways[entry['way']]
        draw.line([to_px(x, z) for x, z in line.coords], fill=(220, 40, 40), width=2)
        draw.rectangle((0, 0, span*scale, 14), fill=(0, 0, 0))
        draw.text((3, 1), f"#{rank} way {entry['way']} {entry['highway']} {entry['m2']} m2 ({cx:.0f},{cz:.0f})", fill=(255, 255, 255))
        cells.append(canvas)
    columns = 5
    rows = (len(cells)+columns-1)//columns
    board = Image.new('RGB', (columns*span*scale, rows*span*scale), (0, 0, 0))
    for i, cell in enumerate(cells):
        board.paste(cell, ((i % columns)*span*scale, (i//columns)*span*scale))
    board.save(output)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('world', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--sheet', type=Path)
    args = parser.parse_args()
    report = audit(args.world)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=1))
    if args.sheet:
        sheet(args.world, report['worst'], args.sheet)
    print(json.dumps({k: v for k, v in report.items() if k != 'worst'}))
