import {safeSetPointerCapture, safeShowModal} from '../lib/dom-guards'
import {
  defaultAvatar,
  hairColors,
  hairNames,
  hairStyles,
  faceNames,
  browNames,
  eyeNames,
  skinTones,
  starterOutfit,
  type Avatar,
} from '../../../lib/avatar'
import {
  SCULPT_CONTROLS,
  SCULPT_PARTS,
  SCULPT_STEPS,
  isPick,
  randomSculpt,
  resetSculptPart,
  sculptValue,
  withSculptValue,
  type SculptControl,
  type SculptPart,
} from '../../../lib/face-sculpt'
import {
  DEFAULT_EQUIPPED_OUTFIT,
  OUTFIT_ITEMS_BY_ID,
  type EquippedOutfit,
  type OutfitItemDef,
  type OutfitPresetDef,
  type OutfitSlot,
} from '../game/catalog'
import {resolveAvatarOutfit} from '../walk/character'
import {creatorStage, type CreatorShot} from './creator-stage'
import {creatorPresets, matchesPreset} from './creator-presets'
import {
  CREATOR_SLOT_GLYPHS,
  CREATOR_SLOT_LABELS,
  formatOutfitSummary,
  getCreatorOutfitCatalog,
  lookFromOutfit,
  lookFromPresetId,
  pickRandomCreatorOutfit,
  presetSwatchTokensOf,
  sameEquippedOutfit,
  swatchTokensOf,
} from './outfit-catalog'
import './creator.css'

export interface CreateCharacterOptions {
  initialOutfit?: EquippedOutfit
  ownedItemIds?: readonly string[]
  ownedPresetIds?: readonly string[]
}

const SHOTS: CreatorShot[] = ['body', 'face', 'hair', 'outfit', 'confirm']
const STEP_ICONS = [
  'M8 20v-5l-2 1-1-2 4-4h6l4 4-1 2-2-1v5M14 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
  'M5 10c0-8 14-8 14 0 0 6-4 10-7 10s-7-4-7-10z M8 10h2m4 0h2m-6 5q2 2 4 0',
  'M4 16V9a8 8 0 0 1 16 0v7 M4 12q6-1 9-7 1 5 7 6',
  'M9 4l-6 3 2 5 3-1v9h8v-9l3 1 2-5-6-3q-3 4-6 0z',
  'm4 12 5 5L20 6',
]
const icon = (body: string) => `<svg aria-hidden="true" viewBox="0 0 24 24">${body}</svg>`
const DICE = icon(
  '<rect x="4" y="4" width="16" height="16" rx="4"/><circle cx="8.6" cy="8.6" r="1.25"/><circle cx="15.4" cy="8.6" r="1.25"/><circle cx="12" cy="12" r="1.25"/><circle cx="8.6" cy="15.4" r="1.25"/><circle cx="15.4" cy="15.4" r="1.25"/>',
)
const UNDO = icon('<path d="M5 12a7 7 0 1 0 2.2-5.1M5 4.5V9h4.5"/>')
/** 滑杆归中。 */
const RESTORE = icon('<path d="M3.5 12h17M12 6.5v11"/><circle cx="12" cy="12" r="2.6"/>')
/** 交叉换位的两道线：只换衣服，不动脸和发型。 */
const SHUFFLE = icon(
  '<path d="M3.5 7.5h2.8c1.9 0 3.1.9 4.2 2.6l3 4.8c1.1 1.7 2.3 2.6 4.2 2.6h2.8M3.5 16.5h2.8c1.3 0 2.3-.4 3.1-1.2M14.6 8.7c.8-.8 1.8-1.2 3.1-1.2h2.8M18 5l2.5 2.5L18 10M18 14l2.5 2.5L18 19"/>',
)
const SKIN_NAMES = ['浅暖', '暖米', '自然', '小麦', '深麦']
const HAIR_COLOR_NAMES = ['自然黑', '深棕', '栗棕', '灰棕']

/** 预设半身像只拍一次（同一会话里重开捏人页直接复用）。 */
const presetShots = new Map<string, string>()
let creatorSeq = 0

