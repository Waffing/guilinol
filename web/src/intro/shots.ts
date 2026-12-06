import {HALL_DOORS} from '../airport-hall/frame'
import {TIANYUAN_SITE} from '../mifen/shop-mesh'
import {SITE as DRINKS_SITE, shopLocalToWorld} from '../drinks/site'
import {spots} from '../play/spots'
import {TOUCHDOWN, landing, type Runway} from './runway'
import type {CameraPose, Shot, ShotContext, Vec3} from './director'

// The arrival film's shot list (IDOK-1076): a dusk tour of the city — the Li River and the karst, 象鼻山, 十字街's crowd,
// a rice-noodle shop and a tea shop — then the flight you are on: your window seat, the approach, touchdown on
// Liangjiang's real runway, the roll-out with reversers, and T2 arrivals, where the game picks up. 60.6 s, the length of
// the music. Every camera is a pure function of the shot's progress t ∈ [0, 1].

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
  const teaDoor = shopLocalToWorld(DRINKS_SITE, 0, 1.5), teaOut = shopLocalToWorld(DRINKS_SITE, 0.6, 11)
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

  return [
    // 1 · above the Li River at sunset, drifting north over the water toward downtown and the karst beyond.
    {id: 'aerial', seconds: 6, anchor: {x: hillX + 60, z: hillZ - 500, aerial: true}, hour: [17.9, 18.05],
      caption: {title: '欢迎来到桂林', sub: '漓江 · 喀斯特峰林'},
      camera: (t, ctx): CameraPose => {
        const k = ease(t)
        return {pos: v(hillX + 230 - 60 * k, ctx.base + 230 - 30 * k, hillZ + 1300 - 420 * k), look: v(hillX - 40, ctx.base + 30, hillZ - 700 - 200 * k), fov: 50}
      }},
    // 2 · 象鼻山 from the bank: the trunk dipping into the river.
    {id: 'elephant', seconds: 4.5, anchor: {x: hillX, z: hillZ}, hour: 18.2,
      caption: {title: '象鼻山', sub: '桂林城徽 · 水月洞'},
      camera: (t, ctx): CameraPose => {
        const k = ease(t)
        // On the water between the bank and the hill, clear of the riverside trees.
        const from = mix(v(hillX, 0, hillZ), v(elephant.x, 0, elephant.z), 0.94), to = mix(v(hillX, 0, hillZ), v(elephant.x, 0, elephant.z), 0.84)
        return {pos: v(lerp(from.x, to.x, k), ctx.base + lerp(7, 5, k), lerp(from.z, to.z, k)), look: v(hillX, ctx.base + 20, hillZ), fov: 46}
      }},
    // 3 · 十字街 at eye level: looking east from the junction along the busy walkway, the evening crowd and traffic.
    {id: 'crossing', seconds: 5, anchor: {x: crossing.x, z: crossing.z}, npc: {x: crossing.x + 60, z: crossing.z + 28}, people: true, hour: 18.6,
      caption: {title: '十字街', sub: '桂林城中心 · 华灯初上'},
      camera: (t, ctx): CameraPose => {
        const k = ease(t)
        const x = crossing.x + 19 + 14 * k, z = crossing.z + 39 - 2 * k
        return {pos: v(x, ctx.ground(x, z) + 1.65, z), look: v(crossing.x + 120, ctx.base + 3, crossing.z + 22), fov: 54}
      }},
    // 4 · the rice-noodle shop on 三多路: in through the door, the uncle at the stove.
    {id: 'mifen', seconds: 4, anchor: {x: mx, z: mz, ground: my}, npc: {x: tx, z: tz}, hour: 18.8,
      caption: {title: '来一碗桂林米粉', sub: '三多路 · 田源米粉'},
      camera: (t): CameraPose => {
        const out = lerp(5.5, 2, ease(t))
        return {pos: v(tx + fx * out, ly + 0.1, tz + fz * out), look: v(lx, ly - 0.2, lz), fov: 54}
      }},
    // 5 · the tea shop by 王城: counter staff, customers at the window.
    {id: 'drinks', seconds: 4, anchor: {x: DRINKS_SITE.worldX, z: DRINKS_SITE.worldZ, ground: DRINKS_SITE.fallbackGroundY}, npc: {x: teaOut.x, z: teaOut.z}, hour: 19,
      caption: {title: '奶茶店开张了', sub: DRINKS_SITE.label},
      camera: (t, ctx): CameraPose => {
        const k = ease(t)
        const g = ctx.ground(teaOut.x, teaOut.z)
        return {pos: v(lerp(teaOut.x, teaDoor.x, k * 0.45), g + 1.7, lerp(teaOut.z, teaDoor.z, k * 0.45)), look: v(teaDoor.x, g + 1.9, teaDoor.z), fov: 52}
      }},
    // 6 · your window seat, high over the karst: out of the window, then round to you.
    {id: 'cabin', seconds: 8, anchor: under(-146, true), hour: 17.8, near: 0.04,
      caption: {title: '你就坐在这架飞机上', sub: '航班即将抵达桂林'},
      setup: ctx => { ctx.jet.setLights(false) },
      camera: (t, ctx): CameraPose => {
        fly(ctx, -150 + 8 * t)
        // From the empty window seat one row ahead: out of its window at the karst, then back over the headrest to you.
        const k = ease(Math.min(1, Math.max(0, (t - 0.42) / 0.45)))
        const eye = local(ctx, lerp(-1.05, -1.02, k), lerp(4.92, 4.66, k), lerp(-1.1, -1.12, k))
        // Through the centre of that seat's window (row WINDOW_Z0 − 1 pitch), a little downhill to the karst.
        const out = local(ctx, -1.05 - 0.85 * 90, 4.92 - 0.2 * 90, -1.1 + 0.025 * 90)
        const face = ctx.player() ? local(ctx, -1.32, 4.36, -0.08) : local(ctx, -1.9, 4.72, -0.125)
        return {pos: eye, look: mix(out, face, k), fov: lerp(56, 46, k)}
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
    // 10 · T2 from the arrivals kerb, pushing in on the doors.
    {id: 'terminal', seconds: 5.5, anchor: {x: door.world.x + door.out.x * 30, z: door.world.z + door.out.z * 30, ground: door.groundY}, hour: [18.35, 18.5],
      caption: {title: '到达 · T2 航站楼', sub: '取行李，领取你的 Guilin Pass'},
      camera: (t): CameraPose => {
        const k = ease(t), out = lerp(120, 58, k), side = lerp(40, 12, k)
        return {pos: v(door.world.x + door.out.x * out + door.out.z * side, door.groundY + lerp(18, 7, k), door.world.z + door.out.z * out - door.out.x * side),
          look: v(door.world.x - door.out.x * 12, door.groundY + lerp(14, 8, k), door.world.z - door.out.z * 12), fov: 52}
      }},
    // 11 · through the doors: the film hands over inside the arrivals hall.
    {id: 'doors', seconds: 3.6, anchor: {x: door.world.x, z: door.world.z, ground: door.groundY}, hour: 18.55, cut: true,
      camera: (t): CameraPose => {
        const out = lerp(26, 11, ease(t))
        return {pos: v(door.world.x + door.out.x * out, door.groundY + 2.4, door.world.z + door.out.z * out), look: v(door.world.x, door.groundY + 3.2, door.world.z), fov: 56}
      }},
  ]
}
