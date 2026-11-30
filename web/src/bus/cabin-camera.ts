/**
 * 公交车厢内第一人称观景相机（IDOK-639 M2 实机精修）。
 *
 * 默认进入第一视角时自然朝向所在侧大车窗外风景，玩家拖动鼠标/滑屏可自由环顾窗外桂林山水与车厢内饰。
 * 取景：眼点在坐垫上方 0.76m、向走道内收 8cm（距窗玻璃约 0.5m），默认微抬头 ~3°；
 * BUS_SEATS.windowYawBias（前排 52°、中排 53°、R3 57°）把窗立柱推到画面边缘 15% 内，整扇车窗铺满画面；
 * L3 用 windowYawBias 6° + windowPitchBias 4.6° 同时取到车窗与中舱报站屏。
 * 扶手杆 / 吊环已外移到眼点外侧，抬头看前顶 / 中舱报站屏无遮挡。
 */
import * as THREE from 'three'

const _eyePos = new THREE.Vector3()
const _localEuler = new THREE.Euler(0, 0, 0, 'YXZ')
const _localQuat = new THREE.Quaternion()

export function placeBusCabinCamera(
  camera: THREE.PerspectiveCamera,
  seatAnchor: THREE.Object3D,
  seatSide: -1 | 1,
  yaw: number,
  pitch: number,
  busQuaternion: THREE.Quaternion,
  windowYawBias: number,
  windowPitchBias = 0,
): void {
  // Seated passenger eye position above seat cushion, nudged slightly inward from glass to prevent near-plane clip.
  _eyePos.set(seatSide * 0.08, 0.76, 0.02)
  seatAnchor.localToWorld(_eyePos)
  camera.position.copy(_eyePos)

  // Neutral yaw = 0 faces slightly out the passenger's window; player can look freely ~155° left/right across window & aisle.
  const wrappedYaw = Math.atan2(Math.sin(yaw), Math.cos(yaw))
  const headYaw = THREE.MathUtils.clamp(wrappedYaw, -2.55, 2.55)
  // +0.05 rad 微抬头：窗上沿与顶部报站屏入画，窗台不压画面下缘；windowPitchBias 为座位级额外抬头。
  const headPitch = THREE.MathUtils.clamp(0.05 + windowPitchBias - (pitch - 0.34), -0.68, 0.62)

  // In bus frame (+Z forward, -X right), Three.js camera looks along -Z, so rotation.y = Math.PI looks forward (+Z).
  _localEuler.set(headPitch, Math.PI + windowYawBias + headYaw, 0, 'YXZ')
  _localQuat.setFromEuler(_localEuler)
  camera.quaternion.copy(busQuaternion).multiply(_localQuat)
}
