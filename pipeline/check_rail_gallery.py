"""Verify the finished shared box against both track strips and their 20 m approaches."""
import argparse
import json
import subprocess
from pathlib import Path

import numpy as np
from shapely import LineString, Point, Polygon, STRtree, box, get_coordinates, union_all
from shapely.geometry import mapping

from check_rail_section_tracks import tile_rails
from common import ll2xz, load_osm
from features import area, points

ROOT = Path(__file__).resolve().parents[1]


def check(world, gallery=None):
    m = json.loads((world/'manifest.json').read_bytes())
    g = gallery if gallery is not None else m['railGallery']
    shape = Polygon(g['footprint'])
    near = shape.buffer(24)
    rails, shell = [], []
    for t in m['chunks']:
        origin = np.array([t['x'],t['z']])
        if not near.intersects(box(*origin,*(origin+256))):
            continue
        for ax,az,h,bx,bz,bh,_,flags,*_ in tile_rails(world,t):
            p,q = origin+np.array([ax,az])/100,origin+np.array([bx,bz])/100
            if near.intersects(LineString([p,q])):
                rails.append((p,q,h/100,bh/100,flags))
        if t.get('railGallery'):
            tris = np.array(t['railGallery']['shell']).reshape(-1,3,3)
            tris[:,:,[0,2]] += origin
            shell.extend(tri for tri in tris if near.covers(Point(tri[:, ::2].mean(axis=0))))
    top = max(v[:,1].max() for v in shell)
    bottom = min(v[:,1].min() for v in shell)
    horizontal = [v for v in shell if np.ptp(v[:,1])<1e-6]
    lid = union_all([Polygon(v[:,::2]) for v in horizontal if abs(v[0,1]-top)<1e-6])
    soffit = g['soffitM']
    ceiling = union_all([Polygon(v[:,::2]) for v in horizontal if abs(v[0,1]-soffit)<1e-6])
    assert lid.buffer(.00001).covers(shape) and ceiling.buffer(.00001).covers(shape)
    walls = [LineString(v[:,::2]).convex_hull for v in shell if np.ptp(v[:,1])>1
             and Polygon(v[:,::2]).area<1e-8]
    wall = union_all(walls)
    encoded = set()
    for p,q,h,bh,flags in rails:
        if flags&128:
            encoded.update([tuple(p),tuple(q)])
    assert encoded
    # For a linear triangle and a linear rail chord, the extremum is on an overlap vertex.
    raw = subprocess.check_output([ROOT/'node_modules/.bin/tsx',ROOT/'scripts/approach-faces.ts',world,'--with-ground'],
                                  input=json.dumps([near.bounds]).encode())
    terrain = []
    for row in raw.splitlines():
        role,vs=json.loads(row)
        if role=='terrain' and Polygon(np.array(vs)[:,::2]).area>1e-8:
            terrain.append(np.array(vs))
    faces=[Polygon(v[:,::2]) for v in terrain]
    tree=STRtree(faces)
    def levels(i,coords):
        a,b,c=terrain[i]
        slope=np.linalg.solve(np.array([(b-a)[::2],(c-a)[::2]]),[b[1]-a[1],c[1]-a[1]])
        return a[1]+(coords-a[::2])@slope
    # The exterior foot of either wall must reach the actual triangulated surface.
    side = list(shape.exterior.coords)
    embed = float('inf')
    for a,b in [(side[0],side[1]),(side[2],side[3])]:
        edge=LineString([a,b])
        for i in tree.query(edge,predicate='intersects'):
            coords=get_coordinates(edge.intersection(faces[i]))
            embed=min(embed,float(levels(i,coords).min()-bottom))
    assert embed>=.5
    rail_ids={t['way'] for t in g['tracks']}
    elements=load_osm()
    features=[]
    ways={e['id']:e for e in elements if e['type']=='way'}
    axes={w:LineString(points(ways[w])) for w in rail_ids}
    portal_points=[Point(l.coords[i]) for l in axes.values() for i in (0,-1)]
    audited=[]
    for p,q,h,bh,flags in rails:
        axis=LineString([p,q])
        if not flags&128 and min(axis.distance(pt) for pt in portal_points)>20:
            continue
        strip=axis.buffer(3.7,cap_style='flat')
        maximum=-float('inf')
        for i in tree.query(strip,predicate='intersects'):
            coords=get_coordinates(strip.intersection(faces[i]))
            sign=levels(i,coords)-(h+(coords-p)@(q-p)/np.dot(q-p,q-p)*(bh-h))
            maximum=max(maximum,float(sign.max()))
        lateral=strip.distance(wall)
        overlap=get_coordinates(strip.intersection(ceiling))
        clearance=None
        if len(overlap):
            clearance=float(soffit-max(h+(overlap-p)@(q-p)/np.dot(q-p,q-p)*(bh-h)))
        assert maximum<=.05 and lateral>=.3 and (clearance is None or clearance>=7.5),(p,maximum,lateral,clearance)
        if flags&128:
            assert ceiling.buffer(.001).covers(strip.intersection(shape))
        audited.append(dict(start=p.tolist(),end=q.tolist(),rail=[h,bh],gallery=bool(flags&128),
                            groundMinusRailM=maximum,wallMarginM=lateral,ceilingClearanceM=clearance))
    # Check every encoded join in both 40 m portal windows, including tile seams.
    joins = {}
    for p,q,a,b,_ in rails:
        for xy,h in [(p,a),(q,b)]:
            if min(Point(xy).distance(pt) for pt in portal_points) <= 20.001:
                joins.setdefault(tuple(np.round(xy,4)), []).append(h)
    for xy,levels_at_join in joins.items():
        assert len(levels_at_join)>=2 and np.ptp(levels_at_join)<.00001,(xy,levels_at_join)
    seams=[]
    for w,line in axes.items():
        for idx in [0,-1]:
            location=np.array(line.coords[idx])
            at=[(h,bool(flags&128)) for p,q,a,b,flags in rails for xy,h in [(p,a),(q,b)]
                if np.linalg.norm(xy-location)<.002]
            assert len(at)==2 and sum(s for _,s in at)==1 and abs(at[0][0]-at[1][0])<.00001,(w,at)
            seams.append(dict(way=w,k=0 if idx==0 else line.length,stepM=abs(at[0][0]-at[1][0])))
    for e in elements:
        if e['type']=='node':
            geom=Point(ll2xz(e['lat'],e['lon']))
        elif e['type']=='way':
            pts=points(e)
            if len(pts)<2:continue
            geom=area(e) if len(pts)>=4 and pts[0]==pts[-1] else LineString(pts)
        elif e.get('tags',{}).get('type')=='multipolygon':
            geom=area(e)
        else:
            geom=union_all([LineString(points(m)) for m in e.get('members',[]) if len(points(m))>=2])
        if geom.is_empty or geom.distance(shape)>.000001:continue
        hit=geom.intersection(shape)
        if hit.is_empty:hit=geom.intersection(shape.buffer(.000001))
        sample=hit.representative_point()
        xy=np.array(sample.coords[0])
        if e.get('tags',{}).get('railway')=='rail':
            r=min(rails,key=lambda r:LineString(r[:2]).distance(sample))
            line=LineString(r[:2])
            elevation=r[2]+(r[3]-r[2])*line.project(sample,normalized=True)
        else:
            hits=tree.query(sample,predicate='intersects')
            elevation=max(float(levels(i,xy)) for i in hits)
        features.append(dict(type=e['type'],id=e['id'],tags=e.get('tags',{}),intersection=mapping(hit),
                             sample=xy.tolist(),surfaceM=elevation,roofMinusSurfaceM=top-elevation))
    return dict(shell=g,maximumGroundMinusRailM=max(r['groundMinusRailM'] for r in audited),
                minimumWallMarginM=min(r['wallMarginM'] for r in audited),
                minimumClearanceM=min(r['ceilingClearanceM'] for r in audited if r['ceilingClearanceM'] is not None),minimumEmbedM=embed,
                portalSteps=seams,portalWindowJoins=len(joins),maximumPortalWindowStepM=max(np.ptp(v) for v in joins.values()),
                intersections=features,chords=audited)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('world',type=Path)
    world = parser.parse_args().world
    manifest = json.loads((world/'manifest.json').read_bytes())
    reports = [check(world, gallery) for gallery in manifest.get('railGalleries', [manifest['railGallery']])]
    print(json.dumps(reports[0] if len(reports) == 1 else reports,indent=2,ensure_ascii=False))
