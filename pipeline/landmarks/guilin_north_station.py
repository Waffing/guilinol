"""Guilin North station on OSM relation 6792962; the entrance hall in front replaces relation 14244998.

Heights and facade rhythm are estimated from photos 01, 03, 08 and 12 of docs/refs/guilin-north-station.
The entrance hall plan follows Esri imagery, see docs/layout/guilin-north-station.md.
"""
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw
from shapely import LineString, Point, Polygon, box, constrained_delaunay_triangles
from shapely.affinity import translate
from shapely.geometry.polygon import orient
from shapely.ops import split

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from airport_lettering import outline
from common import ll2xz, load_osm
from features import area, polygons
from indoor_passage import IndoorPassage
from m26_16_kit import export_landmark_glb, get_font
from uni_kit import edges, quad, slab
from world_surface import LandmarkSurface, Surface

NAME = 'guilin_north_station'
CENTER = ll2xz(25.33185, 110.29745)
BORES = (1013517918, 1013517919)
# Corners of the east front on the OSM outline, north to south: wing, centre, wing.
FRONT = np.array([(48.6,-26.0),(21.7,19.8),(15.9,54.0),(24.3,112.9)])
WING, CENTRE, PYLON, CONCOURSE, ANNEX = 21.2, 22.8, 24.0, 14.0, 10.0
PAVILION = 9.0
BAY = 4.15


def local(shape):
    return translate(shape, -CENTER[0], -CENTER[1])


def station():
    relation = next(row for row in load_osm() if row['type']=='relation' and row['id']==6792962)
    hall = orient(local(area(relation)).simplify(.1))
    if len(hall.interiors) != 2:
        raise ValueError('Recheck north station courtyards')
    corners = np.array(hall.exterior.coords[:-1])
    front = np.array([corners[np.argmin(np.linalg.norm(corners-corner,axis=1))] for corner in FRONT])
    if np.abs(front-FRONT).max() > .1:
        raise ValueError('Recheck north station front')
    return hall, front


def volumes(hall, front):
    """Concourse along the tracks, low north annex, and the taller front split into wings and centre."""
    court = [np.array(ring.coords[:-1]) for ring in hall.interiors]
    north, south = sorted(court,key=lambda ring:ring[:,1].mean())
    west = lambda ring: ring[np.argsort(ring[:,0]+ring[:,1]*.17)[:2]]
    spine = np.array(sorted([*west(north),*west(south)],key=lambda point:point[1]))
    reach = lambda a,b,by: b+(b-a)/np.linalg.norm(b-a)*by
    line = LineString([reach(spine[1],spine[0],90),*spine,reach(spine[2],spine[3],40)])
    parts = []
    for piece in split(hall,line).geoms:
        if line.intersection(piece).length and piece.representative_point().x < line.interpolate(line.project(piece.representative_point())).x:
            parts += [(shape,height) for region,height in ((box(-99,-200,99,-51),ANNEX),(box(-99,-51,99,200),CONCOURSE))
                      for shape in polygons(piece.intersection(region))]
            continue
        low = Polygon([spine[1]-(9,0),spine[1],north[np.argmax(north[:,1])],front[1],front[2],south[np.argmax(south[:,0]-9*south[:,1])],spine[2],spine[2]-(9,0)])
        parts += [(shape,CENTRE) for shape in polygons(piece.intersection(low))]
        wings = piece.difference(low)
        parts += [(shape,height) for region,height in ((box(-99,-200,99,-50.4),ANNEX),(box(-99,-50.4,99,200),WING))
                  for shape in polygons(wings.intersection(region))]
    return [(orient(shape),height) for shape,height in parts if shape.area > 2]


def passage():
    """The walkable platform passage keeps its baked floor; the shell must leave its mouths open."""
    design = json.loads((Path(__file__).resolve().parents[1]/'rail-sections/05-guilinbei.json').read_text())['indoorPassage']
    ways = {row['id']:row for row in load_osm() if row['type']=='way' and row['id'] in design['ways']}
    route = IndoorPassage(design,ways)
    return local(route.footprint), local(route.opening), design


