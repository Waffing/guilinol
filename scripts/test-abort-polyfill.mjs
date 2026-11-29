import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import vm from 'node:vm'

const POLYFILL_SRC = readFileSync(new URL('../web/polyfills.js', import.meta.url), 'utf8')

function loadLegacyPolyfills({ brokenDOMException = false, existingAny, existingTimeout } = {}) {
  function LegacyAbortSignal() {}
  if (existingAny) LegacyAbortSignal.any = existingAny
  if (existingTimeout) LegacyAbortSignal.timeout = existingTimeout

  const sandbox = {
    AbortController,
    AbortSignal: LegacyAbortSignal,
    DOMException: brokenDOMException
      ? function BrokenDOMException() { throw new TypeError('Illegal constructor') }
      : DOMException,
    Error,
    TypeError,
    Array,
    Object,
    String,
    Number,
    Math,
    Date,
    RegExp,
    Map,
    Set,
    WeakMap,
    ArrayBuffer,
    Promise,
    Symbol,
    isFinite,
    setTimeout,
    clearTimeout,
  }
  sandbox.globalThis = sandbox
  sandbox.self = sandbox
  vm.runInNewContext(POLYFILL_SRC, sandbox, { filename: 'web/polyfills.js' })
  return sandbox
}

function trackListeners(signal) {
  let added = 0
  let removed = 0
  const origAdd = signal.addEventListener.bind(signal)
  const origRemove = signal.removeEventListener.bind(signal)
  signal.addEventListener = (...args) => { added++; return origAdd(...args) }
  signal.removeEventListener = (...args) => { removed++; return origRemove(...args) }
  return { get added() { return added }, get removed() { return removed } }
}

test('web/polyfills.js AbortSignal.any supports general iterables and attaches zero listeners when any input is pre-aborted', () => {
  const { AbortSignal } = loadLegacyPolyfills()

  const empty = AbortSignal.any([])
  assert.equal(empty.aborted, false)

  // Non-array Iterable (Set and generator)
  const a = new AbortController()
  const b = new AbortController()
  const trackA = trackListeners(a.signal)
  const reasonB = new Error('already-aborted')
  b.abort(reasonB)

  // b is AFTER a; polyfill must NOT leak a listener on a before noticing b is pre-aborted.
  const fromSet = AbortSignal.any(new Set([a.signal, b.signal]))
  assert.equal(fromSet.aborted, true)
  assert.equal(fromSet.reason, reasonB)
  assert.equal(trackA.added, 0)
  assert.equal(trackA.removed, 0)

  function* gen() {
    yield a.signal
    yield b.signal
  }
  const fromGen = AbortSignal.any(gen())
  assert.equal(fromGen.aborted, true)
  assert.equal(fromGen.reason, reasonB)

  assert.throws(() => AbortSignal.any(null), TypeError)
})

test('web/polyfills.js AbortSignal.any cleans up all listeners after first abort (no cloud-session leak)', async () => {
  const { AbortSignal } = loadLegacyPolyfills()
  const longLived = new AbortController()
  const tracker = trackListeners(longLived.signal)

  // Simulate cloud-session repeatedly pairing long-lived events.signal with short AbortSignal.timeout
  for (let i = 0; i < 5; i++) {
    const shortTimeout = AbortSignal.timeout(10)
    const combined = AbortSignal.any([longLived.signal, shortTimeout, longLived.signal])
    await new Promise(resolve => setTimeout(resolve, 25))
    assert.equal(combined.aborted, true)
    assert.equal(combined.reason?.name, 'TimeoutError')
  }
  // Every single listener attached to longLived must have been removed (5 added, 5 removed; deduplicated).
  assert.equal(tracker.added, 5)
  assert.equal(tracker.removed, 5)
})

test('web/polyfills.js AbortSignal.timeout validates delay and falls back to Error with name=TimeoutError', async () => {
  const { AbortSignal } = loadLegacyPolyfills({ brokenDOMException: true })
  assert.throws(() => AbortSignal.timeout(-1), TypeError)
  assert.throws(() => AbortSignal.timeout(Number.NaN), TypeError)
  assert.throws(() => AbortSignal.timeout(Number.POSITIVE_INFINITY), TypeError)

  const sig = AbortSignal.timeout(15)
  assert.equal(sig.aborted, false)
  await new Promise(resolve => setTimeout(resolve, 40))
  assert.equal(sig.aborted, true)
  assert.equal(sig.reason?.name, 'TimeoutError')
})

test('web/polyfills.js does not override existing native AbortSignal.any or AbortSignal.timeout', () => {
  const nativeAny = () => new AbortController().signal
  const nativeTimeout = () => new AbortController().signal
  const { AbortSignal } = loadLegacyPolyfills({ existingAny: nativeAny, existingTimeout: nativeTimeout })
  assert.equal(AbortSignal.any, nativeAny)
  assert.equal(AbortSignal.timeout, nativeTimeout)
})
