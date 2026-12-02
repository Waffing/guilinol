import * as THREE from 'three'
import type {Host} from './host'
import {label, type Weather} from '../look/time'
import {camera, focalLabel, focalToFov, isoLabel, sensorArea, shutterLabel, videoPreset, type BodyId, type CameraBody} from '../gear/cameras'
import {download, encode, extensionFor, grade, stamp, type ShotSettings} from '../gear/capture'
import {canRecord, recordingProblem, saveRecording, startRecording, type Recording} from '../gear/video'
import {watermarkCanvas, type WatermarkContext} from '../gear/watermark'
import {mediaSidecar, photoCameraParams, writeJpegExif} from '../gear/exif'
import {onPrefs, prefs, setPrefs} from '../ui/prefs'
import {openRack} from '../ui/gear-rack'
import {openSettings} from '../ui/settings'
import {refreshCamera, setCameraShown} from '../gear/hand'
import {touchUi} from '../ui/input-mode'
import {poseView} from './photo-pose'

// 拍照模式（IDOK-182 起接了相机装备，IDOK-211 又把专业参数收掉了）：
//   机身只决定取景广角、画质基线和手上拿的那台；UI 回到「时辰 / 滤镜 / 天气 / 人物 / 落款」，
//   按快门就出片，另外保留一颗录像键，固定录 MP4。
// IDOK-226：「动作」键打开走路层同一只表情轮盘摆姿势；快门/录像期间键和轮盘收起，动作照常播。
const filters: [string, string][] = [
  ['原片', 'none'],
  ['青绿', 'saturate(1.18) hue-rotate(-8deg) contrast(1.04)'],
  ['胶片', 'sepia(.2) contrast(1.08) saturate(.88) brightness(1.03)'],
  ['暮金', 'sepia(.32) saturate(1.3) hue-rotate(-12deg) brightness(1.02)'],
  ['水墨', 'grayscale(1) sepia(.12) contrast(1.18) brightness(1.06)'],
]
const skies: [string, Weather][] = [['晴', 'clear'], ['雾', 'mist'], ['雨', 'rain']]

type ToggleKey = 'figure' | 'sign'

interface ShotState {
  filter: number
  body: BodyId
  toggle: Record<ToggleKey, boolean>
}

