// IDOK-772: applies web/src/side-road-mouths.ts to every baked tile a listed mouth touches and reports what changed.
//   npx tsx scripts/audit-side-road-mouths.ts public/world [dump-dir]
// Exit 1 when a roadside strip crosses a mouth in a shape the cut leaves alone, or a mouth stays blocked.
import {readFileSync, writeFileSync, mkdirSync} from 'node:fs'
import {gunzipSync} from 'node:zlib'
import {SIDE_ROAD_MOUTHS, insideMouth, mouthFrame, openMouthDecor, openSideRoadMouths, tileMouths} from '../web/src/side-road-mouths.ts'

type Pair = [number, number]
type StreetPath = [number, ...Pair[][]]

const [world = 'public/world', dump] = process.argv.slice(2)
const manifest = JSON.parse(readFileSync(`${world}/manifest.json`, 'utf8')) as {chunks: {x: number | string; z: number | string; file: string}[]}
const files = new Map(manifest.chunks.map(c => [`${Number(c.x)},${Number(c.z)}`, c.file]))

function streets(x: number, z: number): unknown[] | undefined {
  const file = files.get(`${x},${z}`)
  if (!file) return
  let data = readFileSync(`${world}/${file}`)
  if (data[0] === 0x1f && data[1] === 0x8b) data = gunzipSync(data)
  const [vertices, count, collision] = [4, 8, 12].map(offset => data.readUInt32LE(offset))
  const offset = 24 + 8450 * 2 + vertices * 9 + count * 4
  return JSON.parse(data.subarray(offset, offset + collision).toString('utf8'))[1]
}

function inPolygon(x: number, z: number, ring: readonly Pair[]) {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[i], [bx, bz] = ring[j]
    if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside
  }
  return inside
}

const tiles = new Set<string>()
for (const mouth of SIDE_ROAD_MOUTHS) {
  for (const dx of [-12, 0, 12]) for (const dz of [-12, 0, 12]) {
    tiles.add(`${Math.floor((mouth.p[0] + dx) / 256) * 256},${Math.floor((mouth.p[1] + dz) / 256) * 256}`)
  }
}

let complex = 0, decorCut = 0, blocked = 0, mouthsSeen = 0
const blockedBy = new Map<number, number>()
if (dump) mkdirSync(dump, {recursive: true})
for (const key of [...tiles].sort()) {
  const [ox, oz] = key.split(',').map(Number)
  const data = streets(ox, oz)
  if (!data) continue
  const frames = tileMouths([ox, oz])
  if (!frames.length) continue
  const paths = data[0] as StreetPath[]
  const decor = (data[9] ?? []) as number[][]
  const opened = openSideRoadMouths(paths, frames)
  const after = [...opened.paths, ...opened.added]
  const openedDecor = openMouthDecor(decor, frames)
  complex += opened.complex
  decorCut += decor.length - openedDecor.filter(item => decor.includes(item)).length
  mouthsSeen += frames.length
  // No strip may cover a point inside a mouth any more.
  for (const [i, f] of frames.entries()) {
    for (let a = -f.left + .3; a <= f.right - .3; a += .5) for (let d = 0; d <= f.far - .5; d += .5) {
      const corner = (b: number, s: number) => {
        const along = s - b * (f.nx * f.mx + f.nz * f.mz)
        return [f.px + f.nx * b + f.ux * along, f.pz + f.nz * b + f.uz * along]
      }
      const [x, z] = corner(a, d)
      if (x < 0 || x > 256 || z < 0 || z > 256 || !insideMouth(f, x, z)) continue
      if (after.some(([kind, ring]) => kind !== 0 && kind !== 2 && ring?.length >= 3 && inPolygon(x * 100, z * 100, ring))) {
        blocked++
        blockedBy.set(i, (blockedBy.get(i) ?? 0) + 1)
      }
    }
  }
  console.log(`${key}: mouths ${frames.length}, strips added ${opened.added.length - frames.length}, complex ${opened.complex}, decor ${decor.length}->${openedDecor.length}`)
  if (dump) writeFileSync(`${dump}/${ox}_${oz}.json`, JSON.stringify({origin: [ox, oz], before: paths, after, decor, openedDecor}))
}
console.log(`mouths listed ${SIDE_ROAD_MOUTHS.length}, tile-mouth pairs ${mouthsSeen}, complex strips ${complex}, blocked samples ${blocked}`)
void mouthFrame
process.exit(complex || blocked ? 1 : 0)
