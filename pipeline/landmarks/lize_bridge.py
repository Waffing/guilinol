"""Lize Bridge, local x along the crossing, eastbound. Dimensions in metres.
IMG_1354: keep both east-portal suspension tower columns unobstructed; low palm & hedge at left kerb.
"""
from functools import cache
import gzip
import math
import struct
import numpy as np
from xiaoyao_tower import generate
from c_kit import landmark_surface

# Fallback coefficients fitted to the GL04 carriageways (way/121981963 & way/1023638023)
# in lize_bridge local coordinates, used only if world deck chunks are unavailable.
_FALLBACK_GRADE_POLY = np.array([-2.56412371e-4, 3.13628109e-2, 6.27081266])
_FALLBACK_NORTH_HI = np.array([1.90152e-3, -1.80029])
_FALLBACK_SOUTH_LO = np.array([1.70280e-2, -1.19854])
_FALLBACK_SOUTH_HI = np.array([1.70376e-2, 5.49571])

_SPAN_START = -61.5
_SPAN_END = 61.5
_APPROACH_EXTENT = 74.5
_BEAM_SOFFIT = -0.58


@cache
def _deck_survey():
    """Fit longitudinal deck grade and carriageway lateral bounds directly from GL04 deck triangles."""
    ls = landmark_surface('lize_bridge')
    surf = ls.surface
    deck_tris = []
    # Check all tiles overlapping the bridge bounding box (~85 m radius around anchor).
    size = surf.size
    c0 = math.floor((ls.x - 95) / size)
    c1 = math.floor((ls.x + 95) / size)
    r0 = math.floor((ls.z - 95) / size)
    r1 = math.floor((ls.z + 95) / size)
    for col in range(c0, c1 + 1):
        for row in range(r0, r1 + 1):
            origin = (col * size, row * size)
            if origin not in surf.files:
                continue
            data = gzip.decompress((surf.directory / surf.files[origin]).read_bytes())
            magic, vertices, indices, collision, image, deck_count = struct.unpack_from('<4s5I', data)
            if magic != b'GL04' or not deck_count:
                continue
            n = surf.size // surf.grid + 1
            off = 24 + 4 * n * n + 9 * vertices + 4 * indices + collision + image
            raw = np.frombuffer(data, '<i2', deck_count * 9, off).reshape(-1, 3, 3).astype(float) / 100.0
            raw[:, :, 0] += origin[0]
            raw[:, :, 2] += origin[1]
            cx = raw[:, :, 0].mean(axis=1)
            cz = raw[:, :, 2].mean(axis=1)
            dx, dz = cx - ls.x, cz - ls.z
            lx = ls.cos * dx - ls.sin * dz
            lz = ls.sin * dx + ls.cos * dz
            mask = (lx >= -65.0) & (lx <= 65.0) & (lz >= -12.0) & (lz <= 12.0)
            if not mask.any():
                continue
            sel = raw[mask]
            ddx = sel[:, :, 0] - ls.x
            ddz = sel[:, :, 2] - ls.z
            local = np.empty_like(sel)
            local[:, :, 0] = ls.cos * ddx - ls.sin * ddz
            local[:, :, 1] = sel[:, :, 1] - ls.y
            local[:, :, 2] = ls.sin * ddx + ls.cos * ddz
            deck_tris.append(local)

    if not deck_tris:
        return _FALLBACK_GRADE_POLY, _FALLBACK_NORTH_HI, _FALLBACK_SOUTH_LO, _FALLBACK_SOUTH_HI

    tris = np.concatenate(deck_tris, axis=0)
    pts = tris.reshape(-1, 3)
    grade_poly = np.polyfit(pts[:, 0], pts[:, 1], 2)

    north_hi, south_lo, south_hi = [], [], []
    for x in np.linspace(-58.0, 58.0, 25):
        zn, zs = [], []
        for t in tris:
            if t[:, 0].min() <= x <= t[:, 0].max():
                cz = t[:, 2].mean()
                for i in range(3):
                    a, b = t[i], t[(i + 1) % 3]
                    if (a[0] - x) * (b[0] - x) <= 0 and abs(a[0] - b[0]) > 1e-6:
                        z = a[2] + (x - a[0]) / (b[0] - a[0]) * (b[2] - a[2])
                        (zn if cz < -3.0 else zs).append(z)
        if zn:
            north_hi.append((x, max(zn)))
        if zs:
            south_lo.append((x, min(zs)))
            south_hi.append((x, max(zs)))

    p_nhi = np.polyfit(*np.array(north_hi).T, 1) if len(north_hi) >= 2 else _FALLBACK_NORTH_HI
    p_slo = np.polyfit(*np.array(south_lo).T, 1) if len(south_lo) >= 2 else _FALLBACK_SOUTH_LO
    p_shi = np.polyfit(*np.array(south_hi).T, 1) if len(south_hi) >= 2 else _FALLBACK_SOUTH_HI
    return grade_poly, p_nhi, p_slo, p_shi


