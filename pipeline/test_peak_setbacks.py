"""Unit tests for pipeline/peak_setbacks.py (IDOK-734)."""
import gzip
import json
import struct
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import numpy as np
from shapely.geometry import LineString, Point, Polygon

import fixes
import karst
import peak_sectors
import peak_setbacks


def _synthetic_world(with_sectors=False):
    """Build a minimal valid 1-tile GL04 + PK02 world with one peak overlapping a corridor."""
    folder = Path(tempfile.mkdtemp())
    center = [128.0, 220.0, 128.0]
    floor = 155.0
    angles = np.arange(128)*2*np.pi/128
    # Base radius 50 m everywhere, bulging out to 120 m along +x (col 0) so it crosses x=200.
    radii = np.full(128, 50.0) + 70.0*np.maximum(0.0, np.cos(angles))**6
    peak_cfg = {'name': '辅星山', 'target': 220.0, 'shoulder': 0.58, 'taper': 0.11, 'seed': 42}
    ground_at = lambda xs, zs: np.full_like(np.asarray(xs, float), floor)
    skirt_at = lambda xs, zs: np.full_like(np.asarray(xs, float), floor)
    phases = np.random.default_rng(42).uniform(0, 2*np.pi, 3)

    payload = bytearray(b'PK02')
    lods = []
    near_tris = None
    for far in (False, True):
        vdata, faces = karst.mesh(center[0], center[2], peak_cfg, ground_at, skirt_at, angles, radii, floor, phases, far)
        idx_off = len(payload)
        payload.extend(faces.tobytes())
        vtx_off = len(payload)
        cm = np.rint((vdata[:, :3] - center)*100).astype('<i2')
        norms = np.rint(vdata[:, 3:6]*127).astype('i1')
        attrs = np.rint(vdata[:, 6:]*255).astype('u1')
        payload.extend(cm.tobytes() + norms.tobytes() + attrs.tobytes())
        lods.append({'offset': vtx_off, 'vertices': len(vdata), 'indices': int(faces.size), 'indexOffset': idx_off})
        if not far:
            near_tris = vdata[faces, :3]

    peaks_bytes = gzip.compress(bytes(payload), compresslevel=6, mtime=0)
    (folder/'peaks.bin').write_bytes(peaks_bytes)

    underlay = np.full((65, 65), int(floor*10), '<i2')
    terrain = underlay.copy()
    karst.imprint(terrain, 0, 0, near_tris)
    water = np.full((65, 65), -32768, '<i2')
    # Mark a wet cell directly on an overview.i16 sample point (world (224, 128) -> tile row 32, col 56)
    # inside the retracted bulge: water surface 155.2 m, submerged lakebed 153.2 m.
    water[32, 56] = 1552
    terrain[32, 56] = 1532
    underlay[32, 56] = 1532
    # Also mark an interior non-overview wet cell (208, 128) -> row 32, col 52.
    water[32, 52] = 1520
    terrain[32, 52] = 1480
    underlay[32, 52] = 1480

    collision = json.dumps([[], [[], [], []]], separators=(',', ':')).encode()
    header = struct.pack('<4s5I', b'GL04', 0, 0, len(collision), 0, 0)
    glc_raw = header + terrain.tobytes() + water.tobytes() + collision + underlay.tobytes()
    glc_gz = gzip.compress(glc_raw, compresslevel=5, mtime=0)
    (folder/'0_0.glc').write_bytes(glc_gz)

    # Plant three trees:
    # 1. slope tree on the retracted +x bulge at (220, 128) (must be removed);
    # 2. slope tree on the untouched west back-flank near summit cap at (110, 128) (must stay even when col 0 moves);
    # 3. flat ground tree far away at (20, 20) (must stay).
    tree_buf = (
        peak_setbacks.TREE.pack(22000, 12800, 2050, 2, 100, 0, 0, 60, 0)
        + peak_setbacks.TREE.pack(11000, 12800, 2160, 2, 100, 0, 0, -50, 0)
        + peak_setbacks.TREE.pack(2000, 2000, 1550, 2, 100, 0, 0, 0, 0)
    )
    (folder/'0_0.trees').write_bytes(gzip.compress(tree_buf, compresslevel=9, mtime=0))

    # overview.i16 (step=32): dry bulge sample at (192, 128) -> [4, 6] has peak height;
    # wet bulge sample at (224, 128) -> [4, 7] holds water surface 1552 (display = where(wet, water, terrain)).
    overview = np.full((9, 9), int(floor*10), '<i2')
    overview[4, 6] = terrain[32, 48]  # dry cell (192, 128), raised by peak before setback
    overview[4, 7] = 1552             # wet cell (224, 128), must remain water level 1552
    overview.tofile(folder/'overview.i16')

    manifest = {
        'version': 4,
        'extent': [0, 0, 256, 256],
        'bbox': [25.27, 110.29, 25.29, 110.31],
        'overview': {'step': 32, 'heights': {'file': 'overview.i16'}, 'texture': {'file': 'overview.png'}},
        'chunks': [{'x': 0, 'z': 0, 'file': '0_0.glc', 'bytes': len(glc_gz)}],
        'peaks': {
            'file': 'peaks.bin',
            'bytes': len(peaks_bytes),
            'entries': [{'name': '辅星山', 'center': center, 'baseHeight': floor, 'lods': lods}],
        },
    }
    if with_sectors:
        peak_sectors.write_peak_sectors(folder, manifest['peaks'])
    (folder/'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, separators=(',', ':')) + '\n')
    return folder


class PeakSetbacksTest(unittest.TestCase):
    def test_check_validates_catalog_and_params(self):
        good = {
            'fix': 'peak-setbacks',
            'class': 'B',
            'step': 'peak_setbacks',
            'summary': '示例',
            'crs': 'world',
            'places': [{
                'id': 'p1',
                'issue': 'IDOK-734',
                'note': '测试',
                'geometry': {'type': 'LineString', 'coordinates': [[200, 80], [200, 180]]},
                'params': {'peak': '辅星山', 'clearance': 8.0},
            }],
        }
        fixes.validate(good, 'peak-setbacks')
        peak_setbacks.check(good)

        for bad_params in [
            {'peak': ''},
            {'peak': '不存在的山'},         # typo / unknown peak
            {'peak': '象鼻山'},             # model peak, not procedural PK02
            {'peak': '辅星山', 'clearance': 0},
            {'peak': '辅星山', 'feather': -1},
            {'peak': '辅星山', 'crown': 12},
        ]:
            bad = json.loads(json.dumps(good))
            bad['places'][0]['params'] = bad_params
            with self.assertRaises(fixes.FixError):
                peak_setbacks.check(bad)

    def test_keepout_shape_multipolygon_with_holes(self):
        # MultiPolygon with 2 holes in first polygon and 1 hole in second polygon.
        geom = {
            'type': 'MultiPolygon',
            'coordinates': [
                [
                    [[0, 0], [100, 0], [100, 100], [0, 100], [0, 0]],
                    [[10, 10], [30, 10], [30, 30], [10, 30], [10, 10]],
                    [[60, 60], [80, 60], [80, 80], [60, 80], [60, 60]],
                ],
                [
                    [[200, 0], [260, 0], [260, 60], [200, 60], [200, 0]],
                    [[220, 20], [240, 20], [240, 40], [220, 40], [220, 20]],
                ],
            ],
        }
        shape = peak_setbacks.keepout_shape(geom, 'world', 0.0)
        self.assertTrue(shape.contains(Point(5, 5)))
        self.assertTrue(shape.contains(Point(205, 5)))
        self.assertFalse(shape.contains(Point(20, 20)))
        self.assertFalse(shape.contains(Point(70, 70)))
        self.assertFalse(shape.contains(Point(230, 30)))

    def test_moved_faces_excludes_shared_apex_on_col0(self):
        faces = karst.ring_faces(128, 12)
        apex = 12*128
        shade = np.zeros(128, dtype=bool)
        shade[0] = True
        mask = peak_setbacks.moved_faces(faces, shade, apex)
        # Cap triangles are the last 128 faces: only the 2 touching col 0 (i=0 and i=127) may be marked, not all 128.
        cap_marked = int(np.count_nonzero(mask[-128:]))
        self.assertEqual(cap_marked, 2)
        # Total faces touching col 0 across 11 ring bands (2 quads * 2 tris = 44) + 2 cap tris = 46.
        self.assertEqual(int(np.count_nonzero(mask)), 46)

    def test_apply_clears_corridor_preserves_wet_overview_and_back_flank(self):
        folder = _synthetic_world(with_sectors=True)
        fix = {
            'fix': 'peak-setbacks',
            'class': 'B',
            'step': 'peak_setbacks',
            'summary': '测试退让',
            'crs': 'world',
            'places': [{
                'id': 'corridor-x200',
                'issue': 'IDOK-734',
                'note': '清出 x=200 通道',
                'geometry': {'type': 'LineString', 'coordinates': [[200, 40], [200, 220]]},
                'params': {'peak': '辅星山', 'clearance': 10.0, 'feather': 3},
            }],
        }
        corridor = LineString([(200, 40), (200, 220)]).buffer(10.0)
        summary = peak_setbacks.apply(folder, fix)
        self.assertIn('corridor-x200(辅星山)', summary)

        # 1. Both LOD0 and LOD1 vertices clear the corridor; sector packs match peaks.bin byte-for-byte.
        manifest = json.loads((folder/'manifest.json').read_text())
        entry = manifest['peaks']['entries'][0]
        pdata = gzip.decompress((folder/'peaks.bin').read_bytes())
        for lod in entry['lods']:
            pts = peak_setbacks.lod_positions(entry, lod, pdata)
            faces = peak_setbacks.lod_faces(lod, pdata)
            for tri in pts[faces]:
                self.assertFalse(Polygon(tri[:, [0, 2]]).intersects(corridor.buffer(-0.05)))
        sector_raw = (folder/'peaks-0_0.bin').read_bytes()
        sector_body = gzip.decompress(sector_raw[16:])
        for slot, lod in enumerate(entry['lods']):
            dest_off = struct.unpack_from('<I', sector_raw, 8*slot + 4)[0]
            nbytes = lod['vertices']*11
            self.assertEqual(sector_body[dest_off:dest_off + nbytes], pdata[lod['offset']:lod['offset'] + nbytes])
        far_raw = (folder/'peaks-far.bin').read_bytes()
        far_body = gzip.decompress(far_raw[16:])
        far_off = struct.unpack_from('<I', far_raw, 4)[0]
        lod1 = entry['lods'][1]
        self.assertEqual(far_body[far_off:far_off + lod1['vertices']*11], pdata[lod1['offset']:lod1['offset'] + lod1['vertices']*11])

        # 2. Dry terrain at (192, 128) & (200, 128) dropped to underlay 155.0 m; wet cells untouched.
        glc = gzip.decompress((folder/'0_0.glc').read_bytes())
        terrain = np.frombuffer(glc, '<i2', 4225, 24).reshape(65, 65)
        self.assertEqual(int(terrain[32, 48]), 1550)
        self.assertEqual(int(terrain[32, 50]), 1550)
        self.assertEqual(int(terrain[32, 52]), 1480)
        self.assertEqual(int(terrain[32, 56]), 1532)

        # 3. overview.i16: dry sample (192, 128) dropped to 1550, while wet sample (224, 128) kept water level 1552!
        overview = np.fromfile(folder/'overview.i16', '<i2').reshape(9, 9)
        self.assertEqual(int(overview[4, 6]), 1550)
        self.assertEqual(int(overview[4, 7]), 1552)

        # 4. Trees: retracted +x slope tree removed; untouched west summit slope tree & ground tree preserved!
        traw = gzip.decompress((folder/'0_0.trees').read_bytes())
        trees = [peak_setbacks.TREE.unpack_from(traw, pos) for pos in range(0, len(traw), 12)]
        self.assertFalse(any(t[0] == 22000 and t[1] == 12800 for t in trees))
        self.assertTrue(any(t[0] == 11000 and t[1] == 12800 for t in trees))
        self.assertTrue(any(t[0] == 2000 and t[1] == 2000 for t in trees))
        for t in trees:
            self.assertFalse(corridor.covers(Point(t[0]/100, t[1]/100)))

        # 5. Direct second run is a byte-exact no-op.
        before_bytes = {p.name: p.read_bytes() for p in folder.iterdir() if p.is_file()}
        second = peak_setbacks.apply(folder, fix)
        self.assertIn('already clear', second)
        after_bytes = {p.name: p.read_bytes() for p in folder.iterdir() if p.is_file()}
        self.assertEqual(before_bytes, after_bytes)

    def test_interrupted_tile_write_leaves_peaks_uncommitted_and_retryable(self):
        folder = _synthetic_world(with_sectors=True)
        fix = {
            'fix': 'peak-setbacks',
            'class': 'B',
            'step': 'peak_setbacks',
            'summary': '中断重试测试',
            'crs': 'world',
            'places': [{
                'id': 'corridor-x200',
                'issue': 'IDOK-734',
                'note': '模拟落盘中断',
                'geometry': {'type': 'LineString', 'coordinates': [[200, 40], [200, 220]]},
                'params': {'peak': '辅星山', 'clearance': 10.0, 'feather': 3},
            }],
        }
        orig_peaks = (folder/'peaks.bin').read_bytes()
        orig_manifest = (folder/'manifest.json').read_text()

        # Fail while writing overview.i16 (after tile write): peaks.bin and manifest.json must stay intact.
        with mock.patch.object(peak_setbacks, '_set_overview', side_effect=OSError('disk full')):
            with self.assertRaises(OSError):
                peak_setbacks.apply(folder, fix)
        self.assertEqual((folder/'peaks.bin').read_bytes(), orig_peaks)
        self.assertEqual((folder/'manifest.json').read_text(), orig_manifest)

        # Retry succeeds instead of silently returning "already clear", and updates overview + peaks.
        summary = peak_setbacks.apply(folder, fix)
        self.assertIn('corridor-x200(辅星山)', summary)
        overview = np.fromfile(folder/'overview.i16', '<i2').reshape(9, 9)
        self.assertEqual(int(overview[4, 6]), 1550)
        self.assertEqual(int(overview[4, 7]), 1552)


if __name__ == '__main__':
    unittest.main()
