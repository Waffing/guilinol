import test from 'node:test'
import assert from 'node:assert/strict'
import {makeRng} from '../web/src/cards/deck.ts'
import {bestOil, zipai, zipaiAdvice, zipaiIsGroup, zipaiOil, zipaiWaits} from '../web/src/cards/rules/zipai.ts'
import {mahjong, mahjongAdvice, mahjongFan, mahjongFans, mahjongWaits} from '../web/src/cards/rules/mahjong.ts'
import {emptyCards, mergeCards, readCards, recordRound} from '../web/src/cards/save-block.ts'
import {beats, doudizhu, doudizhuOptions, doudizhuSuggest, identify} from '../web/src/cards/rules/doudizhu.ts'

const mk = (id, label, rank, suit, color = 'black') => ({id, label, rank, suit, color})
const repeated = (make, times) => Array.from({length: times}, (_, i) => make(i))

test('桂林字牌：牌堆与油数判定', () => {
  const s = zipai.newGame(50, makeRng(7), 'unit-zipai')
  assert.equal(s.seats[0].hand.length, 21)
  assert.equal(s.seats[1].hand.length, 20)
  assert.equal(s.seats[2].hand.length, 20)
  assert.equal(new Set(s.seats.flatMap(seat => seat.hand.map(c => c.id))).size, 61)
  const triples = Array.from({length: 7}, (_, r) =>
    [0, 1, 2].map(i => mk(`t${r}-${i}`, String(r + 1), r + 1, i === 2 ? 'b' : 's'))).flat()
  assert.ok(bestOil(triples) >= 21)
  assert.equal(zipaiOil([mk('a', '一', 1, 's'), mk('b', '二', 2, 's'), mk('c', '三', 3, 's')]), 2)
  assert.equal(zipaiOil([mk('a', '二', 2, 's'), mk('b', '七', 7, 's'), mk('c', '十', 10, 's', 'red')]), 5)
})

test('桂柳麻将：缺一门、平和与七对', () => {
  const s = mahjong.newGame(50, makeRng(11), 'unit-mahjong')
  assert.deepEqual(s.seats.map(seat => seat.hand.length), [14, 13, 13, 13])
  assert.equal(new Set(s.seats.flatMap(seat => seat.hand.map(c => c.id))).size, 53)
  const tile = (suit, n, i = 0) => mk(`${suit}${n}-${i}`, `${n}${suit}`, n, suit)
  const ping = [1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => tile('m', n))
    .concat([1, 2, 3].map(n => tile('p', n)), [tile('z', 1), tile('z', 1)])
  assert.ok(mahjongFan(ping, []) >= 1)
  const pairs = [1, 2, 3].flatMap(n => [1, 2].map(i => tile('m', n, i)))
    .concat([1, 2, 3].flatMap(n => [1, 2].map(i => tile('p', n, i))))
    .concat([1, 2].map(i => tile('z', 1, i)))
  assert.ok(mahjongFan(pairs, []) >= 4)
  const threeSuits = [1, 2, 3].flatMap(n => ['m', 'p', 's'].map(suit => tile(suit, n)))
    .concat([tile('z', 1), tile('z', 2), tile('z', 3), tile('z', 4), tile('z', 5)])
  assert.equal(mahjongFan(threeSuits, []), -1)
})

test('斗地主：牌型识别与比较', () => {
  const c = (rank, i = 0, suit = 'S') => mk(`${suit}${rank}-${i}`, String(rank), rank, suit, suit === 'H' ? 'red' : 'black')
  assert.equal(identify([c(7)])?.type, 'single')
  assert.equal(identify([c(7), c(7, 1, 'H')])?.type, 'pair')
  assert.equal(identify([c(7), c(8), c(9), c(10), c(11)])?.type, 'straight')
  assert.equal(identify([c(7), c(7, 1, 'H'), c(8), c(8, 1, 'H'), c(9), c(9, 1, 'H')])?.type, 'pairStraight')
  assert.equal(identify(repeated(i => c(5, i, ['S', 'H', 'C', 'D'][i]), 4))?.type, 'bomb')
  assert.equal(identify([mk('j1', '小王', 16, 'J'), mk('j2', '大王', 17, 'J', 'red')])?.type, 'rocket')
  assert.equal(beats(identify(repeated(i => c(5, i, ['S', 'H', 'C', 'D'][i]), 4)), identify([c(9)])), true)
  assert.equal(beats(identify([c(9)]), identify(repeated(i => c(5, i, ['S', 'H', 'C', 'D'][i]), 4))), false)
})

