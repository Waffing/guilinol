/** 新手教学（桂林字牌、桂柳麻将）：一步一页，带动手练习；对错、倍数和油数都由真正的规则引擎判定，和实际牌局一致。 */
import {faceHtml} from './faces'
import {MJ_CAP, mahjongFans, mahjongTimes, mahjongWaits} from './rules/mahjong'
import {zipaiIsGroup, zipaiOil, zipaiWaits} from './rules/zipai'
import type {CardGameId} from './save-block'
import type {CardView, MeldView} from './types'

type TutorialGame = 'zipai' | 'mahjong'
const DONE_KEY: Record<TutorialGame, string> = {zipai: 'glol.cards.zipaiTutorial', mahjong: 'glol.cards.mahjongTutorial'}
const SMALL = '一二三四五六七八九十'
const BIG = '壹贰叁肆伍陆柒捌玖拾'

let seq = 0
/** 写法：'二七十' 小写、'贰柒拾' 大写，直接按字造牌。 */
const cards = (text: string): CardView[] => [...text].map(ch => {
  const suit = SMALL.includes(ch) ? 's' : 'b'
  const rank = (suit === 's' ? SMALL : BIG).indexOf(ch) + 1
  return {id: `tut-${seq++}`, label: ch, rank, suit, color: [2, 7, 10].includes(rank) ? 'red' : 'black'}
})

interface Pick {
  hand: CardView[]
  /** 选几张 */
  size: number
  check: (picked: CardView[]) => string | null
  ok: string
}
interface Choice {options: string[]; answer: number; ok: string; no: string}
interface Step {title: string; text: string[]; groups?: {cards: CardView[]; note: string}[]; pick?: Pick; choice?: Choice}

function zipaiSteps(): Step[] {
  const win = ['二七十', '一五十', '三四五', '贰柒拾', '肆伍陆', '八八捌', '玖玖玖'].map(cards)
  const oils = win.map(zipaiOil)
  const total = oils.reduce((a, b) => a + b, 0)
  const ready = cards('二七十一五十三四五贰柒拾肆伍陆八八捌玖玖')
  const spare = cards('肆')[0]
  const waits = zipaiWaits(ready, []).map(c => c.label)
  return [
    {
      title: '先认牌',
      text: ['一共 80 张：小写一到十、大写壹到拾，每个字四张。', '二、七、十（贰、柒、拾）是红字，每张多算 1 油。'],
      groups: [{cards: cards(SMALL), note: '小写'}, {cards: cards(BIG), note: '大写'}],
    },
    {
      title: '三张凑一句',
      text: ['顺子、二七十、一五十都要同一种写法，大小写不能混。', '同一个字三张也算一句，这个可以大小写混着凑。'],
      groups: ['四五六', '二七十', '壹伍拾', '八八捌'].map((text, i) => {
        const g = cards(text)
        return {cards: g, note: `${['顺子', '二七十', '一五十', '同字三张'][i]} · ${zipaiOil(g)} 油`}
      }),
    },
    {
      title: '练一练：凑一句',
      text: ['从下面点出三张，凑成一句。'],
      pick: {
        hand: cards('二叁七五柒十玖四'), size: 3, ok: '对，二七十是一句，红字多，油也高。',
        check: picked => zipaiIsGroup(picked) ? null : '这三张凑不成一句。提示：找找三张小写的红字。',
      },
    },
    {
      title: '算油',
      text: ['顺子 2 油，同字三张 3 油，二七十和一五十 4 油，同字四张 6 油；每张红字再加 1 油。'],
      groups: [{cards: cards('贰柒拾'), note: '这一句多少油？'}],
      choice: {options: ['4 油', '5 油', '7 油'], answer: 2, ok: '对，4 油加三张红字，一共 7 油。', no: '还要加上三张红字，每张 1 油。'},
    },
    {
      title: '怎么算胡',
      text: [`手里和吃碰的加起来 21 张，正好分成七句，并且满 15 油，就能胡。下面这手一共 ${total} 油。`],
      groups: win.map((g, i) => ({cards: g, note: `${oils[i]} 油`})),
    },
    {
      title: '吃和碰',
      text: ['上家打出的牌，能和你手里两张凑成顺子、二七十或一五十，可以吃；只有下家能吃。', '任何一家打出的牌，你手里有两张同样的字，可以碰。', '吃碰完要打出一张。有人能胡，先让胡；碰比吃优先。'],
      choice: {options: ['只有下家能吃', '谁都能吃'], answer: 0, ok: '对。碰和胡才是谁都可以。', no: '吃只有下家可以，碰和胡才是谁都可以。'},
    },
    {
      title: '练一练：听牌',
      text: [`这手 20 张只差一张就胡，能胡：${waits.join('、')}。点出多余的那一张打掉，留下这手听牌。`],
      pick: {
        hand: [...ready, spare], size: 1, ok: '对，打掉它就在等牌了。牌局里，打了能听的牌会标「听」。',
        check: ([one]) => zipaiWaits([...ready, spare].filter(c => c.id !== one.id), []).length
          ? null : '打掉这张就不听了。提示：肆伍陆已经成句，多出来一张肆。',
      },
    },
    {
      title: '可以开打了',
      text: ['轮到你先摸一张，再打一张：点一下选牌，再点同一张打出。', '拿不准就点「提示」，会帮你选一张建议打的牌。', '牌摸完没人胡就是荒庄，不输不赢。'],
    },
  ]
}

