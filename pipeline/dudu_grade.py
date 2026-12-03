"""Constrained grade for OSM steps 362188646 on Dudu Hill (metres, x east/z south)."""
import numpy as np
from scipy.optimize import Bounds, LinearConstraint, milp
from scipy.sparse import bmat, csr_matrix, eye, vstack
from shapely import LineString, Point


TRAIL = LineString([(-5330.14,1866.36),(-5323.01,1861.65),(-5318.08,1853.50),
    (-5320.51,1839.54),(-5320.51,1821.84),(-5318.08,1818.09),(-5315.11,1824.53),
    (-5309.71,1829.62),(-5306.47,1822.91),(-5301.07,1816.21),(-5301.34,1830.42),
    (-5298.64,1836.32),(-5293.51,1841.69),(-5287.30,1846.52),(-5284.60,1845.17),
    (-5286.49,1837.66),(-5284.69,1830.75)])
CENTER = Point(-5283.44, 1826.97)
SUMMIT_DM = 1607
GRID = 4


def weights(east, south):
    west, north = int(np.floor(east/GRID))*GRID, int(np.floor(south/GRID))*GRID
    across, down = (east-west)/GRID, (south-north)/GRID
    if across+down <= 1:
        return {(west,north):1-across-down,(west+GRID,north):across,(west,north+GRID):down}
    return {(west+GRID,north+GRID):across+down-1,(west+GRID,north):1-down,(west,north+GRID):1-across}


def trail_breaks():
    """All GL04 triangle crossings, including diagonals, not merely the OSM nodes."""
    path = np.array(TRAIL.coords)
    for start, end in zip(path, path[1:]):
        fractions = {0.,1.}
        for first,last in zip((*start,sum(start)),(*end,sum(end))):
            if first != last:
                fractions.update((cut-first)/(last-first) for cut in range(
                    int(np.floor(min(first,last)/GRID)+1)*GRID, int(np.ceil(max(first,last)/GRID))*GRID, GRID))
        for fraction in sorted(fractions)[:-1]:
            yield start+(end-start)*fraction
    yield path[-1]


def grade(terrain, underlay, water, left, top):
    if left > -5348 or top > 1800 or left+GRID*(terrain.shape[1]-1) < -5264 or top+GRID*(terrain.shape[0]-1) < 1884:
        return
    keys, targets, lower, upper = [], [], [], []
    for north in range(1800,1885,GRID):
        for east in range(-5348,-5263,GRID):
            point = Point(east,north)
            distance = min(TRAIL.distance(point), max(0,CENTER.distance(point)-5))
            if distance >= 18:
                continue
            row,col = (north-top)//GRID,(east-left)//GRID
            original = int(underlay[row,col])
            if water[row,col] != -32768:
                continue
            weight = np.clip((18-distance)/12,0,1)
            weight = weight**2*(3-2*weight)
            fraction = TRAIL.project(point)/TRAIL.length
            target = 1531+(SUMMIT_DM-1531)*fraction
            flat = CENTER.distance(point) <= 9
            keys.append((east,north));targets.append(SUMMIT_DM if flat else original+(target-original)*weight)
            lower.append(SUMMIT_DM if flat else min(original,1531)-2)
            upper.append(SUMMIT_DM if flat else max(original,SUMMIT_DM))
    indices = {key:index for index,key in enumerate(keys)}
    count = len(keys)
    samples = []
    for point in trail_breaks():
        sample = np.zeros(count)
        for key, coeff in weights(*point).items():
            if coeff>1e-8:
                sample[indices[key]] = coeff
        samples.append(sample)
    differences = csr_matrix(np.diff(samples,axis=0))
    identity = eye(count,format='csr')
    matrix = bmat([[identity,-identity],[-identity,-identity],
                   [vstack([differences,csr_matrix(samples[:1])]), None]],format='csr')
    limits = LinearConstraint(matrix,np.r_[np.full(2*count,-np.inf),np.zeros(differences.shape[0]),1530.8],
                              np.r_[targets,-np.array(targets),np.full(differences.shape[0],np.inf),1532])
    result = milp(np.r_[np.zeros(count),np.ones(count)],integrality=np.r_[np.ones(count),np.zeros(count)],
                  bounds=Bounds(np.r_[lower,np.zeros(count)],np.r_[upper,np.full(count,np.inf)]),constraints=limits)
    if not result.success:
        raise ValueError(f'Dudu Hill grade: {result.message}')
    for (east,north), height in zip(keys,np.rint(result.x[:count]).astype(int)):
        row,col = (north-top)//GRID,(east-left)//GRID
        underlay[row,col] = terrain[row,col] = height
