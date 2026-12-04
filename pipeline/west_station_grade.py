"""Grade only the forecourt between the hall and the drop-off loop."""
import numpy as np

from road_grading import eval_bspline_grid


CENTER = (-3775.81539390778, -8558.02301961002)
COS, SIN = .94674309, .32198994
ROAD_CONTACTS = ((-3750.1,-8431.5), (-3719.4,-8442.0))
ROAD_DISTANCE = 128.0
PLATFORM_END = 45.0


def frame(east, south):
    east, south = east-CENTER[0], south-CENTER[1]
    return east*COS-south*SIN, east*SIN+south*COS


def shape(east, south, original, contacts):
    across, along = frame(east, south)
    level = np.clip(np.mean(contacts),168.17,171.97)
    end = contacts[0]+np.clip((across+16.5)/32.5,0,1)*(contacts[1]-contacts[0])
    progress = np.clip((along-PLATFORM_END)/(ROAD_DISTANCE-PLATFORM_END),0,1)
    target = level+progress*(end-level)
    blend = (np.clip((along-1)/12,0,1)*np.clip((ROAD_DISTANCE+4-along)/10,0,1)
             *np.clip((40-abs(across))/12,0,1))
    return original+blend*(target-original)


def grade(terrain, original, wet, left, top, spacing, controls):
    east, south = np.array(ROAD_CONTACTS).T
    columns = np.rint((east-left)/spacing).astype(int)
    rows = np.rint((south-top)/spacing).astype(int)
    contacts = np.maximum(original[rows,columns]/10,eval_bspline_grid(controls,left,top,east,south))
    level = float(np.clip(np.mean(contacts),168.17,171.97))
    if np.max(np.abs(contacts-level))/(ROAD_DISTANCE-PLATFORM_END) > 1/12:
        raise ValueError(f'West station approaches require another landing: {contacts}')
    columns = np.arange(int((-3832-left)//spacing), int((-3672-left)//spacing)+1)
    rows = np.arange(int((-8576-top)//spacing), int((-8412-top)//spacing)+1)
    window = np.ix_(rows,columns)
    east, south = np.meshgrid(left+columns*spacing,top+rows*spacing)
    for field in (terrain, original):
        graded = np.rint(shape(east,south,field[window]/10,contacts)*10)
        field[window] = np.where(wet[window],field[window],graded)
    return round(level,2)


def pave(output, manifest, palette):
    from shapely import Polygon, STRtree
    from service_streets import bake_footprints
    corners = [(-21,30),(21,30),(21,122),(-21,122)]
    plaza = Polygon([(CENTER[0]+COS*across+SIN*along,CENTER[1]-SIN*across+COS*along)
                     for across,along in corners])
    count = bake_footprints(output,manifest,palette,STRtree([plaza]),sidewalk=True)
    fit_walk_surface(output,manifest)
    seat_walk_props(output, manifest)
    return count


def seat_walk_props(output, manifest):
    import gzip
    import struct
    from landmarks.world_surface import Surface
    from seam_streets import Streets

    streets = Streets(Surface(output, manifest))
    for tile in manifest['chunks']:
        if tile['x'] not in (-3840,-3584) or tile['z'] not in (-8704,-8448):
            continue
        path = (output/tile['file']).with_suffix('.trees')
        if not path.is_file():
            continue
        payload = bytearray(gzip.decompress(path.read_bytes()))
        changed = False
        for offset in range(0,len(payload),12):
            east,south,height = struct.unpack_from('<HHh',payload,offset)
            east,south = tile['x']+east/100,tile['z']+south/100
            support,kinds = streets.at(east,south)
            if 1 in kinds and not -.5 <= height/10-support <= .2:
                struct.pack_into('<h',payload,offset+4,round(support*10))
                changed = True
        if changed:
            path.write_bytes(gzip.compress(payload,mtime=0))


def fit_walk_surface(output, manifest):
    import gzip
    import json
    import struct
    from landmarks.world_surface import Surface
    from seam_streets import Streets

    streets = Streets(Surface(output,manifest))
    contacts = np.array([streets.at(*position)[0] for position in ROAD_CONTACTS])
    for tile in manifest['chunks']:
        east,south = tile['x'], tile['z']
        if east not in (-3840,-3584) or south not in (-8704,-8448):
            continue
        file = output/tile['file']
        payload = gzip.decompress(file.read_bytes())
        vertices,indices,length = struct.unpack_from('<3I',payload,4)
        offset = 16924+9*vertices+4*indices
        data = json.loads(payload[offset:offset+length])
        controls = data[1][5]
        if not controls:
            continue
        base,values = controls
        knots = (np.array(values).reshape(35,35)+base)/1000
        xx,zz = np.meshgrid(east+(np.arange(35)-1)*8,south+(np.arange(35)-1)*8)
        _,along = frame(xx,zz)
        weight = np.clip((116-along)/16,0,1)
        target = shape(xx,zz,knots,contacts)
        fitted = np.rint((knots+weight*np.minimum(0,target-knots))*1000).astype(int)-base
        if np.array_equal(fitted.ravel(),values):
            continue
        controls[1] = fitted.ravel().tolist()
        encoded = json.dumps(data,separators=(',',':')).encode()
        file.write_bytes(gzip.compress(payload[:12]+struct.pack('<I',len(encoded))+payload[16:offset]
                                       +encoded+payload[offset+length:],mtime=0))
        tile['bytes'] = file.stat().st_size
