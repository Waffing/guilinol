import unittest

import numpy as np
from shapely.geometry import Point, box

from peak_sites import ANGLES, LEVELS, outline_radii, set_back, setback_ratios


class PeakSiteTest(unittest.TestCase):
    def test_radii_stay_inside_the_outline(self):
        region = box(-100, -40, 60, 40)
        radii = outline_radii(Point(0, 0), region)
        ring = np.column_stack((radii*np.cos(ANGLES), radii*np.sin(ANGLES)))
        self.assertTrue(all(region.buffer(1e-6).covers(Point(p)) for p in ring))
        self.assertGreater(radii.max(), 90)

    def test_summit_must_be_inside(self):
        with self.assertRaises(ValueError):
            outline_radii(Point(500, 0), box(-100, -40, 60, 40))

    def test_setback_only_moves_the_road_side(self):
        park, road = box(-200, -200, 50, 200), box(60, -200, 70, 200)
        radii = np.full(128, 100.)
        ratios = setback_ratios(Point(0, 0), radii, park, road)
        self.assertTrue((ratios[40:89] == 1).all())
        self.assertAlmostEqual(ratios[0], .5)
        scale = np.linspace(1, .1, LEVELS[False])[:, None]
        height = np.repeat(np.linspace(0, 90, LEVELS[False]), 128)
        ring = np.column_stack([(scale*radii*f(ANGLES)).ravel() for f in (np.cos, np.sin)])
        base = np.vstack((np.column_stack((ring[:, 0], height, ring[:, 1])), [0, 100, 0]))
        moved, touched = set_back(base, np.zeros(2), 0, 100, ratios, False)
        self.assertTrue((moved[:-1].reshape(12, 128, 3)[:, ~touched] == base[:-1].reshape(12, 128, 3)[:, ~touched]).all())
        self.assertTrue((moved[:, 0] <= 50+1e-6).all() and (moved[:, 1] == base[:, 1]).all())


if __name__ == '__main__':
    unittest.main()
