"""Format checks for pipeline/fixes/*.json and the bakedFixes marker (IDOK-931)."""
import copy
import json
import unittest

import fixes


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
