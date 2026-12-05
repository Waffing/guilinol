import {registerFarProp} from '../far-props'
import * as THREE from 'three'
import {hits} from '../input/keymap'
import {shareAtmosphere} from '../look/atmosphere'
import {isGlobalHotkeyBlocked, isModalOrOverlayOpen} from '../walk/input-guard'
import {RIDE_SOUND_EVENT, VOLUME_EVENT, masterVolume, rideSoundMuted} from '../walk/ride-sound-pref'
import {ceremonyButton} from './dock'
import {ANTHEM, BUTTON_RANGE, FLAG_HEIGHT, FLAG_UP, FLAG_WIDTH, POLE, STARS, flagHeight, raiseAt, starPoints} from './layout'

/** Beyond this the flag isn't worth drawing; the anthem fades out on the way and the ceremony ends quietly. */
const SOUND_NEAR = 25, SOUND_FAR = 160

function flagTexture() {
  const canvas = document.createElement('canvas')
  canvas.width = 768
  canvas.height = 512
  const ctx = canvas.getContext('2d')!, k = canvas.width / 30
  ctx.fillStyle = '#ee1c25'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#ffff00'
  for (const star of STARS) {
    ctx.beginPath()
    for (const [x, y] of starPoints(star)) ctx.lineTo(x * k, y * k)
    ctx.fill()
  }
  const texture = new THREE.CanvasTexture(canvas)
  texture.colorSpace = THREE.SRGBColorSpace
  texture.anisotropy = 8
  return texture
}

