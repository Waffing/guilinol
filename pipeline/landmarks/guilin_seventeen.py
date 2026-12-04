"""桂林市第十七中学 (`way/683286833`) — OSM-level campus (IDOK-895, 口径 A as IDOK-80).

Campus outline, running track and tennis courts are OSM geometry. OSM maps no buildings here and Overture only has
small fragments, so the footprints are traced from Esri World Imagery (z19) and un-leaned (roofs sit about
0.9 m per storey south of the wall foot in that image); see docs/layout/guilin-seventeen.md. Floors and colours
are estimates. The closed generalized gate sits on 铁西中路 where the image shows the forecourt between the two
south blocks. No guard post, turnstile, camera, building-use label or interior.
"""
from shapely.geometry import Polygon

from osm_campus import build_campus, palette, signs
from school_kit import export_school_glb

PALETTE = palette(wall_main='#ece6d8', wall_accent='#a95a48', win_frame='#5d7a96', roof_tile='#70767d')
SIGNS = signs('桂林市第十七中学', 'Guilin No.17 Middle School', '十七中')

# OSM way/683286833 inset 0.8 m, cut back where two neighbouring houses straddle the mapped line.
_CAMPUS = Polygon([(-50.54, -112.11), (-58.15, -105.57), (-57.35, -37.52), (-58.42, 0.86), (-61.13, 40.89),
                   (-69.05, 78.14), (-46.27, 79.73), (-46.27, 114.82), (57.41, 114.96), (58.81, 19.59),
                   (54.4, -117.69)])
_NEIGHBOURS = [
    Polygon([(-49.28, 94.8), (-45.98, 69.56), (-65.31, 67.05), (-68.6, 92.29)]),     # Overture 352b5067
    Polygon([(63.51, -87.72), (55.04, -87.47), (55.73, -64.17), (64.22, -64.43)]),   # Overture 61401239
]
_ring = _CAMPUS.difference(_NEIGHBOURS[0].buffer(.6, join_style=2)).difference(_NEIGHBOURS[1].buffer(.6, join_style=2))
FENCE_RING = [(round(x, 2), round(z, 2)) for x, z in _ring.exterior.coords][:-1]
GATE_EDGE = ((57.41, 114.96), (-46.27, 114.82))   # faces 铁西中路
GATE_T = 0.554                                     # local x ≈ 0, the forecourt between the south blocks


def _traced(x0, x1, z0, z1, floors):
    """Roof outline read off the image, moved back onto the wall foot."""
    dx, dz = .15 * floors, -.9 * floors
    return [(round(x0 + dx, 2), round(z0 + dz, 2)), (round(x1 + dx, 2), round(z0 + dz, 2)),
            (round(x1 + dx, 2), round(z1 + dz, 2)), (round(x0 + dx, 2), round(z1 + dz, 2))]


# (id, floors, ring). Ids are traced: imagery-only blocks, no OSM or Overture footprint to match.
BUILDINGS = [
    ('traced:north', 4, _traced(-46, 48, -100, -90, 4)),          # north range of the courtyard block
    ('traced:northwest', 4, _traced(-46, -26.5, -90, -85.5, 4)),
    ('traced:west-link', 3, _traced(-26, -21, -85.5, -56, 3)),    # narrow west side of the courtyard
    ('traced:west-annex', 3, _traced(-45, -27, -77, -64, 3)),
    ('traced:east-link', 3, _traced(24.5, 29.5, -89, -56, 3)),
    ('traced:east', 4, _traced(30, 52.5, -89, -60, 4)),
    ('traced:south-west', 3, _traced(-43, 9.5, -55, -44.5, 3)),  # south range, ends at the domed stair
    ('traced:south-east', 3, _traced(10.5, 51, -55, -46, 3)),
    ('traced:middle', 3, _traced(-40, -3, -20, -1, 3)),           # block between the round plaza and the courts
    ('traced:hall-north', 2, _traced(-58, -48.5, 22, 37.5, 2)),
    ('traced:hall', 2, _traced(-58, -40.5, 38, 67, 2)),           # blue-roofed hall west of the courts
    ('traced:street-west', 3, _traced(-45.5, -5, 92, 108, 3)),    # 铁西中路 frontage, west of the gate
    ('traced:street-east', 3, _traced(5, 55, 92, 108, 3)),        # 铁西中路 frontage, east of the gate
]

