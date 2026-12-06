"""Clear Longyin Road under Yueya Hill (moved from web/src/yueya-slope.ts).

Fix step for pipeline/fixes/yueya-slope.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only yueya-slope

The generated hill (PK02 peak `params.peak`) reaches over the road and the
north cycleway at its southern foot. The fix, as the client did it at load:

1. Shoulder: hill vertices above `floor` metres inside `box` [east0, east1,
   south0, south1] are pulled down towards `floor` with smooth ramps (see
   `shoulder`), so the road shoulder is clear.
2. South slope: hill vertices south of the line `slope_start(east)` are
   squeezed north with ratio t / (t + distance), t = `transition`, so the
   slope meets the cycleway. `cycleway` is two [east, height] points of the
   cycleway grade, `setback` metres keep the foot off its edge.
3. Normals of moved vertices follow the same derivatives.

Applied to every copy of the hill's vertices: peaks.bin, peaks-far.bin and
the detail sector peaks-<x>_<z>.bin. Slope trees in `.trees` (normal x or z
non-zero) get the same shoulder height and, on the old south slope
(`on_old_south_slope`), the same squeeze; a tree squeezed across a tile edge
moves to the neighbour file. Walking used to clamp the ground to the
shouldered terrain there; the dry terrain grid (GL04 section 1) of the tiles
touching `box` now holds that height, and on the old south slope it drops
below the tile's rendered ground so the visible ground decides.

The client keeps its copy (web/src/yueya-slope.ts) for older packs and skips
it when bakedFixes lists `yueya-slope`.
"""
import array
import gzip
import json
import math
import struct
from pathlib import Path

GRID = 65
CELL = 4


def f32(value):
    return struct.unpack('<f', struct.pack('<f', value))[0]


def js_round(value):
    return math.floor(value + .5)


class Slope:
    def __init__(self, params):
        (self.e0, self.h0), (self.e1, self.h1) = params['cycleway']
        self.grade = (self.h1 - self.h0)/(self.e1 - self.e0)
        self.transition = params['transition']
        self.setback = params['setback']
        self.floor = params['floor']
        self.box = params['box']
        self.slope_box = params['slopeBox']

    def slope_start(self, east):
        return self.h1 + self.grade*(east - self.e1) - self.setback - self.transition

    def on_old_south_slope(self, east, south):
        e0, e1, south1 = self.slope_box
        return e0 <= east <= e1 and self.slope_start(east) <= south <= south1

    def ratio(self, distance):
        return self.transition/(self.transition + distance)

    @staticmethod
    def ramp(value):
        amount = max(0, min(1, value))
        return amount*amount*(3 - 2*amount)

    def shoulder(self, east, height, south):
        e0, e1, s0, s1 = self.box
        if height <= self.floor or east < e0 or east > e1 or south < s0 or south > s1:
            return height
        r = self.ramp
        west, south_ridge = r((east - 252)/34), 1 - r((south - 672)/132)
        blend = r((south - 550)/55)*r((east - e0)/30)*r((e1 - east)/65)*r((s1 - south)/30)
        return height - (height - self.floor)*blend*(1 - west*south_ridge)*.94


def normalised(nx, ny, nz):
    scale = 127/(math.hypot(nx, ny, nz) or 1)
    return [js_round(nx*scale), js_round(ny*scale), js_round(nz*scale)]


def move_vertex(slope, east, height, south, normal):
    """(height, south, normal) after the client's clearYueyaRoad, in float32 like its Float32Array."""
    adjusted = slope.shoulder(east, height, south)
    if adjusted != height:
        grad_x = slope.shoulder(east + .5, height, south) - slope.shoulder(east - .5, height, south)
        grad_z = slope.shoulder(east, height, south + .5) - slope.shoulder(east, height, south - .5)
        ny = normal[1]*(height - slope.floor)/(adjusted - slope.floor)
        normal = normalised(normal[0] - grad_x*ny, ny, normal[2] - grad_z*ny)
        height = f32(adjusted)
    start = slope.slope_start(east)
    distance = south - start
    if distance > 0:
        ratio = slope.ratio(distance)
        derivative = ratio*ratio
        south = f32(start + distance*ratio)
        nz = normal[2]/derivative
        normal = normalised(normal[0] - slope.grade*(1 - derivative)*nz, normal[1], nz)
    return height, south, normal


