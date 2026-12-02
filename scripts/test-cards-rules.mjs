import test from 'node:test'
import assert from 'node:assert/strict'
import {makeRng} from '../web/src/cards/deck.ts'
import {bestOil, zipai, zipaiAdvice, zipaiIsGroup, zipaiOil, zipaiWaits} from '../web/src/cards/rules/zipai.ts'
import {MJ_CAP, mahjong, mahjongAdvice, mahjongFans, mahjongShape, mahjongTimes, mahjongWaits} from '../web/src/cards/rules/mahjong.ts'
import {emptyCards, mergeCards, readCards, recordRound} from '../web/src/cards/save-block.ts'
import {beats, doudizhu, doudizhuOptions, doudizhuSuggest, identify} from '../web/src/cards/rules/doudizhu.ts'
import {createComic} from '../web/src/cards/comic.ts'
import {readView} from '../web/src/cards/table3d.ts'
import * as THREE from 'three'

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
  assert.equal(mahjongTimes(ping, []), 2)
  const pairs = [1, 2, 3].flatMap(n => [1, 2].map(i => tile('m', n, i)))
    .concat([1, 2, 3].flatMap(n => [1, 2].map(i => tile('p', n, i))))
    .concat([1, 2].map(i => tile('z', 1, i)))
  assert.equal(mahjongTimes(pairs, []), 4)
  const threeSuits = [1, 2, 3].flatMap(n => ['m', 'p', 's'].map(suit => tile(suit, n)))
    .concat([tile('z', 1), tile('z', 2), tile('z', 3), tile('z', 4), tile('z', 5)])
  assert.equal(mahjongTimes(threeSuits, []), -1)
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

test('桂柳麻将：翻倍番型、七对系列、门清、全求人与 16 倍封顶', () => {
  const names = (...args) => mahjongFans(...args)?.map(v => v.name)
  // 七对 ×4、豪华七对 ×8、双豪华七对 ×16（均不重计门清与碰碰胡）
  const qiDui = [...row('m', 1, 1, 2, 2, 3, 3), ...row('p', 4, 4, 5, 5, 6, 6), ...row('z', 1, 1)]
  assert.deepEqual(mahjongFans(qiDui, []), [{name: '七对', times: 4}])
  assert.equal(mahjongTimes(qiDui, []), 4)

  const haoQi = [...row('m', 1, 1, 1, 1, 2, 2, 3, 3), ...row('p', 4, 4, 5, 5, 6, 6)]
  assert.deepEqual(mahjongFans(haoQi, []), [{name: '豪华七对', times: 8}])
  assert.equal(mahjongTimes(haoQi, []), 8)

  const shuangHaoQi = [...row('m', 1, 1, 1, 1, 2, 2, 2, 2, 3, 3), ...row('p', 4, 4, 5, 5)]
  assert.deepEqual(mahjongFans(shuangHaoQi, []), [{name: '双豪华七对', times: 16}])
  assert.equal(mahjongTimes(shuangHaoQi, []), 16)

  // 清一色七对 = 4 × 4 = 16；字一色七对 = 8 × 4 → 封顶 16
  const qingQi = row('m', 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7)
  assert.equal(mahjongTimes(qingQi, []), 16)
  const ziQi = row('z', 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7)
  assert.equal(mahjongTimes(ziQi, []), MJ_CAP)

  // 门清 ×2：暗杠不破、碰破；平胡只在无其他项时出现
  const anGang = {label: '暗杠 2筒 2筒 2筒 2筒', cards: row('p', 2, 2, 2, 2)}
  const peng = {label: '碰 2筒 2筒 2筒', cards: row('p', 2, 2, 2)}
  const hand11 = [...row('m', 1, 2, 3, 4, 5, 6, 7, 8, 9), ...row('z', 1, 1)]
  assert.deepEqual(names(hand11, [anGang]), ['门清'])
  assert.equal(mahjongTimes(hand11, [anGang]), 2)
  assert.deepEqual(names(hand11, [peng]), ['平胡'])
  assert.equal(mahjongTimes(hand11, [peng]), 1)

  // 全求人 ×2：4 副吃/碰/明杠单吊点炮才算，自摸或含暗杠不算
  const melds4 = [
    {label: '吃 1万 2万 3万', cards: row('m', 1, 2, 3)},
    {label: '碰 2筒 2筒 2筒', cards: row('p', 2, 2, 2)},
    {label: '碰 3筒 3筒 3筒', cards: row('p', 3, 3, 3)},
    {label: '杠 4筒 4筒 4筒 4筒', cards: row('p', 4, 4, 4, 4)},
  ]
  assert.deepEqual(names([tile('z', 1, 'a')], melds4, tile('z', 1, 'b'), false), ['全求人'])
  assert.equal(mahjongTimes([tile('z', 1, 'a')], melds4, tile('z', 1, 'b'), false), 2)
  assert.deepEqual(names([tile('z', 1, 'a'), tile('z', 1, 'b')], melds4, undefined, true), ['平胡'])
  assert.equal(mahjongTimes([tile('z', 1, 'a')], melds4, tile('z', 1, 'b'), true), 1)
  assert.deepEqual(names([tile('z', 1, 'a')], [...melds4.slice(0, 3), anGang], tile('z', 1, 'b'), false), ['平胡'])

  // 缺一门 -1，但 mahjongShape 识别出牌型已齐
  const threeSuitsWin = [...row('m', 1, 2, 3), ...row('p', 4, 5, 6), ...row('s', 7, 8, 9), ...row('z', 1, 1, 1, 5, 5)]
  assert.equal(mahjongShape(threeSuitsWin, []), true)
  assert.equal(mahjongTimes(threeSuitsWin, []), -1)
})

