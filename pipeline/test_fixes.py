"""Format checks for pipeline/fixes/*.json and the bakedFixes marker (IDOK-931)."""
import copy
import json
import unittest

import fixes
from test_peak_setbacks import PeakSetbacksTest  # noqa: F401 (discovered by unittest)


def place(**extra):
    base = {'id': 'demo-place', 'issue': 'IDOK-1', 'note': '示例', 'osm': 'way/1'}
    base.update(extra)
    return base


def fix(**extra):
    base = {'fix': 'demo', 'class': 'B', 'step': 'bridge_landings', 'summary': '示例', 'places': [place()]}
    base.update(extra)
    return base


class FixFilesTest(unittest.TestCase):
    def test_repository_files_are_valid_and_registered(self):
        self.assertEqual(fixes.check(), sorted(p.stem for p in fixes.DIR.glob('*.json')))
        self.assertLessEqual(fixes.ANCHORED, set(fixes.check()))

    def test_valid_shapes(self):
        fixes.validate(fix(), 'demo')
        poly = {'type': 'Polygon', 'coordinates': [[[110.28, 25.28], [110.29, 25.28], [110.29, 25.29], [110.28, 25.28]]]}
        fixes.validate(fix(places=[place(geometry=poly)]), 'demo')
        world = {'type': 'LineString', 'coordinates': [[-549.07, -3299.77], [-559.26, -3244.98]]}
        fixes.validate(fix(crs='world', places=[place(geometry=world, tiles=['101_42'], params={'width': 3})]), 'demo')
        fixes.validate(fix(**{'class': 'A'}, params={'minWidth': 1.9}, places=[]), 'demo')

    def test_rejects(self):
        bad = [
            fix(fix='other'),                                   # name mismatch
            fix(**{'class': 'C'}),                              # C stays in the client
            fix(step='no_such_step'),
            fix(places=[]),                                     # B without places
            fix(places=[place(), place()]),                     # duplicate id
            fix(places=[place(id='Demo_Place')]),
            fix(places=[place(issue='#12')]),
            fix(places=[place(note='')]),
            fix(places=[{'id': 'x', 'issue': 'IDOK-1', 'note': 'n'}]),   # no geometry, no osm
            fix(places=[place(geometry={'type': 'Point', 'coordinates': [25.28, 110.3]})]),  # lat/lon swapped
            fix(places=[place(geometry={'type': 'Point', 'coordinates': [-549.0, -3299.0]})]),  # metres as lonlat
            fix(places=[place(colour='red')]),                  # unknown key
            fix(extra=1),
        ]
        for case in bad:
            with self.subTest(case=json.dumps(case, ensure_ascii=False)[:120]):
                with self.assertRaises(fixes.FixError):
                    fixes.validate(copy.deepcopy(case), 'demo')

    def test_marker_keeps_manifest_bytes(self):
        text = '{"version":4,"chunks":[{"file":"0_0.glc","bytes":12}]}\n'
        once = fixes.mark_baked(text, 'block-lifts')
        self.assertEqual(once, '{"version":4,"chunks":[{"file":"0_0.glc","bytes":12}],"bakedFixes":["block-lifts"]}\n')
        twice = fixes.mark_baked(once, 'bridge-landings')
        self.assertEqual(fixes.baked(twice), ['block-lifts', 'bridge-landings'])
        self.assertEqual(fixes.mark_baked(twice, 'block-lifts'), twice)
        self.assertEqual(twice.replace(',"bakedFixes":["block-lifts","bridge-landings"]', ''), text)


class VergeNotchTest(unittest.TestCase):
    def test_close_once(self):
        import verge_notches
        notch = fixes.load('verge-notches')['places'][0]['params']
        verge = [4, [[4616, 18665], [3927, 21035], [4139, 21096], notch['ends'][1], notch['verge'][1],
                     notch['verge'][0], notch['ends'][0], [4827, 18727]]]
        cycle = [5, [notch['ends'][0], notch['cycle'][0], notch['cycle'][1], notch['ends'][1],
                     [4139, 21096], [4422, 21196], [5051, 19031], [4827, 18727]]]
        rows = [[1, 0, 0, 0, 30]]
        paths, decor, changed = verge_notches.close([verge, cycle], rows, notch)
        self.assertTrue(changed)
        self.assertEqual([len(p[1]) for p in paths], [6, 6])
        self.assertEqual([d[0] for d in decor[1:]], [5, 5, 5, 5])
        again = verge_notches.close(paths, decor, notch)
        self.assertEqual(again, (paths, decor, False))
        self.assertEqual(verge_notches.close([verge], rows, notch), ([verge], rows, False))


if __name__ == '__main__':
    unittest.main()


