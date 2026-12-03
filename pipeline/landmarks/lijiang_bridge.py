"""Side spans between the existing GL04 stair landings, OSM ways 264940337/8."""

import sys
from river_girder import build

SPEC = dict(
    id="lijiang_bridge",
    center=(-574, 1911),
    ways=[
        [(-721.8, 1907.8), (-717.4, 1907.8), (-456.9, 1903.7), (-427.2, 1903.8)],
        [(-721.8, 1920), (-717.5, 1919.9), (-456.6, 1914.9), (-427.1, 1914.3)],
    ],
    grade=([0, 193, 238, 295], [151.25, 151.25, 150.64, 150.02]),
    widths=(5.43, 11.3, 17.8),
    trim=(20, 33),
    rail_gaps=[(20, 29)],
    landings=[(20, 1)],
    piers=[82, 177],
)

if __name__ == "__main__":
    build(sys.argv[1], SPEC)
