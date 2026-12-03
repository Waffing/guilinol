"""Lingui civic ensemble. Build against the full world-24e2b60b5bf5 terrain."""
import json
import gzip
import struct
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np
import trimesh
from shapely import affinity, union_all
from shapely.geometry import Polygon
from world_surface import Surface

NAME = 'lingui_culture'
ORIGIN = (-14020, 3600)
PALETTE = {'culture_stone': '#c6bdb0', 'culture_roof': '#586270',
           'culture_curtain_glass': '#687e8b'}


def neighbouring_surfaces(terrain):
    obstacles = []
    original_buildings = {410378208, 241851341, 3419830599}
    for (east, south), filename in terrain.files.items():
        if filename not in {f'{column}_{row}.glc' for column in (49, 50, 51) for row in (52, 53)}:
            continue
        raw = gzip.decompress((terrain.directory/filename).read_bytes())
        vertices, indices, length = struct.unpack_from('<III', raw, 4)
        offset = 16924 + 9*vertices + 4*indices
        buildings, streets, *_ = json.loads(raw[offset:offset+length])
        rings = [building[2] for building in buildings if building[5] not in original_buildings]
        rings.extend(path[1:] for path in streets[0] if path[0] in (0, 1, 4, 5, 6))
        for loops in rings:
            coords = [np.asarray(loop)/100 + [east-ORIGIN[0], south-ORIGIN[1]] for loop in loops]
            obstacles.append(Polygon(coords[0], coords[1:]).buffer(0))
    return union_all(obstacles).buffer(.25, join_style='mitre')


def prism(polygon, low, high):
    solid = trimesh.creation.extrude_polygon(polygon, high-low, engine='earcut')
    solid.vertices = np.column_stack((solid.vertices[:, 0], solid.vertices[:, 2]+low,
                                      solid.vertices[:, 1]))
    solid.invert()
    return solid


def build(directory):
    plan = json.loads(Path(__file__).with_name(NAME+'_plan.json').read_text())
    terrain = Surface()
    keep_clear = neighbouring_surfaces(terrain)
    datum = terrain.sample(*ORIGIN)[0]

    def ground(east, south):
        return terrain.sample(east+ORIGIN[0], south+ORIGIN[1], include_peaks=False)[0]-datum

    scene = trimesh.Scene()
    solids = []
    buildings = [('709858271', 23, .66), ('709858273', 18, .83), ('709859462', 16, .94)]
    for level in range(3):
        buckets = defaultdict(list)
        parent = f'lod{level}'
        scene.graph.update(frame_to=parent, frame_from=scene.graph.base_frame)
        for key, height, crown_scale in buildings:
            holes = [plan['709859463']] if key == '709859462' else []
            footprint = Polygon(plan[key], holes).difference(keep_clear)
            body = prism(footprint, -4, height)
            lower = body.vertices[:, 1] < -3.99
            body.vertices[lower, 1] = [ground(east, south)-.08 for east, _, south in body.vertices[lower]]
            buckets['culture_stone'].append(body)
            if not level:
                solids.append(body.copy())
            crown = (footprint.buffer(-2, join_style='mitre') if holes else
                     affinity.scale(footprint, crown_scale, crown_scale, origin='centroid'))
            rise = 8 if key == '709858271' else 4
            buckets['culture_roof'].append(prism(crown, height, height+rise))
            if level < 2:
                for bottom in ([5, 10] if level == 0 else [5]):
                    band = footprint.buffer(.16, join_style='mitre').difference(footprint)
                    for piece in getattr(band, 'geoms', [band]):
                        buckets['culture_curtain_glass'].append(prism(piece, bottom, bottom+2.3))
        opaque_parts, colors = [], []
        for slot in ('culture_stone', 'culture_roof'):
            srgb = trimesh.visual.color.hex_to_rgba(PALETTE[slot])[:3] / 255
            linear = np.where(srgb <= .04045, srgb / 12.92, ((srgb + .055) / 1.055)**2.4)
            rgba = np.r_[np.rint(linear * 255), 255].astype(np.uint8)
            for piece in buckets.pop(slot):
                opaque_parts.append(piece)
                colors.append(np.tile(rgba, (len(piece.vertices), 1)))
        opaque = trimesh.util.concatenate(opaque_parts)
        opaque.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
            name='culture_opaque', baseColorFactor=[255]*4, metallicFactor=0, roughnessFactor=.85))
        opaque.visual.vertex_attributes['color'] = np.vstack(colors)
        scene.add_geometry(opaque, node_name=parent+'_opaque', parent_node_name=parent)
        for slot, pieces in buckets.items():
            merged = trimesh.util.concatenate(pieces)
            merged.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
                name=slot, baseColorFactor=trimesh.visual.color.hex_to_rgba(PALETTE[slot]), roughnessFactor=.85))
            scene.add_geometry(merged, node_name=parent+'_'+slot, parent_node_name=parent)
    scene.add_geometry(trimesh.util.concatenate(solids), node_name='collision_culture')
    scene.export(directory/(NAME+'.glb'))


if __name__ == '__main__':
    build(Path(sys.argv[1]))