def move_block(data, offset, vertices, center, slope):
    """Rewrite one LOD's int16 positions and int8 normals in place; returns vertices moved."""
    cx, cy, cz = center
    moved = 0
    for i in range(vertices):
        at = offset + 6*i
        lx, ly, lz = struct.unpack_from('<3h', data, at)
        normal = list(struct.unpack_from('<3b', data, offset + 6*vertices + 3*i))
        east, height, south = f32(lx/100 + cx), f32(ly/100 + cy), f32(lz/100 + cz)
        new_height, new_south, new_normal = move_vertex(slope, east, height, south, normal)
        if (new_height, new_south, new_normal) == (height, south, normal):
            continue
        struct.pack_into('<2h', data, at + 2, js_round((new_height - cy)*100), js_round((new_south - cz)*100))
        struct.pack_into('<3b', data, offset + 6*vertices + 3*i, *new_normal)
        moved += 1
    return moved


def procedural(manifest):
    return [entry for entry in manifest['peaks']['entries'] if not entry.get('model')]


def rewrite_gzip(path, header, data):
    path.write_bytes(header + gzip.compress(bytes(data), compresslevel=9, mtime=0))


def bake_peaks(world, manifest, slope, name):
    peaks = manifest['peaks']
    entry = next(entry for entry in procedural(manifest) if entry['name'] == name)
    report = {}
    data = bytearray(gzip.decompress((world/peaks['file']).read_bytes()))
    report[peaks['file']] = sum(move_block(data, lod['offset'], lod['vertices'], entry['center'], slope)
                                for lod in entry['lods'])
    rewrite_gzip(world/peaks['file'], b'', data)
    size = peaks.get('sectorSize')
    if size:
        x, _, z = entry['center']
        key = f'{math.floor(x/size)}_{math.floor(z/size)}'
        group = [e for e in procedural(manifest) if f'{math.floor(e["center"][0]/size)}_{math.floor(e["center"][2]/size)}' == key]
        for file, entries, coarse in (('peaks-far.bin', procedural(manifest), True), (f'peaks-{key}.bin', group, False)):
            raw = (world/file).read_bytes()
            heads = 16*len(entries)
            at = 16*entries.index(entry)
            data = bytearray(gzip.decompress(raw[heads:]))
            lods = [entry['lods'][1] if coarse else lod for lod in entry['lods']]
            blocks = {struct.unpack_from('<I', raw, at + 8*i + 4)[0]: lod['vertices'] for i, lod in enumerate(lods)}
            report[file] = sum(move_block(data, offset, count, entry['center'], slope) for offset, count in blocks.items())
            rewrite_gzip(world/file, raw[:heads], data)
    return report


def tile_files(manifest):
    return {(chunk['x'], chunk['z']): chunk['file'] for chunk in manifest['chunks']}


