"""Hipped timber roofs with a raised corner at each end of the eaves."""
import numpy as np
import trimesh


def hip_roof(width, depth, rise, eave):
    # Keep a short ridge even when the pavilion has a square plan.
    ridge = max(.1, (width-depth)/2)
    x, z = width/2, depth/2
    outline = [(-x, -z), (0, -z), (x, -z), (x, 0),
               (x, z), (0, z), (-x, z), (-x, 0)]
    vertices = [(a, eave + (.32 if a and b else 0), b) for a, b in outline]
    vertices += [(-ridge, eave+rise, 0), (ridge, eave+rise, 0)]
    faces = [(0,8,1),(1,8,9),(1,9,2),(2,9,3),(3,9,4),
             (4,9,5),(5,9,8),(5,8,6),(6,8,7),(7,8,0)]
    # Close the soffit so the rafters bear on the beams under the eaves.
    underside = len(vertices)
    vertices.extend((a,eave-.12,b) for a,b in outline)
    vertices.append((0,eave-.12,0))
    for i in range(len(outline)):
        j = (i+1)%len(outline)
        faces.extend([(i,j,underside+j),(i,underside+j,underside+i),
                      (underside+i,underside+j,len(vertices)-1)])
    mesh = trimesh.Trimesh(vertices, faces, process=False)
    if mesh.face_normals[0,1] < 0:
        mesh.invert()
    return mesh


def block(center, extents):
    mesh = trimesh.creation.box(extents=extents)
    mesh.apply_translation(center)
    return mesh


def add_parts(scene, group, material, rgb, meshes):
    geometry = trimesh.util.concatenate(meshes)
    geometry.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
        name=material, baseColorFactor=[*rgb,255], metallicFactor=0, roughnessFactor=.9,
        doubleSided=True))
    scene.add_geometry(geometry, node_name=f'{group}_{material}', parent_node_name=group)

def add_structure(scene, group, name, batches):
    """Bake opaque structural finishes into vertex colours for one draw per pass."""
    parts = []
    colors = []
    for rgb,meshes in batches:
        for mesh in meshes:
            parts.append(mesh)
            colors.append(np.tile([*rgb,255],(len(mesh.vertices),1)))
    geometry = trimesh.util.concatenate(parts)
    geometry.visual = trimesh.visual.TextureVisuals(material=trimesh.visual.material.PBRMaterial(
        name=name, baseColorFactor=[255,255,255,255], metallicFactor=0, roughnessFactor=.9))
    geometry.visual.vertex_attributes['color'] = np.vstack(colors).astype('uint8')
    scene.add_geometry(geometry,node_name=f'{group}_{name}',parent_node_name=group)
