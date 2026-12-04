"""Static, unmarked twin-engine transport exhibit. No flight behaviour."""
import trimesh
from south_shell import export, prism


def oval(center, radii, level):
    mesh = trimesh.creation.icosphere(subdivisions=2 if level == 0 else 1)
    mesh.apply_scale(radii)
    mesh.apply_translation(center)
    return mesh


def build(level):
    yield 'skin', oval((0,2.55,0),(1.65,1.7,9.8),level), True
    for sign in [-1,1]:
        wing = [(sign*x,z) for x,z in [(1,-3.1),(14.4,.1),(14.1,1.8),(1,2.2)]]
        yield 'skin', prism(wing,lambda *_: 2.0,lambda *_: 2.25),True
        tail = [(sign*x,z) for x,z in [(.3,6.5),(5.3,8.2),(5,9.2),(.3,8.8)]]
        yield 'skin', prism(tail,lambda *_: 2.5,lambda *_: 2.72),True
        yield 'cowling', oval((sign*4.6,2.35,-2.5),(.85,.94,1.9),level), True
        yield 'tyre', oval((sign*4.6,.88,-1.9),(.4,.98,.98),level), True
    yield 'skin', oval((0,3.5,7.8),(.22,2.3,1.7),level), True
    yield 'tyre', oval((0,.27,7.9),(.26,.71,.71),level), True


if __name__ == '__main__':
    export('flying_tigers_transport',dict(skin=(138,140,132),cowling=(108,109,100),tyre=(49,48,46)),build,vertex_colors=True,include_normals=True)
