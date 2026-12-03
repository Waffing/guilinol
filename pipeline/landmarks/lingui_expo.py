"""Lingui exhibition centre, OSM relation 20148372 (plan in local metres)."""
import json
import sys
from pathlib import Path

import trimesh
from shapely.geometry import Polygon

from lingui_culture import prism
from world_surface import Surface


def build(directory):
    rings = json.loads(Path(__file__).with_name('lingui_expo_plan.json').read_text())
    terrain = Surface()
    anchor = (-15244, 3411)
    datum = terrain.sample(*anchor)[0]
    halls = [(Polygon(rings['1416969277'], [rings[key] for key in
             ('1472182558', '1472182559', '1472182560')]), 19),
             (Polygon(rings['1472184907'], [rings['1472184908']]), 13)]
    scene = trimesh.Scene()
    collision = []
    for level in range(3):
        parent = f'lod{level}'
        scene.graph.update(frame_to=parent, frame_from=scene.graph.base_frame)
        slots = {'curtain_wall': [], 'metal_roof': []}
        for outline, eave in halls:
            body = prism(outline, -8, eave)
            lower = body.vertices[:, 1] < -7.99
            body.vertices[lower, 1] = [terrain.sample(anchor[0]+east, anchor[1]+south)[0]-datum-.08
                                       for east, _, south in body.vertices[lower]]
            slots['curtain_wall'].append(body)
            if level == 0:
                collision.append(body.copy())
            for inset, bottom, top in ([(0, 0, 2), (4, 2, 4), (13, 4, 6)] if level == 0 else
                                       [(0, 0, 3), (10, 3, 6)] if level == 1 else [(0, 0, 5)]):
                terrace = outline.buffer(-inset, join_style='mitre')
                for part in getattr(terrace, 'geoms', [terrace]):
                    if not part.is_empty:
                        slots['metal_roof'].append(prism(part, eave+bottom, eave+top))
        opaque = []
        for slot, pieces in slots.items():
            merged = trimesh.util.concatenate(pieces)
            color = '#63818b' if slot == 'curtain_wall' else '#a4afb1'
            merged.visual.face_colors = trimesh.visual.color.hex_to_rgba(color)
            opaque.append(merged)
        scene.add_geometry(trimesh.util.concatenate(opaque), node_name=f'{parent}_exterior', parent_node_name=parent)
    scene.add_geometry(trimesh.util.concatenate(collision), node_name='collision_halls')
    scene.export(directory/'lingui_expo.glb')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
