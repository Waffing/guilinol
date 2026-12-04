"""五里店果蔬批发市场 (Wulidian fruit & vegetable wholesale market, IDOK-890), OSM relation/13747260.

OSM only has the retail land-use relation; the market halls exist as Overture outlines, which the world
used to extrude as generic multi-storey offices. Each hall keeps its Overture outline (they line up with the
mapped service roads); roof colour, ridge direction and the parts inside the big central hall were read off
public satellite imagery. No street-level photos were available, so heights are estimates from shadows
(about +-2 m) and no signage is reproduced. Every texture is painted here.
Local frame: x east, z south, metres; y = 0 is FLOOR above sea level. The market grid runs at 47 deg:
u points south-east along the halls, v points south-west across them.
"""
import math
from pathlib import Path
import sys

import mapbox_earcut
import numpy as np
from PIL import Image, ImageDraw
from shapely.geometry import LineString, Polygon
from shapely.ops import split

sys.path.insert(0, str(Path(__file__).resolve().parent))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from common import ll2xz
from m26_16_kit import export_landmark_glb
from world_surface import Surface

X, Z = ll2xz(25.2485, 110.3263)
FLOOR = 150.0
ANGLE = 47.0
U = np.array((math.cos(math.radians(ANGLE)), math.sin(math.radians(ANGLE))))
V = np.array((-U[1], U[0]))


def xz(u, v):
    return tuple(U*u+V*v)


def rect(u0, v0, u1, v1):
    return [xz(u0, v0), xz(u1, v0), xz(u1, v1), xz(u0, v1)]


# Overture outlines (local metres). Key: first 8 hex digits of the Overture id.
RINGS = {
    'c237bd18': [(79.0, -14.9), (-19.7, -120.6), (-113.3, -34.4), (-14.6, 71.4)],
    '917a064a': [(-48.7, -124.5), (-84.2, -166.4), (-133.3, -125.3), (-97.8, -83.4)],
    '4976a0a6': [(-105.6, -64.4), (-141.9, -107.4), (-196.8, -61.7), (-180.8, -46.2), (-146.9, -29.9)],
    '7acebc0c': [(-36.4, -203.5), (-50.7, -193.6), (-72.4, -175.2), (-37.7, -136.5), (-14.0, -158.1)],
    '6bc227f0': [(-61.3, -249.1), (-95.1, -227.3), (-76.8, -198.8), (-42.9, -220.6)],
    '83194ebf': [(-33.6, -291.7), (-14.7, -266.1), (16.9, -289.3), (-2.0, -314.9)],
    '00ab9b44': [(113.1, -78.2), (92.2, -63.7), (130.3, -8.9), (151.2, -23.4)],
    'b185aad9': [(85.7, -64.3), (78.3, -60.1), (114.6, 4.5), (122.0, 0.4)],
    'dd3f66c2': [(159.9, 16.2), (76.6, 85.1), (84.7, 94.9), (168.0, 26.0)],
    'e6448bb3': [(35.5, 41.7), (11.4, 63.2), (39.3, 94.0), (63.3, 72.5)],
    'e6a71437': [(-7.0, 76.5), (-77.7, 138.3), (-72.8, 143.8), (-83.9, 153.5), (-81.0, 156.7), (-108.7, 180.9),
                 (-74.1, 219.9), (35.3, 124.2)],
    '52fe7f29': [(114.6, 132.5), (90.0, 92.1), (25.8, 147.6), (63.3, 190.7), (23.3, 229.7), (52.2, 263.9),
                 (119.8, 189.0), (127.0, 161.1), (124.0, 152.5)],
    '207b89a1': [(24.4, 160.1), (-13.9, 192.9), (2.9, 212.2), (41.2, 179.4)],
    '5baabcf9': [(-20.3, 199.1), (-100.8, 265.1), (-44.5, 333.0), (-19.3, 312.4), (-12.8, 320.2), (36.2, 269.7)],
    '07369481': [(-107.1, 201.6), (-181.1, 265.4), (-159.4, 292.9), (-84.0, 228.0)],
}

