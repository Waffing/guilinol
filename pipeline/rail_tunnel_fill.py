"""Apply a bounded fill above selected tunnel chainages in the finished GL04 grid."""
import gzip
import json
import math
import struct

import numpy as np
from shapely import LineString, box, distance, points, union_all
from shapely.ops import substring

from check_rail_section_tracks import load_tracks
from features import points as way_points
from rail_sections import designs


def bake(world, manifest, surface):
    galleries = []
    for tile in manifest['chunks']:
        tile.pop('railGallery', None)
    for design in designs():
        if fill := design.get('tunnelFill'):
            _fill(world, manifest, surface, fill)
            groups = design.get('galleryWayGroups', [])
            if 'sharedGalleryWays' in design:
                groups = [design['sharedGalleryWays'], *groups]
            for ids in groups:
                from rail_gallery import bake as bake_gallery
                galleries.append(bake_gallery(world, manifest, surface, ids))
    if galleries:
        manifest['railGallery'] = galleries[0]
        manifest['railGalleries'] = galleries


def _fill(world, manifest, surface, fill):
    ways = load_tracks(set(map(int, fill['chainages'])))
    bands = []
    for wid, intervals in fill['chainages'].items():
        axis = LineString(way_points(ways[int(wid)]))
        bands.extend(substring(axis, start, end) for start, end in intervals)
    band = union_all(bands)
    for tile in manifest['chunks']:
        x, z = tile['x'], tile['z']
        if band.distance(box(x, z, x + surface.size, z + surface.size)) >= fill['radiusM']:
            continue
        grid, _, step = surface.tile((x, z))
        # The two triangles supported by a vertex may reach a cell diagonal away.
        radius = fill['radiusM'] - math.sqrt(2) * step
        j, i = np.indices(grid.shape)
        gaps = distance(points(x + i.ravel()*step, z + j.ravel()*step), band)
        inside = np.flatnonzero(gaps < radius)
        if not len(inside):
            continue
        path = world / tile['file']
        data = gzip.decompress(path.read_bytes())
        vertices, indices, length = struct.unpack_from('<3I', data, 4)
        offset = 16924 + 9*vertices + 4*indices
        collision = json.loads(data[offset:offset+length])
        existing = dict(collision[6])
        for idx in inside:
            u = 1 - gaps[idx]/radius
            lift = fill['maxLiftM'] * u*u*(3 - 2*u)
            cm = existing.get(int(idx), round(grid.flat[idx]*100))
            raised = cm + math.floor(100*lift + 1e-7)
            if raised > cm:
                existing[int(idx)] = raised
        collision[6] = sorted(existing.items())
        packed = json.dumps(collision, separators=(',', ':')).encode()
        path.write_bytes(gzip.compress(data[:12] + struct.pack('<I', len(packed))
                         + data[16:offset] + packed + data[offset+length:], mtime=0))
        tile['bytes'] = path.stat().st_size
