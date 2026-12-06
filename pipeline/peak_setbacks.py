"""Pull procedural karst peaks back from valley roads/promenades without raw OSM.

Fix step for pipeline/fixes/peak-setbacks.json:

    uv run --locked python pipeline/fixes.py apply WORLD_DIR --only peak-setbacks

Each place names a procedural PK02 peak (`params.peak`), a keepout clearance
in metres (`params.clearance`, default 8.0), a neighbour-column feather width
(`params.feather`, default 4), and an optional crown ring index (`params.crown`,
default 9). The place `geometry` (LineString, MultiLineString, Polygon or
MultiPolygon in `crs`, default `lonlat`) buffered by `clearance` defines the
corridor that every ring (and coarse LOD1 chord) of the peak must stay outside.

Unlike `pipeline/peak_sites.py`, this step reads only the world directory and
repository config files (`pipeline/peaks.json`, `pipeline/vegetation.json`) so
it runs cleanly inside `pipeline/world-steps/0002-fixes.json`.

It updates:
1. `peaks.bin` (LOD0 + LOD1 positions, normals, rock/height attributes for
   touched columns and their immediate neighbours), plus `peaks-far.bin` and
   the affected `peaks-<x>_<z>.bin` sector when `peaks.sectorSize` is set.
2. GL04 dry `terrain` (segment 3) in every touched tile, re-imprinting from the
   tile's `underlay` (segment 11) and all nearby peaks while leaving wet cells
   and carved trails untouched.
3. `.trees` in every touched tile: drops slope trees (`nx|nz != 0`) inside the
   retracted columns' old footprint and any tree left > 1 m above the lowered
   terrain, then replants slope trees deterministically on the moved faces.
4. `overview.i16` (and `opening.bin` if present) at lowered 32 m grid cells,
   and `manifest.json`'s `peaks.bytes`.

Idempotent: once a peak clears its corridor (`ratios == 1`), a second run moves
0 vertices and leaves every file unchanged.
"""
import gzip
import json
import math
import struct
from pathlib import Path

import numpy as np
import shapely
from scipy.ndimage import gaussian_filter1d
from shapely.geometry import LineString, MultiLineString, MultiPolygon, Point, Polygon, box

from common import CHUNK, GRID, ll2xz
from karst import imprint, ring_faces, vertex_data
from peak_sectors import write_opening

LEVELS = {False: 12, True: 6}
TREE = struct.Struct('<HHhBBBBbb')
DEFAULT_CLEARANCE = 8.0
DEFAULT_FEATHER = 4
DEFAULT_CROWN = 9


def check(fix):
    """Validate peak-setbacks params beyond fixes.py's generic schema."""
    from fixes import FixError

    catalog = json.loads(Path(__file__).with_name('peaks.json').read_text())
    procedural = {p['name'] for p in catalog if not p.get('model')}
    models = {p['name'] for p in catalog if p.get('model')}
    base = fix.get('params', {})
    for place in fix.get('places', []):
        params = {**base, **place.get('params', {})}
        where = f'fixes/{fix["fix"]}.json {place["id"]}'
        peak = params.get('peak')
        if not isinstance(peak, str) or not peak.strip():
            raise FixError(f'{where}: params.peak must be a non-empty peak name')
        if peak in models:
            raise FixError(f'{where}: params.peak {peak!r} is a model peak, not a procedural PK02 peak')
        if peak not in procedural:
            raise FixError(f'{where}: params.peak {peak!r} is not a procedural peak in pipeline/peaks.json')
        clearance = params.get('clearance', DEFAULT_CLEARANCE)
        if not isinstance(clearance, (int, float)) or isinstance(clearance, bool) or clearance <= 0:
            raise FixError(f'{where}: params.clearance must be a positive number (metres)')
        feather = params.get('feather', DEFAULT_FEATHER)
        if not isinstance(feather, int) or isinstance(feather, bool) or feather < 0 or feather > 16:
            raise FixError(f'{where}: params.feather must be an int in 0..16')
        crown = params.get('crown', DEFAULT_CROWN)
        if not isinstance(crown, int) or isinstance(crown, bool) or crown < 1 or crown > 11:
            raise FixError(f'{where}: params.crown must be an int in 1..11')
        geom = place.get('geometry')
        if geom is None or geom['type'] not in ('LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'):
            raise FixError(f'{where}: geometry must be LineString, MultiLineString, Polygon or MultiPolygon')


