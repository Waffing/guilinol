import {HALL_DOORS} from '../airport-hall/frame'
import {TIANYUAN_SITE} from '../mifen/shop-mesh'
import {SITE as DRINKS_SITE, shopLocalToWorld} from '../drinks/site'
import {spots} from '../play/spots'
import * as T from 'three'
import {TOUCHDOWN, landing, type Runway} from './runway'
import {WINDOW_Z0} from '../airliner'
import type {CameraPose, Shot, ShotContext, Vec3} from './director'

// The arrival film's shot list (IDOK-1076, reworked in IDOK-1060): a dusk tour of the city — the Li River and the karst,
// 象鼻山, 十字街's crowd, a rice-noodle shop and a tea shop — then the flight you are on: you at your window seat seen from
// outside the airliner, the approach, touchdown on Liangjiang's real runway, the roll-out with reversers, and T2 arrivals,
// where the game picks up. 60.6 s, the length of the music. Every camera is a pure function of the shot's progress t.
// IDOK-1060 (Rock): every city shot moves differently — crane-down reveal, orbit, an overhead spin, crane into a door,
// a sideways truck — and the window shot is filmed from outside, looking in at the player (GTA Online style).

const ease = (x: number) => x * x * (3 - 2 * x)
const lerp = (a: number, b: number, k: number) => a + (b - a) * k
const v = (x: number, y: number, z: number): Vec3 => ({x, y, z})
const mix = (a: Vec3, b: Vec3, k: number) => v(lerp(a.x, b.x, k), lerp(a.y, b.y, k), lerp(a.z, b.z, k))

/** Liangjiang's runway as fitted from the 2026-12 world pack; used when the pack in use has no airport props. */
export const FALLBACK_RUNWAY: Runway = {cx: -26221.8, cz: 6639.8, elevation: 164.7, ux: -0.08735, uz: 0.99618, halfLength: 1590, halfWidth: 23,
  thresholdX: -26221.8 + 0.08735 * 1590, thresholdZ: 6639.8 - 0.99618 * 1590}

const spot = (id: string) => spots.find(s => s.id === id)!

