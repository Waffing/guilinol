import './intro.css'

// Arrival film (IDOK-904): plays once after a new character is created, over the loading screen, while the city
// streams in around Liangjiang Airport underneath; 玩法指南 can replay it. This module is the light shell (overlay,
// captions, skip, music); the three.js film itself is a separate chunk (./film) fetched only when the film plays.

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

/**
 * Plays the film over everything. Resolves when it ends or is skipped; 'failed' when WebGL or the chunk is unavailable
 * (the caller just carries on). `replay` = started from the guide, the game is already running underneath.
 */
export function playIntro(options: {replay?: boolean} = {}): Promise<IntroResult> {
  if (active) return active
  active = run(options).finally(() => {
    active = undefined
    stop = undefined
    window.dispatchEvent(new CustomEvent('glol:intro', {detail: {playing: false}}))
  })
  window.dispatchEvent(new CustomEvent('glol:intro', {detail: {playing: true, replay: !!options.replay}}))
  return active
}

async function run(options: {replay?: boolean}): Promise<IntroResult> {
  const coarse = matchMedia('(pointer:coarse)').matches
  const root = document.createElement('div')
  root.className = 'intro'
  root.setAttribute('role', 'dialog')
  root.setAttribute('aria-label', '入场动画')
  root.innerHTML = `<canvas class="intro-canvas" aria-hidden="true"></canvas>
    <div class="intro-dip"></div>
    <div class="intro-mark" aria-hidden="true"><b>网上桂林</b><span>GUILIN ONLINE</span></div>
    <div class="intro-cap" aria-live="polite"><b></b><span></span></div>
    <button type="button" class="intro-sound" hidden>点按开启声音</button>
    <button type="button" class="intro-skip">跳过${coarse ? '' : '<kbd>Esc</kbd>'}</button>`
  document.body.append(root)
  document.body.dataset.intro = '1'
  const canvas = root.querySelector<HTMLCanvasElement>('canvas')!
  const dip = root.querySelector<HTMLElement>('.intro-dip')!
  const mark = root.querySelector<HTMLElement>('.intro-mark')!
  const cap = root.querySelector<HTMLElement>('.intro-cap')!
  const soundButton = root.querySelector<HTMLButtonElement>('.intro-sound')!
  const skipButton = root.querySelector<HTMLButtonElement>('.intro-skip')!
  requestAnimationFrame(() => root.classList.add('in'))

  let film: import('./film').Film | undefined
  let filmSeconds = 53
  const music = new Audio()
  music.preload = 'auto'
  music.src = musicUrl()
  music.volume = musicVolume()
  const cleanup: (() => void)[] = []
  let finish: (result: IntroResult) => void = () => {}
  const result = new Promise<IntroResult>(resolve => { finish = resolve })

  try {
    const mod = await import('./film')
    filmSeconds = mod.FILM_SECONDS
    film = mod.createFilm(canvas, coarse)
  } catch (error) {
    console.warn('[intro] film unavailable', error)
    root.remove()
    delete document.body.dataset.intro
    return 'failed'
  }
  const resize = () => film?.resize(root.clientWidth || innerWidth, root.clientHeight || innerHeight)
  resize()
  addEventListener('resize', resize)
  cleanup.push(() => removeEventListener('resize', resize))
  // Your own character in the window seat, if it loads in time (it shares the game's avatar cache).
  void import('../walk/character').then(async ({currentAvatar, previewCharacter}) => {
    const avatar = currentAvatar()
    if (!avatar || !film) return
    const model = await previewCharacter(avatar)
    const {seatCharacter} = await import('./seat')
    if (film) film.setCharacter(seatCharacter(model.scene))
  }).catch(error => console.warn('[intro] character', error))

  // Clock: film time only advances while the page is visible; music follows it.
  let time = 0, last = performance.now(), ended = false
  const tryMusic = () => {
    if (!music.volume) return
    if (Math.abs(music.currentTime - time) > 0.3) { try { music.currentTime = time } catch { /* not seekable yet */ } }
    void music.play().then(() => { soundButton.hidden = true }, () => { soundButton.hidden = false })
  }
  tryMusic()
  const unlock = () => { if (music.paused && !ended) tryMusic() }
  root.addEventListener('pointerdown', unlock)
  soundButton.onclick = event => { event.stopPropagation(); tryMusic() }
  const onVisible = () => {
    last = performance.now()
    if (document.hidden) music.pause()
    else if (!ended) tryMusic()
  }
  document.addEventListener('visibilitychange', onVisible)
  cleanup.push(() => document.removeEventListener('visibilitychange', onVisible))

  const end = (how: IntroResult) => {
    if (ended) return
    ended = true
    if (how === 'skipped') root.classList.add('skipping')
    // Music fades out over the hand-over.
    const from = music.volume, start = performance.now()
    const fade = () => {
      const k = Math.min(1, (performance.now() - start) / 1400)
      music.volume = from * (1 - k)
      if (k < 1) requestAnimationFrame(fade)
      else { music.pause(); music.removeAttribute('src'); music.load() }
    }
    fade()
    root.classList.remove('in')
    setTimeout(() => {
      cancelAnimationFrame(raf)
      cleanup.forEach(off => off())
      film?.dispose()
      film = undefined
      root.remove()
      delete document.body.dataset.intro
      finish(how)
    }, 700)
  }
  const onKey = (event: KeyboardEvent) => {
    if (event.code !== 'Escape') return
    event.preventDefault()
    event.stopImmediatePropagation()
    if (!event.repeat) end('skipped')
  }
  addEventListener('keydown', onKey, true)
  cleanup.push(() => removeEventListener('keydown', onKey, true))
  skipButton.onclick = event => { event.stopPropagation(); end('skipped') }
  stop = () => end('skipped')

  let raf = 0
  let shownCaption = ''
  const frame = (now: number) => {
    raf = requestAnimationFrame(frame)
    if (document.hidden || !film) return
    time += Math.min(0.1, (now - last) / 1000)
    last = now
    // Keep picture on the music's clock when it plays (it is the one that cannot be bent).
    if (!music.paused && music.currentTime > 0 && Math.abs(music.currentTime - time) > 0.25) time = music.currentTime
    if (time >= filmSeconds) { end('done'); return }
    const info = film.render(time)
    dip.style.opacity = String(info.fade)
    mark.style.opacity = String(info.wordmark)
    const key = info.caption ? info.caption.title + '|' + (info.caption.sub ?? '') : ''
    if (key !== shownCaption) {
      shownCaption = key
      if (info.caption) {
        cap.querySelector('b')!.textContent = info.caption.title
        cap.querySelector('span')!.textContent = info.caption.sub ?? ''
      }
      cap.classList.toggle('show', !!info.caption)
    }
  }
  raf = requestAnimationFrame(frame)
  // Test pages (?verify / ?debug) can seek the film and read its draw stats.
  if (document.body.dataset.debug !== undefined) (window as Window & {glolIntro?: unknown}).glolIntro = {
    seek: (t: number) => { time = t; last = performance.now(); try { music.currentTime = t } catch { /* not loaded */ } },
    stats: () => film?.stats(),
    time: () => time,
  }
  return result
}