def _to_world_coords(coords, crs):
    if crs == 'world':
        return [(float(p[0]), float(p[1])) for p in coords]
    return [ll2xz(float(p[1]), float(p[0])) for p in coords]


def keepout_shape(geometry, crs, clearance):
    """Convert GeoJSON geometry in `crs` to a buffered Shapely keepout polygon in world metres."""
    kind, coords = geometry['type'], geometry['coordinates']
    if kind == 'LineString':
        geom = LineString(_to_world_coords(coords, crs))
    elif kind == 'MultiLineString':
        geom = MultiLineString([_to_world_coords(line, crs) for line in coords])
    elif kind == 'Polygon':
        rings = [_to_world_coords(ring, crs) for ring in coords]
        geom = Polygon(rings[0], rings[1:])
    elif kind == 'MultiPolygon':
        parts = []
        for poly in coords:
            rings = [_to_world_coords(ring, crs) for ring in poly]
            parts.append(Polygon(rings[0], rings[1:]))
        geom = MultiPolygon(parts)
    else:
        raise ValueError(f'Unsupported geometry type: {kind}')
    return geom.buffer(float(clearance))


def moved_faces(faces, shade_cols, apex):
    """Mask of LOD0 faces referencing a shaded column (excluding the shared summit apex)."""
    col_count = len(shade_cols)
    return np.where(faces < apex, shade_cols[faces % col_count], False).any(axis=1)


def lod_positions(entry, lod, data):
    return (np.frombuffer(data, '<i2', lod['vertices']*3, lod['offset']).reshape(-1, 3)/100
            + np.array(entry['center'], dtype=float))


def lod_faces(lod, data):
    return np.frombuffer(data, '<u2', lod['indices'], lod['indexOffset']).reshape(-1, 3)


def compute_ratios(entry, data, keepout, feather=DEFAULT_FEATHER):
    """Per-column radial scale <= 1 keeping every LOD0 ring and adjacent chord outside `keepout`."""
    center = np.array(entry['center'][::2], dtype=float)
    base = lod_positions(entry, entry['lods'][0], data)
    count = (len(base) - 1)//LEVELS[False]
    rings = base[:-1].reshape(LEVELS[False], count, 3)
    floor = float(entry.get('baseHeight', rings[0, :, 1].min()))
    summit = float(entry['center'][1])
    span = max(summit - floor, 1.0)
    lean = base[-1, [0, 2]] - center

    raw = np.ones(count, dtype=float)
    for ring in rings:
        rise = np.clip((ring[:, 1] - floor)/span, 0.0, 1.0)
        axes = center + lean*rise[:, None]**2
        for i in range(count):
            ax, az = float(axes[i, 0]), float(axes[i, 1])
            px, pz = float(ring[i, 0]), float(ring[i, 2])
            seg = LineString([(ax, az), (px, pz)])
            if seg.intersects(keepout):
                full = math.hypot(px - ax, pz - az)
                if full > 1e-3:
                    hit_dist = Point(ax, az).distance(seg.intersection(keepout))
                    raw[i] = min(raw[i], max(0.05, hit_dist/full))

    hit = raw < 0.999
    if not hit.any():
        return np.ones(count, dtype=float)
    # Protect chords between adjacent columns (i, i+1) from clipping across the keepout boundary.
    guarded = np.minimum.reduce([raw, np.roll(raw, 1), np.roll(raw, -1)])
    smoothed = np.minimum(gaussian_filter1d(guarded, 1.5, mode='wrap'), guarded)
    near = np.any([np.roll(hit, k) for k in range(-feather, feather + 1)], axis=0)
    out = np.where(near, smoothed, 1.0)
    return np.where(out > 0.995, 1.0, out)