def bake_trees(world, manifest, slope):
    e0, e1, s0, s1 = slope.box
    files = tile_files(manifest)
    tiles = [(x, z) for x, z in files
             if x <= e1 and x + 256 >= e0 and z <= s1 and z + 256 >= s0 and (world/files[x, z].replace('.glc', '.trees')).exists()]
    out = {tile: bytearray() for tile in tiles}
    moved = crossed = 0
    for tx, tz in tiles:
        raw = gzip.decompress((world/files[tx, tz].replace('.glc', '.trees')).read_bytes())
        for at in range(0, len(raw), 12):
            row = list(struct.unpack_from('<HHhBBBBbb', raw, at))
            x, y, z = tx + row[0]/100, row[2]/10, tz + row[1]/100
            target = (tx, tz)
            if row[7] or row[8]:
                new_y = slope.shoulder(x, y, z)
                new_z = z
                if slope.on_old_south_slope(x, new_z):
                    start = slope.slope_start(x)
                    new_z = start + (z - start)*slope.ratio(z - start)
                if (new_y, new_z) != (y, z):
                    moved += 1
                    target = (tx, math.floor(new_z/256)*256)
                    if target != (tx, tz):
                        crossed += 1
                        if target not in out:
                            raise ValueError(f'tree at {x:.2f},{z:.2f} would move to an unloaded tile {target}')
                    row[2] = js_round(new_y*10)
                    row[1] = js_round((new_z - target[1])*100)
            out[target] += struct.pack('<HHhBBBBbb', *row)
    for tile, data in out.items():
        path = world/files[tile].replace('.glc', '.trees')
        if gzip.decompress(path.read_bytes()) != bytes(data):
            path.write_bytes(gzip.compress(bytes(data), compresslevel=9, mtime=0))
    return moved, crossed


def bake_terrain(world, manifest, slope):
    """Dry terrain cells where walking clamped to the shoulder (web/src/walk/physics.ts fineField)."""
    e0, e1, s0, s1 = slope.box
    files = tile_files(manifest)
    cells = 0
    for (tx, tz), name in files.items():
        if not (tx <= e1 - 4 and tx + 256 >= e0 + 3 and tz <= s1 - 4 and tz + 256 >= s0):
            continue
        path = world/name
        data = bytearray(gzip.decompress(path.read_bytes()))
        terrain = array.array('h', data[24:24 + 2*GRID*GRID])
        water = array.array('h', data[24 + 2*GRID*GRID:24 + 4*GRID*GRID])
        if len(data) - 4*GRID*GRID < 0:
            raise ValueError(name)
        underlay = array.array('h', data[-2*GRID*GRID:])
        floor = min(underlay) - 10
        before = terrain.tobytes()
        for row in range(GRID):
            for col in range(GRID):
                at = row*GRID + col
                if water[at] != -32768:
                    continue
                east, south = tx + col*CELL, tz + row*CELL
                if slope.on_old_south_slope(east, south):
                    terrain[at] = min(terrain[at], floor)
                else:
                    terrain[at] = js_round(slope.shoulder(east, terrain[at]/10, south)*10)
        if terrain.tobytes() != before:
            cells += sum(1 for a, b in zip(array.array('h', before), terrain) if a != b)
            data[24:24 + 2*GRID*GRID] = terrain.tobytes()
            path.write_bytes(gzip.compress(bytes(data), compresslevel=5, mtime=0))
    return cells


def apply(world, fix):
    """Fix step for fixes/yueya-slope.json (see pipeline/fixes.py)."""
    world = Path(world)
    path = world/'manifest.json'
    manifest = json.loads(path.read_text())
    lines = []
    for place in fix['places']:
        params = {**fix.get('params', {}), **place.get('params', {})}
        slope = Slope(params)
        peaks = bake_peaks(world, manifest, slope, params['peak'])
        trees, crossed = bake_trees(world, manifest, slope)
        cells = bake_terrain(world, manifest, slope)
        lines.append(f'{place["id"]}: vertices {peaks}, {trees} slope trees ({crossed} across a tile edge), {cells} terrain cells')
    old = f'"file":"{manifest["peaks"]["file"]}","bytes":{manifest["peaks"]["bytes"]}'
    new = f'"file":"{manifest["peaks"]["file"]}","bytes":{(world/manifest["peaks"]["file"]).stat().st_size}'
    text = path.read_text()
    if text.count(old) != 1:
        raise ValueError('Cannot locate the peaks entry in the manifest')
    path.write_text(text.replace(old, new))
    return '; '.join(lines)
