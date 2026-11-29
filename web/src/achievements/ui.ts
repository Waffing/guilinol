/**
 * 成就面板（IDOK-643）：分类列表、进度条、隐藏成就「？？？」、称号/装饰装备。
 * 面板右上角有称号签（HUD 钱数下方），点击直达成就页。
 */
import './achievements.css'
import {ACHIEVEMENTS, ACHIEVEMENT_COUNT, ACHIEVEMENT_POINTS_TOTAL, CATEGORY_LABEL, CATEGORY_ORDER, decorOf, titleOf, type AchievementCategory, type AchievementDef} from './catalog'
import {achievementProgress, achievementsState, equipFrame, equipTitle, onAchievements} from './engine'

let root: HTMLElement | null = null
let panel: HTMLElement | null = null
let chip: HTMLElement | null = null
let toastBox: HTMLElement | null = null
let activeCategory: AchievementCategory | 'all' = 'all'
let query = ''
let statusFilter: 'all' | 'todo' | 'done' | 'hidden' | 'pending' = 'all'
let sortBy: 'default' | 'near' | 'points' = 'default'
let off: (() => void) | null = null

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

const fmtValue = (def: AchievementDef, value: number): string => {
  if (def.unit === '公里') return `${value.toFixed(value >= 10 ? 0 : 1)} / ${def.goal.toLocaleString('zh-CN')} 公里`
  if (def.unit === '小时') return `${value.toFixed(1)} / ${def.goal} 小时`
  if (def.unit === '米') return `${Math.round(value).toLocaleString('zh-CN')} / ${def.goal.toLocaleString('zh-CN')} 米`
  if (def.unit === '元') return `${Math.round(value).toLocaleString('zh-CN')} / ${def.goal.toLocaleString('zh-CN')} 元`
  if (def.unit) return `${Math.round(value)} / ${def.goal} ${def.unit}`
  return `${Math.round(value)} / ${def.goal}`
}

