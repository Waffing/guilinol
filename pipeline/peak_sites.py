"""Pull published peaks back to the hill outline mapped in OSM.

Downtown tiles and peaks are copied from a frozen release, so karst.generate
cannot reshape them. This pass rewrites the peak mesh, the ground under the
old skirt, hill vegetation and the buildings the old skirt had suppressed.
"""
import csv
import gzip
import json
import math
import struct
import zlib
from pathlib import Path

import numpy as np
import shapely
from scipy.ndimage import gaussian_filter1d, map_coordinates, minimum_filter
from shapely.geometry import LineString, Point, Polygon, box

from check_peak_roads import footprint
from common import CHUNK, GRID, OUT, RAW, ll2xz, load_osm
from features import area, building_mesh, overture_geometry, polygons
from karst import imprint, mesh
from scatter import CONFIG, SPECIES_IDS

# Peaks whose outline is the OSM natural=wood way that contains the summit.
OUTLINES = {'鹦鹉山': 679230823}
ANGLES = np.arange(128)*2*np.pi/128
TREE = struct.Struct('<HHhBBBBbb')


def outline_radii(center, region):
    if not region.contains(center):
        raise ValueError('Hill outline does not contain the summit')
    rays = [LineString([center, (center.x+1000*math.cos(a), center.y+1000*math.sin(a))]) for a in ANGLES]
    reach = np.array([min(center.distance(p) for p in shapely.get_parts(ray.intersection(region.exterior)))
                      for ray in rays])
    return np.minimum(gaussian_filter1d(reach, 1, mode='wrap'), reach)


