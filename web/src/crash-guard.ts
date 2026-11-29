// iOS kills a page that uses too much memory and silently reloads it: no pagehide, no error event (IDOK-481).
// A flag in sessionStorage survives that reload, while closing, navigating or backgrounding clears it first.
const ALIVE = 'glol.alive'
const REDUCED = 'glol.reduced'

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/** True when the previous page in this tab died in the foreground. Reduced range then sticks for the tab. */
export function takeCrash(store: Store): {crashed: boolean; reduced: boolean} {
  try {
    const crashed = store.getItem(ALIVE) === '1'
    if (crashed) store.setItem(REDUCED, '1')
    store.removeItem(ALIVE)
    return {crashed, reduced: store.getItem(REDUCED) === '1'}
  } catch { return {crashed: false, reduced: false} }
}

/** Mark the page alive while visible. A background kill is normal on iOS and must not count. */
export function armCrashGuard(store: Store, page: {readonly hidden: boolean; on(type: 'hide' | 'change', run: () => void): void}) {
  const write = (on: boolean) => { try { if (on) store.setItem(ALIVE, '1'); else store.removeItem(ALIVE) } catch {} }
  write(!page.hidden)
  page.on('hide', () => write(false))
  page.on('change', () => write(!page.hidden))
}
