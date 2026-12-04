"""Compose the accepted Guilinnan increment onto the reviewed live world.

Inputs are the old common ancestor, its accepted Guilinnan result and the new
release. Output must be a disposable copy of the new release. The three input
directories are read-only. A retry rebuilds all affected files from those inputs.
"""
import argparse
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
MISSING = object()


def read(path):
    data = path.read_bytes()
    return json.loads(gzip.decompress(data) if path.suffix == '.gz' else data)


def write(path, value):
    data = json.dumps(value, separators=(',', ':'), ensure_ascii=False).encode()
    path.write_bytes(gzip.compress(data, mtime=0) if path.suffix == '.gz' else data + b'\n')


def index(rows, field='id'):
    result = {r[field]: r for r in rows}
    assert len(rows) == len(result), f'Duplicate {field}'
    return result


def merge_fields(old, task, live):
    result = live.copy()
    for key in old.keys() | task.keys():
        first, last = old.get(key, MISSING), task.get(key, MISSING)
        if first == last:
            continue
        assert live.get(key, MISSING) == first, f'Concurrent edit to {key}'
        if last is MISSING:
            del result[key]
        else:
            result[key] = last
    return result


def rebuild(old, task, live, world, members):
    assert world.resolve() not in {p.resolve() for p in (old, task, live)}
    for name, (before, after, *_) in members.items():
        a, b, c = [(root/name).read_bytes() for root in (old, task, live)]
        assert [hashlib.sha256(v).hexdigest() for v in (a, b)] == [before, after]
        if name == 'roads/graph.json.gz' or (name.startswith('roads/') and '/' not in name[6:]):
            continue
        if a == c:
            (world/name).write_bytes(b)
            continue
        a, b, c = map(json.loads, (a, b, c))
        if name == 'manifest.json':
            chunks = [index(v.pop('chunks'), 'file') for v in (a, b, c)]
            orig, proposed, current = chunks
            assert orig.keys() == proposed.keys() and orig.keys() <= current.keys()
            for f in orig:
                current[f] = merge_fields(orig[f], proposed[f], current[f])
            value = merge_fields(a, b, c)
            value['chunks'] = list(current.values())
        else:
            assert name == 'roads/parking/index.json'
            value = merge_fields(a, b, c)
        write(world/name, value)

    graph_name = 'roads/graph.json.gz'
    ancestor, proposed, upstream = [read(p/graph_name) for p in (old, task, live)]
    lanes0, lanes1, online = [index(g['lanes']) for g in (ancestor, proposed, upstream)]
    nodes0, nodes1, nodes = [index(g['nodes']) for g in (ancestor, proposed, upstream)]
    first = max(max(lanes1), max(online)) + 1
    new_ids = dict(zip(sorted(lanes1.keys() - lanes0.keys()), range(first, first+len(lanes1)-len(lanes0))))
    changed = {i for i, v in lanes1.items() if v != lanes0.get(i)}
    both = sorted(i for i in changed & lanes0.keys() if online[i] != lanes0[i])
    assert len(both) == 205 and len(new_ids) == 57 and lanes0.keys() <= lanes1.keys()
    updated = online.copy()
    for i in changed:
        if i in new_ids:
            updated[new_ids[i]] = dict(lanes1[i], id=new_ids[i])
        else:
            updated[i] = merge_fields(lanes0[i], lanes1[i], online[i])
    for i, node in nodes1.items():
        if nodes0.get(i) != node:
            assert nodes.get(i) == nodes0.get(i)
            nodes[i] = node
    for key in proposed.keys()-{'nodes','lanes'}:
        assert proposed[key] == ancestor[key], f'Inspect new graph references in {key}'
    graph = dict(upstream, nodes=list(nodes.values()), lanes=list(updated.values()))
    write(world/graph_name, graph)
    targets = {new_ids.get(i, i) for i in changed}
    with tempfile.TemporaryDirectory() as tmp:
        report = Path(tmp)/'bake.json'
        selection = Path(tmp)/'floor-lanes.json'
        write(selection, sorted(targets))
        subprocess.run([ROOT/'node_modules/.bin/tsx', ROOT/'scripts/lane-drawn-heights.ts',
                        world.resolve(), report, selection], cwd=ROOT, check=True,
                       env=dict(os.environ, SHARD='0/1', LANE_IDS=''))
        bake = read(report)
    assert set(map(int, bake['changes'])) == targets
    for i in targets:
        lane = updated[i]
        lane.update(bake['changes'][str(i)])
        a, b = nodes[lane['from']], nodes[lane['to']]
        n = max(1, math.ceil(math.hypot(a['x']-b['x'], a['z']-b['z']) / 2))
        h = lane['heights']
        assert len(h) == 2*(n+1) and all(abs(h[2*j]-j/n) < 1e-9 for j in range(n+1))
        assert all(math.isfinite(v) for v in h)
    write(world/graph_name, graph)
    untouched = online.keys()-targets
    assert all(updated[i] == online[i] for i in untouched)
    seen = set()
    cells = read(live/'roads/cells.json')
    assert set(cells) == {p.name[:-8] for p in (live/'roads').glob('*_*.json.gz')}
    for cell in cells:
        name = f'roads/{cell}.json.gz'
        data = read(live/name)
        local = index(data['lanes'])
        local_nodes = index(data['nodes'])
        if name in members:
            orig, prop = [read(p/name) for p in (old, task)]
            a, b = index(orig['lanes']), index(prop['lanes'])
            for i in a.keys()-b.keys():
                del local[i]
            for i in changed & b.keys():
                j = new_ids.get(i,i)
                local[j] = updated[j]
            for node in prop['nodes']:
                if node['id'] not in local_nodes or node['id'] in nodes1 and nodes0.get(node['id']) != node:
                    local_nodes[node['id']] = nodes[node['id']]
            for k in orig.keys()-{'lanes','nodes'}:
                assert orig[k] == prop[k], f'Unexpected reference change in {name}/{k}'
        for i in local.keys() & targets:
            local[i] = updated[i]
        for lane in local.values():
            assert lane['id'] in updated and lane == updated[lane['id']], (name,lane['id'])
            assert lane['from'] in local_nodes and lane['to'] in local_nodes
        seen.update(local)
        for sig in data['signals']:
            assert all(i in updated for ph in sig['phases'] for i in ph['lanes'])
        if name in members or targets & local.keys():
            data.update(lanes=sorted(local.values(), key=lambda l:l['id']), nodes=list(local_nodes.values()))
            write(world/name, data)
    assert seen == updated.keys(), len(updated.keys()-seen)
    for lane in updated.values():
        assert lane['from'] in nodes and lane['to'] in nodes
    return dict(taskMax=max(lanes1), liveMax=max(online), idMap=new_ids, doubleEdited=both,
                rebaked=sorted(targets), bake=bake['stats'], unchangedOnline=len(untouched),
                graphLanes=len(updated), cells=len(cells))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ('ancestor','task','live','output','members','report'):
        parser.add_argument(arg,type=Path)
    args = parser.parse_args()
    result = rebuild(args.ancestor,args.task,args.live,args.output,read(args.members))
    write(args.report,result)
