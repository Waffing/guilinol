"""Nanzhou Bridge (OSM way/129337919 and way/264929311): single-pylon cable-stayed bridge.

Local frame: x along the packed deck towards the east bank, z south, y above the anchor elevation.
Published: 320 m main bridge, 45 m wide, one bent H pylon 63 m high in the river just east of its middle, two
cable planes, 24 pairs (48) of stays. Read off public photographs, not surveyed: pylon outline (sail-shaped legs
bending towards the east bank, base flare on that side), crossbeam height, stay spacing, lamp and railing rhythm,
the median fence, the split of the 45 m outside the packed 22 m carriageway, and the pier shape.
The packed riverside road crosses at deck level at x = -141, so the side decks start at x = -128, and the outermost
stays are anchored at 127 m instead of near the span ends. The packed east bank stands above the deck: the
side decks climb onto it over their last 36 m.
"""
from pathlib import Path
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont
import trimesh

from world_surface import Surface

CENTER = (1891.4, -4376.5)
BASE = 146.1
AXIS = (.94202197, .33555121)
CROSS = (-.33555121, .94202197)
WEST, EAST, RAMP = -128.0, 90.0, 54.0
LANDING = 4.5
WIDTH, KERB = 22.5, .15
VERGE, PATH = 15.2, 19.3    # planted strip ends / footway starts
PLANE = 13.2                # stay plane
TOP = 206.4-154.67          # pylon above the deck: 63 m above the river bed
STAYS = np.linspace(15, 127, 12)
FONT = '/usr/share/fonts/opentype/noto/NotoSerifCJK-Bold.ttc'

COLORS = dict(white=(232, 232, 226), concrete=(196, 195, 188), soffit=(150, 150, 145), stay=(214, 216, 214),
              sleeve=(168, 170, 170), hedge=(86, 122, 58), orange=(214, 92, 40), red=(196, 40, 30), blue=(52, 110, 176),
              rail=(206, 206, 200), sidewalk=(176, 172, 162), curb=(170, 169, 166), road=(72, 73, 74))

# fraction of TOP, west edge, east edge, half width across
PYLON = [(0, -3.5, 6.0, 1.75), (.07, -3.65, 4.4, 1.65), (.15, -3.7, 3.2, 1.55), (.25, -3.5, 2.3, 1.45), (.36, -3.1, 1.8, 1.35),
         (.48, -2.5, 1.9, 1.25), (.6, -1.75, 2.4, 1.2), (.72, -.8, 3.2, 1.15), (.82, .4, 4.2, 1.1), (.9, 1.6, 5.1, 1.1)]


def grade(x):
    return 154.67-BASE-.00165*x


def edge(x):
    """Half width of the packed carriageway, less a hidden overlap."""
    return 11.1-.0042*x-.06


def pylon_at(h):
    table = np.array(PYLON)
    return [float(np.interp(h, table[:, 0], table[:, k])) for k in (1, 2, 3)]


