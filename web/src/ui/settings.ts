// 设置面板（IDOK-178；IDOK-637 重做）：位置、声音、读数、动作、画面、视角、手机按键、键位。
// 用现成的 .about-mask 弹层语言，好处是输入守卫会自动把移动/骑行热键挡住。
// 每组是一张卡（刻线小像 + 标题），开关是 44×24 的方拨钮，滑条走过的一段用青线填上（--range-p），
// 分段是墨槽里的宣纸签；键位是分组的软键帽，自改青框、等按键朱砂、同场景撞键赭黄提示。
import './settings.css'
import {DEFAULT_PREFS, onPrefs, prefs, setPrefs, THUMB_SCALE_MAX, THUMB_SCALE_MIN, WATERMARK_COLORS, type StatsPrefs, type ThumbLayout, type WatermarkAlign, type WatermarkInfo, type WatermarkOverPlace, type WatermarkStyle} from './prefs'
import {ACTIONS, binding, bindingLabel, findScopeKeyConflicts, isCustom, keyLabel, reservedFor, resetBindings, setBinding, type Action} from '../input/keymap'
import {effectiveViewMode, isFirstPerson, onViewMode, setViewMode, viewModeLabel} from '../walk/view-mode'
import {masterVolume,setMasterVolume,rideSoundMuted,setRideSoundMuted,RIDE_SOUND_EVENT,VOLUME_EVENT} from '../walk/ride-sound-pref'
import {AMBIENT_PREF_EVENT,ambientEnabled,ambientVolume,setAmbientEnabled,setAmbientVolume} from '../ambient/pref'
import {touchUi} from './input-mode'

const STAT_ROWS: [keyof StatsPrefs, string, string][] = [
  ['fps', '帧率', 'FPS'],
  ['net', '网速', '下载速度'],
  ['online', '在线人数', '每分钟刷新'],
]

// IDOK-256：手机按键布局预设。小图是横放的手机：左边圈 = 摇杆，右边点 = 动作键（大点是「跳」）。
const THUMB_PRESETS: [ThumbLayout, string, string][] = [
  ['arc', '弧形', '<circle class="b1" cx="41" cy="13" r="3.4"/><circle class="b2" cx="34" cy="19.5" r="2.6"/><circle class="b2" cx="35" cy="26" r="2.4"/><circle class="b2" cx="47" cy="13.5" r="2.2"/>'],
  ['column', '单列', '<circle class="b2" cx="47" cy="8.5" r="2.2"/><circle class="b1" cx="47" cy="15" r="3.2"/><circle class="b2" cx="47" cy="21.5" r="2.6"/><circle class="b2" cx="47" cy="27.5" r="2.4"/>'],
  ['corner', '贴右下', '<circle class="b1" cx="46.5" cy="25.5" r="3.4"/><circle class="b2" cx="39" cy="26.5" r="2.6"/><circle class="b2" cx="47" cy="18.5" r="2.6"/><circle class="b2" cx="39.5" cy="19.5" r="2.2"/>'],
]
const thumbSvg = (dots: string) => `<svg viewBox="0 0 56 34" aria-hidden="true"><rect class="frame" x="1" y="1" width="54" height="32" rx="5"/><rect class="scr" x="5.5" y="4" width="45" height="26" rx="2"/><path class="tick" d="M3.2 13v8"/><circle class="pad" cx="13" cy="21" r="5.6"/><circle class="knob" cx="13" cy="21" r="2"/>${dots}</svg>`

// 键位分组：没列到的新动作落进「动作」组，不会凭空消失。
const KEY_SETS: [string, string, Action[]][] = [
  ['move', '移动', ['forward', 'back', 'left', 'right', 'run', 'jump', 'crouch']],
  ['act', '动作', ['interact', 'punch', 'rescue', 'emote', 'useItem', 'unstuck', 'taxi']],
  ['ui', '界面', ['view', 'settings', 'stats']],
  ['duty', '执勤', ['dutyWhistle', 'dutyFlag', 'dutyTicket']],
]

let mask: HTMLDivElement | undefined
let capturing: Action | undefined

