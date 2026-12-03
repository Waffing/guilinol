"""Bake east-square pavement into native GL04 street batches, before ramp clipping."""
from shapely import Polygon, STRtree, make_valid, union_all

from common import load_osm
from features import area
from service_streets import bake_footprints

# Open middle of the square, kept free of trees.
COURT = Polygon([(-235,-5728),(-207,-5758),(-148,-5766),(-152,-5702),(-239,-5687)])
# The square south of the station axis; its planted trees stay.
SOUTH = Polygon([(-235,-5713.5),(-152,-5702),(-172,-5655),(-177,-5613),(-232.4,-5620.4),(-240.8,-5679.3)])


def bake(output, manifest, palette):
    rows = load_osm()
    elements = {row['id']: row for row in rows if row['id'] in (6792962, 692420989)}
    # Esri World Imagery, 110.294–110.302 E / 25.328–25.335 N, see docs/layout/guilin-north-station.md.
    court = COURT.union(SOUTH)
    bay = Polygon([(-142,-5750),(-138,-5747),(-140,-5725),(-144,-5722)])
    bounds = court.union(area(elements[692420989])).envelope.buffer(5)
    buildings = []
    for row in rows:
        if 'building' in row.get('tags',{}) and row.get('bounds',{}).get('minlat',0)>25.32:
            shape = area(row)
            if shape.intersects(bounds):
                buildings.append(make_valid(shape))
    vehicles = union_all([area(elements[692420989]), bay]).difference(union_all(buildings))
    bake_footprints(output, manifest, palette, STRtree([vehicles]))
    bake_footprints(output, manifest, palette, STRtree([court.difference(vehicles)]), sidewalk=True,
                    protected=STRtree([area(elements[6792962])]))
