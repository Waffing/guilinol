import unittest

import numpy as np

from common import ll2xz
from landmarks.bailong_footbridge import AXIS, CROSS, WIDTH, deck, soffit, DATUM


class BailongTest(unittest.TestCase):
    def test_span_matches_osm_way(self):
        north = ll2xz(25.2519789,110.2805978)
        south = ll2xz(25.2517719,110.2806618)
        np.testing.assert_allclose(np.subtract(south,north), AXIS, atol=.001)

    def test_landings_and_continuous_slope(self):
        for fraction, ground in ((0,[147.84,148.02,148.13]),(1,[143.30,143.34,143.41])):
            for offset,height in zip((-WIDTH/2,0,WIDTH/2),ground):
                point = AXIS*(fraction-.5)+CROSS*offset
                self.assertLess(abs(deck(*point)+DATUM-height),.3)
        heights = [deck(*(AXIS*(fraction-.5))) for fraction in np.linspace(0,1,17)]
        self.assertTrue(np.all(np.diff(heights)<0))
        self.assertLess(np.max(abs(np.diff(heights)))/(np.linalg.norm(AXIS)/16),.33)
        self.assertTrue(all(soffit(*(AXIS*fraction)) < deck(*(AXIS*fraction)) for fraction in (-.5,0,.5)))