export function arrivalShots(rw: Runway): Shot[] {
  const elephant = spot('elephant'), crossing = spot('crossing')
  const [hillX, hillZ] = elephant.at!
  const [mx, my, mz] = TIANYUAN_SITE.position
  const [fx, , fz] = TIANYUAN_SITE.forwardWorld
  const [tx, , tz] = TIANYUAN_SITE.teleportPos
  const [lx, ly, lz] = TIANYUAN_SITE.teleportLookAt
  const teaOut = shopLocalToWorld(DRINKS_SITE, 0.6, 11)
  const door = HALL_DOORS[2]!
  // Where the airliner is at a moment of the landing, as a shot anchor (the ground under it).
  const under = (s: number, aerial = false) => {
    const p = landing(rw, s)
    return {x: p.x, z: p.z, aerial, ground: aerial ? undefined : rw.elevation}
  }
  // Runway frame: along the landing direction and to its right.
  const onRunway = (along: number, right: number, up: number) =>
    v(rw.thresholdX + rw.ux * along - rw.uz * right, rw.elevation + up, rw.thresholdZ + rw.uz * along + rw.ux * right)

  /** Pose the airliner for this frame and return its landing state. */
  const fly = (ctx: ShotContext, s: number) => {
    const state = ctx.landing(s)!
    ctx.poseJet(state)
    return state
  }
  const local = (ctx: ShotContext, x: number, y: number, z: number) => {
    const p = ctx.jet.local(x, y, z)
    return v(p.x, p.y, p.z)
  }

  const head = new T.Vector3()
  /** The seated player's face in airliner-local space (a fixed seat point until the figure has loaded). */
  const faceLocal = (ctx: ShotContext) => {
    const figure = ctx.player()
    // The rig's joints are pose handles; the head bone itself is found by name.
    const joint = figure?.getObjectByName('head') ?? figure?.getObjectByName('Head')
    if (!joint) return v(-1.38, 4.5, -0.1)
    ctx.jet.root.updateMatrixWorld(true)
    joint.getWorldPosition(head)
    ctx.jet.root.worldToLocal(head)
    return v(head.x, head.y + 0.08, head.z)
  }

  return [
    // 1 · above the Li River at sunset, drifting north over the water toward downtown and the karst beyond.
    {id: 'aerial', seconds: 6, anchor: {x: hillX + 60, z: hillZ - 500, aerial: true}, hour: [17.9, 18.05],
      caption: {title: '欢迎来到桂林', sub: '漓江 · 喀斯特峰林'},
      // Crane: looking almost straight down at the river, then tilting up and sinking to reveal downtown and the peaks.
      camera: (t, ctx): CameraPose => {
        const k = ease(t)
        const pos = v(hillX + 240 - 70 * k, ctx.base + 360 - 150 * k, hillZ + 1180 - 260 * k)
        const down = v(hillX + 200, ctx.base, hillZ + 1000), far = v(hillX - 40, ctx.base + 40, hillZ - 900)
        return {pos, look: mix(down, far, ease(Math.min(1, t * 1.25))), fov: lerp(58, 48, k)}
      }},
    // 2 · 象鼻山 from the bank: the trunk dipping into the river.
    {id: 'elephant', seconds: 4.5, anchor: {x: hillX, z: hillZ}, hour: 18.2,
      caption: {title: '象鼻山', sub: '桂林城徽 · 水月洞'},
      // Orbit: low over the water, circling the hill so the trunk and the moon cave turn toward the camera.
      camera: (t, ctx): CameraPose => {
        const k = ease(t)
        const dx = elephant.x - hillX, dz = elephant.z - hillZ
        const a = Math.atan2(dz, dx) + lerp(-0.2, 0.14, k), r = Math.hypot(dx, dz) * lerp(0.9, 0.82, k)
        return {pos: v(hillX + Math.cos(a) * r, ctx.base + lerp(9, 4.5, k), hillZ + Math.sin(a) * r), look: v(hillX, ctx.base + 18, hillZ), fov: 46}
      }},
    // 3 · 十字街 from straight above: the junction turning slowly under the camera as it sinks, cars and walkers crossing.
    {id: 'crossing', seconds: 5, anchor: {x: crossing.x, z: crossing.z}, npc: {x: crossing.x + 20, z: crossing.z + 10}, people: true, hour: 18.1,
      caption: {title: '十字街', sub: '桂林城中心 · 华灯初上'},
      camera: (t, ctx): CameraPose => {
        const k = ease(t), a = lerp(-0.35, 0.3, t), r = lerp(14, 9, k), cx = crossing.x + 8, cz = crossing.z + 8
        return {pos: v(cx + Math.cos(a) * r, ctx.base + lerp(62, 38, k), cz + Math.sin(a) * r), look: v(cx, ctx.base, cz), fov: 52}
      }},
    // 4 · the rice-noodle shop on 三多路: in through the door, the uncle at the stove.
    {id: 'mifen', seconds: 4, anchor: {x: mx, z: mz, ground: my}, npc: {x: tx, z: tz}, hour: 18.8,
      caption: {title: '来一碗桂林米粉', sub: '三多路 · 田源米粉'},
      // Crane down: from the shop sign above the door, dropping to eye level and in through the doorway to the stove.
      camera: (t): CameraPose => {
        const k = ease(t), out = lerp(9, 2.2, k), side = lerp(2.4, 0, k)
        return {pos: v(tx + fx * out + fz * side, ly + lerp(4.2, 0.1, k), tz + fz * out - fx * side),
          look: v(lerp(tx, lx, k), ly + lerp(2.6, -0.2, k), lerp(tz, lz, k)), fov: lerp(48, 56, k)}
      }},
    // 5 · the tea shop by 王城: counter staff, customers at the window.
    {id: 'drinks', seconds: 4, anchor: {x: DRINKS_SITE.worldX, z: DRINKS_SITE.worldZ, ground: DRINKS_SITE.fallbackGroundY}, npc: {x: teaOut.x, z: teaOut.z}, hour: 19,
      caption: {title: '奶茶店开张了', sub: DRINKS_SITE.label},
      // Truck: sliding sideways along the shop front, the counter and the customers passing behind the glass.
      camera: (t, ctx): CameraPose => {
        const k = ease(t)
        const from = shopLocalToWorld(DRINKS_SITE, -5.5, 7.5), to = shopLocalToWorld(DRINKS_SITE, 5, 7)
        const aim = shopLocalToWorld(DRINKS_SITE, lerp(-2.5, 2.5, k), 1)
        const g = ctx.ground(teaOut.x, teaOut.z)
        return {pos: v(lerp(from.x, to.x, k), g + 1.45, lerp(from.z, to.z, k)), look: v(aim.x, g + 1.6, aim.z), fov: 50}
      }},
    // 6 · you at your window seat, seen from outside: the camera rides along the fuselage over the karst and closes
    // in on your window until your face fills it (Rock, IDOK-904/1060: never the cabin interior).
    // Earlier in the evening than the city shots: the left side faces away from the setting sun, and a higher sun keeps
    // the white fuselage white rather than grey.
    {id: 'cabin', seconds: 8, anchor: under(-146, true), hour: 17.3, near: 0.05,
      caption: {title: '你就坐在这架飞机上', sub: '航班即将抵达桂林'},
      setup: ctx => { ctx.jet.setLights(false) },
      camera: (t, ctx): CameraPose => {
        fly(ctx, -150 + 8 * t)
        const k = ease(t)
        const face = faceLocal(ctx)
        // Ends square-on: on the line from the face out through the window centre, so the face sits in the middle of it.
        const wx = -2.0, wy = 4.72, wz = WINDOW_Z0
        const dx = wx - face.x, dy = wy - face.y, dz = wz - face.z, n = Math.hypot(dx, dy, dz) || 1
        const end = v(wx + dx / n * 1.25, wy + dy / n * 1.25, wz + dz / n * 1.25)
        // Wide off the left wing root and a little ahead (fuselage, wing and the karst below), then in to the window.
        const eye = local(ctx, lerp(-9.5, end.x, k), lerp(6.4, end.y, k), lerp(-7.5, end.z, k))
        const look = mix(local(ctx, -1.9, 4.4, 1.2), local(ctx, face.x, face.y, face.z), ease(Math.min(1, t * 1.4)))
        return {pos: eye, look, fov: lerp(44, 30, k)}
      }},
    // 7 · outside: chasing the airliner down the final approach, the runway lights ahead.
    {id: 'approach', seconds: 7, anchor: under(-32), hour: 18.05,
      setup: ctx => { ctx.jet.setLights(true) },
      camera: (t, ctx): CameraPose => {
        fly(ctx, -36 + 7 * t)
        const k = ease(t)
        return {pos: local(ctx, lerp(-30, -18, k), lerp(9, 4.5, k), lerp(-10, 52, k)), look: local(ctx, lerp(0, -2, k), 3, lerp(-18, -40, k)), fov: 46}
      }},
    // 8 · at the runway edge, low: the airliner floats in over the threshold, main gear down in a puff of smoke.
    {id: 'touchdown', seconds: 7, anchor: {x: onRunway(TOUCHDOWN, 0, 0).x, z: onRunway(TOUCHDOWN, 0, 0).z, ground: rw.elevation}, hour: 18.3,
      caption: {title: '两江国际机场', sub: '桂林 · 临桂'},
      setup: ctx => { ctx.jet.setLights(true) },
      camera: (t, ctx): CameraPose => {
        const state = fly(ctx, -4.6 + 7 * t)
        ctx.smoke(state)
        const target = local(ctx, 0, 3.2, -4)
        return {pos: onRunway(TOUCHDOWN + 95, -31, 1.1), look: v(target.x, lerp(target.y, rw.elevation + 3, 0.35), target.z), fov: 34}
      }},
    // 9 · tracking alongside the roll-out: reversers open, the airliner slows.
    {id: 'rollout', seconds: 6, anchor: under(9), hour: 18.4, cut: true,
      camera: (t, ctx): CameraPose => {
        const state = fly(ctx, 3 + 6 * t)
        ctx.smoke(state)
        const pos = onRunway(state.along + 14 - 22 * ease(t), 42, 2.4)
        return {pos, look: local(ctx, 0, 3, -2), fov: 38}
      }},
    // 10 · T2 from the arrivals kerb: a long, low push in on the doors; the film hands over inside the hall.
    {id: 'terminal', seconds: 9.1, anchor: {x: door.world.x + door.out.x * 30, z: door.world.z + door.out.z * 30, ground: door.groundY}, hour: [18.35, 18.55],
      caption: {title: '到达 · T2 航站楼', sub: '取行李，领取你的 Guilin Pass'},
      camera: (t): CameraPose => {
        const k = ease(t), out = lerp(130, 34, k), side = lerp(46, 6, k)
        return {pos: v(door.world.x + door.out.x * out + door.out.z * side, door.groundY + lerp(20, 4, k), door.world.z + door.out.z * out - door.out.x * side),
          look: v(door.world.x - door.out.x * 12, door.groundY + lerp(14, 5, k), door.world.z - door.out.z * 12), fov: lerp(52, 46, k)}
      }},
  ]
}
