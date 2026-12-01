import './render-range.css'
import {
  RENDER_PRESETS,
  RENDER_RADIUS_MAX,
  RENDER_RADIUS_MIN,
  RENDER_RADIUS_STEP,
  formatPresetLabel,
  presetForRadius,
  snapRenderRadius,
  type RenderConfigSource,
  type RenderRangeConfig,
} from '../render-config'

export interface RenderRangeControlOptions {
  gfx?:Pick<ReturnType<typeof import('../look/gfx-state').gfxState>,'quality'|'select'>
  initial: RenderRangeConfig
  onPreview: (config: RenderRangeConfig) => void
  onCommit: (config: RenderRangeConfig) => RenderRangeConfig
  onReset: () => RenderRangeConfig
  getStats?: (radius: number) => {target: number; loaded: number}
}

export interface RenderRangeHandle {
  entry: HTMLButtonElement
  panel: HTMLElement
  getConfig: () => RenderRangeConfig
  setConfig: (config: RenderRangeConfig) => void
  refreshStats: () => void
  open: () => void
  close: () => void
  dispose: () => void
}

const SOURCE_LABELS: Record<RenderConfigSource, string> = {
  url: 'URL 覆盖',
  storage: '已保存',
  default: '默认',
}

// IDOK-637：档位图标是同一片视野扇面，越远实心越大；画质是同一座山，越高着墨越满（ico-range-* / ico-gfx-*）。
const PRESET_ICONS: Record<string, string> = {fast: 'near', balanced: 'mid', far: 'far'}
const GFX_TIERS = [
  ['low', '低', '原画省电', '原画，最省电'],
  ['mid', '中', '遮蔽阴影', '加环境遮蔽和阴影'],
  ['high', '高', '柔影全清', '柔和阴影，全分辨率'],
] as const
const ICO = '<i class="ui-ico" aria-hidden="true"></i>'

