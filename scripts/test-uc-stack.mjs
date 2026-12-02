import {test} from 'node:test'
import assert from 'node:assert/strict'
import {compactFaultFrames,isThirdPartyWebViewError,isUserScriptThrow} from '../web/src/lib/error-normalize.ts'
import {validate} from '../server/telemetry.mjs'

const injected = 'user-script:92:36:22'
const local = 'https://glol.example/assets/index-x.js:24:813'
test('WKWebView throw site, not its Sentry wrapper, determines attribution', () => {
  assert.equal(isUserScriptThrow({stack:`TypeError: Response cannot have a body\ncallback@${injected}\nwrap@${local}`}),true)
  assert.equal(isUserScriptThrow({stack:`boot@${local}\ncallback@${injected}`}),false)
  assert.equal(isUserScriptThrow({}),false)
  const event = files => ({exception:{values:[{stacktrace:{frames:files.map(filename=>({filename}))}}]}})
  assert.equal(isUserScriptThrow(null,event(['index-x.js','user-script:92'])),true)
  assert.equal(isUserScriptThrow(null,event(['user-script:92','index-x.js'])),false)
})

test('retained frames preserve user-script prefix and pass ingestion validation', () => {
  const stack = compactFaultFrames(`boot@${local}\ncallback@${injected}`).join('|')
  assert.equal(stack,'index-x.js:24:813|user-script:92:36:22')
  const accepted = stack => validate({sid:crypto.randomUUID(), context:{}, rows:[{kind:'error',count:1,errorKind:'error',signature:'deadbeef',stack}]})
  assert.equal(accepted(stack),true)
  assert.equal(accepted('other-scheme:92:36:22'),false)
})

test('UC tagName failures require injected frames and no local frame', () => {
  const message = "undefined is not an object (evaluating 'a.tagName.match')"
  const injected = 'match@ucbrowser_script.js:12:3'
  globalThis.location = new URL('https://glol.example')
  try {
    for (const [stack, expected] of [[injected,true], ['',false],
      [injected+'\nboot@https://glol.example/app.js:1:1',false], [injected+'\n at /assets/index.js:1:1',false]]) {
      assert.equal(isThirdPartyWebViewError({message,stack}),expected)
    }
  } finally { delete globalThis.location }
})
