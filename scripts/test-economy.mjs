// IDOK-934 服务端权威经济：lib/economy.ts 的结算规则。npm run test:economy
import assert from 'node:assert/strict'
import {test} from 'node:test'
import {readFileSync, readdirSync} from 'node:fs'
import {
  ECONOMY_MAX_MONEY, ECONOMY_START_MONEY, GUEST_MERGE_CAP, SETTLE_BATCH_MAX,
  guestMergeCredit, judgeTx, missionMinDurationMs, missionPayoutCap, openingBalance, parseSettleBatch, rewardRuleFor, shanghaiDay,
} from '../lib/economy.ts'
import {computeMissionPayout} from '../web/src/game/commerce.ts'

const MDIR = new URL('../web/src/missions/', import.meta.url)
const missions = readdirSync(MDIR).filter(f => f.endsWith('.json')).map(f => JSON.parse(readFileSync(new URL(f, MDIR), 'utf8')))
const NOW = 1_800_000_000_000
const tx = (over = {}) => ({key: 'k1', kind: 'reward', delta: 100, refId: 'fishing:sale', at: NOW, ...over})

test('parseSettleBatch accepts well-formed batches and rejects malformed ones', () => {
  const ok = parseSettleBatch({txs: [tx(), tx({key: 'k2', kind: 'purchase', delta: -5, refId: 'outfit_item:hat-01', evidence: {startedAt: 1, finishedAt: 2}})]})
  assert.equal(ok.ok, true)
  assert.equal(ok.txs.length, 2)
  for (const [body, reason] of [
    [null, 'not_batch'], [{txs: []}, 'batch_size'], [{txs: Array.from({length: SETTLE_BATCH_MAX + 1}, (_, i) => tx({key: 'k' + i}))}, 'batch_size'],
    [{txs: [tx(), tx()]}, 'key'], [{txs: [tx({kind: 'opening'})]}, 'kind'], [{txs: [tx({kind: 'adjust'})]}, 'kind'],
    [{txs: [tx({delta: 1.5})]}, 'delta'], [{txs: [tx({delta: 0})]}, 'delta'], [{txs: [tx({refId: 'a b'})]}, 'ref'],
    [{txs: [tx({at: 'now'})]}, 'at'], [{txs: [tx({evidence: {startedAt: 'x'}})]}, 'evidence'],
  ]) assert.deepEqual(parseSettleBatch(body), {ok: false, reason})
})

test('spending is accepted up to the balance; fines clamp to zero', () => {
  assert.deepEqual(judgeTx(tx({kind: 'purchase', delta: -50}), {now: NOW, balance: 80}), {ok: true, delta: -50})
  assert.deepEqual(judgeTx(tx({kind: 'purchase', delta: -90}), {now: NOW, balance: 80}), {ok: false, code: 'INSUFFICIENT_FUNDS'})
  assert.deepEqual(judgeTx(tx({kind: 'service', delta: -90}), {now: NOW, balance: 80}), {ok: false, code: 'INSUFFICIENT_FUNDS'})
  assert.deepEqual(judgeTx(tx({kind: 'fine', delta: -90}), {now: NOW, balance: 80}), {ok: true, delta: -80})
  assert.deepEqual(judgeTx(tx({kind: 'purchase', delta: 50}), {now: NOW, balance: 80}), {ok: false, code: 'KIND_MISMATCH'})
  assert.deepEqual(judgeTx(tx({kind: 'reward', delta: -5}), {now: NOW, balance: 80}), {ok: false, code: 'KIND_MISMATCH'})
})

test('transactions far in the past or future are refused', () => {
  assert.equal(judgeTx(tx({at: NOW + 10 * 60_000}), {now: NOW, balance: 0}).code, 'BAD_TIME')
  assert.equal(judgeTx(tx({at: NOW - 8 * 86_400_000}), {now: NOW, balance: 0}).code, 'BAD_TIME')
})

test('unknown reward sources cannot mint money', () => {
  for (const refId of ['cheat:free', 'opening', 'mission_delivery:no-such-mission', 'bus:route:1'])
    assert.deepEqual(judgeTx(tx({refId}), {now: NOW, balance: 0}), {ok: false, code: 'UNKNOWN_SOURCE'})
})

test('generic reward rules: per-tx cap, daily cap, gap, once', () => {
  assert.equal(judgeTx(tx({delta: 3_001}), {now: NOW, balance: 0}).code, 'OVER_TX_CAP')
  assert.equal(judgeTx(tx({delta: 3_000}), {now: NOW, balance: 0, dayTotal: 18_000}).code, 'OVER_DAY_CAP')
  assert.equal(judgeTx(tx({delta: 2_000}), {now: NOW, balance: 0, dayTotal: 18_000}).ok, true)
  const comp = tx({refId: 'shared_ebike_compensation:bike-1', delta: 200})
  assert.equal(judgeTx(comp, {now: NOW, balance: 0, lastAt: NOW - 60_000}).code, 'TOO_SOON')
  assert.equal(judgeTx(comp, {now: NOW, balance: 0, lastAt: NOW - 11 * 60_000}).ok, true)
  const spot = tx({refId: 'spot_bounty:elephant', delta: 120})
  assert.equal(judgeTx(spot, {now: NOW, balance: 0, claimedBefore: true}).code, 'ALREADY_CLAIMED')
  assert.equal(judgeTx({...spot, delta: 121}, {now: NOW, balance: 0}).code, 'OVER_TX_CAP')
  assert.equal(rewardRuleFor('mission_errand:mixue_staff_shift').maxPerTx, 180)
  assert.equal(judgeTx(tx({refId: 'mission_errand:mixue_staff_shift', delta: 181}), {now: NOW, balance: 0}).code, 'OVER_TX_CAP')
  // 私有规则可以收紧
  assert.equal(judgeTx(tx({delta: 100}), {now: NOW, balance: 0, rules: {fishing: {maxPerTx: 50, maxPerDay: 50}}}).code, 'OVER_TX_CAP')
})