# OSM relation/20195649: oval plus the east straight running on to the south end (partly under tree cover).
_TRACK_OUTER = [(35.76, -22.03), (33.06, -22.36), (30.31, -22.31), (27.75, -22.05), (25.23, -21.47), (21.94, -20.48),
                (18.48, -18.72), (14.57, -15.87), (11.26, -12.51), (9.2, -9.19), (8.03, -6.73), (7.48, -4.99),
                (7.05, -2.44), (7.91, 53.96), (8.57, 56.0), (9.86, 58.14), (11.39, 60.67), (13.66, 63.34),
                (17.08, 66.13), (19.36, 67.58), (22.5, 69.03), (25.98, 69.96), (29.56, 70.34), (31.63, 70.5),
                (34.91, 70.15), (38.63, 69.16), (42.24, 67.42), (45.72, 64.92), (48.81, 62.21), (49.02, 80.23),
                (57.2, 80.14), (56.82, -19.79), (49.86, -19.6), (50.22, -13.12), (47.98, -15.51), (45.23, -17.81),
                (42.35, -19.66), (40.25, -20.62)]
_TRACK_INNER = [(14.13, -1.13), (15.19, -4.06), (16.5, -6.58), (18.55, -9.51), (21.32, -11.79), (24.03, -13.41),
                (26.81, -14.46), (30.17, -15.04), (32.71, -15.16), (36.14, -14.79), (38.58, -13.95), (41.41, -12.11),
                (44.22, -9.02), (46.46, -5.68), (48.09, -2.34), (48.91, 2.29), (48.92, 3.28), (49.57, 47.16),
                (48.66, 50.42), (47.3, 53.73), (44.58, 57.13), (42.04, 59.93), (39.25, 61.63), (37.61, 62.51),
                (35.33, 63.26), (33.18, 63.75), (30.83, 63.91), (27.11, 63.5), (23.78, 62.45), (20.92, 60.83),
                (19.12, 59.11), (17.54, 57.06), (16.01, 54.48), (14.94, 52.45), (13.88, 49.04), (13.71, 46.81),
                (13.63, 45.7), (13.47, 2.85)]
TRACKS = [('relation/20195649', _TRACK_OUTER, [_TRACK_INNER])]

# OSM tennis courts south of the track; basketball courts traced (OSM maps none). The infield keeps turf, so the
# OSM soccer and badminton markings inside it are not drawn as separate courts.
PITCHES = [
    ('way/1476029948', 'tennis', [(14.79, 71.38), (14.88, 89.17), (24.46, 89.12), (24.37, 71.33)]),
    ('way/1476029949', 'tennis', [(26.69, 71.21), (26.78, 89.0), (36.36, 88.95), (36.27, 71.16)]),
    ('way/1476029950', 'tennis', [(38.45, 71.21), (38.54, 89.0), (48.12, 88.95), (48.03, 71.16)]),
    ('traced:court-1', 'basketball', [(-46.7, 5), (-31.8, 5), (-31.8, 33), (-46.7, 33)]),
    ('traced:court-2', 'basketball', [(-26.4, 5), (-11.5, 5), (-11.5, 33), (-26.4, 33)]),
    ('traced:court-3', 'basketball', [(-26.4, 37.5), (-11.5, 37.5), (-11.5, 66), (-26.4, 66)]),
]


def build(b):
    build_campus(b, fence=FENCE_RING, gate_edge=GATE_EDGE, gate_t=GATE_T, buildings=BUILDINGS, tracks=TRACKS,
                 pitches=PITCHES, floor_h=3.4, court_surface='court_a', pave_cut=True,
                 slab_courts=True)


if __name__ == '__main__':
    export_school_glb('guilin_seventeen', PALETTE, SIGNS, build, seed=2895)
