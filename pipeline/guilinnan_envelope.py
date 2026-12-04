"""Fit native street edges, parallel carriageways and divider openings to surveyed rail chords."""

import gzip
import itertools
import json
import math
import struct
from collections import defaultdict
from pathlib import Path

import numpy as np
from common import ll2xz, load_osm
from features import points
from section_track_strips import section_strips
from shapely import LineString, Point, STRtree, box, union_all


def open_dividers(path, strip):
    raw = gzip.decompress(path.read_bytes())
    count, indices, size = struct.unpack_from("<3I", raw, 4)
    offset = 16924 + 9 * count + 4 * indices
    collision = json.loads(raw[offset : offset + size])
    streets = collision[1]
    if len(streets) <= 9:
        return
    rebuilt = []
    for row in streets[9]:
        kind, x, z, heading, span, *extras = row
        if kind not in (1, 2, 5, 6, 7, 8, 12):
            rebuilt.append(row)
            continue
        center = np.array([x, z]) / 10
        v = np.array([math.cos(heading / 100), math.sin(heading / 100)]) * span / 20
        exact = kind in (1, 2, 7, 12) and len(extras) >= 4
        ends = (
            np.array(extras[:4]).reshape(2, 2) / 100
            if exact
            else [center - v, center + v]
        )
        line = LineString(ends)
        if not line.intersects(strip):
            rebuilt.append(row)
            continue
        keep = line.difference(strip)
        for segment in getattr(keep, "geoms", [keep]):
            if segment.length < 0.3:
                continue
            mid = segment.interpolate(0.5, normalized=True)
            item = [
                kind,
                round(mid.x * 10),
                round(mid.y * 10),
                heading,
                round(segment.length * 10),
            ]
            if exact:
                item.extend(
                    round(a * 100)
                    for p in (segment.coords[0], segment.coords[-1])
                    for a in p
                )
            rebuilt.append(item)
    if streets[9] == rebuilt:
        return
    streets[9] = rebuilt
    data = json.dumps(collision, separators=(",", ":")).encode()
    path.write_bytes(
        gzip.compress(
            raw[:12]
            + struct.pack("<I", len(data))
            + raw[16:offset]
            + data
            + raw[offset + size :],
            mtime=0,
        )
    )


