import {label, realWorld as realWorldState, setWind, type Weather} from '../look/time'
import {getPlayMode, onPlayMode} from '../game/play-mode'
import {onWorldClock, worldSnapshot} from '../global-time'
import {onPrefs, prefs, setPrefs} from './prefs'
import {guilinHour, createGuilinWeather, precipAt, windLabel, pickDistrict, fetchZones,
  type RealWeather, type ZoneWeather} from '../look/real-world'

// 时辰 / 天气 panel (top-left, under the stats line).
//
// IDOK-542: each key shows a 刻线小像 picked by data-sky (hud.css → ico-sky-*.svg); the character stays
// in the button (font-size:0) so screen readers and scripts still read 晨 / 午 / 晴 …
//
// IDOK-502 全服统一时间: by default the hour and the weather come from the deterministic world clock
// (lib/world-time.ts) fed by the server clock, so every player sees the same sky at the same instant
// — 1 game hour per real minute, 3 game hours per weather spell. The panel is a readout then; it only
// becomes an editor for a *local* preview (deliberate mood picks, photo mode, `clock.set()`), and the
// 「全服」 button hands control back.
//
// Capture harnesses stay reproducible: `?time=`, `?weather=`, `?flow=0` pin everything, and a bare
// `?verify` keeps the historical deterministic 10:00 start (the world clock is wall-clock time, so
// letting it through would make every screenshot depend on when it ran). Pass `?worldtime=1` on a
// `?verify` link to opt into the world clock — `scripts/verify-world-time.mjs` does exactly that.
// Solo (IDOK-154): no panel — the clock follows the world by itself.
const moods:[string,number,string][] = [['晨',6.6,'dawn'],['午',12.5,'noon'],['昏',18.1,'dusk'],['夜',21.5,'night']]
const skies:[string,Weather,string][] = [['晴','clear','clear'],['雾','mist','mist'],['雨','rain','rain']]
const WEATHERS:Weather[] = ['clear','mist','rain']
/** Seconds to absorb the remaining lag against the world hour; small enough to stay invisible. */
const CATCH_UP_S = 0.6
/** Hard cap on the per-frame catch-up gain, so an arbitrarily large `dt` can never hard-cut the sky. */
const MAX_GAIN = 0.25
/** A weather spell lasts 3 game minutes, so ease into a new one instead of cutting. */
const WORLD_BLEND_MS = 12000
/** Anything picked by hand switches fast. */
const MANUAL_BLEND_MS = 1200
/** 区县天气每 15 秒按玩家坐标重判一次（与 livePrecip 同频）。 */
const ZONE_POLL_MS = 15_000
/** 跨区天气 60 秒过渡：category 在中点切换，温度/降水线性插值。 */
const ZONE_BLEND_MS = 60_000
/** 区县聚合 10 分钟缓存（服务端也是 10 分钟，前端别每 15 秒打一次）。 */
const ZONE_CACHE_MS = 10 * 60_000

/** 一次渲染用的天气快照：市级与区县在这层统一。 */
type SkyWeather = {
  category: Weather
  text: string | null
  temp: number | null
  humidity: number | null
  wind: number | null
  windDir: number | null
  precip: number | null
}
const snapshot = (w: RealWeather | ZoneWeather): SkyWeather => ({
  category: w.category, text: w.text, temp: w.temp, humidity: w.humidity,
  wind: w.wind, windDir: w.windDir, precip: w.precip,
})

