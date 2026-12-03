// IDOK-781: heavy scenery the player does not need in order to stand and look around (street and shop characters,
// duty officers, underground scenes) waits until the world entry is over, then builds one piece per task. On iPhones
// the entry is where the page gets killed, so it should carry nothing that can wait.
//
// Nothing is held until holdBackground() runs, so tests, dev pages and the title screen keep building at once.

/** Gap between two queued builds: lets the frame loop draw in between. */
const GAP_MS = 120
/** An entry that never reports back (hung boot) must not starve the street for ever. */
const FAILSAFE_MS = 120_000

let managed = false
let held = false
let timer: ReturnType<typeof setTimeout> | undefined
let pumping = false
const queue: (() => void)[] = []

function pump() {
  if (held || pumping) return
  const next = queue.shift()
  if (!next) return
  pumping = true
  next()
  setTimeout(() => { pumping = false; pump() }, GAP_MS)
}

export function holdBackground() {
  managed = held = true
  clearTimeout(timer)
  timer = setTimeout(open, FAILSAFE_MS)
}

function open() {
  clearTimeout(timer)
  held = false
  pump()
}

/** The entry is over (or failed): start the queue after `delay` ms. */
export function releaseBackground(delay = 1500) {
  if (!held) return
  clearTimeout(timer)
  timer = setTimeout(open, delay)
}

/** Resolves when it is this caller's turn to do one heavy synchronous build. Never await it from the entry path itself. */
export function backgroundSlot(): Promise<void> {
  if (!managed) return Promise.resolve()
  return new Promise(resolve => { queue.push(resolve); pump() })
}

/** False while an entry is running: proximity triggers polled every frame use this instead of a slot. */
export function backgroundOpen(): boolean {
  return !held
}

/** Ends the current task so a long landing chain does not run as one block. */
export function nextTask(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0))
}