class Tile:
    def __init__(self, output, entry):
        self.entry, self.file = entry, output/entry['file']
        self.origin = entry['x'], entry['z']
        self.box = box(*self.origin, self.origin[0]+CHUNK, self.origin[1]+CHUNK)
        raw = gzip.decompress(self.file.read_bytes())
        nv, ni, size, png, deck = struct.unpack_from('<5I', raw, 4)
        field = lambda at: np.frombuffer(raw, '<i2', 4225, at).reshape(65, 65).copy()
        self.terrain, self.water = field(24), field(8474)
        start = 24+16900
        at = start+nv*9+ni*4
        tail = at+size+png+deck*18
        self.vertices, self.normals = raw[start:start+nv*6], raw[start+nv*6:start+nv*9]
        self.indices, self.collision = raw[start+nv*9:at], json.loads(raw[at:at+size])
        self.raw = raw
        self.rest, self.counts = raw[at+size:tail], (png, deck)
        self.ground = field(tail) if len(raw) == tail+8450 else self.terrain.copy()
        self.trees = [TREE.unpack(row) for row in
                      struct.iter_unpack('12s', gzip.decompress(self.file.with_suffix('.trees').read_bytes()))
                      for row in row]

    def write(self):
        collision = json.dumps(self.collision, separators=(',', ':')).encode()
        header = struct.pack('<4s5I', b'GL04', len(self.vertices)//6, len(self.indices)//4, len(collision), *self.counts)
        underlay = self.ground.tobytes() if np.any(self.ground != self.terrain) else b''
        payload = (header+self.terrain.tobytes()+self.water.tobytes()+self.vertices+self.normals
                   + self.indices+collision+self.rest+underlay)
        trees = b''.join(TREE.pack(*t) for t in self.trees)
        if payload != self.raw:
            self.file.write_bytes(gzip.compress(payload, compresslevel=5, mtime=0))
        path = self.file.with_suffix('.trees')
        if trees != gzip.decompress(path.read_bytes()):
            path.write_bytes(gzip.compress(trees, mtime=0))
        self.entry['bytes'] = self.file.stat().st_size

    def streets(self):
        return shapely.union_all([Polygon(np.array(shell)/100+self.origin,
                                          [np.array(ring)/100+self.origin for ring in holes]).buffer(0)
                                  for _, shell, *holes in self.collision[1][0] if len(shell) > 2])

    def add_buildings(self, parts):
        vertices, normals, indices, rows = building_mesh(parts, self.origin)
        base = len(self.vertices)//6
        self.vertices += vertices
        self.normals += normals
        self.indices += (np.frombuffer(indices, '<u4')+base).astype('<u4').tobytes()
        self.collision[0].extend(rows)


def restored_buildings(freed, hill, streets, built, sample):
    """Overture footprints dropped only because the old skirt touched them."""
    out = []
    rules = json.loads(Path(__file__).with_name('building-kinds.json').read_text())
    old = shapely.union_all([Polygon([ll2xz(*ll) for ll in ring]) for ring in rules['oldDistrictsLatLon']])
    with (Path(RAW)/'overture_buildings.csv').open() as source:
        for row in csv.DictReader(source, delimiter='\t'):
            geometry = overture_geometry(row)
            if not geometry.intersects(freed):
                continue
            for poly in polygons(shapely.make_valid(geometry)):
                if not poly.intersects(freed) or poly.intersects(hill) or poly.intersection(built).area > .05*poly.area:
                    continue
                clear = poly.difference(streets)
                if clear.area < .6*poly.area:
                    continue
                for part in polygons(clear.buffer(0)):
                    if part.area < 6 or part.minimum_rotated_rectangle.area <= 0:
                        continue
                    center = part.representative_point()
                    seed = zlib.crc32(f"{row['id']}:{round(center.x,1)}:{round(center.y,1)}".encode())
                    floors = min(4, 1+int(np.sqrt(part.area)/10)+seed % 3)
                    base = float(sample(center.x, center.y))
                    complex_shape = part.area/part.minimum_rotated_rectangle.area < .78
                    kind, rect = 0, []
                    if floors <= rules['oldMaxFloors'] and old.covers(center):
                        kind = 1
                        corners = list(part.minimum_rotated_rectangle.exterior.coords)[:4]
                        rect = [np.rint((np.array(c)-center.coords[0])*100).astype(int).tolist() for c in corners]
                    out.append((part, (base, base+3.1*floors, kind, floors, seed, center, rect, complex_shape)))
    return out


def trim(output, manifest):
    """Rewrite each listed peak in place; returns its old and new footprints."""
    peaks = manifest['peaks']
    blob = output/peaks['file']
    data = bytearray(gzip.decompress(blob.read_bytes()))
    catalog = {p['name']: p for p in json.loads(Path(__file__).with_name('peaks.json').read_text())}
    ways = {e['id']: e for e in load_osm() if e['type'] == 'way' and e['id'] in OUTLINES.values()}
    changed = {}
    for entry in peaks['entries']:
        if entry['name'] not in OUTLINES:
            continue
        peak = catalog[entry['name']]
        cx, cz = ll2xz(peak['lat'], peak['lon'])
        radii = outline_radii(Point(cx, cz), area(ways[OUTLINES[entry['name']]]))
        before = footprint(entry, bytes(data))
        reach = before.union(Point(cx, cz).buffer(radii.max())).buffer(96)
        tiles = [Tile(output, c) for c in manifest['chunks']
                 if reach.intersects(box(c['x'], c['z'], c['x']+CHUNK, c['z']+CHUNK))]
        left, top = min(t.origin[0] for t in tiles), min(t.origin[1] for t in tiles)
        cols = (max(t.origin[0] for t in tiles)-left+CHUNK)//GRID+1
        rows = (max(t.origin[1] for t in tiles)-top+CHUNK)//GRID+1
        ground, terrain = np.zeros((rows, cols), '<i2'), np.zeros((rows, cols), '<i2')
        for t in tiles:
            t.window = np.s_[(t.origin[1]-top)//GRID:(t.origin[1]-top)//GRID+65,
                             (t.origin[0]-left)//GRID:(t.origin[0]-left)//GRID+65]
            ground[t.window], terrain[t.window] = t.ground, t.terrain
        def sampler(field):
            return lambda xs, zs: map_coordinates(field, [(np.atleast_1d(zs)-top)/GRID, (np.atleast_1d(xs)-left)/GRID],
                                                  order=1, mode='nearest')/10
        ground_at, skirt_at = sampler(ground), sampler(minimum_filter(ground, size=17, mode='nearest'))
        phases = np.random.default_rng(peak['osm']).uniform(0, 2*np.pi, 3)
        for far, lod in zip((False, True), entry['lods']):
            vertices, faces = mesh(cx, cz, peak, ground_at, skirt_at, ANGLES, radii, entry['baseHeight'], phases, far)
            if len(vertices) != lod['vertices'] or faces.size != lod['indices']:
                raise ValueError(f"{entry['name']}: peak topology changed")
            cm = np.rint((vertices[:, :3]-entry['center'])*100)
            if np.abs(cm).max() > 32767:
                raise ValueError(f"{entry['name']}: peak outside int16 range")
            n, at = len(vertices), lod['offset']
            data[at:at+n*11] = (cm.astype('<i2').tobytes()+np.rint(vertices[:, 3:6]*127).astype('i1').tobytes()
                                + np.rint(vertices[:, 6:]*255).astype('u1').tobytes())
            if not far:
                near = vertices[faces]
        after = footprint(entry, bytes(data))

        # The old relief sat on seg 3 only; the drawn ground is already graded.
        xs, zs = left+GRID*np.arange(cols), top+GRID*np.arange(rows)
        hill = shapely.contains_xy(before.buffer(GRID), xs[None, :], zs[:, None])
        terrain[hill] = ground[hill]
        imprint(terrain, left, top, near[:, :, :3])
        for t in tiles:
            wet = t.water != -32768
            t.terrain = np.where(wet, t.terrain, terrain[t.window]).astype('<i2')

        streets = shapely.union_all([t.streets() for t in tiles])
        built = [Polygon(np.array(row[2][0])/100+t.origin).buffer(0) for t in tiles for row in t.collision[0]]
        built = shapely.union_all(built)
        if built.intersects(after):
            raise ValueError(f"{entry['name']}: outline overlaps published buildings")
        freed = before.difference(after.buffer(1))
        blocks = restored_buildings(freed, after.buffer(1), streets, built, lambda x, z: ground_at(x, z)[0])
        solid = shapely.union_all([p for p, _ in blocks]).buffer(1.5)
        grown = hill_trees(near, peak, streets.buffer(.45))
        for t in tiles:
            kept = []
            for tree in t.trees:
                x, z, y = t.origin[0]+tree[0]/100, t.origin[1]+tree[1]/100, tree[2]/10
                point = Point(x, z)
                if after.covers(point) or solid.covers(point) or (before.covers(point) and y > ground_at(x, z)[0]+1):
                    continue
                kept.append(tree)
            kept.extend((round((x-t.origin[0])*100), round((z-t.origin[1])*100), *rest) for x, z, *rest in grown
                        if t.origin[0] <= x < t.origin[0]+CHUNK and t.origin[1] <= z < t.origin[1]+CHUNK)
            t.trees = kept
            parts = [(piece, attrs) for poly, attrs in blocks for piece in polygons(poly.intersection(t.box))
                     if piece.area >= .01]
            if parts:
                t.add_buildings(parts)
            t.write()
        set_overview(output, manifest, {(int(x), int(z)): terrain[j, i]
                     for j, z in enumerate(zs) for i, x in enumerate(xs) if hill[j, i]})
        changed[entry['name']] = before, after, blocks, ground_at
    packed = gzip.compress(bytes(data), compresslevel=6, mtime=0)
    blob.write_bytes(packed)
    peaks['bytes'] = len(packed)
    return changed


def hill_trees(triangles, peak, streets):
    """karst.generate's planting density and scatter's peak species, on the new faces."""
    rng = np.random.default_rng(peak['osm'])
    cross = np.cross(triangles[:, 1, :3]-triangles[:, 0, :3], triangles[:, 2, :3]-triangles[:, 0, :3])
    weights = np.array(CONFIG['weights']['peak'], float)
    weights /= weights.sum()
    trees, spots = [], []
    for tri, normal, size in zip(triangles, cross, np.linalg.norm(cross, axis=1)/2):
        if size == 0 or tri[:, 6].min() >= .5:
            continue
        normal = normal/(2*size)
        for _ in range(rng.poisson(size/CONFIG['peakAreaPerTree'])):
            mix = rng.dirichlet([1, 1, 1])
            if mix@tri[:, 6] >= .5:
                continue
            x, y, z = mix@tri[:, :3]-.3*normal
            if any(math.hypot(x-a, z-b) < CONFIG['minSeparation'] for a, b in spots) or streets.covers(Point(x, z)):
                continue
            spots.append((x, z))
            kind = SPECIES_IDS[rng.choice(len(SPECIES_IDS), p=weights)]
            trees.append((x, z, round(10*y), kind, int(rng.integers(82, 125)), int(rng.integers(256)),
                          int(rng.integers(256)), round(normal[0]*127), round(normal[2]*127)))
    return trees


def set_overview(output, manifest, heights):
    view = manifest['overview']
    left, top, width, depth = manifest['extent']
    step = view['step']
    grid = np.fromfile(output/view['heights']['file'], '<i2').reshape(depth//step+1, width//step+1)
    for (x, z), value in heights.items():
        if (x-left) % step == 0 and (z-top) % step == 0:
            grid[(z-top)//step, (x-left)//step] = value
    grid.tofile(output/view['heights']['file'])


if __name__ == '__main__':
    import argparse
    from peak_sectors import write_distant_buildings, write_opening, write_peak_sectors

    parser = argparse.ArgumentParser(description='Trim listed peaks in a finished world.')
    parser.add_argument('world', type=Path, nargs='?', default=Path(OUT))
    world = parser.parse_args().world
    file = world/'manifest.json'
    manifest = json.loads(file.read_bytes())
    for name, (before, after, blocks, _) in trim(world, manifest).items():
        print(f'{name}: {before.area:.0f} -> {after.area:.0f} m2, {len(blocks)} buildings restored')
    write_peak_sectors(world, manifest['peaks'])
    manifest['distantBuildings'] = write_distant_buildings(world, manifest['chunks'])
    write_opening(world, manifest)
    file.write_text(json.dumps(manifest, separators=(',', ':'))+'\n')
