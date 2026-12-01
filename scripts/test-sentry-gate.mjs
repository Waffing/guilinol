import assert from 'node:assert/strict'
import test from 'node:test'
import * as Sentry from '@sentry/browser'
import { isPrivateOrLocalHostname, isProductionBrowser } from '../web/src/sentry.ts'
import { hasOwnOriginFrame, isFramelessSyntaxError, isInjectedRejectionEvent, isInjectedRejectionObject, isThirdPartyWebViewError, isTransportTypeError } from '../web/src/lib/error-normalize.ts'
import { resolveServerSentryConfig } from '../server/instrument.mjs'

test('isProductionBrowser allows only https://glol.rcpd.cc and blocks localhost/LAN/preview', () => {
  assert.equal(isProductionBrowser({ protocol: 'https:', hostname: 'glol.rcpd.cc' }), true)
  assert.equal(isProductionBrowser({ protocol: 'http:', hostname: 'glol.rcpd.cc' }), false)
  assert.equal(isProductionBrowser({ protocol: 'http:', hostname: 'localhost' }), false)
  assert.equal(isProductionBrowser({ protocol: 'https:', hostname: 'localhost' }), false)
  assert.equal(isProductionBrowser({ protocol: 'http:', hostname: '127.0.0.1' }), false)
  assert.equal(isProductionBrowser({ protocol: 'https:', hostname: '192.168.1.10' }), false)
  assert.equal(isProductionBrowser({ protocol: 'https:', hostname: '10.42.0.9' }), false)
  assert.equal(isProductionBrowser({ protocol: 'https:', hostname: '172.16.0.2' }), false)
  assert.equal(isProductionBrowser({ protocol: 'https:', hostname: 'abc123.guilinol.pages.dev' }), false)
  assert.equal(isPrivateOrLocalHostname('dev.local'), true)
  assert.equal(isPrivateOrLocalHostname('glol.rcpd.cc'), false)
})

test('browser sentry does not initialize or transmit events on localhost even when DSN is present', async () => {
  let requests = 0
  const prevFetch = globalThis.fetch
  const prevLoc = globalThis.location
  globalThis.fetch = async () => {
    requests++
    return new Response('{}', { status: 200 })
  }
  globalThis.location = { protocol: 'http:', hostname: 'localhost', href: 'http://localhost:5173/' }
  try {
    // Load sentry.ts in a clean query-busted module or inspect via explicit initSentry
    const { initSentry, sentryEnabled, captureError } = await import('../web/src/sentry.ts?localtest=1')
    assert.equal(sentryEnabled, false)
    initSentry({ protocol: 'http:', hostname: 'localhost' })
    initSentry({ protocol: 'http:', hostname: '127.0.0.1' })
    initSentry({ protocol: 'https:', hostname: '192.168.1.5' })
    captureError(new Error('should not report locally'))
    assert.equal(Sentry.getClient(), undefined)
    assert.equal(requests, 0)
  } finally {
    globalThis.fetch = prevFetch
    globalThis.location = prevLoc
  }
})

test('resolveServerSentryConfig gates strictly on k8s production env and never uses pod name', () => {
  const dsn = 'https://example@sentry.invalid/1'
  assert.equal(resolveServerSentryConfig({ SENTRY_DSN: dsn }).enabled, false)
  assert.equal(resolveServerSentryConfig({ SENTRY_DSN: dsn, NODE_ENV: 'production' }).enabled, false)
  assert.equal(resolveServerSentryConfig({
    SENTRY_DSN: dsn, NODE_ENV: 'production', KUBERNETES_SERVICE_HOST: '10.43.0.1',
    K8S_NAMESPACE: 'staging', K8S_NODE_NAME: 'cn-hk-fxy-01',
  }).enabled, false)
  assert.equal(resolveServerSentryConfig({
    SENTRY_DSN: dsn, NODE_ENV: 'production', KUBERNETES_SERVICE_HOST: '10.43.0.1',
    K8S_NAMESPACE: 'idoknow', K8S_NODE_NAME: 'dev-node', SENTRY_PROD_NODE: 'cn-hk-fxy-01',
  }).enabled, false)
  assert.equal(resolveServerSentryConfig({
    SENTRY_DSN: dsn, NODE_ENV: 'production', KUBERNETES_SERVICE_HOST: '10.43.0.1',
    K8S_NAMESPACE: 'idoknow', K8S_NODE_NAME: 'cn-hk-fxy-01', PUBLIC_ORIGIN: 'http://localhost:3000',
  }).enabled, false)

  const prod = resolveServerSentryConfig({
    SENTRY_DSN: dsn, NODE_ENV: 'production', KUBERNETES_SERVICE_HOST: '10.43.0.1',
    K8S_NAMESPACE: 'idoknow', K8S_NODE_NAME: 'cn-hk-fxy-01', SENTRY_PROD_NODE: 'cn-hk-fxy-01',
    PUBLIC_ORIGIN: 'https://glol.rcpd.cc', HOSTNAME: 'random-pod-xyz',
  })
  assert.equal(prod.enabled, true)
  assert.equal(prod.environment, 'production-hk01')
  assert.equal(prod.node, 'cn-hk-fxy-01')
})

