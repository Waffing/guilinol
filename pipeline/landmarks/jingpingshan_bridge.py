"""Four parallel box girders and a vertically eased deck on the mapped carriageways."""

import sys
from pathlib import Path

import numpy as np
import trimesh

from river_girder import add_level
from world_surface import Surface

CENTER = np.array([804.0, 4677.0])
AXIS = np.array([206.3, -181.4])
AXIS /= np.linalg.norm(AXIS)
NORMAL = AXIS[::-1] * [-1, 1]
# Surveyed nodes in west-to-east order, including the first junction on each bank.
LINES = (
    [
        (540.19, 4899.84),
        (635.4, 4818.5),
        (698.12, 4764.94),
        (904.3, 4583.4),
        (992.0, 4505.9),
    ],
    [(352.93, 5074.75), (702.9, 4770.2), (909.2, 4588.8), (996.8, 4512.5)],
)
START, END = -338.0, 250.0


def incline(station, start, end, transition):
    """Integral of a trapezoidal slope, with parabolic vertical curves at both ends."""
    t = np.clip(station - start, 0, end - start)
    length = end - start
    if t < transition:
        distance = t * t / (2 * transition)
    elif t > length - transition:
        distance = length - transition - (length - t) ** 2 / (2 * transition)
    else:
        distance = t - transition / 2
    return distance / (length - transition)


def grade(s):
    return 149.2 + 7.7 * incline(s, START, -119, 16) - 8.7 * incline(s, 17, END, 12)


def pavement_grade(s):
    # GL04's rendered road surface includes a roadbed and a paving offset.
    # The traffic graph stores the underlying level. Match the visible paving
    # at each join, fading its offset with zero end derivatives over 24 m.
    distance = min(s - START, END - s)
    t = np.clip(1 - distance / 24, 0, 1)
    lip = 0.165 if s < 0 else 0.130
    return grade(s) + lip * t * t * (3 - 2 * t)


def axis_offset(s, line):
    local = np.asarray(line) - CENTER
    return np.interp(s, local @ AXIS, local @ NORMAL)


def width(s):
    return np.interp(
        s, [START, -175, -151, -127, 110, 210, END], [8.5, 8.5, 8, 21.4, 21.4, 8.5, 8.5]
    )


