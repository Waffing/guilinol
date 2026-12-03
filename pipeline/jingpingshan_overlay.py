"""Write replacement files for world-24e2b60b5bf5 into a separate patch directory."""

import argparse
import gzip
import hashlib
import json
from pathlib import Path
import struct
import sys
from tempfile import TemporaryDirectory

import numpy as np

from river_bridge_overlay import overlay

sys.path.insert(0, str(Path(__file__).parent / "landmarks"))
from jingpingshan_bridge import AXIS, CENTER, END, START, grade

# These GL04s contain only deck triangles owned by the two Jingpingshan ways.
# Pin each source before lifting them: another bridge added to a future pack
# must never be moved by this overlay.
TILES = {
    "108_56.glc": "c0a6d9756247077d2ec8bbc976e3daad89ef4bd51c8a45f4e59eced376a02fce",
    "107_57.glc": "86fca92f2f8d7d98cebab3d80a7d1cb61f31d0b98509ee3820189d57fda3b34d",
    "108_57.glc": "872cdb905efb760d40b71973f3e25b738c1fcb9c7358727fbfde35922af7df87",
}
WAYS = (
    (6440467460, 829931972, 829931779, 12799746807),
    (9904520184, 9904520201, 2321902790, 2321902868, 9904520177),
)
EDGES = {(a, b) for way in WAYS for a, b in zip(way, way[1:])}
EDGES |= {(b, a) for a, b in EDGES}


def encode(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode()


def patch(world, out):
    if out.exists() or out.resolve().is_relative_to(world.resolve()):
        raise ValueError("Choose a new patch directory outside the input world")
    out.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out.parent) as work:
        staging = Path(work) / "world"
        staging.mkdir()
        write_files(world, staging)
        staging.rename(out)


def write_files(world, out):
    manifest = out / "manifest.json"
    overlay(world, manifest, regraded=True)
    data = json.loads(manifest.read_bytes())
    if not TILES.keys() <= {tile["file"] for tile in data["chunks"]}:
        raise ValueError("Missing Jingpingshan GL04 tiles")
    for tile in data["chunks"]:
        name = tile["file"]
        if name not in TILES:
            continue
        raw = gzip.decompress((world / name).read_bytes())
        if hashlib.sha256(raw).hexdigest() != TILES[name]:
            raise ValueError(f"Unexpected source tile {name}")
        magic, v, i, j, p, d = struct.unpack_from("<4s5I", raw)
        offset = 24 + 4 * (data["chunkSize"] // data["grid"] + 1) ** 2 + 9 * v + 4 * i
        meta = json.loads(raw[offset : offset + j])
        assert magic == b"GL04" and not any(meta[2:4])
        start = offset + j + p
        deck = np.frombuffer(raw, "<i2", d * 9, start).reshape(-1, 3).copy()
        coords = deck[:, ::2] / 100 + [tile["x"], tile["z"]]
        # The native navigation surface sits inside the continuous model slab.
        # Its original X/Z footprint and triangle indices are unchanged.
        deck[:, 1] = [round((grade(s) - 0.08) * 100) for s in (coords - CENTER) @ AXIS]
        packed = gzip.compress(
            raw[:start] + deck.tobytes() + raw[start + d * 18 :], mtime=0
        )
        (out / name).write_bytes(packed)
        tile["bytes"] = len(packed)
    manifest.write_bytes(encode(data) + b"\n")

    destination = out / "roads"
    destination.mkdir(exist_ok=True)
    graph_path = world / "roads/graph.json.gz"
    graph = json.loads(gzip.decompress(graph_path.read_bytes()))
    stations = {
        n["id"]: (np.array([n["x"], n["z"]]) - CENTER) @ AXIS for n in graph["nodes"]
    }
    for path in [graph_path, *sorted(graph_path.parent.glob("*_*.json.gz"))]:
        road = (
            graph
            if path == graph_path
            else json.loads(gzip.decompress(path.read_bytes()))
        )
        changed = False
        for lane in road["lanes"]:
            edge = lane["from"], lane["to"]
            if edge not in EDGES:
                continue
            a, b = (stations[n] for n in edge)
            old = lane.get("heights", [])
            # Retain the original heights beyond the limits of the tie-ins.
            samples = set(old[::2]) | {0, 1}
            samples.update(
                (s - a) / (b - a)
                for s in [START, END, *np.arange(START, END, 2)]
                if min(a, b) < s < max(a, b)
            )
            heights = []
            for t in sorted(samples):
                s = a + t * (b - a)
                if START <= s <= END:
                    y = grade(s)
                else:
                    y = np.interp(t, old[::2], old[1::2])
                heights.extend([round(t, 10), round(float(y), 3)])
            lane["heights"] = heights
            changed = True
        if changed:
            interior = {n for way in WAYS for n in way[1:-1]}
            for n in road["nodes"]:
                if n["id"] in interior:
                    n["y"] = round(grade(stations[n["id"]]), 3)
            (destination / path.name).write_bytes(gzip.compress(encode(road), mtime=0))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("world", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    patch(args.world, args.output)
