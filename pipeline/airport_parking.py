"""Bays and parked cars in the mapped Liangjiang car parks (IDOK-711).

OSM gives the outline of every car park and its aisles but not the bays. They are set out square to the
mapped aisles, inside the mapped outline, clear of every mapped road, path and building.
"""
from collections import defaultdict
import math
import random

from shapely import STRtree
from shapely.geometry import LineString, Point, Polygon
from shapely.ops import unary_union

from airport_pavement import pavement_sources
from features import area, points

WIDTH, DEPTH = 2.5, 5.3
AISLE = 3.0           # aisle centreline to the mouth of a bay
CELL_LIMIT = 80       # cars per 256 m cell; the browser sizes its car batch from the fullest cell of the world
TERMINALS = (334128971, 631243397)


def bays(elements):
    """Rows of adjoining bays. A bay is (mouth midpoint, unit vector into the bay, unit vector along the aisle)."""
    field, _ = pavement_sources(elements)
    if field is None:
        return []
    lots, aisles, blocked = [], [], []
    for row in elements:
        tags = row.get('tags', {})
        if row['type'] != 'node' and tags.get('amenity') == 'parking':
            lot = area(row)
            if not lot.is_empty and field.intersects(lot):
                lots.append(lot)
    inside = unary_union(lots).buffer(-.3)
    for row in elements:
        tags = row.get('tags', {})
        if row['type'] != 'way':
            continue
        if tags.get('building'):
            shape = area(row)
            if inside.intersects(shape):
                blocked.append(shape.buffer(1))
        elif tags.get('highway'):
            coords = points(row)
            if len(coords) < 2 or not inside.intersects(LineString(coords)):
                continue
            line = LineString(coords)
            if tags.get('service') == 'parking_aisle':
                aisles.append((row['id'], line))
                blocked.append(line.buffer(AISLE-.05, cap_style='flat'))
            else:
                blocked.append(line.buffer({'service': 3.5, 'footway': 1.5, 'pedestrian': 2.5}.get(tags['highway'], 7)))
    obstacles = STRtree(blocked)
    taken, runs = [], []
    occupied = defaultdict(list)
    # Longest first: the long parallel aisles set the pattern, short links between them fill what is left.
    for _, line in sorted(aisles, key=lambda pair: (-round(pair[1].length, 2), pair[0])):
        for head, tail in zip(line.coords, line.coords[1:]):
            length = math.dist(head, tail)
            if length < WIDTH:
                continue
            ux, uz = (tail[0]-head[0])/length, (tail[1]-head[1])/length
            count = int(length//WIDTH)
            first = (length-count*WIDTH)/2+WIDTH/2
            for side in (-1, 1):
                nx, nz = -uz*side, ux*side
                run = []
                for index in range(count):
                    along = first+index*WIDTH
                    x, z = head[0]+ux*along+nx*AISLE, head[1]+uz*along+nz*AISLE
                    half = WIDTH/2-.01
                    shape = Polygon([(x+ux*u+nx*v, z+uz*u+nz*v) for u, v in
                                     [(-half, 0), (half, 0), (half, DEPTH), (-half, DEPTH)]])
                    cell = (round(x/12), round(z/12))  # overlapping bays have mouths under 12 m apart
                    near = (taken[key] for i in (-1, 0, 1) for j in (-1, 0, 1) for key in occupied[cell[0]+i, cell[1]+j])
                    if (inside.covers(shape) and not obstacles.query(shape, predicate='intersects').size
                            and not any(shape.intersection(other).area > .02 for other in near)):
                        occupied[cell].append(len(taken))
                        taken.append(shape)
                        run.append(((x, z), (nx, nz), (ux, uz)))
                    elif run:
                        runs.append(run)
                        run = []
                if run:
                    runs.append(run)
    return [run for run in runs if len(run) >= 3]


def bay_lines(elements):
    """Painted lines: one between every two bays, one at each end of a row and one along the back."""
    for run in bays(elements):
        (x, z), (nx, nz), (ux, uz) = run[0]
        start = (x-ux*WIDTH/2, z-uz*WIDTH/2)
        for index in range(len(run)+1):
            px, pz = start[0]+ux*WIDTH*index, start[1]+uz*WIDTH*index
            yield LineString([(px, pz), (px+nx*DEPTH, pz+nz*DEPTH)])
        yield LineString([(start[0]+nx*DEPTH, start[1]+nz*DEPTH),
                          (start[0]+nx*DEPTH+ux*WIDTH*len(run), start[1]+nz*DEPTH+uz*WIDTH*len(run))])


def parked_cars(elements, height, cells):
    """Rows for `roads/parking`, at most CELL_LIMIT per cell with the kerbside cars already in `cells`.

    The bays nearest the terminals fill first, as they do in use, with gaps left between the cars.
    """
    terminals = unary_union([area(row) for row in elements if row['type'] == 'way' and row['id'] in TERMINALS])
    choices = defaultdict(list)
    for run in bays(elements):
        for (x, z), (nx, nz), _ in run:
            x, z = round(x+nx*DEPTH/2, 1), round(z+nz*DEPTH/2, 1)
            rng = random.Random(f'airport/{x}/{z}')
            rank = terminals.distance(Point(x, z))*rng.uniform(.75, 1.5)
            choices[f'{math.floor(x/256)}_{math.floor(z/256)}'].append((rank, x, z, math.atan2(nx, nz), rng))
    added = defaultdict(list)
    for key, options in sorted(choices.items()):
        room = min(max(0, CELL_LIMIT-len(cells.get(key, ()))), round(len(options)*.6))
        for _, x, z, yaw, rng in sorted(options, key=lambda option: option[:4])[:room]:
            if rng.random() < .3:  # some drivers reverse in
                yaw += math.pi if yaw <= 0 else -math.pi
            added[key].append([x, round(height(x, z, None), 1), z, round(yaw, 3), rng.randrange(65536), 'service'])
    return added
