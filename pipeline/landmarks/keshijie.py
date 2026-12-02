"""客世界广场 (Keshijie Plaza, IDOK-774), 漓江路 x 穿山东路, OSM way/1014108092.

OSM only has the retail land-use ring and Overture only has fragments, so the block outlines were read
off public satellite imagery and checked against street view. Heights are street-view estimates (about
+-4 m). Every texture is painted here; shop names and adverts are deliberately not reproduced.
Local frame: x east, z south, metres; y = 0 is FLOOR above sea level.
"""
import math
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw
from shapely.geometry import Polygon

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from common import ll2xz
from m26_16_kit import export_landmark_glb, get_font
from world_surface import Surface

X, Z = ll2xz(25.2616, 110.307)
FLOOR = 154.0
SHOP, SKIN, PORTAL = 6.5, 30.0, 31.5

# Clockwise seen from above (north-west corner first). Each wall carries the region of its upper storeys.
MALL = [((-52, -71), 'glass'), ((-41, -83), 'panel'), ((27, -84.5), 'panel'), ((27, 27), 'stone'),
        ((41, 36), 'stone'), ((55, 48), 'stone'), ((29, 73), 'stone'), ((8, 50), 'stone'),
        ((-82, 50), 'panel'), ((-88, 38), 'panel'), ((-87, -34), 'panel'), ((-79, -42), None)]
LOW = [  # shopping-street blocks: ring, height above FLOOR, top of the shop fronts (the lot rises eastwards)
    ([(37, -86), (52, -86), (53, -12), (37, -10)], 12, 6.5),
    ([(55, -12), (92, 24), (92, 72), (81, 72), (81, 28), (47, -4)], 16, 9),
    ([(38, 8), (45, 2), (66, 26), (66, 42), (58, 46), (43, 34)], 14, 7),
    ([(-6.1, 82.3), (-5.8, 74.1), (-27.7, 72.5), (-28.6, 93.2), (70.8, 99.9), (88.4, 81.2), (65.9, 79.4), (58.9, 85.7)], 17, 8.5),
]
PORTAL_RING = [(-79, -42), (-52, -71), (-38, -57), (-63, -33)]
CANOPY = [(57, 49), (80, 49), (80, 72), (66, 90), (29, 90), (29, 75)]

R = {'panel': (0, 0, 256, 256), 'glass': (256, 0, 256, 256), 'stone': (512, 0, 256, 256), 'shop': (768, 0, 256, 256),
     'mural': (0, 256, 512, 384), 'sign': (512, 256, 384, 128), 'roof': (512, 384, 128, 128),
     'bronze': (640, 384, 128, 128), 'white': (768, 384, 128, 128), 'skylight': (896, 384, 128, 128)}


