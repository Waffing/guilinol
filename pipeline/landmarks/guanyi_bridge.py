"""Guanyi Bridge stone promenades and four neoclassical corner monuments (IMG_1362).

The carriageways are the world's GL04 decks (w/259011247, w/259011248); the promenades ride on
their sampled profile and the gaps between them are filled here (IDOK-906). The west Xifeng Rd
gore is paved by the world, so no island model sits in the lanes.
"""
from functools import cache
import gzip
import math
import struct
import numpy as np
from xiaoyao_tower import generate
from c_kit import landmark_surface


def monument(model, station, lateral):
    # Tall neoclassical Corinthian four-column bridgehead pylon (~8.8 m tall, IMG_1361 & IMG_1362)
    for bottom, width, height in [
        (0.10, 2.55, 0.25),
        (0.35, 2.25, 0.30),
        (0.65, 1.95, 1.55),
        (2.20, 2.15, 0.26),
        (2.46, 1.52, 5.10),
        (7.56, 1.95, 0.32),
        (7.88, 2.28, 0.42),
        (8.30, 2.58, 0.28),
    ]:
        model.box(station, bottom, lateral, width, height, width, 'stone', True)
    for east in (-0.76, 0.76):
        for south in (-0.76, 0.76):
            axis = station + east
            depth = lateral + south
            segments = 32 if model.detail else 12
            angles = np.linspace(0, math.tau, segments, endpoint=False)
            ring = [((0.26 + 0.02 * math.cos(16 * a)) * math.cos(a), (0.26 + 0.02 * math.cos(16 * a)) * math.sin(a)) for a in angles]
            verts = [(axis + x, h, depth + z) for h in (2.46, 7.20) for x, z in ring]
            faces = []
            for idx in range(segments):
                nxt = (idx + 1) % segments
                faces.extend([[idx, nxt, nxt + segments], [idx, nxt + segments, idx + segments]])
            model.mesh(verts, faces, 'stone')
            model.box(axis, 7.20, depth, 0.70, 0.36, 0.70, 'stone')
            if model.detail:
                for hand in (-1, 1):
                    spiral = [
                        (axis + hand * (0.20 + 0.14 * a / 6 * math.cos(a)), 7.32 + 0.14 * a / 6 * math.sin(a), depth + np.sign(south) * 0.35)
                        for a in np.linspace(0, 6.8, 10)
                    ]
                    for start, end in zip(spiral, spiral[1:]):
                        model.beam(start, end, 0.04, 'granite', 5)
    for side in (-1, 1):
        for facing in (0, math.pi / 2):
            model.pose = (station, 0, lateral, facing)
            outline = [(-0.48, 6.3), (0, 6.48), (0.48, 6.3), (0.38, 5.58), (0, 5.20), (-0.38, 5.58)]
            model.mesh([(0, 5.88, side * 0.98)] + [(x, h, side * 0.80) for x, h in outline], [[0, k + 1, 1 + (k + 1) % 6] for k in range(6)], 'granite')
            # Bronze '观漪桥' plaque on pedestal
            model.box(0, 1.05, side * 0.98, 1.12, 0.68, 0.09, 'sign')
            for x in np.arange(-0.96, 0.97, 0.24):
                model.box(x, 7.82, side * 1.05, 0.12, 0.18, 0.14, 'granite')
            model.pose = (0, 0, 0, 0)


def promenade(model, side):
    for station in range(-54, 53, 2):
        for row in range(4):
            model.box(station, -.06, side * (13 + row * 2 + (.2 if row == 3 else 0)), 2, .22, 2.4 if row == 3 else 2, 'pave', True)
        model.box(station, 0.16, side * 20, 2, 1.0, 0.30, 'white', True)
        model.box(station, 1.16, side * 20, 2, 0.18, 0.42, 'stone')
        if station % 4 == 0:
            model.box(station, 0.14, side * 20, 0.65, 1.42, 0.65, 'stone', True)
        elif model.detail:
            for shift in (-1, 0, 1):
                for reach in (-0.48, -0.26, 0, 0.26, 0.48):
                    base = station + shift
                    z = side * 19.82
                    tip = 0.99 - 0.37 * abs(reach)
                    model.mesh(
                        [
                            (base, 0.42, z),
                            (base + reach * 0.55 - 0.075, 0.68, z),
                            (base + reach, tip, z),
                            (base + reach * 0.55 + 0.075, 0.68, z),
                            (base + reach * 0.55, 0.70, z - side * 0.1),
                        ],
                        [[0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]],
                        'granite',
                    )
    for station in (-35, 0, 35):
        points = [
            [station, 0, side * 17.4],
            [station, 4.2, side * 17.4],
            [station, 5.0, side * 17.1],
            [station, 5.45, side * 16.3],
            [station, 5.50, side * 15.6],
        ]
        for start, end in zip(points, points[1:]):
            model.beam(start, end, 0.09, 'tile')
        model.box(station, 5.4, side * 15.55, 0.33, 0.14, 0.62, 'lamp')