class EditorStepsTest(unittest.TestCase):
    """landmark-moves and map-marks, the two fixes the world editor writes (IDOK-932)."""

    def world(self, manifest):
        import tempfile
        from pathlib import Path
        folder = Path(tempfile.mkdtemp())
        (folder/'manifest.json').write_text(json.dumps(manifest, separators=(',', ':'))+'\n')
        return folder

    def test_landmark_move(self):
        import landmark_moves
        from common import xz2ll
        solid = [[1.0, 9.0, [[110.0, 200.0], [100.0, 210.0]]]]
        folder = self.world({'version': 4, 'landmarks': [
            {'id': 'demo_hall', 'position': [100.0, 150.0, 200.0], 'rotation': 0, 'solid': solid},
            {'id': 'other', 'position': [0.0, 0.0, 0.0], 'rotation': 0}]})
        lat, lon = xz2ll(110.0, 205.0)
        move = fix(fix='landmark-moves', step='landmark_moves', places=[
            place(id='demo-hall', osm=None, geometry={'type': 'Point', 'coordinates': [lon, lat]},
                  params={'landmark': 'demo_hall', 'rotation': 90, 'dy': -0.5}),
            place(id='gone', osm=None, geometry={'type': 'Point', 'coordinates': [lon, lat]}, params={'landmark': 'gone'})])
        for p in move['places']:
            del p['osm']
        fixes.validate(move, 'landmark-moves')
        summary = landmark_moves.apply(folder, move)
        self.assertIn('not in this pack: gone', summary)
        manifest = json.loads((folder/'manifest.json').read_text())
        hall, other = manifest['landmarks']
        self.assertAlmostEqual(hall['position'][0], 110.0, places=3)
        self.assertAlmostEqual(hall['position'][2], 205.0, places=3)
        self.assertEqual(hall['position'][1], 149.5)
        self.assertEqual(hall['rotation'], 90.0)
        # (10, 0) local east, turned 90° about y → (0, -10): ten metres north of the new anchor
        self.assertEqual(hall['solid'][0][:2], [0.5, 8.5])
        self.assertAlmostEqual(hall['solid'][0][2][0][0], 110.0, places=1)
        self.assertAlmostEqual(hall['solid'][0][2][0][1], 195.0, places=1)
        self.assertEqual(other['position'], [0.0, 0.0, 0.0])

    def test_landmark_move_cap(self):
        import landmark_moves
        entry = {'id': 'far', 'position': [0.0, 0.0, 0.0], 'rotation': 0}
        with self.assertRaises(landmark_moves.MoveError):
            landmark_moves.move_entry(entry, 80.0, 0.0)

    def test_map_marks(self):
        import map_marks
        folder = self.world({'version': 4, 'marks': [{'id': 'stale'}]})
        marks = fix(fix='map-marks', step='map_marks', places=[
            place(id='photo-1', geometry={'type': 'Point', 'coordinates': [110.29, 25.28]},
                  params={'kind': 'photo', 'name': ' 象山 ', 'yaw': 370})])
        del marks['places'][0]['osm']
        fixes.validate(marks, 'map-marks')
        self.assertEqual(map_marks.apply(folder, marks), 'marks: photo 1')
        (mark,) = json.loads((folder/'manifest.json').read_text())['marks']
        self.assertEqual((mark['id'], mark['kind'], mark['name'], mark['yaw'], mark['radius']), ('photo-1', 'photo', '象山', 10.0, 6.0))
        self.assertAlmostEqual(mark['z'], 0.0, places=1)
        bad = copy.deepcopy(marks)
        bad['places'][0]['params']['kind'] = 'weapon'
        with self.assertRaises(map_marks.MarkError):
            map_marks.marks(bad)


class LegacyHiddenTest(unittest.TestCase):
    def test_fix_matches_client_table(self):
        from pathlib import Path
        table = json.loads((Path(__file__).parents[1]/'web/src/legacy-hidden.json').read_text())
        fix = fixes.load('legacy-hidden')
        self.assertEqual({p['params']['landmark']: p['params']['parts'] for p in fix['places']}, table)

    def test_marks_matching_seeds_only(self):
        import gzip
        import struct
        import tempfile
        from pathlib import Path
        import legacy_hidden_parts
        folder = Path(tempfile.mkdtemp())
        parts = json.dumps([[[0, 0, [], 1, 1, 11], [0, 0, [], 1, 1, 22], [0, 0, [], 1, 1, 33]], []]).encode()
        head = b'GL04' + struct.pack('<3I', 0, 0, len(parts)) + bytes(8 + 16900)
        (folder/'0_0.glc').write_bytes(gzip.compress(head + parts))
        manifest = {'landmarks': [{'id': 'late'}], 'chunks': [{'x': 0, 'z': 0, 'file': '0_0.glc', 'bytes': 9}]}
        (folder/'manifest.json').write_text(json.dumps(manifest, separators=(',', ':')))
        fix = {'places': [{'params': {'landmark': 'late', 'parts': {'0,0': [[0, 11], [1, 99], [2, 33]]}}},
                          {'params': {'landmark': 'absent', 'parts': {'0,0': [[1, 22]]}}}]}
        self.assertEqual(legacy_hidden_parts.apply(folder, fix), '2 parts hidden in 1 tiles')
        text = (folder/'manifest.json').read_text()
        self.assertIn('"file":"0_0.glc","bytes":9,"hiddenParts":[0,2]}', text)
        legacy_hidden_parts.apply(folder, fix)
        self.assertEqual((folder/'manifest.json').read_text(), text)