test('桂柳麻将：点炮只有放铳的人付一份，自摸三家付且自摸不加倍', () => {
  const s = mahjong.newGame(10, makeRng(3), 'pay')
  s.seats[0].hand = [...row('m', 1, 2, 3, 4, 5, 6, 7, 8, 9), ...row('p', 2, 2, 2), tile('z', 1, 'a')]
  s.seats[1].hand = [tile('z', 1, 'b'), ...row('s', 1, 4, 7, 9)]
  s.seats[2].hand = s.seats[3].hand = []
  s.pool = [mk('f1', '2万', 2, 'm'), mk('f2', '西', 3, 'z'), mk('r', '8万', 8, 'm')]
  s.turn = 1
  s.seats[1].human = true
  s.selection = [0]
  mahjong.action(s, 'discard', 1)
  assert.equal(s.phase, 'claim')
  mahjong.action(s, 'huClaim', 0)
  assert.deepEqual(s.result.deltas, [20, -20, 0, 0])

  const z = mahjong.newGame(10, makeRng(3), 'self')
  z.seats[0].hand = [...row('m', 1, 2, 3, 4, 5, 6, 7, 8, 9), ...row('p', 2, 2, 2), tile('z', 1, 'a'), tile('z', 1, 'b')]
  z.pool = [mk('f1', '2万', 2, 'm'), mk('f2', '西', 3, 'z'), mk('r', '8万', 8, 'm')]
  mahjong.action(z, 'hu', 0)
  assert.deepEqual(z.result.deltas, [60, -20, -20, -20])
})

