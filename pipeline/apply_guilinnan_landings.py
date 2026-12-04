"""Rebuild the surveyed Guilinnan approaches on the IDOK-917 fitted checkpoint.

Run on a copy of that world. Only manifest paving and crossing floors change.
The input and output digests pin the inventory, tile origins and encoded heights.
"""

import argparse
import hashlib
import json
from pathlib import Path
from tempfile import NamedTemporaryFile

REFERENCE = Path(__file__).parent / "rail-sections/reference/17-guilinnan-finished-landings.json"


def apply(world):
    path = world / "manifest.json"
    survey = json.loads(REFERENCE.read_bytes())
    data = path.read_bytes()
    checksum = hashlib.sha256(data).hexdigest()
    if checksum == survey["outputManifest"]:
        return
    if checksum != survey["inputManifest"]:
        raise ValueError("Expected the IDOK-917 fitted world manifest")

    manifest = json.loads(data)
    tiles = {tile["file"]: tile for tile in manifest["chunks"]}
    for name, fields in survey["paving"].items():
        style = tiles[name].setdefault("stationPaving", {})
        for field, patch in fields.items():
            values = style.setdefault(field, [])
            for i, replacement in patch["replace"]:
                values[i] = replacement
            values.extend(patch["extend"])

    for landing in survey["landings"]:
        sections = {
            tuple(section["nodes"]): section
            for section in manifest["tunnels"]
            if section["way"] == landing["way"]
        }
        for nodes in landing["sections"]:
            sections[tuple(nodes)]["crossingFloor"] = {
                "ring": landing["ring"],
                "faces": landing["faces"],
                "draw": nodes == landing["draw"],
            }

    result = json.dumps(manifest, separators=(",", ":")).encode()
    if hashlib.sha256(result).hexdigest() != survey["outputManifest"]:
        raise ValueError("Rebuilt landing manifest differs from the surveyed world")
    with NamedTemporaryFile(dir=world, delete=False) as output:
        temp = Path(output.name)
        try:
            output.write(result)
            output.flush()
            temp.chmod(path.stat().st_mode & 0o777)
            temp.replace(path)
        finally:
            temp.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("world", type=Path)
    apply(parser.parse_args().world)
