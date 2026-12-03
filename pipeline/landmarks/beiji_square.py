"""Paint the four approaches to Beiji Square on the emitted carriageway."""
from pathlib import Path
import sys

import numpy as np
import shapely
import trimesh

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from common import ll2xz
from seam_streets import Streets
from world_surface import Surface
from park_roof import add_parts

ORIGIN = np.array(ll2xz(25.30503,110.29563))
def build(output):
    surface = Surface()
    streets = Streets(surface)
    datum = surface.sample(*ORIGIN)[0]
    tile = tuple((ORIGIN//256*256).astype(int))
    index, kinds, _ = streets.tile(tile)
    carriageway = shapely.union_all([shapely.make_valid(p) for p,k in zip(index.geometries,kinds) if k==0])
    scene = trimesh.Scene()
    # Keep the native zebra bars and the curb gaps on the same alignment.
    # The orthophoto shows a coloured field between the white bars.
    local = index.query(shapely.Point(ORIGIN).buffer(34),predicate='intersects')
    marks = [index.geometries[i] for i in local if kinds[i]==2]
    bars = [p for p in marks if 1.6<p.area<2.15 and 8<p.length<11]
    exclusions = shapely.union_all([index.geometries[i] for i in local if kinds[i]!=0])
    paint = []
    # Fill the narrow gaps between adjacent bars. Two perpendicular
    # crossings can meet at a corner without sharing a painted triangle.
    patches = []
    for i,first in enumerate(bars):
        for second in bars[i+1:]:
            if first.distance(second)>.75:
                continue
            hull = first.union(second).convex_hull
            if hull.area>first.area+second.area+3.3:
                continue
            patches.append(hull)
    fields = shapely.union_all(patches).intersection(carriageway).difference(exclusions)
    for field in shapely.get_parts(fields):
        for tri in shapely.get_parts(shapely.constrained_delaunay_triangles(field)):
            points = list(shapely.orient_polygons(tri,exterior_cw=True).exterior.coords)[:3]
            verts = []
            for x,z in points:
                # Probe just inside this field to avoid sampling the raised curb at its boundary.
                px,pz = np.array([x,z])*.999+np.asarray(tri.centroid.coords[0])*.001
                verts.append((x-ORIGIN[0],streets.at(px,pz)[0]-datum+.012,z-ORIGIN[1]))
            paint.append(trimesh.Trimesh(verts,[(0,1,2)],process=False))
    for level in range(3):
        group = f'lod{level}'
        scene.graph.update(frame_from=scene.graph.base_frame,frame_to=group)
        # Boundary slivers smaller than a visible pixel disappear first.
        min_area = (0,.035,.18)[level]
        visible = [triangle for triangle in paint if triangle.area>min_area]
        add_parts(scene,group,'crossing_surface',(153,85,77),visible)
    scene.export(output/'beiji_square.glb')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
