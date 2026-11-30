// Defensive DOM guards for pointer capture and <dialog>.showModal() races.

type ModalOpenListener = (dialog: unknown) => void
const modalOpenListeners = new Set<ModalOpenListener>()

export function onModalOpen(listener: ModalOpenListener): () => void {
  modalOpenListeners.add(listener)
  return () => {
    modalOpenListeners.delete(listener)
  }
}

function notifyModalOpen(dialog: unknown): void {
  for (const listener of modalOpenListeners) {
    try {
      listener(dialog)
    } catch {
      // Listener errors must never break modal presentation.
    }
  }
}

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
  if (dialog.open) {
    notifyModalOpen(dialog)
    return true
  }
  try {
    dialog.showModal()
    notifyModalOpen(dialog)
    return true
  } catch {
    if (!dialog.open) {
      try {
        dialog.setAttribute('open', '')
      } catch {
        return false
      }
    }
    const opened = Boolean(dialog.open)
    if (opened) notifyModalOpen(dialog)
    return opened
  }
}