const ico = (name: string) => `<i class="ui-ico set-ico" data-ico="${name}" aria-hidden="true"></i>`
const head = (icon: string, title: string, extra = '') => `<h3>${ico(icon)}<span class="set-title">${title}</span>${extra}</h3>`
const what = (label: string, hint: string, hintAttr = '') => `<span class="set-what"><b>${label}</b><small${hintAttr}>${hint}</small></span>`
// 开关：原生 checkbox 叠在拨钮上（透明、铺满），.click() / .checked / change 照旧。
const toggle = (attr: string) => `<span class="set-switch"><input type="checkbox" role="switch" ${attr}><span class="set-track" aria-hidden="true"></span></span>`

function keyName(action: Action, label: string) {
  const short = label.replace(/（.*$/, '').trim()
  return action.startsWith('duty') ? short.replace(/^执勤/, '') : short
}

function keyRows() {
  const listed = new Set(KEY_SETS.flatMap(([, , ids]) => ids))
  const extra = ACTIONS.filter(action => !listed.has(action.id)).map(action => action.id)
  return KEY_SETS.map(([id, title, ids]) => {
    const items = (id === 'act' ? [...ids, ...extra] : ids)
      .map(actionId => ACTIONS.find(action => action.id === actionId))
      .filter((action): action is (typeof ACTIONS)[number] => Boolean(action))
    if (!items.length) return ''
    return `<section class="set-kgroup" data-group="${id}"><h4>${title}</h4><ul>${items.map(action => `<li${action.id === 'stats' ? ' data-dev-only' : ''}>
      <span class="set-kname" title="${action.hint ?? action.label}">${keyName(action.id, action.label)}</span>
      <button type="button" class="set-key" data-action="${action.id}"></button>
    </li>`).join('')}</ul></section>`
  }).join('')
}

import {geoActive,geoAvailable,geoBlockedReason,geoStatus,geoUI,requestGeo} from '../geolocation'

// 滑条已走过的一段：TS 写 --range-p，CSS 用它画青线
function fill(input: HTMLInputElement) {
  const min = Number(input.min) || 0, max = Number(input.max) || 1
  const p = max > min ? ((Number(input.value) - min) / (max - min)) * 100 : 0
  input.style.setProperty('--range-p', `${Math.max(0, Math.min(100, p)).toFixed(1)}%`)
}

