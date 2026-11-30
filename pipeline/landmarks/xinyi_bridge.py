"""Xinyi Bridge (OSM way/121981951): twin white arch ribs over a V-pier girder bridge.

Local frame: x north along the packed deck, z east, y above the anchor elevation.
Published sizes: 57 m long, 26 m wide, 28 m main span. The packed lake is 40 m across here and
Ronghu South Road (way/675762867) and the north bank path (way/697516916) run right along its edges, so
only the 38 m between them is modelled; the packed ramp carries on at both ends. Arch rise, rib section, V-pier angle and the
railing rhythm are read off photographs, not surveyed. The 12 m carriageway is the packed GL04
deck; this model adds the shoulders, footways, girder, piers, arches, railings and bank stairs.
"""
import math
from pathlib import Path
import sys

import numpy as np
import trimesh

from world_surface import Surface

CENTER = (-1879.63, 276.89)
BASE = 146.1
AXIS = (.12627, -.991996)
CROSS = (.991996, .12627)
HALF, WIDTH = 19.0, 13.0
LANE, RIB, WALK = 5.94, 8.3, 9.7    # packed deck edge, shoulder edge, inner footway edge
KERB = .15
MOUTH = 16.6    # shoulders run between these stations
STAIR = 10.0    # inner edge of the bank stairs
# (end, side): station where the flight starts, station of the dry bank at its foot
LANDING = {(-1, 1): (19.0, 22.2), (-1, -1): (19.0, 22.2), (1, 1): (20.8, 22.2), (1, -1): (22.4, 24.6)}
PIER, SPAN, RISE = 14.0, 15.0, 5.3

COLORS = dict(white=(236, 236, 230), cream=(226, 214, 180), soffit=(188, 184, 172), stone=(150, 148, 140))


def grade(x):
    return 8.496 - .018605*x


class Builder:
    def __init__(self, surface, detail):
        self.surface, self.detail = surface, detail
        self.parts, self.solid = {}, []

    def ground(self, x, z):
        return self.surface.sample(CENTER[0]+AXIS[0]*x+CROSS[0]*z, CENTER[1]+AXIS[1]*x+CROSS[1]*z)[0] - BASE

    def tri(self, part, a, b, c):
        self.parts.setdefault(part, []).append((a, b, c))

    def hexa(self, part, v, faces='tbnsew', solid=False, top=None):
        """v: bottom 0..3 then top 4..7, each (x0,z0) (x1,z0) (x1,z1) (x0,z1)."""
        quads = dict(t=(4, 7, 6, 5), b=(0, 1, 2, 3), n=(1, 5, 6, 2), s=(0, 3, 7, 4), w=(0, 4, 5, 1), e=(3, 2, 6, 7))
        for side in faces:
            q = [v[i] for i in quads[side]]
            for face in ((q[0], q[1], q[2]), (q[0], q[2], q[3])):
                self.tri(top if side == 't' and top else part, *face)
                if solid:
                    self.solid.append(face)

    def strip(self, part, x0, x1, z0, z1, low, high, **kw):
        """Box whose top and bottom follow the deck grade."""
        ys = [grade(x0), grade(x1), grade(x1), grade(x0)]
        xz = [(x0, z0), (x1, z0), (x1, z1), (x0, z1)]
        self.hexa(part, [(x, y+low, z) for (x, z), y in zip(xz, ys)] + [(x, y+high, z) for (x, z), y in zip(xz, ys)], **kw)

    def box(self, part, x, y0, y1, z, dx, dz, **kw):
        xz = [(x-dx, z-dz), (x+dx, z-dz), (x+dx, z+dz), (x-dx, z+dz)]
        self.hexa(part, [(a, y0, b) for a, b in xz] + [(a, y1, b) for a, b in xz], **kw)

    def sweep(self, part, points, half_z, half_n, z, solid=False):
        """Rectangular rib along points in the x-y plane."""
        pts = np.array(points)
        tangent = np.gradient(pts, axis=0)
        tangent /= np.linalg.norm(tangent, axis=1)[:, None]
        normal = np.stack([-tangent[:, 1], tangent[:, 0]], 1)
        lo, hi = pts-normal*half_n, pts+normal*half_n
        for i in range(len(pts)-1):
            xs = [(lo[i], z-half_z), (lo[i+1], z-half_z), (lo[i+1], z+half_z), (lo[i], z+half_z)]
            xt = [(hi[i], z-half_z), (hi[i+1], z-half_z), (hi[i+1], z+half_z), (hi[i], z+half_z)]
            self.hexa(part, [(p[0], p[1], q) for p, q in xs+xt], faces='tbwe', solid=solid)


def mirrored(side, a, b):
    return (a, b) if side > 0 else (-b, -a)


