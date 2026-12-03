// IDOK-792 C（含 IDOK-794 审查补充）：壳浏览器注入脚本错误只能按「栈里全是它自己的帧」过滤，
// 带本站帧（origin 或本站产物路径）的同类错误必须照常上报，否则会把真 bug 一起吞掉。
import assert from 'node:assert/strict'
import test from 'node:test'
import {isInjectedBrowserScriptError, isInjectedBrowserScriptFile} from '../web/src/lib/error-normalize.ts'

const ORIGIN = 'https://glol.rcpd.cc'
const msg = "TypeError: undefined is not an object (evaluating 'a.tagName.match')"

const err = (frames) => {
  const e = new Error(msg)
  e.stack = [msg, ...frames].join('\n')
  return e
}

test('UC 注入脚本抛的错按栈识别', () => {
  assert.equal(isInjectedBrowserScriptError(err([
    '    at ucbrowser_script.js:94:461',
    '    at ucbrowser_script.js:113:479',
  ]), ORIGIN), true)
})

test('带本站 origin 帧的同类错误不被过滤', () => {
  assert.equal(isInjectedBrowserScriptError(err([
    '    at render https://glol.rcpd.cc/assets/index-abc123.js:24:813',
    '    at ucbrowser_script.js:94:461',
  ]), ORIGIN), false)
})

test('本站产物走相对/CDN 路径时也不被过滤（IDOK-794 #4）', () => {
  assert.equal(isInjectedBrowserScriptError(err([
    '    at render ./assets/index-abc123.js:24:813',
    '    at ucbrowser_script.js:94:461',
  ]), ORIGIN), false)
  assert.equal(isInjectedBrowserScriptError(err([
    '    at render https://cdn.example.com/assets/index-abc123.js:24:813',
    '    at ucbrowser_script.js:94:461',
  ]), ORIGIN), false)
})

test('变体文件名仍能识别，形近文件名不误判', () => {
  assert.equal(isInjectedBrowserScriptError(err(['    at ucbrowser_script_v2.js:1:2']), ORIGIN), true)
  assert.equal(isInjectedBrowserScriptError(err(['    at myucbrowser_script.js:1:2']), ORIGIN), false)
})

test('非 Error 输入不误判；不传 origin 时仍按栈判定', () => {
  assert.equal(isInjectedBrowserScriptError(null), false)
  assert.equal(isInjectedBrowserScriptError(undefined), false)
  assert.equal(isInjectedBrowserScriptError('ucbrowser_script.js'), false)
  assert.equal(isInjectedBrowserScriptError(err(['    at ucbrowser_script.js:94:461'])), true)
})

test('只有文件名时（非 Error 抛法）按 filename 过滤', () => {
  assert.equal(isInjectedBrowserScriptFile('ucbrowser_script.js'), true)
  assert.equal(isInjectedBrowserScriptFile('https://glol.rcpd.cc/assets/index-abc.js'), false)
  assert.equal(isInjectedBrowserScriptFile(''), false)
  assert.equal(isInjectedBrowserScriptFile(undefined), false)
})
