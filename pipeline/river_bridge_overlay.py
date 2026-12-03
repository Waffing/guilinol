"""Add the side-deck bridge instances to a copy of an existing world manifest."""

import argparse
import json
from pathlib import Path

from common import ll2xz
from landmarks.world_surface import Surface


def overlay(world, output, *, regraded=False):
    manifest_path = world / "manifest.json"
    if manifest_path.resolve() == output.resolve():
        raise ValueError("Choose a separate output manifest")
    manifest = json.loads(manifest_path.read_bytes())
    surface = Surface(world, manifest)
    root = Path(__file__).resolve().parent
    for spec in json.loads((root / "landmarks.json").read_bytes()):
        if "sideDeckWays" not in spec or (spec.get("regradedRoadWays") and not regraded):
            continue
        model = root.parent / "public" / spec["model"]
        x, z = ll2xz(*reversed(spec["anchor"]))
        entry = dict(
            id=spec["id"],
            name=spec["name"],
            file=spec["model"],
            rotation=spec["rotation"],
            position=[x, round(surface.sample(x, z)[0], 2), z],
            collision=spec["collision"],
            bytes=model.stat().st_size,
            **json.loads(model.with_suffix(".json").read_bytes()),
        )
        entries = manifest["landmarks"]
        index = next((i for i, item in enumerate(entries) if item["id"] == entry["id"]), len(entries))
        entries[index : index + 1] = [entry]
    output.write_text(json.dumps(manifest, ensure_ascii=False, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("world", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    overlay(args.world, args.output)