function playRound(game, seed) {
  const s = game.newGame(50, makeRng(seed), `unit-${game.id}-${seed}`)
  for (let step = 0; step < 2000 && s.phase !== 'over'; step++) {
    if (s.turn !== 0) { game.aiStep(s); continue }
    if (game.id === 'doudizhu') {
      if (s.phase === 'bid') { game.action(s, seed % 3 ? 'bid' : 'nobid'); continue }
      if (s.phase === 'play') {
        const suggestion = doudizhuSuggest(s)
        if (!suggestion) { game.action(s, 'pass'); continue }
        const ids = new Set(suggestion.map(card => card.id))
        s.selection = s.seats[0].hand.map((card, i) => ids.has(card.id) ? i : -1).filter(i => i >= 0)
        game.action(s, 'play')
        continue
      }
    } else {
      if (s.actions.some(action => action.id === 'hu' || action.id === 'huClaim')) { game.action(s, 'huClaim' === s.actions.find(a => a.id === 'huClaim')?.id ? 'huClaim' : 'hu'); continue }
      if (s.phase === 'claim') { game.action(s, 'pass'); continue }
      if (s.phase === 'discard') { s.selection = [0]; game.action(s, 'discard'); continue }
    }
    game.aiStep(s)
  }
  return s
}

for (const game of [zipai, mahjong, doudizhu]) {
  test(`${game.name}：20 局随机对局都能正常结束`, () => {
    for (let seed = 1; seed <= 20; seed++) {
      const s = playRound(game, seed)
      assert.equal(s.phase, 'over', `${game.id} seed ${seed} stuck at ${s.phase} turn ${s.turn}`)
      assert.ok(s.result, `${game.id} seed ${seed} has no result`)
      assert.ok(s.log.length > 0)
      assert.ok(s.seats.every(seat => seat.hand.length >= 0 && Number.isFinite(seat.score)))
    }
  })
}

test('每日首胜奖励：一天一次、输牌不给、跨天再给、调回时间不给', () => {
  const block = emptyCards(), day1 = Date.UTC(2026, 10, 30, 15, 59), day2 = day1 + 60_000
  assert.deepEqual(recordRound(block, 'zipai', -100, false, day1), {delta: -100, bonus: 0})
  assert.equal(block.games.zipai.best, 0)
  assert.deepEqual(recordRound(block, 'zipai', 100, true, day1), {delta: 150, bonus: 50})
  assert.deepEqual(recordRound(block, 'mahjong', 100, true, day1), {delta: 100, bonus: 0})
  assert.equal(recordRound(block, 'mahjong', 100, true, day2).bonus, 50)
  assert.equal(recordRound(block, 'mahjong', 100, true, day1).bonus, 0)
  assert.equal(readCards(JSON.parse(JSON.stringify(block))).bonusDay, '2026-12-01')
  assert.equal(readCards({games: {}}).bonusDay, '')
  assert.equal(mergeCards(emptyCards(), block).bonusDay, '2026-12-01')
})

const tile = (suit, n, i = 0) => mk(`${suit}${n}-${i}`, `${n}${suit}`, n, suit)
const row = (suit, ...ranks) => ranks.map((n, i) => tile(suit, n, `${i}${ranks.length}`))

test('桂柳麻将：杠后能胡、重复顺子能胡、吃牌不算碰碰胡', () => {
  const kong = {label: '杠', cards: [0, 1, 2, 3].map(i => tile('p', 5, `k${i}`))}
  const chi = {label: '吃', cards: row('m', 1, 2, 3)}
  const names = (...args) => mahjongFans(...args)?.map(v => v.name)
  assert.ok(names([...row('m', 1, 2, 3, 4, 5, 6, 7, 8, 9), ...row('z', 1, 1)], [kong]).includes('平胡'))
  assert.ok(names([...row('m', 2, 3, 4), ...row('p', 2, 2, 3, 3, 4, 4, 6, 6, 6), ...row('z', 5, 5)], []))
  assert.ok(!names([...row('p', 2, 2, 2, 3, 3, 3, 4, 4, 4), ...row('z', 5, 5)], [chi]).includes('碰碰胡'))
  assert.ok(names([...row('p', 2, 2, 2, 3, 3, 3, 4, 4, 4), ...row('z', 5, 5)], [kong]).includes('碰碰胡'))
  assert.deepEqual(mahjongWaits([...row('m', 1, 2, 3, 4, 5, 6, 7, 8), ...row('p', 2, 2, 2, 5, 5)], []).map(c => c.label), ['3万', '6万', '9万'])
})

test('桂柳麻将：点炮只有放铳的人付，自摸三家付', () => {
  const s = mahjong.newGame(10, makeRng(3), 'pay')
  s.seats[0].hand = [...row('m', 1, 2, 3, 4, 5, 6, 7, 8, 9), ...row('p', 2, 2, 2), tile('z', 1, 'a')]
  s.seats[1].hand = [tile('z', 1, 'b'), ...row('s', 1, 4, 7, 9)]
  s.seats[2].hand = s.seats[3].hand = []
  s.turn = 1
  s.seats[1].human = true
  s.selection = [0]
  mahjong.action(s, 'discard', 1)
  assert.equal(s.phase, 'claim')
  mahjong.action(s, 'huClaim', 0)
  assert.equal(s.result.deltas[0], -s.result.deltas[1])
  assert.deepEqual(s.result.deltas.slice(2), [0, 0])
  const z = mahjong.newGame(10, makeRng(3), 'self')
  z.seats[0].hand = [...row('m', 1, 2, 3, 4, 5, 6, 7, 8, 9), ...row('p', 2, 2, 2), tile('z', 1, 'a'), tile('z', 1, 'b')]
  mahjong.action(z, 'hu', 0)
  assert.equal(z.result.deltas.reduce((a, b) => a + b, 0), 0)
  assert.ok(z.result.deltas.slice(1).every(v => v < 0))
})

