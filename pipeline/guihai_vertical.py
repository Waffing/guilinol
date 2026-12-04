"""Apply the approved Guilin South vertical alignment to native rail chords."""

import gzip
import json
import struct
from pathlib import Path

REFERENCE = Path(__file__).with_name("rail-sections") / "reference/17-guihai-vertical.json"


def bake(world, manifest):
    # Survey coordinates are in metres, while GL04 stores railhead heights in cm.
    design = {}
    for chords in json.loads(REFERENCE.read_bytes()).values():
        for ax, az, bx, bz, old_a, new_a, old_b, new_b in chords:
            key = (ax, az, bx, bz)
            if key in design:
                raise ValueError(f"Ambiguous rail chord {key}")
            design[key] = ((old_a, old_b), (new_a, new_b))
    xmin, zmin, _, _ = map(min, zip(*design))
    xmax, zmax, _, _ = map(max, zip(*design))
    matched = set()
    for tile in manifest["chunks"]:
        x, z = tile["x"], tile["z"]
        if x > xmax or x+256 < xmin or z > zmax or z+256 < zmin:
            continue
        path = world / tile["file"]
        raw = gzip.decompress(path.read_bytes())
        nv, ni, size = struct.unpack_from("<3I", raw, 4)
        start = 16924 + 9*nv + 4*ni
        collision = json.loads(raw[start:start+size])
        changed = False
        for row in collision[4] if len(collision) > 4 else ():
            key = tuple(round(origin + row[i]/100, 6)
                        for i, origin in ((0,x),(1,z),(3,x),(4,z)))
            if key not in design:
                continue
            previous, target = design[key]
            current = row[2], row[5]
            if current not in (previous, target):
                raise ValueError(f"Unexpected reference heights at {key}: {current}")
            matched.add(key)
            if current != target:
                row[2], row[5] = target
                changed = True
        if changed:
            data = json.dumps(collision, separators=(",", ":")).encode()
            path.write_bytes(gzip.compress(raw[:12]+struct.pack("<I",len(data))+
                                           raw[16:start]+data+raw[start+size:], mtime=0))
            tile["bytes"] = path.stat().st_size
    if missing := design.keys() - matched:
        raise ValueError(f"Missing {len(missing)} approved rail chords, including {min(missing)}")