def deck_grade(station):
    grade_poly = _deck_survey()[0]
    x = np.asarray(station, dtype=float)
    clamped = np.clip(x, _SPAN_START, _SPAN_END)
    y = np.polyval(grade_poly, clamped)
    # Linearly extrapolate smoothly beyond the span ends so deck_grade remains C1.
    slope_w = 2.0 * grade_poly[0] * _SPAN_START + grade_poly[1]
    slope_e = 2.0 * grade_poly[0] * _SPAN_END + grade_poly[1]
    y = np.where(x < _SPAN_START, y + slope_w * (x - _SPAN_START), y)
    y = np.where(x > _SPAN_END, y + slope_e * (x - _SPAN_END), y)
    return float(y) if np.ndim(station) == 0 else y


def _add_prism(model, x0, x1, z_lo0, z_hi0, z_lo1, z_hi1, y_top0_lo, y_top0_hi, y_top1_lo, y_top1_hi,
               y_bot0_lo, y_bot0_hi, y_bot1_lo, y_bot1_hi, top_mat, side_mat, *,
               collide_top=True, collide_sides=False, cap_x0=False, cap_x1=False,
               emit_top=True, inner_side_mat=None, outer_side_mat=None):
    """Emit a closed hexahedral bridge-deck or approach prism with separate top and structural side materials."""
    # 0..3 top: (x0,lo), (x0,hi), (x1,lo), (x1,hi); 4..7 bottom: same order
    v = [
        (x0, y_top0_lo, z_lo0), (x0, y_top0_hi, z_hi0),
        (x1, y_top1_lo, z_lo1), (x1, y_top1_hi, z_hi1),
        (x0, y_bot0_lo, z_lo0), (x0, y_bot0_hi, z_hi0),
        (x1, y_bot1_lo, z_lo1), (x1, y_bot1_hi, z_hi1),
    ]
    # Top face (+y outward)
    if emit_top:
        model.mesh(v, [[0, 1, 3], [0, 3, 2]], top_mat, collide_top)
    # Bottom soffit (-y outward)
    model.mesh(v, [[4, 7, 5], [4, 6, 7]], side_mat, collide_sides)
    # z_lo side (-z outward)
    model.mesh(v, [[0, 2, 6], [0, 6, 4]], inner_side_mat or side_mat, collide_sides)
    # z_hi side (+z outward)
    model.mesh(v, [[1, 7, 3], [1, 5, 7]], outer_side_mat or side_mat, collide_sides)
    if cap_x0:
        model.mesh(v, [[0, 4, 5], [0, 5, 1]], side_mat, collide_sides)
    if cap_x1:
        model.mesh(v, [[2, 3, 7], [2, 7, 6]], side_mat, collide_sides)


def cable_height(station):
    distance = abs(station)
    if distance > 40:
        return 18 - (distance - 40) * 16.5 / 21
    return 3.2 + 14.8 * (math.cosh(distance / 47) - 1) / (math.cosh(40 / 47) - 1)


