import assert from 'node:assert/strict'
import test from 'node:test'
import { shouldMountDrinksShop } from './site.ts'

test('shouldMountDrinksShop returns true by default without ?drinks in both prod and dev (IDOK-732)', () => {
  assert.equal(shouldMountDrinksShop(), true)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: true, search: '' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?mode=walk' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: true, search: '?solo=1&mode=walk' }), true)
})

test('shouldMountDrinksShop supports explicit enable and ?drinks=0/false/off/no disable', () => {
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: true, search: '?drinks' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?mode=walk&drinks' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks=1' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks=true' }), true)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks=0' }), false)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks=false' }), false)
  assert.equal(shouldMountDrinksShop({ isDev: true, search: '?drinks=off' }), false)
  assert.equal(shouldMountDrinksShop({ isDev: false, search: '?drinks=no' }), false)
})
