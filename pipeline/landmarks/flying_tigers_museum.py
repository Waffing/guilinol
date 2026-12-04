"""Mapped museum shell and terrain-fitted plinth; local metres east/south."""
from south_shell import export, prism


OUTLINE = [(-13.2,-20.72),(-19.14,10.4),(-37.91,19.66),(-27.11,28.24),
           (-14.01,20.6),(18.93,30.92),(24.19,-1.82),(37.96,-10.4),
           (34.72,-22.47),(20.68,-13.08)]
GRADE = dict(zip(OUTLINE, [-2.55,-.27,-.10,-1.13,-1.36,-3.35,-.64,-.57,-.48,-.40]))


def build(level):
    yield 'masonry', prism(OUTLINE, lambda x,z: GRADE[x,z]-.14, lambda *_: 6), True
    if level < 2:
        yield 'eaves', prism(OUTLINE, lambda *_: 6, lambda *_: 6.35), False


if __name__ == '__main__':
    export('flying_tigers_museum',dict(masonry=(143,139,128),eaves=(83,83,78)),build,vertex_colors=True)
