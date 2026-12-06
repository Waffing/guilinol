import './intro.css'

// Arrival film (IDOK-904 → IDOK-1076): plays once after a new character is created, once the city has booted. The film
// is shot live in the game world by ./director (a lazily loaded chunk); this module is the light shell over it: black
// dips, the wordmark, caption cards, skip, music, and input blocking. 玩法指南 can replay it.

export type IntroResult = 'done' | 'skipped' | 'failed'

const MUSIC = import.meta.env.BASE_URL + 'audio/intro/intro.'
let active: Promise<IntroResult> | undefined
let stop: (() => void) | undefined

export const introPlaying = () => !!active
/** Ends a playing film at once (e.g. the entry failed and its error card must be seen). */
export function stopIntro() { stop?.() }

function musicUrl() {
  const probe = document.createElement('audio')
  return MUSIC + (probe.canPlayType('audio/ogg; codecs="vorbis"') ? 'ogg' : 'mp3')
}

function musicVolume() {
  try {
    const prefs = JSON.parse(localStorage.getItem('glol.prefs') ?? 'null')
    const ambient = prefs?.ambient
    if (ambient && ambient.enabled === false) return 0
    if (typeof ambient?.volume === 'number') return Math.max(0, Math.min(1, ambient.volume)) * 0.8
  } catch { /* defaults */ }
  return 0.8
}

export type IntroOptions = {
  /** Started from 玩法指南: the player is already somewhere in the city. */
  replay?: boolean
  /** Runs on black when the film is over, before the picture comes back (the new character's T2 arrival). */
  arrive?: () => Promise<void>
}

/**
 * Plays the film over the live game. Resolves when it has handed control back; 'failed' when the engine or the chunk is
 * unavailable (the caller carries on and still runs its own arrival).
 */
export function playIntro(options: IntroOptions = {}): Promise<IntroResult> {
  if (active) return active
  active = run(options).finally(() => {
    active = undefined
    stop = undefined
    window.dispatchEvent(new CustomEvent('glol:intro', {detail: {playing: false}}))
  })
  window.dispatchEvent(new CustomEvent('glol:intro', {detail: {playing: true, replay: !!options.replay}}))
  return active
}

async function run(options: IntroOptions): Promise<IntroResult> {
  const coarse = matchMedia('(pointer:coarse)').matches
  const root = document.createElement('div')
  root.className = 'intro'
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-label', '入场动画')
  root.innerHTML = `<div class="intro-bars" aria-hidden="true"></div>
    <div class="intro-dip"></div>
    <div class="intro-mark" aria-hidden="true"><b>网上桂林</b><span>GUILIN ONLINE</span></div>
    <div class="intro-cap" aria-live="polite"><b></b><span></span></div>
    <button type="button" class="intro-sound" hidden>点按开启声音</button>
    <button type="button" class="intro-skip">跳过${coarse ? '' : '<kbd>Esc</kbd>'}</button>`
  document.body.append(root)
  document.body.dataset.intro = '1'
  const dip = root.querySelector<HTMLElement>('.intro-dip')!
  const mark = root.querySelector<HTMLElement>('.intro-mark')!
  const cap = root.querySelector<HTMLElement>('.intro-cap')!
  const soundButton = root.querySelector<HTMLButtonElement>('.intro-sound')!
  const skipButton = root.querySelector<HTMLButtonElement>('.intro-skip')!
  requestAnimationFrame(() => root.classList.add('in'))
  const cleanup: (() => void)[] = []
  const close = () => {
    cleanup.forEach(off => off())
    root.remove()
    delete document.body.dataset.intro
  }

  // Every key belongs to the film while it plays (the player is frozen on the kerb); Esc skips.
  let skip = () => {}
  const onKey = (event: KeyboardEvent) => {
    event.stopImmediatePropagation()
    if (event.type === 'keydown' && event.code === 'Escape') {
      event.preventDefault()
      if (!event.repeat) skip()
    }
  }
  addEventListener('keydown', onKey, true)
  addEventListener('keyup', onKey, true)
  cleanup.push(() => { removeEventListener('keydown', onKey, true); removeEventListener('keyup', onKey, true) })
  let skipped = false
  skipButton.onclick = event => { event.stopPropagation(); skip() }
  stop = () => { skipped = true; skip() }

  let director: import('./director').Director
  const music = new Audio()
  try {
    const main = await import('../main')
    const host = main.cinemaHost
    if (!host) throw Error('engine not booted')
    const [{createDirector}, {arrivalShots}] = await Promise.all([import('./director'), import('./shots')])
    let shown = ''
    director = await createDirector({
      coarse, host, shots: arrivalShots, setRig: main.setCinemaRig,
      arrive: options.arrive ?? (async () => {}),
      onFrame(frame) {
        dip.style.opacity = String(frame.fade)
        mark.style.opacity = String(frame.wordmark)
        const key = frame.caption ? frame.caption.title + '|' + (frame.caption.sub ?? '') : ''
        if (key === shown) return
        shown = key
        if (frame.caption) {
          cap.querySelector('b')!.textContent = frame.caption.title
          cap.querySelector('span')!.textContent = frame.caption.sub ?? ''
        }
        cap.classList.toggle('show', !!frame.caption)
      },
    })
  } catch (error) {
    console.warn('[intro] film unavailable', error)
    close()
    return 'failed'
  }
  skip = () => { root.classList.add('skipping'); director.skip() }
  if (skipped) skip()

  // Music: starts with the film; a blocked autoplay waits for the first tap.
  music.preload = 'auto'
  music.src = musicUrl()
  music.volume = musicVolume()
  const tryMusic = () => {
    if (!music.volume || ended) return
    void music.play().then(() => { soundButton.hidden = true }, () => { soundButton.hidden = false })
  }
  let ended = false
  tryMusic()
  const unlock = () => { if (music.paused) tryMusic() }
  root.addEventListener('pointerdown', unlock)
  soundButton.onclick = event => { event.stopPropagation(); tryMusic() }
  const onVisible = () => { if (document.hidden) music.pause(); else tryMusic() }
  document.addEventListener('visibilitychange', onVisible)
  cleanup.push(() => document.removeEventListener('visibilitychange', onVisible))

  // Test pages (?verify / ?debug) can seek shot by shot and read the draw stats.
  if (document.body.dataset.debug !== undefined || new URLSearchParams(location.search).has('verify')) {
    (window as Window & {glolIntro?: unknown}).glolIntro = {
      seek: (target: string | number) => director.seek(target),
      shot: () => director.shot(),
      stats: () => director.stats(),
      pause: (on?: boolean) => director.pause(on),
      skip: () => director.skip(),
      duration: director.duration,
    }
    cleanup.push(() => { delete (window as Window & {glolIntro?: unknown}).glolIntro })
  }

  const result = await director.done
  ended = true
  // Music fades out as the picture comes back (CSS transition on the overlay; the fade below is a short timer chain).
  const from = music.volume
  let step = 0
  const fade = window.setInterval(() => {
    step++
    music.volume = from * Math.max(0, 1 - step / 14)
    if (step >= 14) { clearInterval(fade); music.pause(); music.removeAttribute('src'); music.load() }
  }, 100)
  root.classList.remove('in')
  await new Promise(resolve => setTimeout(resolve, 650))
  close()
  return result
}
