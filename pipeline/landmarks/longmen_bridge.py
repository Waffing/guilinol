"""OSM ways 474001446/7, stations west to east in metres."""

import sys
from river_girder import build

SPEC = dict(
    id="longmen_bridge",
    center=(4062, 6755),
    ways=[
        [(3744.4, 6913), (3786.9, 6894), (4102.3, 6729.9), (4303.8, 6620.2), (4376, 6572.3)],
        [(3752.7, 6928.8), (3795.3, 6909), (4111.7, 6743.3), (4311.1, 6637.4), (4387.5, 6589.7)],
    ],
    grade=([0, 720], [146.08, 146.64]),
    widths=(8.1, 8.5, 10.8),
    trim=(2, 2),
    crossings=[(487, 521)],
    rail_gaps=[(482, 521)],
    landings=[(487, -1), (521, 1)],
    spandrel=True,
    piers=[350, 456],
)

if __name__ == "__main__":
    build(sys.argv[1], SPEC)