test('注入脚本噪音过滤：必须无本站帧才拦，带本站帧一律照常上报 (IDOK-715 Z/11/R)', () => {
  const origin = 'https://glol.rcpd.cc'
  const foreign = {exception: {values: [{type: 'Error', value: 'jsBridge is not defined', stacktrace: {frames: [{filename: '<anonymous>'}]}}]}}
  const ours = {exception: {values: [{type: 'Error', value: 'boom', stacktrace: {frames: [{filename: `${origin}/assets/index-abc123.js`}]}}]}}
  assert.equal(hasOwnOriginFrame(foreign, origin), false)
  assert.equal(hasOwnOriginFrame(ours, origin), true)
  // 相对路径的自家 chunk 也算本站帧
  assert.equal(hasOwnOriginFrame({exception: {values: [{stacktrace: {frames: [{filename: '/assets/walk-D3fG.js'}]}}]}}, origin), true)

  // 普通对象拒绝：键恰为 code + message 才算注入噪音
  assert.equal(isInjectedRejectionObject({code: 'E_NO', message: 'nope'}), true)
  assert.equal(isInjectedRejectionObject({code: 'E_NO', message: 'nope', extra: 1}), false)
  assert.equal(isInjectedRejectionObject(new Error('x')), false)
  assert.equal(isInjectedRejectionObject({code: 403, message: 'forbidden'}), true)

  // 无文件信息的 SyntaxError 才算噪音
  assert.equal(isFramelessSyntaxError({exception: {values: [{type: 'SyntaxError', value: 'bad', stacktrace: {frames: [{filename: '<anonymous>'}]}}]}}), true)
  assert.equal(isFramelessSyntaxError({exception: {values: [{type: 'SyntaxError', value: 'bad', stacktrace: {frames: [{filename: '/assets/index-abc.js'}]}}]}}), false)
  assert.equal(isFramelessSyntaxError({exception: {values: [{type: 'TypeError', value: 'bad', stacktrace: {frames: []}}]}}), false)
})

test('国产安卓壳注入与传输失败归类 (IDOK-715 13/16/M/P)', () => {
  // 壳浏览器注入
  assert.equal(isThirdPartyWebViewError(undefined, 'TypeError: UCShellJava.sdkEventFire is not a function'), true)
  assert.equal(isThirdPartyWebViewError(new ReferenceError('LIDNotifyId is not defined')), true)
  assert.equal(isThirdPartyWebViewError(undefined, 'TypeError: ourOwnThing is not a function'), false)

  // Sentry 归一化后的注入拒绝
  const injected = {exception: {values: [{type: 'UnhandledRejection', value: 'Object captured as promise rejection with keys: code, message'}]}}
  assert.equal(isInjectedRejectionEvent(injected), true)
  assert.equal(isInjectedRejectionEvent({exception: {values: [{type: 'UnhandledRejection', value: 'Object captured as promise rejection with keys: code, message, extra'}]}}), false)
  assert.equal(isInjectedRejectionEvent({exception: {values: [{type: 'TypeError', value: 'keys: code, message'}]}}), false)

  // 纯传输失败 TypeError（降级为 warning，而不是丢弃）
  assert.equal(isTransportTypeError({exception: {values: [{type: 'TypeError', value: 'Load failed'}]}}), true)
  assert.equal(isTransportTypeError({exception: {values: [{type: 'TypeError', value: 'Failed to fetch'}]}}), true)
  assert.equal(isTransportTypeError({exception: {values: [{type: 'TypeError', value: 'Cannot read properties of undefined'}]}}), false)
  assert.equal(isTransportTypeError({exception: {values: [{type: 'RangeError', value: 'Load failed'}]}}), false)
})
