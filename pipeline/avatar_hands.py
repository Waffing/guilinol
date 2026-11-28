"""Rebuild both hands of the shipped CC0 rig in its bind frame.

Every target below is absolute, in the hand joint's own frame and in cm:
``along`` wrist → knuckles, ``palmar`` out of the palm, ``radial`` toward the
thumb. hand_l/hand_r never move and every bone keeps its rotation, so running
this again reproduces the same bones, inverse binds and skin (idempotent).
"""
import numpy as np
from avatar_walk import Glb, GLB, trs

CM = .01
SOFT = (128 / 255, 127 / 255)  # a 0.5 / 0.5 joint blend that survives u8 weights exactly
FINGERS = ('index', 'middle', 'ring', 'pinky')
DIGITS = ('thumb',) + FINGERS
# First joint of each digit: (along, palmar, radial). The palm is 8.3–8.6 cm long,
# the knuckles sit 1.7–1.8 cm apart on a slight palmar arch so neighbours just
# touch, and the thumb metacarpal starts inside the thenar pad.
ROOT = dict(thumb=(1.9, 1.5, 2.5), index=(8.3, .35, 2.6), middle=(8.6, .15, .8),
            ring=(8.4, .3, -.98), pinky=(7.9, .65, -2.65))
# Proximal → distal segment lengths; the last one ends at the *_04_leaf tip.
# Fingers 7.0 / 7.9 / 7.3 / 5.85, thumb 3.35 + 5.7 free, whole hand 16.5.
LENGTH = dict(thumb=(3.35, 3.05, 2.65), index=(3.0, 2.2, 1.8), middle=(3.4, 2.5, 2.0),
              ring=(3.1, 2.3, 1.9), pinky=(2.55, 1.8, 1.5))
# Half-width across the digit and half-depth pulp → nail at its first joint.
RADIUS = dict(thumb=(1.0, .93), index=(.88, .82), middle=(.90, .84), ring=(.85, .80), pinky=(.75, .71))
# Section scale (width, depth) per ring, proximal → tip shoulder. Finger rings sit at
# the three joints, the tip equator and 40° short of the tip; the thumb's start at
# its MCP joint (the thenar ring before it is shaped separately).
TAPER = dict(finger=((1, 1), (.93, .93), (.85, .85), (.81, .81), (.52, .52)),
             thumb=((1, 1), (.93, .88), (.86, .80), (.55, .51)))
# Thenar ring on the thumb metacarpal: share of its length, half-width/depth and how
# much fuller it is toward the palm centre than away from it.
THENAR = (.4, 1.25, 1.18, .22)
THUMB_APEX = (3.4, .35, .9)  # buried end of the thumb inside the palm
# Palm rings: along (None = wrist, placed inside the cuff), centre (palmar, radial),
# half-width, palmar / dorsal half-depth, knuckle-arc share, palmar web overhang.
PALM = ((None, .10, 0., 2.35, 1.60, 1.55, 0., 0.),
        (3.4, .30, .25, 3.45, 1.60, 1.25, 0., 0.),
        (7.3, .25, -.03, 3.55, 1.30, 1.00, .6, 0.),
        (8.9, .22, -.03, 3.40, 1.05, .85, 1., .35))
PALM_APEX = (9.3, .35, -.05)
# The knuckle line arcs back toward both edges of the palm: radial → along shift.
ARC = ((-3.6, -2.65, -.98, .8, 2.6, 3.6), (-1.1, -.75, -.2, 0., -.3, -.6))
WRIST_X = .732  # the wrist ring starts where the old one did, inside the sleeve cuff
HEX = ((1, 0), (.5, 1), (-.5, 1), (-1, 0), (-.5, -1), (.5, -1))
TRIANGLES = 8 * 2 * 3 + 8 + 5 * 60  # palm + five digits, per hand


def unit(v):
    return v / np.linalg.norm(v)


def octagon(w, dp, dd):
    """Rounded-box section (superellipse, n = 2.6) through radial, palmar, ulnar, dorsal."""
    out = []
    for k in range(8):
        c, s = np.cos(k * np.pi / 4), np.sin(k * np.pi / 4)
        c, s = (np.sign(x) * abs(x) ** (2 / 2.6) if abs(x) > 1e-9 else 0. for x in (c, s))
        out.append((w * c, (dp if s > 0 else dd) * s))
    return out