def towers(model, lateral):
    surface = landmark_surface('lize_bridge')
    for station in (-40, 40):
        foot = surface.ground(station, lateral) - deck_grade(station) - 0.12
        for bottom, width, height in [(foot, 2.1, 2 - foot), (2, 1.5, 15), (17, 1.8, 0.4), (17.4, 1.5, 0.9)]:
            model.box(station, bottom, lateral, width, height, width, 'red', True)
        vertices = [(station + dx, 18.3, lateral + dz) for dx, dz in [(-0.95, -0.95), (0.95, -0.95), (0.95, 0.95), (-0.95, 0.95)]]
        model.mesh(vertices, [[0, 1, 2], [0, 2, 3]], 'red')
        vertices.append((station, 19.8, lateral))
        model.mesh(vertices, [[0, 4, 1], [1, 4, 2], [2, 4, 3], [3, 4, 0]], 'red')
        model.box(station + 0.765, 2, lateral, 0.035, 15, 0.16, 'lamp')
    # Cable anchorage blocks at the bridge ends (IMG_1354 red end piers)
    for end_x in (-61.0, 61.0):
        model.box(end_x, 0.12, lateral, 1.2, 1.48, 0.78, 'red', True)
    samples = np.unique(np.r_[np.linspace(-61, 61, 63 if model.detail else 17), -40, 40])
    for start, end in zip(samples, samples[1:]):
        model.beam([start, cable_height(start), lateral], [end, cable_height(end), lateral], 0.072, 'red')
        model.beam([start, cable_height(start) + 0.068, lateral], [end, cable_height(end) + 0.068, lateral], 0.022, 'lamp')
    for station in range(-56, 57, 4 if model.detail else 8):
        if abs(station) != 40:
            model.beam([station, 0.2, lateral], [station, cable_height(station), lateral], 0.055, 'red')
            model.box(station, 0.16, lateral, 0.38, 0.30, 0.38, 'red')
            model.box(station, cable_height(station) - 0.12, lateral, 0.28, 0.22, 0.22, 'red')