# Plain halls: outline, eave above their lowest ground, roof finish, ridge rise, wall cladding.
HALLS = [
    ('917a064a', 7.5, 'rust', 1.6, 'clad'),
    ('4976a0a6', 7.5, 'rust', 1.6, 'clad'),
    ('7acebc0c', 7.0, 'grey', 1.4, 'clad_blue'),
    ('6bc227f0', 6.5, 'rust', 1.2, 'clad'),
    ('83194ebf', 6.5, 'rust', 1.2, 'clad'),
    ('00ab9b44', 7.0, 'rust', 1.0, 'clad_blue'),
    ('b185aad9', 4.8, 'blue', .5, 'clad_blue'),
    ('dd3f66c2', 5.5, 'blue', .6, 'clad_blue'),
    ('e6448bb3', 7.0, 'rust', 1.2, 'clad'),
    ('5baabcf9', 8.0, 'rust', 2.4, 'clad'),
    ('07369481', 7.0, 'rust', 1.6, 'clad'),
]

# Central hall c237bd18: a low rust shed field with three mid-rise blocks rising through it,
# a translucent produce hall in the south-east quarter and a pale monitor roof along the north-east edge.
CENTRAL_EAVE = 8.0
BLOCKS = [  # (u0, v0, u1, v1, storeys)
    (-97, -36, -31, 14, 6),
    (-100, 41, -63, 57, 5),
    (-50, 41, -15, 57, 5),
]
WHITE_HALL = (-12, -33, 40, 15)
MONITOR = (-66, -67, 42, -59)
COURT = (-30, -30, -13, 12)

R = {'rust': (0, 0, 256, 128), 'blue': (256, 0, 256, 128), 'white': (512, 0, 256, 128), 'grey': (768, 0, 256, 128),
     'clad': (0, 128, 256, 128), 'clad_blue': (256, 128, 256, 128), 'flat': (512, 128, 256, 128),
     'dark': (768, 128, 256, 128), 'shutter': (0, 256, 512, 256), 'facade': (512, 256, 256, 256),
     'shopfront': (768, 256, 256, 256), 'skylight': (0, 512, 128, 128), 'trim': (128, 512, 128, 128),
     'gutter': (256, 512, 128, 128), 'concrete': (384, 512, 128, 128)}


