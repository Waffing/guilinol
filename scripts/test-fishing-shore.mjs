import assert from 'node:assert/strict'
import test from 'node:test'
import {standsClear} from '../web/src/fishing/surface.ts'
import {castRules} from '../web/src/fishing/config.ts'

test('a paved edge above the water counts as ashore, wading and high decks do not (IDOK-487)',()=>{
  // 榕湖岸沿：脚底 148.93，水面 148.4
  assert.equal(standsClear(148.93,1484),true)
  assert.equal(standsClear(148.4,1484),false)
  assert.equal(standsClear(147.9,1484),false)
  assert.equal(standsClear(148.4+6,1484),false)
})
test('leaving the shore is forgiving',()=>{
  assert(castRules.leaveSeconds>=1&&castRules.roam>=3)
})
