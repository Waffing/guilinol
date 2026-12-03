import type {DroneSpec} from './specs'
import type {Sticks} from './flight'
import type {Telemetry} from './flight'
import {ACRO_CENTER, type Acro} from './acro'
import {safeSetPointerCapture} from '../lib/dom-guards'

// IDOK-215/IDOK-256: two remote controllers. Mini 5 Pro gets the 傻瓜式 layout (big pads, four buttons);
// everything else gets the professional DJI RC screen: a translucent top status bar (mode, RC/HD signal,
// GNSS, battery + remaining time), side rails for 返航/降落 and 拍照/录像/退出, a white shutter at the
// bottom centre and a telemetry line (H/D/H.S/V.S) like DJI Fly. The two touch pads stand in for the
// physical sticks of the RC.
export interface RcMount {
  id:string
  label:string
  detail:string
  disabled?:boolean
  /** 真人玩家（联机挂载要确认）。 */
  player?:boolean
  /** 本机玩家自己：免确认，挂上后跟着飞机一起飞。 */
  self?:boolean
  /** IDOK-653: 载荷种类，用来画类别圆印。 */
  kind?:string
  /** 到飞机的水平距离（米）。 */
  distance?:number|null
}

/** IDOK-653: 挂载匾的上下文。运载机在遥控画面里常驻这块匾，空列表也要给引导。 */
export interface RcMountContext {
  radius:number
  lifter:boolean
  count:number
}

export interface RcHandlers {
  takeoff():void
  land():void
  rth():void
  photo():void
  record():void
  exit():void
  /** IDOK-658: live=true 表示手指/鼠标正在拖滑块 —— 角度要直接跟手，别再缓动追靶。 */
  gimbal(deg:number, live?:boolean):void
  /** IDOK-658: 松开滑块，立刻把角度锁在当前值，停止一切继续调节。 */
  gimbalEnd():void
  sticks(patch:Partial<Sticks>):void
  /** 特技翻滚摇杆（中间第三根）：roll/pitch ∈ [-1,1]，松手归零。 */
  acro(patch:Acro):void
  /** IDOK-613: 点「附近可挂载」里的一项。 */
  mount(id:string):void
  unmount():void
  /** 运载自己到河边水面上空时开竿/收竿。 */
  fish():void
  /** IDOK-526: open the hangar from inside the RC screen (swap drone without leaving the session). */
  hangar():void
  /** IDOK-526: 傻瓜式 mode only — drag the picture to swing the camera around. */
  look(dx:number, dy:number):void
  /** IDOK-529: 自动避障开关（遥控画面里随时可以关掉）。 */
  avoid(on:boolean):void
  /** IDOK-530: 返航途中「取消返航」，回到手动悬停。 */
  cancel():void
}

export interface RcView {
  root:HTMLElement
  update(telemetry:Telemetry, recording:boolean):void
  setRecording(on:boolean):void
  /** IDOK-529: 绿色返航条，null = 不在返航。 */
  setReturning(distance:number|null):void
  /** IDOK-529: 避障按钮的状态（blocked = 正在避让）。 */
  setAvoid(on:boolean, blocked:boolean):void
  /** IDOK-530: 四面障碍距离（米，Infinity = 空），靠得太近的那一边屏幕会泛红。 */
  setProximity(front:number, back:number, left:number, right:number, enabled?:boolean):void
  /** IDOK-530: 机身完整度与进水量（%），显示在状态条上。 */
  setHealth(integrity:number, moisture:number):void
  /** IDOK-653: 附近可挂载物 + 当前已挂载 + 等待确认 + 扫描上下文。 */
  setMounts(list:RcMount[], mounted:{label:string;detail:string}|null, pending:string|null, context?:RcMountContext):void
  /** 空中垂钓按钮：挂上本人且在钓区上空才可用。 */
  setFish(state:{available:boolean;on:boolean;carrying:boolean}):void
  toast(text:string):void
}

type Mode = 'photo' | 'video'