class Patch:
    """One hand's skin: shared vertices, outward triangles, smooth normals."""

    def __init__(self, slot):
        self.slot, self.P, self.J, self.W, self.F = slot, [], [], [], []

    def vertex(self, p, weights):
        self.P.append(np.asarray(p, float))
        self.J.append([self.slot(n) for n, _ in weights] + [0] * (4 - len(weights)))
        self.W.append([w for _, w in weights] + [0.] * (4 - len(weights)))
        return len(self.P) - 1

    def face(self, i, j, k, c0, c1):
        """Wind each triangle outward from the axis segment c0 → c1 (first vertex kept)."""
        a, b, c = self.P[i], self.P[j], self.P[k]
        m, d = (a + b + c) / 3, c1 - c0
        t = np.clip((m - c0) @ d / (d @ d), 0, 1)
        if np.cross(b - a, c - a) @ (m - c0 - t * d) < 0:
            j, k = k, j
        self.F.append((i, j, k))

    def band(self, r0, r1, c0, c1):
        for k in range(len(r0)):
            j = (k + 1) % len(r0)
            self.face(r0[k], r0[j], r1[k], c0, c1)
            self.face(r0[j], r1[j], r1[k], c0, c1)

    def fan(self, apex, ring, c0, c1):
        for k in range(len(ring)):
            self.face(apex, ring[k], ring[(k + 1) % len(ring)], c0, c1)

    def normals(self):
        P, N = np.array(self.P), np.zeros((len(self.P), 3))
        for f in self.F:
            a, b, c = P[list(f)]
            N[list(f)] += np.cross(b - a, c - a)  # area-weighted
        return N / np.linalg.norm(N, axis=1, keepdims=True)


def bones(g, joint, bind, ibm):
    """Lay the digits out on the targets; returns new bind worlds and local translations."""
    world, moved = {}, {}
    for side, sgn in (('l', 1), ('r', -1)):
        hand = g.idx['hand_' + side]
        H = bind[joint[hand]]
        X, A, Rd = (unit(H[:3, c]) for c in range(3))
        world[hand] = H
        for digit in DIGITS:
            names = [f'{digit}_0{i}_{side}' for i in (1, 2, 3)] + [f'{digit}_04_leaf_{side}']
            parent = hand
            for i, name in enumerate(names):
                n = g.idx[name]
                assert g.parent[n] == parent, name
                P = world[parent]
                if i == 0:
                    a, p, r = ROOT[digit]
                    target = H[:3, 3] + CM * (a * A + p * sgn * X + r * Rd)
                    local = (np.linalg.inv(P) @ np.r_[target, 1])[:3]
                else:
                    local = np.array([0., CM * LENGTH[digit][i - 1] / np.linalg.norm(P[:3, 1]), 0.])
                m = P @ trs(local, g.R[n], g.S[n])
                if n in joint:
                    m[:3, :3] = bind[joint[n]][:3, :3]  # keep the shipped bind rotation exactly
                    ibm[joint[n]] = np.linalg.inv(m)
                world[n], moved[n] = m, local
                parent = n
    return world, moved