const HONORS = '东南西北中发白'
const SUIT_NAME: Record<string, string> = {m: '万', p: '筒', s: '条'}
/** 写法：'123m 55p 5z'，数字后跟门类（m 万 / p 筒 / s 条 / z 字：1-7 = 东南西北中发白）。 */
const tiles = (text: string): CardView[] => text.split(' ').flatMap(part => {
  const suit = part.at(-1)!
  return [...part.slice(0, -1)].map(d => {
    const rank = Number(d)
    const label = suit === 'z' ? HONORS[rank - 1] : `${rank}${SUIT_NAME[suit]}`
    const color = suit === 'z' ? (['black', 'black', 'black', 'black', 'red', 'jade', 'blue'] as const)[rank - 1] : suit === 'm' ? 'black' : suit === 'p' ? 'blue' : 'jade'
    return {id: `tut-${seq++}`, label, rank, suit, color}
  })
})
const same = (a: CardView, b: CardView): boolean => a.suit === b.suit && a.rank === b.rank
/** 三张能不能成一句：同一张三张，或同一门（不含字牌）三张连着。 */
const mahjongGroup = (g: CardView[]): boolean => {
  if (g.length !== 3) return false
  if (g.every(c => same(c, g[0]))) return true
  const r = g.map(c => c.rank).sort((a, b) => a - b)
  return g[0].suit !== 'z' && g.every(c => c.suit === g[0].suit) && r[1] === r[0] + 1 && r[2] === r[1] + 1
}

