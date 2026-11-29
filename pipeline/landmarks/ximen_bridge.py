"""Ximen Bridge (OSM way/129250764): concrete double-curved arch bridge over the Peach Blossom River.

Local frame: x east along the packed deck, z south, y above the anchor elevation.
Published: rebuilt 1977 as a reinforced-concrete double-curved arch, asphalt deck, 80 m long, 18 m wide; refaced
during the Two Rivers and Four Lakes works. Satellite imagery gives the same 18.0 m between railings.
Span count, rise and railing pattern are inferred: no photograph was available. The 12 m carriageway is
the packed GL04 deck; this model adds the footways, railings, arches, piers and abutments.
"""
import math
from pathlib import Path
import sys

import numpy as np
import trimesh

from world_surface import Surface

CENTER = (-1938.583, 694.996)
BASE = 146.1
AXIS = (.92764, -.37347)
CROSS = (.37347, .92764)
HALF, WIDTH = 43.24, 9.0
LANE = 5.94            # just inside the packed deck edge
KERB = .15
WEST, EAST = -31.0, 39.0    # arch barrel between the abutments
SPANS, PIER = 3, 1.1
SPRING = 3.0           # 1 m above water
RING = .55

COLORS = dict(stone=(206, 203, 194), concrete=(182, 180, 172), soffit=(160, 158, 150), base=(146, 143, 135))


def grade(x):
    return 155.52886-BASE - .0363772*x


class Builder:
    def __init__(self, surface, detail):
        self.surface, self.detail = surface, detail
        self.parts, self.solid = {}, []

    def ground(self, x, z):
        return self.surface.sample(CENTER[0]+AXIS[0]*x+CROSS[0]*z, CENTER[1]+AXIS[1]*x+CROSS[1]*z)[0] - BASE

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
        """Corner heights: low and high are functions of (x, z)."""
        corners = [(xs[0], zs[0]), (xs[1], zs[0]), (xs[1], zs[1]), (xs[0], zs[1])]
        self.hexa(part, [(x, low(x, z), z) for x, z in corners] + [(x, high(x, z), z) for x, z in corners], **kw)

    def strip(self, part, x0, x1, z0, z1, low, high, **kw):
        self.prism(part, (x0, x1), (z0, z1), lambda x, z: grade(x)+low, lambda x, z: grade(x)+high, **kw)


def mirrored(side, a, b):
    return (a, b) if side > 0 else (-b, -a)


def footway(b, side):
    stations = np.linspace(-HALF, HALF, 25)
    for x0, x1 in zip(stations[:-1], stations[1:]):
        x0, x1 = float(x0), float(x1)
        ends = ('w' if x0 <= -HALF+.01 else '')+('e' if x1 >= HALF-.01 else '')
        b.strip('curb', x0, x1, *mirrored(side, LANE, LANE+.18), -.3, KERB, faces='tns', solid=True)
        b.strip('sidewalk', x0, x1, *mirrored(side, LANE+.18, WIDTH-.4), -.3, KERB, faces='t', solid=True)
        b.strip('stone', x0, x1, *mirrored(side, WIDTH-.4, WIDTH), -.5, KERB+.04, faces='tbns'+ends, solid=True)
        b.strip('soffit', x0, x1, *mirrored(side, LANE, WIDTH-.4), -.5, -.4, faces='b'+ends)
    # Short ramps down to the paving at both bridgeheads.
    for sign, reach in ((-1, 4.5), (1, 3.0)):
        x_top, x_foot = sign*HALF, sign*(HALF+reach)
        xs = (min(x_top, x_foot), max(x_top, x_foot))
        zs = mirrored(side, LANE, WIDTH)
        split = mirrored(side, LANE+.18, WIDTH)
        kerb = mirrored(side, LANE, LANE+.18)
        top = lambda x, z: grade(x)+KERB if abs(x-x_top) < .01 else b.ground(x, z)+.04
        low = lambda x, z: min(b.ground(x, z), grade(x))-.6
        b.prism('sidewalk', xs, split, low, top, faces='t', solid=True)
        b.prism('curb', xs, kerb, low, top, faces='t', solid=True)
        b.prism('curb', xs, zs, low, top, faces='nsew', solid=True)


