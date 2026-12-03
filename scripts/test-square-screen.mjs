// IDOK-835: the square screen's video plane must sit on the baked LED quad, and the shared loop clock must wrap.
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {SCREEN, frontDistance, loopDrift, loopPosition, soundFade} from '../web/src/square-screen/layout.ts'

// pipeline/landmarks/central_square.py: _ax_pt, AXIS_YAW, nikoniko Builder._transform, sign_quad(0, 5.25, 26.28, 18.4, 8.4)
const ORIGIN = [-845.0026913419363, 153.8, 231.9953094001464]
const axPt = (along, across) => [along * 0.938 + across * -0.346, along * 0.346 + across * 0.938]
const yaw = Math.atan2(-0.938, -0.346), c = Math.cos(yaw), s = Math.sin(yaw)
const [gx, gz] = axPt(96.5, 16.5)
const local = (x, z) => [x * c + z * s + gx + ORIGIN[0], -x * s + z * c + gz + ORIGIN[2]]

test('video plane matches the baked LED quad', () => {
  const [cx, cz] = local(0, 26.28)
  assert.ok(Math.hypot(cx - SCREEN.x, cz - SCREEN.z) < 0.01)
  assert.ok(Math.abs(ORIGIN[1] + 5.25 + 8.4 / 2 - SCREEN.y) < 0.01)
  const [fx, fz] = local(0, 27.28)
  assert.ok(Math.abs(fx - cx - SCREEN.nx) < 1e-3 && Math.abs(fz - cz - SCREEN.nz) < 1e-3)
  // the square (flag pole) is in front of the screen
  assert.ok(frontDistance(-869.39, 223.0) > 50)
})

test('shared loop clock', () => {
  assert.equal(loopPosition(0, 72), 0)
  assert.equal(loopPosition(72 * 1000 * 3 + 1500, 72), 1.5)
  assert.equal(loopDrift(71.5, 0.5, 72), 1)
  assert.equal(loopDrift(10, 12, 72), 2)
})

test('sound fades to silence by soundFar', () => {
  assert.equal(soundFade(5), 1)
  assert.ok(soundFade(100) > 0 && soundFade(100) < 1)
  assert.equal(soundFade(500), 0)
  assert.equal(soundFade(Infinity), 0)
})

import {SCREEN_VIDEOS, normalizeScreen, screenDefaults, validScreenUpdate} from '../lib/square-screen.ts'
import {existsSync} from 'node:fs'

test('screen settings: only our own listed videos, admins send exactly power + video', () => {
  for (const video of SCREEN_VIDEOS) for (const file of [video.hi, video.lo]) assert.ok(existsSync(new URL(`../public/${file}`, import.meta.url)), file)
  assert.ok(validScreenUpdate({power: false, video: SCREEN_VIDEOS[0].id}))
  assert.ok(!validScreenUpdate({power: true, video: 'https://www.bilibili.com/video/BV1xx'}))
  assert.ok(!validScreenUpdate({power: true, video: SCREEN_VIDEOS[0].id, extra: 1}))
  assert.ok(!validScreenUpdate({power: 'on', video: SCREEN_VIDEOS[0].id}))
  assert.deepEqual(normalizeScreen(null), screenDefaults)
  assert.deepEqual(normalizeScreen({power: false, video: 'gone', updatedAt: 5}), {power: false, video: screenDefaults.video, updatedAt: 5})
})