/** 工艺色卡：主色 + 面料纹样 + 撞色角 + 内圈明线，颜色直读 catalog（与商店同一套 token）。 */
function craftSwatch(variant?: 'dot' | 'set' | 'tag') {
  const s = document.createElement('span')
  s.className = 'creator-craft' + (variant ? ' creator-craft--' + variant : '')
  s.setAttribute('aria-hidden', 'true')
  return s
}
function paintItem(el: HTMLElement, item: OutfitItemDef | undefined, slot: OutfitSlot) {
  const t = swatchTokensOf(item)
  el.dataset.fabric = t.fabric
  el.style.setProperty('--craft-base', t.base)
  el.style.setProperty('--craft-accent', t.accent)
  el.style.setProperty('--craft-stitch', t.stitch)
  if (t.fabric === 'none') el.dataset.glyph = CREATOR_SLOT_GLYPHS[slot]
  else delete el.dataset.glyph
  return el
}
function paintSet(el: HTMLElement, items: Readonly<EquippedOutfit>) {
  const t = presetSwatchTokensOf(items)
  el.dataset.fabric = t.fabric
  el.style.setProperty('--craft-base', t.base)
  el.style.setProperty('--craft-accent', t.accent)
  el.style.setProperty('--set-bottom', t.bottom)
  el.style.setProperty('--set-shoes', t.shoes)
  return el
}
const text = (value: string, className?: string) => {
  const s = document.createElement('span')
  if (className) s.className = className
  s.textContent = value
  return s
}