test('桂柳麻将：规格 6.4 三个标准算例、荒庄杠分作废与三门齐提示', () => {
  const table = id => mahjong.newGame(10, makeRng(1), id, {
    seatNames: ['A', 'B', 'C', 'D'],
    humans: [true, true, true, true],
  })

  // 算例 1：闲家 B 非门清点炮平胡 C，翻二万、西风（0 鱼）→ B+10 C-10
  const c1 = table('spec-6.4-1')
  c1.seats[1].melds = [{label: '吃 1万 2万 3万', cards: row('m', 1, 2, 3)}]
  c1.seats[1].hand = [...row('m', 4, 5, 6, 7, 8, 9), ...row('p', 2, 2, 2), tile('p', 5, 'a')]
  c1.seats[2].hand = [tile('p', 5, 'b'), tile('s', 9, 's9')]
  c1.seats[0].hand = c1.seats[3].hand = []
  c1.pool = [mk('f1', '2万', 2, 'm'), mk('f2', '西', 3, 'z'), mk('r', '8万', 8, 'm')]
  c1.turn = 2
  c1.selection = [0]
  mahjong.action(c1, 'discard', 2)
  mahjong.action(c1, 'huClaim', 1)
  assert.deepEqual(c1.result.deltas, [0, 10, -10, 0])

  // 算例 1 变体：B 门清 + 中 1 鱼 → C 付 2 × 2 × 10 = 40
  const c1b = table('spec-6.4-1b')
  c1b.seats[1].hand = [...row('m', 1, 2, 3, 4, 5, 6, 7, 8, 9), ...row('p', 2, 2, 2), tile('p', 5, 'a')]
  c1b.seats[2].hand = [tile('p', 5, 'b'), tile('s', 9, 's9')]
  c1b.seats[0].hand = c1b.seats[3].hand = []
  c1b.pool = [mk('f1', '1万', 1, 'm'), mk('f2', '西', 3, 'z'), mk('r', '8万', 8, 'm')]
  c1b.turn = 2
  c1b.selection = [0]
  mahjong.action(c1b, 'discard', 2)
  mahjong.action(c1b, 'huClaim', 1)
  assert.deepEqual(c1b.result.deltas, [0, 40, -40, 0])

  // 算例 2：庄家 A 自摸清一色七对 + 1 鱼（五条）→ 三家各 -320，A +960
  const c2 = table('spec-6.4-2')
  c2.seats[0].hand = row('m', 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7)
  c2.pool = [mk('f1', '5条', 5, 's'), mk('f2', '西', 3, 'z'), mk('r', '8万', 8, 'm')]
  mahjong.action(c2, 'hu', 0)
  assert.deepEqual(c2.result.deltas, [960, -320, -320, -320])

  // 算例 3：B 先碰 A 的 2筒，再补杠 2筒，补牌自摸碰碰胡 + 杠上花，翻一筒、红中（2 鱼）→ A-130 B+370 C-120 D-120
  const c3 = table('spec-6.4-3')
  c3.seats[0].hand = [mk('p2a', '2筒', 2, 'p'), ...row('m', 2, 5, 8)]
  c3.seats[1].hand = [
    mk('p2b', '2筒', 2, 'p'), mk('p2c', '2筒', 2, 'p'), mk('p2d', '2筒', 2, 'p'),
    ...row('m', 1, 1, 1, 3, 3, 3, 5, 5, 5), mk('z1a', '东', 1, 'z'),
  ]
  c3.seats[2].hand = [tile('s', 2, 'c')]
  c3.seats[3].hand = [tile('s', 8, 'd')]
  c3.pool = [mk('z1b', '东', 1, 'z'), mk('f1', '1筒', 1, 'p'), mk('f2', '中', 5, 'z'), mk('r', '8万', 8, 'm')]
  c3.turn = 0
  c3.selection = [0]
  mahjong.action(c3, 'discard', 0)
  mahjong.action(c3, 'peng', 1)
  mahjong.action(c3, 'selfgang:p2', 1)
  mahjong.action(c3, 'hu', 1)
  assert.deepEqual(c3.result.deltas, [-130, 370, -120, -120])

  // 荒庄杠分作废：开杠后摸完牌墙无人胡，deltas 全 0
  const drawGame = mahjong.newGame(10, makeRng(9), 'draw-kong')
  drawGame.seats[0].hand = [...row('m', 1, 1, 1, 1), ...row('p', 1, 2, 3, 4, 5, 6, 7, 8), ...row('z', 1, 2)]
  drawGame.seats[1].hand = row('s', 1, 4, 7)
  drawGame.seats[2].hand = row('s', 2, 5, 8)
  drawGame.seats[3].hand = row('s', 3, 6, 9)
  drawGame.pool = [tile('z', 3, 'last')]
  mahjong.action(drawGame, 'selfgang:m1', 0)
  assert.equal(drawGame.data.kongs.length, 1)
  drawGame.selection = [0]
  mahjong.action(drawGame, 'discard', 0)
  assert.equal(drawGame.phase, 'over')
  assert.equal(drawGame.result.title, '荒庄')
  assert.deepEqual(drawGame.result.deltas, [0, 0, 0, 0])
  assert.deepEqual(drawGame.seats.map(v => v.score), [0, 0, 0, 0])

  // 三门齐被缺一门挡住时：点炮记日志，摸牌改 prompt
  const hint = mahjong.newGame(10, makeRng(4), 'three-suit-hint')
  hint.seats[0].hand = [...row('m', 1, 2, 3), ...row('p', 4, 5, 6), ...row('s', 7, 8, 9), ...row('z', 1, 1, 1), mk('z5a', '中', 5, 'z')]
  hint.seats[1].hand = hint.seats[2].hand = []
  hint.seats[3].hand = [mk('z5b', '中', 5, 'z'), mk('m9', '9万', 9, 'm')]
  hint.seats[3].human = true
  hint.pool = [mk('z5c', '中', 5, 'z'), mk('r', '8万', 8, 'm')]
  hint.turn = 3
  hint.selection = [0]
  mahjong.action(hint, 'discard', 3)
  assert.ok(hint.log.some(line => line.includes('差缺一门：中 本可以胡')))
  assert.equal(hint.prompt, '牌型齐了，但万筒条三门都有——缺一门才能胡')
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

test('牌桌视角读取：无痕模式 localStorage 异常时安全回退第一视角', () => {
  const prev = globalThis.localStorage
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() { throw new Error('SecurityError') },
    })
    assert.equal(readView(), 'seat')
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {getItem: k => k === 'glol.cards.view' ? 'top' : null},
    })
    assert.equal(readView(), 'top')
  } finally {
    if (prev === undefined) delete globalThis.localStorage
    else Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: prev})
  }
})

