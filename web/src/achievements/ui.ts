/**
 * 成就面板（IDOK-643）：分类列表、进度条、隐藏成就「？？？」、称号衣橱（佩戴/购买/解锁）、成就奖励领取。
 * 面板右上角有称号签（HUD 钱数下方）与左上佩戴牌，点击直达对应册页。
 * 视觉沿用「山水印」体系：宣纸面 + 内衬印框 + 朱砂印 + 衬线字，数字走 tabular。
 */
import './achievements.css'
import {getState} from '../game/state'
import {ACHIEVEMENTS, ACHIEVEMENT_COUNT, ACHIEVEMENT_POINTS_TOTAL, CATEGORY_LABEL, CATEGORY_ORDER, decorOf, type AchievementCategory, type AchievementDef} from './catalog'
import {
  TITLES, TITLE_COUNT, TITLE_KIND_LABEL, TITLE_RARITY_LABEL, achievementRewardYuan, equippedTitle,
  ownedTitleIds, purchaseGate, titleDisplay, unlockProgress, type TitleDef, type TitleKind,
} from './titles'
import {
  achievementProgress, achievementsState, buyTitle, claimAchievementReward, claimAllAchievementRewards,
  equipFrame, equipTitle, onAchievements,
} from './engine'

let root: HTMLElement | null = null
let panel: HTMLElement | null = null
let chip: HTMLElement | null = null
let worn: HTMLElement | null = null
let toastBox: HTMLElement | null = null
let activeCategory: AchievementCategory | 'all' = 'all'
let query = ''
let statusFilter: 'all' | 'todo' | 'done' | 'hidden' | 'pending' = 'all'
let sortBy: 'default' | 'near' | 'points' = 'default'
let off: (() => void) | null = null
let view: 'achievements' | 'titles' = 'achievements'
let titleFilter: 'all' | TitleKind | 'owned' = 'all'
let titleQuery = ''
let titleMsg = ''
let rewardMsg = ''

/** 每类一枚印文：列表印章与分类页签共用，避免满屏都是「寻」。 */
const CATEGORY_GLYPH: Record<AchievementCategory, string> = {
  start: '初', travel: '行', flight: '飞', life: '渔', wealth: '富', explore: '览',
  photo: '影', social: '友', quest: '务', style: '装', city: '市', cards: '牌', hidden: '秘',
}

/** 成就点段位：给「攒点数」一个可见的成长目标。 */
const RANKS: Array<[number, string]> = [
  [0, '初入桂林'], [200, '小有名气'], [600, '桂林熟客'],
  [1200, '山水名士'], [2000, '一方传奇'], [3000, '桂林之魂'],
]
function rankOf(points: number): {name: string; next: number | null} {
  let name = RANKS[0][1]
  let next: number | null = RANKS[1]?.[0] ?? null
  for (let i = 0; i < RANKS.length; i++) {
    if (points >= RANKS[i][0]) { name = RANKS[i][1]; next = RANKS[i + 1]?.[0] ?? null }
  }
  return {name, next}
}

/** 点数分档：印章/侧边条的颜色层次，让 128 条不再是一整片同色卡。 */
const tierOf = (points: number): 'common' | 'fine' | 'rare' =>
  points >= 50 ? 'rare' : points >= 25 ? 'fine' : 'common'

const fmtValue = (def: AchievementDef, value: number): string => {
  if (def.unit === '公里') return `${value.toFixed(value >= 10 ? 0 : 1)} / ${def.goal.toLocaleString('zh-CN')} 公里`
  if (def.unit === '小时') return `${value.toFixed(1)} / ${def.goal} 小时`
  if (def.unit === '米') return `${Math.round(value).toLocaleString('zh-CN')} / ${def.goal.toLocaleString('zh-CN')} 米`
  if (def.unit === '元') return `${Math.round(value).toLocaleString('zh-CN')} / ${def.goal.toLocaleString('zh-CN')} 元`
  if (def.unit) return `${Math.round(value)} / ${def.goal} ${def.unit}`
  return `${Math.round(value)} / ${def.goal}`
}

const yuan = (n: number): string => `¥${Math.round(n).toLocaleString('zh-CN')}`