function build() {
  mask = document.createElement('div')
  mask.className = 'about-mask'
  mask.hidden = true
  mask.innerHTML = `<div class="about-panel settings" role="dialog" aria-modal="true" aria-labelledby="settings-title" tabindex="-1">
    <header><h2 id="settings-title">设置</h2><button type="button" class="about-close" aria-label="关闭">关闭</button></header>
    <div class="set-body"><div class="set-cols">
      <section class="set-block">${head('geo', '我的位置')}
        <div class="set-seg"><button type="button" data-geo-once>${ico('here')}<span>定位到我</span></button><button type="button" data-geo-follow aria-pressed="false">${ico('follow')}<span data-geo-follow-label>跟随定位</span></button></div>
        <p class="set-note" role="status" data-geo-status></p>
        <p class="set-note">仅个人 / 预览可用，联机时自动关闭；开启后先传送到当前位置，再随你移动。经纬度只在本机用。</p>
      </section>
      <section class="set-block">${head('sound', '声音')}
        <label class="set-row set-row--range">${what('总音量', '骑车、鸣笛与环境声')}<span class="set-val" data-volume-out></span><input class="set-range" data-volume type="range" min="0" max="1" step="0.01"></label>
        <label class="set-row">${what('静音', '关掉全部游戏音效')}${toggle('data-mute')}</label>
        <label class="set-row">${what('环境声', '街道、江水、山鸟、雨声与脚步')}${toggle('data-ambient')}</label>
        <label class="set-row set-row--range" data-ambient-vol-row>${what('环境音量', '随总音量与静音联动')}<span class="set-val" data-ambient-volume-out></span><input class="set-range" data-ambient-volume type="range" min="0" max="1" step="0.01"></label>
      </section>
      <section class="set-block" data-dev-only>${head('gauge', '读数显示')}
        ${STAT_ROWS.map(([id, label, hint]) => `<label class="set-row">${what(label, hint)}${toggle(`data-stat="${id}"`)}</label>`).join('')}
      </section>
      <section class="set-block">${head('emote', '动作')}
        <label class="set-row">${what('表情动作', '', ' data-emote-hint')}${toggle('data-emotes')}</label>
      </section>
      <section class="set-block">${head('screen', '画面')}
        <label class="set-row">${what('进入时自动全屏', '手机、平板进城时切横屏')}${toggle('data-fullscreen')}</label>
        <div class="set-row">${what('视野与画质', '卡顿或发烫时调低')}<button type="button" class="set-open" data-render-range>${ico('vista')}<span>调整</span></button></div>
      </section>
      <section class="set-block">${head('view', '视角')}
        <div class="set-seg" role="group" aria-label="视角">
          <button type="button" data-view="third">${ico('third')}<span>第三人称</span></button>
          <button type="button" data-view="first">${ico('first')}<span>第一人称</span></button>
        </div>
        <p class="set-note">只在步行时生效</p>
      </section>
      <section class="set-block set-block--watermark">${head('seal', '拍照水印', `<button type="button" class="set-redo" data-watermark-reset>${ico('reset')}<span>恢复默认</span></button>`)}
        <label class="set-row">${what('给照片加水印', '按下快门时写入成片')}${toggle('data-watermark-on')}</label>
        <div class="set-row"><span class="set-what"><b>样式</b><small>底图横条 / 直接叠加在照片上</small></span>
          <div class="set-seg set-seg--wm" role="group" aria-label="水印样式">
            <button type="button" data-wm-style="bar">底图横条</button><button type="button" data-wm-style="over">叠加照片</button>
          </div></div>
        <div class="set-row wm-bar-only"><span class="set-what"><b>底图颜色</b><small>纯色横条</small></span>
          <div class="set-wm-colors" role="group" aria-label="底图颜色">${WATERMARK_COLORS.map(([color, name]) => `<button type="button" data-wm-color="${color}" title="${name}" aria-label="${name}" style="--wm-color:${color}"></button>`).join('')}</div></div>
        <div class="set-row wm-bar-only"><span class="set-what"><b>位置</b><small>底图里 logo 的对齐</small></span>
          <div class="set-seg set-seg--wm" role="group" aria-label="水印位置">
            <button type="button" data-wm-align="center">居中</button><button type="button" data-wm-align="left">居左</button>
          </div></div>
        <div class="set-row wm-bar-only wm-info-row"><span class="set-what"><b>右侧信息</b><small>居左时显示在右边</small></span>
          <div class="set-seg set-seg--wm" role="group" aria-label="右侧信息">
            ${([['none', '无'], ['ground', '当前地面'], ['date', '今天日期'], ['hour', '拍摄时段'], ['filter', '拍摄滤镜']] as [WatermarkInfo, string][]).map(([value, name]) => `<button type="button" data-wm-info="${value}">${name}</button>`).join('')}
          </div></div>
        <div class="set-row wm-over-only"><span class="set-what"><b>叠加位置</b><small>无底图时 logo 落点</small></span>
          <div class="set-seg set-seg--wm" role="group" aria-label="叠加位置">
            <button type="button" data-wm-over="bottom">中下</button><button type="button" data-wm-over="left">左侧</button>
          </div></div>
        <label class="set-row">${what('显示 logo 与项目名', '关掉则只留底图/信息')}${toggle('data-wm-brand')}</label>
      </section>
      <section class="set-block set-block--real">${head('vista', '真实世界', `<button type="button" class="set-redo" data-real-reset>${ico('reset')}<span>恢复默认</span></button>`)}
        <label class="set-row">${what('桂林真实时间', '时辰跟随桂林当前钟点')}${toggle('data-real-time')}</label>
        <label class="set-row">${what('实时天气', '晴/雾/雨跟随中国气象局实况')}${toggle('data-real-weather')}</label>
        <label class="set-row">${what('3D 立体云', '体积感云团替代平面假云')}${toggle('data-real-clouds')}</label>
        <p class="set-note">仅在个人预览生效，联机时自动交回全服统一时间。天气数据由服务端聚合小米天气与中国气象局</p>
      </section>
      <section class="set-block set-block--thumb">${head('pad', '手机按键', `<span class="set-tag" data-touch-tag hidden>仅触屏</span><button type="button" class="set-redo" data-thumb-reset>${ico('reset')}<span>恢复默认</span></button>`)}
        <div class="set-seg set-seg--thumb" role="group" aria-label="按键布局">${THUMB_PRESETS.map(([id, label, dots]) => `<button type="button" data-thumb="${id}">${thumbSvg(dots)}<span>${label}</span></button>`).join('')}</div>
        <label class="set-row set-row--range">${what('按钮大小', '窄屏自动收小')}<output class="set-val" data-thumb-scale-out></output><input class="set-range" type="range" data-thumb-scale min="${THUMB_SCALE_MIN}" max="${THUMB_SCALE_MAX}" step="0.05"></label>
        <label class="set-row">${what('左手模式', '摇杆换到右手边')}${toggle('data-thumb-mirror')}</label>
      </section>
      <section class="set-block set-block--keys">${head('keys', '键位', `<button type="button" class="set-reset set-redo">${ico('reset')}<span>恢复默认</span></button>`)}
        <div class="set-keys">${keyRows()}</div>
        <p class="set-warn" role="alert" hidden></p>
        <p class="set-clash" role="status" hidden></p>
        <p class="set-note">点键帽再按新键，Esc 取消 · 青框为已改</p>
      </section>
    </div></div>
  </div>`
  const fullscreen = mask.querySelector<HTMLInputElement>('[data-fullscreen]')!
  const once=mask.querySelector<HTMLButtonElement>('[data-geo-once]')!, follow=mask.querySelector<HTMLButtonElement>('[data-geo-follow]')!
  const followLabel=follow.querySelector<HTMLElement>('[data-geo-follow-label]')!
  const status=mask.querySelector<HTMLElement>('[data-geo-status]')!
  function paintGeo(){
    const available=geoAvailable()
    status.textContent=available?geoStatus:geoBlockedReason
    status.hidden=!available&&!geoStatus
    once.disabled=!available||geoActive;follow.disabled=!available
    followLabel.textContent=geoActive?'停止定位':'跟随定位';follow.classList.toggle('on',geoActive)
    follow.setAttribute('aria-pressed',String(geoActive))
  }
  once.onclick=()=>requestGeo(false);follow.onclick=()=>requestGeo(true);geoUI.addEventListener('change',paintGeo)
  window.addEventListener('glol:mp-pref',paintGeo);window.addEventListener('glol:mp-status',paintGeo);paintGeo()
  fullscreen.onchange = () => setPrefs(value => ({...value, autoFullscreen: fullscreen.checked}))
  const emotes=mask.querySelector<HTMLInputElement>('[data-emotes]')!
  const volume=mask.querySelector<HTMLInputElement>('[data-volume]')!,mute=mask.querySelector<HTMLInputElement>('[data-mute]')!
  const volumeOut=mask.querySelector<HTMLElement>('[data-volume-out]')!,showVolume=()=>{volumeOut.textContent=`${Math.round(volume.valueAsNumber*100)}%`;fill(volume)}
  const ambientToggle=mask.querySelector<HTMLInputElement>('[data-ambient]')!
  const ambientVol=mask.querySelector<HTMLInputElement>('[data-ambient-volume]')!
  const ambientVolOut=mask.querySelector<HTMLElement>('[data-ambient-volume-out]')!
  const ambientVolRow=mask.querySelector<HTMLElement>('[data-ambient-vol-row]')!
  const paintSound=()=>{
    volume.value=String(masterVolume());showVolume()
    const muted=rideSoundMuted()
    mute.checked=muted
    const ambOn=ambientEnabled()
    ambientToggle.checked=ambOn
    ambientVol.value=String(ambientVolume())
    ambientVolOut.textContent=`${Math.round(ambientVol.valueAsNumber*100)}%`
    fill(ambientVol)
    ambientVolRow.classList.toggle('is-dim',muted||!ambOn)
  }
  paintSound()
  volume.oninput=()=>{setMasterVolume(volume.valueAsNumber);showVolume()}
  mute.onchange=()=>{setRideSoundMuted(mute.checked);paintSound()}
  ambientToggle.onchange=()=>{setAmbientEnabled(ambientToggle.checked);paintSound()}
  ambientVol.oninput=()=>{setAmbientVolume(ambientVol.valueAsNumber);paintSound()}
  window.addEventListener(RIDE_SOUND_EVENT,paintSound)
  window.addEventListener(VOLUME_EVENT,paintSound)
  window.addEventListener(AMBIENT_PREF_EVENT,paintSound)
  onPrefs(paintSound)
  emotes.checked=localStorage.getItem('glol.emotes')!=='0'
  emotes.onchange=()=>localStorage.setItem('glol.emotes',emotes.checked?'1':'0')
  const close = () => {
    capturing = undefined
    mask!.hidden = true
  }
  mask.querySelector('.about-close')!.addEventListener('click', close)
  mask.addEventListener('click', event => {
    if (event.target === mask) close()
  })
  window.addEventListener('keydown', event => {
    if (event.code === 'Escape' && !mask!.hidden) close()
  })
  // 视野与画质面板（render-range.ts）不再常驻 HUD（IDOK-468），从这里打开：先收起设置，免得面板压在遮罩下面。
  mask.querySelector<HTMLButtonElement>('[data-render-range]')!.addEventListener('click', () => {
    close()
    window.dispatchEvent(new Event('glol:open-render-range'))
  })
  for (const input of Array.from(mask.querySelectorAll<HTMLInputElement>('[data-stat]'))) {
    input.addEventListener('change', () => {
      const id = input.dataset.stat as keyof StatsPrefs
      setPrefs(value => ({...value, stats: {...value.stats, [id]: input.checked}}))
    })
  }
  for (const button of Array.from(mask.querySelectorAll<HTMLButtonElement>('[data-view]'))) {
    button.addEventListener('click', () => setViewMode(button.dataset.view === 'first' ? 'first' : 'third'))
  }
  const setThumb = (patch: Partial<ReturnType<typeof prefs>['thumb']>) =>
    setPrefs(value => ({...value, thumb: {...value.thumb, ...patch}}))
  for (const button of Array.from(mask.querySelectorAll<HTMLButtonElement>('[data-thumb]'))) {
    button.addEventListener('click', () => setThumb({layout: button.dataset.thumb as ThumbLayout}))
  }
  const scale = mask.querySelector<HTMLInputElement>('[data-thumb-scale]')!
  scale.addEventListener('input', () => {
    fill(scale)
    setThumb({scale: Math.round(Number(scale.value) * 100) / 100})
  })
  const mirror = mask.querySelector<HTMLInputElement>('[data-thumb-mirror]')!
  mirror.addEventListener('change', () => setThumb({mirror: mirror.checked}))
  mask.querySelector('[data-thumb-reset]')!.addEventListener('click', () => setThumb({...DEFAULT_PREFS.thumb}))

  // IDOK-水印：配置按走势分派，重绘统一在 paintWatermark() 里。
  const setWatermark = (patch: Partial<ReturnType<typeof prefs>['watermark']>) =>
    setPrefs(value => ({...value, watermark: {...value.watermark, ...patch}}))
  mask.querySelector<HTMLInputElement>('[data-watermark-on]')!.addEventListener('change', event => setWatermark({enabled: (event.target as HTMLInputElement).checked}))
  mask.querySelector<HTMLInputElement>('[data-wm-brand]')!.addEventListener('change', event => setWatermark({showBrand: (event.target as HTMLInputElement).checked}))
  for (const button of Array.from(mask.querySelectorAll<HTMLButtonElement>('[data-wm-style]'))) {
    button.addEventListener('click', () => setWatermark({style: button.dataset.wmStyle as WatermarkStyle}))
  }
  for (const button of Array.from(mask.querySelectorAll<HTMLButtonElement>('[data-wm-color]'))) {
    button.addEventListener('click', () => setWatermark({color: button.dataset.wmColor!}))
  }
  for (const button of Array.from(mask.querySelectorAll<HTMLButtonElement>('[data-wm-align]'))) {
    button.addEventListener('click', () => setWatermark({align: button.dataset.wmAlign as WatermarkAlign}))
  }
  for (const button of Array.from(mask.querySelectorAll<HTMLButtonElement>('[data-wm-info]'))) {
    button.addEventListener('click', () => setWatermark({info: button.dataset.wmInfo as WatermarkInfo}))
  }
  for (const button of Array.from(mask.querySelectorAll<HTMLButtonElement>('[data-wm-over]'))) {
    button.addEventListener('click', () => setWatermark({overPlace: button.dataset.wmOver as WatermarkOverPlace}))
  }
  mask.querySelector('[data-watermark-reset]')!.addEventListener('click', () => setWatermark({...DEFAULT_PREFS.watermark}))
  onPrefs(() => paintWatermark())

  // IDOK-真实世界：桂林时间 / 实时天气 / 3D 云。
  const setReal = (patch: Partial<ReturnType<typeof prefs>['realWorld']>) =>
    setPrefs(value => ({...value, realWorld: {...value.realWorld, ...patch}}))
  mask.querySelector<HTMLInputElement>('[data-real-time]')!.addEventListener('change', event => setReal({realTime: (event.target as HTMLInputElement).checked}))
  mask.querySelector<HTMLInputElement>('[data-real-weather]')!.addEventListener('change', event => setReal({realWeather: (event.target as HTMLInputElement).checked}))
  mask.querySelector<HTMLInputElement>('[data-real-clouds]')!.addEventListener('change', event => setReal({clouds3d: (event.target as HTMLInputElement).checked}))
  mask.querySelector('[data-real-reset]')!.addEventListener('click', () => setReal({...DEFAULT_PREFS.realWorld}))
  onPrefs(() => paintReal())

  onPrefs(() => paintThumb())
  onViewMode(() => paint())
  mask.querySelector('.set-block--keys .set-reset')!.addEventListener('click', () => {
    capturing = undefined
    mask!.querySelector<HTMLElement>('.set-warn')!.hidden = true
    resetBindings()
    paintKeys()
  })
  for (const button of Array.from(mask.querySelectorAll<HTMLButtonElement>('.set-key'))) {
    button.addEventListener('click', () => {
      capturing = button.dataset.action as Action
      paintKeys()
    })
  }
  // 抓键：capture 阶段拿下来并 stopPropagation，行走层的 window 监听收不到这一下。
  window.addEventListener(
    'keydown',
    event => {
      if (!capturing) return
      event.preventDefault()
      event.stopPropagation()
      const note = mask!.querySelector<HTMLElement>('.set-warn')!
      if (event.code === 'Escape') {
        capturing = undefined
        note.hidden = true
        paintKeys()
        return
      }
      // 救援 / 表情 / 执勤三键可以绑回自己的默认键（规则在 keymap.reservedFor 里）
      const taken = reservedFor(event.code, capturing)
      if (taken) {
        // 保持抓键状态，提示换一个。
        note.textContent = `${keyLabel(event.code)} 已用于「${taken}」，换一个键`
        note.hidden = false
        return
      }
      note.hidden = true
      setBinding(capturing, event.code)
      capturing = undefined
      paintKeys()
    },
    {capture: true},
  )
  document.body.append(mask)
  paint()
}

