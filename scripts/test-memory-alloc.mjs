import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  allocateWithDowngrade,
  allocateWithDowngradeSync,
  isAllocationError,
  readMemoryDiagnostics,
} from '../web/src/lib/memory-alloc.ts'

test('isAllocationError classifies ArrayBuffer OOM errors without matching unrelated errors', () => {
  assert.equal(isAllocationError(new RangeError('Array buffer allocation failed')), true)
  assert.equal(isAllocationError(new Error('WebGL Out of memory')), true)
  assert.equal(isAllocationError(new RangeError('Invalid typed array length: 9999999999')), true)
  assert.equal(isAllocationError(new TypeError('Cannot read properties of null')), false)
  assert.equal(isAllocationError(null), false)
})

test('readMemoryDiagnostics reports requestedBytes and safe deviceMemory snapshot', () => {
  const diag = readMemoryDiagnostics(12_582_912)
  assert.equal(diag.requestedBytes, 12_582_912)
  assert.ok(diag.deviceMemory === null || typeof diag.deviceMemory === 'number')
  assert.ok(diag.dpr === null || typeof diag.dpr === 'number')
})

test('FRONTEND-F: allocateWithDowngradeSync steps down resolution on Array buffer allocation failed and emits diagnostics', () => {
  const tried = []
  const downgrades = []
  const res = allocateWithDowngradeSync(
    [512, 256, 128],
    (size) => {
      tried.push(size)
      if (size > 256) throw new RangeError('Array buffer allocation failed')
      return new Uint8Array(size * size * 4)
    },
    {
      estimateBytes: (size) => size * size * 12 * 4,
      onDowngrade: (info) => downgrades.push(info),
    },
  )
  assert.deepEqual(tried, [512, 256])
  assert.equal(res.level, 256)
  assert.equal(res.downgraded, true)
  assert.equal(res.attempts, 2)
  assert.equal(res.value.byteLength, 256 * 256 * 4)
  assert.equal(downgrades.length, 1)
  assert.equal(downgrades[0].failedLevel, 512)
  assert.equal(downgrades[0].nextLevel, 256)
  assert.equal(downgrades[0].diagnostics.requestedBytes, 512 * 512 * 12 * 4)
  assert.equal('deviceMemory' in downgrades[0].diagnostics, true)
})

test('allocateWithDowngrade does not retry non-allocation errors and rethrows after exhausting all levels', async () => {
  let nonAllocCalls = 0
  await assert.rejects(
    () =>
      allocateWithDowngrade([512, 256], async () => {
        nonAllocCalls++
        throw new TypeError('unexpected')
      }),
    /unexpected/,
  )
  assert.equal(nonAllocCalls, 1)

  const seen = []
  await assert.rejects(
    () =>
      allocateWithDowngrade(
        [1024, 512],
        async (size) => {
          seen.push(size)
          throw new RangeError('Array buffer allocation failed')
        },
        { estimateBytes: (s) => s * s * 4 },
      ),
    /Array buffer allocation failed/,
  )
  assert.deepEqual(seen, [1024, 512])
})