test('balance never exceeds the money ceiling', () => {
  assert.deepEqual(judgeTx(tx({delta: 500}), {now: NOW, balance: ECONOMY_MAX_MONEY - 10}), {ok: true, delta: 10})
})

test('refunds are bounded by what was charged for the same ref', () => {
  const refund = tx({kind: 'refund', refId: 'drink:milk-tea x2', delta: 30})
  assert.equal(parseSettleBatch({txs: [refund]}).ok, false)
  const ok = tx({kind: 'refund', refId: 'drink:milk-teax2', delta: 30})
  assert.equal(judgeTx(ok, {now: NOW, balance: 0}).code, 'NO_PURCHASE')
  assert.equal(judgeTx(ok, {now: NOW, balance: 0, refundable: 20}).code, 'OVER_TX_CAP')
  assert.deepEqual(judgeTx(ok, {now: NOW, balance: 0, refundable: 30}), {ok: true, delta: 30})
})

test('mission payout cap covers every legitimate client payout', () => {
  assert.ok(missions.length >= 10)
  for (const m of missions) for (const first of [true, false]) {
    const cap = missionPayoutCap(m, first)
    // 与 web/src/game/missions.ts 一致：每段里程最多 1.3 × meterM，时间最多这段里程按 40 km/h 的秒数
    const taxiMax = m.line === 'taxi' ? m.steps.reduce((s, st) => { const meters = 1.3 * (st.meterM ?? 0); return s + meters * 0.08 + meters / (40 / 3.6) * 0.1 }, 0) : 0
    for (const soup of [0, 0.5, 0.95, 1]) for (const rider of [false, true]) {
      const pay = computeMissionPayout(m, soup, first, taxiMax, rider)
      assert.ok(pay <= cap, `${m.id} first=${first} soup=${soup} rider=${rider}: ${pay} > ${cap}`)
    }
  }
})

test('mission rewards need plausible timing and first clear only once', () => {
  const m = missions.find(x => x.id === 'noodle-01')
  const min = missionMinDurationMs(m)
  assert.ok(min > 5_000, `noodle-01 min ${min}`)
  const reward = (over = {}) => tx({refId: 'mission_first_clear:noodle-01', delta: 300, evidence: {startedAt: NOW - 120_000, finishedAt: NOW}, ...over})
  assert.deepEqual(judgeTx(reward(), {now: NOW, balance: 0, mission: m}), {ok: true, delta: 300})
  assert.equal(judgeTx(reward(), {now: NOW, balance: 0, mission: m, firstClearClaimed: true}).code, 'ALREADY_CLAIMED')
  assert.equal(judgeTx(reward({delta: missionPayoutCap(m, true) + 1}), {now: NOW, balance: 0, mission: m}).code, 'OVER_TX_CAP')
  assert.equal(judgeTx(reward({evidence: undefined}), {now: NOW, balance: 0, mission: m}).code, 'BAD_TIME')
  assert.equal(judgeTx(reward({evidence: {startedAt: NOW - 1000, finishedAt: NOW}}), {now: NOW, balance: 0, mission: m}).code, 'TOO_FAST')
  const repeat = reward({refId: 'mission_delivery:noodle-01', delta: 100})
  assert.equal(judgeTx(repeat, {now: NOW, balance: 0, mission: m, lastAt: NOW - 1000}).code, 'TOO_SOON')
  assert.equal(judgeTx(repeat, {now: NOW, balance: 0, mission: m, lastAt: NOW - 600_000}).ok, true)
})

test('guest merge credits at most the cap, once', () => {
  assert.equal(guestMergeCredit(ECONOMY_START_MONEY, false), 0)
  assert.equal(guestMergeCredit(ECONOMY_START_MONEY + 300, false), 300)
  assert.equal(guestMergeCredit(99_999_999, false), GUEST_MERGE_CAP)
  assert.equal(guestMergeCredit(99_999_999, true), 0)
  assert.equal(guestMergeCredit('9999', false), 0)
})

test('opening balance clamps existing cloud saves', () => {
  assert.equal(openingBalance({money: 1234}), 1234)
  assert.equal(openingBalance({money: -5}), 0)
  assert.equal(openingBalance({money: 1e12}), ECONOMY_MAX_MONEY)
  assert.equal(openingBalance({avatar: {}}), ECONOMY_START_MONEY)
  assert.equal(openingBalance(null), ECONOMY_START_MONEY)
})

test('daily buckets follow Beijing time', () => {
  const midnightCst = Date.UTC(2026, 11, 5, 16, 0, 0)
  assert.equal(shanghaiDay(midnightCst - 1) + 1, shanghaiDay(midnightCst))
})
