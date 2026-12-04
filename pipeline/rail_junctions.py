"""Compare the baked railheads of distinct OSM ways at shared nodes."""

from collections import defaultdict
from itertools import combinations

from shapely import LineString, Point, STRtree

from features import points
from play_region import PlayRegion


def shared_node_audit(pieces, coords, heights, ways):
    region = PlayRegion().geometry
    memberships = defaultdict(dict)
    by_way = defaultdict(list)
    for i, j, _, _, wid in pieces:
        by_way[wid].append((i, j))
    for wid in by_way:
        for node, coord in zip(ways[wid]["nodes"], points(ways[wid]), strict=True):
            memberships[node][wid] = Point(coord)

    queries = defaultdict(list)
    junctions = {node: members for node, members in memberships.items()
                 if len(members) > 1 and region.covers(next(iter(members.values())))}
    for node, members in junctions.items():
        for wid, point in members.items():
            queries[wid].append((node, point))
    readings = defaultdict(dict)
    for wid, nodes in queries.items():
        indices = by_way[wid]
        segments = [LineString((coords[i], coords[j])) for i, j in indices]
        tree = STRtree(segments)
        for node, point in nodes:
            levels = []
            # GL04 can omit tile-edge slivers shorter than 5 mm.
            for k in tree.query(point, predicate="dwithin", distance=.005):
                i, j = indices[k]
                t = segments[k].project(point, normalized=True)
                levels.append(float(heights[i] + t * (heights[j] - heights[i])))
            if levels:
                readings[node][wid] = levels
    failures = []
    count = 0
    incomplete = []
    for node, members in junctions.items():
        if members.keys() != readings[node].keys():
            incomplete.append(dict(node=node, missingWays=sorted(members.keys() - readings[node].keys())))
    for node, members in readings.items():
        for a, b in combinations(sorted(members), 2):
            count += 1
            first, second = max(((x, y) for x in members[a] for y in members[b]),
                                key=lambda pair: abs(pair[0] - pair[1]))
            difference = abs(first - second)
            if difference > .05 + 1e-8:
                point = memberships[node][a]
                failures.append(dict(node=node, ways=[a, b], x=point.x, z=point.y,
                                     heightsM=[first, second], differenceM=difference))
    return dict(comparedPairs=count, over5cm=len(failures), failures=failures,
                unrepresentedNodes=incomplete)


def turnout_head_gaps(turnout, pieces, coords, height, ways, head_offset):
    """Measure the actual steel intersections near the frog, beyond the shared axis node."""
    first, second = turnout["ways"]
    node = turnout["node"]
    for wid in (first, second):
        if node not in ways[wid]["nodes"]:
            raise ValueError(f"Turnout {node} is missing from {wid}")
    center = Point(points(ways[first])[ways[first]["nodes"].index(node)])
    sides = {first: [], second: []}
    for i, j, _, _, wid in pieces:
        if wid not in sides:
            continue
        axis = LineString([coords[i], coords[j]])
        if axis.distance(center) <= turnout["radiusM"] + head_offset and axis.length > .005:
            for offset in (-head_offset, head_offset):
                sides[wid].append((axis.offset_curve(offset), axis, i, j))
    gaps = []
    for a, axis_a, i, j in sides[first]:
        for b, axis_b, u, v in sides[second]:
            hit = a.intersection(b)
            if hit.is_empty or hit.geom_type != "Point" or hit.distance(center) > turnout["radiusM"]:
                continue
            ha = height[i] + axis_a.project(hit, normalized=True) * (height[j] - height[i])
            hb = height[u] + axis_b.project(hit, normalized=True) * (height[v] - height[u])
            gaps.append(float(abs(ha - hb)))
    if not gaps:
        raise ValueError(f"No railhead intersections at turnout {node}")
    return gaps
