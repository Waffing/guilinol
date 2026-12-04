"""Bake the Guilin South residential road diversion into the native road and traffic layers."""

import gzip
import itertools
import json
import math
import struct
from collections import defaultdict
from pathlib import Path

import numpy as np
from common import load_osm, xz2ll
from features import points
from service_streets import rings
from shapely import LineString, Point, Polygon, box, make_valid, union_all
from shapely.affinity import translate
from station_roads import grade_traffic, half_width

REFERENCE = (
    Path(__file__).with_name("rail-sections") / "reference/17-guilinnan-road.json"
)


def write_gz(path, data):
    path.write_bytes(
        gzip.compress(
            json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode(),
            mtime=0,
        )
    )


def pave(world, manifest, old, new, neighbors, panel, profile):
    # Keep the pavement of every intersecting way where it crosses the former road.
    retained = union_all(
        [line.buffer(width, cap_style="flat") for line, width in neighbors]
    )
    remove = old.buffer(3.3).difference(retained)
    panel = panel.buffer(0.02, join_style="mitre")
    asphalt = new.buffer(3, cap_style="flat").union(panel)
    shoulder = new.buffer(3.5, cap_style="flat").difference(asphalt.union(retained))
    bounds = old.union(new).envelope.buffer(24)
    for tile in manifest["chunks"]:
        x, z = tile["x"], tile["z"]
        cell = box(x, z, x + 256, z + 256)
        if not cell.intersects(bounds):
            continue
        path = world / tile["file"]
        raw = gzip.decompress(path.read_bytes())
        nv, ni, size = struct.unpack_from("<3I", raw, 4)
        start = 16924 + 9 * nv + 4 * ni
        collision = json.loads(raw[start : start + size])
        street = collision[1]
        lower = street[11] if len(street) > 11 else None
        paths = street[0]
        boundary = lower[0] if lower else len(paths)
        rebuilt = []
        starts = []
        existing = []
        for kind, *loops in paths[:boundary]:
            starts.append(len(rebuilt))
            area = make_valid(
                Polygon(
                    np.asarray(loops[0]) / 100 + [x, z],
                    [np.asarray(p) / 100 + [x, z] for p in loops[1:]],
                )
            )
            mask = (
                remove.union(shoulder).union(panel)
                if kind == 0
                else asphalt.union(shoulder).difference(retained).union(panel)
            )
            clipped = area.difference(mask) if area.intersects(mask) else area
            if kind == 0:
                existing.append(clipped)
            if area.area - clipped.area > 0.00001:
                rebuilt.extend(rings(kind, translate(clipped, -x, -z)))
            else:
                rebuilt.append([kind, *loops])
        starts.append(len(rebuilt))
        # A single triangulated level-crossing panel covers both roads and the
        # intervening gap. Split it once at each rail grade change.
        if panel.intersects(cell):
            triangles = []
            origin = np.asarray(profile["origin"])
            u = np.asarray(profile["direction"])
            normal = np.array([-u[1], u[0]]) * 60
            for (s0, h0), (s1, h1) in zip(profile["heights"], profile["heights"][1:]):
                a, b = origin + u * s0, origin + u * s1
                part = panel.intersection(cell).intersection(
                    Polygon([a - normal, b - normal, b + normal, a + normal])
                )
                if part.area < 1e-8:
                    continue
                coords = list(part.exterior.coords)[:-1]
                vertices = [
                    [
                        px - x,
                        h0 + (h1 - h0) * ((np.array([px, pz]) - a) @ u) / (s1 - s0),
                        pz - z,
                    ]
                    for px, pz in coords
                ]
                for i in range(1, len(vertices) - 1):
                    triangles.extend([vertices[0], vertices[i], vertices[i + 1]])
            tile.setdefault("stationPaving", {})["crossingPanel"] = triangles
        for kind, addition in (
            (0, asphalt.difference(panel.union(union_all(existing)))),
            (1, shoulder),
        ):
            local = translate(addition.intersection(cell), -x, -z)
            if local.is_empty:
                continue
            # Small faces follow the ground even when the road runs across an entire tile.
            for u in range(0, 256, 16):
                for v in range(0, 256, 16):
                    slab = box(u, v, u + 16, v + 16)
                    if local.intersects(slab):
                        rebuilt.extend(rings(kind, local.intersection(slab)))
        remapped = []
        for ref in tile.get("roadbeds", []):
            i = ref if ref >= 0 else -ref - 1
            indices = (
                range(starts[i], starts[i + 1])
                if i < boundary
                else [len(rebuilt) + i - boundary]
            )
            remapped.extend(j if ref >= 0 else -j - 1 for j in indices)
        if "roadbeds" in tile:
            tile["roadbeds"] = remapped
        if len(street) > 12 and street[12]:
            for j in (0, 1):
                i = street[12][j]
                street[12][j] = (
                    starts[i] if i <= boundary else len(rebuilt) + i - boundary
                )
        street[0] = rebuilt + paths[boundary:]
        if lower:
            lower[0] = len(rebuilt)
        data = json.dumps(collision, separators=(",", ":")).encode()
        if data != raw[start : start + size]:
            path.write_bytes(
                gzip.compress(
                    raw[:12]
                    + struct.pack("<I", len(data))
                    + raw[16:start]
                    + data
                    + raw[start + size :],
                    mtime=0,
                )
            )
            tile["bytes"] = path.stat().st_size
        if panel.buffer(16).intersects(cell):
            local_profile = dict(
                profile, origin=(np.asarray(profile["origin"]) - [x, z]).tolist()
            )
            tile.setdefault("stationPaving", {}).setdefault(
                "crossingProfiles", []
            ).append(local_profile)