function renderList() {
  if (!panel) return
  const list = panel.querySelector<HTMLElement>('.ach-list')!
  const unlockedSet = new Set(Object.keys(achievementsState().unlocked))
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
    const reward: string[] = []
    reward.push(`+${def.points} 成就点`)
    if (def.title && !hidden) reward.push(`称号「${def.title}」`)
    if (def.decor && !hidden) reward.push(`装饰「${def.decor}」`)
    const state = def.pending && !unlocked ? '<span class="ach-pending">待开放</span>' : unlocked ? '<span class="ach-done-tag">已达成</span>' : ''
    const progress = hidden || def.pending || unlocked ? '' : `<div class="ach-bar"><i style="width:${pct.toFixed(1)}%"></i></div><span class="ach-progress">${fmtValue(def, prog.value)}</span>`
    const titleBtn = unlocked && def.title ? `<button type="button" class="ach-equip" data-title="${def.id}">${achievementsState().title === def.id ? '已装备' : '装备称号'}</button>` : ''
    return `<li class="ach-item${unlocked ? ' done' : ''}${hidden ? ' hidden-ach' : ''}" data-id="${def.id}">
      <span class="ach-seal">${hidden ? '？' : unlocked ? '印' : def.category === 'hidden' ? '藏' : '寻'}</span>
      <div class="ach-body">
        <div class="ach-row"><b>${name}</b><em>${reward.join(' · ')}</em>${state}</div>
        <p>${desc}</p>
        ${progress}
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
}

function renderHead() {
  if (!panel) return
  const save = achievementsState()
  const unlocked = Object.keys(save.unlocked).length
  const title = titleOf(save.title)
  panel.querySelector<HTMLElement>('.ach-points b')!.textContent = `${save.points}`
  panel.querySelector<HTMLElement>('.ach-total')!.textContent = `已达成 ${unlocked} / ${ACHIEVEMENT_COUNT}`
  panel.querySelector<HTMLElement>('.ach-title-now')!.textContent = title ? `称号「${title}」` : '未装备称号'
  const rank = rankOf(save.points)
  const rankEl = panel.querySelector<HTMLElement>('.ach-rank')
  if (rankEl) rankEl.textContent = rank.next === null
    ? `成就等级 · ${rank.name}（已满级）`
    : `成就等级 · ${rank.name}（距「${rankOf(rank.next).name}」还差 ${rank.next - save.points} 点）`
  const frames = panel.querySelector<HTMLElement>('.ach-frames')!
  if (save.frames.length) {
    frames.hidden = false
    frames.innerHTML = `装饰：${save.frames.map(id => `<button type="button" class="ach-frame${save.frame === id ? ' on' : ''}" data-frame="${id}">${decorOf(id) ?? id}</button>`).join('')}`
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
  renderList()
  paintChip()
}

function paintChip() {
  if (!chip) return
  const save = achievementsState()
  const title = titleOf(save.title)
  chip.hidden = !title
  const label = chip.querySelector('b')
  if (label) label.textContent = title ? `「${title}」` : ''
  const meta = chip.querySelector('i')
  if (meta) meta.textContent = `${save.points}`
  chip.dataset.frame = save.frame ?? ''
}

export function openAchievements(category?: AchievementCategory) {
  if (!panel) mountAchievements()
  if (category) activeCategory = category
  renderHead()
  if (panel!.hidden) {
    panel!.hidden = false
    requestAnimationFrame(() => panel!.classList.add('show'))
  }
}

export function closeAchievements() {
  if (!panel || panel.hidden) return
  panel.classList.remove('show')
  setTimeout(() => { if (panel && !panel.classList.contains('show')) panel.hidden = true }, 220)
}

export function mountAchievements() {
  if (root) return
  root = document.createElement('div')
  root.className = 'ach-root'
  document.body.append(root)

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
      <div class="ach-head-main">
        <h2>成就</h2>
        <p class="ach-total"></p>
        <p class="ach-rank"></p>
        <p class="ach-title-now"></p>
      </div>
      <div class="ach-points"><small>成就点</small><b>0</b><span>/ ${ACHIEVEMENT_POINTS_TOTAL}</span></div>
      <button type="button" class="ach-close" aria-label="关闭">×</button>
    </header>
    <p class="ach-frames" hidden></p>
    <div class="ach-tools">
      <input type="search" class="ach-search" placeholder="搜索成就 / 称号 / 线索" aria-label="搜索成就">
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
      <button type="button" class="ach-tab on" data-cat="all">全部</button>
      ${CATEGORY_ORDER.map(cat => `<button type="button" class="ach-tab" data-cat="${cat}">${CATEGORY_LABEL[cat]}</button>`).join('')}
    </nav>
    <ol class="ach-list"></ol>`
  root.append(panel)
  panel.querySelector<HTMLButtonElement>('.ach-close')!.onclick = () => closeAchievements()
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
  panel.addEventListener('keydown', event => { if (event.code === 'Escape') closeAchievements() })

  toastBox = document.createElement('div')
  toastBox.className = 'ach-toasts'
  root.append(toastBox)
  window.addEventListener('glol:achievement-unlock', event => {
    const detail = (event as CustomEvent<{id: string; name: string; points: number; title: string | null; decor: string | null}>).detail
    if (!toastBox) return
    // 一次补发几十个成就时限流：最多 3 张明细，其余合并成一条汇总，避免刷屏。
    if (toastBox.querySelectorAll('.ach-toast:not(.ach-toast-more)').length >= 3) {
      let more = toastBox.querySelector<HTMLElement>('.ach-toast-more')
      if (!more) {
        more = document.createElement('div')
        more.className = 'ach-toast ach-toast-more'
        more.innerHTML = '<span class="ach-seal">印</span><div><b>成就连达成</b><span class="ach-toast-more-count"></span></div>'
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
    card.innerHTML = `<span class="ach-seal">印</span><div><b>成就达成 · ${detail.name}</b><span>+${detail.points} 成就点${detail.title ? ` · 称号「${detail.title}」` : ''}${detail.decor ? ` · 装饰「${detail.decor}」` : ''}</span></div>`
    toastBox.append(card)
    requestAnimationFrame(() => card.classList.add('show'))
    setTimeout(() => { card.classList.remove('show'); setTimeout(() => card.remove(), 400) }, 4200)
  })

  off = onAchievements(() => { renderHead() })
  renderHead()
}

export function achievementsMounted() { return !!root }
