"""Southwest entrance, West Lake footbridge and lakeside limestone outcrop."""
import gzip
from pathlib import Path
import struct
import sys

import numpy as np
from shapely.geometry import LineString, Point
import trimesh

from park_roof import add_parts, add_structure, block
from world_surface import Surface

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from common import ll2xz

GATE = np.array(ll2xz(25.2826714, 110.2758051))
BRIDGE = LineString([(-2392.04,-433.53),(-2380.82,-432.90),(-2379.55,-426.77),
                     (-2369.99,-424.71),(-2360.10,-428.51),(-2349.75,-424.71),
                     (-2338.89,-404.39),(-2331.58,-401.44)])


def entrance(surface, datum, level):
    yaw = np.arctan2(3.83,11.31)
    turn = trimesh.transformations.rotation_matrix(yaw,[0,1,0])
    retreat = turn[:3,:3] @ np.array([0,0,-3.75])
    stone, wood = [], []
    for side in (-1,1):
        for cross, forward, width, depth, top in [(4.3,0,.65,.65,4.4),(5.0,2.9,.98,1.15,.8)]:
            local = np.array([side*cross,0,forward]); world = (turn[:3,:3]@local+retreat)[::2]+GATE
            foot = surface.sample(*world)[0]-datum-.08
            if forward: top += foot+.08
            part = block((local[0],(foot+top)/2,forward),(width,top-foot,depth))
            (wood if forward==0 else stone).append(part)
        stone.append(block((side*5,top-.05,2.9),(1.06,.10,1.23)))
        for dx,dy,dz,scales in [(0,.25,2.76,(.24,.25,.30)),(0,.4,2.95,(.20,.30,.19)),
            (0,.61,3.02,(.25,.20,.19)),(0,.58,3.17,(.14,.09,.12)),
            (-.14,.15,3.08,(.075,.17,.09)),(.14,.15,3.08,(.075,.17,.09)),
            (-.14,.04,3.16,(.09,.055,.13)),(.14,.04,3.16,(.09,.055,.13))]:
            lion = trimesh.creation.icosphere(subdivisions=1 if level<2 else 0)
            lion.apply_scale(scales); lion.apply_translation((side*5+dx,top+dy,dz)); stone.append(lion)
    wood.append(block((0,4.45,0),(9.7,.58,.88)))
    for side in (-1,1):
        wood.append(block((side*4.3,4.56,0),(.54,.30,2.36)))
        vertices=[(side*4.3+offset,y,z) for offset in (-.21,.21)
                  for z,y in [(-1.18,4.68),(1.18,4.68),(1.18,5.25),(0,6.14),(-1.18,5.25)]]
        wood.append(trimesh.convex.convex_hull(vertices))
    roofs=[]
    for side in (-1,1):
        slope=block((0,0,0),(11.10,.16,np.hypot(1.88,1.43)))
        slope.apply_transform(trimesh.transformations.rotation_matrix(side*np.arctan2(1.43,1.88),[1,0,0]))
        slope.apply_translation((0,5.43,side*.94)); roofs.append(slope)
    roofs.append(block((0,6.18,0),(11.16,.23,.22)))
    for mesh in [*stone,*wood,*roofs]:
        mesh.apply_transform(turn); mesh.apply_translation(retreat)
    return {'lion_stone':stone,'gate_timber':wood,'roof_tile':roofs}


