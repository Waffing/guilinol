"""Station shell on OSM relation 6792962; heights are estimated from photos."""
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw
from shapely import Polygon, constrained_delaunay_triangles
from shapely.affinity import translate
from shapely.geometry.polygon import orient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from common import ll2xz, load_osm
from features import area
from m26_16_kit import export_landmark_glb, get_font
from uni_kit import edges, quad, slab
from world_surface import LandmarkSurface, Surface

NAME = 'guilin_north_station'
CENTER = ll2xz(25.33185, 110.29745)
BORES = (1013517918, 1013517919)


def local(shape):
    return translate(shape, -CENTER[0], -CENTER[1])


def skin(builder, shape, top, bottom=None, entry=None):
    for triangle in constrained_delaunay_triangles(shape).geoms:
        builder.face([(x, top, z) for x, z in list(triangle.exterior.coords)[:3]], (0, 1, 0), 'roof')
    for ring in [shape.exterior, *shape.interiors]:
        for _, start, end, length, axis, normal in edges(np.asarray(ring.coords[:-1]), .05):
            direction = np.asarray(axis)
            steps = set(np.linspace(0, length, 1 + int(np.ceil(length / 4))))
            portal = entry is not None and np.allclose(start, entry)
            if portal:
                steps.update((length / 2 - 4, length / 2 + 4))
            ordered = sorted(steps)
            for left, right in zip(ordered, ordered[1:]):
                a, b = start + left * direction, start + right * direction
                floor = [builder.grade(*point) - .04 if bottom is None else bottom for point in (a, b)]
                if portal and abs((left + right - length) / 2) < 4:
                    floor = [top - 12.7] * 2
                face = [(a[0], floor[0], a[1]), (b[0], floor[1], b[1]),
                        (b[0], top, b[1]), (a[0], top, a[1])]
                outward = (normal[0], 0, normal[1])
                builder.face(face, outward, 'wall'); builder.hit_quad(face, outward)
            if length >= 8:
                bands = [(top-4.8,top-.9),(top-10.8,top-7),(top-16,top-13)] if bottom is None else [(bottom+.45,top-.55)]
                for low, high in bands:
                    spans = [(1,length/2-4),(length/2+4,length-1)] if portal and low<top-12.7 else [(1,length-1)]
                    for left,right in spans:
                        quad(builder,start+direction*left,start+direction*right,low,high,.05,normal,'glass')
                        if builder.detail:
                            for offset in np.arange(left+1,right-.2,3.4):
                                pillar = start+direction*offset
                                quad(builder,pillar,pillar+.18*direction,low,high,.09,normal,'wall')


def main(out):
    relation = next(row for row in load_osm() if row['type']=='relation' and row['id']==6792962)
    hall = orient(local(area(relation)))
    if len(hall.interiors) != 2:
        raise ValueError('Recheck north station courtyards')
    world = Surface()
    world.entries.setdefault(NAME, dict(position=[CENTER[0], world.sample(*CENTER)[0], CENTER[1]], rotation=0))
    surface = LandmarkSurface(world, NAME)
    facade = max((edge for edge in edges(np.array(hall.exterior.coords[:-1]))
                  if edge[-1][0] > .65 and abs((edge[1][1]+edge[2][1])/2)<55), key=lambda edge:edge[3])
    _, start, end, length, axis, normal = facade
    axis, normal = np.array(axis), np.array(normal); mid = (start+end)/2
    def tier(span, front, back):
        corners = [mid+axis*distance+normal*depth for distance,depth in
                   ((-span,back),(span,back),(span,front),(-span,front))]
        return orient(Polygon(corners).intersection(hall))

    image = Image.new('RGB',(512,512),'#e2e0dc'); draw = ImageDraw.Draw(image)
    rects = {'wall':(0,0,32,32),'roof':(32,0,32,32),'glass':(64,0,32,32),'sign':(0,64,512,160)}
    draw.rectangle((32,0,63,31),fill='#9c9d9f');draw.rectangle((64,0,95,31),fill='#627f8b')
    draw.text((256,112),'桂 林 北 站',font=get_font(76,sans=True),fill='#9e332f',anchor='mm')
    draw.text((256,192),'GUILINBEI RAILWAY STATION',font=get_font(27,sans=True),fill='#383e40',anchor='mm')

    def build(builder):
        datum = builder.grade(*mid)
        skin(builder,hall,datum+18,entry=start)
        for span,front,back,low,high in [(22,0,-34,18,22),(15,-.5,-28,22,29),
                                         (11,-4,-25,29,34),(7,-8,-22,34,37)]:
            level = tier(span,front,back)
            skin(builder,level,datum+high,bottom=datum+low)
        peak = (level.centroid.x,datum+40,level.centroid.y)
        for _,left,right,_,_,outward in edges(np.array(level.exterior.coords[:-1]),.05):
            builder.face([(left[0],datum+37,left[1]),(right[0],datum+37,right[1]),peak],
                         (outward[0],1,outward[1]),'roof')
        canopy = datum+5.3
        slab(builder,mid-13*axis,mid+13*axis,canopy,.42,5,normal,'roof')
        for offset in (-12,-6,6,12):
            post = mid+offset*axis+4.5*normal; base = builder.grade(*post)-.04
            builder.box(post[0],base,post[1],.62,canopy-base,.62,'wall',collide=True)
        sign = mid - normal*.38
        corners = [(sign + axis*offset,datum+level) for offset,level in
                   ((-10,23),(10,23),(10,28),(-10,28))]
        builder.face([(p[0],h,p[1]) for p,h in corners],(normal[0],0,normal[1]),'sign',uvs=[(1,1),(0,1),(0,0),(1,0)])
    export_landmark_glb(out/(NAME+'.glb'),image,rects,build,NAME,surface=surface)


if __name__ == '__main__':
    main(Path(sys.argv[1]))
