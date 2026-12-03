import * as THREE from 'three'
import {SCREEN_VIDEOS, normalizeScreen, screenDefaults, screenVideo, type ScreenState} from '../../../lib/square-screen'
import {ceremonyButton} from '../flag/dock'
import {hits} from '../input/keymap'
import {shareAtmosphere} from '../look/atmosphere'
import {isAdminUserFromDom, isGlobalHotkeyBlocked, isModalOrOverlayOpen} from '../walk/input-guard'
import {RIDE_SOUND_EVENT, VOLUME_EVENT, masterVolume, rideSoundMuted} from '../walk/ride-sound-pref'
import {ADMIN_RANGE, RANGE, SCREEN, SCREEN_GAIN, SCREEN_LIFT, STATE_POLL_MS, frontDistance, loopDrift, loopPosition, soundFade} from './layout'
import './panel.css'

type Point = {x: number; y: number; z: number}

/**
 * IDOK-835: the gymnasium's LED wall on 中心广场 plays our own videos (lib/square-screen.ts, public/square-screen/).
 * Admins standing in front of it get 设置大屏: pick the video and switch the screen on or off; everyone near the square
 * picks the change up within STATE_POLL_MS.
 *
 * Cost control, since a stuck square was the one thing the request ruled out:
 * - the video file is only requested once someone comes within `RANGE.play` in front of the screen;
 * - it decodes only while that holds and the page is visible and the frame loop is running, otherwise it pauses
 *   (a paused video uploads nothing; the plane keeps its last frame) and far away the decoder is released;
 * - phones and the low preset get the low-resolution encode;
 * - the game server only answers a tiny state read; the loop is clocked off wall time, so everyone sees the same moment.
 */