def atlas():
    image = Image.new('RGB',(512,512),'#e6cabd'); draw = ImageDraw.Draw(image)
    solid = dict(wall='#e6cabd',trim='#efebe3',tile='#3a3f49',roof='#a8a49c',glass='#3b8279',mast='#8d9297',
                 red='#d8241f',gold='#f2c766',dark='#23282b',board='#1c3f86',door='#8fc9dc')
    rects = {}
    for index,(name,colour) in enumerate(solid.items()):
        rects[name] = (index*32,0,32,32); draw.rectangle((index*32,0,index*32+31,31),fill=colour)
    def glazing(name, x, y, width, height, columns, rows, base=(60,132,123), frame='#2a5751'):
        rects[name] = (x,y,width,height)
        draw.rectangle((x,y,x+width-1,y+height-1),fill='#3b8279')
        for row in range(rows):
            for column in range(columns):
                shade = ((row*7+column*5)%4-1.5)*7
                left, top = x+column*width/columns, y+row*height/rows
                draw.rectangle((left,top,left+width/columns-1,top+height/rows-1),
                               fill=tuple(int(value+shade) for value in base),outline=frame)
    glazing('bay',0,40,96,256,3,8)
    glazing('hall',104,40,240,160,10,5)
    glazing('strip',104,208,240,32,10,1)
    # Street-level shop windows are dark enough for the night shader to light them.
    glazing('shop',104,248,240,40,10,1,(26,52,62),'#10252c')
    rects['clock'] = (352,40,96,96)
    draw.rectangle((352,40,447,135),fill='#20343c'); draw.ellipse((358,46,441,129),fill='#d9eef2',outline='#39808f',width=4)
    for hour in range(12):
        angle = hour*np.pi/6
        draw.line([(400+np.sin(angle)*r,88-np.cos(angle)*r) for r in (31,37)],fill='#173036',width=4)
    draw.line((400,88,400,60),fill='#173036',width=4); draw.line((400,88,382,78),fill='#173036',width=5)
    rects['entry'] = (352,144,152,48)
    draw.rectangle((352,144,503,191),fill='#1c3f86')
    draw.text((428,161),'进站口',font=get_font(26,sans=True),fill='#ffffff',anchor='mm')
    draw.text((428,182),'Entrance',font=get_font(13,sans=True),fill='#ffffff',anchor='mm')
    return image, rects


def panel(b, a, c, low, high, off, normal, region, lit=False):
    """Textured quad; a is on the viewer's left."""
    ox, oz = normal[0]*off, normal[1]*off
    b.face([(a[0]+ox,low,a[1]+oz),(c[0]+ox,low,c[1]+oz),(c[0]+ox,high,c[1]+oz),(a[0]+ox,high,a[1]+oz)],
           (normal[0],0,normal[1]),region,uvs=[(0,1),(1,1),(1,0),(0,0)],lit=lit)


def prism(b, a, c, low, high, front, back, normal, region='wall', cap=None, solid=False):
    """Block along a→c between two depths from the wall line; low=None stands it on the ground."""
    a, c, normal = (np.asarray(value) for value in (a,c,normal))
    ring = np.array([a+normal*front,c+normal*front,c+normal*back,a+normal*back])
    middle = ring.mean(axis=0)
    foot = [b.grade(*point)-.06 if low is None else low for point in ring]
    for i in range(4):
        j = (i+1)%4
        out = (ring[i]+ring[j])/2-middle; out /= np.linalg.norm(out)
        face = [(ring[i][0],foot[i],ring[i][1]),(ring[j][0],foot[j],ring[j][1]),(ring[j][0],high,ring[j][1]),(ring[i][0],high,ring[i][1])]
        b.face(face,(out[0],0,out[1]),region)
        if solid is True or i in (solid or ()):
            b.hit_quad(face,(out[0],0,out[1]))
    top = [(x,high,z) for x,z in ring]
    b.face(top,(0,1,0),cap or region)
    if solid:
        b.hit_quad(top,(0,1,0))
    if low is not None:
        b.face([(x,low,z) for x,z in ring],(0,-1,0),region)