class Builder:
    def __init__(self, surface, detail):
        self.surface, self.detail = surface, detail
        self.parts, self.solid, self.cache = {}, [], {}

    def ground(self, x, z):
        key = (round(x, 3), round(z, 3))
        if key not in self.cache:
            self.cache[key] = self.surface.sample(CENTER[0]+AXIS[0]*x+CROSS[0]*z, CENTER[1]+AXIS[1]*x+CROSS[1]*z)[0]-BASE
        return self.cache[key]

    def deck(self, x, z):
        """Side deck datum: the carriageway plane, climbing to the bank at the east end."""
        level = grade(x)+KERB
        if x > RAMP:
            level += (x-RAMP)/(EAST-RAMP)*(max(self.ground(EAST, z)+.05, grade(EAST)+KERB)-grade(EAST)-KERB)
            if x > 80:
                level = max(level, self.ground(x, z)+.04)
        return level

    def hexa(self, part, v, faces='tbnsew', solid=False):
        """v: bottom 0..3 then top 4..7, each (x0,z0) (x1,z0) (x1,z1) (x0,z1). None collides without drawing."""
        quads = dict(t=(4, 7, 6, 5), b=(0, 1, 2, 3), e=(1, 5, 6, 2), w=(0, 3, 7, 4), n=(0, 4, 5, 1), s=(3, 2, 6, 7))
        for side in faces:
            q = [v[i] for i in quads[side]]
            for face in ((q[0], q[1], q[2]), (q[0], q[2], q[3])):
                if part:
                    self.parts.setdefault(part, []).append(face)
                if solid:
                    self.solid.append(face)

    def prism(self, part, xs, zs, low, high, **kw):
        corners = [(xs[0], zs[0]), (xs[1], zs[0]), (xs[1], zs[1]), (xs[0], zs[1])]
        self.hexa(part, [(x, low(x, z), z) for x, z in corners]+[(x, high(x, z), z) for x, z in corners], **kw)

    def strip(self, part, x0, x1, z0, z1, low, high, **kw):
        self.prism(part, (x0, x1), (z0, z1), lambda x, z: self.deck(x, z)+low, lambda x, z: self.deck(x, z)+high, **kw)

    def rod(self, part, a, b, radius):
        a, b = np.array(a, float), np.array(b, float)
        along = (b-a)/np.linalg.norm(b-a)
        u = np.cross(along, (0, 1, 0) if abs(along[1]) < .9 else (1, 0, 0))
        u /= np.linalg.norm(u)
        v = np.cross(along, u)
        ring = [radius*(u*np.cos(t)+v*np.sin(t)) for t in np.arange(4)*np.pi/2]
        for i in range(4):
            p, q = ring[i], ring[(i+1) % 4]
            self.parts.setdefault(part, []).extend([(a+p, a+q, b+q), (a+p, b+q, b+p)])


def mirrored(side, a, b):
    return (a, b) if side > 0 else (-b, -a)


def side_deck(b, side):
    stations = np.r_[np.linspace(WEST, RAMP, 24), np.linspace(RAMP, EAST, 13)[1:]]
    for x0, x1 in zip(stations[:-1], stations[1:]):
        x0, x1 = float(x0), float(x1)
        ends = ('w' if x0 == WEST else '')+('e' if x1 == EAST else '')
        inner = lambda x: side*edge(x)
        # The kerb follows the packed edge, which is slightly skewed to the axis.
        corners = [(x0, inner(x0)), (x1, inner(x1)), (x1, side*(edge(x1)+.2)), (x0, side*(edge(x0)+.2))]
        if side < 0:
            corners = [corners[3], corners[2], corners[1], corners[0]]
        b.hexa('curb', [(x, grade(x)-.4, z) for x, z in corners]+[(x, b.deck(x, z), z) for x, z in corners], faces='tns', solid=True)
        corners = [(x0, side*(edge(x0)+.2)), (x1, side*(edge(x1)+.2)), (x1, side*VERGE), (x0, side*VERGE)]
        if side < 0:
            corners = [corners[3], corners[2], corners[1], corners[0]]
        b.hexa('hedge', [(x, grade(x)-.4, z) for x, z in corners]+[(x, b.deck(x, z)+.02, z) for x, z in corners], faces='t', solid=True)
        b.strip('curb', x0, x1, *mirrored(side, VERGE-.2, VERGE), -.3, .06, faces='tns', solid=True)
        b.strip('road', x0, x1, *mirrored(side, VERGE, PATH-.18), -.4, 0, faces='t', solid=True)
        b.strip('curb', x0, x1, *mirrored(side, PATH-.18, PATH), -.4, .12, faces='tns', solid=True)
        b.strip('sidewalk', x0, x1, *mirrored(side, PATH, WIDTH-.4), -.4, .12, faces='t', solid=True)
        b.strip('concrete', x0, x1, *mirrored(side, WIDTH-.4, WIDTH), -1.1, .16, faces='tbns'+ends, solid=True)
        b.strip('soffit', x0, x1, *mirrored(side, 11, WIDTH-.4), -.55, -.45, faces='b'+ends)
    # West landing on the pavement of the riverside road.
    xs = (WEST-LANDING, WEST)
    for part, z0, z1, lift in (('hedge', 11.8, VERGE, .02), ('road', VERGE, PATH, 0), ('sidewalk', PATH, WIDTH, .12)):
        top = lambda x, z: b.deck(x, z)+lift if x == WEST else b.ground(x, z)+.04
        low = lambda x, z: min(b.ground(x, z), grade(x))-.5
        b.prism(part if part != 'hedge' else 'sidewalk', xs, mirrored(side, z0, z1), low, top, faces='t', solid=True)
        b.prism('curb', xs, mirrored(side, z0, z1), low, top, faces='nsew', solid=True)


