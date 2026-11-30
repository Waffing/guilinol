import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {build} from 'esbuild'

const dir = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(dir, '../../..')

const built = await build({
  entryPoints: [path.join(dir, 'orientation.ts')],
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  write: false,
  plugins: [
    {
      name: 'stub-css-and-prefs',
      setup(b) {
        b.onResolve({filter: /\.css$/}, args => ({path: args.path, namespace: 'empty-css'}))
        b.onLoad({filter: /.*/, namespace: 'empty-css'}, () => ({contents: '', loader: 'js'}))
        b.onResolve({filter: /\.\/prefs$/}, args => ({path: args.path, namespace: 'stub-prefs'}))
        b.onLoad({filter: /.*/, namespace: 'stub-prefs'}, () => ({
          contents: 'export const prefs = () => ({ autoFullscreen: true })',
          loader: 'js',
        }))
      },
    },
  ],
})

const mod = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].text).toString('base64')}`)
const {
  FS_TEXT,
  fsActive,
  fsSupported,
  fsEntryState,
  fsUnsupportedText,
  toggleFullscreen,
  lockOrientation,
  requestFs,
} = mod

function makeEnv(opts = {}) {
  const listeners = new Map()
  const calls = []
  const toasts = []
  let activeEl = opts.initialFs ? {} : null
  const emit = (type) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn()
  }
  const doc = {
    documentElement: {
      ...(opts.noStandardFs ? {} : {
        requestFullscreen: opts.requestFullscreen ?? (async (arg) => {
          calls.push(['requestFullscreen', arg])
          if (opts.rejectFs) throw new Error('denied')
          activeEl = doc.documentElement
          emit('fullscreenchange')
        }),
      }),
      ...(opts.webkitFs ? {
        webkitRequestFullscreen: () => {
          calls.push(['webkitRequestFullscreen'])
          if (opts.webkitSucceeds !== false) {
            setTimeout(() => {
              activeEl = doc.documentElement
              emit('webkitfullscreenchange')
            }, 5)
          } else {
            setTimeout(() => emit('webkitfullscreenerror'), 5)
          }
        },
      } : {}),
    },
    get fullscreenElement() { return opts.webkitFs ? undefined : activeEl },
    get webkitFullscreenElement() { return opts.webkitFs ? activeEl : undefined },
    fullscreenEnabled: opts.fullscreenEnabled,
    webkitFullscreenEnabled: opts.webkitFullscreenEnabled,
    exitFullscreen: opts.noStandardFs ? undefined : (async () => {
      calls.push(['exitFullscreen'])
      activeEl = null
      emit('fullscreenchange')
    }),
    webkitExitFullscreen: opts.webkitFs ? (() => {
      calls.push(['webkitExitFullscreen'])
      activeEl = null
      emit('webkitfullscreenchange')
    }) : undefined,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type).add(fn)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
  }
  const scr = {
    orientation: opts.noOrientation ? undefined : {
      lock: opts.lockFn ?? (async (mode) => {
        calls.push(['orientation.lock', mode])
        if (opts.rejectLock) throw new Error('lock rejected')
      }),
      unlock: () => { calls.push(['orientation.unlock']) },
    },
  }
  const view = opts.portrait ? {innerWidth: 390, innerHeight: 844} : {innerWidth: 844, innerHeight: 390}
  const env = {
    doc,
    scr,
    view,
    touch: opts.touch ?? true,
    standalone: opts.standalone ?? false,
    settleMs: 30,
    toast: (text, ms) => toasts.push({text, ms}),
  }
  return {env, calls, toasts, emit, setActive: (v) => { activeEl = v ? doc.documentElement : null }}
}

test('IDOK-635: mobile tap enters fullscreen and locks landscape', async () => {
  const {env, calls, toasts} = makeEnv({touch: true, portrait: true})
  const outcome = await toggleFullscreen(env)
  assert.equal(outcome, 'fullscreen-landscape')
  assert.equal(fsActive(env.doc), true)
  assert.deepEqual(calls, [
    ['requestFullscreen', {navigationUI: 'hide'}],
    ['orientation.lock', 'landscape'],
  ])
  assert.equal(toasts.length, 0)
})

test('IDOK-635: refused orientation lock keeps fullscreen and shows portrait turn hint', async () => {
  const {env, calls, toasts} = makeEnv({touch: true, portrait: true, rejectLock: true})
  const outcome = await toggleFullscreen(env)
  assert.equal(outcome, 'fullscreen-portrait')
  assert.equal(fsActive(env.doc), true)
  assert.equal(calls.some(c => c[0] === 'exitFullscreen'), false)
  assert.equal(toasts.length, 1)
  assert.equal(toasts[0].text, FS_TEXT.turn)
})

test('IDOK-635: tapping again while fullscreen in landscape unlocks orientation and exits fullscreen', async () => {
  const {env, calls, toasts} = makeEnv({touch: true, portrait: false, initialFs: true})
  const outcome = await toggleFullscreen(env)
  assert.equal(outcome, 'exited')
  assert.equal(fsActive(env.doc), false)
  assert.deepEqual(calls, [
    ['orientation.unlock'],
    ['exitFullscreen'],
  ])
  assert.equal(toasts.length, 0)
})

test('IDOK-635: iOS Safari fallback (no Fullscreen API) never throws and shows graceful toast', async () => {
  const portraitCase = makeEnv({touch: true, portrait: true, noStandardFs: true, noOrientation: true})
  assert.equal(fsSupported(portraitCase.env.doc), false)
  assert.equal(await toggleFullscreen(portraitCase.env), 'unsupported')
  assert.equal(portraitCase.toasts[0]?.text, FS_TEXT.noApiPortrait)

  const landscapeCase = makeEnv({touch: true, portrait: false, noStandardFs: true, noOrientation: true})
  assert.equal(await toggleFullscreen(landscapeCase.env), 'unsupported')
  assert.equal(landscapeCase.toasts[0]?.text, FS_TEXT.noApiLandscape)

  const standaloneCase = makeEnv({touch: true, portrait: false, standalone: true, noStandardFs: true})
  assert.equal(fsUnsupportedText(standaloneCase.env), '')
})

test('IDOK-635: webkit-prefixed fullscreen settles cleanly via webkitfullscreenchange', async () => {
  const {env, calls} = makeEnv({touch: true, portrait: false, noStandardFs: true, webkitFs: true})
  assert.equal(fsSupported(env.doc), true)
  const ok = await requestFs(env.doc, 60)
  assert.equal(ok, true)
  assert.equal(fsActive(env.doc), true)
  assert.equal(calls[0][0], 'webkitRequestFullscreen')
})

test('IDOK-635: desktop fullscreen skips orientation lock and returns fullscreen', async () => {
  const {env, calls, toasts} = makeEnv({touch: false, portrait: false})
  const outcome = await toggleFullscreen(env)
  assert.equal(outcome, 'fullscreen')
  assert.deepEqual(calls, [['requestFullscreen', {navigationUI: 'hide'}]])
  assert.equal(toasts.length, 0)
})

test('IDOK-635: hanging orientation.lock times out safely without freezing caller', async () => {
  const hanging = {orientation: {lock: () => new Promise(() => {})}}
  const ok = await lockOrientation(hanging, 20)
  assert.equal(ok, false)
})

test('IDOK-635: fsEntryState reports accurate semantic labels and aria state', () => {
  assert.deepEqual(fsEntryState(false, true), {label: '全屏横屏', pressed: 'false', fullscreen: 'off'})
  assert.deepEqual(fsEntryState(false, false), {label: '全屏', pressed: 'false', fullscreen: 'off'})
  assert.deepEqual(fsEntryState(true, true), {label: '退出全屏', pressed: 'true', fullscreen: 'on'})
})

test('IDOK-635: color-scheme opt-out and SVG mask hygiene invariants', () => {
  const html = readFileSync(path.join(root, 'web/index.html'), 'utf8')
  assert.match(html, /<meta\s+name="color-scheme"\s+content="only light">/i)

  const theme = readFileSync(path.join(root, 'web/src/ui/theme.css'), 'utf8')
  assert.match(theme, /color-scheme:\s*only light/)
  assert.match(theme, /forced-color-adjust:\s*none/)

  for (const name of ['ico-fullscreen.svg', 'ico-fullscreen-exit.svg', 'ico-about.svg']) {
    const svg = readFileSync(path.join(root, 'web/src/ui', name), 'utf8')
    assert.ok(Buffer.byteLength(svg, 'utf8') <= 2560, `${name} exceeds 2.5KB`)
    assert.equal(svg.includes('--'), false, `${name} must not contain -- (breaks CSS mask)`)
    assert.match(svg, /viewBox="0 0 24 24"/)
  }
})
