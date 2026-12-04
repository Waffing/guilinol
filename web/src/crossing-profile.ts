import { Vector3 } from 'three'
import { split } from './station-paving'

// Tile-local origin and unit direction. Heights pair metres along the axis
// with absolute rail-matched pavement elevations. The blend lies outside the core.
export interface CrossingProfile {
  origin: [number, number]
  direction: [number, number]
  halfWidth: number
  crossfall?: number
  blend: number
  heights: [number, number][]
}

// Divide the native pavement at grade changes before assigning heights. This
// gives both sides of each joint the same edge and avoids thin overlapping caps.
export function gradeCrossing(profile: CrossingProfile) {
  const {origin, direction, halfWidth, blend, heights} = profile
  const along = (p: Vector3) => (p.x-origin[0])*direction[0] + (p.z-origin[1])*direction[1]
  const side = (p: Vector3) => (p.z-origin[1])*direction[0] - (p.x-origin[0])*direction[1]
  const lo = heights[0][0], hi = heights[heights.length-1][0]
  const splitAt = (parts: Vector3[][], axis: (p: Vector3) => number, limit: number) =>
    parts.flatMap(poly => {
      const values = poly.map(axis)
      if (Math.min(...values) >= limit || Math.max(...values) <= limit) return [poly]
      return split(poly, p => axis(p)-limit).filter(piece => piece.length >= 3)
    })

  return (poly: Vector3[]) => {
    const s = poly.map(along), d = poly.map(side)
    if (Math.max(...s) <= lo-blend || Math.min(...s) >= hi+blend ||
        Math.min(...d) >= halfWidth+blend || Math.max(...d) <= -halfWidth-blend) return [poly]
    let parts = [poly]
    for (const limit of [-halfWidth-blend, -halfWidth, halfWidth, halfWidth+blend]) {
      parts = splitAt(parts, side, limit)
    }
    for (const limit of [lo-blend, ...heights.map(sample => sample[0]), hi+blend]) {
      parts = splitAt(parts, along, limit)
    }
    return parts.map(piece => piece.map(p => {
      const at = along(p)
      const weight = 1-Math.min(1, Math.max(0, lo-at, at-hi, Math.abs(side(p))-halfWidth)/blend)
      if (!weight) return p
      const next = heights.findIndex(sample => sample[0] >= at)
      let level = heights[heights.length-1][1]
      if (next === 0) level = heights[0][1]
      if (next > 0) {
        const [a, y] = heights[next-1], [b, end] = heights[next]
        level = y + (end-y)*(at-a)/(b-a)
      }
      level += (profile.crossfall ?? 0)*side(p)
      // Separate elevated or underground surfaces can share the same footprint.
      if (Math.abs(level-p.y) > 2) return p
      return new Vector3(p.x, p.y + weight*(level-p.y), p.z)
    }))
  }
}
