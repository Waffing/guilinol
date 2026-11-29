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
let off: (() => void) | null = null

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
  const defs = ACHIEVEMENTS.filter(def => activeCategory === 'all' || def.category === activeCategory)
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
  const frame = decorOf(save.frame)
  panel.querySelector<HTMLElement>('.ach-points b')!.textContent = `${save.points}`
  panel.querySelector<HTMLElement>('.ach-total')!.textContent = `已达成 ${unlocked} / ${ACHIEVEMENT_COUNT}`
  panel.querySelector<HTMLElement>('.ach-title-now')!.textContent = title ? `称号「${title}」` : '未装备称号'
  const frames = panel.querySelector<HTMLElement>('.ach-frames')!
  if (save.frames.length) {
    frames.hidden = false
    frames.innerHTML = `装饰：${save.frames.map(id => `<button type="button" class="ach-frame${save.frame === id ? ' on' : ''}" data-frame="${id}">${decorOf(id) ?? id}</button>`).join('')}`
    frames.querySelectorAll<HTMLButtonElement>('button').forEach(button => {
      button.onclick = () => equipFrame(achievementsState().frame === button.dataset.frame ? null : button.dataset.frame!)
    })
  } else frames.hidden = true
  const tabs = panel.querySelectorAll<HTMLButtonElement>('.ach-tab')
  tabs.forEach(tab => tab.classList.toggle('on', tab.dataset.cat === activeCategory))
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
        <p class="ach-title-now"></p>
      </div>
      <div class="ach-points"><small>成就点</small><b>0</b><span>/ ${ACHIEVEMENT_POINTS_TOTAL}</span></div>
      <button type="button" class="ach-close" aria-label="关闭">×</button>
    </header>
    <p class="ach-frames" hidden></p>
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
  panel.addEventListener('keydown', event => { if (event.code === 'Escape') closeAchievements() })

  toastBox = document.createElement('div')
  toastBox.className = 'ach-toasts'
  root.append(toastBox)
  window.addEventListener('glol:achievement-unlock', event => {
    const detail = (event as CustomEvent<{id: string; name: string; points: number; title: string | null; decor: string | null}>).detail
    if (!toastBox) return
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
