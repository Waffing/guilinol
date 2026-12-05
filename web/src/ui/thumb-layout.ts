// IDOK-256 → IDOK-636：把「手机按键」偏好与自定义布局落到 body 上——walk.css 认这组钩子：
//   body[data-thumb-layout=arc|column|corner]、body[data-thumb-hand=left]、--thumb-scale、
//   --thumb-edge-x（左右水平平移）、--thumb-opacity、--ctl-*-dx/dy/s/o。
import {onPrefs, prefs, type ThumbPrefs} from './prefs'
import {
  applyMobileLayoutConfig,
  closeMobileLayoutEditor,
  getMobileLayoutConfig,
  isMobileLayoutEditorOpen,
  loadMobileLayoutConfig,
  mountMobileLayoutEditor,
  openMobileLayoutEditor,
  resetMobileLayoutConfig,
  setMobileLayoutConfig,
} from './mobile-layout-editor'
import {mountPrimaryActionPlacement} from './primary-action-place'

export {
  openMobileLayoutEditor,
  closeMobileLayoutEditor,
  isMobileLayoutEditorOpen,
  getMobileLayoutConfig,
  setMobileLayoutConfig,
  resetMobileLayoutConfig,
}

export function applyThumbLayout(thumb: ThumbPrefs = prefs().thumb) {
  const body = document.body
  body.dataset.thumbLayout = thumb.layout
  if (thumb.mirror) body.dataset.thumbHand = 'left'
  else delete body.dataset.thumbHand
  body.style.setProperty('--thumb-scale', String(thumb.scale))
  applyMobileLayoutConfig(loadMobileLayoutConfig(), body)
}

let mounted = false
export function mountThumbLayout() {
  if (mounted) return
  mounted = true
  applyThumbLayout()
  mountMobileLayoutEditor()
  mountPrimaryActionPlacement()
  onPrefs(next => applyThumbLayout(next.thumb))
}
