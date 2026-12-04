"""Bake a shared railway gallery and clip the original GL04 triangles at its walls."""
import gzip
import json
import math
import struct

import numpy as np
from shapely import LineString, Point, Polygon, box, constrained_delaunay_triangles
from shapely.geometry.polygon import orient

from check_rail_section_tracks import load_tracks
from features import points


def unit(v):
    return v / np.linalg.norm(v)


def triangles(poly):
    for tri in constrained_delaunay_triangles(poly).geoms:
        yield np.array(orient(tri, sign=-1).exterior.coords[:3])


def bake(world, manifest, surface, ids):
    ways = load_tracks(set(ids))
    axes = [LineString(points(ways[w])) for w in ids]
    lines = [np.array(l.coords) for l in axes]
    start, end = (np.mean([l[i] for l in lines], axis=0) for i in (0, -1))
    forward = unit(end-start)
    across = forward[::-1]*[-1, 1]
    # Use the outside portal plane at each end and the mean of the two local tangents.
    ends = []
    for a, b, choose in [(0, 1, min), (-2, -1, max)]:
        tangent = unit(sum(unit(l[b]-l[a]) for l in lines))
        ends.append((tangent, choose(l[0 if a==0 else -1] @ tangent for l in lines)))
    lateral = np.vstack(lines) @ across
    inside = (min(lateral)-4.05, max(lateral)+4.05)
    def corners(left,right):
        return np.array([np.linalg.solve([normal,across],[k,d])
                         for normal,k,d in [(ends[0][0],ends[0][1],left),
                                            (ends[1][0],ends[1][1],left),
                                            (ends[1][0],ends[1][1],right),
                                            (ends[0][0],ends[0][1],right)]])
    left,right = inside
    footprint = Polygon(corners(left-.35,right+.35))
    excavation = Polygon(corners(left-.175,right+.175))
    tiles = []
    rails = []
    for tile in manifest['chunks']:
        origin = np.array([tile['x'],tile['z']])
        bounds = box(*origin,*(origin+256))
        if not footprint.intersects(bounds):
            continue
        path = world/tile['file']
        raw = gzip.decompress(path.read_bytes())
        v,i,n = struct.unpack_from('<3I',raw,4)
        offset = 16924+9*v+4*i
        collision = json.loads(raw[offset:offset+n])
        grid,_,step = surface.tile(tuple(origin))
        grid = grid.copy()
        for idx,cm in collision[6]:
            grid.flat[idx] = cm/100
        for row in collision[4]:
            if not row[7]&2:
                continue
            p,q = origin+np.array(row[0:2])/100,origin+np.array(row[3:5])/100
            if any(max(line.distance(Point(r)) for r in (p,q)) < .002 for line in axes):
                rails.extend([(p,row[2]/100),(q,row[5]/100)])
                row[7] |= 128
                row[8] = 0
        tiles.append((tile,origin,bounds,grid,step,path,raw,offset,n,collision))
    if not rails:
        raise ValueError('Gallery has no encoded railway')
    soffit = math.ceil((max(y for _,y in rails)+7.52)*100)/100
    floor = min(y for _,y in rails)-.55
    bottom = min(floor,min(grid.min() for _,_,_,grid,*_ in tiles))-.55
    portal_levels = [min(h for point,h in rails if abs(point@normal-k)<2) for normal,k in ends]
    for tile,origin,bounds,grid,step,path,raw,offset,n,collision in tiles:
        shell = []
        def local(p,y):
            return [round(p[0]-origin[0],6),round(y,6),round(p[1]-origin[1],6)]
        def prism(poly,low,high):
            for tri in triangles(poly.intersection(bounds)):
                shell.extend(local(p,high) for p in tri)
                shell.extend(local(p,low) for p in reversed(tri))
            ring = list(orient(poly,sign=1).exterior.coords)
            for a,b in zip(ring,ring[1:]):
                line = LineString([a,b]).intersection(bounds)
                if line.length < 1e-7:
                    continue
                p,q = line.coords[0],line.coords[-1]
                shell.extend([local(p,low),local(p,high),local(q,high),
                              local(p,low),local(q,high),local(q,low)])
        prism(footprint,soffit,soffit+.35)
        for a,b in [(left-.35,left),(right,right+.35)]:
            prism(Polygon(corners(a,b)),bottom,soffit)
        terrain = []
        side = len(grid)
        for j in range(side-1):
            for i in range(side-1):
                k = j*side+i
                for ids3 in [(k,k+side,k+1),(k+side,k+side+1,k+1)]:
                    xy = origin+step*np.array([(idx%side,idx//side) for idx in ids3])
                    face = Polygon(xy)
                    inner = face.intersection(excavation)
                    if inner.area < 1e-9:
                        continue
                    ys = grid.ravel()[list(ids3)]
                    slope = np.linalg.solve(xy[1:]-xy[0],ys[1:]-ys[0])
                    new = []
                    for poly,cut in [(face.difference(excavation),False),(inner,True)]:
                        for tri in triangles(poly):
                            for p in tri:
                                y = ys[0]+(p-xy[0])@slope
                                # Preserve the existing portal grade. A 12 per mille
                                # descending bound from each end stays below both rails.
                                cap = max([floor]+[level-.55-.0121*abs(p@normal-k)
                                          for (normal,k),level in zip(ends,portal_levels)])
                                new.append(local(p,min(y,cap) if cut else y))
                    terrain.append([ids3,new])
        gallery = tile.setdefault('railGallery', dict(shell=[], terrain=[]))
        gallery['shell'].extend(shell)
        gallery['terrain'].extend(terrain)
        packed = json.dumps(collision,separators=(',',':')).encode()
        path.write_bytes(gzip.compress(raw[:12]+struct.pack('<I',len(packed))
                         +raw[16:offset]+packed+raw[offset+n:],mtime=0))
        tile['bytes'] = path.stat().st_size
    from gallery_vegetation import inspect_vegetation
    inspect_vegetation(world, manifest, footprint, axes, remove=True)
    records = []
    for wid,line,coords in zip(ids,axes,lines):
        offsets = []
        for (normal,k),i,j in zip(ends,[0,-1],[1,-2]):
            offsets.append(abs((coords[i]@normal-k)/(unit(coords[j]-coords[i])@normal)))
        records.append(dict(way=wid,startK=0,endK=line.length,portalExtensionsM=offsets))
    return dict(tracks=records,footprint=list(footprint.exterior.coords),innerCorners=corners(left,right).tolist(),
                wallBottomM=bottom,soffitM=soffit,roofM=soffit+.35)
