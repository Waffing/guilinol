"""Hand-placed map marks: mission spots, photo spots, parking, docks (IDOK-932, world editor).

Data file: fixes/map-marks.json, written by the world editor (docs/world-editor.md).
Each place is one Point; its params:

    params.kind   one of KINDS (required)
    params.name   short Chinese label (required)
    params.yaw    facing in degrees, 0 = north, clockwise (optional)
    params.radius trigger radius in metres (optional, default 6)
    params.props  free-form object for the gameplay module that reads the kind (optional)

The step replaces manifest.marks with the full list (see docs/chunk-format.md), so
removing a place from the file removes the mark. Ground height is resolved at runtime.
"""
from pathlib import Path

import manifest_edit
from common import ll2xz

KINDS = ('mission', 'photo', 'parking', 'dock')


class MarkError(ValueError):
    pass


def marks(fix):
    out = []
    for place in fix['places']:
        params = {**fix.get('params', {}), **place.get('params', {})}
        kind, name = params.get('kind'), params.get('name')
        if kind not in KINDS:
            raise MarkError(f'{place["id"]}: params.kind must be one of {", ".join(KINDS)}')
        if not isinstance(name, str) or not name.strip():
            raise MarkError(f'{place["id"]}: params.name is required')
        geometry = place.get('geometry') or {}
        if geometry.get('type') != 'Point':
            raise MarkError(f'{place["id"]}: a mark is a Point')
        a, b = geometry['coordinates'][:2]
        x, z = ll2xz(b, a) if fix.get('crs', 'lonlat') == 'lonlat' else (a, b)
        mark = {'id': place['id'], 'kind': kind, 'name': name.strip(), 'x': round(x, 2), 'z': round(z, 2),
                'radius': float(params.get('radius', 6))}
        if params.get('yaw') is not None:
            mark['yaw'] = float(params['yaw']) % 360
        if isinstance(params.get('props'), dict) and params['props']:
            mark['props'] = params['props']
        out.append(mark)
    return out


def apply(world: Path, fix: dict) -> str:
    manifest = manifest_edit.read(world)
    manifest['marks'] = marks(fix)
    manifest_edit.write(world, manifest)
    counts = {}
    for mark in manifest['marks']:
        counts[mark['kind']] = counts.get(mark['kind'], 0) + 1
    return 'marks: ' + ', '.join(f'{k} {n}' for k, n in sorted(counts.items()))


def check(fix):
    marks(fix)
