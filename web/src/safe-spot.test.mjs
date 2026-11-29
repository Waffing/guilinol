import test from 'node:test'
import assert from 'node:assert/strict'
import {
  findStairwellHazard,
  isUnsafeStairwellSpot,
  sanitizeResumeSpot,
  shouldPersistSpot,
} from './safe-spot.ts'
import {
  XXG_PORTAL_SPECS,
  XXG_STAIRWELL,
  indoorToWorld as xxgIndoorToWorld,
  rotateLocal,
} from './xiaoxianggang/frame.ts'
import { SZJ_LANDING, SZJ_ORIGIN, SZJ_WELLS } from './shizijie/frame.ts'
import { xxgGroundStairwells } from './xiaoxianggang/frame.ts'
import { floorAt, stairwellFloor, tileWells } from './ground-stairwells.ts'
import { isGlobalHotkeyBlocked, isUiInteractiveTarget } from './walk/input-guard.ts'

function xxgLocalToWorld(spec, lx, lz) {
  const origin = xxgIndoorToWorld({ x: spec.along, z: spec.across })
  const off = rotateLocal({ x: lx, z: lz }, spec.yaw)
  return { x: origin.x + off.x, z: origin.z + off.z }
}

function szjLocalToWorld(w, lx, lz) {
  const yaw = (w.yawDeg * Math.PI) / 180
  const off = rotateLocal({ x: lx, z: lz }, yaw)
  return { x: SZJ_ORIGIN.x + w.x + off.x, z: SZJ_ORIGIN.z + w.z + off.z }
}

test('save-side guard rejects all Xiaoxianggang & Shizijie stairwell/doorway traps and unsafe states', () => {
  for (const spec of XXG_PORTAL_SPECS) {
    const trapLocals = [
      [0, XXG_STAIRWELL.zTop], // top lip
      [0, 0], // mid stairs
      [1.8, -1.5], // wall-hug stair
      [0, XXG_STAIRWELL.enterZ], // bottom landing swap line
      [1.55, -4.2], // doorway corner
      [0, XXG_STAIRWELL.zBack], // glass door plane
      [0, XXG_STAIRWELL.zBack - 0.8], // behind-door pocket
    ]
    for (const [lx, lz] of trapLocals) {
      const pt = xxgLocalToWorld(spec, lx, lz)
      assert.equal(isUnsafeStairwellSpot(pt.x, pt.z), true, `${spec.id} (${lx},${lz}) must be unsafe`)
      assert.equal(shouldPersistSpot({ x: pt.x, z: pt.z, grounded: true }), false, `${spec.id} (${lx},${lz}) must not persist`)
    }
    const safeLanding = xxgLocalToWorld(spec, 0, 5.8)
    assert.equal(isUnsafeStairwellSpot(safeLanding.x, safeLanding.z), false, `${spec.id} landing must be safe`)
    assert.equal(shouldPersistSpot({ x: safeLanding.x, z: safeLanding.z, grounded: true }), true, `${spec.id} landing must persist`)
  }

  for (const w of SZJ_WELLS) {
    const hl = w.length / 2
    for (const lz of [-hl, 0, hl, hl + SZJ_LANDING.door]) {
      const pt = szjLocalToWorld(w, 0, lz)
      assert.equal(isUnsafeStairwellSpot(pt.x, pt.z), true, `szj-${w.id} lz=${lz} must be unsafe`)
      assert.equal(shouldPersistSpot({ x: pt.x, z: pt.z, grounded: true }), false)
    }
    const safeLanding = szjLocalToWorld(w, 0, -hl - 2.0)
    assert.equal(isUnsafeStairwellSpot(safeLanding.x, safeLanding.z), false, `szj-${w.id} safeLanding must be safe`)
    assert.equal(shouldPersistSpot({ x: safeLanding.x, z: safeLanding.z, grounded: true }), true)
  }

  // Non-stairwell unsafe walker states must also be rejected on save.
  const openPlaza = { x: -855, z: 215 }
  assert.equal(shouldPersistSpot({ ...openPlaza, grounded: true }), true)
  assert.equal(shouldPersistSpot({ ...openPlaza, isIndoor: true, grounded: true }), false)
  assert.equal(shouldPersistSpot({ ...openPlaza, grounded: false }), false)
  assert.equal(shouldPersistSpot({ ...openPlaza, grounded: true, wet: true }), false)
  assert.equal(shouldPersistSpot({ ...openPlaza, grounded: true, blockedWater: true }), false)
  assert.equal(shouldPersistSpot({ ...openPlaza, grounded: true, insideHouse: true }), false)
  assert.equal(shouldPersistSpot({ ...openPlaza, grounded: true, blocked: true }), false)
  assert.equal(shouldPersistSpot({ ...openPlaza, grounded: true, inUnderground: true }), false)
  assert.equal(shouldPersistSpot({ x: Number.NaN, z: 215, grounded: true }), false)
})