test('漫画层：动态减少动态效果取消冲击滤镜、右下签筒避让与 dispose 彻底清理', () => {
  const prevDoc = globalThis.document
  const prevWin = globalThis.window
  const prevMM = globalThis.matchMedia
  const makeEl = tag => {
    const classes = new Set()
    const el = {
      tag,
      children: [],
      parentElement: null,
      dataset: {},
      style: {cssText: '', filter: '', animationDelay: ''},
      textContent: '',
      attributes: {},
      get className() { return [...classes].join(' ') },
      set className(v) { classes.clear(); for (const c of String(v).split(/\s+/).filter(Boolean)) classes.add(c) },
      classList: {
        add: (...xs) => xs.forEach(x => classes.add(x)),
        remove: (...xs) => xs.forEach(x => classes.delete(x)),
        toggle: (x, on) => { const next = on ?? !classes.has(x); next ? classes.add(x) : classes.delete(x); return next },
        contains: x => classes.has(x),
      },
      setAttribute(k, v) { this.attributes[k] = v },
      append(...nodes) { for (const n of nodes) this.appendChild(n) },
      appendChild(n) { n.parentElement = this; this.children.push(n); return n },
      replaceChildren() { for (const c of this.children) c.parentElement = null; this.children = [] },
      remove() {
        if (!this.parentElement) return
        this.parentElement.children = this.parentElement.children.filter(c => c !== this)
        this.parentElement = null
      },
      querySelectorAll(sel) {
        if (sel === '.cd-call') return this.children.filter(c => c.classList.contains('cd-call'))
        if (sel === '.cd-pow') return this.children.filter(c => c.classList.contains('cd-pow'))
        return this.children.filter(c => c.dataset.born)
      },
      get offsetWidth() { return 1 },
    }
    return el
  }
  const activeTimers = new Set()
  let nextTid = 1
  const listeners = new Set()
  const mq = {
    matches: false,
    addEventListener(type, fn) { if (type === 'change') listeners.add(fn) },
    removeEventListener(type, fn) { if (type === 'change') listeners.delete(fn) },
  }
  const prevClearTimeout = globalThis.clearTimeout
  try {
    globalThis.document = {createElement: makeEl}
    globalThis.window = {
      setTimeout(fn) { const id = nextTid++; activeTimers.add(id); return id },
    }
    globalThis.clearTimeout = id => { activeTimers.delete(id) }
    globalThis.matchMedia = () => mq

    const canvas = makeEl('canvas')
    const host = makeEl('div')
    const camera = new THREE.PerspectiveCamera(45, 1280 / 720, 0.1, 100)
    camera.position.set(0, 10, 10)
    camera.lookAt(0, 0, 0)
    camera.updateMatrixWorld()
    const comic = createComic({canvas, camera, calm: false})
    comic.mount(host, 1280, 720)

    // 1. 杠触发冲击帧滤镜和震屏，随后动态开启 prefers-reduced-motion 应立刻清除滤镜并切为 calm
    comic.pop('kong', '杠!!', new THREE.Vector3(0, 0, 0))
    assert.ok(canvas.style.filter.includes('invert(1)'))
    assert.equal(host.classList.contains('cd-quake'), true)
    mq.matches = true
    for (const fn of [...listeners]) fn()
    assert.equal(canvas.style.filter, '')
    assert.equal(host.classList.contains('cd-quake'), false)
    assert.equal(host.children[0].classList.contains('calm'), true)

    // 2. 右下角签筒区域的气泡应被推离签筒区，且同屏并发受限（爆字 <= 1、喊牌 <= 2）
    mq.matches = false
    for (const fn of [...listeners]) fn()
    comic.clear()
    comic.pop('pon', '碰!', new THREE.Vector3(0, 0, 0))
    comic.pop('kong', '杠!!', new THREE.Vector3(0, 0, 0))
    assert.equal(host.children[0].children.filter(c => c.classList.contains('cd-pow')).length, 1)
    // 直接给一个投影到右下角的点（x > 0, y < 0）
    const br = new THREE.Vector3(0.95, -0.9, 0).unproject(camera)
    comic.pop('call', '1万！', br)
    comic.pop('call', '2万！', br)
    comic.pop('call', '5筒！', br)
    const calls = host.children[0].children.filter(c => c.classList.contains('cd-call'))
    assert.equal(calls.length, 2)
    const bubble = calls.at(-1)
    const topMatch = /top:([\d.]+)px/.exec(bubble.style.cssText)
    assert.ok(topMatch && Number(topMatch[1]) <= 720 - 168, `bubble should stay clear of view sticks, got ${bubble.style.cssText}`)

    // 3. dispose 应清光定时器、事件监听、滤镜与 DOM 层
    comic.dispose()
    assert.equal(activeTimers.size, 0)
    assert.equal(listeners.size, 0)
    assert.equal(host.children.length, 0)
    assert.equal(canvas.style.filter, '')
  } finally {
    globalThis.document = prevDoc
    globalThis.window = prevWin
    globalThis.matchMedia = prevMM
    globalThis.clearTimeout = prevClearTimeout
  }
})