def promenade(model, side):
    surface = landmark_surface('lize_bridge')
    z_lo = side * 9.6 - 1.9
    z_hi = side * 9.6 + 1.9

    # Solid approaches at west (-74.5..-61.5) and east (+61.5..+74.5):
    # subdivided along x and closed down to terrain (ground - 0.12) with granite abutment walls
    # so there are never floating paper-thin ramps or hollow triangles beneath either bridgehead.
    for direction in (-1, 1):
        inner = direction * _SPAN_END
        outer = direction * _APPROACH_EXTENT
        steps = 5
        xs = [inner + (outer - inner) * k / steps for k in range(steps + 1)]
        # Outer landing top hugs final terrain while staying > 0.05 m above east street (7.27 m)
        # so NativePaving does not clip the landing, and <= 0.30 m above terrain (7.10 m) for grounding.
        outer_lift = 0.24 if direction > 0 else 0.04

        def approach_y(station, z, t):
            dg = deck_grade(station)
            g = surface.ground(station, z)
            top_in = deck_grade(inner) + 0.15
            top_out = surface.ground(outer, z) + outer_lift
            top_abs = (1.0 - t) * top_in + t * top_out
            # Never dip below terrain along intermediate stations.
            top_abs = max(top_abs, g + 0.04)
            bot_abs = min(top_abs - 0.16, g - 0.12)
            return top_abs - dg, bot_abs - dg

        for k in range(steps):
            xa, xb = xs[k], xs[k + 1]
            ta, tb = k / steps, (k + 1) / steps
            # Keep x0 < x1 so face winding (+y up, -z/+z outward) stays consistent on both banks.
            if xa > xb:
                x0, x1, t0, t1 = xb, xa, tb, ta
                cap0, cap1 = (k == steps - 1), False
            else:
                x0, x1, t0, t1 = xa, xb, ta, tb
                cap0, cap1 = False, (k == steps - 1)
            yt0_lo, yb0_lo = approach_y(x0, z_lo, t0)
            yt0_hi, yb0_hi = approach_y(x0, z_hi, t0)
            yt1_lo, yb1_lo = approach_y(x1, z_lo, t1)
            yt1_hi, yb1_hi = approach_y(x1, z_hi, t1)
            _add_prism(
                model, x0, x1, z_lo, z_hi, z_lo, z_hi,
                yt0_lo, yt0_hi, yt1_lo, yt1_hi,
                yb0_lo, yb0_hi, yb1_lo, yb1_hi,
                'pave', 'granite',
                collide_top=True, collide_sides=False,
                cap_x0=cap0, cap_x1=cap1,
            )

    # Main bridge span promenades (-61.5..+61.5): subdivided every 3 m so the walkway,
    # curb, girder soffit, tactile ribs, and inner yellow guardrails follow the parabolic
    # GL04 carriageway grade to < 1 mm (no linear-box sag at midspan).
    span_stations = np.linspace(_SPAN_START, _SPAN_END, 42)
    for x0, x1 in zip(span_stations, span_stations[1:]):
        x0, x1 = float(x0), float(x1)
        # Upper kerb slice (+0.00..+0.15) uses shared curb finish on carriageway side;
        # lower box girder (-0.58..0.00) uses granite bridge concrete.
        inner_curb = 'curb' if side > 0 else 'granite'
        outer_curb = 'granite' if side > 0 else 'curb'
        _add_prism(
            model, x0, x1, z_lo, z_hi, z_lo, z_hi,
            0.15, 0.15, 0.15, 0.15,
            0.0, 0.0, 0.0, 0.0,
            'pave', 'granite',
            collide_top=True, collide_sides=False,
            inner_side_mat=inner_curb, outer_side_mat=outer_curb,
        )
        _add_prism(
            model, x0, x1, z_lo, z_hi, z_lo, z_hi,
            0.0, 0.0, 0.0, 0.0,
            _BEAM_SOFFIT, _BEAM_SOFFIT, _BEAM_SOFFIT, _BEAM_SOFFIT,
            'granite', 'granite',
            collide_top=False, collide_sides=False,
            emit_top=False,
        )

    rail_stations = np.linspace(_SPAN_START, _SPAN_END, 22 if model.detail else 12)
    for x0, x1 in zip(rail_stations, rail_stations[1:]):
        center, length = float((x0 + x1) / 2), float(x1 - x0)
        for rib in range(5):
            model.box(center, 0.140, side * (10.63 + 0.064 * rib), length, 0.057, 0.035, 'granite')
        model.box(center, 0.12, side * 7.8, length, 0.22, 0.3, 'yellow', True)
        model.box(center, 0.71, side * 7.8, length, 0.16, 0.18, 'yellow', True)

    for station in range(-60, 61, 3 if model.detail else 6):
        model.box(station, 0.2, side * 7.8, 0.14, 0.56, 0.15, 'yellow')
    for station in range(-60, 61, 3):
        model.box(station, 0.15, side * 11.35, 2.75, 1.03, 0.26, 'green', True)
        model.box(station, 1.18, side * 11.35, 2.86, 0.13, 0.39, 'green')
        model.box(station + 1.42, 0.15, side * 11.35, 0.25, 1.25, 0.42, 'green', True)
    for station in range(-58, 60, 6):
        for angle in np.linspace(0, math.pi, 13)[:-1]:
            points = [(station, 0.170, side * 7.94)] + [
                (station + 2.92 * math.cos(theta), 0.170, side * (7.94 + 3.16 * math.sin(theta)))
                for theta in (angle, angle + math.pi / 12)
            ]
            model.mesh(points, [[0, 1, 2]], 'earth')