function mahjongSteps(): Step[] {
  const win = ['123m', '456m', '789m', '222p', '11z'].map(tiles)
  const winFans = mahjongFans(win.flat(), []) ?? []
  const three = tiles('123m 456p 789s 111z 55z')
  const pure = tiles('111m 234m 456m 789m 99m')
  const pureFans = mahjongFans(pure, []) ?? []
  const pureFan = mahjongTimes(pure, [])
  // 碰出去的牌也算进门类：手里只有万、筒，碰了一组条子，三门齐了。
  const wan = tiles('123m 456m 789m 55p')
  const pengTiles = tiles('777s')
  const peng: MeldView = {label: '碰 7条 7条 7条', cards: pengTiles}
  // 暗杠不破门清；杠完补牌自摸，门清再乘杠上开花。
  const hidden: MeldView = {label: '暗杠 2筒 2筒 2筒 2筒', cards: tiles('2222p')}
  const kongFans = mahjongFans(wan, [hidden], undefined, true, false, true) ?? []
  const kongFan = mahjongTimes(wan, [hidden], undefined, true, false, true)
  // 付钱：一份 = 封顶后倍数 × (1 + 鱼) × 底注；点炮放铳者一家付一份，自摸三家各付一份。
  const demoStake = 10
  const demoFish = 1
  const share = kongFan * (1 + demoFish) * demoStake
  const ready = tiles('123m 456m 78m 222p 55p')
  const spare = tiles('4z')[0]
  const waits = mahjongWaits(ready, []).map(c => c.label)
  return [
    {
      title: '先认牌',
      text: ['万、筒、条三门，每门 1 到 9；另有东南西北中发白七种字牌。每种牌四张，一共 136 张，没有花牌。'],
      groups: [{cards: tiles('123456789m'), note: '万'}, {cards: tiles('123456789p'), note: '筒'}, {cards: tiles('123456789s'), note: '条'}, {cards: tiles('1234567z'), note: '字牌'}],
    },
    {
      title: '一句和一对',
      text: ['同一门三张连着叫顺子，三张一样叫刻子，两张一样叫一对（将）。', '字牌不能连成顺子，只能凑刻子或对子。'],
      groups: [{cards: tiles('234p'), note: '顺子'}, {cards: tiles('777s'), note: '刻子'}, {cards: tiles('555z'), note: '字牌刻子'}, {cards: tiles('55m'), note: '一对'}],
    },
    {
      title: '练一练：凑一句',
      text: ['从下面点出三张，凑成一句。'],
      pick: {
        hand: tiles('2m 5p 4m 1z 7s 3m 1z 9p'), size: 3, ok: '对，2万3万4万，同一门连着就是顺子。',
        check: picked => mahjongGroup(picked) ? null : '这三张凑不成一句。提示：找同一门里连着的三张。',
      },
    },
    {
      title: '怎么算胡',
      text: ['14 张分成四句加一对就能胡。吃碰杠亮出来的也算一句，杠也只算一句。', '也可以是七对：不能吃碰杠，14 张全成对子就行；含四张一样的算豪华七对。', '本桌还要缺一门：万、筒、条三门不能都有，字牌不算。'],
      groups: win.map((g, i) => ({cards: g, note: i === 4 ? '一对' : '一句'})),
    },
    {
      title: '练一练：缺一门',
      text: ['这手四句一对都凑齐了，能胡吗？'],
      groups: [{cards: three, note: '万、筒、条各有一句'}],
      choice: {options: ['能胡', '不能胡'], answer: mahjongTimes(three, []) < 0 ? 1 : 0, ok: '对，三门都有，没缺门，不能胡。打牌时要早点决定不要哪一门。', no: '三门都有，没缺门，不能胡。'},
    },
    {
      title: '练一练：碰出去的也算',
      text: ['亮出来的吃碰杠，和手里的牌一起数门类。手里只有万和筒，但碰出去一组条，能胡吗？'],
      groups: [{cards: wan, note: '手里 11 张，只有万、筒'}, {cards: pengTiles, note: '碰出去的'}],
      choice: {options: ['能胡', '不能胡'], answer: mahjongTimes(wan, [peng]) < 0 ? 1 : 0, ok: '对，碰出去的条也算，三门齐了，不能胡。', no: '碰出去的牌也算，万、筒、条三门都有了。'},
    },
    {
      title: '倍数：牌型',
      text: ['没大牌也没门清时，平胡算 1 倍；有牌型或场面加成时层层相乘，不再另计平胡。', '碰碰胡、混一色、全求人（吃碰明杠满四副单吊点炮）各 ×2；清一色、七对各 ×4；豪华七对、字一色各 ×8，双豪华七对 ×16。', `前面那手没吃没碰胡牌是：${winFans.map(f => `${f.name} ×${f.times}`).join('、')}。`],
      groups: [{cards: pure, note: '没吃没碰，别人点炮，这手几倍？'}],
      choice: {
        options: [`${pureFan / 2} 倍`, `${pureFan} 倍`, `${pureFan * 2} 倍`], answer: 1,
        ok: `对，${pureFans.map(f => `${f.name} ×${f.times}`).join(' × ')} = ${pureFan} 倍。`,
        no: '全是万字算清一色，没吃没碰还要再乘门清。',
      },
    },
    {
      title: '场面翻倍与钓鱼',
      text: [`门清（没吃、没碰、没明杠，暗杠不破，七对不重计）、杠上开花（杠后补牌自摸）、海底（牌墙最后一张自摸或点炮），每样继续 ×2；连乘最高 ${MJ_CAP} 倍封顶。`, '胡牌后再从牌墙翻最多 2 张钓鱼：1、5、9（万筒条）和东风、红中各算 1 条鱼，每条鱼再加 1 倍（封顶后乘 1 + 鱼数）！'],
      groups: [{cards: wan, note: '手里 11 张'}, {cards: hidden.cards, note: '暗杠 2筒，杠完补牌自摸胡（钓鱼前）'}],
      choice: {
        options: [`${kongFan / 2} 倍`, `${kongFan} 倍`, `${kongFan * 2} 倍`], answer: 1,
        ok: `对，${kongFans.map(f => `${f.name} ×${f.times}`).join(' × ')} = ${kongFan} 倍（自摸不另加倍，改成三家各付）。`,
        no: '暗杠不破门清，杠完补牌自摸再乘杠上开花；自摸本身不加倍。',
      },
    },
    {
      title: '吃和碰',
      text: ['上家打出的牌，能和你手里两张凑成顺子，可以吃。只有下家能吃，字牌不能吃。', '任何一家打出的牌，你手里有两张一样的，可以碰。', '吃完碰完，要打出一张牌。'],
      choice: {options: ['谁都能碰', '只有下家能碰'], answer: 0, ok: '对。只有吃是下家才行。', no: '碰谁都可以，只有吃是下家才行。'},
    },
    {
      title: '杠',
      text: ['别人打出的牌，你手里有三张一样的，可以杠（明杠）。手里摸齐四张，自己杠（暗杠）。', '碰过的牌，又摸到第四张，补上去也是杠（补杠）。', '杠完要从牌墙补摸一张，最后一张后不能再杠，不做抢杠；开杠另收每杠 1 底注（明杠放杠者付、补杠原放碰者付、暗杠三家各付，荒庄作废）。', '你之前碰了一组 5筒，这时又摸到一张 5筒，能杠吗？'],
      choice: {options: ['能杠', '不能杠'], answer: 0, ok: '对，碰过的牌再摸到第四张，可以补杠。', no: '碰过的牌再摸到第四张，可以补杠。'},
    },
    {
      title: '谁先胡',
      text: ['别人打出一张牌，胡 > 碰、杠 > 吃。', '几家同时能胡，也只胡一家（一炮一响）：从打牌人的下家开始数，先轮到的人胡。', '轮到你时点「过」，就是放弃。', '一家能碰，另一家能胡，听谁的？'],
      choice: {options: ['能胡的', '能碰的'], answer: 0, ok: '对，胡最大。', no: '胡比碰、杠、吃都大。'},
    },
    {
      title: '怎么付钱',
      text: ['一份钱 = 封顶后倍数 ×（1 + 鱼数）× 底注；开杠另收每杠 1 底注（鱼不跟杠，荒庄作废）。', '点炮：只有放炮的那一家付一份，另外两家不用付。', '自摸：另外三家各付一份，你一次收三份。', `底注 ¥${demoStake}，别人点炮你胡了 ${kongFan} 倍，钓鱼中 ${demoFish} 条，放炮的人付多少？`],
      choice: {
        options: [`¥${kongFan * demoStake}`, `¥${share}`, `¥${share * 2}`], answer: 1,
        ok: `对，${kongFan} 倍 ×（1 + ${demoFish} 鱼）× 底注 ¥${demoStake} = ¥${share}，点炮只有放炮这一家付一份。`,
        no: '一份 = 倍数 ×（1 + 鱼数）× 底注；点炮只由放炮者一家付一份。',
      },
    },
    {
      title: '练一练：听牌',
      text: [`这 14 张打掉一张就只差一张胡，能胡：${waits.join('、')}。点出该打的那一张。`],
      pick: {
        hand: [...ready, spare], size: 1, ok: '对，北风没用，打掉就在等牌了。牌局里打了能听的牌会标「听」。',
        check: ([one]) => mahjongWaits([...ready, spare].filter(c => c.id !== one.id), []).length
          ? null : '打掉这张就不听了。提示：找一张和别的牌都凑不上的。',
      },
    },
    {
      title: '可以开打了',
      text: [
        `记住一句话：本桌胡牌须缺一门；平胡 1 倍，大牌与门清、杠花层层相乘（${MJ_CAP} 倍封顶），胡后再翻 2 张『一五九东中』钓鱼加倍，点炮一家赔、自摸三家给！`,
        '庄家起手 14 张，先打一张；之后每轮先摸一张，再打一张：点一下选牌，再点同一张打出。',
        '拿不准就点「提示」，会帮你挑一张，还会先打最少的那门；牌摸完没人胡就是荒庄，不输不赢，杠分也作废。',
      ],
    },
  ]
}