function paint() {
  if (!mask) return
  const current = prefs()
  const touch = touchUi()
  mask.querySelector<HTMLInputElement>('[data-fullscreen]')!.checked = current.autoFullscreen
  for (const input of Array.from(mask.querySelectorAll<HTMLInputElement>('[data-stat]'))) {
    input.checked = current.stats[input.dataset.stat as keyof StatsPrefs]
  }
  // 触屏没有 G 键：提示跟着当前输入方式走
  const emoteKey = bindingLabel('emote').split(' / ')[0]
  mask.querySelector<HTMLElement>('[data-emote-hint]')!.textContent =
    `${touch || !emoteKey ? '点「表情」' : `长按 ${emoteKey} `}开动作盘；关掉后也看不到别人的表情`
  mask.querySelector<HTMLElement>('[data-touch-tag]')!.hidden = touch
  const activeView = effectiveViewMode()
  for (const button of Array.from(mask.querySelectorAll<HTMLButtonElement>('[data-view]'))) {
    const on = button.dataset.view === activeView
    button.classList.toggle('on', on)
    button.setAttribute('aria-pressed', String(on))
  }
  paintThumb()
  paintWatermark()
  paintReal()
  paintKeys()
  const ambToggle = mask.querySelector<HTMLInputElement>('[data-ambient]')
  const ambVol = mask.querySelector<HTMLInputElement>('[data-ambient-volume]')
  const ambVolOut = mask.querySelector<HTMLElement>('[data-ambient-volume-out]')
  const ambRow = mask.querySelector<HTMLElement>('[data-ambient-vol-row]')
  if (ambToggle && ambVol && ambVolOut && ambRow) {
    const on = current.ambient.enabled
    ambToggle.checked = on
    ambVol.value = String(current.ambient.volume)
    ambVolOut.textContent = `${Math.round(current.ambient.volume * 100)}%`
    fill(ambVol)
    ambRow.classList.toggle('is-dim', rideSoundMuted() || !on)
  }
}