def atlas():
    im = Image.new('RGB', (1024, 1024), (200, 200, 196)); d = ImageDraw.Draw(im)
    def cell(name, fill):
        x, y, w, h = R[name]; d.rectangle((x, y, x+w-1, y+h-1), fill=fill); return x, y, w, h
    x, y, w, h = cell('panel', (226, 227, 223))
    for i in range(4):
        for j in range(4):
            a, b = x+i*64, y+j*64
            d.polygon([(a, b), (a+63, b), (a+63, b+63)], fill=(232, 233, 229) if (i+j) % 2 else (217, 219, 216))
            d.line([(a, b), (a+63, b+63)], fill=(178, 181, 180), width=2); d.rectangle((a, b, a+63, b+63), outline=(188, 191, 190))
    x, y, w, h = cell('glass', (176, 198, 208))
    for i in range(4):
        for j in range(4):
            d.rectangle((x+i*64+2, y+j*64+2, x+i*64+61, y+j*64+61), fill=[(140, 176, 194), (150, 184, 200), (132, 168, 188)][(i*2+j) % 3])
    x, y, w, h = cell('stone', (181, 158, 130))
    for j in range(0, 256, 32): d.line([(x, y+j), (x+255, y+j)], fill=(158, 137, 112), width=2)
    for i in range(0, 256, 64): d.line([(x+i, y), (x+i, y+255)], fill=(163, 142, 117), width=2)
    for i in (40, 168): d.rectangle((x+i, y+84, x+i+48, y+172), fill=(62, 74, 80), outline=(104, 92, 78), width=4)
    x, y, w, h = cell('shop', (150, 128, 102))
    d.rectangle((x, y+14, x+255, y+66), fill=(150, 122, 98))
    for k, c in enumerate([(206, 150, 60), (172, 74, 58), (70, 118, 124), (214, 200, 168)]): d.rectangle((x+k*64+8, y+24, x+k*64+55, y+56), fill=c)
    for k in range(4):
        d.rectangle((x+k*64+6, y+74, x+k*64+57, y+255), fill=(98, 114, 120)); d.line([(x+k*64+32, y+74), (x+k*64+32, y+255)], fill=(160, 168, 168), width=2)
    x, y, w, h = cell('mural', (138, 190, 198))  # own abstract composition in the colours of the real glass wall
    rng = np.random.default_rng(774)
    cs = [(232, 138, 164), (112, 134, 190), (240, 208, 122), (172, 214, 216), (222, 126, 118), (128, 182, 152)]
    for k in range(26):
        a, b = x+int(rng.integers(20, 490)), y+int(rng.integers(20, 360)); r, s = int(rng.integers(24, 88)), int(rng.integers(14, 46))
        d.ellipse((max(x, a-r), max(y, b-s), min(x+w-1, a+r), min(y+h-1, b+s)), fill=cs[k % 6])
    for i in range(0, 512, 32): d.line([(x+i, y), (x+i, y+383)], fill=(196, 212, 214))
    for j in range(0, 384, 32): d.line([(x, y+j), (x+511, y+j)], fill=(196, 212, 214))
    x, y, w, h = cell('sign', (176, 108, 78))
    d.text((x+w/2, y+h/2), '客世界', font=get_font(100, bold=True, sans=True), fill=(250, 244, 228), anchor='mm')
    for name, c in (('roof', (112, 114, 112)), ('bronze', (184, 116, 86)), ('white', (236, 236, 230)), ('skylight', (176, 182, 178))): cell(name, c)
    return im


class Ground:
    def __init__(self): self.surface = Surface()
    def ground(self, x, z): return self.surface.sample(X+x, Z+z)[0]-FLOOR


