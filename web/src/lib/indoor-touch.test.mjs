import assert from 'node:assert/strict'
import test from 'node:test'
import { createIndoorLook } from './indoor-touch.ts'

function ev(over) {
  const e = { button: 0, pointerId: 1, pointerType: 'touch', clientX: 0, clientY: 0, target: { tagName: 'CANVAS' }, stopped: false, ...over }
  e.stopPropagation = () => { e.stopped = true }
  return e
}

function setup() {
  const turns = []
  let inside = true
  const look = createIndoorLook(() => inside, (dx, dy) => turns.push([dx, dy]))
  return { look, turns, leave: () => { inside = false } }
}

test('IDOK-610: presses on the stick and HUD buttons reach them and never turn the view', () => {
  const { look, turns } = setup()
  for (const tagName of ['DIV', 'BUTTON', 'SPAN']) {
    const down = ev({ target: { tagName } })
    look.down(down)
    const move = ev({ clientX: 80 })
    look.move(move)
    assert.equal(down.stopped, false, tagName)
    assert.equal(move.stopped, false, tagName)
  }
  assert.deepEqual(turns, [])
})

test('only the finger that went down on the scene turns the view', () => {
  const { look, turns } = setup()
  look.down(ev({ pointerId: 1, target: { tagName: 'DIV' } }))
  const down = ev({ pointerId: 2, clientX: 300 })
  look.down(down)
  assert.equal(down.stopped, true)
  look.move(ev({ pointerId: 1, clientX: 50 }))
  look.down(ev({ pointerId: 3, clientX: 500 }))
  look.move(ev({ pointerId: 3, clientX: 600 }))
  assert.deepEqual(turns, [])
  look.move(ev({ pointerId: 2, clientX: 310 }))
  assert.equal(turns.length, 1)
  assert.ok(turns[0][0] > 10, 'a finger turns faster than the mouse')
  look.up(ev({ pointerId: 1 }))
  look.move(ev({ pointerId: 2, clientX: 320 }))
  assert.equal(turns.length, 2)
  look.up(ev({ pointerId: 2 }))
  look.move(ev({ pointerId: 2, clientX: 400 }))
  assert.equal(turns.length, 2)
})

test('mouse drags at 1:1, and nothing happens on the street', () => {
  const { look, turns, leave } = setup()
  look.down(ev({ pointerType: 'mouse' }))
  look.move(ev({ pointerType: 'mouse', clientX: 7, clientY: -3 }))
  assert.deepEqual(turns, [[7, -3]])
  leave()
  const down = ev({ pointerId: 4 })
  look.down(down)
  look.move(ev({ pointerType: 'mouse', clientX: 90 }))
  assert.equal(down.stopped, false)
  assert.equal(turns.length, 1)
})