function paintReal() {
  if (!mask) return
  const rw = prefs().realWorld
  mask.querySelector<HTMLInputElement>('[data-real-time]')!.checked = rw.realTime
  mask.querySelector<HTMLInputElement>('[data-real-weather]')!.checked = rw.realWeather
  mask.querySelector<HTMLInputElement>('[data-real-clouds]')!.checked = rw.clouds3d
}

function paintWatermark() {
  if (!mask) return
  const wm = prefs().watermark
  mask.querySelector<HTMLInputElement>('[data-watermark-on]')!.checked = wm.enabled
  mask.querySelector<HTMLInputElement>('[data-wm-brand]')!.checked = wm.showBrand
  const block = mask.querySelector<HTMLElement>('.set-block--watermark')!
  block.dataset.style = wm.style
  block.dataset.align = wm.align
  for (const button of Array.from(block.querySelectorAll<HTMLButtonElement>('[data-wm-style]'))) {
    const on = button.dataset.wmStyle === wm.style
    button.classList.toggle('on', on)
    button.setAttribute('aria-pressed', String(on))
  }
  for (const button of Array.from(block.querySelectorAll<HTMLButtonElement>('[data-wm-color]'))) {
    const on = button.dataset.wmColor === wm.color
    button.classList.toggle('on', on)
    button.setAttribute('aria-pressed', String(on))
  }
  for (const button of Array.from(block.querySelectorAll<HTMLButtonElement>('[data-wm-align]'))) {
    const on = button.dataset.wmAlign === wm.align
    button.classList.toggle('on', on)
    button.setAttribute('aria-pressed', String(on))
  }
  for (const button of Array.from(block.querySelectorAll<HTMLButtonElement>('[data-wm-info]'))) {
    const on = button.dataset.wmInfo === wm.info
    button.classList.toggle('on', on)
    button.setAttribute('aria-pressed', String(on))
  }
  for (const button of Array.from(block.querySelectorAll<HTMLButtonElement>('[data-wm-over]'))) {
    const on = button.dataset.wmOver === wm.overPlace
    button.classList.toggle('on', on)
    button.setAttribute('aria-pressed', String(on))
  }
}

