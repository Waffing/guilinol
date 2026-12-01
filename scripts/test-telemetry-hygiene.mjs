import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import {
  EXPECTED_ABORT_MESSAGE_RE,
  THIRD_PARTY_WEBVIEW_ERROR_RE,
  createExpectedAbort,
  describeRejectionReason,
  installExpectedAbortGuard,
  isAbortError,
  isCrossOriginScriptError,
  isExpectedAbort,
  isThirdPartyWebViewError,
  sendTelemetryPayload,
} from '../web/src/lib/error-normalize.ts'
import { validate } from '../server/telemetry.mjs'

test('createExpectedAbort tags only our intentional cancellations and preserves AbortError name', () => {
  const expected = createExpectedAbort('stream-evict')
  assert.equal(expected.name, 'AbortError')
  assert.equal(isExpectedAbort(expected), true)
  assert.equal(isAbortError(expected), true)

  const genericAbort = new DOMException('other', 'AbortError')
  assert.equal(isExpectedAbort(genericAbort), false)
  assert.equal(isAbortError(genericAbort), true)

  const realTimeout = new Error('Landing timed out')
  assert.equal(isExpectedAbort(realTimeout), false)
  assert.equal(isAbortError(realTimeout), false)
})

test('isCrossOriginScriptError isolates Script error. without swallowing same-origin errors', () => {
  assert.equal(isCrossOriginScriptError({ message: 'Script error.', filename: '', lineno: 0, error: null }), true)
  assert.equal(isCrossOriginScriptError({ message: 'TypeError: x is null', filename: 'main.js', lineno: 10, error: new TypeError('x') }), false)
  assert.equal(isCrossOriginScriptError({ message: 'Script error.', filename: 'https://glol.rcpd.cc/assets/main.js', lineno: 1, error: null }), false)
})

test('describeRejectionReason serializes plain objects instead of [object Object] and handles circular refs', () => {
  const plain = describeRejectionReason({ code: 'E_NET', status: 502, message: 'bad gateway' })
  assert.equal(plain.isPlainObject, true)
  assert.match(plain.summary, /code=E_NET/)
  assert.match(plain.summary, /status=502/)
  assert.match(plain.summary, /message=bad gateway/)
  assert.equal(plain.summary.includes('[object Object]'), false)

  const circular = {}
  circular.self = circular
  const circInfo = describeRejectionReason(circular)
  assert.equal(circInfo.isPlainObject, true)
  assert.match(circInfo.summary, /keys=self/)

  const err = new Error('boom')
  err.stack = 'Error: boom\n    at foo (https://glol.rcpd.cc/assets/main-abc.js:123:45)'
  const errInfo = describeRejectionReason(err)
  assert.equal(errInfo.filename, 'main-abc.js')
  assert.equal(errInfo.line, 123)
  assert.equal(errInfo.isPlainObject, false)
})

test('sendTelemetryPayload falls back to keepalive fetch when navigator.sendBeacon is unavailable', () => {
  const blob = new Blob(['{}'], { type: 'application/json' })
  const fetchCalls = []
  const okFallback = sendTelemetryPayload('/api/t', blob, {}, async (url, init) => {
    fetchCalls.push({ url, init })
    return new Response(null, { status: 204 })
  })
  assert.equal(okFallback, true)
  assert.equal(fetchCalls.length, 1)
  assert.equal(fetchCalls[0].url, '/api/t')
  assert.equal(fetchCalls[0].init.method, 'POST')
  assert.equal(fetchCalls[0].init.keepalive, true)

  let beaconCalled = false
  const okBeacon = sendTelemetryPayload('/api/t', blob, { sendBeacon() { beaconCalled = true; return true } }, fetch)
  assert.equal(okBeacon, true)
  assert.equal(beaconCalled, true)
})

test('server telemetry validate accepts errorKind=script alongside existing kinds', () => {
  const ok = validate({
    sid: randomUUID(),
    context: { device: 'mobile' },
    rows: [{ kind: 'error', count: 1, errorKind: 'script', signature: 'deadbeef' }],
  })
  assert.equal(ok, true)
})

test('installExpectedAbortGuard runs before downstream Sentry/MXANA listeners at AT_TARGET and aligns regex', () => {
  const target = new EventTarget()
  installExpectedAbortGuard(target)
  // Idempotent second install does not duplicate listeners.
  installExpectedAbortGuard(target)

  const seen = []
  target.addEventListener('unhandledrejection', event => {
    seen.push(event.reason)
  })

  const expected = createExpectedAbort('stream-evict')
  assert.equal(EXPECTED_ABORT_MESSAGE_RE.test(`AbortError: ${expected.message}`), true)
  assert.equal(EXPECTED_ABORT_MESSAGE_RE.test(expected.message), true)
  assert.equal(EXPECTED_ABORT_MESSAGE_RE.test('TypeError: cannot read properties'), false)

  const evExpected = Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason: expected })
  target.dispatchEvent(evExpected)
  assert.equal(evExpected.defaultPrevented, true)
  assert.equal(seen.length, 0)

  const realErr = new TypeError('real failure')
  const evReal = Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason: realErr })
  target.dispatchEvent(evReal)
  assert.equal(evReal.defaultPrevented, false)
  assert.deepEqual(seen, [realErr])
})

test('FRONTEND-D: isThirdPartyWebViewError filters injected window.android.unLoad errors without masking app errors', () => {
  assert.equal(isThirdPartyWebViewError(new TypeError('window.android.unLoad is not a function')), true)
  assert.equal(isThirdPartyWebViewError(null, 'TypeError: window.android.unLoad is not a function'), true)
  assert.equal(THIRD_PARTY_WEBVIEW_ERROR_RE.test('android.unLoad is not a function'), true)
  assert.equal(isThirdPartyWebViewError(new TypeError("Cannot read properties of undefined (reading 'preloadWalk')")), false)
  assert.equal(isThirdPartyWebViewError(new Error('normal failure')), false)
})
