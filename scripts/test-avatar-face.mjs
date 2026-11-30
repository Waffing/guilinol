import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import * as THREE from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {defaultAvatar, faceNames, sanitizeAvatar} from '../lib/avatar.ts'
import {heroAvatar} from '../web/src/ui/cover/hero.ts'
import {creatorPresets} from '../web/src/ui/creator-presets.ts'
import {faceShape} from '../web/src/walk/character.ts'
import {facialFeatures, setCreatorExpression} from '../web/src/walk/creator-face.ts'

async function loadHeadGeometry(body) {
  const shared = await readFile('public/avatar/creator-rig.bin')
  const glb = await readFile(`public/avatar/figure_${body}.glb`)
  const manager = new THREE.LoadingManager().setURLModifier((url) =>
    url.endsWith('creator-rig.bin') ? 'data:application/octet-stream;base64,' + shared.toString('base64') : url,
  )
  globalThis.ProgressEvent ??= class ProgressEvent extends Event {
    constructor(type, init) {
      super(type)
      Object.assign(this, init)
    }
  }
  const loader = new GLTFLoader(manager)
  const model = await loader.parseAsync(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength), '')
  let skinned
  model.scene.traverse((node) => {
    if (!skinned && node instanceof THREE.SkinnedMesh) skinned = node
  })
  assert.ok(skinned, `figure_${body}.glb must contain a SkinnedMesh`)
  return skinned
}

function morphHeadClone(skinned, face) {
  const geo = skinned.geometry.clone()
  const p = geo.getAttribute('position')
  const skinIndex = geo.getAttribute('skinIndex')
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i)
    if (skinned.skeleton.bones[skinIndex.getX(i)]?.name === 'head' && y < 1.7) {
      const [width, chin] = faceShape(face, y)
      p.setX(i, p.getX(i) * width)
      if (chin && y < 1.61) p.setY(i, y + (1.61 - y) * chin)
    }
  }
  geo.computeVertexNormals()
  return geo
}

test('faceNames puts 鹅蛋脸 first and aligns defaultAvatar + sanitizeAvatar + presets', () => {
  assert.deepEqual(faceNames, ['鹅蛋脸', '圆脸', '方下颌', '瓜子脸', '长脸', '宽颧脸'])

  const def = defaultAvatar(12345)
  assert.equal(def.face, 0)
  assert.equal(faceNames[def.face], '鹅蛋脸')

  assert.equal(sanitizeAvatar({...def, face: 0})?.face, 0)
  assert.equal(sanitizeAvatar({...def, face: 1})?.face, 1)
  assert.equal(sanitizeAvatar({...def, face: -1})?.face, 0)
  assert.equal(sanitizeAvatar({...def, face: faceNames.length})?.face, 0)
  assert.equal(sanitizeAvatar({...def, face: undefined})?.face, 0)

  assert.equal(creatorPresets[0].name, '街巷少年')
  assert.equal(creatorPresets[0].look.face, 0)
  assert.equal(faceNames[creatorPresets[0].look.face], '鹅蛋脸')

  const runner = creatorPresets.find((p) => p.name === '江边晨跑')
  assert.ok(runner)
  assert.equal(runner.look.face, 0, '江边晨跑 preserves 鹅蛋脸')

  const square = creatorPresets.find((p) => p.name === '骑行通勤')
  assert.equal(faceNames[square.look.face], '方下颌')
  const melon = creatorPresets.find((p) => p.name === '书卷气')
  assert.equal(faceNames[melon.look.face], '瓜子脸')
  const cheek = creatorPresets.find((p) => p.name === '山野徒步')
  assert.equal(faceNames[cheek.look.face], '宽颧脸')
  const hanfu = creatorPresets.find((p) => p.name === '国风少女')
  assert.equal(faceNames[hanfu.look.face], '瓜子脸')

  const hero = heroAvatar()
  assert.equal(hero.avatar.face, 0)
  assert.equal(faceNames[hero.avatar.face], '鹅蛋脸')
})

test('sanitizeAvatar preserves valid outfit and remains backward compatible with legacy avatars', () => {
  const legacy = defaultAvatar(12345)
  const cleanLegacy = sanitizeAvatar(legacy)
  assert.ok(cleanLegacy)
  assert.equal('outfit' in cleanLegacy, false, 'legacy avatar without outfit keeps exact key shape')

  const mixed = sanitizeAvatar({
    ...legacy,
    outfit: {
      top: 'top_daily_varsity',
      bottom: 'bottom_daily_cord_wide',
      shoes: 'shoes_starter_denim',
      hat: 'hat_none',
      bag: 'bag_none',
    },
  })
  assert.deepEqual(mixed?.outfit, {
    top: 'top_daily_varsity',
    bottom: 'bottom_daily_cord_wide',
    shoes: 'shoes_starter_denim',
    hat: 'hat_none',
    bag: 'bag_none',
  })

  const filtered = sanitizeAvatar({
    ...legacy,
    outfit: {
      top: 'top_daily_breton',
      bottom: 'INVALID-UPPER!',
      shoes: 'x'.repeat(65),
      hat: 123,
      bag: '',
    },
  })
  assert.deepEqual(filtered?.outfit, {top: 'top_daily_breton'})

  const allBad = sanitizeAvatar({...legacy, outfit: {top: '../etc/passwd', bottom: 'bad id'}})
  assert.ok(allBad)
  assert.equal('outfit' in allBad, false, 'all-invalid outfit is stripped cleanly')
})

