import {touchUi} from './ui/input-mode'

/** Phones and tablets load half-size signage and facade textures (IDOK-481). iOS < 16.4 fails the `not()` media query. */
export const compactTextures = touchUi() || /iPhone|iPad|iPod/.test(navigator.userAgent)