def atlas():
    im = Image.new('RGB', (1024, 1024), (200, 200, 196)); d = ImageDraw.Draw(im)
    rng = np.random.default_rng(890)

    def cell(name, fill):
        x, y, w, h = R[name]; d.rectangle((x, y, x+w-1, y+h-1), fill=fill); return x, y, w, h

    def ribs(name, base, light, dark, pitch=16):
        x, y, w, h = cell(name, base)
        for i in range(0, w, pitch):
            d.rectangle((x+i, y, x+i+3, y+h-1), fill=light); d.line([(x+i+pitch-2, y), (x+i+pitch-2, y+h-1)], fill=dark, width=2)
        return x, y, w, h
    x, y, w, h = ribs('rust', (128, 74, 54), (150, 92, 68), (98, 56, 42))
    for k in range(40):  # weathering streaks
        a, b = x+int(rng.integers(0, w)), y+int(rng.integers(0, h-30))
        d.line([(a, b), (a, b+int(rng.integers(10, 40)))], fill=(112, 66, 50), width=3)
    ribs('blue', (82, 128, 178), (110, 154, 200), (62, 100, 146))
    x, y, w, h = ribs('white', (214, 218, 212), (232, 234, 228), (176, 182, 178), pitch=32)
    ribs('grey', (176, 178, 174), (196, 198, 192), (140, 142, 140))
    for name, base, light in (('clad', (196, 196, 188), (214, 214, 206)), ('clad_blue', (96, 140, 186), (122, 164, 206))):
        x, y, w, h = cell(name, base)
        for i in range(0, w, 12): d.line([(x+i, y), (x+i, y+h-1)], fill=light, width=3)
        d.rectangle((x, y+h-10, x+w-1, y+h-1), fill=tuple(c-30 for c in base))  # drip rail at the bottom of the panel
    x, y, w, h = cell('flat', (150, 148, 140))
    for i in range(0, w, 32): d.line([(x+i, y), (x+i, y+h-1)], fill=(136, 134, 128), width=2)
    cell('dark', (70, 72, 70))
    # Ground-floor stalls: four 3 m bays, roller shutters, two bays open on crates of fruit and greens.
    x, y, w, h = cell('shutter', (150, 150, 144))
    for k in range(4):
        a = x+k*128
        d.rectangle((a, y, a+127, y+40), fill=(178, 178, 170))
        d.rectangle((a+4, y+40, a+123, y+255), fill=(126, 128, 126))
        if k in (1, 2):
            d.rectangle((a+8, y+44, a+119, y+255), fill=(48, 46, 42))
            for row in range(5):
                for col in range(4):
                    c = [(206, 70, 50), (236, 170, 40), (96, 156, 64), (232, 208, 90), (70, 120, 52), (190, 120, 60)][int(rng.integers(0, 6))]
                    bx, by = a+12+col*27, y+150+row*21
                    d.rectangle((bx, by, bx+23, by+18), fill=c, outline=(64, 52, 40))
            d.rectangle((a+8, y+44, a+119, y+60), fill=(150, 150, 144))  # half-raised shutter
        else:
            for j in range(48, 256, 8): d.line([(a+6, y+j), (a+121, y+j)], fill=(108, 110, 108), width=2)
        d.rectangle((a, y, a+5, y+255), fill=(96, 96, 92))
    # Mid-rise flats: white tile with dark ribbon windows and balcony rails; one 3.2 m storey, two windows.
    x, y, w, h = cell('facade', (224, 222, 214))
    for k in range(2):
        a = x+k*128
        d.rectangle((a+16, y+70, a+111, y+190), fill=(84, 102, 112))
        d.line([(a+64, y+70), (a+64, y+190)], fill=(200, 204, 200), width=3)
        d.rectangle((a+12, y+176, a+115, y+194), outline=(170, 170, 164), width=3)
    d.line([(x, y+250), (x+w, y+250)], fill=(200, 198, 190), width=6)
    x, y, w, h = cell('shopfront', (200, 196, 186))
    d.rectangle((x, y, x+w-1, y+44), fill=(176, 64, 52))
    for k in range(2):
        a = x+k*128; d.rectangle((a+8, y+56, a+119, y+255), fill=(92, 106, 112)); d.line([(a+64, y+56), (a+64, y+255)], fill=(170, 170, 168), width=3)
    # Skylight: dusty translucent sheet, only a little lighter than the roof.
    cell('skylight', (146, 104, 84)); cell('trim', (110, 112, 110)); cell('gutter', (150, 152, 150)); cell('concrete', (178, 176, 168))
    return im


class Ground:
    def __init__(self): self.surface = Surface()
    def ground(self, x, z): return self.surface.sample(X+x, Z+z)[0]-FLOOR


def tris(poly):
    """Earcut triangles of a polygon with holes, as lists of (x, z)."""
    out = []
    for part in getattr(poly, 'geoms', [poly]):
        if part.is_empty or part.area < .5: continue
        rings = [np.array(part.exterior.coords[:-1])]+[np.array(r.coords[:-1]) for r in part.interiors]
        pts = np.concatenate(rings); ends = np.cumsum([len(r) for r in rings]).astype(np.uint32)
        for t in mapbox_earcut.triangulate_float64(pts, ends).reshape(-1, 3):
            out.append([tuple(pts[i]) for i in t])
    return out


