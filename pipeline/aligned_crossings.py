"""Move zebras the frozen tiles baked off their OSM crossing (IDOK-681, moved from web/src/aligned-crossings.ts).

Fix step for pipeline/fixes/aligned-crossings.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only aligned-crossings

Fix params: `direction` unit tangent of the road through the crossings,
`halfOpening` half width (m) of the gap cut into the verge and its fence.
Place params (world metres): `tile` chunk corner; `median` the opening the
tile already has in the central fence (read by the client's road markings,
not by this step); `verge` crossing centre on
the verge; `baked` centroid of the misplaced bars; `node` OSM crossing node they
belong on; `stop` baked stop line; `keepStop` move the stop line along (true) or
drop it (false).

On the tile named in `tiles`: crossing bars (path kind 2) near `baked` move
along the road onto `node`; the verge ring (kind 4) across `verge` is split
into two halves (one keeps the original slot, the other is appended so road
bed indices stay valid); hedge and fence decor (kinds 5, 6) across the gap is
cut. A second run finds no bars at `baked` and no verge across the gap, so it
changes nothing.
"""
import math
from pathlib import Path

import tile_json
from verge_notches import _round


def align(paths, decor, tile, p, direction, half_opening):
    dx, dz = direction

    def along(q, at):
        return (q[0]-at[0])*dx + (q[1]-at[1])*dz

    def across(q, at):
        return (q[1]-at[1])*dx - (q[0]-at[0])*dz

    def half(ring, at, sign):
        def depth(q):
            return sign*along([q[0]/100, q[1]/100], at) - half_opening
        out = []
        for i, a in enumerate(ring):
            b = ring[(i+1) % len(ring)]
            da, db = depth(a), depth(b)
            if da >= 0:
                out.append(a)
            if (da >= 0) != (db >= 0):
                t = da/(da-db)
                out.append([_round(a[0]+(b[0]-a[0])*t), _round(a[1]+(b[1]-a[1])*t)])
        return out

    def centroid(ring):
        x = z = 0
        for q in ring:
            x += q[0]
            z += q[1]
        return [x/len(ring)/100, z/len(ring)/100]

    def in_band(ring, at):
        lo, hi, near = math.inf, -math.inf, math.inf
        for i, a in enumerate(ring):
            b = ring[(i+1) % len(ring)]
            for k in range(17):
                q = [(a[0]+(b[0]-a[0])*k/16)/100, (a[1]+(b[1]-a[1])*k/16)/100]
                s = along(q, at)
                lo, hi = min(lo, s), max(hi, s)
                if abs(s) < 8:
                    near = min(near, abs(across(q, at)))
        return lo < -half_opening and hi > half_opening and near < 2

    def local(q):
        return [q[0]-tile[0], q[1]-tile[1]]
    baked, stop, verge = local(p['baked']), local(p['stop']), local(p['verge'])
    shift = along(p['node'], p['baked'])
    move = [_round(dx*shift*100), _round(dz*shift*100)]

    def moved(path):
        return [path[0], *[[[x+move[0], z+move[1]] for x, z in ring] for ring in path[1:]]]
    extra, out, changed = [], [], False
    for path in paths:
        ring = path[1] if len(path) > 1 else None
        if path[0] == 2 and ring:
            at = centroid(ring)
            if abs(along(at, baked)) < .6 and abs(across(at, baked)) < 4.5:
                out.append(moved(path))
                changed = True
                continue
            if math.hypot(at[0]-stop[0], at[1]-stop[1]) < .6:
                if p['keepStop']:
                    out.append(moved(path))
                changed = True
                continue
        if path[0] == 4 and ring and len(path) == 2 and in_band(ring, verge):
            west, east = half(ring, verge, -1), half(ring, verge, 1)
            if len(west) > 2 and len(east) > 2:
                extra.append([4, west])
                out.append([4, east])
                changed = True
                continue
        out.append(path)
    out.extend(extra)
    if decor is not None:
        cut = []
        for item in decor:
            if item[0] not in (5, 6):
                cut.append(item)
                continue
            at = [item[1]/10, item[2]/10]
            s, h = along(at, verge), item[4]/20
            if abs(across(at, verge)) > 2 or s-h >= half_opening or s+h <= -half_opening:
                cut.append(item)
                continue
            changed = True
            for a, b in ((s-h, min(s+h, -half_opening)), (max(s-h, half_opening), s+h)):
                if b-a < .25:
                    continue
                mid = (a+b)/2 - s
                cut.append([item[0], _round((at[0]+dx*mid)*10), _round((at[1]+dz*mid)*10), item[3],
                            _round((b-a)*10), *item[5:]])
        decor = cut
    return out, decor, changed


def apply(world, fix):
    """Fix step for fixes/aligned-crossings.json (see pipeline/fixes.py)."""
    world = Path(world)
    direction, half_opening = fix['params']['direction'], fix['params']['halfOpening']
    done = 0
    for place in fix['places']:
        for name in place['tiles']:
            path = world/f'{name}.glc'
            data, start, size, collision = tile_json.read(path)
            streets = collision[1]
            decor = streets[9] if len(streets) > 9 else None
            paths, decor, changed = align(streets[0], decor, place['params']['tile'], place['params'],
                                          direction, half_opening)
            if not changed:
                continue
            streets[0] = paths
            if decor is not None:
                streets[9] = decor
            tile_json.write(path, data, start, size, collision)
            done += 1
    return f'{done} crossings aligned'
