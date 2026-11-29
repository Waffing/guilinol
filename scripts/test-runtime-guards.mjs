import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import * as THREE from 'three'
import { WS_MALFORMED_CLOSE_CODE, isValidClientCloseCode, parseWsFrame } from '../web/src/lib/ws-frame.ts'

test('parseWsFrame handles corrupted proxy frames, non-strings, and missing type cleanly', () => {
  const valid = parseWsFrame('{"t":"online","online":12}')
  assert.equal(valid.ok, true)
  if (valid.ok) assert.equal(valid.msg.t, 'online')

  // Real 11-28 production corrupted frame snippet
  const corrupt1 = parseWsFrame('.297736os""...}')
  assert.equal(corrupt1.ok, false)

  const corrupt2 = parseWsFrame('{"t":"players" "x":1}')
  assert.equal(corrupt2.ok, false)

  const binary = parseWsFrame(new ArrayBuffer(8))
  assert.equal(binary.ok, false)
  if (!binary.ok) assert.match(binary.reason, /non-string-frame/)

  const noType = parseWsFrame('{"hello":1}')
  assert.equal(noType.ok, false)
  if (!noType.ok) assert.equal(noType.reason, 'missing-frame-type')

  // WHATWG WebSocket client close() only accepts 1000 or 3000-4999 (1002 throws InvalidAccessError).
  assert.equal(WS_MALFORMED_CLOSE_CODE, 4002)
  assert.equal(isValidClientCloseCode(WS_MALFORMED_CLOSE_CODE), true)
  assert.equal(isValidClientCloseCode(1002), false)
})

test('ChunkBatcher skips corrupt/NaN/oversized tile geometry without throwing RangeError', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'glol-batch-guard-'))
  try {
    const outfile = join(dir, 'batch.mjs')
    await build({
      stdin: {
        contents: "export {ChunkBatcher, setBatchErrorReporter} from './web/src/batch.ts'\n",
        resolveDir: process.cwd(),
        loader: 'ts',
      },
      outfile,
      bundle: true,
      format: 'esm',
      platform: 'node',
      logLevel: 'silent',
    })
    const { ChunkBatcher, setBatchErrorReporter } = await import(pathToFileURL(outfile).href)
    const scene = new THREE.Scene()
    const reports = []
    setBatchErrorReporter((diag, error) => reports.push({ diag, error }))
    const batcher = new ChunkBatcher(scene)

    // Corrupt geometry with NaN / absurdly large vertex count that would otherwise throw RangeError
    const badGeom = new THREE.BufferGeometry()
    badGeom.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 0, 1], 3))
    Object.defineProperty(badGeom.getAttribute('position'), 'count', { value: 999_999_999 })

    const goodGeom = new THREE.BufferGeometry()
    goodGeom.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 0, 1], 3))
    goodGeom.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0], 3))
    goodGeom.setAttribute('color', new THREE.Float32BufferAttribute([1, 1, 1, 1, 1, 1, 1, 1, 1], 3))
    goodGeom.setAttribute('aFloor', new THREE.Float32BufferAttribute([0, 0, 0], 1))
    goodGeom.setAttribute('aFacade', new THREE.Float32BufferAttribute([0, 1, 2], 1))
    goodGeom.setAttribute('aKind', new THREE.Uint8BufferAttribute([0, 0, 0], 1))
    goodGeom.setAttribute('aRoof', new THREE.Uint8BufferAttribute([0, 0, 0], 1))
    goodGeom.setIndex([0, 1, 2])
    goodGeom.userData.farIndexCount = 3

    batcher.add({
      tile: { x: 0, z: 0, file: 'bad.glc', bytes: 0 },
      minY: 0, maxY: 10, midY: 5,
      walls: badGeom, pond: null, bridge: null, streetSurface: null,
      furnitureMatrices: new Float32Array(0), furnitureColors: new Float32Array(0),
      detailCount: 0, railLodCount: 0, parked: new Float32Array(0),
    })
    batcher.add({
      tile: { x: 256, z: 0, file: 'good.glc', bytes: 0 },
      minY: 0, maxY: 10, midY: 5,
      walls: goodGeom, pond: null, bridge: null, streetSurface: null,
      furnitureMatrices: new Float32Array(0), furnitureColors: new Float32Array(0),
      detailCount: 0, railLodCount: 0, parked: new Float32Array(0),
    })

    const focus = new THREE.Vector3(256, 150, 0)
    const camera = new THREE.PerspectiveCamera(55, 1.5, 1, 5000)
    camera.position.set(256, 200, 0)
    camera.updateMatrixWorld()

    assert.doesNotThrow(() => batcher.update(focus, camera))

    // Oversized tile exceeding MAX_BATCH_VERTS triggers structured diagnostic with chunks & estimatedBytes.
    const hugeGeom = new THREE.BufferGeometry()
    hugeGeom.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3))
    hugeGeom.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(12), 3))
    hugeGeom.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(12), 3))
    hugeGeom.setAttribute('aFloor', new THREE.Float32BufferAttribute(new Float32Array(4), 1))
    hugeGeom.setAttribute('aFacade', new THREE.Float32BufferAttribute(new Float32Array(4), 1))
    hugeGeom.setAttribute('aKind', new THREE.Uint8BufferAttribute(new Uint8Array(4), 1))
    hugeGeom.setAttribute('aRoof', new THREE.Uint8BufferAttribute(new Uint8Array(4), 1))
    Object.defineProperty(hugeGeom.getAttribute('position'), 'count', { value: 5_000_000 })
    for (const name of ['position', 'normal', 'color', 'aFloor', 'aFacade', 'aKind', 'aRoof']) {
      const attr = hugeGeom.getAttribute(name)
      Object.defineProperty(attr, 'array', { value: { length: 5_000_000 * attr.itemSize } })
    }
    batcher.add({
      tile: { x: 512, z: 0, file: 'huge.glc', bytes: 0 },
      minY: 0, maxY: 10, midY: 5,
      walls: hugeGeom, pond: null, bridge: null, streetSurface: null,
      furnitureMatrices: new Float32Array(0), furnitureColors: new Float32Array(0),
      detailCount: 0, railLodCount: 0, parked: new Float32Array(0),
    })
    assert.doesNotThrow(() => batcher.update(focus, camera))
    assert.ok(reports.length >= 1)
    assert.equal(reports[0].diag.reason, 'oversized')
    assert.equal(reports[0].diag.file, 'huge.glc')
    assert.ok(reports[0].diag.chunks >= 1)
    assert.ok(reports[0].diag.estimatedBytes > 128 * 1024 * 1024)
    setBatchErrorReporter(null)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