def build(b):
    land = b.surface.ground
    step = 6.0 if b.detail else 16.0

    def base_of(ring):
        return min(land(*p) for p in Polygon(ring).buffer(-1).exterior.coords)

    def high(ring):
        """Highest ground under an outline. The DEM under the market is not graded flat (pits of up to 8 m),
        so every roof is hung from the high side and the walls reach down to the ground."""
        poly = Polygon(ring); x0, z0, x1, z1 = poly.bounds
        pts = [p for p in poly.exterior.coords]
        pts += [(x, z) for x in np.arange(x0, x1, 5) for z in np.arange(z0, z1, 5) if poly.contains(Polygon([(x-.1, z-.1), (x+.1, z-.1), (x+.1, z+.1)]))]
        return max(land(*p) for p in pts)

    def wall(a, c, top_a, top_c, region, w=12.0, h=None, band=None):
        """Wall from a to c, outside on the left of a->c in (x, z). Bottom follows the ground; the top is a
        straight line from top_a to top_c. `band` (height above ground, region) paints a ground-floor band."""
        a, c = np.array(a, float), np.array(c, float); length = np.linalg.norm(c-a)
        if length < .05: return
        n = (c[1]-a[1], 0, a[0]-c[0])
        cols = max(1, round(length/(w if b.detail else max(w, step))))
        for i in range(cols):
            t0, t1 = i/cols, (i+1)/cols
            p, q = a+(c-a)*t0, a+(c-a)*t1
            g = [land(*p)-.15, land(*q)-.15]; top = [top_a+(top_c-top_a)*t0, top_a+(top_c-top_a)*t1]
            lo = g
            if band:
                bh, bregion = band
                mid = [min(g[0]+.15+bh, top[0]-.3), min(g[1]+.15+bh, top[1]-.3)]
                quad = [(p[0], g[0], p[1]), (q[0], g[1], q[1]), (q[0], mid[1], q[1]), (p[0], mid[0], p[1])]
                b.face(quad, n, bregion, uvs=[(0, 1), (1, 1), (1, 0), (0, 0)]); b.hit_quad(quad, n)
                lo = mid
            hh = h or max(top[0]-lo[0], top[1]-lo[1], .1)
            rows = max(1, math.ceil(max(top[0]-lo[0], top[1]-lo[1])/hh-.05))
            for j in range(rows):
                ya = [min(lo[0]+j*hh, top[0]), min(lo[1]+j*hh, top[1])]
                yb = [min(lo[0]+(j+1)*hh, top[0]) if j < rows-1 else top[0], min(lo[1]+(j+1)*hh, top[1]) if j < rows-1 else top[1]]
                if yb[0]-ya[0] < .02 and yb[1]-ya[1] < .02: continue
                quad = [(p[0], ya[0], p[1]), (q[0], ya[1], q[1]), (q[0], yb[1], q[1]), (p[0], yb[0], p[1])]
                uv = [(0, 1), (1, 1), (1, 1-(yb[1]-ya[1])/hh), (0, 1-(yb[0]-ya[0])/hh)]
                b.face(quad, n, region, uvs=[(1-u, v) for u, v in uv]); b.hit_quad(quad, n)

    def ring_walls(ring, height_at, region, band=('shutter', 3.6), w=12.0, h=None):
        ring = ring if Polygon(ring).exterior.is_ccw else ring[::-1]  # interior on the right in (x east, z south)
        for p, q in zip(ring, ring[1:]+ring[:1]):
            wall(p, q, height_at(p), height_at(q), region, w=w, h=h, band=band and (band[1], band[0]))

    def roof_strips(poly, height_at, region, axis, pitch=4.0, lift=0.0, collide=True):
        """Cover `poly` with strips `pitch` wide across `axis`; ribs run along the slope, so u spans one strip."""
        axis = np.array(axis, float)/np.linalg.norm(axis); normal = np.array((-axis[1], axis[0]))
        coords = np.array(poly.exterior.coords) if poly.geom_type == 'Polygon' else np.concatenate([np.array(g.exterior.coords) for g in poly.geoms])
        s = coords@axis; t = coords@normal
        pitch = pitch if b.detail else pitch*4
        k0 = math.floor(s.min()/pitch)
        for k in range(k0, math.ceil(s.max()/pitch)):
            band = Polygon([tuple(axis*k*pitch+normal*(t.min()-1)), tuple(axis*(k+1)*pitch+normal*(t.min()-1)),
                            tuple(axis*(k+1)*pitch+normal*(t.max()+1)), tuple(axis*k*pitch+normal*(t.max()+1))])
            piece = poly.intersection(band)
            for tri in tris(piece):
                pts = [(x, height_at((x, z))+lift, z) for x, z in tri]
                uvs = [(min(1, max(0, (np.dot((x, z), axis)-k*pitch)/pitch)), .5) for x, z in tri]
                e1, e2 = np.subtract(pts[1], pts[0]), np.subtract(pts[2], pts[0]); nn = np.cross(e1, e2)
                if nn[1] < 0: nn = -nn
                b.face(pts, nn, region, uvs=uvs)
                if collide: b.hit_quad(pts, nn)

    def gable(ring, eave_abs, rise, region, axis=None, clad='clad', band=True):
        """Low-pitch gable hall on an arbitrary outline; the ridge runs along `axis` (default: long side)."""
        poly = Polygon(ring)
        if axis is None:
            r = list(poly.minimum_rotated_rectangle.exterior.coords)[:4]
            e = [np.subtract(r[1], r[0]), np.subtract(r[2], r[1])]
            axis = e[0] if np.linalg.norm(e[0]) >= np.linalg.norm(e[1]) else e[1]
        axis = np.array(axis, float)/np.linalg.norm(axis); normal = np.array((-axis[1], axis[0]))
        c = np.array(poly.centroid.coords[0]); tt = [np.dot(np.subtract(p, c), normal) for p in poly.exterior.coords]
        half = max(abs(min(tt)), abs(max(tt)))
        def height(p): return eave_abs+rise*(1-abs(np.dot(np.subtract(p, c), normal))/half)
        # Put the ridge into the outline so every wall top and roof triangle stays planar.
        ridge = LineString([tuple(c-axis*1e3), tuple(c+axis*1e3)])
        halves = list(split(poly, ridge).geoms) if poly.intersects(ridge) else [poly]
        dense = list(Polygon(ring).exterior.coords)[:-1]
        cut = []
        for p, q in zip(dense, dense[1:]+dense[:1]):
            cut.append(p); seg = LineString([p, q]); x = seg.intersection(ridge)
            if not x.is_empty and x.geom_type == 'Point' and min(x.distance(LineString([p, p])), x.distance(LineString([q, q]))) > .05:
                cut.append(x.coords[0])
        ring_walls(cut, height, clad, band=('shutter', 3.6) if band else None)
        for hpoly in halves:
            roof_strips(hpoly, height, region, axis=axis)
        if b.detail:  # translucent skylight sheets every ~18 m along each slope
            s = [np.dot(np.subtract(p, c), axis) for p in poly.exterior.coords]
            for k in np.arange(min(s)+8, max(s)-6, 18):
                for side in (-1, 1):
                    strip = Polygon([tuple(c+axis*k+normal*side*half*.3), tuple(c+axis*(k+.9)+normal*side*half*.3),
                                     tuple(c+axis*(k+.9)+normal*side*half*.7), tuple(c+axis*k+normal*side*half*.75)]).intersection(poly.buffer(-1.5))
                    for tri in tris(strip):
                        pts = [(x, height((x, z))+.06, z) for x, z in tri]
                        b.face(pts, (0, 1, 0), 'skylight', uvs=[(.5, .5)]*3)
        return height

    # --- plain halls
    for key, eave, finish, rise, clad in HALLS:
        ring = RINGS[key]; base = base_of(ring)
        gable(ring, max(base+eave, high(ring)+4.5), rise, finish, clad=clad)

    # --- central hall: shed field with holes for the taller parts
    ring = RINGS['c237bd18']; poly = Polygon(ring); base = base_of(ring)
    top = max(base+CENTRAL_EAVE, high(ring)+5.5)
    holes = [Polygon(rect(*blk[:4])) for blk in BLOCKS]+[Polygon(rect(*WHITE_HALL)), Polygon(rect(*MONITOR)), Polygon(rect(*COURT))]
    field = poly
    for hole in holes: field = field.difference(hole)
    ring_walls(ring, lambda p: top, 'clad')
    roof_strips(field, lambda p: top, 'rust', axis=V)  # ribs run across the hall like the real roof sheets
    if b.detail:
        for uu in np.arange(-96, 40, 14):  # skylight dashes seen on the satellite image
            for vv in (-52, 24):
                s = Polygon(rect(uu, vv, uu+1.0, vv+6)).intersection(field.buffer(-1))
                for tri in tris(s): b.face([(x, top+.06, z) for x, z in tri], (0, 1, 0), 'skylight', uvs=[(.5, .5)]*3)
    # Monitor roof along the north-east side.
    mon = rect(*MONITOR)
    gable(mon, top+1.6, .8, 'grey', axis=U, clad='clad', band=False)
    # Dark open court between the north block and the produce hall, roofed low.
    court = Polygon(rect(*COURT))
    for p, q in zip(rect(*COURT), rect(*COURT)[1:]+rect(*COURT)[:1]):
        wall(q, p, top, top, 'trim', w=99)  # inner edge of the shed roof dropping into the court
    roof_strips(court, lambda p: top-3.0, 'dark', axis=U)
    for p, q in zip(rect(*COURT), rect(*COURT)[1:]+rect(*COURT)[:1]):
        a, c = np.array(p), np.array(q); n = (c[1]-a[1], 0, a[0]-c[0])
        b.face([(a[0], top-3, a[1]), (c[0], top-3, c[1]), (c[0], top, c[1]), (a[0], top, a[1])], n, 'trim', uvs=[(.5, .5)]*4)
    # Produce hall: row of translucent gables, ridges running across the hall (v).
    u0, v0, u1, v1 = WHITE_HALL; bays = 7; span = (u1-u0)/bays
    for k in range(bays):
        bay = rect(u0+k*span, v0, u0+(k+1)*span, v1)
        gable(bay, top+2.0, 1.3, 'white', axis=V, clad='clad', band=False)
    # Mid-rise blocks.
    for u0, v0, u1, v1, storeys in BLOCKS:
        r = rect(u0, v0, u1, v1); h = max(base_of(r), top-CENTRAL_EAVE)+.4+storeys*3.2
        ring_walls(r, lambda p, h=h: h, 'facade', band=('shopfront', 3.6), w=7.2, h=3.2)
        roof_strips(Polygon(r), lambda p, h=h: h, 'flat', axis=U, pitch=8)
        if b.detail:  # parapet and a stair/lift housing
            for p, q in zip(r, r[1:]+r[:1]):
                a, c = np.array(p), np.array(q); n = (c[1]-a[1], 0, a[0]-c[0])
                if Polygon(r).exterior.is_ccw: n = (-n[0], 0, -n[2])
                b.face([(a[0], h, a[1]), (c[0], h, c[1]), (c[0], h+1.0, c[1]), (a[0], h+1.0, a[1])], n, 'concrete', uvs=[(.5, .5)]*4)
            cu, cv = (u0+u1)/2, (v0+v1)/2
            hx, hz = xz(cu, cv)
            b.box(hx, h, hz, 6, 3, 6, 'concrete', cap_region='flat')

    # --- the produce hall south of the central hall: translucent north part, blue-roofed south part.
    ring = RINGS['e6a71437']; poly = Polygon(ring); base = base_of(ring)
    north = poly.intersection(Polygon(rect(-400, -400, 400, 152))); south = poly.difference(Polygon(rect(-400, -400, 400, 152)))
    for part, finish, eave, rise in ((north, 'white', 8.5, 2.0), (south, 'blue', 7.5, 1.6)):
        for g in getattr(part, 'geoms', [part]):
            if g.area > 50: gable(list(g.exterior.coords)[:-1], max(base+eave, high(list(g.exterior.coords)[:-1])+4.5), rise, finish, axis=V)
    # --- large rust shed with a three-storey office wing to its south-east
    ring = RINGS['52fe7f29']; poly = Polygon(ring); base = base_of(ring)
    shed = poly.intersection(Polygon(rect(-400, -400, 400, 88))); wing = poly.difference(Polygon(rect(-400, -400, 400, 88)))
    for g in getattr(shed, 'geoms', [shed]):
        if g.area > 50: gable(list(g.exterior.coords)[:-1], max(base+8.5, high(list(g.exterior.coords)[:-1])+4.5), 2.2, 'rust', axis=U)
    for g in getattr(wing, 'geoms', [wing]):
        if g.area > 50:
            r = list(g.exterior.coords)[:-1]; h = max(base_of(r)+.3+3*3.4, high(r)+4.5)
            ring_walls(r, lambda p, h=h: h, 'facade', band=('shopfront', 3.6), w=7.2, h=3.4)
            roof_strips(g, lambda p, h=h: h, 'flat', axis=U, pitch=8)
    ring = RINGS['207b89a1']; h = max(base_of(ring)+.3+3*3.4, high(ring)+4.5)
    ring_walls(ring, lambda p: h, 'facade', band=('shopfront', 3.6), w=7.2, h=3.4)
    roof_strips(Polygon(ring), lambda p: h, 'dark', axis=U, pitch=8)


def main(out):
    export_landmark_glb(Path(out)/'wulidian_market.glb', atlas(), R, build, 'wulidian_market', surface=Ground(), atlas_metallic=0,
                        atlas_emissive=(.12, .12, .12))


if __name__ == '__main__':
    main(sys.argv[1])
