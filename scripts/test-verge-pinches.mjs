// IDOK-777: a car fits along the 翠竹路 cycle lane past the building that squeezed it shut. Rings are from tile 93_45.
import test from 'node:test'
import assert from 'node:assert/strict'
import {inVergePinch, openVergePinches} from '../web/src/verge-pinches.ts'

const origin = [-3072, 1536]
const verge = [4, [[12831, 20771], [15258, 21547], [15253, 21543], [15192, 21475], [15138, 21402], [15091, 21324], [15057, 21252], [12884, 20557], [10140, 20064], [6633, 19677], [3841, 19644], [0, 19651], [0, 19871], [3840, 19864], [6620, 19897], [10109, 20282]]]
const lane = [5, [[9801, 20550], [10066, 20579], [12758, 21062], [15269, 21866], [15344, 21621], [15320, 21604], [15258, 21547], [12831, 20771], [10109, 20282], [6620, 19897], [3840, 19864], [0, 19871], [0, 20171], [3838, 20164], [6602, 20197], [7087, 20250], [9066, 20203], [9795, 20284]]]
const signed = ring => ring.reduce((sum, [x, z], i) => { const [a, b] = ring[(i + 1) % ring.length]; return sum + x * b - a * z }, 0) / 2
/** Lane width across the road (z extent) at x, in metres. */
const width = (ring, x) => {
  const zs = ring.flatMap(([ax, az], i) => { const [bx, bz] = ring[(i + 1) % ring.length]; return (ax > x) !== (bx > x) ? [az + (bz - az) * (x - ax) / (bx - ax)] : [] }).sort((a, b) => a - b)
  return zs.length === 2 ? (zs[1] - zs[0]) / 100 : NaN
}

test('the lane stays at least 2.4 m wide past the building', () => {
  const out = openVergePinches([verge, lane], origin)
  assert.ok(width(lane[1], 9400) < .5)
  for (let x = 6650; x <= 10050; x += 50) assert.ok(width(out.paths[1][1], x) >= 2.4, `x ${x}: ${width(out.paths[1][1], x)}`)
})

test('strip pieces and lane cover exactly the original ground, with the same winding', () => {
  const out = openVergePinches([verge, lane], origin)
  assert.equal(out.added.length, 1)
  const rings = [...out.paths, ...out.added].map(path => path[1])
  for (const ring of rings) assert.equal(Math.sign(signed(ring)), Math.sign(signed(verge[1])))
  const before = signed(verge[1]) + signed(lane[1]), after = rings.reduce((sum, ring) => sum + signed(ring), 0)
  assert.ok(Math.abs(before - after) < 1e4, `area changed by ${(before - after) / 1e4} m2`)
})

test('only the planting inside the stretch goes', () => {
  for (const [x, z] of [[70.3, 198.3], [98.1, 201.4], [70.8, 198.4], [98.6, 201.4], [101.9, 201.9], [105.1, 202.4], [109.5, 203.2]]) assert.ok(inVergePinch(origin, x, z), `${x}`)
  for (const [x, z] of [[66.7, 198], [113.4, 203.9]]) assert.ok(!inVergePinch(origin, x, z), `${x}`)
})

test('other tiles and one-sided data are left alone', () => {
  assert.deepEqual(openVergePinches([verge, lane], [0, 0]), {paths: [verge, lane], added: []})
  assert.deepEqual(openVergePinches([verge], origin), {paths: [verge], added: []})
  assert.ok(!inVergePinch([0, 0], 80, 200))
})