def build(b):
    land = b.surface.ground
    step = 4.0 if b.detail else 12.0
    def wall(a, c, y0, y1, region, w=8.0, h=8.0):
        """Vertical wall from a to c whose outside lies left of a->c in (x, z); y0 None follows the ground."""
        a, c = np.array(a, float), np.array(c, float); length = np.linalg.norm(c-a); n = (c[1]-a[1], 0, a[0]-c[0])
        cols = max(1, round(length/(step if y0 is None else w))); rows = 1 if y0 is None else max(1, round((y1-y0)/h))
        for i in range(cols):
            p, q = a+(c-a)*i/cols, a+(c-a)*(i+1)/cols
            for j in range(rows):
                lo = [land(*p)-.12, land(*q)-.12] if y0 is None else [y0+(y1-y0)*j/rows]*2
                hi = y1 if y0 is None else y0+(y1-y0)*(j+1)/rows
                quad = [(p[0], lo[0], p[1]), (q[0], lo[1], q[1]), (q[0], hi, q[1]), (p[0], hi, p[1])]
                # A 4 m shop bay takes half the tile: two 2 m doors.
                u0, u1 = ((i % 2)/2, (i % 2)/2+.5) if region == 'shop' else (0, 1)
                uv = [(u0, 1), (u1, 1), (u1, 0), (u0, 0)]
                # Text and shop fronts must not mirror: u runs left to right for a viewer outside.
                b.face(quad, n, region, uvs=[(1-u, v) for u, v in uv])
                b.hit_quad(quad, n)
    def roof(ring, y, region='roof'):
        import mapbox_earcut
        pts = np.array(ring, float)
        for t in mapbox_earcut.triangulate_float64(pts, np.array([len(pts)], np.uint32)).reshape(-1, 3):
            tri = [(pts[i, 0], y, pts[i, 1]) for i in t]
            b.face(tri, (0, 1, 0), region, uvs=[(.5, .5)]*3); b.hit_quad(tri, (0, 1, 0))
    def closed(ring):
        # In (x east, z south) a positive shoelace area walks clockwise on the map, interior on the right.
        ring = ring if Polygon(ring).exterior.is_ccw else ring[::-1]
        return list(zip(ring, ring[1:]+ring[:1]))

    points = [p for p, _ in MALL]
    for k, (p, region) in enumerate(MALL):
        if region is None: continue
        q = points[(k+1) % len(points)]
        wall(p, q, None, SHOP, 'shop'); wall(p, q, SHOP, SKIN, region)
    roof(points, SKIN)
    # Red-brown portal: sloping slab roof, deep frame, mural glass set back inside it.
    outer = np.array(PORTAL_RING, float); left, right = outer[0], outer[1]
    along = (right-left)/np.linalg.norm(right-left); inward = np.array([-along[1], along[0]])
    if np.dot(outer[2]-right, inward) < 0: inward = -inward
    l, r = left+along*2.6, right-along*2.6; li, ri = l+inward*2, r+inward*2
    wall(left, l, None, PORTAL, 'bronze'); wall(r, right, None, PORTAL, 'bronze')
    wall(l, r, PORTAL-3, PORTAL, 'bronze'); wall(l, li, None, PORTAL-3, 'bronze'); wall(ri, r, None, PORTAL-3, 'bronze')
    wall(li, ri, None, SHOP, 'shop')
    wall(li, ri, SHOP, PORTAL-3, 'mural', w=99, h=99)
    soffit = [(*p, ) for p in (l, r, ri, li)]
    b.face([(p[0], PORTAL-3, p[1]) for p in soffit], (0, -1, 0), 'bronze', uvs=[(.5, .5)]*4)
    for p, q in zip(outer[1:], [*outer[2:], outer[0]]): wall(p, q, SKIN, PORTAL, 'bronze')
    roof(PORTAL_RING, PORTAL, 'bronze')
    mid = (l+r)/2; s0, s1 = mid-along*5-inward*.12, mid+along*5-inward*.12
    wall(s0, s1, PORTAL-2.9, PORTAL-.2, 'sign', w=99, h=99)
    # Same sign on the Lijiang Road side.
    west, east = np.array((-41, -83.)), np.array((27, -84.5)); front = np.array([east[1]-west[1], west[0]-east[0]])/68.02
    wall(west+(east-west)*.37+front*.08, west+(east-west)*.55+front*.08, 23, 27, 'sign', w=99, h=99)
    # Bone-shaped atrium skylight.
    ring = [(-34+18*math.cos(t), -29+18*math.sin(t)) for t in np.linspace(math.radians(95), math.radians(355), 14)]
    ring += [(-10, 2), (21, 37), (2, 48), (-11, 45), (-11, 30), (-30, 4)]
    if Polygon(ring).is_valid:
        for p, q in closed(ring): wall(p, q, SKIN, SKIN+2, 'white', w=99, h=99)
        roof(ring, SKIN+2, 'skylight')
    for ring, h, shop in LOW:
        for p, q in closed(ring): wall(p, q, None, shop, 'shop'); wall(p, q, shop, h, 'stone', h=h)
        roof(ring, h)
    # White membrane over the south-east court, on posts.
    c = np.mean(CANOPY, axis=0); y = 18.0
    for p, q in closed(CANOPY):
        m = (np.array(p)+q)/2
        for t in ([(p[0], y, p[1]), (m[0], y+1.5, m[1]), (c[0], y+4, c[1])], [(m[0], y+1.5, m[1]), (q[0], y, q[1]), (c[0], y+4, c[1])]):
            b.face(t, (0, 1, 0), 'white', uvs=[(.5, .5)]*3); b.face([(u[0], u[1]-.15, u[2]) for u in t], (0, -1, 0), 'white', uvs=[(.5, .5)]*3)
    if b.detail:
        for x, z in CANOPY:
            x, z = x+(c[0]-x)*.02, z+(c[1]-z)*.02; g = land(x, z)-.12
            b.box(x, g, z, .5, y-g, .5, 'white', collide=True)


def main(out):
    export_landmark_glb(Path(out)/'keshijie.glb', atlas(), R, build, 'keshijie', surface=Ground(), atlas_metallic=0,
                        atlas_emissive=(.14, .14, .14))


if __name__ == '__main__':
    main(sys.argv[1])