def lettering(b, text, left, along, normal, foot, low, cap, posts):
    """Rooftop letters on a steel rail and posts; strokes above the baseline hang on hidden stems."""
    shape = outline(text)
    west, south, _, north = shape.bounds
    scale = cap/(north-south)
    shape = shape.simplify(6 if b.detail else 22)
    width = (shape.bounds[2]-west)*scale
    left, along, normal = (np.asarray(value) for value in (left,along,normal))
    place = lambda x,y,depth=0: (*(left+along*(x-west)*scale+normal*depth),low+(y-south)*scale)
    for glyph in polygons(shape):
        for triangle in constrained_delaunay_triangles(glyph).geoms:
            face = [(x,y,z) for x,z,y in (place(*point) for point in list(triangle.exterior.coords)[:3])]
            b.face(face,(normal[0],0,normal[1]),'red',lit=True)
            if b.detail:
                b.face([(x-normal[0]*.12,y,z-normal[1]*.12) for x,y,z in face],(-normal[0],0,-normal[1]),'red')
        if b.detail:
            for ring in [glyph.exterior,*glyph.interiors]:
                corners = [np.array(place(*point)) for point in ring.coords]
                for p, q in zip(corners,corners[1:]):
                    out = np.cross(q-p,[normal[0],normal[1],0])
                    face = [(*p[:2],p[2]),(*q[:2],q[2]),(*(q[:2]-normal*.12),q[2]),(*(p[:2]-normal*.12),p[2])]
                    b.face([(x,y,z) for x,z,y in face],(0,0,1) if not out.any() else (out[0],out[2],out[1]),'red')
        x, y = min(glyph.exterior.coords,key=lambda point:point[1])
        if (y-south)*scale > .03:
            # The stem tip enters the stroke so the two read as one joined piece.
            p = np.array(place(x,south,-.06 if b.detail else -.02)[:2])
            prism(b,p-along*.04,p+along*.04,low-.1,low+(y-south)*scale+.1,0,-.12,normal,'mast')
    rail = left-normal*.2
    prism(b,rail-along*.15,rail+along*(width+.15),low-.14,low,.22,-.1,normal,'mast')
    for post in np.linspace(.2,width-.2,posts if b.detail else 3):
        p = rail+along*post
        prism(b,p-along*.06,p+along*.06,foot,low+cap*.9,-.1,-.24,normal,'mast')
    return width


def shell(b, parts, opening, design):
    """Walls only where a part rises above its neighbour; the two passage mouths stay open."""
    ceiling = design['ceiling']-b.surface.y
    for index,(shape,top) in enumerate(parts):
        top += b.datum
        for triangle in constrained_delaunay_triangles(shape).geoms:
            face = [(x,top,z) for x,z in list(triangle.exterior.coords)[:3]]
            b.face(face,(0,1,0),'roof'); b.hit_quad(face,(0,1,0))
        for ring in [shape.exterior,*shape.interiors]:
            for _,start,end,length,axis,normal in edges(np.asarray(ring.coords[:-1]),.05):
                axis, normal = np.array(axis), np.array(normal)
                probes = [Point(start+axis*length*t+normal*.3) for t in (.25,.5,.75)]
                beside = [max((height for other,(near,height) in enumerate(parts) if other!=index and near.contains(probe)),default=None) for probe in probes]
                beside = beside[1] if None not in beside else None
                if beside is not None and beside+b.datum >= top:
                    continue
                doors = LineString([start,end]).intersection(opening) if beside is None else LineString()
                # wing() and centre() glaze the east front themselves.
                dressed = b.front.distance(Point((start+end)/2)) < .3
                steps = set(np.linspace(0,length,1+int(np.ceil(length/4))))
                spans = [sorted(float(np.dot(np.array(point)-start,axis)) for point in (door.coords[0],door.coords[-1]))
                         for door in getattr(doors,'geoms',[doors]) if door.length>1]
                for span in spans:
                    steps = {step for step in steps if not span[0]<step<span[1]}|set(span)
                ordered = sorted(steps)
                for left,right in zip(ordered,ordered[1:]):
                    p, q = start+left*axis, start+right*axis
                    floor = [b.grade(*point)-.04 if beside is None else b.datum+beside for point in (p,q)]
                    if any(span[0] < (left+right)/2 < span[1] for span in spans):
                        floor = [ceiling]*2
                    face = [(p[0],floor[0],p[1]),(q[0],floor[1],q[1]),(q[0],top,q[1]),(p[0],top,p[1])]
                    b.face(face,(normal[0],0,normal[1]),'wall'); b.hit_quad(face,(normal[0],0,normal[1]))
                if length < 8 or dressed:
                    continue
                low = (b.datum if beside is None else b.datum+beside)+1.2
                count = max(1,round((length-1.5)/4.6)); pitch = (length-1.5)/count
                # Upper glazing starts above the passage doors.
                levels = [level for level in np.arange(low+(3.4 if beside is None else 0),top-2.6,3.9)]
                for level in levels:
                    for bay in range(count):
                        p = start+axis*(.75+bay*pitch+pitch*.1); q = p+axis*pitch*.8
                        panel(b,q,p,level,min(level+2.4,top-.9),.05,normal,'strip')