def girder(b):
    """Two edge boxes with cantilever ribs, so the 45 m deck reads as one slab from the river."""
    xs = np.linspace(-132, 88, 12)
    for x0, x1 in zip(xs[:-1], xs[1:]):
        x0, x1 = float(x0), float(x1)
        for side in (-1, 1):
            b.prism('concrete', (x0, x1), mirrored(side, 9.5, 16.5), lambda x, z: grade(x)-2.3, lambda x, z: grade(x)-.5, faces='bns')
        b.prism('soffit', (x0, x1), (-9.5, 9.5), lambda x, z: grade(x)-1.0, lambda x, z: grade(x)-.5, faces='b')
    if b.detail:
        for x in np.arange(-126, 84, 6.0):
            x = float(x)
            for side in (-1, 1):
                z0, z1 = mirrored(side, 16.5, WIDTH-.3)
                low = lambda _, z: grade(x)-(1.9 if abs(z) < 17 else .95)
                b.prism('concrete', (x-.16, x+.16), (z0, z1), low, lambda _, z: grade(x)-.3, faces='bew')


def pylon(b):
    foot = grade(0)-.5
    ring = []
    for h, west, east, half in PYLON:
        y = grade(0)+h*TOP
        ring.append((y, west, east, half))
    ring[0] = (foot, *ring[0][1:])
    for side in (-1, 1):
        def level(entry, ys=None):
            y, west, east, half = entry
            z0, z1 = mirrored(side, PLANE-half, PLANE+half)
            yw, ye = ys or (y, y)
            return [(west, yw, z0), (east, ye, z0), (east, ye, z1), (west, yw, z1)]
        for low, high in zip(ring[:-1], ring[1:]):
            b.hexa('white', level(low)+level(high), faces='nsew', solid=True)
        tip = (0, 2.9, 5.6, 1.1)     # the head is cut on a slant, high on the west
        b.hexa('white', level(ring[-1])+level(tip, (grade(0)+TOP, grade(0)+.94*TOP)), faces='tnsew', solid=True)
        # Pier: two flared legs with an arched opening between them, on the river bed.
        bed = min(b.ground(x, side*PLANE) for x in (-6, 0, 6))-.2
        z = mirrored(side, PLANE-2.4, PLANE+2.4)
        top = grade(0)-2.25
        for sign in (-1, 1):
            outer, inner = sign*6.4, sign*1.7
            count = 6 if b.detail else 3
            for k in range(count):
                t0, t1 = k/count, (k+1)/count
                def slab(t):
                    y = bed+t*(top-bed)
                    out = outer*(.76+.24*t**2)
                    mid = inner if t < .55 else inner*np.sqrt(max(0, 1-((t-.55)/.35)**2)) if t < .9 else 0
                    x = sorted((out, mid))
                    return [(x[0], y, z[0]), (x[1], y, z[0]), (x[1], y, z[1]), (x[0], y, z[1])]
                b.hexa('white', slab(t0)+slab(t1), faces='nsew', solid=True)
    # Crossbeam between the legs, filleted into them.
    zs = np.linspace(-12.6, 12.6, 29 if b.detail else 11)
    top = lambda x, z: grade(0)+33.4+5.2*max(0, (abs(z)-7.2)/5.4)**2.2
    low = lambda x, z: grade(0)+30-1.7*max(0, (abs(z)-9.6)/3.0)**2
    for z0, z1 in zip(zs[:-1], zs[1:]):
        b.prism('white', (-1.2, 1.7), (float(z0), float(z1)), low, top, faces='tbew')
    b.hexa(None, [(x, grade(0)+30, z) for x, z in ((-1.2, -12.6), (1.7, -12.6), (1.7, 12.6), (-1.2, 12.6))] +
           [(x, grade(0)+33.4, z) for x, z in ((-1.2, -12.6), (1.7, -12.6), (1.7, 12.6), (-1.2, 12.6))], solid=True)
    lettering(b)


