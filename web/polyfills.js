/* 旧浏览器兼容补丁（ES5 写法，必须在所有 module 之前执行）
 *
 * 为什么要有这个文件：
 * 国内大量用户的安卓 WebView / 微信内置浏览器 / 老 UC 停留在 Chrome 80 上下，
 * 缺 structuredClone、Object.hasOwn、AbortSignal.timeout/any、Array.prototype.at、
 * String.prototype.replaceAll。这些 API 在模块顶层就会被调用（例如 smoke/data.ts），
 * 一旦缺失整个应用起不来，用户只看到「structuredClone is not defined」。
 *
 * 由 vite 插件注入到所有 HTML 的 <head> 最前面，并在 dist 里以 /polyfills/<build>.js 发布
 * （URL 带版本，绕开 CDN 对 .js 的长缓存）。
 */
(function () {
  'use strict'
  var g = typeof globalThis !== 'undefined' ? globalThis : typeof self !== 'undefined' ? self : this

  function deepClone(value, seen) {
    if (value === null || typeof value !== 'object') return value
    if (typeof Date === 'function' && value instanceof Date) return new Date(value.getTime())
    if (typeof RegExp === 'function' && value instanceof RegExp) return new RegExp(value.source, value.flags)
    if (typeof Map === 'function' && value instanceof Map) {
      var m = new Map()
      seen = seen || new WeakMap()
      if (seen.has(value)) return seen.get(value)
      seen.set(value, m)
      value.forEach(function (v, k) { m.set(deepClone(k, seen), deepClone(v, seen)) })
      return m
    }
    if (typeof Set === 'function' && value instanceof Set) {
      var s = new Set()
      seen = seen || new WeakMap()
      if (seen.has(value)) return seen.get(value)
      seen.set(value, s)
      value.forEach(function (v) { s.add(deepClone(v, seen)) })
      return s
    }
    if (typeof ArrayBuffer === 'function' && (value instanceof ArrayBuffer || ArrayBuffer.isView(value))) {
      if (value instanceof ArrayBuffer) return value.slice(0)
      return new value.constructor(value)
    }
    var isArr = Object.prototype.toString.call(value) === '[object Array]'
    var out = isArr ? [] : {}
    if (typeof WeakMap === 'function') {
      seen = seen || new WeakMap()
      if (seen.has(value)) return seen.get(value)
      seen.set(value, out)
    }
    if (isArr) {
      for (var i = 0; i < value.length; i++) out[i] = deepClone(value[i], seen)
      return out
    }
    var keys = Object.keys(value)
    for (var j = 0; j < keys.length; j++) out[keys[j]] = deepClone(value[keys[j]], seen)
    return out
  }

  if (typeof g.structuredClone !== 'function') {
    g.structuredClone = function structuredClone(value) { return deepClone(value) }
  }

  if (typeof Object.hasOwn !== 'function') {
    Object.hasOwn = function hasOwn(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key) }
  }

  if (typeof Array.prototype.at !== 'function') {
    Object.defineProperty(Array.prototype, 'at', {
      configurable: true, writable: true,
      value: function at(index) {
        var n = Math.trunc(Number(index)) || 0
        if (n < 0) n += this.length
        if (n < 0 || n >= this.length) return undefined
        return this[n]
      }
    })
  }

  if (typeof String.prototype.replaceAll !== 'function') {
    Object.defineProperty(String.prototype, 'replaceAll', {
      configurable: true, writable: true,
      value: function replaceAll(search, replacement) {
        var src = String(this)
        if (search instanceof RegExp) {
          var flags = search.flags.indexOf('g') === -1 ? search.flags + 'g' : search.flags
          return src.replace(new RegExp(search.source, flags), replacement)
        }
        return src.split(String(search)).join(String(replacement))
      }
    })
  }

  var AC = typeof AbortController === 'function' ? AbortController : null
  if (AC && typeof AbortSignal !== 'undefined') {
    if (typeof AbortSignal.timeout !== 'function') {
      AbortSignal.timeout = function timeout(ms) {
        var ctrl = new AC()
        setTimeout(function () {
          try { ctrl.abort(new DOMException('TimeoutError', 'TimeoutError')) } catch (e) { ctrl.abort() }
        }, ms)
        return ctrl.signal
      }
    }
    if (typeof AbortSignal.any !== 'function') {
      AbortSignal.any = function any(signals) {
        var ctrl = new AC()
        function onAbort() { ctrl.abort(this.reason) }
        for (var i = 0; i < signals.length; i++) {
          var sig = signals[i]
          if (!sig) continue
          if (sig.aborted) { ctrl.abort(sig.reason); break }
          sig.addEventListener('abort', onAbort)
        }
        return ctrl.signal
      }
    }
  }

  if (typeof Promise.allSettled !== 'function') {
    Promise.allSettled = function allSettled(list) {
      return Promise.all((list || []).map(function (p) {
        return Promise.resolve(p).then(
          function (value) { return { status: 'fulfilled', value: value } },
          function (reason) { return { status: 'rejected', reason: reason } }
        )
      }))
    }
  }
})()
