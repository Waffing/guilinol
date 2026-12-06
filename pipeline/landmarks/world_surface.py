"""Heights on the rendered GL04 terrain triangles and water quads."""
import gzip
import json
import math
import struct
from functools import lru_cache
from pathlib import Path

import numpy as np
import shapely

WORLD = Path(__file__).resolve().parents[2] / 'public/world'
DRY = -32768

_WANGCHENG_KNOT_X = np.array([-602.0, -596.0, -592.0, -580.0, -568.0, -556.0, -544.0, -528.0, -512.0, -496.0, -480.0, -464.0, -448.0])
_WANGCHENG_KNOT_Y = np.array([155.70, 157.16, 157.22, 157.22, 157.08, 156.82, 156.34, 155.52, 154.56, 153.60, 152.68, 152.00, 151.72])


def _smooth01(edge0, edge1, x):
    t = np.clip((x - edge0) / (edge1 - edge0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def wangcheng_graded_dm(wx, wz, orig_dm):
    """Exact mirror of web/src/ground-repair.ts wangchengGradedHeightDm (IDOK-609)."""
    if wx <= -602.5 or wx >= -436.0 or wz <= -88.0 or wz >= -2.0:
        return int(orig_dm)
    z_curb = -76.7 + (wx + 594.3) * 0.2555
    d_south = wz - z_curb
    w_north = float(_smooth01(-11.0, -3.0, d_south))
    w_west = float(_smooth01(-602.5, -595.5, wx))
    w_east = 1.0 - float(_smooth01(-452.0, -436.0, wx))
    w_south = 1.0 - float(_smooth01(-22.0, -4.0, wz))
    w = w_north * w_west * w_east * w_south
    if w <= 1e-4:
        return int(orig_dm)
    y_road = float(np.interp(wx, _WANGCHENG_KNOT_X, _WANGCHENG_KNOT_Y))
    y_target = y_road - 0.018 * max(0.0, d_south)
    orig = float(orig_dm) / 10.0
    if y_target <= orig:
        return int(orig_dm)
    blended = min(y_road, orig + w * (y_target - orig))
    return max(int(orig_dm), int(math.floor(blended * 10.0 + 0.5)))


def _apply_wangcheng_grade(origin, ground, water, grid):
    ox, oz = origin
    out = ground.copy()
    rows, cols = out.shape
    for r in range(rows):
        wz = oz + r * grid
        if wz <= -88.0 or wz >= -2.0:
            continue
        for c in range(cols):
            wx = ox + c * grid
            if wx <= -602.5 or wx >= -436.0 or water[r, c] != DRY:
                continue
            orig_dm = int(round(out[r, c] * 10.0))
            next_dm = wangcheng_graded_dm(wx, wz, orig_dm)
            if next_dm > orig_dm:
                out[r, c] = next_dm / 10.0
    return out


class PeakSurface:
    def __init__(self, directory, peaks, left, top, size):
        self.left, self.top, self.size = left, top, size
        self.peak_tiles = {}
        packed = gzip.decompress((directory / peaks['file']).read_bytes())
        if packed[:4] != b'PK02':
            raise ValueError('Invalid packed mountain header')
        for peak in peaks['entries']:
            if not peak.get('model') and peak['lods']:
                lod = peak['lods'][0]
                vertices = np.frombuffer(packed,'<i2',lod['vertices']*3,lod['offset']).reshape(-1,3)/100 + peak['center']
                faces = np.frombuffer(packed,'<u2',lod['indices'],lod['indexOffset']).reshape(-1,3)
                tris = vertices[faces]
                normal = np.cross(tris[:,1]-tris[:,0],tris[:,2]-tris[:,0])
                valid = normal[:,1]>1e-8
                tris, normal = tris[valid], normal[valid]
                tree = shapely.STRtree(shapely.polygons(tris[:,:,::2]))
                lo,hi = np.floor((vertices[:,::2].min(axis=0)-[self.left,self.top])/self.size).astype(int), np.floor((vertices[:,::2].max(axis=0)-[self.left,self.top])/self.size).astype(int)
                for row in range(lo[1],hi[1]+1):
                    for col in range(lo[0],hi[0]+1):
                        self.peak_tiles.setdefault((col,row),[]).append((tree,tris[:,0],normal))

    def height(self,x,z,y):
        key = (math.floor((x-self.left)/self.size),math.floor((z-self.top)/self.size))
        for tree,points,normal in self.peak_tiles.get(key,()):
            faces = tree.query(shapely.Point(x,z),predicate='intersects')
            if len(faces):
                a, n = points[faces], normal[faces]
                heights = a[:,1]-((x-a[:,0])*n[:,0]+(z-a[:,2])*n[:,2])/n[:,1]
                y=max(y,float(heights.max()))
        return y


class Surface:
    def __init__(self, directory=WORLD, manifest=None):
        self.directory = Path(directory)
        if manifest is None:
            manifest = json.loads((self.directory / 'manifest.json').read_text())
        self.left, self.top, self.width, self.depth = manifest['extent']
        self.size = manifest['chunkSize']
        self.dev_source = manifest.get('source_world', {}) if 'dev_bbox' in manifest else {}
        self.grid = manifest['grid']
        self.shoulders_baked = 'ground-shoulders' in manifest.get('bakedFixes', [])
        self.files = {(c['x'], c['z']): c['file'] for c in manifest['chunks']}
        self.entries = {p['id']: p for p in manifest['landmarks']}

        self.peaks = PeakSurface(self.directory, manifest['peaks'], self.left, self.top, self.size)
        for peak in manifest['peaks']['entries']:
            if model := peak.get('model'):
                x, y, z = peak['center']
                self.entries[Path(model).stem] = dict(file=model, position=[x, peak.get('baseHeight', y), z], rotation=0)

    @lru_cache(maxsize=96)
    def tile(self, origin):
        data = gzip.decompress((self.directory / self.files[origin]).read_bytes())
        magic, vertices, indices, collision, image, deck = struct.unpack_from('<4s5I', data)
        n = self.size // self.grid + 1
        field_bytes = n * n * 2
        tail = 24 + 2 * field_bytes + vertices * 9 + indices * 4 + collision + image + deck * 18
        extra = len(data) - tail
        if magic != b'GL04' or extra not in (0, field_bytes):
            raise ValueError(f'Invalid GL04 at {origin}')
        def field(offset):
            return np.frombuffer(data, '<i2', n*n, offset).reshape(n, n)
        water = field(24 + field_bytes)
        ground = field(tail if extra else 24).astype(float) / 10
        if origin in ((-1280, 256), (-1024, 256)):
            channel = json.loads((Path(__file__).resolve().parents[1] / 'data/landmarks/yangqiao-channel.json').read_bytes())
            water = water.copy()
            for east, south, level in channel['cuts']:
                column, row = (east-origin[0])//self.grid, (south-origin[1])//self.grid
                if 0 <= column < n and 0 <= row < n:
                    ground[row,column] = min(ground[row,column], level/10)
                    if ground[row,column] < channel['waterDm']/10:
                        water[row,column] = channel['waterDm']
        # The pack already holds the grading once pipeline/fixes/ground-shoulders.json is baked (IDOK-1056).
        if origin in ((-768, -256), (-512, -256)) and not self.shoulders_baked:
            ground = _apply_wangcheng_grade(origin, ground, water, self.grid)
        # world.ts stitches dry chunk edges to the 32 m overview grid.
        for edge, wet in ((ground[0], water[0]), (ground[-1], water[-1]),
                          (ground[:, 0], water[:, 0]), (ground[:, -1], water[:, -1])):
            if np.all(wet == DRY):
                edge[:] = np.interp(np.arange(n), np.arange(0, n, 8), edge[::8])
        stride = 1 if np.any(water != DRY) else 2
        return ground[::stride, ::stride], water, self.grid * stride

    @lru_cache(maxsize=24)
    def roof_tile(self, origin):
        data = gzip.decompress((self.directory/self.files[origin]).read_bytes())
        _, vertices, indices, length, _, _ = struct.unpack_from('<4s5I',data)
        n = self.size//self.grid+1
        offset = 24+4*n*n+9*vertices+4*indices
        rings = json.loads(data[offset:offset+length])[0]
        shapes, levels = [], []
        for _,top,loops,*_ in rings:
            outlines = [np.asarray(loop)/100+origin for loop in loops]
            shapes.append(shapely.Polygon(outlines[0],outlines[1:]))
            levels.append(top/10)
        return shapely.STRtree(shapes),np.array(levels)

    def roof(self,x,z):
        origin=(self.left+math.floor((x-self.left)/self.size)*self.size,
                self.top+math.floor((z-self.top)/self.size)*self.size)
        tree,levels=self.roof_tile(origin)
        ids=tree.query(shapely.Point(x,z),predicate='intersects')
        return float(levels[ids].max()) if len(ids) else None

    def sample(self, x, z, *, include_peaks=True):
        if not (self.left <= x <= self.left+self.width and self.top <= z <= self.top+self.depth):
            raise ValueError(f'Outside world extent at {(x, z)}')
        ox = min(self.left+self.width-self.size, self.left + math.floor((x-self.left)/self.size)*self.size)
        oz = min(self.top+self.depth-self.size, self.top + math.floor((z-self.top)/self.size)*self.size)
        ground, water, step = self.tile((ox, oz))
        def cell(spacing):
            u, v = (x-ox)/spacing, (z-oz)/spacing
            i, j = min(int(u), self.size//spacing-1), min(int(v), self.size//spacing-1)
            return i, j, u-i, v-j
        i, j, u, v = cell(step)
        (a, b), (c, d) = ground[j:j+2, i:i+2]
        y = a+(b-a)*u+(c-a)*v if u+v <= 1 else d+(c-d)*(1-u)+(b-d)*(1-v)
        if include_peaks:
            y = self.peaks.height(x,z,y)
        i, j, _, _ = cell(self.grid)
        level = water[j:j+2, i:i+2].max()
        return float(y), None if level == DRY else float(level)/10


class LandmarkSurface:
    def __init__(self, surface, landmark):
        self.name = landmark
        self.surface = surface
        self.model_terrain = None
        if landmark not in surface.entries and surface.dev_source and landmark.isidentifier():
            path = Path(__file__).resolve().parents[1]/'data/landmarks'/f'{landmark}-terrain.json'
            if path.is_file():
                from model_terrain import ModelTerrain
                document = json.loads(path.read_bytes())
                if document['source_world'] != surface.dev_source['sha256'] or document['model'] != landmark:
                    raise ValueError(f'Model terrain source mismatch: {landmark}')
                self.model_terrain = ModelTerrain(document)
                entry = document['placement']
            else:
                entry = surface.entries[landmark]
        else:
            entry = surface.entries[landmark]
        self.x, self.y, self.z = entry['position']
        angle = math.radians(entry['rotation'])
        self.cos, self.sin = math.cos(angle), math.sin(angle)

    def sample(self, x, z):
        terrain = self.model_terrain or self.surface
        ground, water = terrain.sample(self.x+self.cos*x+self.sin*z, self.z-self.sin*x+self.cos*z)
        return ground-self.y, None if water is None else water-self.y

    def roof(self,x,z):
        height=self.surface.roof(self.x+self.cos*x+self.sin*z,self.z-self.sin*x+self.cos*z)
        return None if height is None else height-self.y

    def ground(self, x, z):
        return self.sample(x, z)[0]

    def water(self, x, z):
        return self.sample(x, z)[1]