export function createRc(spec:DroneSpec, handlers:RcHandlers):RcView {
  const simple = spec.rc === 'simple'
  const root = document.createElement('div')
  root.className = `rc rc-${simple ? 'simple' : 'pro'}`
  root.dataset.ui = spec.rc
  root.innerHTML = simple ? simpleMarkup(spec) : proMarkup(spec)

  const q = <T extends HTMLElement>(selector:string) => root.querySelector<T>(selector)
  const batteryBar = q<HTMLElement>('.rc-batt i')
  const batteryText = q<HTMLElement>('.rc-battval')
  const signalText = q<HTMLElement>('.rc-signal')
  const timeText = q<HTMLElement>('.rc-time')
  const readout = q<HTMLElement>('.rc-readout')
  const status = q<HTMLElement>('.rc-status')
  const tele = q<HTMLElement>('.rc-tele')
  const gimbalValue = q<HTMLElement>('.rc-gimbalval')
  const gimbalBox = q<HTMLElement>('.rc-gimbal')
  const gimbalCue = q<HTMLElement>('.rc-gimbal-cue')
  const gimbalZero = q<HTMLElement>('.rc-gimbal-zero')
  // IDOK-658: 画面正中就是一条横线 —— 左右急停时它带一点倾角，回正时回到水平。
  const horizon = q<HTMLElement>('.rc-horizon')
  const horizonLine = q<HTMLElement>('.rc-horizon-line')
  const horizonTag = q<HTMLElement>('.rc-horizon-tag')
  const rcBars = root.querySelector<HTMLElement>('.rc-bars[data-kind="rc"]')
  const hdBars = root.querySelector<HTMLElement>('.rc-bars[data-kind="hd"]')
  const gimbalInput = root.querySelector<HTMLInputElement>('.rc-gimbal input')
  /** IDOK-658: 中位刻线要贴着滑杆的实际几何位置；面板刚创建时还没进文档，等首帧再量。 */
  let paintZero = () => {}
  let zeroPainted = false
  const takeoff = q<HTMLElement>('[data-act="takeoff"]')
  const record = q<HTMLElement>('[data-act="record"]')
  const shutter = q<HTMLElement>('.rc-shutter')
  const toastBox = document.createElement('div')
  toastBox.className = 'rc-toast'
  root.append(toastBox)

  // The simple layout ships fewer buttons (takeoff/photo/record/exit); add 返航 so the safety
  // action exists on both controllers, then wire whatever is actually present.
  const actions = root.querySelector('.rc-actions')
  if (simple && actions) {
    const rth = document.createElement('button')
    rth.dataset.act = 'rth'
    rth.textContent = '返航'
    actions.append(rth)
    // IDOK-529: 傻瓜式遥控也给一个避障开关，坏天/贴楼飞的时候能关掉。
    const avoid = document.createElement('button')
    avoid.dataset.act = 'avoid'
    avoid.className = 'rc-avoid on'
    avoid.textContent = '避障'
    actions.append(avoid)
  }
  const on = (selector:string, run:() => void) => {
    const node = root.querySelector<HTMLElement>(selector)
    if (node) node.onclick = run
  }
  on('[data-act="takeoff"]',() => handlers.takeoff())
  // IDOK-527: 侧栏的「降落」和中央的起飞/降落是同一个动作，删掉侧栏那个免得两个「降落」并排。
  on('[data-act="rth"]',() => handlers.rth())
  on('[data-act="photo"]',() => handlers.photo())
  on('[data-act="record"]',() => handlers.record())
  on('[data-act="exit"]',() => handlers.exit())
  on('[data-act="hangar"]',() => handlers.hangar())
  // IDOK-530: 返航途中随时可以取消 —— 中央返航条右边那个按钮。
  on('[data-act="cancel"]',() => handlers.cancel())
  // IDOK-529: 避障开关 —— 遥控画面里常驻，随时能关。
  let avoidOn = true
  on('[data-act="avoid"]',() => {
    avoidOn = !avoidOn
    handlers.avoid(avoidOn)
    setAvoid(avoidOn,false)
  })
  const rthBanner = q<HTMLElement>('.rc-rth-banner')
  const rthDist = q<HTMLElement>('.rc-rth-dist')
  // IDOK-530: 顶栏的机身完整度 / 进水量读数（修不修看这两个数字）。
  const hullValue = q<HTMLElement>('.rc-hull')
  const wetValue = q<HTMLElement>('.rc-wet')
  // IDOK-613: 最近障碍的方向 + 距离，代替之前满屏红晕。
  const obstacleBox = q<HTMLElement>('.rc-obstacle')
  const mountBox = q<HTMLElement>('.rc-mounts')
  const mountList = q<HTMLElement>('.rc-mount-list')
  const fishButton = q<HTMLButtonElement>('.rc-mount-fish')
  if (fishButton) fishButton.onclick = () => handlers.fish()

  /** 挂上「我自己」后，钓区上空才亮起的空中垂钓开关。 */
  function setFish(state:{available:boolean;on:boolean;carrying:boolean}) {
    if (!fishButton) return
    fishButton.hidden = !state.carrying
    fishButton.disabled = !state.available
    fishButton.dataset.on = state.on ? '1' : '0'
    fishButton.textContent = state.on ? '收竿 · 空中垂钓'
      : state.available ? '空中垂钓' : '飞到河边可垂钓'
  }

  function setAvoid(on:boolean, blocked:boolean) {
    avoidOn = on
    for (const node of Array.from(root.querySelectorAll<HTMLElement>('[data-act="avoid"]'))) {
      node.classList.toggle('on',on)
      node.dataset.blocked = blocked ? '1' : '0'
      node.textContent = on ? '避障' : '避障关'
      node.title = on ? '自动避障已打开（点一下关掉）' : '自动避障已关闭（点一下打开）'
    }
  }

  function setReturning(distance:number|null) {
    if (!rthBanner) return
    const active = distance !== null
    rthBanner.hidden = !active
    root.dataset.rth = active ? '1' : '0'
    if (active && rthDist) {
      rthDist.textContent = distance! >= 1000 ? `${(distance! / 1000).toFixed(1)} km` : `${distance!.toFixed(0)} m`
    }
  }

  // IDOK-530 / IDOK-613: 避障的「看得见的边界」——哪一侧离楼太近，画面那一侧就泛红。
  // 之前 8 m 内就线性拉满、整屏压红，贴楼时几乎看不清图传；现在只保留贴边窄光带，
  // 强度按 6.4→1.2 m 非线性收敛，另给一个「前方 2.1 m」读数。
  function setProximity(front:number, back:number, left:number, right:number, enabled = true) {
    const warn = (meters:number) => {
      if (!enabled || !Number.isFinite(meters)) return 0
      const t = Math.max(0,Math.min(1,(6.4 - meters) / 5.2))
      return Math.pow(t,1.55)
    }
    const values = {front:warn(front),back:warn(back),left:warn(left),right:warn(right)}
    for (const [side, value] of Object.entries(values)) {
      root.style.setProperty(`--rc-near-${side}`,(value * .55).toFixed(3))
    }
    // 整屏只留很淡的一层红晕，红色主要落在贴边光带上。
    root.style.setProperty('--rc-near-max',(Math.max(values.front,values.back,values.left,values.right) * .1).toFixed(3))
    const sides:[keyof typeof values,number,string][] = [
      ['front',front,'前方'],['back',back,'后方'],['left',left,'左方'],['right',right,'右方'],
    ]
    const closest = sides.filter(([,meters]) => Number.isFinite(meters)).sort((a,b) => a[1] - b[1])[0]
    if (obstacleBox) {
      const show = !!closest && closest[1] < 6.5
      obstacleBox.hidden = !show
      if (show && closest) {
        const [,meters,label] = closest
        obstacleBox.dataset.side = closest[0]
        obstacleBox.dataset.danger = meters < 2.5 ? '1' : '0'
        const name = obstacleBox.querySelector<HTMLElement>('b')
        const value = obstacleBox.querySelector<HTMLElement>('span')
        if (name) name.textContent = label
        if (value) value.textContent = `${meters.toFixed(1)} m`
      }
    }
    root.dataset.blocked = enabled && !!closest && closest[1] < 2.4 ? '1' : '0'
  }

  const kindGlyph:Record<string,string> = {person:'人',ebike:'电',car:'车',cargo:'箱'}
  let mountKey = ''
  const mountMeta = new Map<string,HTMLElement>()
  function mountText(item:RcMount) {
    const bits:string[] = []
    if (item.distance !== null && item.distance !== undefined && Number.isFinite(item.distance)) bits.push(`${item.distance.toFixed(0)} m`)
    bits.push(item.detail)
    if (item.disabled) bits.push('超载')
    else if (item.self) bits.push('本人 · 免确认')
    else if (item.player) bits.push('需本人确认')
    return bits.join(' · ')
  }
  function setMounts(list:RcMount[], mounted:{label:string;detail:string}|null, pending:string|null, context?:RcMountContext) {
    if (!mountBox || !mountList) return
    // 0.6 s 刷一次：内容没变就别重建按钮，否则按下和抬起之间换了节点，点击会丢。
    // 距离一直在变，不算进 key：同一批候选只改小字，按钮节点和焦点都留着。
    const key = JSON.stringify([list.map(item => ({...item,distance:null})),mounted,pending,context])
    if (key === mountKey) {
      for (const item of list) { const meta = mountMeta.get(item.id); if (meta) meta.textContent = mountText(item) }
      return
    }
    mountMeta.clear()
    mountKey = key
    // IDOK-653: 运载机在遥控画面里常驻这块匾。以前列表为空就把整块 hidden 掉，
    // 玩家压根不知道有「挂载」这个功能；现在空列表改显示引导文案。
    mountBox.hidden = !(context?.lifter ?? false)
    const radius = context?.radius ?? 40
    const range = mountBox.querySelector<HTMLElement>('.rc-mounts-radius')
    if (range) range.textContent = `${radius} m`
    const count = mountBox.querySelector<HTMLElement>('.rc-mounts-count')
    if (count) count.textContent = mounted ? '已挂载' : `${context?.count ?? list.length} 项`
    mountList.replaceChildren()
    if (pending) {
      const row = document.createElement('div')
      row.className = 'rc-mount-pending'
      row.textContent = pending
      mountList.append(row)
    }
    if (mounted) {
      const row = document.createElement('div')
      row.className = 'rc-mount-current'
      const text = document.createElement('span')
      text.textContent = `已挂载 ${mounted.label} · ${mounted.detail}`
      const off = document.createElement('button')
      off.type = 'button'; off.textContent = '卸下'
      off.onclick = () => handlers.unmount()
      row.append(text,off)
      mountList.append(row)
    }
    for (const item of list) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'rc-mount-item'
      button.dataset.kind = item.kind ?? 'cargo'
      button.dataset.self = item.self ? '1' : '0'
      button.disabled = !!item.disabled
      const glyph = document.createElement('i')
      glyph.className = 'rc-mount-glyph'
      glyph.textContent = kindGlyph[item.kind ?? ''] ?? '物'
      const body = document.createElement('span')
      body.className = 'rc-mount-body'
      const name = document.createElement('b')
      name.textContent = item.label
      const meta = document.createElement('small')
      meta.textContent = mountText(item)
      mountMeta.set(item.id,meta)
      body.append(name,meta)
      button.append(glyph,body)
      button.onclick = () => handlers.mount(item.id)
      mountList.append(button)
    }
    if (!list.length && !mounted && !pending) {
      const empty = document.createElement('div')
      empty.className = 'rc-mount-empty'
      const title = document.createElement('span')
      title.textContent = `附近 ${radius} m 暂无可挂载`
      const hint = document.createElement('small')
      hint.textContent = '飞近路人 / 电动车 / 外卖箱，或降低高度'
      empty.append(title,hint)
      mountList.append(empty)
    }
  }

  function setHealth(integrity:number, moisture:number) {
    if (hullValue) {
      hullValue.textContent = `完整度 ${Math.round(integrity)}%`
      hullValue.dataset.warn = integrity < 45 ? '1' : '0'
    }
    if (wetValue) {
      const wet = Math.round(moisture)
      wetValue.hidden = wet < 4
      wetValue.textContent = `进水 ${wet}%`
      wetValue.dataset.warn = wet > 60 ? '1' : '0'
    }
  }

  // Idle camera mode on the professional controller: the big shutter fires whichever mode is lit.
  let mode:Mode = 'photo'
  const modes = Array.from(root.querySelectorAll<HTMLElement>('[data-mode]'))
  const syncMode = () => {
    for (const chip of modes) chip.classList.toggle('on', chip.dataset.mode === mode)
    root.dataset.mode = mode
  }
  for (const chip of modes) {
    chip.onclick = () => {
      mode = chip.dataset.mode === 'video' ? 'video' : 'photo'
      syncMode()
    }
  }
  syncMode()
  if (shutter) shutter.onclick = () => (mode === 'video' ? handlers.record() : handlers.photo())

  // IDOK-658: 云台拖动改成「跟手 + 松手即停」。以前滑块只推一个目标角度，
  // 云台在 advance() 里以 18°/s 慢慢追，手指松开后它还要自己走一会儿 —— 现在拖动期间
  // 角度直接等于滑块值，一松手就把目标锁死在当前角度，不会有任何残留的自动调节。
  // 只有真实的指针拖动走这条路；Q/E 键盘和程序化的 input 事件仍走原来的缓动追靶。
  if (gimbalInput) {
    const {tiltMin,tiltMax} = spec.gimbal
    gimbalInput.min = String(tiltMin)
    gimbalInput.max = String(tiltMax)
    const zeroPct = Math.max(0,Math.min(1,(0 - tiltMin) / Math.max(1,tiltMax - tiltMin)))
    if (gimbalBox) gimbalBox.style.setProperty('--rc-gimbal-zero',`${(zeroPct * 100).toFixed(1)}%`)
    paintZero = () => {
      if (gimbalZero) gimbalZero.style.top = `${(gimbalInput.offsetTop + zeroPct * gimbalInput.offsetHeight).toFixed(1)}px`
    }
    // 矮屏 / 竖屏会改滑杆高度，尺寸变了就重画刻线。
    window.addEventListener('resize',() => { if (root.isConnected) paintZero() })
    let dragging = false
    let wasCentered = false
    let centerToastAt = 0
    /** 拖到水平 0°（滑杆正中的那道刻线）时提示一下，离开再回来才会重新提示。 */
    const showCenter = (deg:number, announce:boolean) => {
      const near = Number.isFinite(deg) && Math.abs(deg) <= .75
      if (gimbalBox) gimbalBox.dataset.centered = near ? '1' : '0'
      if (gimbalCue) gimbalCue.textContent = near ? '水平 · 已回中' : '水平 0°'
      if (near && !wasCentered && announce && performance.now() - centerToastAt > 2200) {
        centerToastAt = performance.now()
        toast('云台已回中 · 水平 0°')
      }
      wasCentered = near
    }
    const endDrag = () => {
      if (!dragging) return
      dragging = false
      // 遥控面板已经被摘掉就别再回调业务层（监听挂在 window 上，可能晚一拍才来）。
      if (!root.isConnected) return
      handlers.gimbalEnd()
      showCenter(Number(gimbalInput.value),true)
    }
    gimbalInput.addEventListener('pointerdown',() => { dragging = true })
    gimbalInput.addEventListener('pointercancel',endDrag)
    // 手指滑出滑杆后 pointerup 落在 window 上，所以松手监听也挂 window；
    // 不挂 lostpointercapture —— 原生 range 会在按下时就捕获指针，时序不稳反而会提前结束拖动。
    window.addEventListener('pointerup',endDrag)
    window.addEventListener('pointercancel',endDrag)
    gimbalInput.addEventListener('input',() => {
      const deg = Number(gimbalInput.value)
      handlers.gimbal(deg,dragging)
      showCenter(deg,dragging)
    })
    showCenter(Number(gimbalInput.value),false)
  }

  // --- Touch sticks: drag inside the ring, release springs back to centre.
  //     中间那根 data-side="acro" 是特技翻滚摇杆：只翻姿态，不改位移。
  for (const pad of Array.from(root.querySelectorAll<HTMLElement>('.rc-stick'))) {
    const knob = pad.querySelector<HTMLElement>('i')!
    const side = pad.dataset.side as 'left' | 'right' | 'acro'
    let active = false
    const apply = (event:PointerEvent) => {
      const rect = pad.getBoundingClientRect()
      const radius = rect.width * .5 - 6
      let dx = (event.clientX - rect.left - rect.width * .5) / radius
      let dy = (event.clientY - rect.top - rect.height * .5) / radius
      const length = Math.hypot(dx,dy)
      if (length > 1) { dx /= length; dy /= length }
      knob.style.transform = `translate(${dx * radius}px,${dy * radius}px)`
      if (side === 'acro') handlers.acro({roll:round(dx),pitch:round(-dy)})
      else handlers.sticks(side === 'left'
        ? {yaw:round(dx),throttle:round(-dy)}
        : {roll:round(dx),pitch:round(-dy)})
    }
    pad.addEventListener('pointerdown',event => {
      active = true
      safeSetPointerCapture(pad,event.pointerId)
      apply(event)
      event.preventDefault()
    })
    pad.addEventListener('pointermove',event => { if (active) apply(event) })
    const release = () => {
      if (!active) return
      active = false
      knob.style.transform = 'translate(0,0)'
      if (side === 'acro') handlers.acro({...ACRO_CENTER})
      else handlers.sticks(side === 'left' ? {yaw:0,throttle:0} : {roll:0,pitch:0})
    }
    pad.addEventListener('pointerup',release)
    pad.addEventListener('pointercancel',release)
    pad.addEventListener('lostpointercapture',release)
  }

  // --- 傻瓜式: drag anywhere on the picture to look around (the professional RC flies with the
  //     sticks/keyboard instead, so it never shows a cursor). IDOK-526.
  const lookPad = root.querySelector<HTMLElement>('.rc-look')
  if (lookPad) {
    let looking = false
    let lastX = 0
    let lastY = 0
    lookPad.addEventListener('pointerdown',event => {
      looking = true
      lastX = event.clientX
      lastY = event.clientY
      safeSetPointerCapture(lookPad,event.pointerId)
      root.dataset.look = '1'
    })
    lookPad.addEventListener('pointermove',event => {
      if (!looking) return
      handlers.look((event.clientX - lastX) * LOOK_GAIN,(event.clientY - lastY) * LOOK_GAIN)
      lastX = event.clientX
      lastY = event.clientY
    })
    const stop = () => { if (looking) { looking = false; delete root.dataset.look } }
    lookPad.addEventListener('pointerup',stop)
    lookPad.addEventListener('pointercancel',stop)
    lookPad.addEventListener('lostpointercapture',stop)
  }

  // --- 键盘: the moment a key arrives, surface the key legend (touch users never see it).
  // 捕获阶段监听：飞行输入在 window 上也会拦 keydown，冒泡阶段可能被 stopImmediatePropagation 吞掉。
  window.addEventListener('keydown',event => {
    if (!root.isConnected || event.ctrlKey || event.metaKey || event.altKey) return
    const flying = /^(Key[WASDQEPVR]|Arrow(Up|Down|Left|Right)|Space|Escape)$/.test(event.code)
    if (!flying) return
    root.classList.add('kbd')
  }, true)

  /** IDOK-658: 每帧把飞行姿态画进中央那条横线；回到水平（正中间）时轻轻提示一下。 */
  function paintHorizon(roll:number, pitch:number) {
    if (!horizon || !horizonLine) return
    const r = Number.isFinite(roll) ? clamp(roll,-60,60) : 0
    const p = Number.isFinite(pitch) ? clamp(pitch,-45,45) : 0
    // 机身符号固定，地平线反向倾斜；抬头时地平线略微下移，幅度收住别跑出画面。
    const dy = Math.max(-18,Math.min(18,p * .9))
    horizonLine.style.transform = `translateY(${dy.toFixed(1)}px) rotate(${(-r).toFixed(1)}deg)`
    const level = Math.abs(r) < 1.2 && Math.abs(p) < 1.2
    const was = horizon.dataset.centered === '1'
    horizon.dataset.centered = level ? '1' : '0'
    horizon.dataset.side = r > 1.2 ? 'right' : r < -1.2 ? 'left' : 'flat'
    if (horizonTag) horizonTag.textContent = level ? '水平' : `${r > 0 ? '右倾' : '左倾'} ${Math.abs(r).toFixed(0)}°`
    if (level && !was) {
      horizon.classList.remove('settle')
      void horizon.offsetWidth   // 重启动画：每次从倾斜回到水平都提示一下
      horizon.classList.add('settle')
    }
  }

  function update(state:Telemetry, recording:boolean) {
    // 面板挂进文档后的第一帧才能量到滑杆几何，此刻把 0° 刻线放到位。
    if (!zeroPainted) { zeroPainted = true; paintZero() }
    if (batteryBar) {
      batteryBar.style.width = `${Math.max(0,Math.min(100,state.battery))}%`
      batteryBar.style.background = state.battery < 20 ? '#e0553f' : state.battery < 40 ? '#e0a63f' : '#5fd07a'
    }
    if (batteryText) {
      batteryText.textContent = simple
        ? `${state.battery.toFixed(0)}% · 剩 ${state.minutes.toFixed(0)} 分`
        : `${state.battery.toFixed(0)}%`
    }
    if (signalText) {
      signalText.textContent = `图传 ${state.signal}%`
      signalText.dataset.warn = state.signal < 30 ? '1' : '0'
    }
    if (timeText) {
      timeText.textContent = simple
        ? (state.phase === 'landed' ? '待飞' : `${state.phase === 'returning' ? '返航中 · ' : ''}${state.agl.toFixed(0)}m`)
        : clock(state.minutes)
    }
    if (readout) {
      readout.textContent = simple
        ? `${state.agl.toFixed(0)} m · ${state.distance.toFixed(0)} m · ${state.speedKmh} km/h`
        : telemetryLine(state)
    }
    if (tele) tele.textContent = simple ? '' : telemetryLine(state)
    if (status) status.textContent = simple ? '' : statusLine(state)
    if (gimbalValue) gimbalValue.textContent = `${state.gimbal > 0 ? '+' : ''}${state.gimbal}°`
    paintHorizon(state.roll,state.attitudePitch)
    const level = Math.max(1,Math.min(4,Math.round(state.signal / 25)))
    if (rcBars) rcBars.dataset.level = String(level)
    if (hdBars) hdBars.dataset.level = String(state.signal < 12 ? 1 : level)
    if (takeoff) takeoff.textContent = state.phase === 'landed' ? '起飞' : '降落'
    if (gimbalInput && document.activeElement !== gimbalInput) gimbalInput.value = String(state.gimbal)
    if (recording) mode = 'video'
    syncMode()
    root.dataset.phase = state.phase
  }

  function setRecording(on:boolean) {
    if (record) {
      record.classList.toggle('live',on)
      record.textContent = on ? '停止 ●' : '录像'
    }
    if (shutter) shutter.dataset.live = on ? '1' : '0'
    // 状态一变就写到根节点，别等下一帧 update() —— 软件渲染下一帧可能几秒后才来。
    root.dataset.rec = on ? '1' : '0'
    root.classList.toggle('rc-rec',on)
  }

  let toastTimer = 0
  function toast(text:string) {
    toastBox.textContent = text
    toastBox.classList.add('show')
    clearTimeout(toastTimer)
    toastTimer = window.setTimeout(() => toastBox.classList.remove('show'),2600)
  }

  return {root,update,setRecording,setReturning,setAvoid,setProximity,setHealth,setMounts,setFish,toast}
}

