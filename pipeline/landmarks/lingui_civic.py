"""Public exterior of the Guilin civic centre, with two open courtyards."""
import gzip
import json
import struct
import sys
from pathlib import Path

import trimesh
import numpy as np
from shapely import union_all
from shapely.geometry import Polygon, box

from lingui_culture import prism
from world_surface import Surface

ORIGIN = (-12575, 4584)


def road_clearance(terrain, outline):
    streets = []
    for (east, south), filename in terrain.files.items():
        dx, dz = east-ORIGIN[0], south-ORIGIN[1]
        if not outline.envelope.intersects(box(dx-1, dz-1, dx+terrain.size+1, dz+terrain.size+1)):
            continue
        raw = gzip.decompress((terrain.directory/filename).read_bytes())
        vertices, indices, length = struct.unpack_from('<3I', raw, 4)
        start = 16924 + vertices*9 + indices*4
        paths = json.loads(raw[start:start+length])[1][0]
        for kind, *loops in paths:
            if kind in (0, 1, 4, 5, 6):
                rings = [np.asarray(loop)/100 + [dx, dz] for loop in loops]
                streets.append(Polygon(rings[0], rings[1:]).buffer(0))
    return union_all(streets).buffer(.25, join_style='mitre')


def build(directory):
    rings = json.loads(Path(__file__).with_name('lingui_civic_plan.json').read_text())
    outline = Polygon(rings['1005884437'], [rings['1005884438'], rings['1005884439']])
    terrain = Surface()
    outline = outline.difference(road_clearance(terrain, outline))
    datum = terrain.sample(*ORIGIN)[0]
    body = prism(outline, -10, 28)
    lower = body.vertices[:, 1] < -9.99
    body.vertices[lower, 1] = [terrain.sample(ORIGIN[0]+east, ORIGIN[1]+south)[0]-datum-.08
                               for east, _, south in body.vertices[lower]]
    scene = trimesh.Scene()
    for level in range(3):
        parent = f'lod{level}'
        scene.graph.update(frame_to=parent, frame_from=scene.graph.base_frame)
        walls = body.copy()
        walls.visual.face_colors = [188, 180, 167, 255]
        pieces = [walls]
        if level < 2:
            for base in range(7, 26, 4 if level == 0 else 8):
                outline_band = outline.buffer(.12, join_style='mitre').difference(outline)
                for part in getattr(outline_band, 'geoms', [outline_band]):
                    band = prism(part, base, base+1.45)
                    band.visual.face_colors = [101, 123, 133, 255]
                    pieces.append(band)
        scene.add_geometry(trimesh.util.concatenate(pieces), node_name=parent+'_exterior', parent_node_name=parent)
    scene.add_geometry(body.copy(), node_name='collision_civic')
    scene.export(directory/'lingui_civic.glb')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