export function renderRangeControl(options: RenderRangeControlOptions): RenderRangeHandle {
  let current: RenderRangeConfig = {...options.initial}
  const title = options.gfx ? '视野与画质' : '视野'

  const entry = document.createElement('button')
  entry.type = 'button'
  entry.className = 'render-entry'
  entry.setAttribute('aria-haspopup', 'dialog')
  entry.setAttribute('aria-expanded', 'false')
  entry.title = `${title}（实时预览，自动保存）`
  entry.innerHTML = `${ICO}<span class="render-entry-label"></span>`
  const entryLabel = entry.querySelector<HTMLElement>('.render-entry-label')!

  const panel = document.createElement('section')
  panel.className = 'render-pop'
  panel.hidden = true
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', title)

  const presetButtons = RENDER_PRESETS.map(
    preset => `<button type="button" data-preset="${preset.id}" data-ico="${PRESET_ICONS[preset.id] ?? 'mid'}" title="${preset.summary}">${ICO}<b>${preset.label}</b><span>${preset.radius}m</span></button>`,
  ).join('')

  panel.innerHTML = `
    <div class="render-head">
      <h3>${title}</h3>
      <span class="render-badge"></span>
      <button type="button" class="render-close" aria-label="关闭">×</button>
    </div>
    <div class="render-body">
      <div class="render-range">
        <div class="render-presets" role="group" aria-label="视野档位">${presetButtons}</div>
        <label class="render-slider">
          <span class="render-slider-row">
            <span>自定义半径</span>
            <strong class="render-val"></strong>
          </span>
          <input type="range" min="${RENDER_RADIUS_MIN}" max="${RENDER_RADIUS_MAX}" step="${RENDER_RADIUS_STEP}" />
          <span class="render-ticks" aria-hidden="true"><span>${RENDER_RADIUS_MIN}m</span><span>${Math.round((RENDER_RADIUS_MIN + RENDER_RADIUS_MAX) / 2)}m</span><span>${RENDER_RADIUS_MAX}m</span></span>
        </label>
      </div>
      <div class="render-foot">
        <span class="render-stats"></span>
        <button type="button" class="render-reset">${ICO}<span>恢复默认</span></button>
      </div>
    </div>
  `

  const badge = panel.querySelector<HTMLElement>('.render-badge')!
  const gfxEls:HTMLButtonElement[]=[]
  if(options.gfx){
    const section=document.createElement('div');section.className='render-gfx'
    section.innerHTML=`<span class="render-slider-row"><span>光影画质</span><strong class="render-gfx-note">卡顿会自动降档</strong></span>
      <div class="render-presets render-gfx-tiers" role="group" aria-label="光影画质">${GFX_TIERS.map(([id,label,sub,summary])=>`<button type="button" data-gfx="${id}" title="${summary}">${ICO}<b>${label}</b><span>${sub}</span></button>`).join('')}</div>`
    gfxEls.push(...Array.from(section.querySelectorAll<HTMLButtonElement>('button')))
    for(const button of gfxEls)button.onclick=()=>{options.gfx?.select(button.dataset.gfx as 'low'|'mid'|'high');syncGfx()}
    panel.querySelector('.render-foot')!.before(section)
  }else panel.classList.add('render-pop--solo')
  function syncGfx(){
    if(!options.gfx)return
    for(const button of gfxEls){const on=button.dataset.gfx===options.gfx.quality;button.classList.toggle('on',on);button.setAttribute('aria-pressed',String(on))}
  }
  const closeBtn = panel.querySelector<HTMLButtonElement>('.render-close')!
  const presetEls = Array.from(panel.querySelectorAll<HTMLButtonElement>('.render-presets button[data-preset]'))
  const slider = panel.querySelector<HTMLInputElement>('input[type="range"]')!
  const valueEl = panel.querySelector<HTMLElement>('.render-val')!
  const statsEl = panel.querySelector<HTMLElement>('.render-stats')!
  const resetBtn = panel.querySelector<HTMLButtonElement>('.render-reset')!

  // 滑条已走过的一段用青线填上（同设置面板的 .set-range）
  function fill() {
    const min = Number(slider.min), max = Number(slider.max)
    const p = max > min ? ((Number(slider.value) - min) / (max - min)) * 100 : 0
    slider.style.setProperty('--range-p', `${Math.max(0, Math.min(100, p)).toFixed(1)}%`)
  }

  function refreshStats() {
    if (panel.hidden) return
    syncGfx()
    if (options.getStats) {
      const {target, loaded} = options.getStats(current.radius)
      statsEl.textContent = `已载 ${loaded}/${target} 块`
    } else {
      const preset = RENDER_PRESETS.find(item => item.id === current.preset)
      statsEl.textContent = preset ? preset.summary : '自定义加载半径'
    }
  }

  function syncUi() {
    const label = formatPresetLabel(current.preset, current.radius)
    entryLabel.textContent = `视野 · ${label}`
    badge.textContent = SOURCE_LABELS[current.source]
    badge.dataset.source = current.source
    valueEl.textContent = current.preset === 'custom' ? `自定义 ${current.radius} m` : `${current.radius} m`
    slider.value = String(current.radius)
    fill()
    for (const button of presetEls) {
      const on = button.dataset.preset === current.preset
      button.classList.toggle('on', on)
      button.setAttribute('aria-pressed', String(on))
    }
    refreshStats()
  }

  function open() {
    panel.hidden = false
    entry.setAttribute('aria-expanded', 'true')
    refreshStats()
  }

  function close() {
    panel.hidden = true
    entry.setAttribute('aria-expanded', 'false')
  }

  entry.onclick = () => (panel.hidden ? open() : close())
  closeBtn.onclick = close

  for (const button of presetEls) {
    button.onclick = () => {
      const preset = RENDER_PRESETS.find(item => item.id === button.dataset.preset)
      if (!preset) return
      current = options.onCommit({preset: preset.id, radius: preset.radius, source: 'storage'})
      syncUi()
    }
  }

  slider.addEventListener('input', () => {
    const radius = snapRenderRadius(Number(slider.value))
    current = {preset: presetForRadius(radius), radius, source: current.source}
    options.onPreview(current)
    syncUi()
  })

  slider.addEventListener('change', () => {
    const radius = snapRenderRadius(Number(slider.value))
    current = options.onCommit({preset: presetForRadius(radius), radius, source: 'storage'})
    syncUi()
  })

  resetBtn.onclick = () => {
    current = options.onReset()
    syncUi()
  }

  const stopBubble = (event: Event) => event.stopPropagation()
  for (const type of ['pointerdown', 'mousedown', 'touchstart', 'wheel']) {
    panel.addEventListener(type, stopBubble)
    entry.addEventListener(type, stopBubble)
  }

  const onPanelKey = (event: KeyboardEvent) => {
    event.stopPropagation()
    if (event.code === 'Escape' && !panel.hidden) close()
  }
  panel.addEventListener('keydown', onPanelKey)
  panel.addEventListener('keyup', stopBubble)

  const onWindowKey = (event: KeyboardEvent) => {
    if (event.code === 'Escape' && !panel.hidden) close()
  }
  const onOutsidePointer = (event: PointerEvent) => {
    if (panel.hidden) return
    const target = event.target as Node | null
    if (target && (panel.contains(target) || entry.contains(target))) return
    close()
  }
  window.addEventListener('keydown', onWindowKey)
  document.addEventListener('pointerdown', onOutsidePointer)

  document.body.append(entry, panel)
  syncUi()

  return {
    entry,
    panel,
    getConfig: () => ({...current}),
    setConfig: (config: RenderRangeConfig) => {
      current = {...config}
      syncUi()
    },
    refreshStats,
    open,
    close,
    dispose: () => {
      window.removeEventListener('keydown', onWindowKey)
      document.removeEventListener('pointerdown', onOutsidePointer)
      entry.remove()
      panel.remove()
    },
  }
}