def glyph(char, size):
    """Rows of merged horizontal runs: (left, top, right, bottom) as fractions of the em."""
    image = Image.new('L', (size, size))
    ImageDraw.Draw(image).text((size/2, size/2), char, 255, ImageFont.truetype(FONT, size), anchor='mm')
    ink, boxes = np.asarray(image) > 120, []
    live = {}
    for row in range(size+1):
        runs = set()
        if row < size:
            padded = np.r_[False, ink[row], False].astype(int)
            marks = np.flatnonzero(np.diff(padded))
            runs = {(int(a), int(c)) for a, c in marks.reshape(-1, 2)}
        for run in [run for run in live if run not in runs]:
            boxes.append((run[0]/size, live.pop(run)/size, run[1]/size, row/size))
        for run in runs:
            live.setdefault(run, row)
    return boxes


def lettering(b):
    em, pitch, middle = 2.9, 3.15, grade(0)+31.7
    for face, x in ((-1, -1.27), (1, 1.77)):
        for index, char in enumerate('南洲大桥'):
            # Read left to right by someone looking at that face.
            for left, upper, right, lower in glyph(char, 40 if b.detail else 18):
                span = [(index-1.5)*pitch+(t-.5)*em for t in (left, right)]
                z0, z1 = (span[0], span[1]) if face < 0 else (-span[1], -span[0])
                y0, y1 = middle+(.5-lower)*em, middle+(.5-upper)*em
                if face < 0:
                    quad = [(x, y0, z0), (x, y0, z1), (x, y1, z1), (x, y1, z0)]
                else:
                    quad = [(x, y0, z0), (x, y1, z0), (x, y1, z1), (x, y0, z1)]
                b.parts.setdefault('red', []).extend([(quad[0], quad[1], quad[2]), (quad[0], quad[2], quad[3])])


def stays(b):
    for side in (-1, 1):
        for end in (-1, 1):
            for k, reach in enumerate(STAYS):
                h = .56+.34*k/11
                west, east, _ = pylon_at(h)
                head = np.array([west if end < 0 else east, grade(0)+h*TOP, side*PLANE])
                x = float(end*reach)
                level = max(b.deck(min(x, EAST), side*PLANE) if x > WEST else grade(x), b.ground(x, side*PLANE))
                foot = np.array([x, level-.1, side*PLANE])
                b.rod('stay', foot, head, .09 if b.detail else .12)
                if b.detail:
                    b.rod('sleeve', foot, foot+(head-foot)/np.linalg.norm(head-foot)*3.2, .2)
                b.prism('sleeve', (x-.45, x+.45), (side*PLANE-.35, side*PLANE+.35), lambda *_: level-.5, lambda *_: level+.45,
                        faces='tnsew', solid=True)


def fittings(b, side):
    stations = np.linspace(WEST, EAST, 55)
    for x0, x1 in zip(stations[:-1], stations[1:]):
        x0, x1 = float(x0), float(x1)
        z = side*(WIDTH-.2)
        b.strip('rail', x0-.1, x0+.1, z-.1, z+.1, .16, 1.3, faces='tnsew')
        b.strip('rail', x0, x1, z-.05, z+.05, 1.1, 1.22, faces='tbns')
        b.strip('rail', x0, x1, z-.05, z+.05, .3, .4, faces='tbns')
        if b.detail:
            for k in range(1, 9):
                x = x0+(x1-x0)*k/9
                b.strip('rail', x-.03, x+.03, z-.03, z+.03, .4, 1.1, faces='nsew')
        b.strip(None, x0, x1, *mirrored(side, WIDTH-.3, WIDTH-.1), .1, 1.25, solid=True)
        # Orange crash barrier between the carriageway and the planting.
        inner = lambda x: edge(x)+.1
        for low, high in ((.5, .72), (.2, .3)):
            corners = [(x0, side*(inner(x0)-.05)), (x1, side*(inner(x1)-.05)), (x1, side*(inner(x1)+.05)), (x0, side*(inner(x0)+.05))]
            if side < 0:
                corners = [corners[3], corners[2], corners[1], corners[0]]
            b.hexa('orange', [(x, b.deck(x, z)+low, z) for x, z in corners]+[(x, b.deck(x, z)+high, z) for x, z in corners], faces='tbns')
        b.strip('orange', x0-.07, x0+.07, *mirrored(side, inner(x0)-.07, inner(x0)+.07), 0, .74, faces='tnsew')
        b.strip(None, x0, x1, *mirrored(side, inner(x0)-.08, inner(x0)+.08), 0, .75, solid=True)
    for x in np.arange(-117, 60, 34.0):
        x, z = float(x), side*14.5
        b.strip('white', x-.12, x+.12, z-.12, z+.12, 0, 10.5, faces='nsew', solid=True)
        b.strip('blue', x-.16, x+.16, z-.16, z+.16, 0, 2.0, faces='nsew')
        for reach, y in ((-3.0, 10.4), (2.2, 9.6)):
            tip = (x, b.deck(x, z)+y+.5, z+side*reach)
            b.rod('white', (x, b.deck(x, z)+y-.5, z), tip, .07)
            b.strip('rail', x-.18, x+.18, *sorted((tip[2], tip[2]+side*np.sign(reach)*.9)), y+.42, y+.56, faces='tbnsew')


