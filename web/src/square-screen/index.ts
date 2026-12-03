import * as THREE from 'three'
import {shareAtmosphere} from '../look/atmosphere'
import {RIDE_SOUND_EVENT, VOLUME_EVENT, masterVolume, rideSoundMuted} from '../walk/ride-sound-pref'
import {LOOP, RANGE, SCREEN, SCREEN_GAIN, SCREEN_LIFT, frontDistance, loopDrift, loopPosition, soundFade} from './layout'

type Point = {x: number; y: number; z: number}

/**
 * IDOK-835: the gymnasium's LED wall on 中心广场 plays our own 72 s loop (scripts/square-screen/make_video.py).
 *
 * Cost control, since a stuck square was the one thing the request ruled out:
 * - the video file is only requested once someone comes within `RANGE.play` in front of the screen;
 * - it decodes only while that holds and the page is visible and the frame loop is running, otherwise it pauses
 *   (a paused video uploads nothing; the plane keeps its last frame) and far away the decoder is released;
 * - phones and the low preset get the 528 x 240 encode;
 * - nothing goes over the game server: the loop is clocked off wall time, so everyone sees the same moment.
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

  let video: HTMLVideoElement | undefined, texture: THREE.VideoTexture | undefined
  let wanted = false, playing = false, released = false, lastTick = 0, listenerDistance = Infinity
  let unlocked = navigator.userActivation?.hasBeenActive ?? true
  const frustum = new THREE.Frustum(), viewProjection = new THREE.Matrix4(), box = new THREE.Box3().setFromObject(mesh)

  function ensureVideo() {
    if (video) {
      if (released) {
        video.src = options.lowRes ? LOOP.lo : LOOP.hi
        released = false
      }
      return video
    }
    video = document.createElement('video')
    video.src = options.lowRes ? LOOP.lo : LOOP.hi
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
    material.map = texture
    material.color.setScalar(0.88)
    material.needsUpdate = true
    return video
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
    void v.play().catch((error: unknown) => {
      // Sound without a gesture yet: play silently, and turn it up after the next tap or key.
      if (error instanceof DOMException && error.name === 'NotAllowedError' && !v.muted) {
        unlocked = false
        v.muted = true
        void v.play().catch(() => {})
      }
    })
  }

  function stop() {
    if (video && !video.paused) video.pause()
  }

  const unlock = () => { if (!unlocked) { unlocked = true; volume() } }
  addEventListener('pointerdown', unlock, {passive: true})
  addEventListener('keydown', unlock)
  addEventListener(VOLUME_EVENT, volume)
  addEventListener(RIDE_SOUND_EVENT, volume)
  document.addEventListener('visibilitychange', () => { if (document.hidden) stop() })
  // The frame loop returns early while paused or in a menu, so it can't be trusted to stop the sound itself.
  setInterval(() => { if (wanted && performance.now() - lastTick > 700) { wanted = false; stop() } }, 500)

  return {
    tick(listener: Point | undefined, camera: THREE.Camera, blocked: boolean) {
      lastTick = performance.now()
      const eye = camera.position
      const eyeDistance = Math.hypot(eye.x - center.x, eye.z - center.z)
      mesh.visible = eyeDistance < RANGE.draw && !blocked
      const at = listener ?? eye
      listenerDistance = frontDistance(at.x, at.z) > -2 ? Math.hypot(at.x - center.x, at.y - center.y, at.z - center.z) : Infinity
      let want = mesh.visible && eyeDistance < playRange && frontDistance(eye.x, eye.z) > 0 && !document.hidden
      if (want) {
        viewProjection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
        frustum.setFromProjectionMatrix(viewProjection)
        // out of view but in earshot keeps playing, so the sound doesn't drop when you turn around
        want = frustum.intersectsBox(box) || listenerDistance < RANGE.soundFar
      }
      wanted = want
      if (want) {
        if (!video || video.paused) start()
        else volume()
      } else {
        stop()
        if (video && !released && eyeDistance > RANGE.release) {
          video.removeAttribute('src')
          video.load()
          released = true
        }
      }
    },
    ...(options.verify ? {probe: () => ({
      visible: mesh.visible, wanted, playing, released, src: video?.currentSrc ?? '', time: video?.currentTime ?? 0,
      muted: video?.muted ?? true, volume: video?.volume ?? 0, listenerDistance, ready: video?.readyState ?? 0,
      expected: loopPosition(Date.now(), video?.duration || LOOP.length),
    })} : {}),
  }
}
