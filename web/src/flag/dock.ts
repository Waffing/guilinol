import './dock.css'

/** Prompts that belong to a ceremony (升旗 / 礼毕), stacked above the interaction button. */
let dock: HTMLElement | undefined
export interface CeremonyButton {
  show(visible: boolean): void
  label(text: string, disabled?: boolean): void
  readonly visible: boolean
}
export function ceremonyButton(text: string, key: string, run: () => void): CeremonyButton {
  if (!dock) {
    dock = document.createElement('div')
    dock.className = 'ceremony-dock'
    document.body.append(dock)
  }
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'ceremony-action'
  button.hidden = true
  button.textContent = text
  button.setAttribute('aria-keyshortcuts', key)
  button.onclick = () => {
    button.blur() // keep Space / Enter for the game
    run()
  }
  dock.append(button)
  return {
    show(visible) {
      if (button.hidden === visible) button.hidden = !visible
    },
    label(next, disabled = false) {
      if (button.textContent !== next) button.textContent = next
      if (button.disabled !== disabled) button.disabled = disabled
    },
    get visible() {
      return !button.hidden && !button.disabled && button.offsetParent !== null
    },
  }
}
