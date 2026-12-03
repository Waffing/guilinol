"""Old Lijiang Road hall, not the newer Lingui convention centre."""
import json
from pathlib import Path

from south_shell import box, prism, export

OUTLINE = json.loads(Path(__file__).with_name('jiatianxia_outline.json').read_text())


def build(level):
    grade = {(east,south):height for east,south,height in OUTLINE}
    ring = list(grade)
    yield 'facade', prism(ring,lambda x,z: grade[x,z]-.12,lambda x,z:15),True
    yield 'roof', prism(ring,lambda x,z:15,lambda x,z:15.5),False
    for center in (-81,0,81):
        yield 'roof',box((center,17,0),(72,3,108)),False
    if level < 2:
        for left,right in zip(ring,ring[1:]+ring[:1]):
            dx,dz = right[0]-left[0], right[1]-left[1]
            if abs(dx)<20 or max(left[1],right[1])>-55:
                continue
            for index in range(1 if level==1 else max(1,round(abs(dx)/7))):
                count = 1 if level==1 else max(1,round(abs(dx)/7))
                def at(fraction,offset):
                    return (left[0]+dx*fraction,left[1]+dz*fraction+offset)
                begin,end = (index+.05)/count,(index+.95)/count
                yield 'curtain_glass',prism([at(begin,-.18),at(end,-.18),at(end,.06),at(begin,.06)],lambda x,z:1,lambda x,z:11),False


if __name__=='__main__':
    export('jiatianxia_hall',dict(facade=(140,143,134),roof=(110,121,119),curtain_glass=(28,39,54)),build,vertex_colors=True)