def set_back_vertices(vertices, center, floor, summit, ratios, far, crown=DEFAULT_CROWN):
    """Scale touched columns towards the peak's leaning axis, keeping far flanks bit-identical."""
    levels = LEVELS[far]
    if far:
        ratios = np.min([np.roll(ratios, k) for k in range(-3, 4)], axis=0)[::4]
    rings = vertices[:-1].reshape(levels, -1, 3).copy()
    lean = vertices[-1, [0, 2]] - center
    span = max(summit - floor, 1.0)
    crown_level = min(levels - 1, 5 if far else crown)
    touched = ratios < 1.0
    inner = None
    for k, ring in enumerate(rings):
        rise = np.clip((ring[:, 1] - floor)/span, 0.0, 1.0)
        axis = center + lean*rise[:, None]**2
        offset = ring[:, [0, 2]] - axis
        reach = np.hypot(*offset.T)
        safe_reach = np.where(reach > 1e-6, reach, 1.0)
        want = reach*ratios if k < crown_level else np.minimum(reach, 0.95*inner)
        inner = np.where(touched, want, reach)
        scale = np.where(reach > 1e-6, inner/safe_reach, 1.0)
        ring[:, [0, 2]] = np.where(touched[:, None], axis + offset*scale[:, None], ring[:, [0, 2]])
    return np.vstack((rings.reshape(-1, 3), vertices[-1:])), touched


class _Tile:
    def __init__(self, world, entry):
        self.entry, self.file = entry, world/entry['file']
        self.origin = entry['x'], entry['z']
        self.box = box(*self.origin, self.origin[0] + CHUNK, self.origin[1] + CHUNK)
        raw = gzip.decompress(self.file.read_bytes())
        nv, ni, size, png, deck = struct.unpack_from('<5I', raw, 4)
        field = lambda at: np.frombuffer(raw, '<i2', 4225, at).reshape(65, 65).copy()
        self.terrain, self.water = field(24), field(8474)
        start = 24 + 16900
        at = start + nv*9 + ni*4
        tail = at + size + png + deck*18
        self.prefix = raw[:24]
        self.middle = raw[24 + 16900:tail]
        self.collision = json.loads(raw[at:at + size])
        self.raw = raw
        self.ground = field(tail) if len(raw) == tail + 8450 else self.terrain.copy()
        self.trees_path = self.file.with_suffix('.trees')
        if self.trees_path.exists():
            traw = gzip.decompress(self.trees_path.read_bytes())
            self.trees = [TREE.unpack_from(traw, pos) for pos in range(0, len(traw), 12)]
        else:
            self.trees = None

    def streets(self):
        polys = [Polygon(np.array(shell)/100 + self.origin,
                         [np.array(ring)/100 + self.origin for ring in holes]).buffer(0)
                 for _, shell, *holes in self.collision[1][0] if len(shell) > 2]
        return shapely.union_all(polys) if polys else Polygon()

    def write(self):
        underlay = self.ground.tobytes() if np.any(self.ground != self.terrain) else b''
        payload = self.prefix + self.terrain.tobytes() + self.water.tobytes() + self.middle + underlay
        changed_glc = payload != self.raw
        if changed_glc:
            self.file.write_bytes(gzip.compress(payload, compresslevel=5, mtime=0))
        changed_trees = False
        if self.trees is not None:
            trees_bytes = b''.join(TREE.pack(*t) for t in self.trees)
            if trees_bytes != gzip.decompress(self.trees_path.read_bytes()):
                self.trees_path.write_bytes(gzip.compress(trees_bytes, compresslevel=9, mtime=0))
                changed_trees = True
        return changed_glc, changed_trees


def _hill_trees(triangles, seed, excluded, veg_cfg):
    """Deterministic slope vegetation matching karst.generate / peak_sites.hill_trees."""
    rng = np.random.default_rng(seed)
    cross = np.cross(triangles[:, 1, :3] - triangles[:, 0, :3], triangles[:, 2, :3] - triangles[:, 0, :3])
    weights = np.array(veg_cfg['weights']['peak'], float)
    weights /= weights.sum()
    species_ids = list(range(len(veg_cfg['species'])))
    area_per_tree = veg_cfg['peakAreaPerTree']
    min_sep = veg_cfg['minSeparation']
    trees, spots = [], []
    for tri, normal, size in zip(triangles, cross, np.linalg.norm(cross, axis=1)/2):
        if size == 0 or tri[:, 6].min() >= 0.5:
            continue
        normal = normal/(2*size)
        for _ in range(rng.poisson(size/area_per_tree)):
            mix = rng.dirichlet([1, 1, 1])
            if mix@tri[:, 6] >= 0.5:
                continue
            x, y, z = mix@tri[:, :3] - 0.3*normal
            if any(math.hypot(x - a, z - b) < min_sep for a, b in spots) or excluded.covers(Point(x, z)):
                continue
            spots.append((x, z))
            kind = species_ids[rng.choice(len(species_ids), p=weights)]
            trees.append((x, z, round(10*y), kind, int(rng.integers(82, 125)), int(rng.integers(256)),
                          int(rng.integers(256)), round(normal[0]*127), round(normal[2]*127)))
    return trees