function round(value:number) { return Math.round(value * 100) / 100 }
function clamp(value:number, min:number, max:number) { return Math.max(min,Math.min(max,value)) }
const LOOK_GAIN = .0032

function clock(minutes:number) {
  const total = Math.max(0,Math.round(minutes * 60))
  const mm = Math.floor(total / 60)
  const ss = total % 60
  return `${mm}:${ss.toString().padStart(2,'0')}`
}

// DJI Fly style bottom line: H 高度 · D 距离 · H.S 水平速度 · V.S 垂直速度.
function telemetryLine(state:Telemetry) {
  return `H ${state.agl.toFixed(1)}m   D ${state.distance.toFixed(0)}m   H.S ${(state.speed).toFixed(1)}m/s   V.S ${state.vs > 0 ? '+' : ''}${state.vs.toFixed(1)}m/s`
}

function statusLine(state:Telemetry) {
  const load = state.load > 0 ? ` · 载重 ${state.load.toFixed(0)} kg · 限速 ${state.speedLimit.toFixed(0)} m/s` : '';
  if (state.phase === 'landed') return `准备起飞 · 定位正常${load}`;
  if (state.phase === 'takeoff') return `起飞中 · 自动爬升${load}`;
  if (state.phase === 'returning') return `自动返航中 · 请勿操作摇杆${load}`;
  if (state.phase === 'landing') return `降落中${load}`;
  return `悬停 · GNSS 18 · 图传 ${state.signal}%${load}`;
}