def bridge_nameplate(model):
    # Vertical blue '观漪桥' nameplate at the west head of the south promenade, facing west.
    model.pose = (-53.2, 0, 13.7, 0)
    model.beam([0, -.08, 0], [0, 3.55, 0], 0.07, 'granite', 6, True)
    model.box(-0.06, 1.85, 0, 0.08, 1.38, 0.58, 'white')
    model.box(-0.08, 1.90, 0, 0.10, 1.28, 0.50, 'clock')
    model.pose = (0, 0, 0, 0)


def deck_gaps(model):
    """Close every hole between the world carriageway decks and the promenades (IDOK-906).

    The two one-way decks leave an open median slit, an open strip before the north promenade and,
    on the banks, open wedges where the decks diverge; walkers fell through and the ground showed
    through. Uncovered cells get the shared road surface at deck height. Over water the median fill
    hangs on a thin centre web down to the lakebed; on the banks each cell is a closed block that
    stands on the ground, so nothing floats and no terrain shows between deck and promenade.
    """
    _, stations, lateral, covered, _ = deck_survey()
    step = lateral[1] - lateral[0]
    web = []

    def top(x, z):
        # Flush with the promenade paving: the deck mid-span, the promenade ramp at the banks.
        return .14

    def base(x, z):
        return surface.ground(x, z) - approach_height(x, z) - .05

    for i in range(len(stations) - 1):
        x0, x1 = stations[i], stations[i + 1]
        if x0 < -55 or x1 > 53:
            continue
        open_ = ~(covered[i] & covered[i + 1])
        open_ &= np.abs(lateral) < 12.9
        runs = np.flatnonzero(np.diff(np.r_[0, open_.astype(int), 0])).reshape(-1, 2)
        x1 += .02
        for a, b in runs:
            z0, z1 = lateral[a] - step / 2 - .1, lateral[b - 1] + step / 2 + .1
            z0, z1 = max(z0, -13.05), min(z1, 13.05)
            if z1 - z0 < .3:
                continue
            corners = [(x0, z0), (x1, z0), (x1, z1), (x0, z1)]
            upper = [(x, top(x, z), z) for x, z in corners]
            model.mesh(upper, [[0, 2, 1], [0, 3, 2]], 'road', True)
            wet = surface.water((x0 + x1) / 2, (z0 + z1) / 2) is not None
            if wet:
                if abs(z0 + z1) < 4 and z1 - z0 < 3:
                    web.append((x0, x1, (z0 + z1) / 2))
                continue
            lower = [(x, min(base(x, z), y - .05), z) for (x, z), (_, y, _) in zip(corners, upper)]
            verts = upper + lower
            sides = [[0, 1, 5], [0, 5, 4], [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7]]
            model.mesh(verts, sides, 'curb')
    for x0, x1, zc in web:
        verts = [(x0, top(x0, zc), zc), (x1, top(x1, zc), zc), (x1, base(x1, zc), zc), (x0, base(x0, zc), zc)]
        model.mesh(verts, [[0, 1, 2], [0, 2, 3]], 'granite')


def deck_aprons(model, reach=3.0):
    """Run the world deck ends down onto the land road (IDOK-906).

    The GL04 decks stop 0.1-0.3 m above the approach roads, which reads as a dark lip across the
    carriageway. A short road-surface wedge beyond each end takes the step out.
    """
    _, stations, lateral, covered, height = deck_survey()
    step = lateral[1] - lateral[0]
    for j, z in enumerate(lateral):
        hits = np.flatnonzero(covered[:, j])
        if not len(hits):
            continue
        for index, sign in ((hits[0], -1), (hits[-1], 1)):
            if index in (0, len(stations) - 1):
                continue
            x_end = stations[index]
            x_far = x_end + sign * reach
            y_end = height[index, j] - .01
            z0, z1 = z - step / 2 - .01, z + step / 2 + .01
            pts = []
            for x, y in ((x_end - sign * .3, y_end), (x_far, None)):
                for zz in (z0, z1):
                    yy = y if y is not None else surface.ground(x, zz) + .01
                    pts.append((x, yy - approach_height(x, zz), zz))
            model.mesh(pts, [[0, 1, 3], [0, 3, 2]] if sign < 0 else [[0, 3, 1], [0, 2, 3]], 'road', True)


def bridge(model):
    # All FOUR bridgehead corners carry the tall neoclassical 4-column stone monuments!
    for side_z in (-1, 1):
        promenade(model, side_z)
        for side_x in (-1, 1):
            monument(model, side_x * 50, side_z * 17.3)
    deck_gaps(model)
    deck_aprons(model)
    bridge_nameplate(model)


surface = landmark_surface('guanyi_bridge')