export function skyClock(params:URLSearchParams, getPlayer?: () => {x:number; z:number} | null) {
  const explicitTime = params.get('time')
  const weatherParam = params.get('weather')
  const weatherPinValid = WEATHERS.includes(weatherParam as Weather)
  const worldtime = params.has('worldtime')
  // A capture harness (`?verify` without `?worldtime`) without an explicit time keeps the old 10:00 start.
  const harness = params.has('verify') && !worldtime
  // A weather-only capture link must not render a drifting hour either.
  const capturePinned = explicitTime !== null || params.get('flow') === '0' || harness || (weatherPinValid && !worldtime)
  const requested = Number(explicitTime ?? 10), start = Number.isFinite(requested) ? requested : 10
  const initial = worldSnapshot()

  // Internal state; `clock.hour` is an accessor so a bare `clock.hour = h` (many harnesses do this)
  // stays pinned instead of being yanked back to the world hour on the next frame.
  let hour = capturePinned ? start : initial.hour
  let weather = (weatherPinValid ? weatherParam : capturePinned ? 'clear' : initial.weather) as Weather
  let flowing = !capturePinned, goal:number|null = null, world = !capturePinned, blendMs = MANUAL_BLEND_MS
  let source: 'server' | 'local' = 'local'
  let linkState = 'off'
  const weatherPinned = weatherPinValid
  // While linked, hour and weather are the server's call; a local preview must not survive a reconnect.
  const locked = ()=>linkState === 'online' || linkState === 'connecting'
  /** True while a capture anchor owns the clock — it must never be dragged back to world time. */
  const anchored = ()=>capturePinned
  /** Photo mode is an explicit local preview; a reconnect mid-shot must not interrupt it. */
  const shooting = ()=>document.body.dataset.photo === 'on'

  const panel = document.createElement('div'); panel.className = 'sky-ui'
  const time = document.createElement('span'); time.className = 'sky-time'
  const sourceTag = document.createElement('span'); sourceTag.className = 'sky-src'
  const flow = document.createElement('button'); flow.className = 'sky-flow'
  const follow = document.createElement('button'); follow.className = 'sky-follow'
  const fold = document.createElement('button'); fold.className = 'sky-fold'
  // The 全服 button carried no label at all in the first cut and rendered as a blank red block (IDOK-502 review).
  follow.textContent = '全服'
  follow.title = '回到全服统一时间'
  follow.setAttribute('aria-label', '回到全服统一时间')
  const row = (items:[string,unknown,string][], pick:(value:never)=>void, active:(value:never)=>boolean)=>{
    const group = document.createElement('span'); group.className = 'sky-group'
    const buttons = items.map(([text,value,key])=>{const b = document.createElement('button'); b.textContent = text; b.dataset.sky = key; b.title = text
      b.onclick = ()=>{if(locked())return; pick(value as never); refresh()}; group.append(b); return [b,value] as const})
    return {group,buttons,refresh(){for(const [b,value] of buttons) b.classList.toggle('on',active(value as never))}}
  }
  // A mood pick is a deliberate local preview: sweep to it, then hold. 「全服」 comes back.
  const hours = row(moods,(h:number)=>{world = false; flowing = false; goal = h; disableReal('realTime')},(h:number)=>{const d=Math.abs(hour-h)%24;return Math.min(d,24-d)<1.25})
  const weathers = row(skies,(w:Weather)=>{world = false; flowing = false; weather = w; blendMs = MANUAL_BLEND_MS; disableReal('realWeather')},(w:Weather)=>weather===w)

  // IDOK-真实世界：桂林墙上钟点 + 实时天气（都是本地预览选项，联机自动锁定）。
  const weatherClient = createGuilinWeather()
  let realWeather: RealWeather | null = null
  let lastRealFetch = -Infinity
  let lastRealHour = -Infinity
  const REAL_FETCH_MS = 5 * 60_000
  /** 桂林时间按分钟变化，2 秒算一次足够，不必每帧跑 Intl。 */
  const REAL_HOUR_MS = 2_000

  // IDOK-850 区县天气：玩家所在的区县有自己的实况；没有锚点的区域仍旧用市级。
  /** 当前显示的天气（市级或区县都收敛到这一份）。 */
  let aim: SkyWeather | null = null
  /** 正在进行的跨区过渡：60 秒内从 from 线性走到 to。 */
  let blend: {from: SkyWeather; to: SkyWeather; start: number} | null = null
  /** 当前所在区县码；null = 市级。 */
  let activeDistrict: string | null = null
  /** 当前区县的实况（降水不走分钟曲线，用区县观测值）。 */
  let zoneWeather: ZoneWeather | null = null
  let zones: ZoneWeather[] = []
  let zonesAt = -Infinity

  /** 把一份天气写进渲染层（time.evaluate / 云 / 雨共用）。 */
  function applySnapshot(w: SkyWeather) {
    Object.assign(realWorldState, {
      enabled: true, temp: w.temp, humidity: w.humidity,
      wind: w.wind, windDir: w.windDir, precip: w.precip,
    })
    setWind(w.wind, w.windDir)
  }

  /** 过渡中的插值：category/text 在中点切换，温度、湿度、风、降水线性走。 */
  function currentDisplay(now: number): SkyWeather | null {
    if (!blend) return aim
    const t = Math.max(0, Math.min(1, (now - blend.start) / ZONE_BLEND_MS))
    const {from, to} = blend
    const mix = (a: number | null, b: number | null) => a === null ? b : b === null ? a : a + (b - a) * t
    return {
      category: t < 0.5 ? from.category : to.category,
      text: t < 0.5 ? from.text : to.text,
      temp: mix(from.temp, to.temp), humidity: mix(from.humidity, to.humidity),
      wind: mix(from.wind, to.wind), windDir: t < 0.5 ? from.windDir : to.windDir,
      precip: mix(from.precip, to.precip),
    }
  }

  /** 换到新天气：60 秒过渡；没有旧值或差距为零时直接落位。 */
  function moveTo(target: SkyWeather, now = Date.now()) {
    const from = currentDisplay(now)
    if (!from || !realWeather) { aim = target; blend = null; applySnapshot(target); return }
    const same = from.category === target.category && from.text === target.text
      && from.temp === target.temp && from.precip === target.precip && from.wind === target.wind
    if (same) return
    aim = target
    blend = {from, to: target, start: now}
  }

  /** 市级实况：没有区县接管时立刻生效；区县接管时它只作为降水曲线的兜底。 */
  function adoptCity(result: RealWeather) {
    const next = snapshot(result)
    next.precip = precipAt(result)
    if (activeDistrict) return
    aim = next; blend = null; applySnapshot(next)
  }

  /**
   * 分钟级降水推进：小米给的 120 个点逐分钟 mm/h，每 15 秒按当前时刻插值一次，
   * 写回 realWorldState.precip —— time.ts 的 env.rain 就跟着变化（稀疏雨丝 → 满格）。
   * 区县接管时用区县观测降水；过渡中由 tick 插值，这里不动。
   */
  function livePrecip() {
    if (!prefs().realWorld.realWeather || locked()) return
    if (blend) return
    if (zoneWeather) {
      if (zoneWeather.precip !== null) realWorldState.precip = zoneWeather.precip
      return
    }
    if (!realWeather) return
    const value = precipAt(realWeather)
    if (value !== null) realWorldState.precip = value
  }
  setInterval(livePrecip, 15_000)

  /**
   * 每 15 秒按玩家 x/z 重判区县：走进另一个区就 60 秒过渡到那个区的实况；
   * 走出所有锚点覆盖范围（或区县没数据）就回落市级。
   */
  let zonePolling = false
  async function pollZone() {
    if (zonePolling || !prefs().realWorld.realWeather || locked()) return
    const p = getPlayer?.() ?? null
    const district = p ? pickDistrict(p.x, p.z, activeDistrict) : null
    if (!district) {
      if (activeDistrict === null) return
      activeDistrict = null; zoneWeather = null
      if (realWeather) moveTo(snapshot(realWeather))
      return
    }
    activeDistrict = district.code
    zonePolling = true
    try {
      const now = Date.now()
      if (!zones.length || now - zonesAt > ZONE_CACHE_MS) {
        zones = await fetchZones()
        zonesAt = now
      }
    } finally { zonePolling = false }
    if (locked() || !prefs().realWorld.realWeather) return
    const zone = zones.find(item => item.code === activeDistrict) ?? null
    if (!zone || zone.temp === null) {
      // 该区这次没数据：保持/回到市级，不把一个空区县当成天气。
      zoneWeather = null
      if (realWeather) moveTo(snapshot(realWeather))
      return
    }
    zoneWeather = zone
    moveTo(snapshot(zone))
  }
  setInterval(() => { void pollZone() }, ZONE_POLL_MS)

  /** 关闭实时天气：交回默认风（云/雨恢复内置观感）并清空场景里的实况数据。 */
  function clearWeather() {
    realWorldState.enabled = false
    realWorldState.temp = null; realWorldState.humidity = null
    realWorldState.wind = null; realWorldState.windDir = null; realWorldState.precip = null
    setWind(null, null)
    // 区县状态一起清掉：再打开实时天气时从市级重新判断。
    aim = null; blend = null; zoneWeather = null; activeDistrict = null
  }
  function disableReal(key:'realTime'|'realWeather') {
    if (prefs().realWorld[key]) setPrefs(value => ({...value, realWorld: {...value.realWorld, [key]: false}}))
  }
  // 偏好关掉实时天气 / 联机锁定后，及时把场景里的实况清掉。
  onPrefs(value => { if (!value.realWorld.realWeather || locked()) clearWeather() })
  // 桂林时间 / 实时天气 两个开关按钮；天气按钮带来源标签（晴 · 中国气象局）。
  const realRow = document.createElement('span'); realRow.className = 'sky-group sky-real'
  const realTimeBtn = document.createElement('button'); realTimeBtn.textContent = '桂林时间'; realTimeBtn.dataset.real = 'time'; realTimeBtn.title = '用桂林当前真实时间驱动时辰（仅本地预览）'
  const realWeatherBtn = document.createElement('button'); realWeatherBtn.textContent = '实时天气'; realWeatherBtn.dataset.real = 'weather'; realWeatherBtn.title = '用中国气象局实时天气驱动晴/雾/雨（仅本地预览）'
  realTimeBtn.onclick = ()=>{ if (locked()) return
    setPrefs(value => ({...value, realWorld: {...value.realWorld, realTime: !value.realWorld.realTime}}))
    if (prefs().realWorld.realTime) { world = false; flowing = false; goal = null; refresh() }
  }
  realWeatherBtn.onclick = ()=>{ if (locked()) return
    const on = !prefs().realWorld.realWeather
    setPrefs(value => ({...value, realWorld: {...value.realWorld, realWeather: on}}))
    if (on) { lastRealFetch = -Infinity; refresh() }
    else clearWeather() // 关掉实时天气：温度/风/雨立即交回默认场景
  }
  const realStatus = document.createElement('span'); realStatus.className = 'sky-real-status'
  realRow.append(realTimeBtn, realWeatherBtn, realStatus)

  window.addEventListener('glol:mp-status', event => {
    const next = (event as CustomEvent<{state?: string}>).detail?.state ?? 'off'
    if(next === linkState) return
    const wasLinked = locked()
    linkState = next
    if(locked() && !wasLinked) {
      // Entering multiplayer: a local preview cannot come along. A capture anchor keeps its pin,
      // and an in-progress photo shoot keeps its preview until the shutter bar is closed.
      if(!anchored() && !shooting()) {world = true; goal = null; flowing = true}
      // 真实时间/天气是本地选项，联机一律交回全服。
      if (prefs().realWorld.realTime || prefs().realWorld.realWeather)
        setPrefs(value => ({...value, realWorld: {...value.realWorld, realTime: false, realWeather: false}}))
    }
    refresh()
  })
  // 设置面板里改了真实世界开关，时辰面板的按钮/状态跟着刷新。
  onPrefs(() => { refresh(); setAuto(getPlayMode()==='solo') })

  flow.onclick = ()=>{if(locked())return
    if(world){world = false; flowing = false} else {world = true; flowing = true; goal = null}
    refresh()}
  follow.onclick = ()=>{world = true; flowing = true; goal = null; refresh()}
  panel.append(time,sourceTag,hours.group,weathers.group,realRow,flow,follow,fold); document.body.append(panel)

  let lockedShown:boolean|null = null
  let shownHour = ''
  function refresh(){
    const lock = locked()
    const rw = prefs().realWorld
    hours.refresh(); weathers.refresh()
    realTimeBtn.classList.toggle('on', rw.realTime)
    realWeatherBtn.classList.toggle('on', rw.realWeather)
    for(const button of [...hours.buttons.map(([b])=>b),...weathers.buttons.map(([b])=>b),realTimeBtn,realWeatherBtn,flow]) button.disabled = lock
    // 状态栏跟着「当前显示」的天气走：区县接管时不能再报市级温度。
    const shownWeather = currentDisplay(Date.now())
    realStatus.textContent = rw.realWeather
      ? (shownWeather
        ? `${shownWeather.text ?? '—'} ${shownWeather.temp===null?'':Math.round(shownWeather.temp)+'°C'}`
          + `${shownWeather.wind===null?'':' · '+windLabel(shownWeather.windDir)+' '+Math.round(shownWeather.wind)+'km/h'}`
        : '天气获取中…')
      : ''
    flow.textContent = world?'❚❚':'▶'
    // IDOK-542: the flow key carries an icon too (font-size:0); keep the character for a11y and scripts.
    flow.dataset.sky = world?'pause':'play'
    flow.setAttribute('aria-label',world?'本地预览：暂停全服时间':'回到全服时间')
    flow.title = flow.getAttribute('aria-label')!
    follow.hidden = world
    sourceTag.textContent = world ? (source === 'server' ? '全服' : '全服·本机') : '本地'
    sourceTag.title = world
      ? (source === 'server' ? '已与服务端时钟对齐' : '未连上服务端：按本机时钟推算同一个全服时间')
      : '本地预览：只影响这一台设备，点「全服」恢复'
    const text = label(hour)
    time.textContent = text
    if(lock !== lockedShown){lockedShown = lock; panel.classList.toggle('locked',lock)
      panel.title = lock?'联机中由全服统一时间':''
      if(lock) flow.setAttribute('aria-label','联机中由全服统一时间')}
    shownHour = text
  }
  refresh()

  // IDOK-158: on a phone the panel eats a third of the top edge, which matters most in landscape
  // where the view is the point. Fold it down to just the clock; remember the choice so rotating
  // back and forth doesn't undo it (stored per device, ignored when storage is blocked).
  // The chevron is drawn in CSS (hud.css .sky-fold::before) rather than set as a ‹/› glyph: at 20px and
  // 55% opacity that glyph read as decoration and people never found the control.
  // IDOK-468: folded by default everywhere; only an explicit 展开 is remembered (new key, so the old
  // per-device '0' written on every first load no longer pins the panel open).
  const OPEN_KEY = 'glol.sky.open'
  let folded = true
  function setFolded(on:boolean, remember = true) {
    folded = on; panel.classList.toggle('folded', on)
    fold.setAttribute('aria-expanded', String(!on))
    fold.setAttribute('aria-label', on?'展开时辰天气':'收起时辰天气'); fold.title = on?'展开时辰天气':'收起时辰天气'
    if(remember) try { localStorage.setItem(OPEN_KEY, on?'0':'1') } catch {}
  }
  fold.onclick = ()=>setFolded(!folded)
  let open = false
  try { open = localStorage.getItem(OPEN_KEY)==='1' } catch {}
  setFolded(!open, false)

  // Calibration state drives the 「全服 / 全服·本机」 badge only; the hour itself is read per frame.
  onWorldClock(state => {source = state.source; refresh()})

  function setAuto(on:boolean) {
    // Solo 单人模式下界面不显示时辰面板（IDOK-154）；时间仍然来自全服时钟。
    // 但 IDOK-真实世界：桂林真实时间/天气是「个人预览」选项，solo 下也应可用，因此强制显示面板。
    const showReal = prefs().realWorld.realTime || prefs().realWorld.realWeather
    panel.hidden = on && !showReal
    // Entering solo must not freeze whatever local preview the tour panel was showing.
    if(on && !anchored()) {goal = null; world = true; flowing = true}
    refresh()
  }
  setAuto(getPlayMode()==='solo'); onPlayMode(mode=>setAuto(mode==='solo'))

  const clock = {
    get hour(){return hour},
    /** A bare assignment is a local pin (harnesses do `clock.hour = h`); the world clock must not drag it back. */
    set hour(value:number){hour = value; world = false; goal = null; blendMs = MANUAL_BLEND_MS; refresh()},
    get weather(){return weather},
    set weather(value:Weather){weather = value; blendMs = MANUAL_BLEND_MS; refresh()},
    get flowing(){return flowing},
    set flowing(value:boolean){flowing = value; refresh()},
    get goal(){return goal},
    set goal(value:number|null){goal = value},
    get blendMs(){return blendMs},
    set blendMs(value:number){blendMs = value},
    /** true = following 全服 time; false = local preview (or a pinned capture anchor). */
    get world(){return world},
    set world(value:boolean){world = value; refresh()},
    /** True while connected/connecting to the multiplayer server — the panel is read-only then. */
    get linked(){return locked()},
    /** True when a capture anchor (`?time=` / `?verify` / `?weather=`) owns the clock. */
    get anchored(){return anchored()},
    /** 'server' = calibrated against the API clock, 'local' = offline fallback (still deterministic). */
    get source(){return source},
    rate:1/60,
    tick(dt:number){
      const rw = prefs().realWorld
      // IDOK-真实世界：桂林真实时间 / 实时天气只在本地预览生效；联机时由全服接管（偏好也会被关掉）。
      if (rw.realTime && !locked()) {
        // 桂林时间按分钟变化，2 秒算一次足够，不必每帧跑 Intl。
        const now = Date.now()
        if (now - lastRealHour > REAL_HOUR_MS) {
          lastRealHour = now
          hour = guilinHour()
          world = false; flowing = false; goal = null; blendMs = MANUAL_BLEND_MS
          // 天气仍按下面的实时逻辑推进；这里只更新时间文本，尽量少碰 DOM。
          const text = label(hour)
          if(text !== shownHour){shownHour = text; refresh()}
        }
      }
      if (rw.realWeather && !locked()) {
        const now = Date.now()
        if (now - lastRealFetch > REAL_FETCH_MS) {
          lastRealFetch = now
          void weatherClient.get().then(result => {
            if (!result || !prefs().realWorld.realWeather || locked()) return
            realWeather = result
            adoptCity(result)
            // 区县接管时天气由区县决定，市级刷新不改 category。
            if (!activeDistrict && weather !== result.category) { weather = result.category; blendMs = WORLD_BLEND_MS }
            refresh()
          })
        }
      }
      // 区县 60 秒过渡：每帧推进插值（只写 CPU 侧 realWorldState，不碰 DOM）。
      // 放在 realTime 的 early-return 之前，真实时间模式下过渡也照常走完。
      if (blend) {
        const now = Date.now()
        const display = currentDisplay(now)
        if (display) {
          applySnapshot(display)
          if (display.category !== weather) { weather = display.category; blendMs = WORLD_BLEND_MS }
        }
        if (now >= blend.start + ZONE_BLEND_MS) blend = null
      }
      if (rw.realTime && !locked()) return
      if(goal !== null) {
        // Travel forward through the day to the picked hour in ~1.5 s, so the sky sweeps rather than cuts.
        const ahead = ((goal-hour)%24+24)%24, stepH = Math.max(.02,ahead)*Math.min(1,dt*2.2)
        if(ahead<.02) {
          hour = goal; goal = null; flowing = false
          // A mood pick under multiplayer control (or after a status change slipped through) must not
          // strand the player on a private timeline.
          if(locked() && !anchored()) world = true
          blendMs = MANUAL_BLEND_MS
        } else {hour = (hour+Math.min(ahead,stepH))%24; blendMs = MANUAL_BLEND_MS}
        refresh()
      } else if(world) {
        // Advance at the canonical rate using the RAW dt (a 1–2 FPS device must not fall behind just
        // because its frames are long — IDOK-502 review), then pull toward the 全服 hour with a gain
        // based on a cap, so a stall can sweep fast but never apply the whole gap in one frame.
        const next = worldSnapshot()
        hour = (hour + dt*clock.rate) % 24
        let delta = ((next.hour - hour) % 24 + 24) % 24
        if(delta > 12) delta -= 24
        const gain = Math.min(MAX_GAIN, dt/CATCH_UP_S)
        hour = (hour + delta*gain + 24) % 24
        if(!weatherPinned) {
          if(weather !== next.weather) blendMs = WORLD_BLEND_MS
          weather = next.weather
        } else blendMs = MANUAL_BLEND_MS
        flowing = true
        // IDOK-502 review: only touch the DOM when the visible text actually changed — `tick` runs per
        // frame and blind refresh() calls (textContent/disabled/attributes) cost real time on phones.
        const text = label(hour)
        if(text !== shownHour || locked() !== lockedShown){shownHour = text; refresh()}
      } else if(flowing) {
        hour = (hour + dt*clock.rate) % 24
        blendMs = MANUAL_BLEND_MS
        const text = label(hour)
        if(text !== shownHour){shownHour = text; refresh()}
      }
    },
    set(value:number, next?:Weather) {
      hour = value
      if(next) weather = next
      // An explicit set is a local preview: it must not be yanked back to the 全服 hour a moment later.
      goal = null; world = false; flowing = false; blendMs = MANUAL_BLEND_MS; refresh()
    },
  }
  return clock
}
