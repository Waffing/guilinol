"""Nudge placed landmarks: position, heading and height (IDOK-932, world editor).

Data file: fixes/landmark-moves.json, written by the world editor (docs/world-editor.md).
Each place moves one landmark of manifest.landmarks:

    geometry           Point [lon, lat] (crs lonlat) or [x, z] (crs world): new anchor
    params.landmark    landmark id as in pipeline/landmarks.json / manifest.landmarks
    params.rotation    new heading in degrees about y (optional, default: unchanged)
    params.dy          height change in metres (optional, default 0)

Only the placement in the manifest changes; flatten / replace footprints stay where
pipeline/landmarks.json puts them. A move is therefore capped at MAX_SHIFT metres;
anything larger belongs in landmarks.json (`anchor`, then rebuild the world).
Landmarks absent from the pack being patched (the dev pack is a subset) are reported and skipped.
"""
import math
from pathlib import Path

import manifest_edit
from common import ll2xz

MAX_SHIFT = 50.0  # m


class MoveError(ValueError):
    pass


def target(fix, place):
    x, y = place['geometry']['coordinates'][:2]
    if fix.get('crs', 'lonlat') == 'lonlat':
        return ll2xz(y, x)
    return x, y


def move_entry(entry, x, z, rotation=None, dy=0.0):
    """Move one manifest.landmarks entry in place; also carries its `solid` prisms along."""
    ox, oy, oz = entry['position']
    shift = math.hypot(x - ox, z - oz)
    if shift > MAX_SHIFT:
        raise MoveError(f'{entry["id"]}: move of {shift:.1f} m exceeds {MAX_SHIFT:.0f} m; change its anchor in pipeline/landmarks.json')
    turn = 0.0 if rotation is None else math.radians(float(rotation) - float(entry.get('rotation', 0)))
    cos_t, sin_t = math.cos(turn), math.sin(turn)
    if 'solid' in entry:
        moved = []
        for y0, y1, ring in entry['solid']:
            out = []
            for px, pz in ring:
                lx, lz = px - ox, pz - oz
                # three.js rotation.y: x' = x cos + z sin, z' = -x sin + z cos
                out.append([round(x + lx*cos_t + lz*sin_t, 2), round(z - lx*sin_t + lz*cos_t, 2)])
            moved.append([round(y0 + dy, 2), round(y1 + dy, 2), out])
        entry['solid'] = moved
    entry['position'] = [x, round(oy + dy, 2), z]
    if rotation is not None:
        entry['rotation'] = float(rotation)
    return shift


def apply(world: Path, fix: dict) -> str:
    manifest = manifest_edit.read(world)
    by_id = {entry['id']: entry for entry in manifest.get('landmarks', [])}
    moved, missing = [], []
    for place in fix['places']:
        params = {**fix.get('params', {}), **place.get('params', {})}
        entry = by_id.get(params.get('landmark'))
        if entry is None:
            missing.append(str(params.get('landmark')))
            continue
        x, z = target(fix, place)
        shift = move_entry(entry, x, z, params.get('rotation'), float(params.get('dy', 0)))
        moved.append(f'{entry["id"]} {shift:.1f} m')
    manifest_edit.write(world, manifest)
    note = f'; not in this pack: {", ".join(missing)}' if missing else ''
    return f'moved {len(moved)} landmarks ({", ".join(moved)}){note}'


def check(fix):
    for place in fix['places']:
        params = {**fix.get('params', {}), **place.get('params', {})}
        if not isinstance(params.get('landmark'), str):
            raise MoveError(f'{place["id"]}: params.landmark is required')
        if (place.get('geometry') or {}).get('type') != 'Point':
            raise MoveError(f'{place["id"]}: the new anchor is a Point')