@cache
def deck_survey():
    """Sample the GL04 carriageway decks (w/259011247, w/259011248) on a bridge-local grid.

    Returns (profile, stations, lateral, covered, height): profile is the mean deck height per 1 m
    station, covered[i, j] says whether a deck triangle lies under (stations[i], lateral[j]) and
    height[i, j] is its top (NaN where uncovered).
    """
    ls, surf = surface, surface.surface
    tris = []
    size = surf.size
    for col in range(math.floor((ls.x - 90) / size), math.floor((ls.x + 90) / size) + 1):
        for row in range(math.floor((ls.z - 90) / size), math.floor((ls.z + 90) / size) + 1):
            origin = (col * size, row * size)
            if origin not in surf.files:
                continue
            data = gzip.decompress((surf.directory / surf.files[origin]).read_bytes())
            magic, vertices, indices, collision, image, deck_count = struct.unpack_from('<4s5I', data)
            if magic != b'GL04' or not deck_count:
                continue
            n = size // surf.grid + 1
            offset = 24 + 4 * n * n + 9 * vertices + 4 * indices + collision + image
            raw = np.frombuffer(data, '<i2', deck_count * 9, offset).reshape(-1, 3, 3).astype(float) / 100.0
            dx, dz = raw[:, :, 0] + origin[0] - ls.x, raw[:, :, 2] + origin[1] - ls.z
            local = np.stack([ls.cos * dx - ls.sin * dz, raw[:, :, 1] - ls.y, ls.sin * dx + ls.cos * dz], axis=2)
            keep = (np.abs(local[:, :, 0]).min(axis=1) < 70) & (np.abs(local[:, :, 2]).min(axis=1) < 16)
            tris.append(local[keep])
    if not tris or not sum(len(t) for t in tris):
        raise RuntimeError('guanyi_bridge: no GL04 deck triangles near the bridge; build the world first')
    tris = np.concatenate(tris)
    stations = np.arange(-60.0, 59.0, 1.0)
    lateral = np.arange(-14.0, 14.01, .25)
    gx, gz = np.meshgrid(stations, lateral, indexing='ij')
    px, pz = gx.ravel(), gz.ravel()
    height = np.full(px.shape, np.nan)
    a, b, c = tris[:, 0], tris[:, 1], tris[:, 2]
    det = (b[:, 2] - c[:, 2]) * (a[:, 0] - c[:, 0]) + (c[:, 0] - b[:, 0]) * (a[:, 2] - c[:, 2])
    usable = np.abs(det) > 1e-9
    a, b, c, det = a[usable], b[usable], c[usable], det[usable]
    for start in range(0, len(px), 2048):
        qx, qz = px[start:start + 2048, None], pz[start:start + 2048, None]
        l1 = ((b[:, 2] - c[:, 2]) * (qx - c[:, 0]) + (c[:, 0] - b[:, 0]) * (qz - c[:, 2])) / det
        l2 = ((c[:, 2] - a[:, 2]) * (qx - c[:, 0]) + (a[:, 0] - c[:, 0]) * (qz - c[:, 2])) / det
        l3 = 1 - l1 - l2
        inside = (l1 >= -1e-6) & (l2 >= -1e-6) & (l3 >= -1e-6)
        y = np.where(inside, l1 * a[:, 1] + l2 * b[:, 1] + l3 * c[:, 1], -np.inf).max(axis=1)
        height[start:start + 2048] = np.where(inside.any(axis=1), y, np.nan)
    height = height.reshape(gx.shape)
    covered = ~np.isnan(height)
    near = np.where(np.abs(gz) <= 11, height, np.nan)
    count = (~np.isnan(near)).sum(axis=1)
    mean = np.where(count > 0, np.nansum(near, axis=1) / np.maximum(count, 1), np.nan)
    good = count > 0
    profile = np.interp(stations, stations[good], mean[good])
    # Light smoothing so tessellation steps in the deck don't show up in the promenade.
    profile = np.convolve(np.pad(profile, 2, mode='edge'), np.ones(5) / 5, mode='valid')
    return profile, stations, lateral, covered, height


def deck_at(x):
    profile, stations, *_ = deck_survey()
    return float(np.interp(x, stations, profile))


def approach_height(x,z):
    """Promenade frame: its paving top (local 0.16) sits flush with the world carriageway deck (IDOK-906)."""
    if x < -55 or x > 53:
        return surface.ground(x,z)-.16
    deck = deck_at(x) - .16
    # The deck ends stand a little above the banks; only the last 4 m of promenade ease onto the land.
    if x < -51:
        blend = (x + 55) / 4
        return (surface.ground(-55, z) - .16) * (1 - blend) + deck * blend
    if x > 49:
        blend = (53 - x) / 4
        return (surface.ground(53, z) - .16) * (1 - blend) + deck * blend
    return deck


if __name__ == '__main__':
    generate(
        'guanyi_bridge',
        bridge,
        colors=dict(
            stone='#c4b9a8',
            granite='#928d84',
            pave='#a8a59e',
            white='#e6dfd3',
            clock='#1c5596',
            sign='#313b36',
            green='#355832',
            leaf='#2f502b',
        ),
        smooth=('clock',),
        terrain_offset=approach_height,
    )