def traffic(world, manifest, ways, design, nearby_edges):
    path = world / "roads/graph.json.gz"
    graph = json.loads(gzip.decompress(path.read_bytes()))
    nodes = {n["id"]: n for n in graph["nodes"]}
    lanes = defaultdict(list)
    for lane in graph["lanes"]:
        lanes[lane["from"], lane["to"]].append(lane)
    last = max(l["id"] for l in graph["lanes"])
    affected = set()
    owners = list(nearby_edges)

    def split_edge(way, old_a, old_b, chain, residential=False):
        nonlocal last
        for start, end, seq in [(old_a, old_b, chain), (old_b, old_a, chain[::-1])]:
            for lane in lanes[start, end]:
                model = lane.copy()
                for i, (a, b) in enumerate(itertools.pairwise(seq)):
                    if i:
                        last += 1
                        target = dict(model, id=last)
                        graph["lanes"].append(target)
                    else:
                        target = lane
                    target.update({"from": a, "to": b, "way": way["id"]})
                    if residential:
                        target.update(width=3, offset=1.5)
                    affected.add(target["id"])
        owners.append(dict(way, nodes=chain))

    coords = {n: (x, z) for n, x, z in design["chain"]}
    road = ways[design["way"]]
    for index, junction in enumerate(design["junctions"]):
        way = ways[junction["way"]]
        ns = way["nodes"]
        xy = points(way)
        axis = LineString(xy)
        node = junction["node"]
        former = -17100000 - index
        nodes[former] = dict(nodes[node], id=former)
        changed = ns.index(node)
        # The junction may move past a railway crossing. Preserve every original vertex
        # on the through road and split the receiving edge at the approved chainage.
        new_k = junction["newK"]
        lengths = np.r_[0, np.cumsum(np.linalg.norm(np.diff(xy, axis=0), axis=1))]
        pos = int(np.searchsorted(lengths, new_k) - 1)
        for i in sorted({changed - 1, changed, pos}):
            if not 0 <= i < len(ns) - 1:
                continue
            a, b = ns[i : i + 2]
            seq = [former if a == node else a]
            if i == pos:
                seq.append(node)
            seq.append(former if b == node else b)
            split_edge(way, a, b, seq)
        if abs(axis.project(Point(coords[node])) - new_k) > 0.002:
            raise ValueError("Receiving road geometry changed")
    chain = list(coords)
    for n, (x, z) in coords.items():
        if n not in nodes:
            nodes[n] = {"id": n, "y": nodes[road["nodes"][0]]["y"]}
        nodes[n].update(x=round(x, 4), z=round(z, 4))
    for a, b in zip(road["nodes"], road["nodes"][1:]):
        split_edge(road, a, b, chain[chain.index(a) : chain.index(b) + 1], True)
    # Only the service-road edges touching the shared crossing need new heights.
    service = ways[design["service"]]
    for a, b in itertools.pairwise(service["nodes"]):
        if design["existingCrossing"] in (a, b):
            owners.append(dict(service, nodes=[a, b]))
    # Sample the full vehicle footprint on the short service-road bend. A
    # 0.92 m lane offset keeps opposing car bodies apart and wheels on pavement.
    bend = [9718586812, 9718586813]
    owners.append(dict(service, nodes=bend, maxTrafficOffset=0.92))
    # Both approaches use the same crossing apron at the shared junction.
    for wid in (1112703456, 1112703457):
        way = ways[wid]
        for a, b in itertools.pairwise(way["nodes"]):
            if 10180689501 in (a, b):
                owners.append(dict(way, nodes=[a, b]))
    graph["nodes"] = list(nodes.values())
    write_gz(path, graph)
    # Reassign the changed lanes to the same 260 m streaming halo as traffic.bake.
    cells = defaultdict(list)
    for lane in graph["lanes"]:
        if lane["id"] not in affected:
            continue
        xy = [(nodes[lane["from"]][k] + nodes[lane["to"]][k]) / 2 for k in ("x", "z")]
        for i in range(
            math.floor((xy[0] - 260) / 512), math.floor((xy[0] + 260) / 512) + 1
        ):
            for j in range(
                math.floor((xy[1] - 260) / 512), math.floor((xy[1] + 260) / 512) + 1
            ):
                cells[f"{i}_{j}"].append(lane)
    for p in path.parent.glob("*_*.json.gz"):
        cell = json.loads(gzip.decompress(p.read_bytes()))
        kept = [l for l in cell["lanes"] if l["id"] not in affected]
        added = cells.pop(p.name.removesuffix(".json.gz"), [])
        if len(kept) == len(cell["lanes"]) and not added:
            continue
        cell["lanes"] = sorted(kept + added, key=lambda l: l["id"])
        refs = {n for lane in cell["lanes"] for n in (lane["from"], lane["to"])}
        refs.update(n for walk in cell["walks"] for n in walk[:2])
        cell["nodes"] = [nodes[n] for n in sorted(refs)]
        write_gz(p, cell)
    if cells:
        raise ValueError("Diversion extended beyond the published traffic cells")
    grade_traffic(world, manifest, owners)
    manifest["guilinnanRoad"]["trafficWays"] = sorted({way["id"] for way in owners})