def _set_overview(world, manifest, heights):
    if not heights:
        return False
    view = manifest['overview']
    left, top, width, depth = manifest['extent']
    step = view['step']
    path = world/view['heights']['file']
    grid = np.fromfile(path, '<i2').reshape(depth//step + 1, width//step + 1)
    changed = False
    for (x, z), value in heights.items():
        if (x - left) % step == 0 and (z - top) % step == 0:
            r, c = (z - top)//step, (x - left)//step
            if grid[r, c] != value:
                grid[r, c] = value
                changed = True
    if changed:
        grid.tofile(path)
        if (world/'opening.bin').exists():
            write_opening(world, manifest)
    return changed


def _sync_peak_sectors(world, manifest, touched_entries, full_data):
    """Copy updated 11-byte vertex blocks into peaks-far.bin and touched peaks-<x>_<z>.bin."""
    peaks = manifest['peaks']
    size = peaks.get('sectorSize')
    if not size or not touched_entries:
        return
    proc = [e for e in peaks['entries'] if not e.get('model')]

    def patch_file(filename, group, coarse):
        path = world/filename
        if not path.exists():
            return
        raw = path.read_bytes()
        heads = 16*len(group)
        body = bytearray(gzip.decompress(raw[heads:]))
        changed = False
        for entry in touched_entries:
            if entry not in group:
                continue
            idx = group.index(entry)
            lods = [entry['lods'][1] if coarse else lod for lod in entry['lods']]
            seen = set()
            for slot, lod in enumerate(lods):
                dest_off = struct.unpack_from('<I', raw, 16*idx + 8*slot + 4)[0]
                if dest_off in seen:
                    continue
                seen.add(dest_off)
                nbytes = lod['vertices']*11
                src = full_data[lod['offset']:lod['offset'] + nbytes]
                if body[dest_off:dest_off + nbytes] != src:
                    body[dest_off:dest_off + nbytes] = src
                    changed = True
        if changed:
            path.write_bytes(raw[:heads] + gzip.compress(bytes(body), compresslevel=6, mtime=0))

    patch_file('peaks-far.bin', proc, True)
    sectors = sorted({(math.floor(e['center'][0]/size), math.floor(e['center'][2]/size)) for e in touched_entries})
    for sx, sz in sectors:
        group = [e for e in proc if (math.floor(e['center'][0]/size), math.floor(e['center'][2]/size)) == (sx, sz)]
        patch_file(f'peaks-{sx}_{sz}.bin', group, False)


def apply(world, fix):
    """Fix step for fixes/peak-setbacks.json (see pipeline/fixes.py)."""
    world = Path(world)
    manifest_path = world/'manifest.json'
    manifest = json.loads(manifest_path.read_text())
    peaks_meta = manifest['peaks']
    peaks_path = world/peaks_meta['file']
    data = bytearray(gzip.decompress(peaks_path.read_bytes()))
    crs = fix.get('crs', 'lonlat')
    base_params = fix.get('params', {})

    catalog = {p['name']: p for p in json.loads(Path(__file__).with_name('peaks.json').read_text())}
    veg_cfg = json.loads(Path(__file__).with_name('vegetation.json').read_text())
    entries_by_name = {e['name']: e for e in peaks_meta['entries'] if not e.get('model')}

    # Phase 1: move vertices of each listed peak in peaks.bin before re-imprinting tiles,
    # so adjacent peaks that both retract (e.g. 辅星山 + 普陀山) see each other's final shape.
    moved_records = []
    for place in fix['places']:
        params = {**base_params, **place.get('params', {})}
        name = params['peak']
        entry = entries_by_name.get(name)
        if entry is None:
            moved_records.append((place['id'], name, None))
            continue
        clearance = float(params.get('clearance', DEFAULT_CLEARANCE))
        feather = int(params.get('feather', DEFAULT_FEATHER))
        crown = int(params.get('crown', DEFAULT_CROWN))
        keepout = keepout_shape(place['geometry'], crs, clearance)
        frozen = bytes(data)
        ratios = compute_ratios(entry, frozen, keepout, feather=feather)
        if not (ratios < 1.0).any():
            moved_records.append((place['id'], name, False))
            continue

        peak_cfg = catalog.get(name, {})
        seed = peak_cfg.get('seed', peak_cfg.get('osm', 0))
        phases = np.random.default_rng(seed).uniform(0, 2*np.pi, 3)
        center = np.array(entry['center'][::2], dtype=float)
        floor = float(entry.get('baseHeight', 150.0))
        summit = float(entry['center'][1])

        old_lod0 = lod_positions(entry, entry['lods'][0], frozen)
        faces0 = lod_faces(entry['lods'][0], frozen)
        near_shaded = None
        shade_cols = None
        for far, lod in zip((False, True), entry['lods']):
            base = lod_positions(entry, lod, frozen)
            count = (len(base) - 1)//LEVELS[far]
            moved, touched = set_back_vertices(base, center, floor, summit, ratios, far, crown=crown)
            shaded = vertex_data(moved, ring_faces(count, LEVELS[far]), summit, phases)
            cm = np.rint((moved - entry['center'])*100)
            if np.abs(cm).max() > 32767:
                raise ValueError(f'{name}: peak outside int16 range')
            n, at = len(base), lod['offset']
            xyz = cm.astype('<i2').tobytes()
            normals = np.rint(shaded[:, 3:6]*127).astype('i1').tobytes()
            rock = np.rint(shaded[:, 6:]*255).astype('u1').tobytes()
            shade = touched | np.roll(touched, 1) | np.roll(touched, -1)
            for v in np.flatnonzero(np.append(np.tile(shade, LEVELS[far]), False)):
                data[at + v*6:at + v*6 + 6] = xyz[v*6:v*6 + 6]
                data[at + n*6 + v*3:at + n*6 + v*3 + 3] = normals[v*3:v*3 + 3]
                data[at + n*9 + v*2:at + n*9 + v*2 + 2] = rock[v*2:v*2 + 2]
            if not far:
                near_shaded, shade_cols = shaded, shade

        moved_face_mask = moved_faces(faces0, shade_cols, len(old_lod0) - 1)
        moved_records.append((place['id'], name, {
            'entry': entry,
            'seed': seed,
            'keepout': keepout,
            'cols': int(np.count_nonzero(ratios < 1.0)),
            'was': old_lod0[faces0],
            'now': near_shaded[faces0],
            'moved_mask': moved_face_mask,
        }))

    active = [rec for rec in moved_records if isinstance(rec[2], dict)]
    if not active:
        notes = [f'{pid}: {"absent" if info is None else "already clear"}' for pid, _, info in moved_records]
        return '; '.join(notes)

    final_peaks = bytes(data)
    packed = gzip.compress(final_peaks, compresslevel=6, mtime=0)
    old_meta = f'"file":"{peaks_meta["file"]}","bytes":{peaks_meta["bytes"]}'
    new_meta = f'"file":"{peaks_meta["file"]}","bytes":{len(packed)}'
    manifest_text = manifest_path.read_text()
    if manifest_text.count(old_meta) != 1:
        raise ValueError('Cannot locate the peaks entry in the manifest')

    # Phase 2: update GL04 terrain, slope trees, and overview heights across all affected tiles
    # before committing peaks.bin / manifest.json, so an interrupted run retries cleanly instead
    # of skipping as "already clear".
    all_old_tris = np.concatenate([info['was'][info['moved_mask']] for _, _, info in active], axis=0)
    minx, minz = float(all_old_tris[:, :, 0].min()), float(all_old_tris[:, :, 2].min())
    maxx, maxz = float(all_old_tris[:, :, 0].max()), float(all_old_tris[:, :, 2].max())
    reach = box(minx - 32, minz - 32, maxx + 32, maxz + 32)
    tiles = [_Tile(world, c) for c in manifest['chunks']
             if reach.intersects(box(c['x'], c['z'], c['x'] + CHUNK, c['z'] + CHUNK))]
    left, top = min(t.origin[0] for t in tiles), min(t.origin[1] for t in tiles)
    cols = (max(t.origin[0] for t in tiles) - left + CHUNK)//GRID + 1
    rows = (max(t.origin[1] for t in tiles) - top + CHUNK)//GRID + 1
    ground = np.zeros((rows, cols), '<i2')
    terrain = np.zeros((rows, cols), '<i2')
    dry = np.zeros((rows, cols), bool)
    for t in tiles:
        t.window = np.s_[(t.origin[1] - top)//GRID:(t.origin[1] - top)//GRID + 65,
                         (t.origin[0] - left)//GRID:(t.origin[0] - left)//GRID + 65]
        ground[t.window] = t.ground
        terrain[t.window] = t.terrain
        dry[t.window] = (t.water == -32768)

    old_grid, new_grid = ground.copy(), ground.copy()
    for _, _, info in active:
        imprint(old_grid, left, top, info['was'])
        imprint(new_grid, left, top, info['now'][:, :, :3])
    # Restrict lowering strictly to dry cells inside loaded tiles so wet cells keep their
    # water surface elevation in both GL04 tiles and overview.i16 / opening.bin.
    lowered = (old_grid > new_grid) & dry

    active_names = {name for _, name, _ in active}
    grid_box = box(left, top, left + (cols - 1)*GRID, top + (rows - 1)*GRID)
    for other in peaks_meta['entries']:
        if other.get('model') or other['name'] in active_names:
            continue
        cx, _, cz = other['center']
        if grid_box.distance(Point(cx, cz)) > 600:
            continue
        lod = other['lods'][0]
        imprint(new_grid, left, top, lod_positions(other, lod, final_peaks)[lod_faces(lod, final_peaks)])

    terrain[lowered] = np.minimum(terrain, new_grid)[lowered]
    for t in tiles:
        wet = t.water != -32768
        t.terrain = np.where(wet, t.terrain, terrain[t.window]).astype('<i2')

    # Slope trees: remove slope trees inside the old moved-face footprint (plus any floating tree in lowered cells),
    # then replant slope trees on the newly sculpted faces outside streets and keepout corridors.
    old_moved_poly = shapely.union_all([Polygon(tri[:, [0, 2]]) for tri in all_old_tris]).buffer(2.0)
    streets = shapely.union_all([t.streets() for t in tiles])
    keepouts = shapely.union_all([info['keepout'] for _, _, info in active])
    excluded = shapely.union_all([streets.buffer(0.45), keepouts])
    grown = []
    for _, _, info in active:
        grown.extend(_hill_trees(info['now'][info['moved_mask']], info['seed'], excluded, veg_cfg))

    trees_removed = 0
    trees_added = 0
    tiles_written = 0
    for t in tiles:
        if t.trees is not None:
            kept = []
            for tree in t.trees:
                x, z, y = t.origin[0] + tree[0]/100, t.origin[1] + tree[1]/100, tree[2]/10
                is_slope = (tree[7] != 0) or (tree[8] != 0)
                gr = min(rows - 1, max(0, round((z - top)/GRID)))
                gc = min(cols - 1, max(0, round((x - left)/GRID)))
                if is_slope and old_moved_poly.covers(Point(x, z)):
                    trees_removed += 1
                    continue
                if lowered[gr, gc] and y > terrain[gr, gc]/10 + 1.0:
                    trees_removed += 1
                    continue
                kept.append(tree)
            for x, z, *rest in grown:
                if t.origin[0] <= x < t.origin[0] + CHUNK and t.origin[1] <= z < t.origin[1] + CHUNK:
                    kept.append((round((x - t.origin[0])*100), round((z - t.origin[1])*100), *rest))
                    trees_added += 1
            t.trees = kept
        glc_changed, trees_changed = t.write()
        if glc_changed or trees_changed:
            tiles_written += 1

    xs, zs = left + GRID*np.arange(cols), top + GRID*np.arange(rows)
    _set_overview(world, manifest, {(int(xs[c]), int(zs[r])): int(terrain[r, c]) for r, c in np.argwhere(lowered)})

    # Commit peak meshes and manifest bytes last so any earlier write failure stays retryable.
    _sync_peak_sectors(world, manifest, [info['entry'] for _, _, info in active], final_peaks)
    peaks_path.write_bytes(packed)
    manifest_path.write_text(manifest_text.replace(old_meta, new_meta))

    parts = [f'{pid}({name}): {info["cols"]} cols' for pid, name, info in active]
    return f'{", ".join(parts)}; {int(np.count_nonzero(lowered))} cells lowered, trees -{trees_removed}/+{trees_added}, {tiles_written} tiles'
