import json
import unittest
from pathlib import Path

from railway_parking import BRIDGE, CAR_RADIUS_M, LEVEL, TUNNEL, Corridors

STYLE = json.loads(Path(__file__).with_name('railway-style.json').read_bytes())


def corridor(flags, y=10.0):
    return Corridors([(0, 0, y, 100, 0, y, flags)], STYLE)


class RailwayParkingTest(unittest.TestCase):
    def test_at_grade_track_clears_three_metres_past_the_outer_rail(self):
        reach = STYLE['gauge']/2 + STYLE['headWidth'] + 3
        track = corridor(0)
        self.assertTrue(track.blocked(50, reach+CAR_RADIUS_M-.1, CAR_RADIUS_M, 10))
        self.assertFalse(track.blocked(50, reach+CAR_RADIUS_M+.1, CAR_RADIUS_M, 10))

    def test_cars_on_a_viaduct_go_and_cars_under_it_stay(self):
        bridge = corridor(BRIDGE, y=18)
        self.assertTrue(bridge.blocked(50, 0, CAR_RADIUS_M, 18))
        self.assertFalse(bridge.blocked(50, 0, CAR_RADIUS_M, 10))

    def test_off_bridge_track_on_another_level_keeps_the_car(self):
        self.assertFalse(corridor(0, y=10).blocked(50, 0, CAR_RADIUS_M, 18))

    def test_tunnels_never_block(self):
        self.assertFalse(corridor(TUNNEL).blocked(50, 0, CAR_RADIUS_M, 10))
        self.assertEqual(corridor(TUNNEL).rail_heights(50, 0, 1.1), [])

    def test_level_crossing_blocks_on_the_paving(self):
        self.assertTrue(corridor(LEVEL).blocked(50, 1, CAR_RADIUS_M, 10))

    def test_sidewalk_slots_record_rail_heights_for_the_renderer(self):
        # Bridge track is recorded too; the street worker compares it with the slot's rendered level.
        self.assertEqual(corridor(BRIDGE, y=18).rail_heights(50, 1, 1.1), [18])
        self.assertEqual(corridor(0, y=10).rail_heights(50, 9, 1.1), [])


if __name__ == '__main__':
    unittest.main()
