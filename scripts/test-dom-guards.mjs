import assert from 'node:assert/strict'
import { test } from 'node:test'
import { onModalOpen, safeSetPointerCapture, safeShowModal } from '../web/src/lib/dom-guards.ts'

test('safeSetPointerCapture skips detached elements and absorbs InvalidStateError', () => {
  let captured = null
  const connected = {
    isConnected: true,
    setPointerCapture(id) { captured = id },
  }
  assert.equal(safeSetPointerCapture(connected, 7), true)
  assert.equal(captured, 7)

  let detachedCalled = false
  const detached = {
    isConnected: false,
    setPointerCapture() { detachedCalled = true },
  }
  assert.equal(safeSetPointerCapture(detached, 7), false)
  assert.equal(detachedCalled, false)

  const throwing = {
    isConnected: true,
    setPointerCapture() { throw new DOMException('InvalidStateError', 'InvalidStateError') },
  }
  assert.equal(safeSetPointerCapture(throwing, 7), false)
  assert.equal(safeSetPointerCapture(null, 7), false)
})

test('safeShowModal avoids double-open InvalidStateError, skips detached dialogs, and falls back safely', () => {
  let showCalls = 0
  const openDialog = {
    isConnected: true,
    open: true,
    showModal() { showCalls++; throw new DOMException('already open', 'InvalidStateError') },
    setAttribute() {},
  }
  assert.equal(safeShowModal(openDialog), true)
  assert.equal(showCalls, 0)

  const closedDialog = {
    isConnected: true,
    open: false,
    showModal() { showCalls++; this.open = true },
    setAttribute() {},
  }
  assert.equal(safeShowModal(closedDialog), true)
  assert.equal(showCalls, 1)
  assert.equal(closedDialog.open, true)

  const detachedDialog = {
    isConnected: false,
    open: false,
    showModal() { throw new Error('should not call') },
    setAttribute() {},
  }
  assert.equal(safeShowModal(detachedDialog), false)

  const fallbackDialog = {
    isConnected: true,
    open: false,
    showModal() { throw new Error('unsupported') },
    setAttribute(k) { if (k === 'open') this.open = true },
  }
  assert.equal(safeShowModal(fallbackDialog), true)
  assert.equal(fallbackDialog.open, true)
})

test('onModalOpen notifies subscribers on successful showModal and fallback, supports unsubscribe, and isolates errors', () => {
  const seen = []
  const offA = onModalOpen(d => seen.push(d))
  const offBad = onModalOpen(() => { throw new Error('boom') })

  const modal = {
    isConnected: true,
    open: false,
    showModal() { this.open = true },
    setAttribute() {},
  }
  assert.equal(safeShowModal(modal), true)
  assert.deepEqual(seen, [modal])

  const detached = {
    isConnected: false,
    open: false,
    showModal() { this.open = true },
    setAttribute() {},
  }
  assert.equal(safeShowModal(detached), false)
  assert.equal(seen.length, 1)

  const fallback = {
    isConnected: true,
    open: false,
    showModal() { throw new Error('unsupported') },
    setAttribute(k) { if (k === 'open') this.open = true },
  }
  assert.equal(safeShowModal(fallback), true)
  assert.deepEqual(seen, [modal, fallback])

  offA()
  offBad()
  const afterUnsub = {
    isConnected: true,
    open: false,
    showModal() { this.open = true },
    setAttribute() {},
  }
  assert.equal(safeShowModal(afterUnsub), true)
  assert.equal(seen.length, 2)
})
