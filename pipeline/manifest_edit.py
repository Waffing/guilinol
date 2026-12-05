"""Read and write a world manifest the way world.py writes it (compact JSON, keeping the file's line ending)."""
import json
from pathlib import Path


def read(world: Path) -> dict:
    return json.loads((Path(world)/'manifest.json').read_text())


def write(world: Path, manifest: dict) -> None:
    path = Path(world)/'manifest.json'
    end = '\n' if not path.exists() or path.read_text().endswith('\n') else ''
    path.write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':'))+end)