export async function createCharacter(
  nickname: string,
  initial: Avatar | undefined,
  save: (a: Avatar, equipStarter: boolean, equipped: EquippedOutfit) => Promise<void>,
  config?: CreateCharacterOptions,
) {
  // 穿搭目录 100% 来自 catalog：免费单品 + 已购单品，新增 defaultOwned 单品会自动出现在这里。
  const catalog = getCreatorOutfitCatalog(config?.ownedItemIds, config?.ownedPresetIds)
  let draft: Avatar = {...(initial ?? defaultAvatar())},
    draftOutfit: EquippedOutfit = config?.initialOutfit ? {...config.initialOutfit} : resolveAvatarOutfit(draft),
    step = 0,
    busy = false,
    roll = 0,
    equipStarter = !initial,
    activeSlot: OutfitSlot = 'top',
    faceMode: 'template' | 'custom' = initial?.sculpt ? 'custom' : 'template',
    facePart: SculptPart = 'contour',
    faceUndo: (string | undefined)[] = []
  draft.outfit = {...draftOutfit}
  const uid = 'creator-' + ++creatorSeq
  const reduced = matchMedia('(prefers-reduced-motion:reduce)').matches
  const dialog = document.createElement('dialog')
  dialog.className = 'creator'
  dialog.setAttribute('aria-label', initial ? '修改外形' : '创建角色')
  dialog.innerHTML = `<div class="creator-stage"></div><div class="creator-veil" aria-hidden="true"></div>
    <section class="creator-panel">
      <button type="button" class="creator-handle" aria-label="调整选项面板高度"></button>
      <header class="creator-head"><h1></h1><p class="creator-who"></p></header>
      <nav aria-label="创建步骤"></nav>
      <div class="creator-options"></div>
      <div class="creator-actions">
        <div class="creator-tools"><button type="button" data-random>${DICE}<span>随机</span></button><button type="button" data-reset>${UNDO}<span>重置</span></button><button type="button" data-skip></button></div>
        <p role="status"></p>
        <button type="button" class="creator-next"></button>
      </div>
    </section><div class="creator-curtain" aria-hidden="true"></div>`
  document.body.append(dialog)
  safeShowModal(dialog)
  window.dispatchEvent(new CustomEvent('glol:creator', {detail: {open: true}}))
  const el = <E extends HTMLElement>(s: string) => dialog.querySelector<E>(s)!
  const host = el('.creator-stage'),
    panel = el('.creator-panel')
  const stage = creatorStage(host, reduced),
    options = el('.creator-options'),
    next = el<HTMLButtonElement>('.creator-next')
  const skip = el<HTMLButtonElement>('[data-skip]'),
    status = el('[role=status]')
  el('h1').textContent = initial ? '修改外形' : '创建角色'
  el('.creator-who').textContent = nickname
  skip.textContent = initial ? '取消' : '跳过'

  // The panel covers part of the full-bleed stage; tell the camera what is left so the character sits in it.
  function layout() {
    if (dialog.classList.contains('creator--leaving')) return
    const W = dialog.clientWidth,
      side = panel.offsetLeft > W * 0.35
    if (side) {
      const right = Math.max(0, host.offsetLeft + host.clientWidth - panel.offsetLeft)
      stage.inset({right})
      dialog.style.setProperty('--focus-x', (((W - right) / 2 / W) * 100).toFixed(1) + '%')
    } else {
      stage.inset({bottom: Math.max(0, host.offsetTop + host.clientHeight - panel.offsetTop)})
      dialog.style.setProperty('--focus-x', '50%')
    }
  }
  const layoutObserver = new ResizeObserver(layout)
  layoutObserver.observe(dialog)
  layoutObserver.observe(panel)

  let resolve!: (finished: boolean) => void
  const done = new Promise<boolean>((r) => (resolve = r))
  let closed = false
  const close = (finished: boolean) => {
    roll++
    if (closed) return
    closed = true
    cancelAnimationFrame(sculptFrame)
    layoutObserver.disconnect()
    stage.dispose()
    dialog.close()
    dialog.remove()
    window.dispatchEvent(new CustomEvent('glol:creator', {detail: {open: false}}))
    resolve(finished)
  }

  const labels = ['体型', '样貌', '发型', '穿搭', '确认'],
    nav = el('nav')
  const steps = labels.map((label, i) => {
    const b = document.createElement('button')
    b.type = 'button'
    b.innerHTML = icon('<path d="' + STEP_ICONS[i] + '"/>') + '<span>' + label + '</span>'
    b.onclick = () => go(i)
    nav.append(b)
    return b
  })

  /** 穿搭写回：draftOutfit 是唯一真相，draft.outfit / draft.look 跟着它走。 */
  function setOutfit(outfit: Readonly<EquippedOutfit>, look: Avatar['look']) {
    draftOutfit = {...outfit}
    draft = {...draft, look, outfit: {...draftOutfit}}
    equipStarter = true
  }

  function setSculpt(sculpt: string | undefined) {
    const {sculpt: _old, ...rest} = draft
    draft = sculpt ? {...rest, sculpt} : rest
  }
  /** One undo entry per action; a slider drag is one action (it calls this once, when the drag starts). */
  function rememberFace() {
    faceUndo.push(draft.sculpt)
    if (faceUndo.length > 40) faceUndo.shift()
  }
  let sculptFrame = 0
  function applySculpt(sculpt: string | undefined) {
    roll++
    setSculpt(sculpt)
    render()
    sculptFrame ||= requestAnimationFrame(() => {
      sculptFrame = 0
      if (!closed && !busy) void update('sculpt')
    })
  }

  /**
   * Option buttons on screen and how to tell whether each is the current choice; `live` repaints
   * anything else that follows the draft (slot tabs and their colour chips) without rebuilding the DOM.
   */
  let pressed: [HTMLElement, () => boolean][] = [],
    live: (() => void)[] = [],
    built = ''
  function render() {
    steps.forEach((b, i) => {
      b.setAttribute('aria-current', String(i === step))
      b.classList.toggle('is-done', i < step)
    })
    next.textContent = step === 4 ? (initial ? '保存外形' : '进入桂林') : '下一步'
    // 穿搭步只建一次：换单品、换整套、随机都只改选中态，滚动位置与横滑位置原地不动。
    const signature =
      step === 3 ? '3' : step + draft.body + (step === 1 ? faceMode + facePart : '') + (step === 4 ? JSON.stringify(draft) + JSON.stringify(draftOutfit) : '')
    if (signature !== built) build(signature)
    for (const [b, on] of pressed) b.setAttribute('aria-pressed', String(on()))
    for (const paint of live) paint()
  }
  function build(signature: string) {
    built = signature
    pressed = []
    live = []
    options.replaceChildren()
    const section = (title?: string) => {
      const s = document.createElement('section')
      s.className = 'creator-group'
      if (title) {
        const h = document.createElement('h2')
        h.textContent = title
        s.append(h)
      }
      options.append(s)
      return s
    }
    function group<K extends keyof Avatar>(
      name: string | undefined,
      key: K,
      values: readonly Avatar[K][],
      names: readonly string[],
      colors?: readonly string[],
    ) {
      const grid = document.createElement('div')
      grid.className = colors ? 'creator-swatches' : key === 'body' ? 'creator-grid creator-grid--body' : 'creator-grid'
      section(name).append(grid)
      values.forEach((v, i) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.setAttribute('aria-label', names[i])
        pressed.push([b, () => draft[key] === v])
        if (colors) {
          b.style.backgroundColor = colors[i]
          b.title = names[i]
        } else {
          const pic = document.createElement('i')
          pic.style.backgroundImage = 'url(./avatar/creator-options.webp)'
          const row = key === 'body' ? 0 : (draft.body === 'm' ? 1 : 6) + ['face', 'brows', 'eyes', 'hair'].indexOf(key)
          pic.style.backgroundPosition = (i * 100) / 11 + '% ' + row * 10 + '%'
          const label = document.createElement('span')
          label.textContent = names[i]
          b.append(pic, label)
        }
        b.onclick = () => {
          if (busy) return
          roll++
          if (key === 'body') equipStarter = true
          if (draft[key] === v) return
          draft[key] = v
          // 换体型只换默认发型，玩家已经搭好的衣服原样保留。
          if (key === 'body') draft.hair = hairStyles[draft.body][0]
          // 选哪个模板就看到哪个模板：该部位的自定义微调归零，其他部位保留；可在自定义捏脸里撤销。
          const part = ({face: 'contour', brows: 'brow', eyes: 'eye'} as Partial<Record<keyof Avatar, SculptPart>>)[key]
          if (part && draft.sculpt) {
            rememberFace()
            setSculpt(resetSculptPart(draft.sculpt, part))
          }
          void update(key)
          render()
        }
        grid.append(b)
      })
    }
    if (step === 0) {
      group(undefined, 'body', ['m', 'f'], ['男', '女'])
      const grid = document.createElement('div')
      grid.className = 'creator-presets'
      section('预设').append(grid)
      creatorPresets.forEach((p, i) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.dataset.preset = String(i)
        b.setAttribute('aria-label', p.name)
        pressed.push([b, () => matchesPreset(draft, p.look, draftOutfit)])
        const pic = document.createElement('span'),
          label = document.createElement('span')
        pic.className = 'creator-preset-pic'
        label.textContent = p.name
        const shot = presetShots.get(p.name)
        if (shot) pic.append(portraitImage(shot))
        b.append(pic, label)
        b.onclick = () => {
          if (busy) return
          roll++
          equipStarter = true
          if (matchesPreset(draft, p.look, draftOutfit)) return
          draftOutfit = starterOutfit(p.look.look)
          if (draft.sculpt) rememberFace()
          draft = {...draft, ...p.look, outfit: {...draftOutfit}}
          setSculpt(undefined)
          void update('preset')
          render()
        }
        grid.append(b)
      })
    }
    if (step === 1) {
      const head = document.createElement('div')
      head.className = 'creator-facehead'
      head.append(
        tabBar(
          '样貌方式',
          'creator-facemode',
          [
            {id: 'template', name: '系统模板'},
            {id: 'custom', name: '自定义捏脸'},
          ],
          () => faceMode,
          (id) => (faceMode = id),
        ),
      )
      if (faceMode === 'custom') head.append(faceTools())
      options.append(head)
    }
    if (step === 1 && faceMode === 'custom') sculptor()
    if (step === 1 && faceMode === 'template') {
      group('肤色', 'skin', [0, 1, 2, 3, 4], SKIN_NAMES, skinTones)
      group('脸型', 'face', faceNames.map((_, i) => i), faceNames)
      group('眉形', 'brows', browNames.map((_, i) => i), browNames)
      group('眼型', 'eyes', eyeNames.map((_, i) => i), eyeNames)
    }
    if (step === 2) {
      group('发型', 'hair', hairStyles[draft.body], hairNames[draft.body])
      group('发色', 'hairColor', [0, 1, 2, 3], HAIR_COLOR_NAMES, hairColors)
    }
    if (step === 3) wardrobe()
    if (step === 4) options.append(card())

    function tabBar<T extends string>(
      label: string,
      className: string,
      tabs: readonly {id: T; name: string}[],
      current: () => T,
      select: (id: T) => void,
    ) {
      const bar = document.createElement('div')
      bar.className = 'creator-slots ' + className
      bar.setAttribute('role', 'tablist')
      bar.setAttribute('aria-label', label)
      const choose = (id: T) => {
        if (busy || current() === id) return
        select(id)
        render()
        options.scrollTop = 0
        options.querySelector<HTMLElement>(`[data-tab="${id}"]`)?.focus({preventScroll: true})
      }
      for (const t of tabs) {
        const b = document.createElement('button')
        b.type = 'button'
        b.dataset.tab = t.id
        b.setAttribute('role', 'tab')
        b.append(text(t.name))
        b.onclick = () => choose(t.id)
        live.push(() => {
          b.setAttribute('aria-selected', String(current() === t.id))
          b.tabIndex = current() === t.id ? 0 : -1
        })
        bar.append(b)
      }
      bar.onkeydown = (e) => {
        const at = tabs.findIndex((t) => t.id === current()),
          move = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
        if (!move) return
        e.preventDefault()
        choose(tabs[(at + move + tabs.length) % tabs.length].id)
      }
      return bar
    }

    /** 随机捏脸、撤销、还原本部位：小图标钮，和方式页签同一行，手机上不占滑杆的位置。 */
    function faceTools() {
      const tools = document.createElement('div')
      tools.className = 'creator-facetools'
      const tool = (name: string, svg: string, run: () => void, enabled?: () => boolean) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.innerHTML = svg
        b.title = name
        b.setAttribute('aria-label', name)
        b.onclick = () => {
          if (!busy) run()
        }
        if (enabled) live.push(() => (b.disabled = !enabled()))
        tools.append(b)
      }
      tool('随机捏脸', DICE, () => {
        rememberFace()
        applySculpt(randomSculpt())
      })
      tool('撤销', UNDO, () => applySculpt(faceUndo.pop()), () => faceUndo.length > 0)
      tool(
        '还原本部位',
        RESTORE,
        () => {
          rememberFace()
          applySculpt(resetSculptPart(draft.sculpt, facePart))
        },
        () => resetSculptPart(draft.sculpt, facePart) !== draft.sculpt,
      )
      return tools
    }
    /** 自定义捏脸：部位页签 → 滑杆 / 色板。 */
    function sculptor() {
      options.append(tabBar('捏脸部位', 'creator-faceparts', SCULPT_PARTS, () => facePart, (id) => (facePart = id)))
      const list = document.createElement('div')
      list.className = 'creator-sculpt'
      for (const control of SCULPT_CONTROLS)
        if (control.part === facePart) list.append(isPick(control) ? pickRow(control) : sliderRow(control))
      options.append(list)
    }
    function sliderRow(control: SculptControl) {
      const row = document.createElement('label'),
        range = document.createElement('input'),
        value = document.createElement('output')
      row.className = 'creator-slider'
      range.type = 'range'
      range.min = String(-SCULPT_STEPS)
      range.max = String(SCULPT_STEPS)
      range.step = '1'
      range.dataset.sculpt = control.key
      range.setAttribute('aria-label', control.name)
      let dragging = false
      range.oninput = () => {
        if (busy) return
        if (!dragging) {
          dragging = true
          rememberFace()
          if (!isPick(control)) stage.turn(control.side ? -1.05 : 0)
        }
        let v = Number(range.value)
        if (Math.abs(v) === 1 && range.matches(':active')) v = 0 // the middle is easy to hit again
        applySculpt(withSculptValue(draft.sculpt, control.key, v))
      }
      range.onchange = () => {
        dragging = false
      }
      row.ondblclick = () => {
        if (busy || !sculptValue(draft.sculpt, control.key)) return
        rememberFace()
        applySculpt(withSculptValue(draft.sculpt, control.key, 0))
      }
      live.push(() => {
        const v = sculptValue(draft.sculpt, control.key),
          at = ((v + SCULPT_STEPS) / (2 * SCULPT_STEPS)) * 100
        range.value = String(v)
        range.style.setProperty('--from', Math.min(50, at) + '%')
        range.style.setProperty('--to', Math.max(50, at) + '%')
        value.textContent = v > 0 ? '+' + v : String(v)
        row.classList.toggle('is-set', v !== 0)
      })
      row.append(text(control.name), range, value)
      return row
    }
    function pickRow(control: Extract<SculptControl, {options: readonly string[]}>) {
      const row = document.createElement('div'),
        choices = document.createElement('div')
      row.className = 'creator-pick'
      choices.className = control.colors ? 'creator-swatches' : 'creator-chips'
      choices.setAttribute('role', 'group')
      choices.setAttribute('aria-label', control.name)
      control.options.forEach((name, i) => {
        const b = document.createElement('button')
        b.type = 'button'
        b.setAttribute('aria-label', control.name + '：' + name)
        if (control.colors) {
          b.style.backgroundColor = control.colors[i]
          b.title = name
        } else b.append(text(name))
        pressed.push([b, () => sculptValue(draft.sculpt, control.key) === i])
        b.onclick = () => {
          if (busy || sculptValue(draft.sculpt, control.key) === i) return
          rememberFace()
          stage.turn(0)
          applySculpt(withSculptValue(draft.sculpt, control.key, i))
        }
        choices.append(b)
      })
      row.append(text(control.name), choices)
      return row
    }

    /** 穿搭：整套横滑条 → 槽位栏 + 混搭 → 单品工艺色卡。 */
    function wardrobe() {
      if (catalog.presets.length) {
        const strip = document.createElement('div')
        strip.className = 'creator-sets'
        strip.setAttribute('role', 'group')
        strip.setAttribute('aria-label', '整套')
        section('整套').append(strip)
        const buttons = catalog.presets.map(setButton)
        strip.append(...buttons)
        // 进来时把正穿着的那一套滑到条中间（只动横向，不牵动外层竖滚）；还是出厂常服时从头看起
        const worn = catalog.presets.findIndex((p) => sameEquippedOutfit(draftOutfit, p.items)),
          current = worn >= 0 && catalog.presets[worn].id !== 'outfit_default' ? buttons[worn] : undefined
        if (current && strip.scrollWidth > strip.clientWidth)
          strip.scrollLeft = current.offsetLeft - (strip.clientWidth - current.offsetWidth) / 2
      }

      if (!catalog.visibleSlots.includes(activeSlot)) activeSlot = 'top'
      const pieces = section()
      pieces.classList.add('creator-wardrobe')
      const bar = document.createElement('div'),
        tabs = document.createElement('div'),
        grid = document.createElement('div')
      bar.className = 'creator-slotbar'
      bar.dataset.slots = String(catalog.visibleSlots.length)
      tabs.className = 'creator-slots'
      tabs.setAttribute('role', 'tablist')
      tabs.setAttribute('aria-label', '单品')
      grid.className = 'creator-pieces'
      grid.id = uid + '-pieces'
      grid.setAttribute('role', 'tabpanel')
      const tabFor = new Map<OutfitSlot, HTMLButtonElement>()
      for (const slot of catalog.visibleSlots) {
        const tab = document.createElement('button'),
          chip = craftSwatch('dot'),
          count = catalog.slots[slot].filter((item) => !item.id.endsWith('_none')).length
        tab.type = 'button'
        tab.id = uid + '-tab-' + slot
        tab.dataset.slot = slot
        tab.setAttribute('role', 'tab')
        tab.setAttribute('aria-controls', grid.id)
        tab.append(chip, text(CREATOR_SLOT_LABELS[slot]), text(String(count), 'creator-slot-count'))
        tab.onclick = () => selectSlot(slot)
        live.push(() => {
          const on = slot === activeSlot
          tab.setAttribute('aria-selected', String(on))
          tab.tabIndex = on ? 0 : -1
          paintItem(chip, OUTFIT_ITEMS_BY_ID[draftOutfit[slot]], slot)
        })
        tabFor.set(slot, tab)
        tabs.append(tab)
      }
      tabs.onkeydown = (e) => {
        const list = catalog.visibleSlots,
          i = list.indexOf(activeSlot)
        const moves: Record<string, number> = {ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: list.length - 1}
        const j: number | undefined = moves[e.key]
        if (j === undefined) return
        e.preventDefault()
        const slot = list[(j + list.length) % list.length]
        selectSlot(slot)
        tabFor.get(slot)?.focus()
      }

      const mix = document.createElement('button')
      mix.type = 'button'
      mix.className = 'creator-mix'
      mix.dataset.outfitRandom = ''
      mix.setAttribute('aria-label', '随机混搭')
      mix.title = '随机混搭'
      mix.innerHTML = SHUFFLE + '<span>混搭</span>'
      mix.onclick = () => {
        if (busy) return
        roll++
        const outfit = pickRandomCreatorOutfit(catalog, draftOutfit)
        setOutfit(outfit, lookFromOutfit(outfit, draft.look))
        if (!reduced)
          mix.querySelector('svg')?.animate(
            [{transform: 'none'}, {transform: 'translateX(2.5px)'}, {transform: 'translateX(-1.5px)'}, {transform: 'none'}],
            {duration: 360, easing: 'cubic-bezier(.2,.8,.2,1)'},
          )
        void update('outfit')
        render()
      }
      bar.append(tabs, mix)
      pieces.append(bar, grid)
      fillPieces()

      function fillPieces() {
        grid.replaceChildren()
        grid.setAttribute('aria-labelledby', uid + '-tab-' + activeSlot)
        for (const item of catalog.slots[activeSlot]) grid.append(pieceButton(item))
      }
      function selectSlot(slot: OutfitSlot) {
        if (busy || slot === activeSlot) return
        activeSlot = slot
        const top = options.scrollTop
        pressed = pressed.filter(([b]) => b.dataset.itemId === undefined)
        fillPieces()
        render()
        options.scrollTop = top
        if (!reduced)
          grid.animate([{opacity: 0, transform: 'translateY(6px)'}, {opacity: 1, transform: 'none'}], {
            duration: 240,
            easing: 'cubic-bezier(.2,.8,.2,1)',
          })
      }
    }
    function setButton(preset: OutfitPresetDef) {
      const b = document.createElement('button')
      b.type = 'button'
      b.dataset.presetId = preset.id
      b.setAttribute('aria-label', preset.name)
      b.append(paintSet(craftSwatch('set'), preset.items), text(preset.name))
      pressed.push([b, () => sameEquippedOutfit(draftOutfit, preset.items)])
      b.onclick = () => {
        if (busy) return
        roll++
        equipStarter = true
        if (sameEquippedOutfit(draftOutfit, preset.items)) return
        setOutfit(preset.items, lookFromPresetId(preset.id, draft.look))
        void update('look')
        render()
      }
      return b
    }
    function pieceButton(item: OutfitItemDef) {
      const b = document.createElement('button')
      b.type = 'button'
      b.dataset.slot = item.slot
      b.dataset.itemId = item.id
      b.setAttribute('aria-label', item.name)
      b.append(paintItem(craftSwatch(), item, item.slot), text(item.name))
      pressed.push([b, () => draftOutfit[item.slot] === item.id])
      b.onclick = () => {
        if (busy) return
        roll++
        equipStarter = true
        if (draftOutfit[item.slot] === item.id) return
        const outfit: EquippedOutfit = {...draftOutfit, [item.slot]: item.id}
        setOutfit(outfit, lookFromOutfit(outfit, draft.look))
        void update(item.slot)
        render()
      }
      return b
    }
  }
  function portraitImage(src: string) {
    const img = new Image()
    img.alt = ''
    img.decoding = 'async'
    img.src = src
    return img
  }
  /** 确认步：角色卡。 */
  function card() {
    const root = document.createElement('article')
    root.className = 'creator-card'
    const seal = document.createElement('span')
    seal.className = 'creator-card-seal'
    seal.setAttribute('aria-hidden', 'true')
    seal.textContent = '桂林'
    const name = document.createElement('h2')
    name.textContent = nickname
    const list = document.createElement('dl')
    const row = (term: string, ...content: (string | Node)[]) => {
      const r = document.createElement('div'),
        dt = document.createElement('dt'),
        dd = document.createElement('dd')
      dt.textContent = term
      dd.append(...content)
      r.append(dt, dd)
      list.append(r)
      return r
    }
    const dot = (color: string) => {
      const i = document.createElement('i')
      i.style.backgroundColor = color
      return i
    }
    // 体型 / 肤色都是短值：手机端并排成一行（creator-card-half），给穿搭腾出首屏
    row('体型', draft.body === 'm' ? '男' : '女').classList.add('creator-card-half')
    row('肤色', dot(skinTones[draft.skin]), SKIN_NAMES[draft.skin]).classList.add('creator-card-half')
    row('样貌', [faceNames[draft.face], browNames[draft.brows], eyeNames[draft.eyes], ...(draft.sculpt ? ['自定义'] : [])].join(' · '))
    row(
      '发型',
      dot(hairColors[draft.hairColor]),
      hairNames[draft.body][hairStyles[draft.body].findIndex((h) => h === draft.hair)] +
        ' · ' +
        HAIR_COLOR_NAMES[draft.hairColor],
    )
    const outfit = formatOutfitSummary(draftOutfit)
    if (outfit.presetName) {
      row('穿搭', paintSet(craftSwatch('tag'), draftOutfit), text(outfit.presetName, 'creator-card-name'))
    } else {
      const pieces = document.createElement('ul')
      for (const piece of outfit.pieces) {
        const li = document.createElement('li'),
          chip = paintItem(craftSwatch('dot'), OUTFIT_ITEMS_BY_ID[draftOutfit[piece.slot]], piece.slot)
        li.append(chip, text(piece.name, 'creator-card-name'))
        pieces.append(li)
      }
      row('穿搭', pieces).classList.add('creator-card-outfit')
    }
    const rule = document.createElement('hr')
    root.append(seal, name, rule, list)
    return root
  }
  function shootPresets() {
    for (const p of creatorPresets) {
      if (presetShots.has(p.name)) continue
      stage
        .portrait({...defaultAvatar(1), ...p.look}, starterOutfit(p.look.look))
        .then((src) => {
          presetShots.set(p.name, src)
          const i = creatorPresets.indexOf(p),
            pic = options.querySelector(`[data-preset="${i}"] .creator-preset-pic`)
          if (pic && !pic.firstChild) pic.append(portraitImage(src))
        })
        .catch(() => {
          // 拍不出来就保留骨架占位，不影响捏人
        })
    }
  }
  async function update(key = '') {
    try {
      await stage.apply({...draft, outfit: {...draftOutfit}}, key, {...draftOutfit})
      status.textContent = ''
      return true
    } catch {
      status.textContent = '外形加载失败，请重试'
      return false
    }
  }
  function go(i: number) {
    if (busy) return
    const direction = i >= step ? 1 : -1
    step = i
    stage.turn(0)
    stage.shot(SHOTS[i])
    render()
    options.scrollTop = 0
    options.animate(
      reduced
        ? [{opacity: 0}, {opacity: 1}]
        : [
            {opacity: 0, transform: `translateX(${direction * 28}px)`},
            {opacity: 1, transform: 'none'},
          ],
      {duration: reduced ? 160 : 340, easing: 'cubic-bezier(.2,.8,.2,1)'},
    )
  }
  async function finish(useDefault = false) {
    if (busy) return
    busy = true
    dialog.setAttribute('aria-busy', 'true')
    roll++
    try {
      if (useDefault) {
        draft = defaultAvatar()
        draftOutfit = {...DEFAULT_EQUIPPED_OUTFIT}
        draft.outfit = {...draftOutfit}
      }
      if (!await update()) throw Error('外形加载失败，请重试')
      await save({...draft, outfit: {...draftOutfit}}, equipStarter, {...draftOutfit})
      // 收起面板，人物回到画面中央，挥手 → 相机后拉 → 夜色合拢
      dialog.classList.add('creator--leaving')
      stage.inset({})
      stage.shot('confirm')
      await stage.finish()
      const curtain = el('.creator-curtain')
      await curtain.animate([{opacity: 0}, {opacity: 1}], {
        duration: reduced ? 120 : 700,
        easing: 'cubic-bezier(.4,0,.6,1)',
        fill: 'forwards',
      }).finished
      await dialog.animate([{opacity: 1}, {opacity: 0}], {duration: reduced ? 100 : 420, fill: 'forwards'}).finished
      close(true)
    } catch (e) {
      dialog.classList.remove('creator--leaving')
      dialog.removeAttribute('aria-busy')
      layout()
      status.textContent = e instanceof Error ? e.message : '保存失败，请重试'
      busy = false
    }
  }
  next.onclick = () => (step === 4 ? void finish() : go(step + 1))
  skip.onclick = () => {
    if (!busy) initial ? close(false) : void finish(true)
  }
  dialog.oncancel = (e) => {
    e.preventDefault()
    if (initial && !busy) close(false)
  }
  el('[data-reset]').onclick = () => {
    if (!busy) {
      roll++
      equipStarter = true
      if (draft.sculpt) rememberFace()
      draft = defaultAvatar(draft.createdAt)
      draftOutfit = {...DEFAULT_EQUIPPED_OUTFIT}
      draft.outfit = {...draftOutfit}
      render()
      void update('outfit')
    }
  }
  el('[data-random]').onclick = async () => {
    if (busy) return
    equipStarter = true
    const id = ++roll,
      r = (n: number) => Math.floor(Math.random() * n)
    if (!reduced)
      el('[data-random] svg').animate([{rotate: '0deg'}, {rotate: '360deg'}], {
        duration: 420,
        easing: 'cubic-bezier(.2,.8,.2,1)',
      })
    const body = r(2) ? 'm' : 'f'
    const target: Avatar = {
      ...draft,
      body,
      skin: r(5),
      face: r(faceNames.length),
      brows: r(browNames.length),
      eyes: r(eyeNames.length),
      hair: hairStyles[body][r(hairStyles[body].length)],
      hairColor: r(HAIR_COLOR_NAMES.length),
    }
    if (draft.sculpt) rememberFace()
    target.sculpt = randomSculpt(Math.random)
    for (const key of ['body', 'skin', 'face', 'brows', 'eyes', 'sculpt', 'hair', 'hairColor'] as const) {
      if (id !== roll) return
      if (key === 'sculpt') setSculpt(target.sculpt)
      else draft = {...draft, [key]: target[key]}
      if (key === 'body') draft.hair = hairStyles[body][0]
      render()
      await update(key)
      if (!reduced) await new Promise((r) => setTimeout(r, 60))
    }
    if (id !== roll) return
    // 最后一拍换衣：从当前目录里挑一套明暗反差够的自由混搭
    const outfit = pickRandomCreatorOutfit(catalog, draftOutfit)
    setOutfit(outfit, lookFromOutfit(outfit, draft.look))
    render()
    await update('outfit')
  }
  const handle = el('button.creator-handle')
  handle.onpointerdown = (e) => safeSetPointerCapture(handle, e.pointerId)
  handle.onpointermove = (e) => {
    if (handle.hasPointerCapture(e.pointerId))
      dialog.style.setProperty('--stage-height', Math.max(28, Math.min(68, (e.clientY / innerHeight) * 100)) + '%')
  }
  handle.onclick = (e) => {
    if (!e.detail)
      dialog.style.setProperty(
        '--stage-height',
        dialog.style.getPropertyValue('--stage-height') === '35%' ? '52%' : '35%',
      )
  }
  dialog.onkeydown = (e) => e.stopPropagation()
  dialog.onkeyup = (e) => e.stopPropagation()
  render()
  layout()
  if (!await update()) {
    close(false)
    throw Error('外形加载失败，请重试')
  }
  shootPresets()
  return done
}
