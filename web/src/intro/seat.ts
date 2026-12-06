import type * as T from 'three'
import type {AvatarRig} from '../walk/avatar-rig'

/** Bends the player's figure into the window seat: thighs forward, shins down, head turned to the window (IDOK-1060: the camera looks in at them from outside the window). */
export function seatCharacter(figure: T.Object3D) {
  const rig = figure.userData.avatarRig as AvatarRig | undefined
  const j = rig?.joints
  if (j) {
    j.ThighL?.rotation.set(-1.45, 0, 0.05)
    j.ThighR?.rotation.set(-1.45, 0, -0.05)
    j.ShinL?.rotation.set(1.5, 0, 0)
    j.ShinR?.rotation.set(1.5, 0, 0)
    j.ArmL?.rotation.set(-0.35, 0, 0)
    j.ArmR?.rotation.set(-0.35, 0, 0)
    j.ForearmL?.rotation.set(-0.9, 0, 0)
    j.ForearmR?.rotation.set(-0.9, 0, 0)
    j.Head?.rotation.set(0.08, 0.8, 0)
    rig!.syncPose()
  }
  return figure
}
