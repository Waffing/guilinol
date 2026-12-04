"""Double-eaved portal beside the Longyin ticket office."""
import sys

from park_roof import block, hip_roof
from scenic_model import Site


def build(directory):
    site = Site('guihai_gate')
    for level in range(3):
        # 3.2 m of clear width between the ticket office and the museum wing.
        posts = [site.footing(x,z,.24,.24,2.85) for x in (-.91,1.51) for z in (-.72,.72)]
        beams = [block((.3,2.78,0),(2.9,.26,1.72)), block((.3,3.43,0),(2.32,.7,1.3))]
        roofs = [hip_roof(3.2,2.4,.45,2.9), hip_roof(2.88,1.88,.57,3.76)]
        for roof in roofs:
            roof.apply_translation((.3,0,0))
        if level == 0:
            beams += [block((x,2.62,z),(.35,.14,.35)) for x in (-.91,1.51) for z in (-.72,.72)]
        lamps = [block((x,2.88,.87),(.54,.055,.06)) for x in (-.55,.3,1.15)]
        site.level(level,[('gate_timber',(143,76,48),posts+beams),
                          ('gate_tile',(72,71,66),roofs),
                          ('eave_lit',(221,185,121),lamps)],posts+beams+roofs, 'portal_structure')
    site.save(directory,'guihai_gate')


if __name__ == '__main__':
    build(sys.argv[1])
