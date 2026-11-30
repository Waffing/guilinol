/** 桂林字牌新手教学：一步一页，带动手练习；对错和油数都由真正的规则引擎判定，和实际牌局一致。 */
import {faceHtml} from './faces'
import {zipaiIsGroup, zipaiOil, zipaiWaits} from './rules/zipai'
import type {CardView} from './types'

const DONE_KEY = 'glol.cards.zipaiTutorial'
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

function buildSteps(): Step[] {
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

export const tutorialDone = (): boolean => {
  try { return localStorage.getItem(DONE_KEY) === '1' } catch { return true }
}
function markDone(): void { try { localStorage.setItem(DONE_KEY, '1') } catch { /* 无痕模式存不了，下次再提示 */ } }

/** 在 host 里放教学；close(true) 表示学完直接开一桌。 */
export function mountTutorial(host: HTMLElement, close: (play: boolean) => void): void {
  const steps = buildSteps()
  let at = 0
  let picked: number[] = []
  let solved = false
  let note = ''

  const draw = (): void => {
    const step = steps[at]
    const task = !!(step.pick || step.choice)
    const last = at === steps.length - 1
    host.innerHTML = `
      <section class="cd-tut">
        <div class="cd-tut-dots" role="progressbar" aria-label="教学进度" aria-valuemin="1" aria-valuemax="${steps.length}" aria-valuenow="${at + 1}">${steps.map((_, i) => `<i class="${i <= at ? 'on' : ''}"></i>`).join('')}</div>
        <h3>${step.title}</h3>
        ${step.text.map(v => `<p>${v}</p>`).join('')}
        ${step.groups ? `<div class="cd-tut-groups">${step.groups.map(g => `<figure><div>${g.cards.map(c => faceHtml('zipai', c)).join('')}</div><figcaption>${g.note}</figcaption></figure>`).join('')}</div>` : ''}
        ${step.pick ? `<div class="cd-tut-hand">${step.pick.hand.map((c, i) => faceHtml('zipai', c, picked.includes(i) ? ' on' : '', `data-pick="${i}"`)).join('')}</div>` : ''}
        ${step.choice ? `<div class="cd-tut-choice">${step.choice.options.map((v, i) => `<button class="cd-act" data-choice="${i}">${v}</button>`).join('')}</div>` : ''}
        <p class="cd-tut-note${solved ? ' ok' : ''}" aria-live="polite">${note}</p>
        <div class="cd-tut-nav">
          <button class="cd-act" data-go="exit">退出教学</button>
          ${at ? '<button class="cd-act" data-go="back">上一步</button>' : ''}
          ${last ? '<button class="cd-act cd-tone-primary" data-go="play">开一桌试试</button>'
            : `<button class="cd-act cd-tone-primary" data-go="next">${task && !solved ? '跳过这题' : '下一步'}</button>`}
        </div>
      </section>`
    host.scrollTop = 0
  }
  const move = (to: number): void => {
    at = to; picked = []; solved = false; note = ''
    if (at === steps.length - 1) markDone()
    draw()
  }
  draw()
  const root = host
  root.onclick = event => {
    const el = (event.target as Element).closest<HTMLElement>('[data-go], [data-pick], [data-choice]')
    if (!el || !root.querySelector('.cd-tut')) return
    const step = steps[at]
    const go = el.dataset.go
    if (go === 'exit' || go === 'play') { root.onclick = null; close(go === 'play'); return }
    if (go) { move(at + (go === 'back' ? -1 : 1)); return }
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
    draw()
  }
}