export const hasTutorial = (game: CardGameId): game is TutorialGame => game in DONE_KEY
export const tutorialDone = (game: TutorialGame): boolean => {
  try { return localStorage.getItem(DONE_KEY[game]) === '1' } catch { return true }
}
function markDone(game: TutorialGame): void { try { localStorage.setItem(DONE_KEY[game], '1') } catch { /* 无痕模式存不了，下次再提示 */ } }

/** 在 host 里放教学；close(true) 表示学完直接开一桌。 */
export function mountTutorial(host: HTMLElement, game: TutorialGame, close: (play: boolean) => void): void {
  const steps = game === 'mahjong' ? mahjongSteps() : zipaiSteps()
  let at = 0
  let picked: number[] = []
  let solved = false
  let note = ''

  const section = document.createElement('section')
  section.className = 'cd-tut'
  // 提示句常驻不重建：读屏只播报内容变化，节点一换就不念了。
  const stage = document.createElement('div')
  stage.className = 'cd-tut-stage'
  const noteBox = document.createElement('p')
  noteBox.className = 'cd-tut-note'
  noteBox.setAttribute('aria-live', 'polite')
  const nav = document.createElement('div')
  nav.className = 'cd-tut-nav'
  section.append(stage, noteBox, nav)
  host.replaceChildren(section)

  const draw = (focus = ''): void => {
    const step = steps[at]
    const task = !!(step.pick || step.choice)
    const last = at === steps.length - 1
    stage.innerHTML = `
      <div class="cd-tut-dots" role="progressbar" aria-label="教学进度" aria-valuemin="1" aria-valuemax="${steps.length}" aria-valuenow="${at + 1}">${steps.map((_, i) => `<i class="${i <= at ? 'on' : ''}"></i>`).join('')}</div>
      <h3>${step.title}</h3>
      ${step.text.map(v => `<p>${v}</p>`).join('')}
      ${step.groups ? `<div class="cd-tut-groups">${step.groups.map(g => `<figure><div>${g.cards.map(c => faceHtml(game, c)).join('')}</div><figcaption>${g.note}</figcaption></figure>`).join('')}</div>` : ''}
      ${step.pick ? `<div class="cd-tut-hand">${step.pick.hand.map((c, i) => faceHtml(game, c, picked.includes(i) ? ' on' : '', `data-pick="${i}"`)).join('')}</div>` : ''}
      ${step.choice ? `<div class="cd-tut-choice">${step.choice.options.map((v, i) => `<button type="button" class="cd-act" data-choice="${i}">${v}</button>`).join('')}</div>` : ''}`
    noteBox.classList.toggle('ok', solved)
    if (noteBox.textContent !== note) noteBox.textContent = note
    nav.innerHTML = `
        <button type="button" class="cd-act" data-go="exit">退出教学</button>
        ${at ? '<button type="button" class="cd-act" data-go="back">上一步</button>' : ''}
        ${last ? '<button type="button" class="cd-act cd-tone-primary" data-go="play">开一桌试试</button>'
          : `<button type="button" class="cd-act cd-tone-primary" data-go="next">${task && !solved ? '跳过这题' : '下一步'}</button>`}`
    // 做题时原地重画：焦点回到刚点的那颗按钮，不跳回顶部；翻页才回顶。
    if (focus) section.querySelector<HTMLElement>(focus)?.focus({preventScroll: true})
    else host.scrollTop = 0
  }
  const move = (to: number): void => {
    at = to; picked = []; solved = false; note = ''
    if (at === steps.length - 1) markDone(game)
    draw()
  }
  draw()
  section.addEventListener('click', event => {
    const el = (event.target as Element | null)?.closest<HTMLElement>('[data-go], [data-pick], [data-choice]')
    if (!el) return
    const step = steps[at]
    const go = el.dataset.go
    if (go === 'exit' || go === 'play') { close(go === 'play'); return }
    if (go) { move(at + (go === 'back' ? -1 : 1)); section.querySelector<HTMLElement>('[data-go="next"], [data-go="play"]')?.focus({preventScroll: true}); return }
    if (el.dataset.choice !== undefined && step.choice) {
      solved = Number(el.dataset.choice) === step.choice.answer
      note = solved ? step.choice.ok : step.choice.no
    } else if (el.dataset.pick !== undefined && step.pick && !solved) {
      const i = Number(el.dataset.pick)
      picked = picked.includes(i) ? picked.filter(v => v !== i) : [...picked, i]
      note = ''
      if (picked.length === step.pick.size) {
        const wrong = step.pick.check(picked.map(v => step.pick!.hand[v]))
        solved = !wrong
        note = wrong ?? step.pick.ok
        if (wrong) picked = []
      }
    }
    const top = host.scrollTop
    draw(el.dataset.pick !== undefined ? `[data-pick="${el.dataset.pick}"]` : `[data-choice="${el.dataset.choice}"]`)
    host.scrollTop = top
  })
}
