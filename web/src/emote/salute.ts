import * as T from 'three'
import {smooth} from './curves.ts'
import {V, armIK, identity, leg, palm, setArm, shapeHand, torso, ypr, type Bind, type Target} from './rig.ts'
import {BLADE, RELAXED, REST, SIDES, type Choreo, type Extras} from './presets.ts'

// IDOK-713 敬礼 / 少先队礼. Both come to attention first (heels together, toes 60° apart, legs straight, arms along
// the trouser seams), raise the right arm, and then hold: the clip clamps on its last frame until 礼毕.

/** Each foot turns out half of the 60° between the toes. */
export const TOE_OUT = Math.PI / 6
/** Ankle to heel back, and half a heel's width, from the figures' shoe vertices. */
const HEEL_BACK = 0.055, HEEL_HALF = 0.042

interface Salute {
  raise: readonly [number, number]
  /** Fingertip, finger-independent palm normal and elbow pole; chest-local bind space, +x is the character's left. */
  tip: T.Vector3
  palm: T.Vector3
  pole: T.Vector3
  /** Passing point of the wrist (少先队礼 comes up through the chest); null takes the shortest path. */
  via: T.Vector3 | null
}

const MILITARY: Salute = {
  raise: [0.4, 0.8],
  tip: V(-0.088, 1.652, 0.078), // right temple, brow height
  palm: V(-0.1, -0.94, 0.34), // palm down, turned out about 20°
  pole: V(-1, 0.02, -0.12), // upper arm level with the shoulders
  via: null,
}
const PIONEER: Salute = {
  raise: [0.45, 1.75],
  tip: V(0.05, 1.9, 0.105), // a fist above the crown
  palm: V(0.5, -0.68, 0.54), // palm towards the front left, 45° down
  pole: V(-1, 0.12, 0.3),
  via: V(-0.1, 1.2, 0.24),
}

const STRAIGHT = {curls: BLADE, spread: 0, thumbBend: 0.14, blade: 1}

/** Wrist goal whose straight hand continues the forearm to the fingertip. */
function straightReach(bind: Bind, p: Salute) {
  const length = bind('middle_04_leaf_r').sub(bind('hand_r')).length()
  const shoulder = bind('upperarm_r'), forearm = bind('hand_r').sub(bind('lowerarm_r'))
  const humerus = bind('lowerarm_r').sub(shoulder)
  let along = p.tip.clone().sub(shoulder).normalize(), wrist = p.tip.clone()
  for (let i = 0; i < 24; i++) {
    wrist = p.tip.clone().addScaledVector(along, -length)
    const {upper, lower} = armIK('r', shoulder, wrist, p.pole, bind)
    const elbow = shoulder.clone().add(humerus.clone().applyQuaternion(upper))
    const reached = elbow.clone().add(forearm.clone().applyQuaternion(lower))
    along = reached.sub(elbow).normalize()
  }
  return {wrist, along}
}

function salute(p: Salute): Choreo {
  let solved: ReturnType<typeof straightReach> | undefined
  return {
    face: [[0, 'serious']],
    sample(t: number, set: Target, bind: Bind, out: Extras) {
      solved ??= straightReach(bind, p)
      const stand = smooth(t, 0, 0.35), up = smooth(t, p.raise[0], p.raise[1])
      const ankles = SIDES.map(([side, s]) => {
        const at = bind('foot_' + side)
        // heels meet on the centre line, right under the bind-pose heels
        const heel = V(s * HEEL_HALF, at.y, at.z - HEEL_BACK)
        const goal = heel.add(V(s * Math.sin(TOE_OUT), 0, Math.cos(TOE_OUT)).multiplyScalar(HEEL_BACK))
        return at.lerp(goal, stand)
      })
      // straight legs: lift the hips to the full length of the (now slightly slanted) leg
      const hip = bind('thigh_r'), knee = bind('calf_r'), foot = bind('foot_r')
      const length = knee.distanceTo(hip) + foot.distanceTo(knee) - 0.0006
      const flat = Math.hypot(ankles[0].x - hip.x, ankles[0].z - hip.z)
      const height = Math.sqrt(Math.max(0, length * length - flat * flat))
      out.offset.set(0, (height + ankles[0].y - hip.y) * stand, 0)
      const body = torso(
        set,
        bind,
        bind('pelvis').add(out.offset),
        identity,
        [ypr(0, -0.012 * stand, 0), ypr(0, -0.016 * stand, 0), ypr(0, -0.02 * stand, 0)],
        ypr(0, 0.02 * stand, 0),
        ypr(0, 0.028 * stand, 0),
      )
      SIDES.forEach(([side, s], i) => leg(set, bind, side, body, ankles[i], s * TOE_OUT * stand))
      for (const [side, s] of SIDES) {
        const shoulder = bind('upperarm_' + side)
        // middle finger on the trouser seam
        const seam = V(s * 0.212, shoulder.y - 0.568, shoulder.z + 0.05)
        const wrist = REST.wrist(s).lerp(seam, stand)
        const hand = REST.hand(s).slerp(palm(s, V(-s * 0.03, -1, 0.03), V(-s, 0, 0)), stand)
        const pole = REST.pole(s).lerp(V(s * 0.2, 0, -1), stand)
        const curls = RELAXED.map((open, k) => open + (BLADE[k] - open) * stand)
        if (side === 'r' && up > 0) {
          const target = palm(s, solved.along, p.palm)
          if (p.via) {
            const rise = wrist.clone(), a = 1 - up
            wrist.copy(rise.multiplyScalar(a * a).addScaledVector(p.via, 2 * a * up).addScaledVector(solved.wrist, up * up))
          } else {
            // shortest path, bowed clear of the chest and shoulder
            wrist.lerp(solved.wrist, up).add(V(-0.05, 0, 0.1).multiplyScalar(Math.sin(Math.PI * up)))
          }
          hand.slerp(target, up)
          pole.lerp(p.pole, up)
        }
        setArm(set, bind, side, body.D3, {
          wrist,
          pole,
          hand,
          shape: shapeHand(side, hand, {...STRAIGHT, curls, blade: stand}, bind),
          shrug: 0,
          reach: 0,
        })
      }
    },
  }
}

export const militarySalute = salute(MILITARY)
export const pioneerSalute = salute(PIONEER)