export function centralSquareScreen(scene: THREE.Scene, options: {lowRes: boolean; verify?: boolean}) {
  const playRange = options.lowRes ? RANGE.playMobile : RANGE.play
  const center = new THREE.Vector3(SCREEN.x + SCREEN.nx * SCREEN_LIFT, SCREEN.y, SCREEN.z + SCREEN.nz * SCREEN_LIFT)
  const material = new THREE.MeshBasicMaterial({color: 0x111417, toneMapped: false})
  material.onBeforeCompile = shareAtmosphere
  material.customProgramCacheKey = () => 'square-screen'
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(SCREEN.width, SCREEN.height), material)
  mesh.name = 'central-square-screen'
  mesh.position.copy(center)
  mesh.rotation.y = Math.atan2(SCREEN.nx, SCREEN.nz)
  mesh.userData.noShadowCast = true
  mesh.visible = false
  mesh.updateMatrixWorld(true)
  scene.add(mesh)

  let state: ScreenState = screenDefaults, polledAt = -Infinity, polling = false, known = false, edits = 0
  let video: HTMLVideoElement | undefined, texture: THREE.VideoTexture | undefined
  let wanted = false, playing = false, released = true, lastTick = 0, listenerDistance = Infinity
  let unlocked = navigator.userActivation?.hasBeenActive ?? true
  const frustum = new THREE.Frustum(), viewProjection = new THREE.Matrix4(), box = new THREE.Box3().setFromObject(mesh)

  const source = () => {
    const chosen = screenVideo(state.video) ?? SCREEN_VIDEOS[0]
    return './' + (options.lowRes ? chosen.lo : chosen.hi)
  }

  function ensureVideo() {
    if (!video) {
      video = document.createElement('video')
      video.loop = true
      video.muted = true
      video.playsInline = true
      video.preload = 'auto'
      video.setAttribute('playsinline', '')
      video.setAttribute('webkit-playsinline', '')
      video.addEventListener('playing', () => { playing = true; sync() })
      video.addEventListener('pause', () => { playing = false })
      video.addEventListener('loadedmetadata', sync)
      texture = new THREE.VideoTexture(video)
      texture.colorSpace = THREE.SRGBColorSpace
      texture.anisotropy = 4
    }
    if (released) {
      video.src = source()
      released = false
    }
    return video
  }

  /** Stop decoding and forget the file; the plane goes back to the dark panel until the next start. */
  function release() {
    if (!video || released) return
    video.pause()
    video.removeAttribute('src')
    video.load() // also drops the queued 'pause' event, so say it here
    playing = false
    released = true
    blank()
  }
  function blank() {
    if (!material.map) return
    material.map = null
    material.color.setHex(0x111417)
    material.needsUpdate = true
  }
  function show() {
    if (released || material.map === texture || !texture) return // switched off while play() was pending
    material.map = texture
    material.color.setScalar(0.88)
    material.needsUpdate = true
  }

  function sync() {
    if (!video || !(video.duration > 0)) return
    const target = loopPosition(Date.now(), video.duration)
    if (loopDrift(video.currentTime, target, video.duration) > 1.2) video.currentTime = target
  }

  function volume() {
    if (!video) return
    const fade = soundFade(listenerDistance)
    video.muted = !unlocked || rideSoundMuted() || masterVolume() <= 0 || fade <= 0
    video.volume = THREE.MathUtils.clamp(masterVolume() * SCREEN_GAIN * fade, 0, 1)
  }

  function start() {
    const v = ensureVideo()
    volume()
    void v.play().then(show).catch((error: unknown) => {
      // Sound without a gesture yet: play silently, and turn it up after the next tap or key.
      if (error instanceof DOMException && error.name === 'NotAllowedError' && !v.muted) {
        unlocked = false
        v.muted = true
        void v.play().then(show).catch(() => {})
      }
    })
  }

  function stop() {
    if (video && !video.paused) video.pause()
  }

  function apply(next: ScreenState) {
    const changed = next.video !== state.video || next.power !== state.power
    state = next
    if (!changed) return
    // a new video or a power change starts over from the file; tick() restarts it if it's still wanted
    release()
  }

  async function poll() {
    if (polling) return
    polling = true
    polledAt = performance.now()
    const asked = edits
    try {
      const response = await fetch('/api/square-screen', {signal: AbortSignal.timeout(5000)})
      const next = response.ok ? normalizeScreen(await response.json()) : undefined
      // an answer that left before this admin's own save would undo it on screen
      if (next && asked === edits) apply(next)
    } catch { /* keep the last state; the next poll retries */ } finally { polling = false; known = true }
  }

  const unlock = () => { if (!unlocked) { unlocked = true; volume() } }
  addEventListener('pointerdown', unlock, {passive: true})
  addEventListener('keydown', unlock)
  addEventListener(VOLUME_EVENT, volume)
  addEventListener(RIDE_SOUND_EVENT, volume)
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop() })
  // The frame loop returns early while paused or in a menu, so it can't be trusted to stop the sound itself.
  setInterval(() => { if (wanted && performance.now() - lastTick > 700) { wanted = false; stop() } }, 500)

  // ---- 设置大屏 (admins only) ----
  const panel = adminPanel(() => state, (next) => { edits++; apply(next) })
  const button = ceremonyButton('设置大屏', 'F', () => panel.open())
  addEventListener('keydown', (event) => {
    if (event.repeat || !hits(event.code, 'interact') || isGlobalHotkeyBlocked(event.target) || !button.visible) return
    const action = document.querySelector<HTMLElement>('.vehicle-action')
    if (action && !action.hidden && action.offsetParent !== null) return
    panel.open()
  })

  void poll()

  return {
    tick(listener: Point | undefined, camera: THREE.Camera, blocked: boolean, onFoot = false) {
      lastTick = performance.now()
      const eye = camera.position
      const eyeDistance = Math.hypot(eye.x - center.x, eye.z - center.z)
      const near = eyeDistance < RANGE.draw && !blocked
      if (near && performance.now() - polledAt > STATE_POLL_MS) void poll()
      mesh.visible = near
      const at = listener ?? eye
      const front = frontDistance(at.x, at.z)
      listenerDistance = front > -2 ? Math.hypot(at.x - center.x, at.y - center.y, at.z - center.z) : Infinity
      button.show(!!listener && onFoot && front > 0 && front < ADMIN_RANGE && listenerDistance < ADMIN_RANGE + 10
        && isAdminUserFromDom() && !isModalOrOverlayOpen())
      // `known`: don't flash a screen that is switched off before the first state read answers
      let want = known && state.power && near && eyeDistance < playRange && frontDistance(eye.x, eye.z) > 0 && !document.hidden
      if (want) {
        viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        frustum.setFromProjectionMatrix(viewProjection)
        // out of view but in earshot keeps playing, so the sound doesn't drop when you turn around
        want = frustum.intersectsBox(box) || listenerDistance < RANGE.soundFar
      }
      wanted = want
      if (want) {
        if (!video || video.paused || released) start()
        else volume()
      } else {
        stop()
        if (!state.power || eyeDistance > RANGE.release) release()
      }
    },
    ...(options.verify ? {probe: () => ({
      visible: mesh.visible, wanted, playing, released, src: video?.currentSrc ?? '', time: video?.currentTime ?? 0,
      muted: video?.muted ?? true, volume: video?.volume ?? 0, listenerDistance, ready: video?.readyState ?? 0,
      expected: loopPosition(Date.now(), video?.duration || 72), state, adminButton: button.visible, lit: !!material.map,
    }), poll} : {}),
  }
}

