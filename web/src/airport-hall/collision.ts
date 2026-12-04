import type { Rect } from './layout.ts'

/**
 * 2D disc collision for the arrivals hall: the player stays inside the union of walkable rects (shrunk by the
 * radius) and is pushed out of solid rects. Sub-stepped so a fast step never tunnels through a 0.6 m partition.
 */
export interface HallMove { readonly x: number; readonly z: number; readonly hit: boolean }

function project(regions: readonly Rect[], radius: number, x: number, z: number): { x: number; z: number; clamped: boolean } {
  let bestX = x, bestZ = z, best = Infinity
  for (const r of regions) {
    const minX = r.minX + radius, maxX = r.maxX - radius, minZ = r.minZ + radius, maxZ = r.maxZ - radius
    if (maxX <= minX || maxZ <= minZ) continue
    if (x >= minX && x <= maxX && z >= minZ && z <= maxZ) return { x, z, clamped: false }
    const px = Math.min(maxX, Math.max(minX, x)), pz = Math.min(maxZ, Math.max(minZ, z))
    const d = (px - x) ** 2 + (pz - z) ** 2
    if (d < best) { best = d; bestX = px; bestZ = pz }
  }
  return { x: bestX, z: bestZ, clamped: best < Infinity }
}

function pushOut(x: number, z: number, radius: number, r: Rect): { x: number; z: number; hit: boolean } {
  const cx = Math.min(r.maxX, Math.max(r.minX, x)), cz = Math.min(r.maxZ, Math.max(r.minZ, z))
  const dx = x - cx, dz = z - cz, d2 = dx * dx + dz * dz
  if (d2 >= radius * radius) return { x, z, hit: false }
  if (d2 > 1e-10) {
    const d = Math.sqrt(d2)
    return { x: cx + (dx / d) * radius, z: cz + (dz / d) * radius, hit: true }
  }
  // Centre inside the rect: leave by the nearest side.
  const exits = [
    { x: r.minX - radius, z, d: x - r.minX }, { x: r.maxX + radius, z, d: r.maxX - x },
    { x, z: r.minZ - radius, d: z - r.minZ }, { x, z: r.maxZ + radius, d: r.maxZ - z },
  ].sort((a, b) => a.d - b.d)
  return { x: exits[0]!.x, z: exits[0]!.z, hit: true }
}

export function moveInHall(
  walkable: readonly Rect[], solids: readonly Rect[], radius: number,
  x: number, z: number, dx: number, dz: number,
): HallMove {
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.1))
  let hit = false
  for (let s = 0; s < steps; s++) {
    x += dx / steps
    z += dz / steps
    for (let iter = 0; iter < 3; iter++) {
      const p = project(walkable, radius, x, z)
      if (p.clamped) { x = p.x; z = p.z; hit = true }
      let pushed = false
      for (const r of solids) {
        const o = pushOut(x, z, radius, r)
        if (o.hit) { x = o.x; z = o.z; pushed = hit = true }
      }
      if (!pushed) break
    }
    const p = project(walkable, radius, x, z)
    if (p.clamped) { x = p.x; z = p.z; hit = true }
  }
  return { x, z, hit }
}

/** True when the disc at (x, z) overlaps no solid and sits inside the walkable union (tests, spawn checks). */
export function clearAt(walkable: readonly Rect[], solids: readonly Rect[], radius: number, x: number, z: number): boolean {
  if (project(walkable, radius, x, z).clamped) return false
  return solids.every(r => !pushOut(x, z, radius, r).hit)
}
