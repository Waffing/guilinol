"""Open north gate aligned to the mapped roof, not a solid gatehouse."""
import numpy as np
from scenic_model import Site
from south_shell import prism, export


def rectangle(offset, width, depth):
    along = np.array([.9977,.0677])
    across = along[::-1]*[-1,1]
    return [along*(offset+width*east/2)+across*(depth*south/2)
            for east,south in [(-1,-1),(1,-1),(1,1),(-1,1)]]


def build(level):
    for offset in (-11.8,11.8):
        yield 'stone',prism(rectangle(offset,1.5,4.5),lambda x,z:site.floor(x,z)-.10,lambda *_:4.4),True
    yield 'canopy',prism(rectangle(0,25.8,6.0),lambda *_:4.4,lambda *_:4.8),True
    if level==0:
        yield 'coping',prism(rectangle(0,25.9,6.1),lambda *_:4.8,lambda *_:4.91),False


if __name__=='__main__':
    site=Site('guiyi_north_gate')
    export('guiyi_north_gate',dict(stone=(148,145,139),canopy=(110,110,104),coping=(95,94,90)),build,vertex_colors=True)