def hand_skin(g, world, side, sgn, slot):
    S = Patch(slot)
    hand = 'hand_' + side
    H = world[g.idx[hand]]
    X, A, Rd = (unit(H[:3, c]) for c in range(3))
    Pm, O = sgn * X, H[:3, 3]

    def at(a, p, r):
        return O + CM * (a * A + p * Pm + r * Rd)

    # Palm: rounded octagons from inside the cuff to the knuckle arc, capped under the fingers.
    a0 = float(np.clip((sgn * WRIST_X - O[0]) / (CM * A[0]), -1., 2.))
    rings, centres = [], []
    for along, pc, rc, w, dp, dd, arc, web in PALM:
        along = a0 if along is None else along
        ring = []
        for u, v in octagon(w, dp, dd):
            shift = arc * np.interp(rc + u, *ARC) + web * max(v, 0.) / dp
            ring.append(S.vertex(at(along + shift, pc + v, rc + u), [(hand, 1.)]))
        rings.append(ring)
        centres.append(at(along, pc, rc))
    for k in range(len(rings) - 1):
        S.band(rings[k], rings[k + 1], centres[k], centres[k + 1])
    apex = at(*PALM_APEX)
    S.fan(S.vertex(apex, [(hand, 1.)]), rings[-1], centres[-1], apex)

    for digit in DIGITS:
        names = [f'{digit}_0{i}_{side}' for i in (1, 2, 3)]
        J = [world[g.idx[n]][:3, 3] for n in names] + [world[g.idx[f'{digit}_04_leaf_{side}']][:3, 3]]
        d = [unit(J[i + 1] - J[i]) for i in range(3)]
        w0, h0 = RADIUS[digit]

        def section(axis, bone):
            v = sgn * world[g.idx[bone]][:3, 0]
            v = unit(v - (v @ axis) * axis)
            return np.cross(axis, v), v

        def ring(centre, axis, bone, scale, weights, bulge=None):
            u, v = section(axis, bone)
            out = []
            for cu, cv in HEX:
                o = CM * (cu * scale[0] * u + cv * scale[1] * v)
                if bulge is not None:
                    o = o * (1 + THENAR[3] * (unit(o) @ bulge))
                out.append(S.vertex(centre + o, weights))
            return out

        b1, b2, b3 = names
        thumb = digit == 'thumb'
        taper = TAPER['thumb' if thumb else 'finger']
        tip = taper[-2]
        rcap = CM * tip[0] * (w0 + h0) / 2
        axes = [d[0], unit(d[0] + d[1]), unit(d[1] + d[2])]
        if thumb:
            # Thenar pad: a full metacarpal ring blended half into the palm, swelling
            # toward the palm centre so the thumb grows out of the hand, not beside it.
            base = J[0] + THENAR[0] * (J[1] - J[0])
            toward = at(4.5, .3, 0.) - base
            toward = unit(toward - (toward @ d[0]) * d[0])
            buried = at(*THUMB_APEX)
            chain = [ring(base, d[0], b1, (THENAR[1], THENAR[2]), [(b1, SOFT[0]), (hand, SOFT[1])], toward),
                     ring(J[1], axes[1], b2, (taper[0][0] * w0, taper[0][1] * h0), [(b2, SOFT[0]), (b1, SOFT[1])]),
                     ring(J[2], axes[2], b3, (taper[1][0] * w0, taper[1][1] * h0), [(b3, SOFT[0]), (b2, SOFT[1])])]
            centres = [base, J[1], J[2]]
            caps = taper[2:]
        else:
            buried = J[0] - CM * 1.5 * w0 * d[0]
            chain = [ring(J[i], axes[i], names[i], (taper[i][0] * w0, taper[i][1] * h0),
                          [(names[i], SOFT[0]), (names[i - 1] if i else hand, SOFT[1])]) for i in range(3)]
            centres = list(J[:3])
            caps = taper[3:]
        # Rounded tip: equator one cap radius short of the leaf, a 40° shoulder, apex on the leaf.
        for scale, back in zip(caps, (1., 1 - np.cos(np.radians(40)))):
            centre = J[3] - back * rcap * d[2]
            chain.append(ring(centre, d[2], b3, (scale[0] * w0, scale[1] * h0), [(b3, 1.)]))
            centres.append(centre)
        S.fan(S.vertex(buried, [(hand, 1.)]), chain[0], buried, centres[0])
        for k in range(len(chain) - 1):
            S.band(chain[k], chain[k + 1], centres[k], centres[k + 1])
        S.fan(S.vertex(J[3], [(b3, 1.)]), chain[-1], centres[-1], J[3])
    assert len(S.F) == TRIANGLES, len(S.F)
    assert min(abs(p[0]) for p in S.P) > .705, 'hand skin reaches the sleeve'
    return S