def wing(b, outer, inner, text, mirrored):
    """Glazed wing from its end pavilion (outer) to the central pylon (inner)."""
    inward = (inner-outer)/np.linalg.norm(inner-outer); length = np.linalg.norm(inner-outer)
    normal = np.array([-inward[1],inward[0]]); normal *= np.sign(normal[0])
    d = b.datum
    at = lambda distance: outer+inward*distance
    pair = lambda p,q: (q,p) if mirrored else (p,q)     # viewer's left first
    begin, finish = PAVILION, length-.4
    count = round((finish-begin)/BAY); pitch = (finish-begin)/count
    for bay in range(count):
        p, q = at(begin+bay*pitch+.36), at(begin+(bay+1)*pitch-.36)
        panel(b,*pair(p,q),d+5.1,d+16.7,.06,normal,'bay')
        panel(b,*pair(p,q),d+18.3,d+19.5,.06,normal,'strip')
        panel(b,*pair(p,q),d+.35,d+4.2,.06,normal,'shop')
    for post in range(count+1):
        p = at(begin+post*pitch)
        prism(b,p-inward*.36,p+inward*.36,d+4.9,d+16.75,.42,-.1,normal)
        if b.detail and 0 < post < count and post%2:
            prism(b,p-inward*.3+normal*2.5,p+inward*.3+normal*2.5,None,d+4.45,.3,-.3,normal,'trim',solid=True)
    a, c = at(begin), at(finish)
    prism(b,a,c,d+4.4,d+4.95,3,0,normal,'tile')
    prism(b,a,c,d+16.7,d+18.2,.5,0,normal)
    prism(b,a,c,d+19.6,d+19.95,.75,0,normal,'trim')
    for level in (18.02,19.7):
        quad(b,a,c,d+level,d+level+.24,.78 if level>19 else .53,normal,'gold',lit=True)
    # Dark tiled parapet leaning back from the cornice.
    lip, ridge = normal*.65, -normal*.5
    b.face([(a[0]+lip[0],d+19.95,a[1]+lip[1]),(c[0]+lip[0],d+19.95,c[1]+lip[1]),
            (c[0]+ridge[0],d+WING+.5,c[1]+ridge[1]),(a[0]+ridge[0],d+WING+.5,a[1]+ridge[1])],(normal[0],1,normal[1]),'tile')
    back = ridge-normal*.1
    b.face([(a[0]+back[0],d+WING,a[1]+back[1]),(c[0]+back[0],d+WING,c[1]+back[1]),
            (c[0]+ridge[0],d+WING+.5,c[1]+ridge[1]),(a[0]+ridge[0],d+WING+.5,a[1]+ridge[1])],(-normal[0],0,-normal[1]),'tile')
    # Rooftop station name beside the central pylon.
    width = outline_width(text,1.9)
    sign = at(finish-2.2-(0 if mirrored else width))-normal*.9
    along = inward
    if mirrored:
        sign, along = at(finish-2.2)-normal*.9, -inward
    lettering(b,text,sign,along,normal,d+WING-.02,d+WING+.75,1.9,9)
    # End pavilion: stone block, tall glass slot, glazed gable lantern.
    a, c = at(0), at(PAVILION)
    prism(b,a,c,None,d+22.4,.9,-13,normal,cap='roof',solid=True)
    panel(b,*pair(at(2.7),at(6.3)),d+4,d+19.6,.96,normal,'bay')
    left, right, apex = at(.8), at(PAVILION-.8), at(PAVILION/2)
    point = lambda p,depth,level: (p[0]+normal[0]*depth,d+level,p[1]+normal[1]*depth)
    for depth,sign_ in ((.6,1),(-11,-1)):
        b.face([point(left,depth,22.4),point(right,depth,22.4),point(right,depth,23.4),point(apex,depth,25.4),point(left,depth,23.4)],
               (sign_*normal[0],0,sign_*normal[1]),'glass')
    for side,direction in ((left,-inward),(right,inward)):
        b.face([point(side,.6,22.4),point(side,-11,22.4),point(side,-11,23.4),point(side,.6,23.4)],(direction[0],0,direction[1]),'glass')
        edge = side+direction*.4
        b.face([point(edge,1,23.2),point(edge,-11.4,23.2),point(apex,-11.4,25.6),point(apex,1,25.6)],(direction[0],1.8,direction[1]),'tile')


