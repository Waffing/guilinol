"""Open-sided waterside hall and the covered approach from Fanglian's west bank."""
from pathlib import Path
import sys

import trimesh
from park_roof import add_parts, add_structure, block, hip_roof


def build(output):
    # Relative to the lakebed at 147.60 m. The west bank at x=-20 is 150.11 m.
    floor = 2.52
    deck = [block((0,floor-.16,0),(9,.32,16)),
            block((-12.25,floor-.16,0),(15.5,.32,2.8)),
            block((6,floor-.16,0),(3,.32,5.5))]
    piers = [block((x,1.08,z),(.54,2.26,.54))
             for x in (-3.7,3.7) for z in (-7,0,7)]
    columns = [block((x,floor+1.55,z),(.30,3.1,.30))
               for x in (-3.7,3.7) for z in (-7,-2,2,7)]
    for x in (-18,-12,-6):
        columns.extend(block((x,floor+1.28,z),(.26,2.56,.26)) for z in (-1.22,1.22))
    scene = trimesh.Scene()
    for level in range(3):
        group = f'lod{level}'
        scene.graph.update(frame_from=scene.graph.base_frame,frame_to=group)
        structure = [((172,167,156),deck+piers)]
        attic = block((0,floor+3.72,0),(5.8,1.96,5))
        visible_columns = columns if level==0 else columns[:8]+columns[8::2]
        structure.append(((217,209,190),visible_columns+[attic]))
        main = hip_roof(17.8,9.8,1.9,floor+3.1)
        main.apply_transform(trimesh.transformations.rotation_matrix(1.5707963,[0,1,0]))
        approach = hip_roof(16,3.5,.8,floor+2.56)
        approach.apply_translation((-12.2,0,0))
        roofs = [main,approach,hip_roof(7.2,6.4,1.4,floor+4.7)]
        add_parts(scene,group,'roof_tile',(90,96,92),roofs)
        if level < 2:
            rails = [block((-12.25,floor+.86,z),(15.5,.14,.12)) for z in (-1.34,1.34)]
            structure.append(((130,107,87),rails))
        add_structure(scene,group,'pavilion_structure',structure)
    guards = [block((-12.25,floor+.43,z),(15.5,.86,.12)) for z in (-1.34,1.34)]
    scene.add_geometry(trimesh.util.concatenate(deck+piers+columns+guards),node_name='collision_waterfront')
    scene.export(output/'fanglian_pavilion.glb')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
