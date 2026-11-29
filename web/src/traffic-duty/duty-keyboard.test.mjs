// IDOK-677: desktop Q / E / F on duty, through real KeyboardEvents on an EventTarget.
// Run: node --import tsx --test web/src/traffic-duty/duty-keyboard.test.mjs
import assert from 'node:assert/strict'
import {afterEach, beforeEach, test} from 'node:test'

class KeyboardEvent extends Event {
  constructor(type, init = {}) {
    super(type, {bubbles: true, cancelable: true})
    this.code = init.code
    this.repeat = Boolean(init.repeat)
  }
}

/** The solo-mode page: the shop overlay stays mounted, opens with `.show` and never carries `hidden`. */
function soloDocument() {
  const overlay = {show: false}
  const matches = selector => {
    const s = selector.trim()
    if (s === '.shop-overlay' || s === '.shop-overlay:not([hidden])') return true
    return s === '.shop-overlay.show' && overlay.show
  }
  return {
    overlay,
    activeElement: null,
    body: {dataset: {}, hasAttribute: () => false},
    querySelector: list => (list.split(',').some(matches) ? {} : null),
  }
}

const {bindDutyKeyboard, createDutyKeysController} = await import('./duty-keys.ts')
const {createCitationLedger} = await import('./handover/index.ts')
const {isModalOrOverlayOpen} = await import('../walk/input-guard.ts')
const {createInteractArbiter} = await import('../walk/interact-arbiter.ts')

let win, doc, saved
beforeEach(() => {
  saved = {window: globalThis.window, document: globalThis.document}
  win = new EventTarget()
  doc = soloDocument()
  globalThis.window = win
  globalThis.document = doc
})
afterEach(() => {
  globalThis.window = saved.window
  globalThis.document = saved.document
})

function setup(options, active = () => true) {
  const calls = []
  const keys = createDutyKeysController({
    isDutyActive: active,
    getPlayerPos: () => ({x: 0, y: 0, z: 0}),
    getPlayerForward: () => ({x: 0, z: 1}),
    getActors: () => [],
    ledger: createCitationLedger(),
    sound: false,
    playGesture: kind => calls.push(kind),
  })
  const binding = bindDutyKeyboard(win, keys, active, options)
  return {keys, calls, binding}
}
const down = (code, target = win) => {
  const event = new KeyboardEvent('keydown', {code})
  target.dispatchEvent(event)
  return event
}
const up = code => win.dispatchEvent(new KeyboardEvent('keyup', {code}))

test('Q whistles and E waves while the closed shop overlay is mounted', () => {
  const {calls, keys} = setup()
  assert.equal(down('KeyQ').defaultPrevented, true)
  down('KeyE')
  up('KeyE')
  assert.deepEqual(calls, ['whistle', 'flag_stop'])
  down('KeyE')
  keys.step(0.35)
  keys.step(0.35)
  up('KeyE')
  assert.deepEqual(calls, ['whistle', 'flag_stop', 'flag_go'], 'holding E for 0.6 s releases, without a second wave')
})

test('an open shop overlay or a focused text input still swallows the keys', () => {
  const {calls} = setup()
  doc.overlay.show = true
  down('KeyQ')
  doc.overlay.show = false
  doc.activeElement = {tagName: 'INPUT', closest: () => null}
  down('KeyQ')
  down('KeyE')
  up('KeyE')
  assert.deepEqual(calls, [])
})

test('E held through an interruption does not release by itself afterwards', () => {
  let active = true
  const {calls, keys} = setup(undefined, () => active)
  down('KeyE')
  active = false
  up('KeyE')
  active = true
  keys.step(0.5)
  keys.step(0.5)
  assert.deepEqual(calls, [])
})

test('Q keeps working while the ticket terminal is up, E does not', () => {
  const calls = []
  const keys = createDutyKeysController({
    isDutyActive: () => true,
    getPlayerPos: () => ({x: 0, y: 0, z: 0}),
    getActors: () => [],
    ledger: createCitationLedger(),
    sound: false,
    playGesture: kind => calls.push(kind),
  })
  bindDutyKeyboard(win, keys, () => false, {isWhistleActive: () => true})
  down('KeyQ')
  down('KeyE')
  up('KeyE')
  assert.equal(calls.filter(kind => kind === 'whistle').length, 1)

  doc.body.dataset.tdTerminalOpen = '1'
  assert.equal(isModalOrOverlayOpen(doc), true)
  assert.equal(isModalOrOverlayOpen(doc, {ignoreFineTerminal: true}), false)
  doc.overlay.show = true
  assert.equal(isModalOrOverlayOpen(doc, {ignoreFineTerminal: true}), true)
})

test('F with no target asks the duty module for feedback, only on duty', () => {
  let duty = 0
  let vehicle = 0
  let nearVehicle = null
  const arbiter = createInteractArbiter({
    getContext: () => ({
      soloEnabled: true, active: true, modalOrOverlayBlocked: false, crashed: false, standingUp: false,
      pickingUpKind: null, aboardKind: null, inQuietZone: false, nearDownedVehicle: null, nearShop: null,
      nearServiceBay: null, nearTicketHandover: null, nearTrafficViolator: null, nearDutyOfficer: null,
      nearVehicle, nearDamagedVehicle: null, nearBoat: null,
    }),
    onOpenShop() {},
    onOpenService() {},
    onVehicleOrBoatInteract: () => vehicle++,
    onWhistleCite: () => duty++,
  })
  down('KeyF')
  assert.equal(duty, 0)
  doc.body.dataset.duty = 'active'
  doc.body.dataset.tdDutyActive = '1'
  down('KeyF')
  assert.equal(duty, 1)
  nearVehicle = {kind: 'bicycle', distance: 1, ownership: 'shared'}
  down('KeyF')
  assert.deepEqual([duty, vehicle], [1, 1], 'mounting a bike is unchanged')
  arbiter.dispose()
})