def outline_width(text, cap):
    west, south, east, north = outline(text).bounds
    return (east-west)*cap/(north-south)


def centre(b, right, left):
    """Two stone pylons, the great window, clock, station name and the stepped lantern tower."""
    along = (right-left)/np.linalg.norm(right-left); span = np.linalg.norm(right-left)
    normal = np.array([-along[1],along[0]]); normal *= np.sign(normal[0])
    middle = (left+right)/2; d = b.datum
    at = lambda offset,depth=0: middle+along*offset+normal*depth
    half, inner = span/2, span/2-6.2
    for side in (-1,1):
        a, c = sorted((side*inner,side*half))
        prism(b,at(a),at(c),None,d+PYLON,1,-9,normal,cap='roof',solid=True)
        for edge in (a+.2,c-.2):
            prism(b,at(edge-.16),at(edge+.16),d+6,d+PYLON-.1,1.05,1,normal,'trim')
            quad(b,at(edge-.16),at(edge+.16),d+6,d+PYLON-.1,1.08,normal,'gold',lit=True)
        quad(b,at(a+.2),at(c-.2),d+PYLON-.4,d+PYLON-.1,1.08,normal,'gold',lit=True)
    panel(b,at(-inner),at(inner),d+5.4,d+18.2,.08,normal,'hall')
    prism(b,at(-inner),at(inner),d+18.2,d+20.2,.45,0,normal)
    for side in (-1,1):
        a, c = sorted((side*2.2,side*(inner-.2)))
        panel(b,at(a),at(c),d+20.4,d+21.6,.08,normal,'strip')
    for pier in np.linspace(-inner+1.5,inner-1.5,6):
        prism(b,at(pier-.25),at(pier+.25),d+20.2,d+21.8,.35,0,normal,'trim')
    prism(b,at(-inner),at(inner),d+21.7,d+CENTRE+.3,.8,-.5,normal,'trim',cap='tile')
    prism(b,at(-1.55),at(1.55),d+18.4,d+21.8,.7,0,normal,'dark')
    panel(b,at(-1.4),at(1.4),d+18.85,d+21.65,.76,normal,'clock',lit=True)
    # 桂林北站
    cap = 3.0
    width = outline_width('桂 林 北 站',cap)
    cap *= 19/width
    lettering(b,'桂 林 北 站',at(-9.5,-.6),along,normal,d+CENTRE-.02,d+CENTRE+.9,cap,7)
    # Concave stepped lantern: (height, half width) at each tier foot.
    profile = [(CENTRE-.02,10.0),(25.4,8.6),(28.0,7.5),(30.6,6.7),(33.2,6.1),(35.8,5.6)]
    def ring(level, size):
        return [(*at(x*size,-11.6+y*size),d+level) for x,y in ((-1,1),(1,1),(1,-1),(-1,-1))]
    def sides(low, high, region):
        for i in range(4):
            j = (i+1)%4
            face = [(x,y,z) for x,z,y in (low[i],low[j],high[j],high[i])]
            out = np.array(low[i][:2])+np.array(low[j][:2])-2*at(0,-11.6); out /= np.linalg.norm(out)
            b.face(face,(out[0],.2,out[1]),region); b.hit_quad(face,(out[0],.2,out[1]))
    for (low,size),(high,upper) in zip(profile,profile[1:]):
        sill, head = low+1.15, high-.12
        sides(ring(low,size),ring(sill,(size+upper)/2+.25),'trim')
        sides(ring(sill,(size+upper)/2-.1),ring(head,upper+.05),'glass')
        for i in range(4):
            a, c = ring(sill,(size+upper)/2+.25)[i], ring(sill,(size+upper)/2+.25)[(i+1)%4]
            e, f = ring(sill,(size+upper)/2-.1)[(i+1)%4], ring(sill,(size+upper)/2-.1)[i]
            b.face([(x,y,z) for x,z,y in (a,c,e,f)],(0,1,0),'trim')
        sides(ring(head,upper+.12),ring(high,upper+.12),'trim')
        for i in range(4):
            a, c = ring(head,upper+.12)[i], ring(head,upper+.12)[(i+1)%4]
            e, f = ring(head,upper+.05)[(i+1)%4], ring(head,upper+.05)[i]
            b.face([(x,y,z) for x,z,y in (a,c,e,f)],(0,-1,0),'trim')
        # Floor slab of the next tier bears on this one.
        cap = [(x,y,z) for x,z,y in ring(high,upper+.12)]
        b.face(cap,(0,1,0),'roof'); b.hit_quad(cap,(0,1,0))
    peak = (*at(0,-11.6),d+37.3)
    eave = ring(35.75,6.0)
    b.face([(x,y,z) for x,z,y in eave],(0,-1,0),'trim')
    for i in range(4):
        out = np.array(eave[i][:2])+np.array(eave[(i+1)%4][:2])-2*at(0,-11.6); out /= np.linalg.norm(out)
        b.face([(x,y,z) for x,z,y in (eave[i],eave[(i+1)%4],peak)],(out[0],4,out[1]),'tile')
    top = at(0,-11.6)
    prism(b,top-along*.09,top+along*.09,d+37.0,d+44,.09,-.09,normal,'mast')
    entrance(b,at,normal,along)


