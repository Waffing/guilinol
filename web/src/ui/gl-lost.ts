import './gl-lost.css'
import {safeShowModal} from '../lib/dom-guards'

let card: HTMLDialogElement | undefined

/** The WebGL context did not come back and the automatic reload is used up: say so and offer one button (IDOK-783). */
export function showGraphicsLost(reload: () => void) {
  if (card) return
  card = document.createElement('dialog')
  card.className = 'gl-lost'
  card.setAttribute('role', 'alertdialog')
  card.setAttribute('aria-labelledby', 'gl-lost-title')
  card.setAttribute('aria-describedby', 'gl-lost-text')
  card.innerHTML =
    '<h2 id="gl-lost-title">画面中断了</h2><p id="gl-lost-text">显卡没有恢复响应，重新载入后即可继续。反复出现时，请关掉其他占显卡的网页或程序。</p><button type="button" autofocus>重新载入</button>'
  card.addEventListener('cancel', event => event.preventDefault())
  card.querySelector('button')!.addEventListener('click', reload)
  document.body.append(card)
  document.exitPointerLock?.()
  safeShowModal(card)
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
