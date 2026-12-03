import './gl-lost.css'
import {safeShowModal} from '../lib/dom-guards'

let card: HTMLDialogElement | undefined

/** The WebGL context did not come back and the automatic reload is used up: say so and offer one button (IDOK-783). */
function showRecoveryDialog(id: string, title: string, message: string, action: string, onClick: () => void) {
  const card = document.createElement('dialog')
  card.className = 'gl-lost'
  card.setAttribute('role', 'alertdialog')
  card.setAttribute('aria-labelledby', `${id}-title`)
  card.setAttribute('aria-describedby', `${id}-text`)
  card.innerHTML =
    `<h2 id="${id}-title">${title}</h2><p id="${id}-text">${message}</p><button type="button" autofocus>${action}</button>`
  card.addEventListener('cancel', event => event.preventDefault())
  card.querySelector('button')!.addEventListener('click', onClick)
  document.body.append(card)
  document.exitPointerLock?.()
  safeShowModal(card)
  return card
}

export function showGraphicsLost(reload: () => void) {
  card ??= showRecoveryDialog('gl-lost', '画面中断了', '显卡没有恢复响应，重新载入后即可继续。反复出现时，请关掉其他占显卡的网页或程序。', '重新载入', reload)
}

export function waitForAssetRetry(kind: 'physics' | 'texture'): Promise<void> {
  return new Promise(resolve => {
    const title = kind === 'physics' ? '物理引擎加载失败' : '纹理转码器资源加载失败'
    const dialog = showRecoveryDialog(`${kind}-lost`, title, '请检查网络连接后重试。', '重试', () => {
      dialog.close()
      dialog.remove()
      resolve()
    })
  })
}

/** The browser may still hand the context back late. */
export function hideGraphicsLost() {
  if (card?.open) card.close()
  card?.remove()
  card = undefined
}

/** three throws this when the browser refuses a context, e.g. right after a GPU process crash. */
export const isWebGLUnavailable = (error: unknown) =>
  error instanceof Error && /creating WebGL context/i.test(error.message)
