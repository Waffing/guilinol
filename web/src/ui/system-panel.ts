// ?debug 分系统耗时面板（perf-budget §4.3）：屏幕左缘逐行显示各系统每帧毫秒（指数平滑），?verify 不显示。
import {createSystemFrame, smoothSystems, systemFields, type SystemFrame} from '../system-times'

export function mountSystemPanel() {
  const panel = document.createElement('div')
  panel.className = 'sys-times'
  panel.setAttribute('aria-hidden', 'true')
  const cells = systemFields.map(name => {
    const row = document.createElement('div')
    const label = document.createElement('span'), value = document.createElement('b')
    label.textContent = name
    value.textContent = '–'
    row.append(label, value)
    if (name === 'main') row.className = 'sys-total'
    panel.append(row)
    return value
  })
  document.body.append(panel)
  const smooth = createSystemFrame()
  let primed = false, paintedAt = 0
  return (frame: SystemFrame) => {
    if (primed) smoothSystems(smooth, frame)
    else { smooth.set(frame); primed = true }
    const now = performance.now()
    if (now - paintedAt < 250) return
    paintedAt = now
    for (let i = 0; i < cells.length; i++) cells[i].textContent = smooth[i] < 10 ? smooth[i].toFixed(2) : smooth[i].toFixed(1)
  }
}