def deck_infill_and_abutments(model):
    """Seal lateral water chasms between GL04 carriageways and promenades with shared road asphalt,
    and seat solid shoreline abutment walls under both bridgeheads down to terrain."""
    surface = landmark_surface('lize_bridge')
    _, p_nhi, p_slo, p_shi = _deck_survey()
    stations = np.linspace(_SPAN_START, _SPAN_END, 42)

    for idx, (x0, x1) in enumerate(zip(stations, stations[1:])):
        x0, x1 = float(x0), float(x1)
        # 1. South carriageway-to-promenade shoulder strip (closes 1.2..3.2 m open water gap).
        zs0 = float(np.polyval(p_shi, x0)) - 0.04
        zs1 = float(np.polyval(p_shi, x1)) - 0.04
        z_outer = 7.75
        if zs0 < z_outer - 0.05 or zs1 < z_outer - 0.05:
            _add_prism(
                model, x0, x1,
                min(zs0, z_outer - 0.05), z_outer,
                min(zs1, z_outer - 0.05), z_outer,
                -0.005, -0.005, -0.005, -0.005,
                _BEAM_SOFFIT, _BEAM_SOFFIT, _BEAM_SOFFIT, _BEAM_SOFFIT,
                'road', 'granite',
                collide_top=True, collide_sides=False,
                cap_x0=(idx == 0), cap_x1=(idx == len(stations) - 2),
            )

        # 2. Central V-shaped gap between north and south carriageways (widens up to 1.53 m toward east).
        zn0, zsl0 = float(np.polyval(p_nhi, x0)), float(np.polyval(p_slo, x0))
        zn1, zsl1 = float(np.polyval(p_nhi, x1)), float(np.polyval(p_slo, x1))
        if zsl0 > zn0 + 0.02 or zsl1 > zn1 + 0.02:
            lo0, hi0 = min(zn0, zsl0) - 0.04, max(zn0, zsl0) + 0.04
            lo1, hi1 = min(zn1, zsl1) - 0.04, max(zn1, zsl1) + 0.04
            _add_prism(
                model, x0, x1, lo0, hi0, lo1, hi1,
                -0.005, -0.005, -0.005, -0.005,
                _BEAM_SOFFIT, _BEAM_SOFFIT, _BEAM_SOFFIT, _BEAM_SOFFIT,
                'road', 'granite',
                collide_top=True, collide_sides=False,
                cap_x0=(zn0 >= zsl0 - 0.02), cap_x1=(idx == len(stations) - 2),
            )

    # 3. West-bank south shoulder taper (-71.5..-61.5) meeting the road verge and bank seamlessly.
    west_steps = 4
    w_xs = np.linspace(-71.5, _SPAN_START, west_steps + 1)
    for k in range(west_steps):
        x0, x1 = float(w_xs[k]), float(w_xs[k + 1])
        t0, t1 = k / west_steps, (k + 1) / west_steps
        zs0 = float(np.polyval(p_shi, x0)) - 0.04
        zs1 = float(np.polyval(p_shi, x1)) - 0.04
        z_outer = 7.75

        def bank_y(station, z, t):
            dg = deck_grade(station)
            g = surface.ground(station, z)
            # Bridge road edge is ~3.37 m at -61.5 and ~3.51 m at -71.5; hold flush above sloping bank.
            road_target = (1.0 - t) * 3.48 + t * (deck_grade(_SPAN_START) - 0.005)
            top_abs = max(road_target, g + 0.04)
            bot_abs = min(top_abs - 0.16, g - 0.12)
            return top_abs - dg, bot_abs - dg

        yt0_lo, yb0_lo = bank_y(x0, zs0, t0)
        yt0_hi, yb0_hi = bank_y(x0, z_outer, t0)
        yt1_lo, yb1_lo = bank_y(x1, zs1, t1)
        yt1_hi, yb1_hi = bank_y(x1, z_outer, t1)
        _add_prism(
            model, x0, x1, zs0, z_outer, zs1, z_outer,
            yt0_lo, yt0_hi, yt1_lo, yt1_hi,
            yb0_lo, yb0_hi, yb1_lo, yb1_hi,
            'road', 'granite',
            collide_top=True, collide_sides=False,
            cap_x0=(k == 0), cap_x1=False,
        )

    # 4. Full-width solid shoreline abutment walls seated under both bridgeheads (x = -62.5..-59.5 and +59.5..+62.5).
    z_grid = np.linspace(-11.45, 11.45, 13)
    for x0, x1 in ((-62.5, -59.5), (59.5, 62.5)):
        dg0, dg1 = deck_grade(x0), deck_grade(x1)
        top_rel = -0.22
        for z0, z1 in zip(z_grid, z_grid[1:]):
            z0, z1 = float(z0), float(z1)
            b00 = min(top_rel - 0.25, surface.ground(x0, z0) - dg0 - 0.12)
            b01 = min(top_rel - 0.25, surface.ground(x0, z1) - dg0 - 0.12)
            b10 = min(top_rel - 0.25, surface.ground(x1, z0) - dg1 - 0.12)
            b11 = min(top_rel - 0.25, surface.ground(x1, z1) - dg1 - 0.12)
            _add_prism(
                model, x0, x1, z0, z1, z0, z1,
                top_rel, top_rel, top_rel, top_rel,
                b00, b01, b10, b11,
                'granite', 'granite',
                collide_top=False, collide_sides=False,
                cap_x0=True, cap_x1=True,
                emit_top=False,
            )


