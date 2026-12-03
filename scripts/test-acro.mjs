// 特技翻滚摇杆（acro.ts）单元测试。
// 运行：node --import tsx --test scripts/test-acro.mjs
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {stepAcro, acroDegrees, ACRO_CENTER} from '../web/src/drone/acro.ts'

const state = () => ({acroRoll:0,acroPitch:0,acroRollTarget:0,acroPitchTarget:0,phase:'flying'})
// stepAcro 把单帧 dt 夹到 0.1，所以模拟长时间按住要分多帧推进。
const hold = (s,seconds,input) => { const frames = Math.ceil(seconds/.1); for (let i=0;i<frames;i++) stepAcro(s,seconds/frames,input) }

test('跟手：按住摇杆按角速度积分，roll/pitch 各走各轴', () => {
  const s = state()
  hold(s,.5,{roll:1,pitch:0}) // ≈ RATE*0.5 = 2.3 rad
  assert.ok(s.acroRoll > 2.2 && s.acroRoll < 2.4, `roll=${s.acroRoll}`)
  assert.equal(s.acroPitch,0)
  assert.equal(s.acroRollTarget,s.acroRoll,'跟手时目标跟着当前角度走')
})

test('dt 被夹到 0.1，防止掉帧后一帧翻好几圈', () => {
  const s = state()
  stepAcro(s,5,{roll:1,pitch:0})
  assert.ok(s.acroRoll < .5, `roll=${s.acroRoll}`)
})

test('松手补整圈：从部分角度锁到最近整圈，而不是弹回去', () => {
  const s = state()
  hold(s,1.5,{roll:1,pitch:0}) // roll≈6.9 > 2π ≈ 6.28，刚过一圈
  assert.ok(s.acroRoll > Math.PI*2, `转过一圈 roll=${s.acroRoll}`)
  const before = s.acroRoll
  hold(s,2,ACRO_CENTER) // 松手追到稳定
  assert.ok(Math.abs(s.acroRoll - Math.PI*4) < .05, `应补到 2 圈=${Math.PI*4}，实际=${s.acroRoll}`)
  assert.ok(Math.abs(s.acroRoll) > Math.abs(before),'补圈方向不回头')
})

test('松手回正：几乎没转时归零', () => {
  const s = state()
  hold(s,.005,{roll:1,pitch:0}) // ≈0.023 rad < 0.04 阈值 → 回正
  hold(s,2,ACRO_CENTER)
  assert.equal(s.acroRoll,0)
})

test('落地/起飞阶段直接回正', () => {
  const s = state()
  s.acroRoll = 3; s.acroPitch = -2; s.acroRollTarget = 3; s.acroPitchTarget = -2
  s.phase = 'landed'
  stepAcro(s,.05,{roll:1,pitch:1})
  assert.equal(s.acroRoll,0)
  assert.equal(s.acroPitch,0)
  assert.equal(s.acroRollTarget,0)
  assert.equal(s.acroPitchTarget,0)
})

test('acroDegrees 归一化到 [-180,180)', () => {
  assert.equal(acroDegrees(0),0)
  assert.equal(acroDegrees(Math.PI),-180)
  assert.equal(acroDegrees(Math.PI*2),0)
  assert.equal(acroDegrees(-Math.PI/2),-90)
  assert.equal(acroDegrees(Math.PI*3),-180)
})
