import gzip
import json
import math
import tempfile
import unittest
from collections import defaultdict
from pathlib import Path

from shapely.geometry import Point
from shapely.prepared import prep

from traffic_parking import bake_parking

NODES = {1: dict(x=-100, z=0), 2: dict(x=0, z=0), 3: dict(x=100, z=0), 4: dict(x=0, z=60)}


def bake(links):
    """Parked cars along 1-2-3, with `links` as every street drawn; traffic only uses 1-2-3."""
    arms = defaultdict(set)
    for start, end in links:
        arms[start].add(end)
        arms[end].add(start)
    segments = [(a, b, 10, {}, 'residential', 1, 1.5, 5) for a, b in ((1, 2), (2, 1), (2, 3), (3, 2))]
    with tempfile.TemporaryDirectory() as folder:
        output = Path(folder)
        (output/'vehicles.bin').write_bytes(gzip.compress(b'{"cars":[]}'))
        bake_parking(output, segments, arms, [], NODES, prep(Point(1e6, 1e6).buffer(1)), lambda x, z, way: 0)
        return [row for path in (output/'roads/parking').glob('*.json.gz')
                for row in json.loads(gzip.decompress(path.read_bytes()))]


class ParkingJunctions(unittest.TestCase):
    def test_street_closed_to_traffic_still_makes_a_junction(self):
        # 2-4 is inside a quiet zone, so traffic has no segment for it (IDOK-596: 乐群路 / 太平路 / 四会路).
        rows = bake([(1, 2), (2, 3), (2, 4)])
        self.assertTrue(rows)
        self.assertTrue(all(math.hypot(row[0], row[2]) > 18 for row in rows))

    def test_a_bend_is_not_a_junction(self):
        rows = bake([(1, 2), (2, 3)])
        self.assertTrue(any(math.hypot(row[0], row[2]) < 18 for row in rows))


if __name__ == '__main__':
    unittest.main()