def bridge(model):
    for station in (-40, 40):
        for height in (12.8, 16.8):
            model.box(station, height, 0, 1.1, 0.85, 16.5, 'red')
    for side in (-1, 1):
        towers(model, side * 8.25)
        promenade(model, side)
        model.box(side * 60, 0.15, side * 8.55, 0.18, 4.8, 0.18, 'granite')
        model.box(side * 60, 4.35, side * 8.55, 0.44, 0.98, 0.34, 'tile')
        model.box(side * 60.0 + 0.23, 4.98, side * 8.55, 0.04, 0.21, 0.21, 'red')
    deck_infill_and_abutments(model)

    # IMG_1354 foreground left: low manicured shrub bed + compact palm inside left FOV edge
    model.ground_offset = lambda x, z: landmark_surface('lize_bridge').ground(x, z) - deck_grade(x) + 1.56
    model.box(69.5, -1.6, 12.6, 8.5, 1.25, 2.2, 'leaf')
    palm_base = np.array([69.2, -0.5, 12.8])
    model.beam(palm_base.tolist(), (palm_base + [0, 2.6, 0]).tolist(), 0.22, 'wood', 7)
    if model.detail:
        top = palm_base + [0, 2.6, 0]
        for ang in np.linspace(0, 2 * math.pi, 9, endpoint=False):
            rad = np.array([math.cos(ang), 0, math.sin(ang)])
            crs = np.array([-rad[2], 0, rad[0]]) * 0.42
            mid = top + rad * 1.25 + [0, 0.72, 0]
            model.mesh([top, mid + crs, mid + rad * 1.05 - [0, 0.55, 0], mid - crs], [[0, 1, 2], [0, 2, 3]], 'leaf')
    # Traffic camera mast-arm on left kerb aligned to ~36% frame width in IMG_1354
    model.beam([71.0, -1.5, 9.4], [71.0, 3.65, 9.4], 0.09, 'granite', 8)
    model.beam([71.0, 3.35, 9.4], [71.0, 3.35, 5.2], 0.06, 'granite', 6)


if __name__ == '__main__':
    generate(
        'lize_bridge',
        bridge,
        smooth=('red',),
        colors=dict(red='#d4733a', green='#bc5140', yellow='#d79547', earth='#a76358', granite='#828484', leaf='#3b5b35'),
        lift=deck_grade,
        cut_stations=(40.0,),
    )
