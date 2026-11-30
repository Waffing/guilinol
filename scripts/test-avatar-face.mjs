import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import * as THREE from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'
import {defaultAvatar, faceNames, sanitizeAvatar} from '../lib/avatar.ts'
import {heroAvatar} from '../web/src/ui/cover/hero.ts'
import {creatorPresets} from '../web/src/ui/creator-presets.ts'
import {
  SCULPT_CONTROLS, isPick, randomSculpt, resetSculptPart, sanitizeSculpt, sculptValue, sculptWeights, withSculptValue,
} from '../lib/face-sculpt.ts'
import {faceShape, sculptPoint} from '../web/src/walk/character.ts'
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

test('IDOK-712 sculpt codec: untouched stays absent, values round-trip, dirty input is dropped', () => {
  const base = defaultAvatar(1)
  assert.equal('sculpt' in sanitizeAvatar(base), false)
  for (const bad of ['', 'x', 'G', 'g'.repeat(49), 5, {}, null, 'g'.repeat(28) + '0000'])
    assert.equal(sanitizeAvatar({...base, sculpt: bad}).sculpt, undefined, String(bad))
  for (const c of SCULPT_CONTROLS) {
    for (const v of isPick(c) ? c.options.map((_, i) => i) : [-16, -3, 0, 9, 16]) {
      const s = withSculptValue(undefined, c.key, v)
      assert.equal(sculptValue(s, c.key), v)
      assert.equal(sanitizeAvatar({...base, sculpt: s}).sculpt, s)
    }
  }
  assert.equal(sanitizeSculpt('w').length, SCULPT_CONTROLS.length, 'short strings are padded')
  assert.equal(sculptValue('w', 'faceWidth'), 16)
  const faces = new Set(Array.from({length: 200}, () => randomSculpt()))
  assert.equal(faces.size, 200)
  const both = withSculptValue(withSculptValue(undefined, 'jaw', 8), 'eyeGap', -4)
  assert.equal(resetSculptPart(both, 'contour'), withSculptValue(undefined, 'eyeGap', -4))
})

test('IDOK-712 every extreme keeps a finite, unfolded face with features on the skin', async () => {
  const extremes = SCULPT_CONTROLS.flatMap((c) =>
    isPick(c) ? c.options.map((_, i) => withSculptValue(undefined, c.key, i)) : [-16, 16].map((v) => withSculptValue(undefined, c.key, v)),
  )
  for (const sign of [-16, 16])
    extremes.push(SCULPT_CONTROLS.reduce((s, c) => (isPick(c) ? s : withSculptValue(s, c.key, sign)), undefined))
  for (let i = 0; i < 12; i++) extremes.push(randomSculpt())
  for (const body of ['m', 'f']) {
    const skinned = await loadHeadGeometry(body)
    for (const face of [0, 2, 4]) for (const sculpt of extremes) {
      const geo = morphHeadClone(skinned, face), p = geo.getAttribute('position'), si = skinned.geometry.getAttribute('skinIndex')
      const w = sculptWeights(sculpt), v = new THREE.Vector3()
      let minY = Infinity
      for (let i = 0; i < p.count; i++) {
        if (skinned.skeleton.bones[si.getX(i)]?.name !== 'head') continue
        v.fromBufferAttribute(p, i)
        if (skinned.geometry.getAttribute('position').getY(i) < 1.7) sculptPoint(v, w)
        assert.ok(Number.isFinite(v.x + v.y + v.z) && Math.abs(v.x) < 0.14 && Math.abs(v.z) < 0.15, `${body} ${face} ${sculpt} ${v.toArray()}`)
        minY = Math.min(minY, v.y)
        p.setXYZ(i, v.x, v.y, v.z)
      }
      assert.ok(minY > 1.485, `chin must stay above the collar (${minY}, ${sculpt})`)
      const rest = facialFeatures(geo, {...defaultAvatar(1), body, face, sculpt}).getObjectByName('rest-face')
      const pos = rest.geometry.getAttribute('position')
      for (let k = 0; k < pos.count; k++)
        assert.ok(Number.isFinite(pos.getY(k)) && pos.getZ(k) < 0, `feature must sit on the front of the face: ${sculpt}`)
      const group = facialFeatures(geo, {...defaultAvatar(1), body, face, sculpt})
      for (const e of ['smile', 'serious', 'remind', 'thumbs_up', 'neutral']) assert.equal(setCreatorExpression(group, e), true)
    }
  }
})
