import unittest

import numpy as np

from west_station_grade import CENTER, COS, SIN, shape


class WestStationGrade(unittest.TestCase):
    def sample(self, across, along, before):
        return shape(CENTER[0]+COS*across+SIN*along, CENTER[1]-SIN*across+COS*along,
                     before,np.array([171.8,170.2]))

    def test_rail_side_unchanged(self):
        self.assertEqual(self.sample(0,-23,168.3),168.3)
        self.assertEqual(self.sample(0,-45,173.2),173.2)

    def test_walks_share_a_landing(self):
        for across in (-16.5,16):
            along = np.arange(32,119,.5)
            heights = self.sample(across,along,169)
            self.assertAlmostEqual(heights[0],171)
            self.assertLessEqual(np.max(np.abs(np.diff(heights)))/.5,1/12)
