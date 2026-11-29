// Defensive DOM guards for pointer capture and <dialog>.showModal() races.

export function safeSetPointerCapture(
  el: Pick<Element, 'isConnected' | 'setPointerCapture'> | null | undefined,
  pointerId: number,
): boolean {
  if (!el || !el.isConnected || typeof el.setPointerCapture !== 'function') return false
  try {
    el.setPointerCapture(pointerId)
    return true
  } catch {
    // Expected when touch/pointer ends or element detaches between pointerdown and capture.
    return false
  }
}

export function safeShowModal(
  dialog: Pick<HTMLDialogElement, 'isConnected' | 'open' | 'showModal' | 'setAttribute'> | null | undefined,
): boolean {
  if (!dialog || !dialog.isConnected) return false
  if (dialog.open) return true
  try {
    dialog.showModal()
    return true
  } catch {
    if (!dialog.open) {
      try {
        dialog.setAttribute('open', '')
      } catch {
        return false
      }
    }
    return Boolean(dialog.open)
  }
}
