"""Bailong footbridge: inclined single-span approximation between OSM banks."""
import numpy as np
if __package__:
    from .south_shell import export, prism
else:
    from south_shell import export, prism

AXIS = np.array([6.44218045, 22.888818])
LENGTH = np.linalg.norm(AXIS)
DIRECTION = AXIS / LENGTH
CROSS = DIRECTION[::-1] * [1, -1]
WIDTH = 3.0
DATUM = 145.41625


def station(east, south):
    return np.clip(np.dot([east, south], DIRECTION) / LENGTH + .5, 0, 1)


def deck(east, south):
    fraction = station(east, south)
    return 148.06 - 4.68 * fraction + 2.8 * fraction * (1 - fraction) - DATUM


def soffit(east, south):
    fraction = station(east, south)
    spring = max(0, 1 - (2 * fraction - 1)**2)**.5
    return deck(east, south) - .14 - .11 * (1 - spring)


def strip(start, end, left, right, low, high):
    ring = [(fraction-.5)*AXIS + width*CROSS for fraction,width in
            ((start,left),(start,right),(end,right),(end,left))]
    return prism(ring, low, high)


def build(level):
    intervals = (16, 8, 4)[level]
    for index in range(intervals):
        start, end = index/intervals, (index+1)/intervals
        yield 'stone', strip(start,end,-WIDTH/2,WIDTH/2,soffit,deck), True
        for side in (-1,1):
            inside, outside = sorted((side*(WIDTH/2-.16),side*WIDTH/2))
            yield 'parapet', strip(start,end,inside,outside,deck,
                                   lambda east,south: deck(east,south)+.76), True


if __name__ == '__main__':
    export('bailong_footbridge',dict(stone=(150,148,140),parapet=(187,184,176)),build)