def median(b):
    """White fence between the carriageways. It also keeps walkers off the sliver seam of the two packed decks,
    where the character controller sticks."""
    stations = np.linspace(-126, 150, 93 if b.detail else 47)
    for x0, x1 in zip(stations[:-1], stations[1:]):
        x0, x1 = float(x0), float(x1)
        rise = lambda offset: lambda x, z: grade(x)+offset
        foot = rise(-.1) if -100 < x0 < 84 else lambda x, z: min(grade(x)-.1, b.ground(x, z)-.15)
        b.prism('concrete', (x0, x1), (-.25, .25), foot, rise(.14), faces='tns'+('w' if x0 == -126 else '')+('e' if x1 == 150 else ''))
        b.prism('rail', (x0-.05, x0+.05), (-.05, .05), rise(.1), rise(1.1), faces='tnsew')
        for low, high in ((.3, .37), (.95, 1.03)):
            b.prism('rail', (x0, x1), (-.03, .03), rise(low), rise(high), faces='tbns')
        if b.detail:
            for k in range(1, 8):
                x = x0+(x1-x0)*k/8
                b.prism('rail', (x-.02, x+.02), (-.02, .02), rise(.37), rise(.95), faces='nsew')
        b.prism(None, (x0, x1), (-.25, .25), rise(-.1), rise(1.1), solid=True)


def side_piers(b):
    for x in (-94.0, 78.0):
        for side in (-1, 1):
            z = mirrored(side, PLANE-1.4, PLANE+1.4)
            bed = min(b.ground(a, c) for a in (x-1, x+1) for c in z)-.2
            b.prism('concrete', (x-1.0, x+1.0), z, lambda *_: bed, lambda *_: grade(x)-2.25, faces='nsew', solid=True)


def export(target):
    surface = Surface()
    scene = trimesh.Scene()
    for level in (0, 1):
        b = Builder(surface, level == 0)
        for side in (-1, 1):
            side_deck(b, side)
            fittings(b, side)
        girder(b)
        pylon(b)
        stays(b)
        median(b)
        side_piers(b)
        group = f'lod{level}'
        scene.graph.update(frame_to=group)
        for part, faces in b.parts.items():
            vertices = np.array(faces, float).reshape(-1, 3)
            mesh = trimesh.Trimesh(vertices, np.arange(len(vertices)).reshape(-1, 3), process=False)
            material = trimesh.visual.material.PBRMaterial(name=part, baseColorFactor=[*COLORS[part], 255], roughnessFactor=.85,
                                                           metallicFactor=0, doubleSided=True)
            mesh.visual = trimesh.visual.TextureVisuals(uv=vertices[:, ::2]/4, material=material)
            scene.add_geometry(mesh, node_name=f'{group}_{part}', parent_node_name=group)
        if level == 0:
            solid = np.array(b.solid, float).reshape(-1, 3)
            scene.add_geometry(trimesh.Trimesh(solid, np.arange(len(solid)).reshape(-1, 3), process=False), node_name='collision_surface')
    scene.export(Path(target)/'nanzhou_bridge.glb')


if __name__ == '__main__':
    export(sys.argv[1])
