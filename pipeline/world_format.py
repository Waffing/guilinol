"""Stamp the world pack format version into manifest.json (IDOK-933).

`lib/world-format.json` is the single source: `current` is what the pipeline writes,
`clientMin`..`clientMax` is what this checkout's client reads. Bump `current` (and the
client range) in the same PR as any manifest or chunk format change; see docs/chunk-format.md.

Usage as a world step: uv run --locked python pipeline/world_format.py WORLD_DIR
"""
import json
import sys
from pathlib import Path

FORMAT = json.loads((Path(__file__).resolve().parent.parent / 'lib' / 'world-format.json').read_text())
CURRENT = int(FORMAT['current'])


def stamp(manifest: dict) -> dict:
    """Return manifest with formatVersion first after version, keeping key order otherwise."""
    out = {}
    for key, value in manifest.items():
        if key == 'formatVersion':
            continue
        out[key] = value
        if key == 'version':
            out['formatVersion'] = CURRENT
    out.setdefault('formatVersion', CURRENT)
    return out


def main(world: str) -> None:
    path = Path(world) / 'manifest.json'
    text = path.read_text(encoding='utf-8')
    manifest = json.loads(text)
    if manifest.get('formatVersion') == CURRENT:
        return
    # Same style as the published manifest: compact, UTF-8, one trailing newline.
    path.write_text(json.dumps(stamp(manifest), ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    print(f'formatVersion={CURRENT}')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('usage: world_format.py WORLD_DIR')
    main(sys.argv[1])