/** The 设置大屏 dialog: power and video, saved for everyone through /api/admin/square-screen. */
function adminPanel(current: () => ScreenState, apply: (state: ScreenState) => void) {
  let dialog: HTMLDialogElement | undefined
  function build() {
    const d = document.createElement('dialog')
    d.className = 'screen-panel'
    d.innerHTML = `<form method="dialog">
  <div class="screen-head"><h2>中心广场大屏</h2><p>改动会同步给广场上的所有玩家（半分钟内）</p></div>
  <fieldset class="screen-power"><legend>电源</legend>
    <label><input type="radio" name="power" value="on"><span>开机</span></label>
    <label><input type="radio" name="power" value="off"><span>关机</span></label>
  </fieldset>
  <fieldset class="screen-videos"><legend>片源</legend></fieldset>
  <p class="screen-error" role="alert" hidden></p>
  <div class="screen-actions"><button type="button" class="screen-cancel">取消</button><button type="submit" class="screen-save">保存</button></div>
</form>`
    const list = d.querySelector('.screen-videos')!
    for (const video of SCREEN_VIDEOS) {
      const label = document.createElement('label')
      const input = document.createElement('input')
      input.type = 'radio'
      input.name = 'video'
      input.value = video.id
      const title = document.createElement('span')
      title.textContent = video.title
      const length = document.createElement('small')
      length.textContent = `${Math.floor(video.seconds / 60)}:${String(video.seconds % 60).padStart(2, '0')}`
      label.append(input, title, length)
      list.append(label)
    }
    const form = d.querySelector('form')!, error = d.querySelector<HTMLElement>('.screen-error')!, save = d.querySelector<HTMLButtonElement>('.screen-save')!
    d.querySelector('.screen-cancel')!.addEventListener('click', () => d.close())
    form.addEventListener('submit', async (event) => {
      event.preventDefault()
      const data = new FormData(form)
      const body = {power: data.get('power') === 'on', video: String(data.get('video') ?? '')}
      save.disabled = true
      error.hidden = true
      try {
        const response = await fetch('/api/admin/square-screen', {method: 'PUT', headers: {'content-type': 'application/json'}, body: JSON.stringify(body)})
        if (!response.ok) throw Error(response.status === 403 || response.status === 401 ? '只有管理员可以设置大屏' : `保存失败（${response.status}）`)
        apply(normalizeScreen(await response.json()))
        d.close()
      } catch (failure) {
        error.textContent = failure instanceof Error && failure.message ? failure.message : '保存失败，请稍后再试'
        error.hidden = false
      } finally { save.disabled = false }
    })
    document.body.append(d)
    return d
  }
  return {
    open() {
      if (!isAdminUserFromDom()) return
      dialog ??= build()
      if (dialog.open) return
      const state = current()
      dialog.querySelectorAll<HTMLInputElement>('input[name=power]').forEach((input) => { input.checked = (input.value === 'on') === state.power })
      dialog.querySelectorAll<HTMLInputElement>('input[name=video]').forEach((input) => { input.checked = input.value === state.video })
      dialog.querySelector<HTMLElement>('.screen-error')!.hidden = true
      dialog.showModal()
    },
  }
}