export function photoMode(host: Host, place: () => string, onCapture?: () => void) {
  const bar = document.createElement('section')
  bar.className = 'photo-bar'
  bar.hidden = true
  const exit = document.createElement('button')
  exit.className = 'photo-exit'
  exit.setAttribute('aria-label', '退出拍照')
  exit.textContent = '×'
  exit.hidden = true
  bar.innerHTML = `<div class="photo-row"><label class="photo-hour"><span></span><input type="range" min="0" max="23.9" step=".1" aria-label="时辰"></label>
      <span class="chips" data-group="sky">${skies.map(([t, v]) => `<button data-v="${v}">${t}</button>`).join('')}</span></div>
    <div class="photo-row"><span class="chips" data-group="filter">${filters.map(([t], i) => `<button data-v="${i}">${t}</button>`).join('')}</span>
      <span class="chips" data-group="opts"><button data-v="figure">人物</button><button data-v="pose">动作</button><button data-v="sign">落款</button><button data-v="rack">换机</button></span></div>
    <div class="photo-row photo-wm-row"><span class="chips" data-group="mark"><button data-v="watermark">水印</button></span><button type="button" class="photo-wm-set" aria-label="水印设置">设置</button></div>
    <div class="photo-actions"><button class="photo-rec" aria-label="录像"><i></i></button><button class="photo-shutter" aria-label="按快门"><i></i></button></div>`

  const flash = document.createElement('div')
  flash.className = 'photo-flash'
  const shot = document.createElement('figure')
  shot.className = 'photo-shot'
  shot.hidden = true
  const recBadge = document.createElement('div')
  recBadge.className = 'cg-rec'
  recBadge.hidden = true
  recBadge.innerHTML = '<i></i><span>00:00</span>'
  document.body.append(bar, exit, flash, shot, recBadge)

  const hour = bar.querySelector<HTMLInputElement>('input')!
  const poseButton = bar.querySelector<HTMLButtonElement>('[data-v="pose"]')!
  const hourText = bar.querySelector<HTMLElement>('.photo-hour span')!
  const recText = recBadge.querySelector('span')!

  const state: ShotState = {
    filter: 0,
    body: prefs().gear.equipped,
    toggle: {figure: true, sign: true},
  }

  let active = false
  let saved = {fov: 55, flowing: true, world: true}
  let recording: Recording | null = null
  // 连按快门会叠多次出片：计数到全部出完才恢复「动作」键。
  let shots = 0
  let poseFocus = false
  let shotUrl = ''
  let sidecarUrl = ''

  // IDOK-水印：logo 预加载（同源 public 资源，不会污染 canvas）；地面信息从行走探针取。
  const wmLogo = new Image()
  wmLogo.src = '/brand/emblem-clear.webp'
  const groundNow = (): string | null => {
    const probe = host.walker()?.probe?.()
    if (!probe) return null
    const y = probe.surfaceY ?? probe.renderY ?? probe.foot
    return typeof y === 'number' && Number.isFinite(y) ? `${y.toFixed(1)}m` : null
  }

  const body = (): CameraBody => camera(state.body)
  const focalValue = () => body().focal.min
  const fovNow = () => Math.min(110, Math.max(4, focalToFov(focalValue())))

  // 不暴露参数，但曝光仍然跟着时辰/天气走一档，夜里不至于全黑。
  function autoExposure() {
    const b = body()
    const hourNow = host.clock.hour
    const night = hourNow < 6.4 || hourNow > 18.6
    const dim = host.clock.weather !== 'clear'
    const isoFloor = night ? (dim ? 6400 : 3200) : dim ? 400 : b.iso[Math.min(1, b.iso.length - 1)]
    const iso = b.iso[Math.max(0, b.iso.findIndex(value => value >= isoFloor))]
    const shutterFloor = night ? 1 / 30 : dim ? 1 / 60 : 1 / 125
    // 快门表从快到慢排列：取最接近目标的一档（findIndex(≤) 会永远拿到 1/8000）
    const shutter = b.shutter.reduce((best, value) => (Math.abs(Math.log2(value / shutterFloor)) < Math.abs(Math.log2(best / shutterFloor)) ? value : best), b.shutter[0])
    return {iso, shutter, wb: night ? Math.max(b.wb.min, 4200) : Math.round((b.wb.min + b.wb.max) / 200) * 100}
  }

  function settings(): ShotSettings {
    const auto = autoExposure()
    const b = body()
    return {
      exposure: 0,
      // 自动曝光只挑 ISO/快门，测光基准差按 0 档算（成片亮度 = 2^exposure = 1，即「正常曝光」）
      meter: 0,
      iso: auto.iso,
      baseIso: b.baseIso,
      sensor: sensorArea(b),
      aperture: b.aperture.length ? b.aperture[Math.floor(b.aperture.length / 2)] : null,
      shutter: auto.shutter,
      wb: auto.wb,
      zoom: 1,
      macro: false,
      grid: 'none',
      format: b.formats[0],
      raw: false,
      level: false,
    }
  }

  function resetForBody(next: BodyId) {
    state.body = camera(next).id
  }

  // ---- 取景预览 ---------------------------------------------------------------------
  function previewFilter(): string {
    const look = filters[state.filter][1]
    const parts: string[] = []
    if (look !== 'none') parts.push(look)
    // 夜景/雾雨按自动挡的 EV 提示一下，让预览别和成片差太远。
    const ev = -Math.log2(autoExposure().iso / body().baseIso) * 0.35
    if (Math.abs(ev) > 0.05) parts.push(`brightness(${Math.pow(2, ev).toFixed(3)})`)
    return parts.join(' ')
  }

  function applyView() {
    host.camera.fov = fovNow()
    host.camera.updateProjectionMatrix()
    host.renderer.domElement.style.filter = previewFilter()
  }

  // ---- 快门 -------------------------------------------------------------------------
  function signature(g: CanvasRenderingContext2D, w: number, h: number) {
    const unit = Math.max(w, h) / 1600, x = 34 * unit, y = h - 34 * unit, s = 38 * unit
    g.save()
    g.shadowColor = 'rgba(0,0,0,.35)'
    g.shadowBlur = 8 * unit
    g.fillStyle = '#a9503c'
    g.beginPath()
    g.roundRect(x, y - s, s, s, 5 * unit)
    g.fill()
    g.shadowBlur = 0
    g.strokeStyle = 'rgba(244,239,226,.9)'
    g.lineWidth = 1.6 * unit
    g.beginPath()
    g.roundRect(x + 4 * unit, y - s + 4 * unit, s - 8 * unit, s - 8 * unit, 3 * unit)
    g.stroke()
    g.fillStyle = '#f4efe2'
    g.textAlign = 'center'
    g.textBaseline = 'middle'
    g.font = `600 ${22 * unit}px "Noto Serif SC","Source Han Serif SC","Songti SC",serif`
    g.fillText('桂', x + s / 2, y - s / 2 + unit)
    const where = place(), text = ['网上桂林', where, label(host.clock.hour)].filter(Boolean).join('  ·  ')
    g.textAlign = 'left'
    g.font = `${17 * unit}px "Noto Serif SC","Source Han Serif SC","Songti SC",serif`
    g.shadowColor = 'rgba(0,0,0,.5)'
    g.shadowBlur = 6 * unit
    g.fillText(text, x + s + 12 * unit, y - s / 2 + unit)
    g.restore()
  }

  // IDOK-239：成片右下角常驻一行小水印（与「落款」开关无关），注明测试画面并给出访问地址，
  // 照片被转发后别人也知道去哪玩；字小、半透明、贴角，不压主体。
  function watermark(g: CanvasRenderingContext2D, w: number, h: number) {
    const unit = Math.max(w, h) / 1600, pad = 22 * unit
    g.save()
    g.textAlign = 'right'
    g.textBaseline = 'alphabetic'
    g.shadowColor = 'rgba(0,0,0,.55)'
    g.shadowBlur = 4 * unit
    g.fillStyle = 'rgba(244,239,226,.82)'
    g.font = `600 ${14 * unit}px "Noto Serif SC","Source Han Serif SC","Songti SC",serif`
    g.fillText('glol.rcpd.cc', w - pad, h - pad)
    g.fillStyle = 'rgba(244,239,226,.62)'
    g.font = `${10.5 * unit}px "Noto Serif SC","Source Han Serif SC","Songti SC",serif`
    g.fillText('测试画面，不代表最终画质 · 浏览器访问', w - pad, h - pad - 18 * unit)
    g.restore()
  }

  const fileTitle = (extra = '') => {
    const where = (place() || '桂林').replace(/[\\/:*?"<>|]/g, '')
    return `网上桂林-${where}${extra}-${stamp()}`
  }

  async function capture() {
    shots++
    syncPose()
    try {
      await shoot()
    } finally {
      shots--
      syncPose()
    }
  }

  async function shoot() {
    const renderer = host.renderer
    const ratio = renderer.getPixelRatio()
    const long = Math.max(innerWidth, innerHeight)
    const hi = Math.min(4096 / long, Math.max(ratio, 2560 / long))
    renderer.setPixelRatio(hi)
    renderer.setSize(innerWidth, innerHeight, false)
    host.camera.fov = fovNow()
    host.camera.updateProjectionMatrix()
    host.draw()
    const raw = document.createElement('canvas')
    raw.width = renderer.domElement.width
    raw.height = renderer.domElement.height
    raw.getContext('2d')!.drawImage(renderer.domElement, 0, 0)
    renderer.setPixelRatio(ratio)
    renderer.setSize(innerWidth, innerHeight, false)
    applyView()
    host.draw()

    const settingsNow = settings()
    const picture = grade(raw, settingsNow, filters[state.filter][1] === 'none' ? '' : filters[state.filter][1])
    const context = picture.getContext('2d')!
    if (state.toggle.sign) signature(context, picture.width, picture.height)
    // IDOK-239：常驻小水印始终画（与「落款」开关无关）；IDOK-水印：新样式水印可关。
    watermark(context, picture.width, picture.height)
    const wmPrefs = prefs().watermark
    const wmCtx: WatermarkContext = {
      place: place(),
      hour: host.clock.hour,
      ground: groundNow(),
      filterName: filters[state.filter][0],
      body: body(),
      settings: settingsNow,
      logo: wmLogo,
    }
    // 横条接在照片下方（新画布），不盖住画面、落款和 IDOK-239 常驻水印。
    const finalPicture = watermarkCanvas(picture, wmPrefs, wmCtx)

    let blob = await encode(finalPicture, settingsNow.format)
    // IDOK-水印：所有媒体文件携带相机参数——JPEG 内嵌 EXIF，PNG/WebP 出 JSON 旁车。
    const params = photoCameraParams(body(), settingsNow, {width: finalPicture.width, height: finalPicture.height}, {
      place: place(),
      hour: host.clock.hour,
      weather: host.clock.weather,
      when: new Date().toISOString(),
    })
    if (settingsNow.format === 'jpeg') blob = await writeJpegExif(blob, params)
    const sidecar = mediaSidecar(params, {watermark: wmPrefs.enabled ? {style: wmPrefs.style, align: wmPrefs.align, info: wmPrefs.info} : null})
    flash.classList.remove('go')
    void flash.offsetWidth
    flash.classList.add('go')
    onCapture?.()

    const name = `${fileTitle()}.${extensionFor(settingsNow.format)}`
    const sidecarName = `${fileTitle()}.camera.json`
    const file = new File([blob], name, {type: blob.type})

    if (shotUrl) URL.revokeObjectURL(shotUrl)
    shotUrl = URL.createObjectURL(blob)
    const share = navigator.canShare?.({files: [file]}) && touchUi()
    if (sidecarUrl) URL.revokeObjectURL(sidecarUrl)
    sidecarUrl = URL.createObjectURL(sidecar)
    shot.innerHTML = `<img alt="刚拍的照片"><figcaption>
      <span class="shot-meta">${body().short} · ${focalLabel(focalValue())} · ${shutterLabel(settingsNow.shutter)} · ISO ${settingsNow.iso}</span>
      <a class="shot-save" download="${name}">保存</a><a class="shot-params" download="${sidecarName}" title="下载相机参数 JSON">参数</a>${share ? '<button type="button" class="shot-share">分享</button>' : ''}<button type="button" class="shot-close" aria-label="收起">×</button></figcaption>`
    shot.querySelector('img')!.src = shotUrl
    shot.querySelector<HTMLAnchorElement>('.shot-save')!.href = shotUrl
    shot.querySelector<HTMLAnchorElement>('.shot-params')!.href = sidecarUrl
    shot.querySelector<HTMLButtonElement>('figcaption button:not(.shot-close)')?.addEventListener('click', () => void navigator.share({files: [file], title: '网上桂林'}).catch(() => {}))
    shot.querySelector<HTMLButtonElement>('.shot-close')!.onclick = () => {
      shot.hidden = true
    }
    shot.hidden = false
    shot.classList.remove('in')
    void shot.offsetWidth
    shot.classList.add('in')
    Object.assign(window, {
      lastPhoto: {
        name,
        bytes: blob.size,
        width: picture.width,
        height: picture.height,
        body: body().id,
        raw: false,
        settings: settingsNow,
        camera: params,
        watermark: wmPrefs.enabled ? {style: wmPrefs.style, align: wmPrefs.align, info: wmPrefs.info, color: wmPrefs.color} : null,
        sidecar: sidecarName,
      },
    })
  }

  // ---- 录像（固定 MP4，档位用机身第一档） ---------------------------------------------
  async function toggleRecording() {
    if (recording) {
      const result = await recording.stop()
      recording = null
      syncPose()
      recBadge.hidden = true
      bar.classList.remove('rec')
      const name = saveRecording(result, '网上桂林')
      if (!name) {
        const problem = recordingProblem(result) ?? '录像保存失败'
        Object.assign(window, {lastClipProblem: problem})
        window.dispatchEvent(new CustomEvent('walk:toast', {
          detail: {text: problem, ms: 5200},
        }))
        return
      }
      // IDOK-水印：录像同样带相机参数（旁车 JSON，浏览器无法往 MP4/WebM 写 EXIF）。
      const clipParams = photoCameraParams(body(), settings(), {width: result.width, height: result.height}, {
        place: place(), hour: host.clock.hour, weather: host.clock.weather, when: new Date().toISOString(),
      })
      const clipSidecar = mediaSidecar(clipParams, {clip: {container: result.container, fps: result.fps, seconds: result.seconds, preset: result.preset}})
      const sidecarName = name.replace(/\.[^.]+$/, '') + '.camera.json'
      // 触屏上自动下载第二个文件会把人带离游戏（iOS 直接打开 JSON），只在桌面端连带下载。
      if (!touchUi()) download(clipSidecar, sidecarName)
      const fellBack = result.container === 'webm'
      window.dispatchEvent(new CustomEvent('walk:toast', {
        detail: {text: fellBack ? `已保存 ${name}（这台机器编不出 MP4，存成 WebM）` : `已保存录像 ${name}`, ms: fellBack ? 5200 : 3600},
      }))
      Object.assign(window, {
        lastClip: {
          name,
          mime: result.mime,
          container: result.container,
          preset: result.preset,
          width: result.width,
          height: result.height,
          fps: result.fps,
          seconds: result.seconds,
          bytes: result.blob.size,
          camera: clipParams,
          sidecar: sidecarName,
        },
      })
      return
    }
    const started = await startRecording(host.renderer.domElement, body(), videoPreset(body(), 0))
    if (!started) {
      window.dispatchEvent(new CustomEvent('walk:toast', {detail: {text: '这台设备不支持网页录像', ms: 3000}}))
      return
    }
    recording = started
    syncPose()
    recBadge.hidden = false
    bar.classList.add('rec')
  }

  // ---- 交互 -------------------------------------------------------------------------
  function chips(group: string, on: (v: string) => boolean) {
    for (const button of Array.from(bar.querySelectorAll<HTMLButtonElement>(`[data-group="${group}"] button`))) button.classList.toggle('on', on(button.dataset.v!))
  }

  // 快门/录像期间「动作」键用 visibility 收起（不挤动同排的键），已开的轮盘一并关掉。
  let poseKey = ''
  function syncPose() {
    const wheel = host.walker()?.emotes
    const view = poseView({figure: state.toggle.figure, capturing: shots > 0, recording: !!recording, ready: !!wheel?.ready})
    if (!active) return view
    if (!view.wheel && wheel?.shown) wheel.close()
    // 键盘开的轮盘关掉后焦点回到「动作」键，别丢在已隐藏的槽位上。
    if (poseFocus && !wheel?.shown) {
      poseFocus = false
      if (view.button && view.enabled) poseButton.focus()
    }
    const key = `${view.busy}|${view.enabled}`
    if (key === poseKey) return view
    poseKey = key
    poseButton.disabled = !view.enabled
    poseButton.style.visibility = view.button ? '' : 'hidden'
    if (view.busy) document.body.dataset.photoBusy = view.busy
    else delete document.body.dataset.photoBusy
    return view
  }

  function refresh() {
    chips('sky', v => host.clock.weather === v)
    chips('filter', v => +v === state.filter)
    chips('opts', v => (v === 'figure' || v === 'sign') && state.toggle[v])
    chips('mark', () => prefs().watermark.enabled)
    syncPose()
    applyView()
  }

  bar.addEventListener('click', event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-v]')
    if (!button) return
    const group = button.parentElement!.dataset.group
    const value = button.dataset.v!
    if (group === 'sky') host.clock.weather = value as Weather
    if (group === 'filter') state.filter = +value
    if (group === 'mark' && value === 'watermark') setPrefs(current => ({...current, watermark: {...current.watermark, enabled: !current.watermark.enabled}}))
    if (group === 'opts') {
      if (value === 'rack') {
        openRack(id => {
          resetForBody(id)
          applyView()
          refreshCamera(host.walker())
        })
      } else if (value === 'pose') {
        if (syncPose().wheel) {
          poseFocus = event.detail === 0
          host.walker()?.emotes?.open(poseFocus)
        }
      } else {
        const key = value as ToggleKey
        state.toggle[key] = !state.toggle[key]
        if (key === 'figure') host.walker()?.showFigure(state.toggle.figure)
      }
    }
    refresh()
  })
  hour.oninput = () => {
    host.clock.goal = null
    host.clock.set(+hour.value)
  }
  exit.onclick = close
  bar.querySelector<HTMLButtonElement>('.photo-shutter')!.onclick = () => void capture()
  bar.querySelector<HTMLButtonElement>('.photo-rec')!.onclick = () => void toggleRecording()
  bar.querySelector<HTMLButtonElement>('.photo-wm-set')!.onclick = () => openSettings()
  // 设置面板改了水印偏好后，同步拍照条上的水印键状态。
  const unsubscribeWm = onPrefs(() => chips('mark', () => prefs().watermark.enabled))

  function open() {
    if (active) return
    active = true
    saved = {fov: host.camera.fov, flowing: host.clock.flowing, world: host.clock.world}
    resetForBody(prefs().gear.equipped)
    // IDOK-502: 拍照是本地预览——时辰可以在这一台设备上随便拨，关掉相机就交回全服时间。
    host.clock.flowing = false
    host.clock.world = false
    host.walker()?.hold(true)
    setCameraShown(false, host.walker())
    host.walker()?.emotes?.close()
    poseKey = ''
    poseFocus = false
    // 上次退出时 close() 已把人物显示回来，开关跟着复位，免得「动作」键误灰。
    state.toggle.figure = true
    document.body.dataset.photo = 'on'
    bar.hidden = exit.hidden = false
    refresh()
  }

  function close() {
    if (!active) return
    if (recording) void recording.stop().then(result => saveRecording(result, '网上桂林'))
    recording = null
    recBadge.hidden = true
    bar.classList.remove('rec')
    host.walker()?.emotes?.close()
    delete document.body.dataset.photoBusy
    poseKey = ''
    active = false
    host.clock.flowing = saved.flowing
    // IDOK-502 review: restoring the saved `world` kept the player on a private timeline if the photo was
    // opened from a local preview, and it went stale when multiplayer connected mid-shot. Online players
    // must come back to the 全服 clock; offline players get their previous state back unchanged.
    host.clock.world = host.clock.linked ? true : saved.world
    if (host.clock.linked) host.clock.flowing = true
    host.walker()?.hold(false)
    host.walker()?.showFigure(true)
    host.camera.fov = saved.fov
    host.camera.updateProjectionMatrix()
    host.renderer.domElement.style.filter = ''
    delete document.body.dataset.photo
    bar.hidden = exit.hidden = true
    shot.hidden = true
    if (shotUrl) {
      URL.revokeObjectURL(shotUrl)
      shotUrl = ''
    }
    if (sidecarUrl) {
      URL.revokeObjectURL(sidecarUrl)
      sidecarUrl = ''
    }
  }

  let shown = ''
  function tick() {
    if (!active) return
    syncPose()
    if (document.activeElement !== hour) hour.value = String(host.clock.hour)
    const text = label(host.clock.hour)
    if (text !== shown) {
      shown = text
      hourText.textContent = text
    }
    if (recording) recText.textContent = `${String(Math.floor(recording.seconds / 60)).padStart(2, '0')}:${String(Math.floor(recording.seconds % 60)).padStart(2, '0')}`
  }

  return {
    open,
    close,
    capture: () => void capture(),
    record: () => void toggleRecording(),
    /** Esc 先收轮盘：收了返回 true，没开着返回 false（再交给 close）。 */
    dismissPose() {
      const wheel = host.walker()?.emotes
      if (!active || !wheel?.shown) return false
      wheel.close()
      return true
    },
    get active() {
      return active
    },
    get body() {
      return body()
    },
    get recording() {
      return !!recording
    },
    tick,
  }
}