def deck(b, side):
    stations = [-HALF, *np.linspace(-MOUTH, MOUTH, 14), HALF]
    for x0, x1 in zip(stations[:-1], stations[1:]):
        x0, x1 = float(x0), float(x1)
        ends = ('s' if x0 <= -HALF else '') + ('n' if x1 >= HALF else '')
        # The shoulders close at both ends, where the packed deck narrows to its 12 m ramp.
        inner = LANE if ends else RIB
        mouth = ('n' if x0 <= -HALF else 's') if ends else ''
        if not ends:
            b.strip('road', x0, x1, *mirrored(side, LANE, RIB), -.02, 0, faces='t', solid=True)
        b.strip('curb', x0, x1, *mirrored(side, inner, inner+.15), -.3, KERB, faces='twe'+mouth+ends, solid=True)
        b.strip('curb' if mouth else 'sidewalk', x0, x1, *mirrored(side, inner+.15, WIDTH-.35), -.3, KERB, faces=mouth or 't', solid=True)
        if mouth:
            b.strip('sidewalk', x0, x1, *mirrored(side, inner+.15, WIDTH-.35), -.3, KERB, faces='t'+ends, solid=True)
        # Pale stepped fascia of the girder.
        b.strip('cream', x0, x1, *mirrored(side, WIDTH-.35, WIDTH), -.55, KERB, faces='tbwe'+ends, solid=True)
        b.strip('cream', x0, x1, *mirrored(side, WIDTH-.9, WIDTH-.25), -1.0, -.5, faces='bwe'+ends)
    b.strip('soffit', -HALF, HALF, *mirrored(side, 0, WIDTH-.9), -1.35, -.62, faces='bwens')


def piers(b, side):
    """V piers: two inclined blade legs from a low footing to the girder."""
    for foot in (-PIER, PIER):
        top = 3.0
        for lean in (-4.3, 4.3):
            z0, z1 = mirrored(side, 1.0, 11.4)
            head = grade(foot+lean) - 1.2
            low = [(foot-.55, z0), (foot+.55, z0), (foot+.55, z1), (foot-.55, z1)]
            high = [(x+lean, z) for x, z in low]
            b.hexa('white', [(x, top-.2, z) for x, z in low] + [(x, head, z) for x, z in high], faces='nswe', solid=True)
        z0, z1 = mirrored(side, .4, 12.0)
        b.hexa('stone', [(x, b.ground(x, z)-.2, z) for x, z in ((foot-1.3, z0), (foot+1.3, z0), (foot+1.3, z1), (foot-1.3, z1))]
               + [(x, top, z) for x, z in ((foot-1.0, z0), (foot+1.0, z0), (foot+1.0, z1), (foot-1.0, z1))], faces='tnswe', solid=True)


def abutments(b, side):
    """Closed end walls from the paving down to the bank, with a railing along the drop."""
    for x0, x1 in ((-HALF-.06, -HALF+1.4), (HALF-1.4, HALF+.06)):
        zs = np.linspace(0, WIDTH, 8)
        for a, c in zip(zs[:-1], zs[1:]):
            z0, z1 = mirrored(side, float(a), float(c))
            xz = [(x0, z0), (x1, z0), (x1, z1), (x0, z1)]
            head = KERB-.02 if a >= LANE-.6 else -.6
            foot = [min(b.ground(x, z)-.2, grade(x)-1.0) for x, z in xz]
            b.hexa('stone', [(x, y, z) for (x, z), y in zip(xz, foot)] + [(x, grade(x)+head, z) for x, z in xz],
                   faces='nswe', solid=True)
    for x in (-HALF+.12, HALF-.12):
        y = grade(x)+KERB
        rail(b, x, x, side*(LANE+.25), side*STAIR, y, y)


def arch(b, side):
    z = side*(RIB+.75)
    count = 28 if b.detail else 12
    xs = np.linspace(-SPAN, SPAN, count+1)
    points = [(x, grade(x)+KERB-.45 + (RISE+.45)*(1-(x/SPAN)**2)) for x in xs]
    b.sweep('white', points, .42, .36, z, solid=True)
    for x in (-SPAN, SPAN):
        b.box('white', x, grade(x)-.2, grade(x)+.62, z, 1.0, .55, faces='tnswe', solid=True)


