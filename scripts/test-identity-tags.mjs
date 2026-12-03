// IDOK-835：Sentry/遥测共用的身份标签。登录后带 uid/昵称/设备指纹，登出必须清空。
import assert from 'node:assert/strict'
import test from 'node:test'
import {getIdentity, identityTags, patchIdentity, setIdentity} from '../web/src/lib/identity.ts'

test('登录后三个字段都变成 tag', () => {
  setIdentity({uid: '10086', nickname: '测试玩家', fp: 'a1b2c3d4e5f60718'})
  assert.deepEqual(identityTags(), {uid: '10086', nick: '测试玩家', device_fp: 'a1b2c3d4e5f60718'})
})

test('登出后不留任何 tag', () => {
  setIdentity(null)
  assert.equal(getIdentity(), null)
  assert.deepEqual(identityTags(), {})
})

test('缺字段不占 tag 位（未登录/无指纹/无昵称）', () => {
  setIdentity({uid: '42'})
  assert.deepEqual(identityTags(), {uid: '42'})
  patchIdentity({fp: '0123456789abcdef'})
  assert.deepEqual(identityTags(), {uid: '42', device_fp: '0123456789abcdef'})
})

test('空对象等同未登录，避免残留上一位玩家的身份', () => {
  setIdentity({uid: '7', nickname: '上一个'})
  setIdentity({})
  assert.deepEqual(identityTags(), {})
})