test('faceShape morph indices 0..5 match 鹅蛋脸/圆脸/方下颌/瓜子脸/长脸/宽颧脸 cleanly', () => {
  const [ovalW, ovalChin] = faceShape(0, 1.56)
  assert.ok(Math.abs(ovalW - 0.87) < 1e-6, `index 0 jaw width should taper to 0.87 (got ${ovalW})`)
  assert.equal(ovalChin, 0, 'index 0 (鹅蛋脸) keeps natural chin height')

  const [roundW, roundChin] = faceShape(1, 1.56)
  assert.ok(Math.abs(roundW - 1.23) < 1e-6, `index 1 jaw width should widen to 1.23 (got ${roundW})`)
  assert.ok(Math.abs(roundChin - 0.12) < 1e-6, `index 1 (圆脸) lifts chin by 0.12 (got ${roundChin})`)

  const [squareW, squareChin] = faceShape(2, 1.56)
  assert.ok(Math.abs(squareW - 1.55) < 1e-6)
  assert.ok(Math.abs(squareChin - -0.1) < 1e-6)

  const [melonW, melonChin] = faceShape(3, 1.51)
  assert.ok(Math.abs(melonW - 0.73) < 1e-6)
  assert.ok(Math.abs(melonChin - -0.07) < 1e-6)

  const [longW, longChin] = faceShape(4, 1.56)
  assert.ok(Math.abs(longW - 0.89) < 1e-6)
  assert.ok(Math.abs(longChin - -0.2) < 1e-6)

  const [cheekW, cheekChin] = faceShape(5, 1.615)
  assert.ok(Math.abs(cheekW - 1.11) < 1e-6)
  assert.ok(Math.abs(cheekChin - 0.02) < 1e-6)
})

test('3D head mesh morph & facialFeatures raycast stay aligned on real GLB meshes', async () => {
  for (const body of ['m', 'f']) {
    const skinned = await loadHeadGeometry(body)
    const headBase = skinned.geometry.getAttribute('position')
    const skinIndex = skinned.geometry.getAttribute('skinIndex')
    const jawIndices = []
    const chinIndices = []
    for (let i = 0; i < headBase.count; i++) {
      if (skinned.skeleton.bones[skinIndex.getX(i)]?.name !== 'head') continue
      const y = headBase.getY(i)
      if (Math.abs(y - 1.56) < 0.03 && Math.abs(headBase.getX(i)) > 0.02) jawIndices.push(i)
      if (y < 1.55) chinIndices.push(i)
    }
    assert.ok(jawIndices.length > 0 && chinIndices.length > 0)

    const ovalGeo = morphHeadClone(skinned, 0)
    const roundGeo = morphHeadClone(skinned, 1)
    const ovalPos = ovalGeo.getAttribute('position')
    const roundPos = roundGeo.getAttribute('position')

    const meanAbsX = (attr) =>
      jawIndices.reduce((s, i) => s + Math.abs(attr.getX(i)), 0) / jawIndices.length
    const minY = (attr) =>
      Math.min(...chinIndices.map((i) => attr.getY(i)))

    assert.ok(meanAbsX(ovalPos) < meanAbsX(headBase), `${body}: 鹅蛋脸 jaw narrows relative to base`)
    assert.ok(meanAbsX(roundPos) > meanAbsX(headBase), `${body}: 圆脸 jaw widens relative to base`)
    assert.ok(minY(roundPos) > minY(ovalPos), `${body}: 圆脸 chin is higher/shorter than 鹅蛋脸`)

    for (let face = 0; face < faceNames.length; face++) {
      const geo = face === 0 ? ovalGeo : face === 1 ? roundGeo : morphHeadClone(skinned, face)
      const faceGroup = facialFeatures(geo, {...defaultAvatar(1), body, face})
      const rest = faceGroup.getObjectByName('rest-face')
      assert.ok(rest instanceof THREE.Mesh)
      const pos = rest.geometry.getAttribute('position')
      for (let k = 0; k < pos.count; k++) {
        assert.ok(Number.isFinite(pos.getX(k)) && Number.isFinite(pos.getY(k)) && Number.isFinite(pos.getZ(k)))
      }
      assert.equal(setCreatorExpression(faceGroup, 'smile'), true)
      assert.equal(setCreatorExpression(faceGroup, 'neutral'), true)
    }
  }
})
