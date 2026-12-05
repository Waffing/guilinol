"""Lift city blocks that sit in a pit below their own sidewalks (IDOK-892).

Road grading only ever presses the ground beside a street downwards. Where the
DEM under a block is lower than the solved road surface, the block interior is
left metres below its sidewalks, which reads as a sunken lot behind a kerb wall.

The downtown core is published from a frozen archive, so this runs as an
overlay on a published world directory:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only block-lifts

Every place in fixes/block-lifts.json (a Polygon in [lon, lat]) is refilled with a harmonic membrane spanning
the street level around it (the same `max(road spline, ground)` the street
worker uses), so it meets each sidewalk at grade. The fill only raises dry
cells. Buildings, trees and lawn grass inside the block move up with it; each
building keeps a flat base by taking the largest rise under its footprint.
"""
import argparse
import gzip
import json
import math
import struct
from pathlib import Path

import numpy as np
from shapely import Point, Polygon, STRtree, intersects_xy

from landmark_layout import polygon
from road_grading import eval_bspline_grid

CHUNK, GRID, CELLS = 256, 4, 65
DRY = -32768
KERB_DROP = 1.5   # dm below the paving top
EDGE = 8.0        # m of street level held fixed around the block


def membrane(heights, inside, iterations=4000):
    """Harmonic fill of the masked cells with every other cell held fixed."""
    fill = heights.astype(np.float64)
    fill[inside] = fill[~inside].mean()
    for _ in range(iterations):
        padded = np.pad(fill, 1, mode='edge')
        average = (padded[:-2, 1:-1] + padded[2:, 1:-1] + padded[1:-1, :-2] + padded[1:-1, 2:]) / 4
        fill[inside] = average[inside]
    return fill


class Tile:
    def __init__(self, world, entry):
        self.entry, self.path = entry, world/entry['file']
        self.x, self.z = entry['x'], entry['z']
        self.raw = bytearray(gzip.decompress(self.path.read_bytes()))
        vertices, indices, collision, image, decks = struct.unpack_from('<5I', self.raw, 4)
        self.vertices = vertices
        self.json_at = 24 + 2*8450 + 9*vertices + 4*indices
        self.json_size = collision
        tail = self.json_at + collision + image + 18*decks
        if len(self.raw) not in (tail, tail + 8450):
            raise ValueError(f'Unexpected GL04 layout in {self.path.name}')
        self.underlay_at = tail if len(self.raw) == tail + 8450 else None
        self.collision = json.loads(self.raw[self.json_at:self.json_at+collision])
        self.terrain = np.frombuffer(self.raw, '<i2', CELLS*CELLS, 24).reshape(CELLS, CELLS).copy()
        self.water = np.frombuffer(self.raw, '<i2', CELLS*CELLS, 24+8450).reshape(CELLS, CELLS)
        self.underlay = (np.frombuffer(self.raw, '<i2', CELLS*CELLS, self.underlay_at).reshape(CELLS, CELLS).copy()
                         if self.underlay_at is not None else None)
        streets = self.collision[1]
        self.ctrl = (np.asarray(streets[5][1], dtype=np.float64).reshape(35, 35) + streets[5][0]) / 1000 \
            if len(streets) > 5 and streets[5] else None

    def street_dm(self, east, south):
        """Street level in decimetres at local metres, as the street worker builds it."""
        ground = self.terrain.astype(np.float64)
        if self.ctrl is None:
            return ground
        return np.maximum(eval_bspline_grid(self.ctrl, 0, 0, east, south) * 10, ground)


def bilinear(field, east, south):
    rows, cols = field.shape
    col, row = np.clip(east/GRID, 0, cols-1.001), np.clip(south/GRID, 0, rows-1.001)
    c, r = col.astype(int), row.astype(int)
    u, v = col-c, row-r
    return (field[r, c]*(1-u)*(1-v) + field[r, c+1]*u*(1-v) + field[r+1, c]*(1-u)*v + field[r+1, c+1]*u*v)