def build(target):
    surface = Surface()
    base = surface.sample(*CENTER)[0]
    scene = trimesh.Scene()
    stations = np.unique(
        np.r_[
            np.arange(START, END, 4),
            END,
            -215,
            -115,
            5,
            105,
            110,
            125,
            [
                s
                for line in LINES
                for s in (np.asarray(line) - CENTER) @ AXIS
                if START < s < END
            ],
        ]
    )
    for level in range(3):
        parts, collision = {}, []
        for side, line in zip((-1, 1), LINES):

            def point(s, d, h):
                xy = AXIS * s + NORMAL * (axis_offset(s, line) + side * d)
                return [xy[0], pavement_grade(s) - base + h, xy[1]]

            def prism(key, lower, upper, physical=()):
                points = np.asarray([*lower, *upper])
                for i, ring in enumerate(
                    (
                        (0, 1, 2, 3),
                        (7, 6, 5, 4),
                        (0, 4, 5, 1),
                        (1, 5, 6, 2),
                        (2, 6, 7, 3),
                        (3, 7, 4, 0),
                    )
                ):
                    for face in ((0, 1, 2), (0, 2, 3)):
                        triangle = points[[ring[j] for j in face]]
                        if key:
                            parts.setdefault(key, []).append(triangle)
                        if level == 0 and i in physical:
                            collision.append(triangle)

            def strip(key, a, b, inner, outer, lo, hi, physical=()):
                corners = [(a, inner(a)), (b, inner(b)), (b, outer(b)), (a, outer(a))]
                if side < 0:
                    corners.reverse()
                prism(
                    key,
                    [point(s, d, lo(s)) for s, d in corners],
                    [point(s, d, hi(s)) for s, d in corners],
                    physical,
                )

            def const(v):
                return lambda s: v

            def median(s):
                return -abs(axis_offset(s, LINES[0]) - axis_offset(s, LINES[1])) / 2

            def depth(s):
                if -215 <= s <= 105:
                    distance = min(abs(s + 115), abs(s - 5))
                    return 3.2 + 3.3 * max(0, 1 - distance / 60) ** 2
                return np.interp(
                    s,
                    [START, -220, -215, 105, 110, 125, 135, END],
                    [0.16, 1.812, 3.2, 3.2, 0.55, 0.55, 1.812, 0.16],
                )

            for a, b in zip(stations[:-1], stations[1:]):
                path = lambda s: width(s) - 2.5
                strip("shoulder", a, b, median, path, const(-0.12), const(0), (1,))
                strip("sidewalk", a, b, path, width, const(-0.15), const(0.075), (1,))
                # Box webs are inset from the cantilever tips; the bottom faces
                # also feed the boat clearance probe.
                for fraction in (0.25, 0.75):
                    center = lambda s: median(s) + (width(s) - median(s)) * fraction
                    half = lambda s: (width(s) - median(s)) * 0.17
                    strip(
                        "concrete",
                        a,
                        b,
                        lambda s: center(s) - half(s),
                        lambda s: center(s) + half(s),
                        lambda s: -depth(s),
                        const(-0.12),
                        (0, 2, 4),
                    )
                strip(
                    "concrete", a, b, median, width, const(-0.18), const(-0.125), (0,)
                )
                if START + 6 < a and b < END - 6:
                    rail = lambda s: width(s) - 0.18
                    strip("rail", a, b, rail, width, const(0.07), const(0.72), range(6))
                    strip(
                        "rail_lit", a, b, rail, width, const(1.1), const(1.20), range(6)
                    )
                    if level < 2:
                        strip(
                            "rail",
                            a,
                            min(b, a + 0.16),
                            rail,
                            width,
                            const(0.70),
                            const(1.12),
                            range(6),
                        )
                    if level == 0:
                        strip(
                            "rail",
                            a,
                            b,
                            rail,
                            width,
                            const(0.88),
                            const(0.94),
                            range(6),
                        )
            for a in np.arange(-136, 136, 10):
                for d in (-1.5, 1.5):
                    strip(
                        "rail",
                        a,
                        a + 4,
                        const(d - 0.065),
                        const(d + 0.065),
                        const(0.009),
                        const(0.014),
                    )
            for s in (-215, -115, 5, 105):
                if s == -215:
                    # A transverse cap carries all four boxes over the old approach.
                    # Its columns land in the verges between the mapped pavements.
                    lateral = -14 if side < 0 else 11
                    centers = [side * (lateral - axis_offset(s, line))]
                    half_width = 0.65
                    strip(
                        "concrete",
                        s - 1.2,
                        s + 1.2,
                        median,
                        width,
                        const(-3.4),
                        const(-2.95),
                        (0,),
                    )
                else:
                    centers = [
                        median(s) + (width(s) - median(s)) * f for f in (0.25, 0.75)
                    ]
                    half_width = 1.8
                for d in centers:
                    corners = [
                        (s - 1.2, d - half_width),
                        (s + 1.2, d - half_width),
                        (s + 1.2, d + half_width),
                        (s - 1.2, d + half_width),
                    ]
                    if side < 0:
                        corners.reverse()
                    foot = [point(k, offset, 0) for k, offset in corners]
                    for vertex in foot:
                        x, z = np.array(vertex)[::2] + CENTER
                        vertex[1] = surface.sample(x, z)[0] - base - 0.12
                    prism(
                        "concrete",
                        foot,
                        [point(k, offset, -depth(k)) for k, offset in corners],
                        range(6),
                    )
        add_level(scene, level, parts, collision)
    scene.export(Path(target) / "jingpingshan_bridge.glb")


if __name__ == "__main__":
    build(sys.argv[1])