function paintThumb() {
  if (!mask) return
  const thumb = prefs().thumb
  for (const button of Array.from(mask.querySelectorAll<HTMLButtonElement>('[data-thumb]'))) {
    const on = button.dataset.thumb === thumb.layout
    button.classList.toggle('on', on)
    button.setAttribute('aria-pressed', String(on))
  }
  const scale = mask.querySelector<HTMLInputElement>('[data-thumb-scale]')!
  scale.value = String(thumb.scale)
  fill(scale)
  mask.querySelector<HTMLOutputElement>('[data-thumb-scale-out]')!.textContent = `${Math.round(thumb.scale * 100)}%`
  mask.querySelector<HTMLInputElement>('[data-thumb-mirror]')!.checked = thumb.mirror
}

function paintKeys() {
  if (!mask) return
  // 同一场景（普通 / 执勤）里一个键落在两个动作上：两颗键帽都描赭黄，底下一句话说清楚
  const clashCode = new Map<Action, string>()
  const clashLines: string[] = []
  for (const {code, actions} of [...findScopeKeyConflicts('common'), ...findScopeKeyConflicts('duty')]) {
    for (const action of actions) clashCode.set(action, code)
    const names = actions.map(id => ACTIONS.find(action => action.id === id)).map(action => action ? `「${keyName(action.id, action.label)}」` : '')
    clashLines.push(`${keyLabel(code)} 同时用于${names.join('')}`)
  }
  for (const button of Array.from(mask.querySelectorAll<HTMLButtonElement>('.set-key'))) {
    const action = button.dataset.action as Action
    const waiting = capturing === action
    const custom = isCustom(action) && !waiting
    const clash = !waiting && clashCode.has(action)
    const label = bindingLabel(action)
    button.textContent = waiting ? '按新键…' : label
    button.classList.toggle('waiting', waiting)
    button.classList.toggle('custom', custom)
    button.classList.toggle('clash', clash)
    const name = button.parentElement?.querySelector('.set-kname')?.textContent ?? action
    button.setAttribute('aria-label', waiting ? `${name}：按新键，Esc 取消` : `${name}：${label || '未绑定'}${custom ? '（已改）' : ''}${clash ? '（撞键）' : ''}`)
  }
  const clashNote = mask.querySelector<HTMLElement>('.set-clash')!
  clashNote.textContent = clashLines.length ? `${clashLines.join('；')}，按下时只算一个` : ''
  clashNote.hidden = !clashLines.length
}

