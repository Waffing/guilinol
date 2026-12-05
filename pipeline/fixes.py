"""World data fixes: one data file per fix, baked into the world pack (IDOK-931).

Data defects (a floating bridge end, a pinched cycle lane, a sunken block)
are fixed here instead of in the client. Each fix is a JSON file in
`pipeline/fixes/<name>.json` (format in docs/landmark-pipeline.md, "世界数据修补")
plus a step module that applies it to a world directory. The steps run in
file-name order (fixes are independent; a fix that must run after another
gets a name that sorts later), after the world is built or on a published pack:

    uv run --locked python pipeline/fixes.py check             # validate every file
    uv run --locked python pipeline/fixes.py list              # fixes, places, issues
    uv run --locked python pipeline/fixes.py apply WORLD_DIR   # run every step
    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only bridge-landings

`apply` records each applied fix name in `manifest.bakedFixes`, so a runtime
patch that is being retired can skip work the pack already contains, and a
step is never applied twice to the same pack.
"""
import argparse
import importlib
import json
import re
import sys
from pathlib import Path

DIR = Path(__file__).with_name('fixes')

# A step module exposes `apply(world: Path, fix: dict) -> str` (a short
# summary for the log) and must change only tile files and the `bytes` of the
# chunks it rewrote; `apply` below patches the manifest marker. Every
# fixes/<name>.json is a step; there is no separate list to edit, so fixes
# added in parallel PRs do not conflict.
# Fixes already contained in the world-build anchor (world-af68aa42c802, see
# docs/world-pack.md). A plain `apply` only records them in bakedFixes, because
# re-running them would apply them twice and bridge-landings needs raw OSM;
# `--only` still runs them on an older pack.
ANCHORED = {'block-lifts', 'bridge-landings'}