def entrance(b, at, normal, along):
    """Single-storey entrance hall on relation 14244998, in front of the great window.

    The platform passage runs through its back wall to a dead end behind the front, so that wall has no collision."""
    d, back, front, half = b.datum, .6, 30.5, 17.0
    prism(b,at(-half),at(half),None,d+4.6,front,back,normal,'trim',cap='roof',solid=(0,1,3))
    eave = [(-half-1,front+1.2),(half+1,front+1.2),(half+1,back-.6),(-half-1,back-.6)]
    inset = [(-half+.6,front-.5),(half-.6,front-.5),(half-.6,back+1),(-half+.6,back+1)]
    point = lambda p,level: (*(lambda q:(q[0],d+level,q[1]))(at(*p)),)
    b.face([point(p,4.6) for p in eave],(0,-1,0),'trim')
    for i in range(4):
        j = (i+1)%4
        out = at(*(np.array(eave[i])+eave[j])/2)-at(0,(front+back)/2); out /= np.linalg.norm(out)
        b.face([point(eave[i],4.6),point(eave[j],4.6),point(eave[j],4.95),point(eave[i],4.95)],(out[0],0,out[1]),'tile')
        b.face([point(eave[i],4.95),point(eave[j],4.95),point(inset[j],6.1),point(inset[i],6.1)],(out[0],1.4,out[1]),'tile')
    b.face([point(p,6.1) for p in inset],(0,1,0),'roof')
    for offset in (-12.2,-4.6,4.6,12.2):
        foot = max(b.grade(*at(offset+side*2,front)) for side in (-1,1))+.04
        panel(b,at(offset-2,0),at(offset+2,0),foot,d+3.2,front+.05,normal,'shop')
        quad(b,at(offset-2,0),at(offset+2,0),d+2.35,d+3.2,front+.08,normal,'door',lit=True)
        quad(b,at(offset-2.2,0),at(offset+2.2,0),d+3.3,d+3.9,front+.08,normal,'red',lit=True)
        # Sloped awning on two posts over each gate lane.
        near, far = front+.1, front+6.4
        roof = [point((offset-2.4,near),4.3),point((offset+2.4,near),4.3),point((offset+2.4,far),3.5),point((offset-2.4,far),3.5)]
        b.face(roof,(0,1,0),'tile'); b.face([(x,y-.14,z) for x,y,z in roof],(0,-1,0),'mast')
        for side in (-2.1,2.1):
            p = at(offset+side,far-.4)
            prism(b,p-along*.07,p+along*.07,None,d+3.5,.07,-.07,normal,'mast',solid=True)
    for offset in (-8.4,8.4):
        quad(b,at(offset-1.1),at(offset+1.1),d+1.1,d+3.4,front+.05,normal,'board')
    panel(b,at(-2.4),at(2.4),d+4.7,d+6.3,front+1.19,normal,'entry',lit=True)
    prism(b,at(-2.5),at(2.5),d+4.62,d+6.4,front+1.15,front+.2,normal,'board')


