import unittest

import numpy as np
from shapely.geometry import Point, box

from peak_sites import ANGLES, outline_radii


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


if __name__ == '__main__':
    unittest.main()
