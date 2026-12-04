"""IDOK-908: bake lane heights on each lane's own drawn street and mark lanes whose layer is unsure (IDOK-864).

Runs scripts/lane-drawn-heights.ts in parallel shards over a finished world, then writes the changes into
roads/graph.json.gz and every roads/<cell>.json.gz that carries the lane. Lanes with a `floor` profile and the Jiefang
span are not touched; bridge lanes without a `floor` profile follow their deck.

    python3 pipeline/lane_drawn_heights.py <world dir> [--jobs N] [--changes a.json b.json ...] [--report out.json]
"""
import argparse
import gzip
import json
import os
import subprocess
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def compute(world, jobs):
    with tempfile.TemporaryDirectory() as tmp:
        procs = []
        for i in range(jobs):
            out = Path(tmp) / f'c{i}.json'
            env = dict(os.environ, SHARD=f'{i}/{jobs}')
            procs.append((out, subprocess.Popen([ROOT / 'node_modules/.bin/tsx', ROOT / 'scripts/lane-drawn-heights.ts',
                                                 Path(world).resolve(), out], cwd=ROOT, env=env)))
        for _, proc in procs:
            if proc.wait():
                raise SystemExit('lane-drawn-heights.ts failed')
        return [json.loads(out.read_text()) for out, _ in procs]


def merge(parts):
    changes, stats = {}, {}
    for part in parts:
        changes.update(part['changes'])
        for key, value in part['stats'].items():
            if isinstance(value, dict):
                bucket = stats.setdefault(key, {})
                for k, v in value.items():
                    bucket[k] = bucket.get(k, 0) + v
            elif key == 'maxChange':
                stats[key] = max(stats.get(key, 0), value)
            else:
                stats[key] = stats.get(key, 0) + value
    return changes, stats


def apply(world, changes):
    roads = Path(world) / 'roads'
    written = 0
    for path in [roads / 'graph.json.gz', *sorted(roads.glob('*_*.json.gz'))]:
        content = json.loads(gzip.decompress(path.read_bytes()))
        changed = False
        for lane in content.get('lanes', []):
            data = changes.get(str(lane['id']))
            if not data or lane.get('floor') or lane.get('gradeSeparated') not in (None, 'linear'):
                continue
            lane.update(data)
            changed = True
        if changed:
            path.write_bytes(gzip.compress(json.dumps(content, separators=(',', ':'), ensure_ascii=False).encode(), mtime=0))
            written += 1
    return written


def bake(world, jobs=8):
    changes, stats = merge(compute(world, jobs))
    stats['files'] = apply(world, changes)
    return stats


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('world')
    parser.add_argument('--jobs', type=int, default=8)
    parser.add_argument('--changes', nargs='*')
    parser.add_argument('--report')
    args = parser.parse_args()
    parts = [json.loads(Path(p).read_text()) for p in args.changes] if args.changes else compute(args.world, args.jobs)
    changes, stats = merge(parts)
    stats['files'] = apply(args.world, changes)
    if args.report:
        Path(args.report).write_text(json.dumps(stats, indent=1))
    print(json.dumps(stats))