NAME = re.compile(r'^[a-z0-9]+(?:-[a-z0-9]+)*$')
ISSUE = re.compile(r'^IDOK-\d+$')
OSM = re.compile(r'^(node|way|relation)/\d+$')
TILE = re.compile(r'^-?\d+_-?\d+$')
GEOMETRY = {'Point', 'MultiPoint', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'}
# Loose bounds of the playable region; catches swapped lon/lat and stray metres.
LON, LAT = (109.5, 111.0), (24.5, 26.0)
WORLD_M = 60000.0
TOP = {'fix', 'class', 'step', 'summary', 'crs', 'params', 'places'}
PLACE = {'id', 'issue', 'note', 'osm', 'tiles', 'geometry', 'params'}


class FixError(ValueError):
    pass


def _positions(geometry):
    kind, coords = geometry['type'], geometry['coordinates']
    depth = {'Point': 0, 'MultiPoint': 1, 'LineString': 1, 'MultiLineString': 2,
             'Polygon': 2, 'MultiPolygon': 3}[kind]

    def walk(node, level):
        if level == 0:
            if not (isinstance(node, list) and len(node) in (2, 3)
                    and all(isinstance(v, (int, float)) for v in node)):
                raise FixError(f'{kind}: bad position {node!r}')
            yield node
            return
        if not isinstance(node, list) or not node:
            raise FixError(f'{kind}: empty or malformed coordinates')
        for child in node:
            yield from walk(child, level - 1)
    yield from walk(coords, depth)


def validate(fix, name):
    """Raise FixError when `fix` (parsed JSON of fixes/<name>.json) breaks the format."""
    where = f'fixes/{name}.json'
    if not isinstance(fix, dict):
        raise FixError(f'{where}: top level must be an object')
    extra = set(fix) - TOP
    if extra:
        raise FixError(f'{where}: unknown keys {sorted(extra)}')
    if fix.get('fix') != name:
        raise FixError(f'{where}: "fix" must equal the file name ({name})')
    if fix.get('class') not in ('A', 'B'):
        raise FixError(f'{where}: "class" must be "A" (rule) or "B" (place data)')
    if not isinstance(fix.get('step'), str) or not (Path(__file__).parent/f'{fix["step"]}.py').exists():
        raise FixError(f'{where}: "step" must name a module in pipeline/')
    if not isinstance(fix.get('summary'), str) or not fix['summary'].strip():
        raise FixError(f'{where}: "summary" is required')
    crs = fix.get('crs', 'lonlat')
    if crs not in ('lonlat', 'world'):
        raise FixError(f'{where}: "crs" must be "lonlat" or "world"')
    if 'params' in fix and not isinstance(fix['params'], dict):
        raise FixError(f'{where}: "params" must be an object')
    places = fix.get('places', [])
    if not isinstance(places, list):
        raise FixError(f'{where}: "places" must be a list')
    if fix['class'] == 'B' and not places:
        raise FixError(f'{where}: a class B fix needs at least one place')
    seen = set()
    for i, place in enumerate(places):
        at = f'{where} places[{i}]'
        if not isinstance(place, dict):
            raise FixError(f'{at}: must be an object')
        extra = set(place) - PLACE
        if extra:
            raise FixError(f'{at}: unknown keys {sorted(extra)}')
        pid = place.get('id')
        if not isinstance(pid, str) or not NAME.match(pid):
            raise FixError(f'{at}: "id" must be lowercase words joined by "-"')
        if pid in seen:
            raise FixError(f'{at}: duplicate id {pid}')
        seen.add(pid)
        at = f'{where} {pid}'
        if not isinstance(place.get('issue'), str) or not ISSUE.match(place['issue']):
            raise FixError(f'{at}: "issue" must look like IDOK-123')
        if not isinstance(place.get('note'), str) or not place['note'].strip():
            raise FixError(f'{at}: "note" is required')
        if 'osm' in place and not (isinstance(place['osm'], str) and OSM.match(place['osm'])):
            raise FixError(f'{at}: "osm" must be node/123, way/123 or relation/123')
        if 'tiles' in place and not (isinstance(place['tiles'], list)
                                     and all(isinstance(t, str) and TILE.match(t) for t in place['tiles'])):
            raise FixError(f'{at}: "tiles" must list tile keys like "101_42"')
        if 'params' in place and not isinstance(place['params'], dict):
            raise FixError(f'{at}: "params" must be an object')
        geometry = place.get('geometry')
        if geometry is None:
            if 'osm' not in place:
                raise FixError(f'{at}: needs "geometry" or "osm"')
            continue
        if not isinstance(geometry, dict) or geometry.get('type') not in GEOMETRY:
            raise FixError(f'{at}: "geometry" must be a GeoJSON geometry ({", ".join(sorted(GEOMETRY))})')
        try:
            for x, y, *_ in _positions(geometry):
                if crs == 'lonlat' and not (LON[0] <= x <= LON[1] and LAT[0] <= y <= LAT[1]):
                    raise FixError(f'{at}: [{x}, {y}] is not [lon, lat] inside the region')
                if crs == 'world' and not (abs(x) <= WORLD_M and abs(y) <= WORLD_M):
                    raise FixError(f'{at}: [{x}, {y}] is not world metres')
        except FixError as error:
            raise FixError(f'{at}: {error}') from None
    return fix


def load(name):
    """Parsed and validated fixes/<name>.json."""
    path = DIR/f'{name}.json'
    return validate(json.loads(path.read_text()), name)


def names():
    return sorted(p.stem for p in DIR.glob('*.json'))


def check():
    """Validate every fix file; returns the names in apply order."""
    for name in names():
        fix = load(name)
        # Steps with their own `params` rules (e.g. the world editor's) expose check(fix).
        module = importlib.import_module(fix['step'])
        if hasattr(module, 'check'):
            module.check(fix)
    return names()


def osm_id(place):
    """(type, id) from a place's "osm" key, e.g. ('way', 230580625)."""
    kind, number = place['osm'].split('/')
    return kind, int(number)


def baked(manifest_text):
    """Fix names recorded in a manifest's bakedFixes field."""
    return list(json.loads(manifest_text).get('bakedFixes', []))


def mark_baked(manifest_text, name):
    """Add `name` to bakedFixes, leaving every other byte of the manifest unchanged."""
    current = baked(manifest_text)
    if name in current:
        return manifest_text
    field = '"bakedFixes":' + json.dumps(current + [name], separators=(',', ':'))
    if current:
        old = '"bakedFixes":' + json.dumps(current, separators=(',', ':'))
        if manifest_text.count(old) != 1:
            raise FixError('Cannot locate bakedFixes in the manifest')
        return manifest_text.replace(old, field)
    end = manifest_text.rstrip()
    if not end.endswith('}'):
        raise FixError('manifest.json does not end with an object')
    body = end[:-1].rstrip()
    sep = '' if body.endswith('{') else ','
    return body + sep + field + '}' + manifest_text[len(end):]


def sync_bytes(world):
    """Set each chunk's `bytes` to its file size, leaving the rest of the manifest byte-identical."""
    from block_lifts import patch_bytes
    manifest = json.loads((world/'manifest.json').read_text())
    before = {c['file']: c['bytes'] for c in manifest['chunks']}
    for chunk in manifest['chunks']:
        chunk['bytes'] = (world/chunk['file']).stat().st_size
    patch_bytes(world, manifest, before)


def apply(world, only=None):
    world = Path(world)
    manifest_path = world/'manifest.json'
    done = baked(manifest_path.read_text())
    for name in names():
        if only and name not in only:
            continue
        if name in done:
            print(f'{name}: already baked, skipped')
            continue
        if name in ANCHORED and not only:
            manifest_path.write_text(mark_baked(manifest_path.read_text(), name))
            print(f'{name}: contained in the anchor pack, recorded')
            continue
        fix = load(name)
        summary = importlib.import_module(fix['step']).apply(world, fix)
        sync_bytes(world)
        manifest_path.write_text(mark_baked(manifest_path.read_text(), name))
        print(f'{name}: {summary}')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest='cmd', required=True)
    sub.add_parser('check', help='validate every fixes/*.json against the format')
    sub.add_parser('list', help='print fixes with their places and issues')
    run = sub.add_parser('apply', help='apply fixes to a world directory in file-name order')
    run.add_argument('world', type=Path)
    run.add_argument('--only', action='append', help='fix name; repeatable')
    args = parser.parse_args(argv)
    sys.path.insert(0, str(Path(__file__).parent))
    if args.cmd == 'check':
        print(f'{len(check())} fix files OK')
    elif args.cmd == 'list':
        for name in check():
            fix = load(name)
            places = fix.get('places', [])
            print(f'{name} [{fix["class"]}] {fix["summary"]} ({len(places)} places)')
            for place in places:
                print(f'  {place["id"]} {place["issue"]} {place.get("osm", "")}')
    else:
        check()
        apply(args.world, args.only)


if __name__ == '__main__':
    main()
