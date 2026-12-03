"""Write web/src/tree-keep.json: where baked trees must never be thinned (see web/src/tree-thinning.ts).

  uv run --locked python scripts/build-tree-keep.py RAW/osm-2026-11.json

Rows are [radius, x, z, x, z, ...] in world metres: streets whose closed canopy is documented in docs/trees.md,
plus every tree and tree row mapped in OSM.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'pipeline'))
from common import ll2xz  # noqa: E402
from shapely.geometry import LineString  # noqa: E402

STREETS = {'榕荫路', '三多路', '翊武路', '信义路', '滨江路', '解放东路', '解放西路', '榕湖北路', '榕湖南路', '杉湖北路', '正阳路', '穿山路'}
STREET_RADIUS, ROW_RADIUS, TREE_RADIUS = 16, 2, 1


def main():
    rows = []
    for elem in json.loads(Path(sys.argv[1]).read_text())['elements']:
        tags = elem.get('tags') or {}
        if elem['type'] == 'node':
            if tags.get('natural') == 'tree':
                rows.append([TREE_RADIUS, *(round(v, 1) for v in ll2xz(elem['lat'], elem['lon']))])
            continue
        canopy = tags.get('highway') and tags.get('name') in STREETS
        line = [ll2xz(p['lat'], p['lon']) for p in elem.get('geometry', ())]
        if len(line) < 2 or not (canopy or tags.get('natural') == 'tree_row'):
            continue
        line = LineString(line).simplify(.5 if canopy else .1)
        rows.append([STREET_RADIUS if canopy else ROW_RADIUS, *(round(v, 1) for p in line.coords for v in p)])
    rows.sort()
    (ROOT / 'web/src/tree-keep.json').write_text('[\n' + ',\n'.join(json.dumps(r, separators=(',', ':')) for r in rows) + '\n]\n')
    print(len(rows), 'rows')


main()