function renderList() {
  if (!panel) return
  const list = panel.querySelector<HTMLElement>('.ach-list')!
  const save = achievementsState()
  const unlockedSet = new Set(Object.keys(save.unlocked))
  const q = query.trim().toLowerCase()
  let defs = ACHIEVEMENTS.filter(def => activeCategory === 'all' || def.category === activeCategory)
  defs = defs.filter(def => {
    const unlocked = unlockedSet.has(def.id)
    if (statusFilter === 'todo' && unlocked) return false
    if (statusFilter === 'done' && !unlocked) return false
    if (statusFilter === 'hidden' && !def.hidden) return false
    if (statusFilter === 'pending' && !def.pending) return false
    if (q) {
      // 未解锁的隐藏成就只按线索匹配，不把名字泄进搜索里。
      const hidden = !!def.hidden && !unlocked
      const hay = [def.id, hidden ? '' : def.name, hidden ? def.hint ?? '' : def.desc,
        def.title ?? '', def.decor ?? '', CATEGORY_LABEL[def.category]].join(' ').toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
  if (sortBy === 'near') {
    defs = [...defs].sort((a, b) => {
      const ua = unlockedSet.has(a.id) ? 1 : 0
      const ub = unlockedSet.has(b.id) ? 1 : 0
      if (ua !== ub) return ua - ub // 未达成优先
      const ra = achievementProgress(a).value / Math.max(1, a.goal)
      const rb = achievementProgress(b).value / Math.max(1, b.goal)
      return rb - ra // 越接近达成越靠前
    })
  } else if (sortBy === 'points') {
    defs = [...defs].sort((a, b) => b.points - a.points || a.id.localeCompare(b.id))
  }
  const count = panel.querySelector<HTMLElement>('.ach-count')
  if (count) count.textContent = `显示 ${defs.length} / ${ACHIEVEMENT_COUNT}`
  if (!defs.length) {
    list.innerHTML = '<li class="ach-empty">没有符合条件的成就，换个关键词或筛选试试。</li>'
    return
  }
  list.innerHTML = defs.map(def => {
    const prog = achievementProgress(def)
    const unlocked = prog.unlocked
    const hidden = !!def.hidden && !unlocked
    const pct = Math.max(0, Math.min(100, (prog.value / Math.max(1, prog.goal)) * 100))
    const name = hidden ? '？？？' : def.name
    const desc = hidden ? (def.hint ? `线索：${def.hint}` : '') : def.desc
    const money = achievementRewardYuan(def.points)
    // 奖励拆成四色小签，但仍全部收在 em 里（验证/读屏都按一段奖励文本读）。
    const reward: string[] = []
    reward.push(`<span class="ach-rw ach-rw-pts">+${def.points} 成就点</span>`)
    if (def.title && !hidden) reward.push(`<span class="ach-rw ach-rw-title">称号「${def.title}」</span>`)
    if (def.decor && !hidden) reward.push(`<span class="ach-rw ach-rw-decor">装饰「${def.decor}」</span>`)
    reward.push(`<span class="ach-rw ach-rw-yuan">${yuan(money)}</span>`)
    const state = def.pending && !unlocked ? '<span class="ach-pending">待开放</span>' : unlocked ? '<span class="ach-done-tag">已达成</span>' : ''
    const progress = hidden || def.pending || unlocked ? '' : `<div class="ach-bar"><i style="width:${pct.toFixed(1)}%"></i></div><span class="ach-progress">${fmtValue(def, prog.value)}</span>`
    const titleBtn = unlocked && def.title ? `<button type="button" class="ach-equip" data-title="${def.id}">${save.title === def.id ? '已装备' : '装备称号'}</button>` : ''
    const claimed = !!save.claimed[def.id]
    const claimBtn = unlocked ? `<button type="button" class="ach-claim${claimed ? ' claimed' : ''}" data-claim="${def.id}"${claimed ? ' disabled' : ''}>${claimed ? `奖励已领取 ${yuan(money)}` : `领取奖励 ${yuan(money)}`}</button>` : ''
    const seal = hidden ? '？' : unlocked ? '印' : CATEGORY_GLYPH[def.category]
    return `<li class="ach-item${unlocked ? ' done' : ''}${hidden ? ' hidden-ach' : ''}" data-id="${def.id}" data-cat="${def.category}" data-tier="${tierOf(def.points)}">
      <span class="ach-seal">${seal}</span>
      <div class="ach-body">
        <div class="ach-row"><b>${name}</b><em>${reward.join('')}</em>${state}</div>
        <p>${desc}</p>
        ${progress}
        ${claimBtn}
      </div>
      ${titleBtn}
    </li>`
  }).join('')
  list.querySelectorAll<HTMLButtonElement>('.ach-equip').forEach(button => {
    button.onclick = () => {
      const id = button.dataset.title!
      equipTitle(achievementsState().title === id ? null : id)
    }
  })
  list.querySelectorAll<HTMLButtonElement>('.ach-claim').forEach(button => {
    button.onclick = () => {
      const id = button.dataset.claim!
      const res = claimAchievementReward(id)
      rewardMsg = res.ok
        ? `已领取「${ACHIEVEMENTS.find(d => d.id === id)?.name ?? id}」奖励 ${yuan(res.credited)}`
        : `领取失败：${res.code}`
      renderHead()
    }
  })
}

/** 奖励条：待领份数 / 可领现金 / 一键领取。 */
function renderRewardBar() {
  if (!panel) return
  const save = achievementsState()
  const pending = Object.keys(save.unlocked).filter(id => !save.claimed[id] && ACHIEVEMENTS.some(d => d.id === id))
  const total = pending.reduce((sum, id) => {
    const def = ACHIEVEMENTS.find(d => d.id === id)
    return sum + (def ? achievementRewardYuan(def.points) : 0)
  }, 0)
  const bar = panel.querySelector<HTMLElement>('.ach-rewards-bar')
  if (!bar) return
  const count = bar.querySelector<HTMLElement>('.ach-rewards-count')
  if (count) count.textContent = `待领取 ${pending.length} 份`
  const sum = bar.querySelector<HTMLElement>('.ach-rewards-yuan')
  if (sum) sum.textContent = pending.length ? `共 ${yuan(total)}` : '全部领取完毕'
  const all = bar.querySelector<HTMLButtonElement>('.ach-rewards-all')
  if (all) all.disabled = pending.length === 0
  const msg = bar.querySelector<HTMLElement>('.ach-rewards-msg')
  if (msg) { msg.textContent = rewardMsg; msg.hidden = !rewardMsg }
}

/** 称号衣橱：只重建卡片网格，筛选栏与搜索框保持静态，避免输入时丢焦点。 */
function renderTitles() {
  if (!panel) return
  const viewEl = panel.querySelector<HTMLElement>('.ach-titles-view')
  if (!viewEl) return
  const save = achievementsState()
  const owned = new Set(ownedTitleIds(save))
  const eq = equippedTitle(save)
  const q = titleQuery.trim().toLowerCase()

  const sub = viewEl.querySelector<HTMLElement>('.ach-titles-sub')
  if (sub) sub.textContent = `已拥有 ${owned.size} / ${TITLE_COUNT} · 成就解锁 / 条件解锁 / 商店购买三类`
  const now = viewEl.querySelector<HTMLElement>('.ach-worn-now b')
  if (now) now.textContent = eq ? `「${eq.name}」` : '未佩戴称号'
  const unwear = viewEl.querySelector<HTMLButtonElement>('.ach-unwear')
  if (unwear) unwear.disabled = !eq
  viewEl.querySelectorAll<HTMLButtonElement>('[data-tfilter]').forEach(b => b.classList.toggle('on', b.dataset.tfilter === titleFilter))
  const msg = viewEl.querySelector<HTMLElement>('.ach-title-msg')
  if (msg) { msg.textContent = titleMsg; msg.hidden = !titleMsg; msg.dataset.ok = titleMsg.startsWith('✓') ? '1' : '0' }

  const rank = (def: TitleDef): number => {
    if (eq && def.id === eq.id) return 0
    if (owned.has(def.id)) return 1
    if (def.kind === 'purchase') return 2
    if (def.kind === 'unlock') return 3
    return 4
  }
  let defs = TITLES.filter(def => {
    if (titleFilter === 'owned' && !owned.has(def.id)) return false
    if (titleFilter !== 'all' && titleFilter !== 'owned' && def.kind !== titleFilter) return false
    if (q) {
      const d = titleDisplay(def, save)
      const hay = [def.id, d.name, d.desc, def.seal, TITLE_KIND_LABEL[def.kind], TITLE_RARITY_LABEL[def.rarity]].join(' ').toLowerCase()
      if (!hay.includes(q)) return false
    }
    return true
  })
  defs = [...defs].sort((a, b) => rank(a) - rank(b))
  const count = viewEl.querySelector<HTMLElement>('.ach-title-count')
  if (count) count.textContent = `显示 ${defs.length} / ${TITLE_COUNT}`
  const grid = viewEl.querySelector<HTMLElement>('.ach-title-grid')!
  if (!defs.length) {
    grid.innerHTML = '<li class="ach-title-empty">没有符合条件的称号，换个关键词或筛选试试。</li>'
    return
  }
  const money = getState().money
  grid.innerHTML = defs.map(def => {
    const isOwned = owned.has(def.id)
    const equipped = !!eq && eq.id === def.id
    const d = titleDisplay(def, save)
    const extra: string[] = []
    let actions = ''
    if (isOwned) {
      actions = `<button type="button" class="ach-title-wear${equipped ? ' on' : ''}" data-wear="${def.id}">${equipped ? '已佩戴 · 卸下' : '佩戴'}</button>`
      if (equipped) extra.push('<span class="ach-title-worn">佩戴中</span>')
    } else if (def.kind === 'purchase') {
      const gate = purchaseGate(def, save)
      const short = !gate.ok
      const poor = gate.ok && money < (def.price ?? 0)
      extra.push(`<span class="ach-title-price">${yuan(def.price ?? 0)}</span>`)
      if (short) extra.push(`<span class="ach-title-gate">${gate.reason ?? '暂不可购买'}</span>`)
      else if (poor) extra.push('<span class="ach-title-gate">余额不足</span>')
      actions = `<button type="button" class="ach-title-buy" data-buy="${def.id}"${short ? ' disabled' : ''}>购买</button>`
    } else if (def.kind === 'unlock') {
      const prog = unlockProgress(def, save)
      if (prog) {
        const pct = Math.min(100, (prog.value / Math.max(1, prog.goal)) * 100)
        extra.push(`<div class="ach-title-bar"><i style="width:${pct.toFixed(1)}%"></i></div><span class="ach-title-prog">${prog.label} · ${Math.round(prog.value)} / ${prog.goal}</span>`)
      }
      actions = '<span class="ach-title-lock">未解锁</span>'
    } else {
      actions = '<span class="ach-title-lock">达成成就解锁</span>'
    }
    return `<li class="ach-title-card${isOwned ? ' owned' : ''}${equipped ? ' equipped' : ''}" data-id="${def.id}" data-kind="${def.kind}" data-rarity="${def.rarity}" data-owned="${isOwned}" data-equipped="${equipped}">
      <span class="ach-title-seal">${def.seal}</span>
      <div class="ach-title-body">
        <div class="ach-title-row"><b class="${d.masked ? 'masked' : ''}">${d.name}</b>
          <span class="ach-title-kind" data-kind="${def.kind}">${TITLE_KIND_LABEL[def.kind]}</span>
          <span class="ach-title-rarity">${TITLE_RARITY_LABEL[def.rarity]}</span></div>
        <p>${d.desc}</p>
        ${extra.length ? `<div class="ach-title-extra">${extra.join('')}</div>` : ''}
      </div>
      <div class="ach-title-actions">${actions}</div>
    </li>`
  }).join('')
  grid.querySelectorAll<HTMLButtonElement>('[data-wear]').forEach(button => {
    button.onclick = () => {
      const id = button.dataset.wear!
      const isOn = equippedTitle(achievementsState())?.id === id
      equipTitle(isOn ? null : id)
      titleMsg = isOn ? '✓ 已卸下称号' : `✓ 已佩戴「${titleDisplay(TITLES.find(t => t.id === id)!, achievementsState()).name}」`
      renderTitles()
    }
  })
  grid.querySelectorAll<HTMLButtonElement>('[data-buy]').forEach(button => {
    button.onclick = () => {
      const id = button.dataset.buy!
      const def = TITLES.find(t => t.id === id)!
      const res = buyTitle(id)
      titleMsg = res.ok
        ? `✓ 已购得「${def.name}」${res.charged ? ` · ${yuan(res.charged)}` : ''}`
        : `购买失败：${res.code === 'INSUFFICIENT_FUNDS' ? '余额不足' : res.code === 'TITLE_LOCKED' ? (res.reason ?? '门槛未达成') : res.code}`
      renderHead()
    }
  })
}

function setView(next: 'achievements' | 'titles') {
  view = next
  if (!panel) return
  const achView = panel.querySelector<HTMLElement>('.ach-achievements-view')
  const titleView = panel.querySelector<HTMLElement>('.ach-titles-view')
  if (achView) achView.toggleAttribute('hidden', view !== 'achievements')
  if (titleView) titleView.toggleAttribute('hidden', view !== 'titles')
  panel.querySelectorAll<HTMLButtonElement>('.ach-view-tab').forEach(tab => tab.classList.toggle('on', tab.dataset.view === view))
  if (view === 'titles') renderTitles()
}

function renderHead() {
  if (!panel) return
  const save = achievementsState()
  const unlocked = Object.keys(save.unlocked).length
  const eq = equippedTitle(save)
  const title = eq?.name ?? null
  panel.querySelector<HTMLElement>('.ach-points b')!.textContent = `${save.points}`
  const ring = panel.querySelector<HTMLElement>('.ach-ring')
  if (ring) ring.style.setProperty('--p', `${Math.min(100, (save.points / ACHIEVEMENT_POINTS_TOTAL) * 100).toFixed(2)}%`)
  const overallPct = (unlocked / ACHIEVEMENT_COUNT) * 100
  const overallBar = panel.querySelector<HTMLElement>('.ach-overall-track i')
  if (overallBar) overallBar.style.width = `${overallPct.toFixed(2)}%`
  const overallTxt = panel.querySelector<HTMLElement>('.ach-overall-txt')
  if (overallTxt) overallTxt.textContent = `${overallPct.toFixed(1)}%`
  panel.querySelector<HTMLElement>('.ach-total')!.textContent = `已达成 ${unlocked} / ${ACHIEVEMENT_COUNT}`
  panel.querySelector<HTMLElement>('.ach-title-now')!.textContent = title ? `称号「${title}」· 佩戴中` : '未装备称号'
  const rank = rankOf(save.points)
  const rankEl = panel.querySelector<HTMLElement>('.ach-rank')
  if (rankEl) rankEl.textContent = rank.next === null
    ? `成就等级 · ${rank.name}（已满级）`
    : `成就等级 · ${rank.name}（距「${rankOf(rank.next).name}」还差 ${rank.next - save.points} 点）`
  const frames = panel.querySelector<HTMLElement>('.ach-frames')!
  if (save.frames.length) {
    frames.hidden = false
    frames.innerHTML = `<span class="ach-frames-label">装饰</span>${save.frames.map(id => `<button type="button" class="ach-frame${save.frame === id ? ' on' : ''}" data-frame="${id}">${decorOf(id) ?? id}</button>`).join('')}`
    frames.querySelectorAll<HTMLButtonElement>('button').forEach(button => {
      button.onclick = () => equipFrame(achievementsState().frame === button.dataset.frame ? null : button.dataset.frame!)
    })
  } else frames.hidden = true
  const tabs = panel.querySelectorAll<HTMLButtonElement>('.ach-tab')
  tabs.forEach(tab => {
    const cat = tab.dataset.cat as AchievementCategory | 'all'
    tab.classList.toggle('on', cat === activeCategory)
    const scope = ACHIEVEMENTS.filter(def => cat === 'all' || def.category === cat)
    const done = scope.filter(def => !!save.unlocked[def.id]).length
    tab.textContent = `${cat === 'all' ? '全部' : CATEGORY_LABEL[cat]} ${done}/${scope.length}`
  })
  const search = panel.querySelector<HTMLInputElement>('.ach-search')
  if (search && search.value !== query) search.value = query
  const statusSel = panel.querySelector<HTMLSelectElement>('.ach-status')
  if (statusSel) statusSel.value = statusFilter
  const sortSel = panel.querySelector<HTMLSelectElement>('.ach-sort')
  if (sortSel) sortSel.value = sortBy
  const titleSearch = panel.querySelector<HTMLInputElement>('.ach-title-search')
  if (titleSearch && titleSearch.value !== titleQuery) titleSearch.value = titleQuery
  renderList()
  renderRewardBar()
  if (view === 'titles') renderTitles()
  paintChip()
}

function paintChip() {
  if (!chip) return
  const save = achievementsState()
  const eq = equippedTitle(save)
  chip.hidden = !eq
  const label = chip.querySelector('b')
  if (label) label.textContent = eq ? `「${eq.name}」` : ''
  const meta = chip.querySelector('i')
  if (meta) meta.textContent = `${save.points}`
  chip.dataset.frame = save.frame ?? ''
  chip.dataset.kind = eq?.kind ?? ''
  chip.dataset.rarity = eq?.rarity ?? ''
  chip.title = eq ? `当前佩戴：${eq.name}（${TITLE_KIND_LABEL[eq.kind]} · ${TITLE_RARITY_LABEL[eq.rarity]}）` : '成就（点我打开）'
  if (worn) {
    worn.hidden = !eq
    const name = worn.querySelector('b')
    if (name) name.textContent = eq ? `「${eq.name}」` : ''
    const kind = worn.querySelector('small')
    if (kind) kind.textContent = eq ? `佩戴中 · ${TITLE_KIND_LABEL[eq.kind]}` : '佩戴中'
    worn.dataset.kind = eq?.kind ?? ''
    worn.dataset.rarity = eq?.rarity ?? ''
  }
}

export function openAchievements(category?: AchievementCategory, nextView?: 'achievements' | 'titles') {
  if (!panel) mountAchievements()
  if (category) { activeCategory = category; setView('achievements') }
  if (nextView) setView(nextView)
  renderHead()
  root?.classList.add('open')
  if (panel!.hidden) {
    panel!.hidden = false
    requestAnimationFrame(() => panel!.classList.add('show'))
  }
}

export function closeAchievements() {
  if (!panel || panel.hidden) return
  root?.classList.remove('open')
  panel.classList.remove('show')
  setTimeout(() => { if (panel && !panel.classList.contains('show')) panel.hidden = true }, 220)
}

export function mountAchievements() {
  if (root) return
  root = document.createElement('div')
  root.className = 'ach-root'
  // 纯视觉遮罩：把 3D 场景压暗，让宣纸册页成为唯一焦点；不吃任何点击。
  root.innerHTML = '<div class="ach-scrim" aria-hidden="true"></div>'
  document.body.append(root)

  // 左上佩戴牌：把「当前戴着的称号」直接摆到 HUD 上，点一下进称号衣橱。
  worn = document.createElement('button')
  worn.className = 'ach-worn'
  worn.setAttribute('type', 'button')
  worn.hidden = true
  worn.innerHTML = '<span class="ach-worn-seal">衔</span><div><b></b><small>佩戴中</small></div>'
  worn.onclick = () => openAchievements(undefined, 'titles')
  root.append(worn)

  chip = document.createElement('button')
  chip.className = 'ach-chip'
  chip.setAttribute('type', 'button')
  chip.title = '成就（点我打开）'
  chip.innerHTML = '<span class="ach-chip-seal">勋</span><b></b><i></i>'
  chip.hidden = true
  chip.onclick = () => openAchievements()
  root.append(chip)

  panel = document.createElement('section')
  panel.className = 'ach-panel'
  panel.hidden = true
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', '成就')
  panel.innerHTML = `
    <header class="ach-head">
      <span class="ach-head-seal" aria-hidden="true">勋</span>
      <div class="ach-head-main">
        <h2>成就<small>ACHIEVEMENTS</small></h2>
        <p class="ach-total"></p>
        <p class="ach-rank"></p>
        <p class="ach-title-now"></p>
      </div>
      <div class="ach-points">
        <div class="ach-ring"><div class="ach-ring-in"><b>0</b><small>成就点</small></div></div>
        <span>/ ${ACHIEVEMENT_POINTS_TOTAL}</span>
      </div>
      <button type="button" class="ach-close" aria-label="关闭">×</button>
    </header>
    <nav class="ach-views" aria-label="册页">
      <button type="button" class="ach-view-tab on" data-view="achievements" data-ico="勋">成就</button>
      <button type="button" class="ach-view-tab" data-view="titles" data-ico="衔">称号衣橱</button>
      <span class="ach-views-hint">称号可佩戴 · 可购买 · 可解锁</span>
    </nav>
    <div class="ach-achievements-view">
      <div class="ach-overall"><div class="ach-overall-track"><i></i></div><span class="ach-overall-txt"></span></div>
      <div class="ach-frames" hidden></div>
      <div class="ach-rewards-bar">
        <span class="ach-rewards-label">成就奖励</span>
        <b class="ach-rewards-count"></b>
        <span class="ach-rewards-yuan"></span>
        <button type="button" class="ach-rewards-all">一键领取</button>
        <span class="ach-rewards-msg" hidden></span>
      </div>
      <div class="ach-tools">
        <label class="ach-search-wrap">
          <span class="ach-search-ico" aria-hidden="true"></span>
          <input type="search" class="ach-search" placeholder="搜索成就 / 称号 / 线索" aria-label="搜索成就">
        </label>
        <select class="ach-status" aria-label="状态筛选">
          <option value="all">全部状态</option>
          <option value="todo">未达成</option>
          <option value="done">已达成</option>
          <option value="hidden">隐藏成就</option>
          <option value="pending">待开放</option>
        </select>
        <select class="ach-sort" aria-label="排序">
          <option value="default">默认排序</option>
          <option value="near">即将达成</option>
          <option value="points">成就点最高</option>
        </select>
        <span class="ach-count"></span>
      </div>
      <nav class="ach-tabs" aria-label="成就分类">
        <button type="button" class="ach-tab on" data-cat="all" data-ico="全">全部</button>
        ${CATEGORY_ORDER.map(cat => `<button type="button" class="ach-tab" data-cat="${cat}" data-ico="${CATEGORY_GLYPH[cat]}">${CATEGORY_LABEL[cat]}</button>`).join('')}
      </nav>
      <ol class="ach-list"></ol>
    </div>
    <div class="ach-titles-view" hidden>
      <div class="ach-titles-head">
        <span class="ach-titles-seal">衔</span>
        <div class="ach-titles-head-main"><h3>称号衣橱<small>TITLES</small></h3><p class="ach-titles-sub"></p></div>
        <div class="ach-worn-now"><small>当前佩戴</small><b></b><button type="button" class="ach-unwear">卸下</button></div>
      </div>
      <div class="ach-title-filters">
        <button type="button" data-tfilter="all" class="on">全部</button>
        <button type="button" data-tfilter="achievement">成就解锁</button>
        <button type="button" data-tfilter="unlock">条件解锁</button>
        <button type="button" data-tfilter="purchase">商店购买</button>
        <button type="button" data-tfilter="owned">仅已拥有</button>
        <label class="ach-title-search-wrap"><input type="search" class="ach-title-search" placeholder="搜索称号" aria-label="搜索称号"></label>
        <span class="ach-title-count"></span>
      </div>
      <div class="ach-title-msg" hidden></div>
      <ol class="ach-title-grid"></ol>
    </div>`
  root.append(panel)
  panel.querySelector<HTMLButtonElement>('.ach-close')!.onclick = () => closeAchievements()
  panel.querySelectorAll<HTMLButtonElement>('.ach-view-tab').forEach(tab => {
    tab.onclick = () => setView(tab.dataset.view === 'titles' ? 'titles' : 'achievements')
  })
  panel.querySelectorAll<HTMLButtonElement>('.ach-tab').forEach(tab => {
    tab.onclick = () => { activeCategory = (tab.dataset.cat as AchievementCategory | 'all') ?? 'all'; renderHead() }
  })
  panel.querySelector<HTMLInputElement>('.ach-search')!.oninput = event => {
    query = (event.target as HTMLInputElement).value
    renderList()
  }
  panel.querySelector<HTMLSelectElement>('.ach-status')!.onchange = event => {
    statusFilter = (event.target as HTMLSelectElement).value as typeof statusFilter
    renderList()
  }
  panel.querySelector<HTMLSelectElement>('.ach-sort')!.onchange = event => {
    sortBy = (event.target as HTMLSelectElement).value as typeof sortBy
    renderList()
  }
  panel.querySelector<HTMLButtonElement>('.ach-rewards-all')!.onclick = () => {
    const res = claimAllAchievementRewards()
    rewardMsg = res.ok
      ? res.count ? `✓ 一键领取 ${res.count} 份奖励，共 ${yuan(res.credited)}` : '没有待领取的奖励'
      : `领取失败：${res.code}`
    renderHead()
  }
  panel.querySelectorAll<HTMLButtonElement>('[data-tfilter]').forEach(button => {
    button.onclick = () => { titleFilter = button.dataset.tfilter as typeof titleFilter; renderTitles() }
  })
  panel.querySelector<HTMLInputElement>('.ach-title-search')!.oninput = event => {
    titleQuery = (event.target as HTMLInputElement).value
    renderTitles()
  }
  panel.querySelector<HTMLButtonElement>('.ach-unwear')!.onclick = () => {
    equipTitle(null)
    titleMsg = '✓ 已卸下称号'
    renderHead()
  }
  panel.addEventListener('keydown', event => { if (event.code === 'Escape') closeAchievements() })

  toastBox = document.createElement('div')
  toastBox.className = 'ach-toasts'
  root.append(toastBox)
  window.addEventListener('glol:achievement-unlock', event => {
    const detail = (event as CustomEvent<{id: string; name: string; points: number; title: string | null; decor: string | null; yuan?: number}>).detail
    if (!toastBox) return
    // 一次补发几十个成就时限流：最多 3 张明细，其余合并成一条汇总，避免刷屏。
    if (toastBox.querySelectorAll('.ach-toast:not(.ach-toast-more)').length >= 3) {
      let more = toastBox.querySelector<HTMLElement>('.ach-toast-more')
      if (!more) {
        more = document.createElement('div')
        more.className = 'ach-toast ach-toast-more'
        more.innerHTML = '<span class="ach-toast-seal">印</span><div><b>成就连达成</b><span class="ach-toast-more-count"></span></div>'
        toastBox.append(more)
        requestAnimationFrame(() => more!.classList.add('show'))
        setTimeout(() => { more!.classList.remove('show'); setTimeout(() => more!.remove(), 400) }, 5200)
      }
      const n = Number(more.dataset.n ?? 0) + 1
      more.dataset.n = String(n)
      const label = more.querySelector<HTMLElement>('.ach-toast-more-count')
      if (label) label.textContent = `另有 ${n} 项成就达成`
      return
    }
    const card = document.createElement('div')
    card.className = 'ach-toast'
    card.innerHTML = `<span class="ach-toast-seal">印</span><div><b>成就达成 · ${detail.name}</b><span>+${detail.points} 成就点${detail.title ? ` · 称号「${detail.title}」` : ''}${detail.decor ? ` · 装饰「${detail.decor}」` : ''}${detail.yuan ? ` · 奖励 ${yuan(detail.yuan)} 可领取` : ''}</span></div>`
    toastBox.append(card)
    requestAnimationFrame(() => card.classList.add('show'))
    setTimeout(() => { card.classList.remove('show'); setTimeout(() => card.remove(), 400) }, 4200)
  })
  // 条件解锁/购买称号：不新增 toast 卡（避免批量解锁时刷屏），只让 HUD 佩戴牌闪一下。
  window.addEventListener('glol:title-unlock', () => {
    if (!worn) return
    worn.dataset.flash = '1'
    setTimeout(() => { if (worn) worn.dataset.flash = '0' }, 1400)
  })

  off = onAchievements(() => { renderHead() })
  renderHead()
}

export function achievementsMounted() { return !!root }