def rail(b, x0, x1, z0, z1, y0, y1):
    """Straight white balustrade between two footway points, with a low solid wall for collision."""
    length = math.hypot(x1-x0, z1-z0)
    ux, uz = (x1-x0)/length, (z1-z0)/length
    nx, nz = -uz, ux

    def bar(s0, s1, low, high, half, part='white'):
        corner = [(s0, -half), (s1, -half), (s1, half), (s0, half)]
        place = lambda s, o, h: (x0+ux*s+nx*o, y0+(y1-y0)*s/length+h, z0+uz*s+nz*o)
        b.hexa(part, [place(s, o, low) for s, o in corner] + [place(s, o, high) for s, o in corner])

    bar(0, length, .98, 1.1, .07)
    bar(0, length, .06, .16, .05)
    bays = max(1, round(length/3))
    for k in range(bays+1):
        s = length*k/bays
        bar(max(0, s-.09), min(length, s+.09), 0, 1.2, .09)
    if b.detail:
        # Two thin pickets and one wider ornamental panel alternate in each bay.
        for k in range(bays):
            for j in range(1, 8):
                s = length*(k+j/8)/bays
                wide = .09 if j == 4 else .025
                bar(s-wide, s+wide, .16, .98, .02)
    for s0, s1 in [(0, length)]:
        place = lambda s, o, h: (x0+ux*s+nx*o, y0+(y1-y0)*s/length+h, z0+uz*s+nz*o)
        corner = [(s0, -.08), (s1, -.08), (s1, .08), (s0, .08)]
        v = [place(s, o, -.1) for s, o in corner] + [place(s, o, 1.15) for s, o in corner]
        for q in ((4, 7, 6, 5), (1, 5, 6, 2), (0, 3, 7, 4), (0, 4, 5, 1), (3, 2, 6, 7)):
            b.solid += [(v[q[0]], v[q[1]], v[q[2]]), (v[q[0]], v[q[2]], v[q[3]])]


def stair(b, end, side):
    """Flight carrying the footway on along the bridge axis to the bank path, over one collision slope."""
    za, zb = mirrored(side, STAIR, WIDTH-.1)
    head, bank = LANDING[end, side]
    x0 = end*head
    if head > HALF:
        # The bank crest is further out here: carry the paving to it on a closed plinth.
        xs = sorted((end*HALF, x0))
        b.strip('sidewalk', *xs, za, zb, -.3, KERB, faces='t', solid=True)
        xz = [(xs[0], za), (xs[1], za), (xs[1], zb), (xs[0], zb)]
        b.hexa('stone', [(x, b.ground(x, z)-.2, z) for x, z in xz] + [(x, grade(x)+KERB, z) for x, z in xz], faces='nswe', solid=True)
        for z in (za, zb):
            rail(b, end*HALF, x0, z, z, grade(end*HALF)+KERB, grade(x0)+KERB)
    top = grade(x0)+KERB
    drop = top - max(b.ground(end*bank, z) for z in (za, zb))
    run = drop*2
    steps = max(1, round(drop/.15))
    for k in range(steps):
        xs = sorted((x0+end*run*k/steps, x0+end*run*(k+1)/steps))
        y = top - drop*(k+.5)/steps
        xz = [(xs[0], za), (xs[1], za), (xs[1], zb), (xs[0], zb)]
        foot = [min(b.ground(x, z)-.2, y-.1) for x, z in xz]
        b.hexa('stone', [(x, f, z) for (x, z), f in zip(xz, foot)] + [(x, y, z) for x, z in xz], faces='tnswe')
    xi, xo = x0-end*.02, x0+end*run
    quad = [(xi, top, za), (xo, top-drop, za), (xo, top-drop, zb), (xi, top, zb)]
    if end > 0:
        quad.reverse()
    b.solid += [(quad[0], quad[1], quad[2]), (quad[0], quad[2], quad[3])]
    for z in (za, zb):
        rail(b, x0, xo, z, z, top, top-drop)


def bridge(b):
    for side in (-1, 1):
        deck(b, side)
        piers(b, side)
        abutments(b, side)
        arch(b, side)
        # Stairs at the bridge ends are visible in the 2001 photograph.
        stair(b, -1, side)
        stair(b, 1, side)
        z = side*(WIDTH-.17)
        rail(b, -HALF, HALF, z, z, grade(-HALF)+KERB, grade(HALF)+KERB)


def export(target):
    surface = Surface()
    scene = trimesh.Scene()
    for level in (0, 1):
        b = Builder(surface, level == 0)
        bridge(b)
        group = f'lod{level}'
        scene.graph.update(frame_to=group)
        for part, faces in b.parts.items():
            vertices = np.array(faces, float).reshape(-1, 3)
            mesh = trimesh.Trimesh(vertices, np.arange(len(vertices)).reshape(-1, 3), process=False)
            color = {'road': (76, 83, 91), 'sidewalk': (176, 172, 162), 'curb': (170, 169, 166)}.get(part) or COLORS[part]
            material = trimesh.visual.material.PBRMaterial(name=part, baseColorFactor=[*color, 255], roughnessFactor=.9,
                                                           metallicFactor=0, doubleSided=True)
            mesh.visual = trimesh.visual.TextureVisuals(uv=vertices[:, ::2]/4, material=material)
            scene.add_geometry(mesh, node_name=f'{group}_{part}', parent_node_name=group)
        if level == 0:
            solid = np.array(b.solid, float).reshape(-1, 3)
            scene.add_geometry(trimesh.Trimesh(solid, np.arange(len(solid)).reshape(-1, 3), process=False), node_name='collision_surface')
    scene.export(Path(target)/'xinyi_bridge.glb')


if __name__ == '__main__':
    export(sys.argv[1])