test('resume-side sanitizer automatically rescues dirty solo/mp spots out of XXG & SZJ traps', () => {
  for (const spec of XXG_PORTAL_SPECS) {
    const dirty = xxgLocalToWorld(spec, 1.4, -4.3)
    const res = sanitizeResumeSpot({ x: dirty.x, z: dirty.z, yaw: 1.2 })
    assert.equal(res.relocated, true, `${spec.id} dirty spot must relocate`)
    assert.equal(res.hazard?.id, `xxg-${spec.id}`)
    assert.equal(isUnsafeStairwellSpot(res.spot.x, res.spot.z), false, `${spec.id} relocated spot must be safe`)
    assert.equal(findStairwellHazard(res.spot.x, res.spot.z), null)
    assert.ok(Math.hypot(res.spot.x - dirty.x, res.spot.z - dirty.z) <= 14.5, `${spec.id} rescue stays within 15m MP tolerance`)
    assert.ok(Number.isFinite(res.spot.yaw))
  }

  for (const w of SZJ_WELLS) {
    const dirty = szjLocalToWorld(w, 0.5, w.length / 2 + 0.5)
    const res = sanitizeResumeSpot({ x: dirty.x, z: dirty.z, yaw: -0.5 })
    assert.equal(res.relocated, true, `szj-${w.id} dirty spot must relocate`)
    assert.equal(res.hazard?.id, `szj-${w.id}`)
    assert.equal(isUnsafeStairwellSpot(res.spot.x, res.spot.z), false)
    assert.ok(Math.hypot(res.spot.x - dirty.x, res.spot.z - dirty.z) <= 14.5, `szj-${w.id} rescue stays within 15m MP tolerance`)
  }

  const normalSpot = { x: -855.2, z: 215.4, yaw: 0.75 }
  const clean = sanitizeResumeSpot(normalSpot)
  assert.equal(clean.relocated, false)
  assert.equal(clean.hazard, null)
  assert.deepEqual(clean.spot, normalSpot)
})

test('ground-stairwells seals Xiaoxianggang B1 door end wall & liners and covers wall-hug/jump floorAt', () => {
  const xxgWells = xxgGroundStairwells()

  // Each XXG portal generates 3 floor quads + 2 side liner quads + 1 sealed B1 end-wall quad = 6 quads per well.
  for (const s of xxgWells) {
    const tile = { x: Math.floor(s.x / 256) * 256, z: Math.floor(s.z / 256) * 256 }
    const { quads } = tileWells(tile)
    assert.ok(quads.length >= 6, `${s.id} must emit floor + side liners + sealed B1 end wall`)

    const low = s.grade - s.depth
    let hasB1DoorWallVert = false
    for (const q of quads) {
      for (const [vx, vy, vz] of q) {
        const wx = tile.x + vx
        const wz = tile.z + vz
        const l = rotateLocal({ x: wx - s.x, z: wz - s.z }, -s.yaw)
        if (Math.abs(l.z - s.zBack) < 0.08 && vy >= low + 2.0 && vy <= low + 3.2) {
          hasB1DoorWallVert = true
          break
        }
      }
      if (hasB1DoorWallVert) break
    }
    assert.equal(hasB1DoorWallVert, true, `${s.id} must have sealed B1 end-wall collider vertices`)

    // Wall-hugging & jumping inside the well must keep floorAt defined.
    const midWallHug = rotateLocal({ x: s.halfWidth + 0.08, z: 0 }, s.yaw)
    const fWall = floorAt(s.x + midWallHug.x, s.z + midWallHug.z, stairwellFloor(s, 0))
    assert.ok(fWall !== undefined, `${s.id} wall-hug must remain inside open well floorAt`)

    const jumpInWell = rotateLocal({ x: 0, z: -2.0 }, s.yaw)
    const fJumpHigh = floorAt(s.x + jumpInWell.x, s.z + jumpInWell.z, stairwellFloor(s, -2.0) + 1.1)
    assert.ok(fJumpHigh !== undefined, `${s.id} mid-stair jump must remain covered by floorAt`)

    const bottomLanding = rotateLocal({ x: 0, z: -3.8 }, s.yaw)
    const fLow = floorAt(s.x + bottomLanding.x, s.z + bottomLanding.z, low - 0.8)
    assert.ok(fLow !== undefined, `${s.id} bottom landing dip must remain covered by floorAt`)
  }
})

test('input-guard allows unstuck hotkey indoors with ignoreIndoor while still blocking modals/inputs, and detects UI targets', () => {
  const prevDoc = globalThis.document
  const makeEl = (tag, matched = []) => ({
    tagName: tag,
    isContentEditable: false,
    closest: selector => {
      const parts = selector.split(',').map(s => s.trim())
      return matched.some(m => parts.includes(m)) ? {} : null
    },
  })
  const fakeDoc = {
    activeElement: null,
    body: {
      dataset: { xxgActive: '1' },
      hasAttribute: () => false,
    },
    querySelector: () => null,
  }
  globalThis.document = fakeDoc
  try {
    const canvas = makeEl('CANVAS')
    assert.equal(isGlobalHotkeyBlocked(canvas), true, 'default hotkey remains blocked indoors')
    assert.equal(isGlobalHotkeyBlocked(canvas, { ignoreIndoor: true }), false, 'unstuck hotkey allowed indoors')
    assert.equal(isGlobalHotkeyBlocked(makeEl('INPUT', ['input']), { ignoreIndoor: true }), true, 'still blocked in input')

    fakeDoc.querySelector = sel => (sel.includes('dialog[open]') ? {} : null)
    assert.equal(isGlobalHotkeyBlocked(canvas, { ignoreIndoor: true }), true, 'still blocked when modal open')

    assert.equal(isUiInteractiveTarget(makeEl('BUTTON', ['button', '.btn-unstuck'])), true)
    assert.equal(isUiInteractiveTarget(makeEl('DIV', ['.joystick', '.walk-ui'])), true)
    assert.equal(isUiInteractiveTarget(canvas), false)
  } finally {
    globalThis.document = prevDoc
  }
})
