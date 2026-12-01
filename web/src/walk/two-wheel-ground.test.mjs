import {before, test} from 'node:test'
import assert from 'node:assert/strict'
import * as THREE from 'three'

let mod
before(async () => { mod = await import('./two-wheel-ground.ts') })

const KERB = .15
// Heading 0 drives toward -Z.
const stepAt = (edge, h, side) => (x, z) => (side === 'ahead' ? z < edge : z > edge) ? h : 0

/** Lowest point of each tyre in the world, through the same root transform the rig uses. */
function contacts(pose, axles, x = 0, z = 0, heading = 0) {
  const root = new THREE.Object3D()
  root.position.set(x, pose.y, z)
  root.rotation.set(pose.pitch, heading, 0, 'YXZ')
  root.updateMatrixWorld(true)
  return [-axles.front, axles.rear].map(local => {
    const p = new THREE.Vector3(0, axles.radius, local).applyMatrix4(root.matrixWorld)
    return {x: p.x, y: p.y - axles.radius, z: p.z}
  })
}

for (const name of ['EBIKE_AXLES', 'BICYCLE_AXLES']) {
  for (const [label, side, sign] of [['front wheel on the slab, rear on the road', 'ahead', 1], ['rear wheel on the slab, front on the road', 'behind', -1]]) {
    test(`${name}: ${label}`, () => {
      const axles = mod[name], heightAt = stepAt(0, KERB, side)
      for (const parked of [true, false]) {
        const pose = mod.fitTwoWheelPose(heightAt, 0, 0, 0, 0, axles, undefined, parked)
        const [front, rear] = contacts(pose, axles)
        for (const c of [front, rear]) assert.ok(Math.abs(c.y - heightAt(c.x, c.z)) < .004, `${label} tyre off its surface by ${c.y - heightAt(c.x, c.z)}`)
        assert.equal(Math.sign(pose.pitch), sign)
        assert.ok(Math.abs(Math.abs(pose.pitch) - Math.asin(KERB / (axles.front + axles.rear))) < .004, `pitch ${pose.pitch}`)
      }
    })
  }
}

test('level ground and even slopes keep both tyres on it at any heading', () => {
  for (const grade of [0, .08, -.15]) for (const heading of [0, .7, 2.4, -1.9]) {
    const heightAt = (x, z) => -z * grade
    const pose = mod.fitTwoWheelPose(heightAt, 0, 0, heading, 0, mod.EBIKE_AXLES, undefined, false)
    for (const c of contacts(pose, mod.EBIKE_AXLES, 0, 0, heading)) {
      // A wheel on a grade touches just beside its lowest point, so allow r(1/cos - 1).
      const gap = c.y - heightAt(c.x, c.z)
      assert.ok(gap > -.002 && gap < .006, `grade ${grade} heading ${heading}: ${gap}`)
    }
  }
})

test('a tyre never cuts into a kerb edge while it rolls slowly over it, either way', () => {
  const axles = mod.EBIKE_AXLES
  for (const side of ['ahead', 'behind']) {
    const heightAt = stepAt(0, KERB, side), ride = mod.createTwoWheelGround()
    let last, worst = 0
    for (let z = 1.2; z > -1.2; z -= .01) {
      const refY = heightAt(0, z), pose = ride.update(heightAt, 0, z, 0, refY, 1 / 60, axles)
      for (const c of contacts(pose, axles, 0, z)) for (let t = -.95; t <= .95; t += .05) {
        const bottom = c.y + axles.radius * (1 - Math.sqrt(1 - t * t))
        worst = Math.max(worst, heightAt(0, c.z + t * axles.radius) - bottom)
      }
      if (last) {
        assert.ok(Math.abs(pose.y - last.y) < .05, `root jumps ${pose.y - last.y} at ${z}`)
        assert.ok(Math.abs(pose.pitch - last.pitch) < .06, `pitch jumps ${pose.pitch - last.pitch} at ${z}`)
      }
      last = {y: pose.y, pitch: pose.pitch}
    }
    assert.ok(worst < .06, `tyre cuts ${worst} m into the edge`)
  }
})

test('the underbody clears a kerb under it at every offset', () => {
  const axles = mod.EBIKE_AXLES
  // Lowest body points of ebike-rig.json between the wheels (z, y).
  const belly = [[-.3, .15], [.1, .147], [.3, .17]]
  for (const side of ['ahead', 'behind']) for (let edge = -.4; edge <= .4; edge += .02) {
    const heightAt = stepAt(edge, KERB, side), pose = mod.fitTwoWheelPose(heightAt, 0, 0, 0, heightAt(0, 0), axles, undefined, false)
    for (const [z, y] of belly) {
      const wy = pose.y + y * Math.cos(pose.pitch) - z * Math.sin(pose.pitch), wz = y * Math.sin(pose.pitch) + z * Math.cos(pose.pitch)
      assert.ok(wy > heightAt(0, wz) - .005, `belly ${wy} under ${heightAt(0, wz)} at edge ${edge}`)
    }
  }
})

test('walls, drops and unloaded ground leave the wheel level with the bike', () => {
  for (const heightAt of [(x, z) => z < -.3 ? 3 : 0, (x, z) => z < -.3 ? -4 : 0, (x, z) => z < -.3 ? undefined : 0]) {
    const pose = mod.fitTwoWheelPose(heightAt, 0, 0, 0, 0, mod.EBIKE_AXLES)
    assert.ok(Math.abs(pose.pitch) < 1e-6 && Math.abs(pose.y) < 1e-6)
  }
})

test('a kerb taken at speed settles within 0.15 s', () => {
  const heightAt = stepAt(0, KERB, 'ahead'), ride = mod.createTwoWheelGround()
  let pose
  for (let z = 2, i = 0; z > -1.8; z -= 6 / 60, i++) pose = ride.update(heightAt, 0, z, 0, heightAt(0, z), 1 / 60, mod.EBIKE_AXLES)
  assert.ok(Math.abs(pose.y - KERB) < .004 && Math.abs(pose.pitch) < .004)
})

test('plain road costs three height lookups per tyre, a kerb the full tread', () => {
  const count = heightAt => {
    let n = 0
    mod.fitTwoWheelPose((x, z) => { n++; return heightAt(x, z) }, 0, 0, 0, 0, mod.EBIKE_AXLES, undefined, false)
    return n
  }
  assert.equal(count(() => 0), 6)
  assert.ok(count(stepAt(-.66, KERB, 'ahead')) > 13)
})