/** IDOK-658: 画面正中就是一条横线，两种遥控皮肤共用。横滚时倾斜、俯仰时上下微移，中心小竖线是固定机身符号。 */
function horizonMarkup() {
  return `
    <div class="rc-horizon" data-centered="1" data-side="flat" aria-label="姿态水平仪">
      <div class="rc-horizon-line"><i></i></div>
      <span class="rc-horizon-tag">水平</span>
    </div>`
}

function proMarkup(spec:DroneSpec) {
  return `
    <div class="rc-near-veil"></div>
    <div class="rc-near" data-side="front"></div><div class="rc-near" data-side="back"></div>
    <div class="rc-near" data-side="left"></div><div class="rc-near" data-side="right"></div>
    <div class="rc-topbar">
      <div class="rc-tb-l">
        <span class="rc-mode">N</span>
        <span class="rc-bars" data-kind="rc" data-level="4" title="遥控信号"><i></i><i></i><i></i><i></i></span>
        <span class="rc-bars" data-kind="hd" data-level="4" title="图传信号"><i></i><i></i><i></i><i></i></span>
        <span class="rc-gps" title="GNSS 卫星"><b></b>18</span>
        <span class="rc-hull" title="机身完整度">完整度 100%</span>
        <span class="rc-wet" hidden title="机内进水">进水 0%</span>
      </div>
      <div class="rc-tb-r">
        <span class="rc-batt"><i></i></span>
        <span class="rc-battval"></span>
        <span class="rc-time"></span>
      </div>
    </div>
    <div class="rc-status"></div>
    <div class="rc-rail rc-rail-l">
      <button class="rc-side" data-act="hangar" title="打开机库（换机）">机库</button>
      <button class="rc-side" data-act="rth" title="自动返航">返航</button>
      <button class="rc-side rc-avoid on" data-act="avoid" title="自动避障（点一下关掉）">避障</button>
    </div>
    <div class="rc-rail rc-rail-r">
      <button class="rc-side" data-act="photo" title="拍照">拍照</button>
      <button class="rc-side" data-act="record" title="录像">录像</button>
      <button class="rc-side" data-act="exit" title="退出遥控">退出</button>
    </div>
    <div class="rc-center">${horizonMarkup()}<div class="rc-reticle"></div></div>
    <div class="rc-obstacle" hidden><b>前方</b><span>—</span></div>
    <div class="rc-mounts" hidden>
      <div class="rc-mounts-head"><span class="rc-mounts-scan" aria-hidden="true"></span><b>附近可挂载</b><span class="rc-mounts-radius"></span><span class="rc-mounts-count"></span></div>
      <div class="rc-mount-list"></div>
      <button class="rc-mount-fish" type="button" hidden>空中垂钓</button>
    </div>
    <div class="rc-rth-banner" hidden><span class="rc-rth-dash"></span><b>返航中</b><span class="rc-rth-dist"></span><span class="rc-rth-dash"></span><button class="rc-rth-cancel" data-act="cancel" type="button">取消返航</button></div>
    <div class="rc-gimbal" title="云台俯仰">
      <b class="rc-gimbalval"></b>
      <input type="range" step=".5" aria-label="云台俯仰">
      <span>云台</span>
      <i class="rc-gimbal-zero" aria-hidden="true"></i>
      <em class="rc-gimbal-cue">水平 0°</em>
    </div>
    <div class="rc-hint">WASD 平移 · ↑↓ 升降 · ←→ 偏航 · Q/E 云台 · 空格 起降 · R 返航 · X 取消返航 · P 拍照 · V 录像 · T 目标 · B 自动飞</div>
    <div class="rc-bottom">
      <div class="rc-tele"></div>
      <div class="rc-bottom-mid">
        <div class="rc-modes">
          <button data-mode="photo" class="on">照片</button>
          <button data-mode="video">录像</button>
        </div>
        <button class="rc-shutter" aria-label="快门"><i></i></button>
      </div>
      <button class="rc-takeoff" data-act="takeoff">起飞</button>
    </div>
    <div class="rc-sticks"><div class="rc-stick" data-side="left"><i></i></div><div class="rc-stick rc-acro" data-side="acro" aria-label="特技翻滚摇杆"><i></i><span class="rc-acro-label">翻滚</span></div><div class="rc-stick" data-side="right"><i></i></div></div>`
}