def bridge(surface, origin, level):
    tile = (-2560,-512)
    raw = gzip.decompress((surface.directory/surface.files[tile]).read_bytes())
    magic, verts, indices, meta, image, count = struct.unpack_from('<4s5I',raw)
    assert magic == b'GL04'
    offset = 24+4*(surface.size//surface.grid+1)**2+verts*9+indices*4+meta+image
    triangles = np.frombuffer(raw,'<i2',count*9,offset).reshape(-1,3,3)/100
    triangles[:,:,[0,2]] += tile
    selected = [tri for tri in triangles if BRIDGE.distance(Point(tri.mean(axis=0)[::2]))<1.0
                and all(BRIDGE.distance(Point(v[::2]))<1.7 for v in tri)]
    if not selected: raise ValueError('Missing West Lake navigation deck')
    parts=[]
    for point in list(BRIDGE.coords)[::2]:
        center=np.asarray(point); nearby=min(selected,key=lambda tri:np.linalg.norm(tri.mean(axis=0)[::2]-center))
        cap=nearby[:,1].mean()-.12
        pier=block((0,0,0),(.82,1,.82))
        for vertex in pier.vertices:
            location=center+vertex[::2]
            vertex[1]=(cap if vertex[1]>0 else surface.sample(*location)[0]-.06)-origin[1]
            vertex[[0,2]]=location-origin[::2]
        parts.append(pier)
    for tri in selected:
        top=tri-origin+[0,.025,0]
        slab=trimesh.Trimesh(np.vstack((top,top-[0,.38,0])),
            [(0,1,2),(3,5,4),(0,3,4),(0,4,1),(1,4,5),(1,5,2),(2,5,3),(2,3,0)],process=False)
        parts.append(slab)
    for first,second in zip(BRIDGE.coords,list(BRIDGE.coords)[1:]):
        start,end=np.array(first),np.array(second); axis=end-start; length=np.linalg.norm(axis)
        normal=np.array([-axis[1],axis[0]])/length
        for side in (-1,1):
            middle=(start+end)/2+side*1.38*normal
            stations=[BRIDGE.project(Point(pos)) for pos in (start,end)]
            heights=[155.66+(157.80-155.66)*dist/BRIDGE.length-origin[1] for dist in stations]
            bar=block((0,0,0),(length,.17 if level<2 else .55,.20))
            bar.vertices[:,1]+=np.interp(bar.vertices[:,0],[-length/2,length/2],heights)+(.60 if level<2 else .31)
            bar.apply_transform(trimesh.transformations.rotation_matrix(-np.arctan2(axis[1],axis[0]),[0,1,0])); bar.apply_translation((middle[0]-origin[0],0,middle[1]-origin[2]));parts.append(bar)
            if level<2:
                for frac in np.linspace(.035,.965,max(2,int(length/(3+level*2)))):
                    pos=start+frac*axis+side*1.38*normal-origin[::2]
                    parts.append(block((pos[0],np.interp(frac,[0,1],heights)+.32,pos[1]),(.22,.68,.22)))
    return parts


def cliff(surface,origin,level):
    axis=np.array([22.5,-9.0]); axis/=np.linalg.norm(axis)
    inland=np.array([-axis[1],axis[0]])
    center=np.array([-2309.1,-410.4])+4.8*inland
    courses=[(0,-.06),(.08,1.98),(.60,2.12),(.65,2.35),(.11,2.42),
             (.33,4.20),(.90,4.30),(.94,4.58),(.38,4.67),(.58,6.60),
             (1.5,6.88),(3.2,6.20),(6.5,3.65),(10.5,-.06)]
    stations=np.linspace(-12,12,(17,13,9)[level]); vertices=[]; faces=[]
    for station in stations:
        front=center+station*axis+inland*(.22*np.sin(station*.81)+.15*np.cos(station*.47))
        taper=np.interp(abs(station),[0,9,12],[1,1,.23]); foot=surface.sample(*front)[0]
        for depth,rise in courses:
            pos=front+inland*depth
            terrain=surface.sample(*pos)[0]
            height=terrain-.06 if rise<0 else max(terrain+.03,foot+rise*taper+.10*np.sin(station*.58+rise*.1))
            vertices.append([pos[0]-origin[0],height-origin[1],pos[1]-origin[2]])
    count=len(courses)
    for col in range(len(stations)-1):
        for row in range(count):
            idx=col*count+row; nxt=col*count+(row+1)%count
            faces.extend([(idx,nxt,idx+count),(nxt,nxt+count,idx+count)])
    for row in range(1,count-1):
        last=(len(stations)-1)*count
        faces.extend([(0,row+1,row),(last,last+row,last+row+1)])
    mesh=trimesh.Trimesh(vertices,faces,process=False); mesh.fix_normals(); return mesh


def build(out):
    scene=trimesh.Scene(); surface=Surface(); datum=surface.sample(*GATE)[0]
    origin=np.array([GATE[0],datum,GATE[1]])
    colors=dict(lion_stone=(167,163,151),gate_timber=(111,83,69),roof_tile=(76,77,78),
                bridge_stone=(161,158,149),limestone_cliff=(173,171,160))
    for level in range(3):
        group=f'lod{level}'; scene.graph.update(frame_to=group,frame_from=scene.graph.base_frame)
        batches=entrance(surface,datum,level); batches['bridge_stone']=bridge(surface,origin,level)
        batches['limestone_cliff']=[cliff(surface,origin,level)]
        add_structure(scene,group,'park_structure',[(colors[slot],batches[slot]) for slot in ('lion_stone','gate_timber','bridge_stone')])
        for slot in ('roof_tile','limestone_cliff'): add_parts(scene,group,slot,colors[slot],batches[slot])
        if level==0: scene.add_geometry(trimesh.util.concatenate([part for batch in batches.values() for part in batch]),node_name='collision_park')
    scene.export(out/'xishan_park.glb')


if __name__=='__main__': build(Path(sys.argv[1]))
