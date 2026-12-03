"""Validate the packed station and the north bore profiles against a baked world."""
from pathlib import Path
import gzip
import json
import struct
import sys

import numpy as np
from shapely import LineString, Polygon, box, make_valid, union_all
from shapely.affinity import translate

sys.path.insert(0, str(Path(__file__).parent/'landmarks'))
from audit_grounding import measurements
from guilin_north_station import BORES, CENTER, NAME
from road_tunnels import corridor_underpasses
from world_surface import LandmarkSurface, Surface
from common import load_osm
from features import area


def overlap(directory, manifest):
    shell = area(next(row for row in load_osm() if row['type']=='relation' and row['id']==6792962))
    intersections = []
    for tile in manifest['chunks']:
        east, south = tile['x'], tile['z']
        if not shell.intersects(box(east,south,east+256,south+256)):
            continue
        raw = gzip.decompress((directory/tile['file']).read_bytes())
        vertices, indices, length = struct.unpack_from('<3I', raw, 4)
        start = 24+16900+9*vertices+4*indices
        streets = json.loads(raw[start:start+length])[1]
        paths = streets[0][:streets[11][0]] if len(streets)>11 and streets[11] else streets[0]
        local = translate(shell,-east,-south)
        for kind, outer, *holes in paths:
            if kind in (0,5):
                pavement = make_valid(Polygon(np.array(outer)/100,[np.array(loop)/100 for loop in holes]))
                intersections.append(translate(local.intersection(pavement),east,south))
    return union_all(intersections).area


def check(directory=None):
    world = Surface(directory) if directory else Surface()
    height = lambda east,south: world.sample(east,south)[0]
    world.entries.setdefault(NAME, dict(position=[CENTER[0],round(height(*CENTER),2),CENTER[1]],rotation=0))
    surface = LandmarkSurface(world,NAME)
    model = Path(__file__).resolve().parents[1]/'public/landmarks'/f'{NAME}.glb'
    rows, *_ = measurements(model,surface)
    failures = [row for row in rows if row['status']=='fail']
    assert rows and not failures, failures[:3]
    if directory:
        manifest=json.loads((Path(directory)/'manifest.json').read_text())
        bores=[item for item in manifest['tunnels'] if item['way'] in BORES]
        assert any(entry['id']==NAME for entry in manifest['landmarks'])
        overlap_m2 = overlap(Path(directory),manifest)
        print(json.dumps(dict(stationCarriagewayOverlapM2=overlap_m2)))
        assert overlap_m2 < .01, overlap_m2
    else:
        bores = [row for row in corridor_underpasses(box(-500,-6000,0,-5400),height) if row['way'] in BORES]
    assert {entry['way'] for entry in bores} == set(BORES)
    corridors = []
    max_grade = 0
    for bore in bores:
        assert not bore['openCut'] and bore['approach']==0
        path = LineString([(east,south) for east,_,south in bore['portals']]); corridors.append(path.buffer(bore['halfWidth'],cap_style='flat'))
        for distance, floor in bore['stations']:
            ground = height(*path.interpolate(distance).coords[0])
            if bore['approach'] <= distance <= bore['length']-bore['approach']:
                assert ground-floor >= bore['clearance'], (distance,ground-floor)
        stations, floors = np.asarray(bore['stations']).T
        tangent=np.subtract(path.coords[-1],path.coords[0])/path.length
        lateral=np.array([-tangent[1],tangent[0]])*bore['halfWidth']
        for end in (bore['approach'],bore['length']-bore['approach']):
            left,right=np.asarray(path.interpolate(end).coords[0])+np.array([-lateral,lateral])
            floor=np.interp(end,stations,floors)
            assert min(height(*left),height(*right))-floor>=bore['clearance'], (end,left,right,floor)
        max_grade = max(max_grade,float(np.max(abs(np.diff(floors)/np.diff(stations)))))
        assert abs(floors[0]-bore['portals'][0][1]) < .001 and abs(floors[-1]-bore['portals'][1][1]) < .001
        if directory:
            roof = max(floors)+bore['clearance']
            margins = []
            for tile in manifest['chunks']:
                east,south = tile['x'],tile['z']
                if not corridors[-1].intersects(box(east,south,east+256,south+256)):
                    continue
                raw=gzip.decompress((Path(directory)/tile['file']).read_bytes())
                vertices,indices,size=struct.unpack_from('<3I',raw,4)
                start=16924+9*vertices+4*indices
                for bottom,_,loops,*_ in json.loads(raw[start:start+size])[0]:
                    shape=Polygon(np.asarray(loops[0])/100,[np.asarray(loop)/100 for loop in loops[1:]])
                    if corridors[-1].intersects(translate(shape,east,south)):
                        margins.append(bottom/10-roof)
            assert margins and min(margins)>0,margins
            print(f"Bore {bore['way']} roof to packed building base: {min(margins):.3f}m minimum")
    assert not corridors[0].intersects(corridors[1])
    print(json.dumps(dict(bearingComponents=len(rows),groundingFailures=len(failures),bores=len(bores),maxGrade=max_grade)))


if __name__ == '__main__':
    check(sys.argv[1] if len(sys.argv)>1 else None)