test('桂柳麻将：暗杠补牌，牌河按家分开', () => {
  const s = mahjong.newGame(10, makeRng(5), 'kong')
  s.seats[0].hand = [...row('m', 1, 1, 1, 1), ...row('p', 1, 2, 3, 4, 5, 6, 7, 8), ...row('z', 1, 2)]
  mahjong.action(s, 'selfgang:m1', 0)
  assert.equal(s.seats[0].melds[0].cards.length, 4)
  assert.equal(s.seats[0].hand.length, 11)
  s.selection = [10]
  mahjong.action(s, 'discard', 0)
  const rivers = s.data.rivers.flat().map(c => c.id).sort()
  assert.deepEqual(rivers, s.discard.map(c => c.id).sort())
})

test('斗地主：自动「要不起」只在真的没有牌能压时触发（与穷举一致）', () => {
  const rng = makeRng(99)
  let none = 0, some = 0
  for (let round = 0; round < 60; round++) {
    const s = doudizhu.newGame(10, makeRng(round + 1), `opt-${round}`)
    const all = [...s.seats[0].hand, ...s.seats[1].hand].sort(() => rng() - .5)
    const hand = all.slice(0, 9)
    const rivals = {...s, phase: 'play', turn: 1, data: {...s.data, lastPlay: null}, seats: s.seats.map((v, i) => i === 1 ? {...v, hand: all.slice(9, 26)} : v)}
    const leads = doudizhuOptions(rivals, 1)
    const lead = identify(leads[Math.floor(rng() * leads.length)])
    let exists = false
    for (let mask = 1; mask < 512 && !exists; mask++) {
      const combo = identify(hand.filter((_, i) => mask >> i & 1))
      exists = !!combo && beats(combo, lead)
    }
    s.phase = 'play'; s.turn = 0; s.seats[0].hand = hand; s.data.lastPlay = {seat: 1, combo: lead}
    assert.equal(doudizhuOptions(s, 0).length > 0, exists, JSON.stringify([hand.map(c => c.label), lead.cards.map(c => c.label)]))
    for (const cards of doudizhuOptions(s, 0)) assert.ok(beats(identify(cards), lead))
    exists ? some++ : none++
  }
  assert.ok(none > 5 && some > 5, `${none}/${some}`)
})

const zp = (suit, ...ranks) => ranks.map((n, i) => mk(`${suit}${n}-${i}-${ranks.length}`, String(n), n, suit, [2, 7, 10].includes(n) ? 'red' : 'black'))

test('桂林字牌：重复顺子、二七十、听牌与建议', () => {
  assert.equal(bestOil(zp('s', 3, 3, 4, 4, 5, 5)), 4)
  assert.equal(bestOil(zp('s', 2, 7, 10)), 7)
  assert.equal(bestOil(zp('s', 1, 3, 9)), -1)
  assert.ok(zipaiIsGroup(zp('b', 10, 1, 5)))
  assert.ok(!zipaiIsGroup([...zp('s', 1, 2), ...zp('b', 3)]))
  const hand = [...zp('s', 2, 7, 10, 3, 4, 5, 8, 8, 8), ...zp('b', 2, 7, 10, 1, 5, 10, 3, 4, 5, 8, 9)]
  assert.deepEqual(zipaiWaits(hand, []).map(c => c.label), ['壹', '陆', '柒', '拾'])
  const extra = zp('s', 1)[0]
  const all = [...hand, extra]
  assert.ok(zipaiWaits(all, [], zipaiAdvice(all, [])).length >= 4)
})

test('桂林字牌：能吃中间的牌、多种吃法、牌摸完就荒庄', () => {
  const s = zipai.newGame(10, makeRng(8), 'eat')
  s.seats[0].human = s.seats[1].human = true
  s.seats[0].hand = zp('s', 3, 9)
  s.seats[1].hand = zp('s', 1, 2, 4, 5)
  s.seats[2].hand = []
  s.selection = [0]
  zipai.action(s, 'discard', 0)
  assert.deepEqual(s.actions.map(a => a.id), ['eat', 'eat:1', 'eat:2', 'pass'])
  zipai.action(s, 'eat:1', 1)
  assert.equal(s.seats[1].melds[0].cards.map(c => c.rank).join(), '2,3,4')
  assert.ok(!s.discard.some(c => c.rank === 3))
  s.pool = []
  s.seats[2].human = true
  s.selection = [0]
  zipai.action(s, 'discard', 1)
  assert.equal(s.phase, 'over')
  assert.equal(s.result.title, '荒庄')
})

test('桂柳麻将：建议先打最少的一门', () => {
  const hand = [...row('m', 1, 2, 3, 4, 5, 6), ...row('p', 1, 2, 3, 4, 5, 6), ...row('s', 9), ...row('z', 1)]
  assert.equal(hand[mahjongAdvice(hand, [])].suit, 's')
})
