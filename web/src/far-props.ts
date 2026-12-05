import type { Object3D } from 'three'

type Point = { x: number; z: number }
type Options = { hideBeyond: number; showWithin: number; keepIf?: () => boolean; anchor?: Point }
const props = new Map<Object3D, Options>()
let nextCheck = -Infinity

export function registerFarProp(root: Object3D, options: Options) {
  props.set(root, options)
  return () => props.delete(root)
}

export function tickFarProps(eye: Point, now = performance.now()) {
  if (now < nextCheck) return
  nextCheck = now + 250
  for (const [root, options] of props) {
    const anchor = options.anchor ?? root.position
    const range = root.visible ? options.hideBeyond : options.showWithin
    root.visible = !!options.keepIf?.() || (eye.x - anchor.x) ** 2 + (eye.z - anchor.z) ** 2 <= range ** 2
  }
}