def lift_block(world, manifest, entry):
    region = polygon(entry['geometry']['coordinates'][0])
    reach = region.buffer(EDGE + GRID)
    x0, z0, x1, z1 = reach.bounds
    tiles = {}
    for chunk in manifest['chunks']:
        if chunk['x'] < x1 and chunk['x']+CHUNK > x0 and chunk['z'] < z1 and chunk['z']+CHUNK > z0:
            tiles[(chunk['x'], chunk['z'])] = Tile(world, chunk)
    left, top = min(x for x, _ in tiles), min(z for _, z in tiles)
    cols = (max(x for x, _ in tiles) - left)//GRID + CELLS
    rows = (max(z for _, z in tiles) - top)//GRID + CELLS
    terrain = np.zeros((rows, cols)); street = np.zeros((rows, cols)); dry = np.zeros((rows, cols), bool)
    for (x, z), tile in tiles.items():
        window = np.s_[(z-top)//GRID:(z-top)//GRID+CELLS, (x-left)//GRID:(x-left)//GRID+CELLS]
        east, south = np.meshgrid(np.arange(CELLS)*GRID, np.arange(CELLS)*GRID)
        terrain[window] = tile.terrain
        street[window] = tile.street_dm(east.astype(float), south.astype(float))
        dry[window] = tile.water == DRY
    xx, zz = np.meshgrid(left + np.arange(cols)*GRID, top + np.arange(rows)*GRID)
    inside = intersects_xy(region, xx, zz) & dry
    rim = intersects_xy(region.buffer(EDGE), xx, zz) & ~inside & dry
    kerb = intersects_xy(region.buffer(GRID), xx, zz) & ~inside & dry
    level = street - KERB_DROP
    target = membrane(np.where(rim, level, terrain), inside)
    target[kerb] = level[kerb]
    lifted = np.where(inside | kerb, np.maximum(terrain, np.rint(target)), terrain)
    rise = lifted - terrain

    # Buildings: one rise per building, the largest under any part of its footprint,
    # so floors stay flat and a building split across tiles moves as one.
    lifts = {}
    for (x, z), tile in tiles.items():
        for solid in tile.collision[0]:
            ring = np.asarray(solid[2][0], dtype=np.float64)/100
            shape = Polygon(ring)
            if not shape.is_valid or not region.contains(Point(x+shape.centroid.x, z+shape.centroid.y)):
                continue
            samples = np.vstack([ring, [[shape.centroid.x, shape.centroid.y]]]) + [x-left, z-top]
            offset = int(np.ceil(bilinear(rise, samples[:, 0], samples[:, 1]).max()))
            if offset > 0:
                lifts[solid[5]] = max(lifts.get(solid[5], 0), offset)
    moved_buildings = []
    report = dict(maxRise=round(float(rise.max())/10, 2), cells=int((rise > 0).sum()), buildings=0, trees=0, grass=0)
    for (x, z), tile in tiles.items():
        window = np.s_[(z-top)//GRID:(z-top)//GRID+CELLS, (x-left)//GRID:(x-left)//GRID+CELLS]
        local = rise[window]
        if not local.any() and not any(solid[5] in lifts for solid in tile.collision[0]):
            continue
        tile.terrain += local.astype('<i2')
        tile.raw[24:24+8450] = tile.terrain.tobytes()
        if tile.underlay is not None:
            tile.underlay += local.astype('<i2')
            tile.raw[tile.underlay_at:tile.underlay_at+8450] = tile.underlay.tobytes()
        shapes, offsets = [], []
        for index, solid in enumerate(tile.collision[0]):
            offset = lifts.get(solid[5], 0)
            if not offset:
                continue
            ring = [(x+px/100, z+pz/100) for px, pz in solid[2][0]]
            moved_buildings.append(dict(key=f'{x},{z}:{index}', offset=offset, ring=ring))
            solid[0] += offset; solid[1] += offset
            shapes.append(Polygon(np.asarray(solid[2][0], dtype=np.float64)/100).buffer(.3)); offsets.append(offset)
            report['buildings'] += 1
        if shapes:
            positions = np.frombuffer(tile.raw, '<i2', tile.vertices*3, 24+2*8450).reshape(-1, 3).copy()
            tree = STRtree(shapes)
            points = [Point(px/100, pz/100) for px, _, pz in positions]
            pairs = tree.query(points, predicate='within')
            moved = np.zeros(len(positions), int)
            for vertex, shape in zip(*pairs):
                moved[vertex] = offsets[shape]
            positions[:, 1] += moved.astype('<i2')
            tile.raw[24+2*8450:24+2*8450+tile.vertices*6] = positions.tobytes()
            body = json.dumps(tile.collision, separators=(',', ':')).encode()
            tile.raw[tile.json_at:tile.json_at+tile.json_size] = body
            struct.pack_into('<I', tile.raw, 12, len(body))
            if tile.underlay_at is not None:
                tile.underlay_at += len(body) - tile.json_size
            tile.json_size = len(body)
        tile.path.write_bytes(gzip.compress(bytes(tile.raw), compresslevel=5, mtime=0))
        tile.entry['bytes'] = tile.path.stat().st_size
        # Trees (u16 rows: east cm, south cm, height dm, ...) and lawn grass (i32 rows: east, south, height in cm).
        trees_path = tile.path.with_suffix('.trees')
        if trees_path.exists():
            trees = np.frombuffer(gzip.decompress(trees_path.read_bytes()), '<u2').reshape(-1, 6).copy()
            if len(trees):
                east, south = trees[:, 0]/100, trees[:, 1]/100
                hit = intersects_xy(region, x+east, z+south)
                trees[hit, 2] += np.rint(bilinear(local, east[hit], south[hit])).astype('<u2')
                report['trees'] += int(hit.sum())
                trees_path.write_bytes(gzip.compress(trees.tobytes(), mtime=0))
        if tile.entry.get('grass'):
            grass_path = world/tile.entry['grass']
            grass = np.frombuffer(gzip.decompress(grass_path.read_bytes()), '<i4').reshape(-1, 3).copy()
            if len(grass):
                east, south = grass[:, 0]/100, grass[:, 1]/100
                hit = intersects_xy(region, x+east, z+south)
                grass[hit, 2] += np.rint(bilinear(local, east[hit], south[hit])*10).astype('<i4')
                report['grass'] += int(hit.sum())
                grass_path.write_bytes(gzip.compress(grass.tobytes(), compresslevel=5, mtime=0))
    report['rise'] = (rise, left, top)
    report['moved'] = moved_buildings
    return report


NO_SHOP, LEVEL = 999, 6   # storefront sentinel; street within this many dm keeps a level shopfront


def lift_city_upgrade(directory, blocks):
    """Move city-upgrade props and per-bay street levels with the lifted buildings.

    Props sit at absolute heights on the walls, so those within a lifted footprint
    (plus the depth of a sign or AC unit) rise with it. `g` stores each bay's
    street level relative to the base: it drops by the building's lift and rises
    with the ground in front of that wall.
    """
    index = json.loads((directory/'index.json').read_text())
    size = index['shardSize']
    changed = dict(props=0, bays=0, shards=0)
    by_shard = {}
    for block in blocks:
        for building in block['moved']:
            x, z = (float(v) for v in building['key'].split(':')[0].split(','))
            key = f'{math.floor((x+128)/size)}_{math.floor((z+128)/size)}'
            by_shard.setdefault(key, []).append((building, block['rise']))
    for key, buildings in by_shard.items():
        path = directory/'shards'/f'{key}.json'
        shard = json.loads(path.read_text())
        zones = [(Polygon(b['ring']).buffer(1.5), b['offset']/10) for b, _ in buildings]
        tree = STRtree([zone for zone, _ in zones])
        def lift_at(px, pz):
            hits = tree.query(Point(px, pz), predicate='intersects')
            return max((zones[i][1] for i in hits), default=0)
        for name, xi, zi, yi in (('acUnits', 0, 2, 1), ('fascias', 0, 2, 1), ('blades', 0, 2, 1)):
            for prop in shard.get(name, []):
                if up := lift_at(prop[xi], prop[zi]):
                    prop[yi] = round(prop[yi] + up, 2); changed['props'] += 1
        for eave in shard.get('eaves', []):
            if up := lift_at((eave[0]+eave[2])/2, (eave[1]+eave[3])/2):
                eave[4] = round(eave[4] + up, 2); changed['props'] += 1
        for wall in shard.get('walls', []):
            if up := lift_at((wall[0]+wall[2])/2, (wall[1]+wall[3])/2):
                wall[4] = round(wall[4] + up, 2); wall[5] = round(wall[5] + up, 2); changed['props'] += 1
        for building, (rise, left, top) in buildings:
            override = shard.get('overrides', {}).get(building['key'])
            if not override or not override.get('g'):
                continue
            ring, shape = building['ring'], Polygon(building['ring'])
            for bays in override['g']:
                edge = bays[0]
                (ax, az), (bx, bz) = ring[edge], ring[(edge+1) % len(ring)]
                length = math.hypot(bx-ax, bz-az)
                nx, nz = (bz-az)/length, -(bx-ax)/length
                mx, mz = (ax+bx)/2, (az+bz)/2
                if shape.contains(Point(mx+nx*.3, mz+nz*.3)):
                    nx, nz = -nx, -nz
                front = float(bilinear(rise, np.array([mx+nx*2-left]), np.array([mz+nz*2-top]))[0])
                for k in range(1, len(bays)):
                    if bays[k] == NO_SHOP:
                        continue
                    level = bays[k] - building['offset'] + front
                    bays[k] = 0 if abs(level) <= LEVEL else int(math.ceil(level))
                    changed['bays'] += 1
        path.write_text(json.dumps(shard, ensure_ascii=False, separators=(',', ':')))
        changed['shards'] += 1
    return changed


def patch_bytes(world, manifest, before):
    """Write the changed chunk byte counts, leaving the rest of the manifest byte-identical."""
    manifest_path = world/'manifest.json'
    text = manifest_path.read_text()
    for chunk in manifest['chunks']:
        if chunk['bytes'] != before[chunk['file']]:
            old = f'"file":"{chunk["file"]}","bytes":{before[chunk["file"]]}'
            if text.count(old) != 1:
                raise ValueError(f'Cannot locate {chunk["file"]} in the manifest')
            text = text.replace(old, f'"file":"{chunk["file"]}","bytes":{chunk["bytes"]}')
    manifest_path.write_text(text)


def apply(world, fix, city_upgrade=None):
    """Fix step for fixes/block-lifts.json (see pipeline/fixes.py)."""
    world = Path(world)
    manifest = json.loads((world/'manifest.json').read_text())
    before = {chunk['file']: chunk['bytes'] for chunk in manifest['chunks']}
    blocks = []
    for entry in fix['places']:
        blocks.append(lift_block(world, manifest, entry))
        print(entry['id'], {k: v for k, v in blocks[-1].items() if k not in ('rise', 'moved')})
    if city_upgrade:
        print('city-upgrade', lift_city_upgrade(city_upgrade, blocks))
    patch_bytes(world, manifest, before)
    return f'{len(blocks)} blocks'


def main():
    """Standalone run without the bakedFixes marker; `--city-upgrade` also lifts public/city-upgrade."""
    from fixes import load
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument('world', type=Path)
    parser.add_argument('--city-upgrade', type=Path, help='public/city-upgrade directory to update with the buildings')
    args = parser.parse_args()
    print(apply(args.world, load('block-lifts'), args.city_upgrade))


if __name__ == '__main__':
    main()