function simpleMarkup(spec:DroneSpec) {
  return `
    <div class="rc-near-veil"></div>
    <div class="rc-near" data-side="front"></div><div class="rc-near" data-side="back"></div>
    <div class="rc-near" data-side="left"></div><div class="rc-near" data-side="right"></div>
    <div class="rc-top">
      <span class="rc-model">${spec.name}</span>
      <span class="rc-batt"><i></i></span>
      <span class="rc-battval"></span>
      <span class="rc-hull" title="机身完整度">完整度 100%</span>
      <span class="rc-wet" hidden title="机内进水">进水 0%</span>
    </div>
    <div class="rc-center">${horizonMarkup()}<div class="rc-reticle"></div></div>
    <div class="rc-rth-banner" hidden><span class="rc-rth-dash"></span><b>返航中</b><span class="rc-rth-dist"></span><span class="rc-rth-dash"></span><button class="rc-rth-cancel" data-act="cancel" type="button">取消返航</button></div>
    <div class="rc-look" aria-hidden="true"></div>
    <div class="rc-readout"></div>
    <div class="rc-obstacle" hidden><b>前方</b><span>—</span></div>
    <div class="rc-mounts" hidden>
      <div class="rc-mounts-head"><span class="rc-mounts-scan" aria-hidden="true"></span><b>附近可挂载</b><span class="rc-mounts-radius"></span><span class="rc-mounts-count"></span></div>
      <div class="rc-mount-list"></div>
      <button class="rc-mount-fish" type="button" hidden>空中垂钓</button>
    </div>
    <div class="rc-sticks"><div class="rc-stick" data-side="left"><i></i></div><div class="rc-stick" data-side="right"><i></i></div></div>
    <div class="rc-actions">
      <button data-act="exit">退出</button>
      <button data-act="record">录像</button>
      <button data-act="takeoff" class="rc-big">起飞</button>
      <button data-act="photo">拍照</button>
    </div>
    <pre class="rc-alt"></pre><pre class="rc-speed"></pre><div class="rc-compass"></div>
    <span class="rc-signal"></span><span class="rc-time"></span>`
}

export type {Telemetry}