def lining(b, footprint, opening, design):
    """Inner walls and soffit of the platform passage, whose floor is baked into the chunks."""
    floor, ceiling = (design[key]-b.surface.y for key in ('floor','ceiling'))
    for triangle in constrained_delaunay_triangles(footprint).geoms:
        b.face([(x,ceiling,z) for x,z in list(triangle.exterior.coords)[:3]],(0,-1,0),'trim')
    mouths = opening.difference(footprint.buffer(.02)).buffer(.06)
    for ring in [footprint.exterior,*footprint.interiors]:
        for _,start,end,length,axis,normal in edges(np.asarray(ring.coords[:-1]),.05):
            if mouths.contains(Point((start+end)/2)):
                continue
            foot = min(floor,b.grade(*start),b.grade(*end))-.3
            face = [(start[0],foot,start[1]),(end[0],foot,end[1]),(end[0],ceiling,end[1]),(start[0],ceiling,start[1])]
            b.face(face,(-normal[0],0,-normal[1]),'trim'); b.hit_quad(face,(-normal[0],0,-normal[1]))
            # Offset outer skin: gltfpack drops coincident opposite-facing triangles.
            b.face([(x+normal[0]*.12,y,z+normal[1]*.12) for x,y,z in face],(normal[0],0,normal[1]),'trim')


def main(out):
    hall, front = station()
    world = Surface()
    world.entries.setdefault(NAME, dict(position=[CENTER[0], world.sample(*CENTER)[0], CENTER[1]], rotation=0))
    surface = LandmarkSurface(world, NAME)
    parts = volumes(hall,front)
    footprint, opening, design = passage()
    image, rects = atlas()

    def build(builder):
        builder.datum = builder.grade(*((front[1]+front[2])/2))
        builder.front = LineString(front)
        shell(builder,parts,opening,design)
        wing(builder,front[0],front[1],'GUILINBEI RAILWAY STATION',True)
        wing(builder,front[3],front[2],'GVEI-LINZ BWZ CAN',False)
        centre(builder,front[1],front[2])
        if builder.detail:
            lining(builder,orient(footprint),opening,design)
    export_landmark_glb(out/(NAME+'.glb'),image,rects,build,NAME,surface=surface)


if __name__ == '__main__':
    main(Path(sys.argv[1]))