export function openSettings() {
  if (!mask) build()
  paint()
  mask!.hidden = false
  // 焦点落在面板本身（不点亮 × 的焦点环）；Tab 从面板里第一个控件开始
  const panel = mask!.querySelector<HTMLElement>('.about-panel')!
  panel.tabIndex = -1
  panel.focus({preventScroll: true})
}

export function closeSettings() {
  if (mask) mask.hidden = true
}

function button(text: string, label: string, className: string) {
  const element = document.createElement('button')
  element.type = 'button'
  element.className = className
  element.textContent = text
  element.setAttribute('aria-label', label)
  element.title = label
  return element
}

/** 册页键帽（IDOK-542）：aria-keyshortcuts 跟着当前键位走（改键后也对），play.css 的 ::after 读它画宣纸键帽；
 *  名称与提示里的「（N）」一起改。不加子节点、不动 textContent。 */
function syncShortcut(entry: HTMLButtonElement, action: Action, name: string) {
  const code = binding(action)[0]
  const key = code ? keyLabel(code) : ''
  if (key) entry.setAttribute('aria-keyshortcuts', key)
  else entry.removeAttribute('aria-keyshortcuts')
  const label = key ? `${name}（${key}）` : name
  entry.setAttribute('aria-label', label)
  entry.title = label
}

/** 右上角 dock 里的「设置」入口。 */
export function mountSettingsEntry(host: HTMLElement) {
  if (host.querySelector('.dock-settings')) return
  const entry = button('设置', '设置（N）', 'dock-settings')
  entry.addEventListener('click', () => openSettings())
  const keys = () => syncShortcut(entry, 'settings', '设置')
  onPrefs(keys)
  keys()
  host.append(entry)
}

/** 右上角 dock 里的「第一/第三人称」切换。 */
export function mountViewEntry(host: HTMLElement) {
  const existing = host.querySelector<HTMLButtonElement>('.dock-view')
  if (existing) return existing
  const entry = button(viewModeLabel(), '切换第一/第三人称（T）', 'dock-view')
  const sync = () => {
    entry.textContent = viewModeLabel()
    entry.dataset.view = effectiveViewMode()
    syncShortcut(entry, 'view', '切换第一/第三人称')
  }
  entry.addEventListener('click', () => {
    setViewMode(isFirstPerson() ? 'third' : 'first')
    sync()
  })
  onPrefs(sync)
  onViewMode(sync)
  sync()
  host.append(entry)
  return entry
}