def crossing_pins(world, tiles, ways, road_id, count):
    from check_dingjiang_rail_clearance import encoded_track

    road = ways[road_id]
    axis = LineString(points(road))
    inventory = Path(__file__).resolve().parents[1] / "docs/railway-crossings.json"
    pins = []
    for row in json.loads(inventory.read_bytes()):
        if row["type"] != "level" or row["road"] != road["id"]:
            continue
        point = Point(ll2xz(row["lat"], row["lon"]))
        tile = tiles[point.x // 256 * 256, point.y // 256 * 256]
        rail = LineString(points(ways[row["rail"]]))
        height, *_ = encoded_track(world, tile, point, rail)
        pins.append((axis.project(point), np.array(point.coords[0]), height))
    if len(pins) != count:
        raise ValueError(f"Expected {count} rail crossings on road {road_id}")
    pins.sort(key=lambda pin: pin[0])
    return pins


def crossing_profile(pins, road, blend):
    from station_roads import half_width

    origin = pins[0][1]
    direction = pins[-1][1] - origin
    direction /= np.linalg.norm(direction)
    levels = [[float((coord - origin) @ direction), height] for _, coord, height in pins]
    # Hold the outer rail height across its bed before blending into the approach.
    levels = [[-4, levels[0][1]], *levels, [levels[-1][0] + 4, levels[-1][1]]]
    return dict(origin=origin.tolist(), direction=direction.tolist(),
                halfWidth=half_width(road) + 2, blend=blend, heights=levels)


def grade_south_landing(manifest, road, pins):
    axis = LineString(points(road))
    chords = [r for r in manifest["tunnels"] if r["way"] == road["id"]]
    original = []
    for chord in chords:
        start = axis.project(Point(chord["portals"][0][::2]))
        original.extend((start + at, h) for at, h in chord["stations"])
    native = np.array(sorted(original)).T
    lo, hi = pins[0][0] - 25, pins[-1][0] + 25
    if lo < native[0, 0] or hi > native[0, -1]:
        raise ValueError("Crossing approach exceeds the graded road")
    knots = np.array([(lo, np.interp(lo, *native)),
                      *((at, h) for at, _, h in pins),
                      (hi, np.interp(hi, *native))]).T
    if np.any(abs(np.diff(knots[1])) > .08 * np.diff(knots[0])):
        raise ValueError("Crossing approach exceeds the residential road grade")

    def elevation(xz, old):
        at = axis.project(Point(xz))
        return float(np.interp(at, *knots)) if lo <= at <= hi else old

    for chord in chords:
        a, b = np.array(chord["portals"])[:, ::2]
        direction = (b - a) / chord["length"]
        for station in chord["stations"]:
            station[1] = elevation(a + station[0] * direction, station[1])
        for portal in chord["portals"]:
            portal[1] = elevation(portal[::2], portal[1])
        for joint in chord["joints"]:
            for face in (joint or {}).get("faces", []):
                for vertex in face:
                    vertex[1] = elevation(vertex[::2], vertex[1])


def fit(world, manifest, osm_ways, design):
    survey = json.loads(
        (
            Path(__file__).with_name("rail-sections")
            / "reference/17-guilinnan-bands.json"
        ).read_bytes()
    )
    ways = {
        w["id"]: LineString(points(w))
        for w in load_osm()
        if w["type"] == "way"
        and w["id"] in {int(k) for group in survey.values() for k in group}
    }
    tiles = {(t["x"], t["z"]): t for t in manifest["chunks"]}
    # Previously fitted full-width Wanfu panels own their lane grades. Preserve
    # their approaches while lowering the separate native shoulder geometry.
    wanfu_tiles = {
        t["file"]
        for t in json.loads(
            (
                Path(__file__).with_name("rail-sections")
                / "reference/17-wanfu-crossings.json"
            ).read_bytes()
        )["paving"]
    }
    dividers = defaultdict(list)
    surfaces = []
    for rail, x, z, h, bx, bz, bh, flags in section_strips(world)["17-guilinnan"]:
        if rail not in ways:
            continue
        axis = ways[rail]
        station = axis.project(Point((x + bx) / 2, (z + bz) / 2))
        kinds = {
            kind
            for kind, ranges in survey.items()
            if any(
                lo - 0.01 <= station <= hi + 0.01
                for lo, hi in ranges.get(str(rail), [])
            )
        }
        if not kinds:
            continue
        segment = LineString([(x, z), (bx, bz)])
        band = segment.buffer(5, cap_style="square")
        surfaces.append(band)
        for ox in range(
            int(band.bounds[0] // 256) * 256, int(band.bounds[2] // 256) * 256 + 1, 256
        ):
            for oz in range(
                int(band.bounds[1] // 256) * 256,
                int(band.bounds[3] // 256) * 256 + 1,
                256,
            ):
                if (ox, oz) not in tiles or not box(
                    ox, oz, ox + 256, oz + 256
                ).intersects(band):
                    continue
                tiles[ox, oz]["guilinnanPaving"] = True
                style = tiles[ox, oz].setdefault("stationPaving", {})
                ends = [
                    round(x - ox, 6),
                    round(z - oz, 6),
                    round(bx - ox, 6),
                    round(bz - oz, 6),
                ]
                if kinds & {"pavement", "parallel", "divider", "ballast"}:
                    field = (
                        "vergeCeilings"
                        if tiles[ox, oz]["file"] in wanfu_tiles
                        else "tracksideShoulders"
                    )
                    style.setdefault(field, []).append(
                        [*ends, 3.82, h + 0.035, bh + 0.035]
                    )
                if "parallel" in kinds:
                    style.setdefault("parallelFloors", []).append(
                        [*ends, 3.82, h - 0.44, bh - 0.44, True]
                    )
                if "crossing" in kinds and tiles[ox, oz]["file"] not in wanfu_tiles:
                    planes = style.setdefault("crossingGrades", [])
                    planes.extend(
                        [
                            [*ends, 3.85, h + 0.040, bh + 0.040],
                            [*ends, 3.85, h - 0.012, bh - 0.012, True],
                        ]
                    )
                if "ballast" in kinds:
                    style.setdefault("ballastCuts", []).append(
                        [*ends, 3.85, h - 0.06, bh - 0.06]
                    )
                if "divider" in kinds:
                    dividers[ox, oz].append(
                        LineString([ends[:2], ends[2:]]).buffer(
                            4.65, cap_style="square"
                        )
                    )
    for key, bands in dividers.items():
        tile = tiles[key]
        path = world / tile["file"]
        open_dividers(path, union_all(bands))
        tile["bytes"] = path.stat().st_size

    profiles = json.loads(
        (
            Path(__file__).with_name("rail-sections")
            / "reference/17-guilinnan-crossfalls.json"
        ).read_bytes()
    )
    for wid, count, blend in ((1017592847, 5, 8), (1017592846, 3, 32)):
        pins = crossing_pins(world, tiles, osm_ways, wid, count)
        if wid == 1017592846:
            grade_south_landing(manifest, osm_ways[wid], pins)
        profiles.append({"profile": crossing_profile(pins, osm_ways[wid], blend)})
        surfaces.append(LineString([xy for _, xy, _ in pins]).buffer(blend + 6))
    for site in profiles:
        profile = site["profile"]
        origin = np.asarray(profile["origin"])
        direction = np.asarray(profile["direction"])
        a, b = [
            origin + direction * k
            for k in (profile["heights"][0][0], profile["heights"][-1][0])
        ]
        footprint = LineString([a, b]).buffer(
            profile["halfWidth"] + profile["blend"], cap_style="square"
        )
        for ox, oz in tree_keys(footprint, tiles):
            tile = tiles[ox, oz]
            tile["guilinnanPaving"] = True
            local = dict(profile, origin=(origin - [ox, oz]).tolist())
            tile.setdefault("stationPaving", {}).setdefault(
                "crossingProfiles", []
            ).append(local)
    # The surveyed ties use the same float32 vertices as the rendered street.
    reference = Path(__file__).with_name("rail-sections") / "reference/17-guilinnan-pavement-ties.json"
    tiles_by_file = {tile["file"]: tile for tile in tiles.values()}
    for tile_name, ties in json.loads(reference.read_bytes()).items():
        tile = tiles_by_file[tile_name]
        tile["guilinnanPaving"] = True
        tile.setdefault("stationPaving", {})["pavementTies"] = ties
    # The residential chain and split junction edges are resampled by the road bake.
    excluded = {design["way"], *(j["way"] for j in design["junctions"])}
    tree = STRtree(surfaces)
    from station_roads import half_width

    owners = []
    for w in osm_ways.values():
        if (
            w["id"] in excluded
            or not w.get("tags", {}).get("highway")
            or len(w.get("geometry", [])) < 2
        ):
            continue
        xy = points(w)
        width = half_width(w) + 1
        if not tree.query(LineString(xy), predicate="dwithin", distance=width).size:
            continue
        for i, (a, b) in enumerate(itertools.pairwise(xy)):
            if (
                a != b
                and tree.query(
                    LineString([a, b]), predicate="dwithin", distance=width
                ).size
            ):
                owners.append(dict(w, nodes=w["nodes"][i : i + 2]))
    return owners


def tree_keys(footprint, tiles):
    xmin, zmin, xmax, zmax = footprint.bounds
    for x in range(int(xmin // 256) * 256, int(xmax // 256) * 256 + 1, 256):
        for z in range(int(zmin // 256) * 256, int(zmax // 256) * 256 + 1, 256):
            if (x, z) in tiles and footprint.intersects(box(x, z, x + 256, z + 256)):
                yield x, z