function flagMesh() {
  const time = {value: 0}
  const map = flagTexture()
  // A little of its own colour keeps the flag readable at night, as if floodlit.
  const material = new THREE.MeshLambertMaterial({map, side: THREE.DoubleSide, emissive: 0xffffff, emissiveMap: map, emissiveIntensity: 0.3})
  material.onBeforeCompile = (shader) => {
    shareAtmosphere(shader)
    shader.uniforms.uFlagTime = time
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
uniform float uFlagTime;
// out from the hoist (u 0..1): two travelling ripples that grow towards the fly, plus a slow droop
vec3 flagWave(vec2 uvw){
  float u = uvw.x, v = uvw.y - 0.5, t = uFlagTime;
  float gust = 0.82 + 0.18 * sin(t * 0.6) * sin(t * 0.37 + 1.0);
  float a = u * 8.2 - t * 4.6 + v * 1.4, b = u * 15.0 - t * 7.9 - v * 2.2;
  float z = u * gust * (0.24 * sin(a) + 0.06 * sin(b)) + 0.1 * u * u * sin(t * 0.9);
  float x = u * ${FLAG_WIDTH.toFixed(2)} * (0.985 - 0.035 * u * gust);
  float y = v * ${FLAG_HEIGHT.toFixed(2)} - u * u * (0.34 - 0.2 * gust) + u * 0.035 * sin(t * 3.1 + u * 5.0);
  return vec3(x, y, z);
}`)
      .replace('#include <beginnormal_vertex>', `vec3 objectNormal;
{ vec3 p0 = flagWave(uv), du = flagWave(uv + vec2(0.012, 0.0)) - p0, dv = flagWave(uv + vec2(0.0, 0.02)) - p0;
  objectNormal = normalize(cross(du, dv)); }`)
      .replace('#include <begin_vertex>', 'vec3 transformed = flagWave(uv);')
  }
  material.customProgramCacheKey = () => 'national-flag'
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, 36, 14), material)
  mesh.name = 'national-flag'
  mesh.userData.noShadowCast = true // the depth pass would draw the unwaved plane
  mesh.frustumCulled = false
  return {mesh, time, material, map}
}

/** The flag on the square's pole, its wind, and the 升旗 button that raises it to the anthem. */
export function centralSquareFlag(scene: THREE.Scene, verify = false) {
  const {mesh, time} = flagMesh()
  const group = new THREE.Group()
  group.name = 'central-square-flag'
  group.position.set(POLE.x, 0, POLE.z)
  // Across the square, hoist on the left for people on the plaza side; the wind wanders a little.
  const heading = Math.atan2(0.938, 0.346)
  mesh.position.set(0, FLAG_UP, 0)
  group.add(mesh)
  const rope = new THREE.Mesh(
    new THREE.CylinderGeometry(0.012, 0.012, POLE.top - POLE.foot - 1.2, 5),
    new THREE.MeshLambertMaterial({color: 0xd8d4c8}),
  )
  rope.position.set(0.17, (POLE.top + POLE.foot + 1.0) / 2, 0)
  const ball = new THREE.Mesh(new THREE.SphereGeometry(0.2, 14, 10), new THREE.MeshLambertMaterial({color: 0xd9a63a}))
  ball.position.y = POLE.top + 0.16
  group.add(rope, ball)
  registerFarProp(group, {hideBeyond: 300, showWithin: 260})
  scene.add(group)

  let raising = false, clock = 0, started = 0, distance = Infinity, player: {x: number; y: number; z: number} | undefined
  let audio: HTMLAudioElement | undefined, sounding = false
  const button = ceremonyButton('升国旗', 'F', raise)

  function volume() {
    if (!audio) return
    const fade = 1 - THREE.MathUtils.smoothstep(distance, SOUND_NEAR, SOUND_FAR)
    audio.muted = rideSoundMuted() || masterVolume() <= 0 || fade <= 0
    audio.volume = THREE.MathUtils.clamp(masterVolume() * fade, 0, 1)
  }
  function raise() {
    if (raising || !button.visible) return
    raising = true
    sounding = false
    started = clock
    audio ??= new Audio(ANTHEM.file)
    audio.currentTime = 0
    volume()
    // A blocked or missing recording still raises the flag, on the recording's clock.
    audio.play().then(() => (sounding = true)).catch((error) => console.warn('anthem unavailable', error))
  }
  function finish() {
    raising = false
    sounding = false
    audio?.pause()
    mesh.position.y = FLAG_UP
  }
  addEventListener('keydown', (event) => {
    if (event.repeat || !hits(event.code, 'interact') || isGlobalHotkeyBlocked(event.target) || !button.visible) return
    // the interaction button owns the key whenever it is on screen
    const action = document.querySelector<HTMLElement>('.vehicle-action')
    if (action && !action.hidden && action.offsetParent !== null) return
    raise()
  })
  addEventListener(VOLUME_EVENT, volume)
  addEventListener(RIDE_SOUND_EVENT, volume)
  document.addEventListener('visibilitychange', () => {
    if (!raising || !audio) return
    if (document.hidden) audio.pause()
    else if (sounding) void audio.play().catch(() => {})
  })

  return {
    tick(dt: number, at: {x: number; y: number; z: number} | undefined, _eye: THREE.Vector3, onFoot: boolean) {
      player = at
      const step = Math.min(0.1, Math.max(0, dt))
      clock += step
      distance = player ? Math.hypot(player.x - POLE.x, player.z - POLE.z) : Infinity
      const near = !!player && onFoot && distance < BUTTON_RANGE && Math.abs(player.y - POLE.foot) < 4
      button.show(near && !isModalOrOverlayOpen())
      button.label(raising ? '升旗中' : '升国旗', raising)
      if (raising) {
        volume()
        if (distance > SOUND_FAR) finish()
        else {
          const seconds = sounding && audio ? audio.currentTime : clock - started
          mesh.position.y = flagHeight(raiseAt(seconds))
          if (seconds >= ANTHEM.end || audio?.ended) {
            mesh.position.y = FLAG_UP
            if (!sounding || audio?.ended) finish()
          }
        }
      }
      if (!group.visible) return
      time.value += step
      mesh.rotation.y = heading + 0.14 * Math.sin(clock * 0.21) + 0.06 * Math.sin(clock * 0.53)
      mesh.position.x = 0.15 * Math.cos(mesh.rotation.y)
      mesh.position.z = -0.15 * Math.sin(mesh.rotation.y)
    },
    ...(verify ? {probe: () => ({raising, sounding, y: mesh.position.y, distance, button: button.visible, time: audio?.currentTime ?? 0})} : {}),
  }
}