def bake(world, manifest):
    if "guilinnanRoad" in manifest:
        return
    from check_dingjiang_rail_clearance import encoded_track

    design = json.loads(REFERENCE.read_bytes())
    ways = {w["id"]: w for w in load_osm() if w["type"] == "way"}
    old = LineString(points(ways[design["way"]]))
    new = LineString([p[1:] for p in design["chain"]])
    service = LineString(points(ways[design["service"]]))
    rail = LineString(points(ways[design["rail"]]))
    a, b = new.intersection(rail), service.intersection(rail)
    if a.geom_type != "Point" or a.distance(b) > 50:
        raise ValueError("Crossing geometry changed")
    neighbors = [
        (axis, half_width(w))
        for w in ways.values()
        if w["id"] != design["way"]
        and w.get("tags", {}).get("highway")
        and len(w.get("geometry", [])) >= 2
        and (axis := LineString(points(w))).distance(old) < 20
    ]
    rail_band = rail.buffer(4, cap_style="flat")
    footprints = [
        p.intersection(rail_band).intersection(a.buffer(18))
        for p in (new.buffer(3.5), service.buffer(2.5))
    ]
    panel = union_all(footprints).convex_hull
    origin = np.array(a.coords[0])
    direction = np.subtract(b.coords[0], origin) / a.distance(b)

    def height(p):
        t = next(
            t
            for t in manifest["chunks"]
            if (t["x"], t["z"]) == (p.x // 256 * 256, p.y // 256 * 256)
        )
        return encoded_track(world, t, p, rail)[0]

    from check_rail_stack import track_pieces

    # The rail changes grade on both sides of the two crossings. Follow its
    # encoded vertices through the approaches, with explicit pins at each road.
    window = a.buffer(42)
    levels = {}
    for chord, y0, y1, _ in track_pieces(world, manifest, rail, window):
        for xy, y in zip(chord.coords, (y0, y1)):
            along = float((np.asarray(xy) - origin) @ direction)
            levels[round(along, 5)] = y
    for at, p in ((0, a), (a.distance(b), b)):
        levels = {s: y for s, y in levels.items() if abs(s - at) > 0.02}
        levels[at] = height(p)
    profile = {
        "origin": origin.tolist(),
        "direction": direction.tolist(),
        "halfWidth": 4.15,
        "blend": 5,
        "heights": sorted(levels.items()),
    }
    pave(world, manifest, old, new, neighbors, panel, profile)
    lat, lon = xz2ll(a.x, a.y)
    manifest["guilinnanRoad"] = {
        "way": design["way"],
        "chain": design["chain"],
        "service": design["service"],
        "rail": design["rail"],
        "newCrossing": design["newCrossing"],
        "existingCrossing": design["existingCrossing"],
        "lat": lat,
        "lon": lon,
        "panel": list(panel.exterior.coords),
    }
    from guilinnan_envelope import fit

    nearby_edges = fit(world, manifest, ways, design)
    traffic(world, manifest, ways, design, nearby_edges)
    parking = world / "roads/parking"
    index_path = parking / "index.json"
    if index_path.is_file():
        index = json.loads(index_path.read_bytes())
        for name in list(index):
            col, row = map(int, name.split("_"))
            if not old.buffer(4).intersects(
                box(col * 256, row * 256, (col + 1) * 256, (row + 1) * 256)
            ):
                continue
            path = parking / (name + ".json.gz")
            stalls = json.loads(gzip.decompress(path.read_bytes()))
            keep = []
            for stall in stalls:
                point = Point(stall[0], stall[2])
                station = old.project(point)
                dx, dz = np.subtract(
                    old.interpolate(min(old.length, station + 0.1)).coords[0],
                    old.interpolate(max(0, station - 0.1)).coords[0],
                )
                if (
                    stall[5] == "residential"
                    and old.distance(point) < 3.4
                    and abs(math.cos(math.atan2(dx, dz) - stall[3])) > 0.97
                ):
                    continue
                keep.append(stall)
            if len(keep) != len(stalls):
                write_gz(path, keep)
                index[name] = len(keep)
        index_path.write_text(json.dumps(index, separators=(",", ":")))