def retrack(g, moved):
    """Pin baked digit translation channels to the new bone lengths."""
    for anim in g.j['animations']:
        users = {}
        for ch in anim['channels']:
            users[ch['sampler']] = users.get(ch['sampler'], 0) + 1
        for ch in anim['channels']:
            node = ch['target'].get('node')
            if ch['target']['path'] != 'translation' or node not in moved:
                continue
            sampler = anim['samplers'][ch['sampler']]
            keys = g.j['accessors'][sampler['input']]['count']
            value = moved[node][None]
            if sampler.get('interpolation') == 'CUBICSPLINE':
                value = np.vstack([np.zeros((1, 3)), value, np.zeros((1, 3))])
            output = g.add_float(np.tile(value, (keys, 1)), 'VEC3')
            if users[ch['sampler']] > 1:
                users[ch['sampler']] -= 1
                anim['samplers'].append(dict(sampler, output=output))
                ch['sampler'] = len(anim['samplers']) - 1
            else:
                sampler['output'] = output


def rebuild():
    g = Glb(GLB)
    g.new_acc, g.new_raw = {}, {}
    nodes = g.j['nodes']
    skin_ref = g.j['skins'][0]['inverseBindMatrices']
    joint = {node: k for k, node in enumerate(g.joints)}
    bind = [np.linalg.inv(m) for m in g.ibm]
    ibm = g.ibm.copy()
    world, moved = bones(g, joint, bind, ibm)
    for n, local in moved.items():
        nodes[n]['translation'] = [float(x) for x in local]
        g.T[n] = local
    g.new_acc[skin_ref] = dict(g.j['accessors'][skin_ref])
    g.new_raw[skin_ref] = np.ascontiguousarray(ibm.transpose(0, 2, 1), '<f4').tobytes()
    retrack(g, moved)

    mesh = g.j['meshes'][0]['primitives'][0]
    attrs = mesh['attributes']
    assert set(attrs) == {'POSITION', 'NORMAL', 'COLOR_0', 'JOINTS_0', 'WEIGHTS_0'}, attrs
    source = {key: g.acc(index) for key, index in attrs.items()}
    skin = source['COLOR_0'][np.argmax(g.P[:, 0])]
    triangles = g.acc(mesh['indices']).reshape(-1, 3)
    old = (abs(g.P[:, 0]) > .70) & np.all(source['COLOR_0'] == skin, axis=1)
    keep, indices = np.unique(triangles[~old[triangles].any(axis=1)], return_inverse=True)
    data = {key: list(values[keep]) for key, values in source.items()}
    indices = list(indices.flatten())

    def slot(name):
        return g.joints.index(g.idx[name])

    for side, sgn in (('l', 1), ('r', -1)):
        S = hand_skin(g, world, side, sgn, slot)
        base = len(data['POSITION'])
        for p, n, j, w in zip(S.P, S.normals(), S.J, S.W):
            data['POSITION'].append(p)
            data['NORMAL'].append(n)
            data['COLOR_0'].append(skin)
            data['JOINTS_0'].append(j)
            data['WEIGHTS_0'].append(w)
        indices += [base + x for f in S.F for x in f]

    for key, values in list(data.items()) + [('indices', indices)]:
        ref = mesh['indices'] if key == 'indices' else attrs[key]
        acc = dict(g.j['accessors'][ref], count=len(values))
        arr = np.asarray(values, float)
        if acc.get('normalized'):
            arr = np.round(arr * {5121: 255., 5123: 65535., 5120: 127., 5122: 32767.}[acc['componentType']])
        if key == 'indices' and arr.max() > 65535:
            acc['componentType'] = 5125
        dtype = {5126: '<f4', 5121: 'u1', 5123: '<u2', 5125: '<u4', 5120: 'i1', 5122: '<i2'}[acc['componentType']]
        arr = np.ascontiguousarray(arr.astype(dtype))
        if key == 'POSITION':
            acc.update(min=arr.min(0).tolist(), max=arr.max(0).tolist())
        if key == 'indices':
            acc.update(min=[int(arr.min())], max=[int(arr.max())])
        g.new_acc[ref], g.new_raw[ref] = acc, arr.tobytes()
    g.save(GLB, g.j['animations'])


if __name__ == '__main__':
    rebuild()