def arches(b):
    length = (EAST-WEST-PIER*(SPANS-1))/SPANS
    for k in range(SPANS):
        x0 = WEST+k*(length+PIER)
        mid = x0+length/2
        crown = grade(mid)-1.0
        foot = SPRING
        count = 20 if b.detail else 10
        pts = [(x, foot+(crown-foot)*(1-((x-mid)/(length/2))**2)) for x in np.linspace(x0, x0+length, count+1)]
        for (xa, ya), (xb, yb) in zip(pts[:-1], pts[1:]):
            y = lambda x, z: ya if abs(x-xa) < 1e-6 else yb
            b.prism('concrete', (xa, xb), (-8.3, 8.3), y, lambda x, z: y(x, z)+RING, faces='tbns', solid=True)
            if b.detail:      # ribs under the barrel
                for z in (-7.6, -4.56, -1.52, 1.52, 4.56, 7.6):
                    b.prism('soffit', (xa, xb), (z-.25, z+.25), lambda x, _: y(x, _)-.4, lambda x, _: y(x, _)+.05, faces='bns')
        # Open spandrels: cross walls between the barrel and the deck.
        for x in np.arange(x0+1.2, x0+length-.6, 2.4):
            base = foot+(crown-foot)*(1-((x-mid)/(length/2))**2)
            if grade(x)-.5-(base+RING) > .35:
                b.prism('concrete', (x-.22, x+.22), (-8.2, 8.2), lambda *_: base+RING-.25, lambda x, z: grade(x)-.48, faces='nsew')
    for k in range(1, SPANS):
        x0 = WEST+k*(length+PIER)-PIER
        bed = min(b.ground(x0+PIER/2, z) for z in (-8, 0, 8))-.2
        b.prism('concrete', (x0, x0+PIER), (-8.4, 8.4), lambda *_: SPRING-.6, lambda x, z: grade(x)-.48, faces='nsew', solid=True)
        b.prism('base', (x0-.5, x0+PIER+.5), (-9.0, 9.0), lambda *_: bed, lambda *_: SPRING-.1, faces='tnsew', solid=True)
    b.strip('soffit', -HALF, HALF, -8.6, 8.6, -.5, -.42, faces='bns')


def abutments(b):
    """Solid masonry from the arch ends back to the bridgeheads, carried down into the bank."""
    for xa, xb in ((-HALF, WEST+.3), (EAST-.3, HALF)):
        xs = np.linspace(xa, xb, 4)
        for x0, x1 in zip(xs[:-1], xs[1:]):
            low = lambda x, z: min(b.ground(x, z), b.ground(x, z*.5), 4.2)-.6
            b.prism('base', (float(x0), float(x1)), (-8.75, 8.75), low, lambda x, z: grade(x)-.45, faces='nsew', solid=True)


def rail(b, side):
    z0, z1 = mirrored(side, WIDTH-.32, WIDTH-.08)
    zm = side*(WIDTH-.2)
    foot = KERB+.04
    stations = np.linspace(-HALF, HALF, 35)
    for x in stations:
        x = float(np.clip(x, -HALF+.15, HALF-.15))
        b.strip('stone', x-.14, x+.14, zm-.14, zm+.14, foot, foot+1.2, faces='nsew')
        b.strip('stone', x-.17, x+.17, zm-.17, zm+.17, foot+1.2, foot+1.32, faces='tbnsew')
    for x0, x1 in zip(stations[:-1], stations[1:]):
        x0, x1 = float(x0), float(x1)
        b.strip('stone', x0, x1, zm-.09, zm+.09, foot+.92, foot+1.06, faces='tbns')
        b.strip('stone', x0, x1, zm-.08, zm+.08, foot, foot+.14, faces='tns')
        if b.detail:
            for k in range(1, 7):
                x = x0+(x1-x0)*k/7
                b.strip('stone', x-.06, x+.06, zm-.05, zm+.05, foot+.14, foot+.92, faces='nsew')
    b.strip(None, -HALF, HALF, z0, z1, 0, foot+1.1, solid=True)


def bridge(b):
    for side in (-1, 1):
        footway(b, side)
        rail(b, side)
    arches(b)
    abutments(b)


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
            color = {'sidewalk': (176, 172, 162), 'curb': (170, 169, 166)}.get(part) or COLORS[part]
            material = trimesh.visual.material.PBRMaterial(name=part, baseColorFactor=[*color, 255], roughnessFactor=.9,
                                                           metallicFactor=0, doubleSided=True)
            mesh.visual = trimesh.visual.TextureVisuals(uv=vertices[:, ::2]/4, material=material)
            scene.add_geometry(mesh, node_name=f'{group}_{part}', parent_node_name=group)
        if level == 0:
            solid = np.array(b.solid, float).reshape(-1, 3)
            scene.add_geometry(trimesh.Trimesh(solid, np.arange(len(solid)).reshape(-1, 3), process=False), node_name='collision_surface')
    scene.export(Path(target)/'ximen_bridge.glb')


if __name__ == '__main__':
    export(sys.argv[1])
