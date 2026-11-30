import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import * as T from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {FLAG_DOWN, FLAG_HEIGHT, FLAG_UP, FLAG_WIDTH, POLE, STARS, flagHeight, raiseAt, starPoints} from '../web/src/flag/layout.ts'
import {emoteById, emoteSpan, holds, interrupted} from '../web/src/emote/emotes.ts'
import {emotePlayback} from '../web/src/emote/playback.ts'

globalThis.ProgressEvent ??= class extends Event {
  constructor(type, init) { super(type); Object.assign(this, init) }
}
async function figure(body) {
  const shared = await readFile('public/avatar/creator-rig.bin'), glb = await readFile(`public/avatar/figure_${body}.glb`)
  const manager = new T.LoadingManager().setURLModifier((url) =>
    url.endsWith('creator-rig.bin') ? 'data:application/octet-stream;base64,' + shared.toString('base64') : url)
  const {scene} = await new GLTFLoader(manager).parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), '')
  return scene
}

test('flag is 3:2, hangs inside the pole and rises with the music', () => {
  assert.equal(FLAG_WIDTH / FLAG_HEIGHT, 1.5)
  assert.ok(FLAG_UP + FLAG_HEIGHT / 2 < POLE.top && FLAG_DOWN - FLAG_HEIGHT / 2 > POLE.foot + 1)
  assert.equal(raiseAt(0), 0)
  assert.equal(raiseAt(60), 1)
  for (let s = 0, y = 0; s < 50; s++) { const next = flagHeight(raiseAt(s)); assert.ok(next >= y); y = next }
})
test('GB 12982 stars: each small star points one tip at the centre of the big one', () => {
  for (const star of STARS) {
    const points = starPoints(star)
    assert.equal(points.length, 10)
    for (const [x, y] of points) assert.ok(x > 0 && x < 15 && y > 0 && y < 10, 'stars stay in the upper hoist quarter')
    const [x, y] = points[0]
    if (star === STARS[0]) assert.ok(Math.abs(x - 5) < 1e-9 && Math.abs(y - 2) < 1e-9)
    else {
      const cross = (x - star[0]) * (5 - star[1]) - (y - star[1]) * (5 - star[0])
      assert.ok(Math.abs(cross) < 1e-9 && Math.hypot(x - 5, y - 5) < Math.hypot(star[0] - 5, star[1] - 5))
    }
  }
})

for (const body of ['m', 'f'])
  for (const id of [7, 8])
    test(`${body} ${emoteById(id).label}: attention, straight arm, holds until released`, async () => {
      const root = await figure(body)
      root.updateMatrixWorld(true)
      const sent = [], play = emotePlayback(root, (n) => sent.push(n))
      const at = (name) => root.getObjectByName(name).getWorldPosition(new T.Vector3())
      play.play(id)
      const path = []
      for (let i = 0; i < 60 * 20; i++) {
        play.reset()
        play.tick(1 / 60, false)
        root.updateMatrixWorld(true)
        if (i % 6 === 0) path.push(at('hand_r'))
      }
      assert.equal(play.id, id, 'still up after 20 s')
      assert.ok(play.holding && holds(emoteById(id)) && emoteSpan(id) > 60)
      assert.equal(interrupted(id, true, false), false, 'walking does not end it')
      const [elbow, wrist, tip, shoulder, head] = ['lowerarm_r', 'hand_r', 'middle_04_leaf_r', 'upperarm_r', 'head'].map(at)
      const bend = wrist.clone().sub(elbow).angleTo(tip.clone().sub(wrist)) * 180 / Math.PI
      assert.ok(bend < 12, `wrist bends ${bend}`)
      // authored +Z forward, +X character left
      if (id === 7) {
        assert.ok(Math.abs(elbow.y - shoulder.y) < 0.09, `upper arm level (${elbow.y - shoulder.y})`)
        assert.ok(tip.y - head.y > 0.05 && tip.y - head.y < 0.13 && tip.x < -0.05 && tip.z > head.z, `fingertip at the temple ${tip.toArray()} ${head.toArray()}`)
      } else {
        assert.ok(tip.y - head.y > 0.25, `hand above the head ${tip.y - head.y}`)
        const mid = wrist.clone().lerp(tip, 0.6)
        assert.ok(mid.y - head.y > 0.22, `palm clears the crown ${mid.y - head.y}`)
        assert.ok(path.some((p) => p.y > 1.0 && p.y < 1.4 && Math.abs(p.x) < 0.22 && p.z > 0.12), 'comes up through the chest')
      }
      const toe = (s) => { const d = at('ball_' + s).sub(at('foot_' + s)); return Math.atan2(d.x, d.z) }
      const apart = (toe('l') - toe('r')) * 180 / Math.PI
      assert.ok(Math.abs(apart - 60) < 4, `toes ${apart}° apart`)
      const knee = at('calf_l'), leg = knee.clone().sub(at('thigh_l')).angleTo(at('foot_l').sub(knee)) * 180 / Math.PI
      assert.ok(leg < 6, `knee bends ${leg}°`)
      assert.ok(Math.abs(at('foot_l').x - at('foot_r').x) < 0.16, 'heels together')
      assert.ok(at('hand_l').y < at('pelvis').y + 0.05, 'left arm hangs')
      play.stop()
      assert.equal(play.id, 0)
      assert.deepEqual(sent, [id, 0])
      for (let i = 0; i < 60; i++) { play.reset(); play.tick(1 / 60, false) }
      play.play(1)
      for (let i = 0; i < 60 * 5; i++) { play.reset(); play.tick(1 / 60, false) }
      assert.equal(play.id, 0, 'ordinary gestures still end on their own')
    })
