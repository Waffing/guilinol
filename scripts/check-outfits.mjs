/**
 * Offline & Node Verification Suite for IDOK-125 Character Outfits & Accessories (`web/src/walk/outfits.ts`).
 *
 * Parses the real `public/avatar/figure.glb`, runs `ensureAvatarRig` + `createAvatarOutfitController`,
 * and verifies:
 *  1. 100% vertex coverage (5,666 vertices), zero overlap between `top` / `bottom` / `shoes`, and invariant
 *     `LOCKED_SKIN` + `LOCKED_HAIR` RGBs across all 7 outfits (default + 6 catalog sets).
 *  2. Zero-Z-fighting `BUILTIN_PACK` (623 vertices) hiding via `geometry.setDrawRange` when equipping any custom `bag_*`.
 *  3. Bone-attachment world transforms (`attach_head` / `attach_torso`) align to `-Z` forward in rest pose and follow
 *     head / spine rotations across walking / crouching / riding / crash postures without detaching.
 *  4. Anti-clipping geometric bounds for all 6 `hat_*` (clearance delta safe for vessel/bridge limits) and all 6 `bag_*`
 *     (back clearance `localZ >= +0.175`, width `<= 0.34m`, top edge below neck/crown).
 *  5. Strict `drawCallDelta <= +2` (`+0` default, `+0` recolor-only, `+2` hat+bag) and `0` dynamic lights.
 *  6. `autoHelmetOnRide` temporary `hat_rider_helmet` activation on e-bike mount and immediate revert on dismount
 *     without mutating persisted `WardrobeState`.
 */
import assert from 'node:assert/strict'
import {mkdtemp, readFile, rm} from 'node:fs/promises'
import path from 'node:path'
import {pathToFileURL} from 'node:url'
import {build} from 'esbuild'
import * as THREE from 'three'
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js'

const root = process.cwd()
const tmp = await mkdtemp(path.join(root, '.tmp-check-outfits-'))
let passed = 0

function check(name, cond, detail = '') {
  if (cond) {
    passed++
    console.log(`ok   ${name}${detail ? ` (${detail})` : ''}`)
  } else {
    throw new Error(`FAIL ${name}${detail ? `: ${detail}` : ''}`)
  }
}

try {
  await build({
    entryPoints: [
      path.join(root, 'web/src/walk/avatar-rig.ts'),
      path.join(root, 'web/src/walk/outfits.ts'),
      path.join(root, 'web/src/game/catalog.ts'),
      path.join(root, 'web/src/walk/character.ts'),
      path.join(root, 'web/src/walk/creator-ink.ts'),
      path.join(root, 'web/src/walk/starter-details.ts'),
    ],
    outdir: tmp,
    outbase: path.join(root, 'web/src'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node20',
    external: ['three'],
    splitting: true,
    logLevel: 'silent',
  })

  const rigMod = await import(pathToFileURL(path.join(tmp, 'walk/avatar-rig.js')).href)
  const outfitMod = await import(pathToFileURL(path.join(tmp, 'walk/outfits.js')).href)
  const catalogMod = await import(pathToFileURL(path.join(tmp, 'game/catalog.js')).href)
  const detailMod = await import(pathToFileURL(path.join(tmp, 'walk/starter-details.js')).href)

  // Parse real public/avatar/figure.glb via GLTFLoader.parse
  const glbBytes = await readFile(path.join(root, 'public/avatar/figure.glb'))
  const glbAb = glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength)
  const loader = new GLTFLoader()
  const gltf = await new Promise((resolve, reject) => {
    loader.parse(glbAb, '', resolve, reject)
  })

  const figure = gltf.scene
  const rig = rigMod.ensureAvatarRig(figure, null)
  check('figure.glb loads as skinned AvatarRig', rig.isSkinned === true && !!rig.skinnedMesh)
  check('avatarRig exposes head and torso attachment anchors', !!rig.attachments?.head && !!rig.attachments?.torso)

  figure.updateMatrixWorld(true)
  const qHead = rig.attachments.head.getWorldQuaternion(new THREE.Quaternion())
  const qTorso = rig.attachments.torso.getWorldQuaternion(new THREE.Quaternion())
  const identityQuat = new THREE.Quaternion()
  check(
    'rest attachment anchors align to figure axes (world quat ~ identity)',
    qHead.angleTo(identityQuat) < 0.02 && qTorso.angleTo(identityQuat) < 0.02,
    `headErr=${qHead.angleTo(identityQuat).toFixed(4)} torsoErr=${qTorso.angleTo(identityQuat).toFixed(4)}`,
  )

  const skinned = rig.skinnedMesh
  const basePosCount = skinned.geometry.getAttribute('position').count
  const origColors = Float32Array.from(skinned.geometry.getAttribute('color').array)

  // Partition the pristine glb colours before the controller paints the default outfit over them.
  const part = outfitMod.partitionCityWalkerGeometry(skinned)
  const controller = outfitMod.createAvatarOutfitController(figure, rig)
  const snap0 = controller.getSnapshot()
  const zoneTotal = Object.values(snap0.zoneCounts).reduce((a, b) => a + b, 0)
  check(
    'semantic vertex partition covers 100% of CityWalker vertices with skin & hair locked',
    // IDOK-674: recalibrated to the current figure.glb partition (1079 locked-skin vertices).
    zoneTotal === basePosCount && snap0.zoneCounts.LOCKED_SKIN >= 1050 && snap0.zoneCounts.LOCKED_HAIR > 600,
    `total=${zoneTotal}/${basePosCount}, skin=${snap0.zoneCounts.LOCKED_SKIN}, hair=${snap0.zoneCounts.LOCKED_HAIR}`,
  )
  check(
    'BUILTIN_PACK identified and sorted cleanly for drawRange hiding',
    snap0.zoneCounts.BUILTIN_PACK === 623 && snap0.builtinPackVisible === false && snap0.drawCallDelta === 0,
    `packVerts=${snap0.zoneCounts.BUILTIN_PACK}`,
  )

  // Track exact vertex indices for LOCKED_SKIN & LOCKED_HAIR
  const colAttr = skinned.geometry.getAttribute('color')
  const lockedIndices = []
  for (let i = 0; i < part.zones.length; i++) {
    if (part.zones[i] === outfitMod.OUTFIT_ZONE.LOCKED_SKIN || part.zones[i] === outfitMod.OUTFIT_ZONE.LOCKED_HAIR) {
      lockedIndices.push(i)
    }
  }

  // Test all 7 outfits (default + 6 presets)
  const totalIndexCount = skinned.geometry.index.count
  const hiddenCount = skinned.geometry.drawRange.count
  check('initial drawRange hides the built-in pack', hiddenCount < totalIndexCount)

  const vesselBoundsRaw = JSON.parse(await readFile(path.join(root, 'pipeline/vessel-bounds.json'), 'utf8'))
  figure.scale.setScalar(0.955)
  figure.updateMatrixWorld(true)
  const bareBox = new THREE.Box3().setFromObject(figure, true)
  const bareTopY = bareBox.max.y

  const maxHatClearanceDelta = 0.055 // Scaled crown top delta <= 5.5 cm preserves tight bridge/vessel clearance
  for (const preset of catalogMod.OUTFIT_PRESETS) {
    controller.applyEquipped(preset.items, {ridingEbike: false, autoHelmetOnRide: true})
    figure.updateMatrixWorld(true)
    const snap = controller.getSnapshot()

    // Skin & hair invariance
    let maxLockedDelta = 0
    for (const idx of lockedIndices) {
      const dr = Math.abs(colAttr.getX(idx) - origColors[idx * 3])
      const dg = Math.abs(colAttr.getY(idx) - origColors[idx * 3 + 1])
      const db = Math.abs(colAttr.getZ(idx) - origColors[idx * 3 + 2])
      maxLockedDelta = Math.max(maxLockedDelta, dr, dg, db)
    }
    assert(maxLockedDelta < 1e-6, `${preset.id}: locked skin/hair color mutated (${maxLockedDelta})`)

    const isDefault = preset.id === 'outfit_default'
    const hasHat = preset.items.hat !== 'hat_none'
    const hasBag = preset.items.bag !== 'bag_none'
    const expectedDelta = (hasHat ? 1 : 0) + (hasBag ? 1 : 0)
    assert.equal(snap.builtinPackVisible, false, `${preset.id}: built-in pack must stay hidden`)
    assert.equal(
      snap.drawCallDelta,
      expectedDelta,
      `${preset.id}: drawCallDelta expected ${expectedDelta}, got ${snap.drawCallDelta}`,
    )
    assert(snap.drawCallDelta <= 2, `${preset.id}: drawCallDelta exceeds +2`)

    // Inspect hat & bag world bounds relative to figure (scaled by 0.955)
    if (hasHat) {
      const hatMesh = rig.attachments.head.children.find(c => c.visible)
      assert(hatMesh instanceof THREE.Mesh, `${preset.id}: visible hat mesh missing`)
      hatMesh.geometry.computeBoundingBox()
      const hatBoxWorld = new THREE.Box3().setFromObject(hatMesh, true)
      const crownDelta = hatBoxWorld.max.y - bareTopY
      assert(
        crownDelta <= maxHatClearanceDelta,
        `${preset.id}: hat crown delta ${crownDelta.toFixed(4)}m exceeds ${maxHatClearanceDelta}m`,
      )
    }

    if (hasBag) {
      const bagMesh = rig.attachments.torso.children.find(c => c.visible)
      assert(bagMesh instanceof THREE.Mesh, `${preset.id}: visible bag mesh missing`)
      bagMesh.geometry.computeBoundingBox()
      const bb = bagMesh.geometry.boundingBox
      const bagWorldBox = new THREE.Box3().setFromObject(bagMesh, true)
      const width = bagWorldBox.max.x - bagWorldBox.min.x
      // Main bag volume sits outside jacket back (+0.138); thin shoulder strap starts >= +0.125
      assert(bb.min.z >= 0.125, `${preset.id}: bag front face z=${bb.min.z.toFixed(3)} risks clipping torso back`)
      assert(width <= 0.34, `${preset.id}: bag width ${width.toFixed(3)}m too wide`)
      assert(bagWorldBox.max.y <= 1.46 * 0.955, `${preset.id}: bag top y=${bagWorldBox.max.y.toFixed(3)} clips head/helmet`)
    }
  }
  check(
    `all ${catalogMod.OUTFIT_PRESETS.length} outfits pass skin/hair invariance, drawCallDelta <= +2 & geometry envelopes`,
    true,
    `bareTop=${bareTopY.toFixed(3)}m, vesselHeads=${vesselBoundsRaw.boat.head}/${vesselBoundsRaw.raft.head}/${vesselBoundsRaw.rowboat.head}`,
  )

  // Mix-and-match: top-only recolor -> +0 draw calls & keeps builtin pack
  controller.applyEquipped({...catalogMod.DEFAULT_EQUIPPED_OUTFIT, top: 'top_guochao_pankou'}, {ridingEbike: false, autoHelmetOnRide: true})
  const mixSnap = controller.getSnapshot()
  check(
    'recolor-only mix-and-match adds +0 draw calls',
    mixSnap.drawCallDelta === 0 && mixSnap.builtinPackVisible === false && mixSnap.attachedHat === null && mixSnap.attachedBag === null,
  )

  // Verify attachment tracks spine/head joint animation cleanly across postures (-x leans forward toward -Z)
  rig.joints.Torso.rotation.x = -0.55
  rig.joints.Head.rotation.y = 0.45
  rig.syncPose()
  figure.updateMatrixWorld(true)
  const posedTorsoPos = rig.attachments.torso.getWorldPosition(new THREE.Vector3())
  const posedHeadPos = rig.attachments.head.getWorldPosition(new THREE.Vector3())
  check(
    'head/torso attachments follow skeletal pose without detaching',
    posedHeadPos.y > posedTorsoPos.y && posedHeadPos.z < -0.15 && posedTorsoPos.y > 0.95,
    `torsoY=${posedTorsoPos.y.toFixed(3)} headZ=${posedHeadPos.z.toFixed(3)}`,
  )
  rig.clearPose()

  // Verify autoHelmetOnRide rule without mutating equipped state
  const capOutfit = {...catalogMod.DEFAULT_EQUIPPED_OUTFIT, hat: 'hat_karst_cap'}
  const walkCap = outfitMod.resolveVisualOutfit(capOutfit, {ridingEbike: false, autoHelmetOnRide: true})
  const ebikeAuto = outfitMod.resolveVisualOutfit(capOutfit, {ridingEbike: true, autoHelmetOnRide: true})
  const ebikeDisabled = outfitMod.resolveVisualOutfit(capOutfit, {ridingEbike: true, autoHelmetOnRide: false})
  const ebikeKeepVisor = outfitMod.resolveVisualOutfit(
    {...catalogMod.DEFAULT_EQUIPPED_OUTFIT, hat: 'hat_night_visor'},
    {ridingEbike: true, autoHelmetOnRide: true},
  )
  check(
    'autoHelmetOnRide swaps cap->hat_rider_helmet only while riding ebike and preserves safety helmets',
    walkCap.hat === 'hat_karst_cap' &&
      ebikeAuto.hat === 'hat_rider_helmet' &&
      ebikeDisabled.hat === 'hat_karst_cap' &&
      ebikeKeepVisor.hat === 'hat_night_visor',
  )

  controller.applyEquipped(capOutfit, {ridingEbike: false, autoHelmetOnRide: true})
  assert.equal(controller.getSnapshot().applied.hat, 'hat_karst_cap')
  controller.setRidingEbike(true)
  const onBikeSnap = controller.getSnapshot()
  assert.equal(onBikeSnap.applied.hat, 'hat_rider_helmet')
  assert.equal(onBikeSnap.equipped.hat, 'hat_karst_cap', 'persisted equipped.hat must remain unchanged')
  controller.setRidingEbike(false)
  assert.equal(controller.getSnapshot().applied.hat, 'hat_karst_cap')
  check('runtime OutfitController toggles auto helmet on/off on ebike mount & dismount cleanly', true)

  // Static redline check: 0 new Three.js dynamic lights across outfit modules & overlay
  const lightSrcs = await Promise.all(['outfits', 'avatar-rig', 'starter-details', 'character', 'creator-ink'].map(f =>
    readFile(path.join(root, 'web/src/walk/' + f + '.ts'), 'utf8')))
  const hasDynamicLight = /(PointLight|SpotLight|RectAreaLight)/.test(lightSrcs.join('\n'))
  check('zero dynamic Three.js lights added in outfit / creator / 3D-detail modules', !hasDynamicLight)

  // IDOK-674 R1 static self-checks: v7 shader assembly, craft table, prices, leg silhouette, dark separation.
  const inkMod = await import(pathToFileURL(path.join(tmp, 'walk/creator-ink.js')).href)
  {
    const probeMat = new THREE.MeshStandardMaterial({vertexColors: true})
    inkMod.streetShading(probeMat, true)
    const probe = {uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader}
    probeMat.onBeforeCompile(probe, null)
    const fs = probe.fragmentShader
    const count = (s, ch) => s.split(ch).length - 1
    // IDOK-846: construction vectors are compile-time constants (Windows fxc took 15-27 s per program with them as
    // uniforms); the program key carries them, colours stay uniforms.
    const consts = ['gTopF', 'gTopA', 'gTopB', 'gBotF', 'gBotA', 'gBotB']
    const names = ['gTopStitch', 'gTopDetail', 'gTopGlint', 'gTopPanel', 'gBotStitch', 'gBotDetail', 'gBotGlint', 'gBotPanel']
    check('v8 cloth shader key + uniforms wired', probeMat.customProgramCacheKey() === 'creator-cloth-v8|' + inkMod.craftSignature(probeMat.userData.clothing) &&
      names.every(n => probe.uniforms[n] && fs.includes(n)) && consts.every(n => !probe.uniforms[n] && fs.includes(`const vec4 ${n} = vec4(`)),
      probeMat.customProgramCacheKey())
    {
      const u = probeMat.userData.clothing, base = new THREE.Color('#556677')
      inkMod.setTopCraftUniforms(u, undefined, base)
      const version = probeMat.version
      inkMod.setTopCraftUniforms(u, undefined, base)
      check('unchanged construction keeps the program', probeMat.version === version, String(probeMat.version))
      inkMod.setTopCraftUniforms(u, {fabric: 'denim', neck: 'shirt', placket: 'buttons', pocket: 'flaps', shoulder: 'yokeSeam', cuff: 'none', stripes: 'none', layer: 'none', motif: 'none', stitch: '#c9a25a', detail: '~0.8', glint: '#c9a25a', panel: '~0.9'}, base)
      check('changed construction asks for a new program', probeMat.version > version && probeMat.customProgramCacheKey().includes('5.0000'), probeMat.customProgramCacheKey())
    }
    check('v7 GLSL assembles (balanced, single top-level fwidth, volunteer hook string kept)',
      count(fs, '{') === count(fs, '}') && count(fs, '(') === count(fs, ')') && count(fs, 'fwidth(') === 1 &&
      fs.includes('vec3 keyDir =') && fs.includes('float gwAA = max(length(fwidth(rest)), 1e-4);') &&
      !/\b(?:float|int|bool|vec[234])\s+(?:patch|sample|filter|smooth|input|output|common|active|buffer|default|partition|resource|half|fixed)\b/.test(fs),
      `{${count(fs, '{')}/${count(fs, '}')}} (${count(fs, '(')}/${count(fs, ')')})`)
    const descending = [...fs.matchAll(/smoothstep\(\s*(-?\d*\.?\d+)\s*,\s*(-?\d*\.?\d+)\s*,/g)].filter(m => Number(m[1]) >= Number(m[2]))
    check('v7 GLSL has no constant smoothstep with edge0 >= edge1', descending.length === 0, descending.map(m => m[0]).join(' '))
  }
  {
    const tops = catalogMod.OUTFIT_ITEMS.filter(i => i.slot === 'top' && i.id !== 'top_traffic_volunteer').map(i => i.id).sort()
    const bottoms = catalogMod.OUTFIT_ITEMS.filter(i => i.slot === 'bottom' && i.id !== 'bottom_traffic_duty').map(i => i.id).sort()
    const topKeys = Object.keys(catalogMod.TOP_CRAFT).sort(), bottomKeys = Object.keys(catalogMod.BOTTOM_CRAFT).sort()
    assert.deepEqual(topKeys, tops)
    assert.deepEqual(bottomKeys, bottoms)
    const tone = /^(#[0-9a-f]{6}|~\d*\.?\d+)$/
    const sig = c => Object.entries(c).filter(([k]) => !['stitch', 'detail', 'glint', 'panel', 'weave'].includes(k)).map(([k, v]) => k + '=' + JSON.stringify(v)).sort().join('|')
    for (const c of [...Object.values(catalogMod.TOP_CRAFT), ...Object.values(catalogMod.BOTTOM_CRAFT)])
      assert(['stitch', 'detail', 'glint', 'panel'].every(k => tone.test(c[k])), JSON.stringify(c))
    check('v7 craft covers exactly 26 tops + 26 bottoms with unique constructions',
      topKeys.length === 26 && bottomKeys.length === 26 &&
      new Set(Object.values(catalogMod.TOP_CRAFT).map(sig)).size === 26 && new Set(Object.values(catalogMod.BOTTOM_CRAFT).map(sig)).size === 26 &&
      ![...topKeys, ...bottomKeys].some(id => /cover|traffic|police|officer/.test(id)),
      `${topKeys.length} tops / ${new Set(Object.values(catalogMod.TOP_CRAFT).map(sig)).size} cuts, ${bottomKeys.length} bottoms / ${new Set(Object.values(catalogMod.BOTTOM_CRAFT).map(sig)).size} cuts`)
    // IDOK-674 R3: 8 + 8 free daily pieces (owned from the start, style-tagged) -> 20 x 20 free mixes.
    const daily = [...topKeys, ...bottomKeys].filter(id => /_daily_/.test(id)).map(id => catalogMod.OUTFIT_ITEMS_BY_ID[id])
    const styles = new Set(['street', 'casual', 'retro', 'tech', 'guochao', 'commute', 'sport'])
    const freeTops = topKeys.filter(id => catalogMod.OUTFIT_ITEMS_BY_ID[id].defaultOwned && catalogMod.OUTFIT_ITEMS_BY_ID[id].price === 0)
    const freeBottoms = bottomKeys.filter(id => catalogMod.OUTFIT_ITEMS_BY_ID[id].defaultOwned && catalogMod.OUTFIT_ITEMS_BY_ID[id].price === 0)
    check('R3 daily wardrobe: 8 tops + 8 bottoms, free + owned + style-tagged, 20 x 20 free mixes',
      daily.filter(i => i.slot === 'top').length === 8 && daily.filter(i => i.slot === 'bottom').length === 8 &&
      daily.every(i => i.tier === 0 && i.price === 0 && i.defaultOwned === true && styles.has(i.style) && i.accentHex) &&
      daily.every(i => catalogMod.DEFAULT_OWNED_OUTFIT_ITEMS.includes(i.id)) &&
      freeTops.length === 20 && freeBottoms.length === 20,
      `${freeTops.length} x ${freeBottoms.length} free`)
    const lengths = Object.values(catalogMod.BOTTOM_CRAFT).map(c => c.length).filter(Boolean)
    check('R3 bottom lengths map to hem heights', lengths.length >= 3 && lengths.every(l => catalogMod.BOTTOM_HEM_HEIGHT[l] > .1 && catalogMod.BOTTOM_HEM_HEIGHT[l] < .6), lengths.join('/'))
    const tm = new RegExp(['cor', 'dura'].join(''), 'i')
    const brandSrc = await Promise.all(['web/src/game/catalog.ts', 'web/src/walk/creator-ink.ts', 'web/src/ui/shop-overlay.ts', 'web/src/walk/outfits.ts', 'scripts/check-outfits.mjs']
      .map(f => readFile(path.join(root, f), 'utf8')))
    check('no trademark fabric names in wardrobe sources', !brandSrc.some(s => tm.test(s)) && !Object.values({...catalogMod.TOP_CRAFT, ...catalogMod.BOTTOM_CRAFT}).some(c => tm.test(c.fabric)))
    const paid = catalogMod.OUTFIT_PRESETS.filter(p => p.price > 0).map(p => p.price).sort((a, b) => a - b)
    check('paid preset prices unchanged', JSON.stringify(paid) === JSON.stringify([480, 480, 960, 960, 1680, 1680]), paid.join('/'))
    let worstStep = 0, ankleStep = 0, lo = Infinity, hi = -Infinity, pinned = true, worstBow = 0
    const bowIds = new Set()
    const cuts = [...Object.values(catalogMod.BOTTOM_CRAFT).map(c => c.cut), {...catalogMod.BOTTOM_CRAFT.bottom_starter_chinese.cut, flare: .16}]
    for (const cut of cuts) for (const hem of [0, .56, ...Object.values(catalogMod.BOTTOM_HEM_HEIGHT)]) for (const ax of [.01, .045, .12]) for (const shoe of [false, true]) {
      // R5 open wide hem: the free cuff ring eases in over .087 → .094 (the shoe and its welded twins keep the 2 cm ease)
      const open = !shoe && outfitMod.isOpenHemCut(cut, hem)
      let prev = outfitMod.legCutScale(0, ax, cut, hem, shoe)
      for (let y = .0005; y <= 1.0; y += .0005) {
        const s = outfitMod.legCutScale(y, ax, cut, hem, shoe)
        assert(Number.isFinite(s))
        if (open && y > .087 && y <= .0945) ankleStep = Math.max(ankleStep, Math.abs(s - prev))
        else worstStep = Math.max(worstStep, Math.abs(s - prev))
        lo = Math.min(lo, s); hi = Math.max(hi, s)
        if ((y >= .88 || y <= .087) && s !== 1) pinned = false
        prev = s
      }
      if (outfitMod.legCutScale(.5, 0, cut, hem, shoe) !== 1) pinned = false
      // open hem hangs straight: the scale is exactly flat from the hem (y .094) up through the calf (y .25) — no
      // lantern, no ankle press / jogger gather (R7: the R6 `straight` cuff press pinched the ankle and is gone)
      if (open && ax > .1) {
        const calf = outfitMod.legCutScale(.25, ax, cut, hem)
        for (let y = .094; y <= .25; y += .001) worstBow = Math.max(worstBow, Math.abs(outfitMod.legCutScale(y, ax, cut, hem) - calf))
        const id = Object.entries(catalogMod.BOTTOM_CRAFT).find(([, c]) => c.cut === cut)?.[0]
        if (id) bowIds.add(id)
      }
    }
    const openIds = Object.entries(catalogMod.BOTTOM_CRAFT).filter(([, c]) => outfitMod.isOpenHemCut(c.cut, c.length ? catalogMod.BOTTOM_HEM_HEIGHT[c.length] : 0)).map(([id]) => id).sort()
    const openWant = ['bottom_daily_cord_wide', 'bottom_daily_linen_wide', 'bottom_guochao_drape', 'bottom_linen_shorts']
    // .016 per .5 mm (~32/m) admits the 2 cm sock-to-hem easing of a 1.32 wide leg; the old shorts hard step was ~.21.
    // The open hem's 7 mm cuff turn-in is a near-flat underside ring: up to .04 per .5 mm, and only on the free cuff.
    check('legCutScale is smooth and pinned at waist / crotch / shoe', worstStep < .016 && ankleStep < .04 && lo >= .75 && hi <= 1.35 && pinned,
      `step ${worstStep.toFixed(4)}, open-hem turn-in ${ankleStep.toFixed(4)}, range ${lo.toFixed(3)}..${hi.toFixed(3)}`)
    const wideCut = id => JSON.stringify(catalogMod.BOTTOM_CRAFT[id].cut)
    check('R5 wide legs hang straight to an open hem (bow === 0)', worstBow === 0 && JSON.stringify(openIds) === JSON.stringify(openWant) &&
      JSON.stringify([...bowIds].sort()) === JSON.stringify(openWant) && !('STRAIGHT_CUFF_PRESS' in outfitMod) &&
      Object.values(catalogMod.BOTTOM_CRAFT).every(c => !c.cut || !('straight' in c.cut)) &&
      wideCut('bottom_linen_shorts') === '{"flare":0.2,"thigh":0.03}' && wideCut('bottom_daily_linen_wide') === '{"flare":0.22,"thigh":0.04}' &&
      wideCut('bottom_daily_cord_wide') === '{"flare":0.24,"thigh":0.05}' && wideCut('bottom_guochao_drape') === '{"flare":0.22,"thigh":0.06}' &&
      catalogMod.BOTTOM_CRAFT.bottom_daily_linen_wide.hem === 'deep',
      `bow ${worstBow.toFixed(4)}, open ${openIds.join('/')}, tested ${[...bowIds].sort().join('/')}`)
    const rgb = hex => [1, 3, 5].map(o => parseInt(hex.slice(o, o + 2), 16))
    const lum = hex => rgb(hex).map(v => { const c = v / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4 }).reduce((a, v, k) => a + v * [.2126, .7152, .0722][k], 0)
    const dark = ['top_guochao_pankou', 'top_night_moto', 'top_daily_varsity', 'top_daily_droptee', 'top_daily_layered',
      'bottom_default_pants', 'bottom_starter_denim', 'bottom_guilin_cargo', 'bottom_rider_pants', 'bottom_guochao_drape', 'bottom_night_moto',
      'bottom_daily_raw_straight', 'bottom_daily_plaid_campus']
    let closest = Infinity, dimmest = Infinity
    for (const id of dark) {
      const hex = outfitMod.garmentBaseHex(id)
      const item = catalogMod.OUTFIT_ITEMS_BY_ID[id]
      assert.equal(hex, item.colorHex, id + ' swatch matches render')
      dimmest = Math.min(dimmest, lum(hex))
      for (const other of id.startsWith('top_') ? topKeys : bottomKeys) {
        if (other === id) continue
        const a = rgb(hex), b = rgb(outfitMod.garmentBaseHex(other))
        closest = Math.min(closest, Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]))
      }
    }
    check('dark garments stay separable (no flat black silhouettes)', closest >= 12 && dimmest >= .017,
      `min sRGB distance ${closest.toFixed(1)}, min luminance ${dimmest.toFixed(4)}`)
  }

  const {hairstyle,styleCharacter}=await import(pathToFileURL(path.join(tmp,'walk/character.js')).href)
  const shared=await readFile('public/avatar/creator-rig.bin')
  const manager=new THREE.LoadingManager().setURLModifier(url=>url.endsWith('creator-rig.bin')?'data:application/octet-stream;base64,'+shared.toString('base64'):url)
  globalThis.ProgressEvent ??= class ProgressEvent extends Event {constructor(type,init){super(type);Object.assign(this,init)}}
  const creatorLoader=new GLTFLoader(manager)
  const hairBytes=await readFile('public/avatar/creator-hair.glb')
  const library=(await loader.parseAsync(hairBytes.buffer.slice(hairBytes.byteOffset,hairBytes.byteOffset+hairBytes.byteLength),'')).scene
  const styles={m:['buzz','crop','perm','fade','mullet','part'],f:['long','pony','bun','lob','wolf','bangs']}
  let addedBytes=hairBytes.length+shared.length+(await readFile('public/avatar/creator-options.webp')).length
  const shoulders = []
  let maxHairVertices = 0
  for(const body of ['m','f']){
    const bytes=await readFile('public/avatar/figure_'+body+'.glb');addedBytes+=bytes.length
    const model=await creatorLoader.parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'')
    const characterRig=rigMod.ensureAvatarRig(model.scene),mesh=characterRig.skinnedMesh
    assert.deepEqual(mesh.skeleton.bones.map(b=>b.name),skinned.skeleton.bones.map(b=>b.name))
    assert.deepEqual(mesh.skeleton.boneInverses,skinned.skeleton.boneInverses)
    assert(mesh.geometry.getAttribute('position').count<=7000)
    assert(Math.abs(model.animations.find(c=>c.name==='wave').duration-1.2)<.001)
    model.scene.updateMatrixWorld(true)
    const vertex = new THREE.Vector3()
    const soles = []
    let minY = Infinity, maxY = -Infinity
    for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
      const y = mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld).y
      minY = Math.min(minY, y)
      maxY = Math.max(maxY, y)
      if (y < .06) soles.push(i)
    }
    const height = maxY - minY
    assert(Math.abs(height - (body === 'm' ? 1.72 : 1.62)) < .01, 'height ' + height)
    const shoulder = side => mesh.skeleton.getBoneByName('upperarm_' + side).getWorldPosition(new THREE.Vector3())
    shoulders.push(shoulder('l').distanceTo(shoulder('r')))
    const mixer = new THREE.AnimationMixer(model.scene)
    for (const name of ['walk', 'idle']) {
      const clip = model.animations.find(c => c.name === name)
      mixer.clipAction(clip).reset().play()
      let worst = 0
      for (let frame = 0; frame < 96; frame++) {
        mixer.setTime(frame * clip.duration / 96)
        model.scene.updateMatrixWorld(true)
        let floor = Infinity
        for (const i of soles) floor = Math.min(floor, mesh.getVertexPosition(i, vertex).applyMatrix4(mesh.matrixWorld).y)
        worst = Math.max(worst, Math.abs(floor))
      }
      check(body + ' ' + name + ' sole distance', worst < .01, (worst * 100).toFixed(2) + ' cm')
      mixer.stopAllAction()
    }
    // Rest pose before the wardrobe touches it: seam groups + the glb #f2efe8 sock cuff (linear .888/.863/.807).
    const restPos = mesh.geometry.attributes.position.clone()
    const restCol = mesh.geometry.getAttribute('color')
    const sockIdx = []
    for (let i = 0; i < restPos.count; i++) {
      if (restPos.getY(i) < .3 && Math.abs(restCol.getX(i) - .888) < .015 && Math.abs(restCol.getY(i) - .863) < .015 && Math.abs(restCol.getZ(i) - .807) < .015) sockIdx.push(i)
    }
    assert(sockIdx.length > 0, body + ' sock cuff vertices found')
    const appearance={v:1,body,skin:1,face:0,eyes:0,brows:0,hair:body+'_'+styles[body][0],hairColor:0,look:'basic',createdAt:1}
    inkMod.streetShading(mesh.material, true)
    model.scene.userData.creatorHair=hairstyle(appearance,library)
    const wardrobe=styleCharacter(model.scene,characterRig,appearance)
    // R4a draw budget: visible meshes of the styled creator itself (body, ink hull, face, skirt, hair); hats / bags
    // are built lazily later and counted by drawCallDelta.
    const ownMeshes = new Set()
    model.scene.traverse(o => { if (o.isMesh) ownMeshes.add(o) })
    const drawMeshes = () => {
      let n = 0
      const walk = o => { if (!o.visible) return; if (o.isMesh && ownMeshes.has(o)) n++; for (const c of o.children) walk(c) }
      walk(model.scene)
      return n
    }
    const plainLook = {...catalogMod.DEFAULT_EQUIPPED_OUTFIT, hat: 'hat_none', bag: 'bag_none'}
    wardrobe.applyEquipped(plainLook)
    const draws0 = drawMeshes()
    for(const preset of catalogMod.OUTFIT_PRESETS){
      wardrobe.applyEquipped(preset.items)
      const presetSnap = wardrobe.getSnapshot(), skirtOn = model.scene.getObjectByName('creator-skirt')?.visible ? 1 : 0
      assert(presetSnap.drawCallDelta <= 2 && drawMeshes() - skirtOn <= draws0,
        `${body} ${preset.id}: drawCallDelta ${presetSnap.drawCallDelta}, ${drawMeshes()} meshes vs ${draws0}`)
      const h=model.scene.getObjectByName('creator-hair')
      assert.equal(h.parent,characterRig.attachments.head)
      assert.equal(h.visible,preset.items.hat==='hat_none')
      const skirt=model.scene.getObjectByName('creator-skirt')
      // Female skirts are data-driven (FEMALE_SKIRT): sage A-line, brown pleats, and the R3 pleated check.
      if(body==='f')assert.equal(skirt.visible,!!catalogMod.FEMALE_SKIRT[preset.items.bottom])
    }
    if (body === 'f') {
      // IDOK-674 R3: skirt weights close cleanly at the back, and the hem band never turns inside out while running.
      const skirt = model.scene.getObjectByName('creator-skirt')
      const sg = skirt.geometry, sj = sg.getAttribute('skinIndex'), sw = sg.getAttribute('skinWeight')
      const COLS = 48, rings = sg.getAttribute('position').count / COLS
      assert.equal(rings, 5, 'skirt ring count')
      const names = skirt.skeleton.bones.map(b => b.name)
      const wmap = i => {
        const m = {}
        for (let k = 0; k < 4; k++) { const w = sw.getComponent(i, k); if (w > 0) m[names[sj.getComponent(i, k)]] = (m[names[sj.getComponent(i, k)]] ?? 0) + w }
        return m
      }
      const swap = n => n.endsWith('_l') ? n.slice(0, -2) + '_r' : n.endsWith('_r') ? n.slice(0, -2) + '_l' : n
      let sumErr = 0, mirrorErr = 0, jump = 0, frontCalf = 0, backCalf = 0
      for (let r = 0; r < rings; r++) for (let c = 0; c < COLS; c++) {
        const i = r * COLS + c, w = wmap(i)
        sumErr = Math.max(sumErr, Math.abs(Object.values(w).reduce((a, v) => a + v, 0) - 1))
        const m = wmap(r * COLS + (COLS - c) % COLS)
        for (const n of new Set([...Object.keys(w), ...Object.keys(m).map(swap)])) mirrorErr = Math.max(mirrorErr, Math.abs((w[n] ?? 0) - (m[swap(n)] ?? 0)))
        const nb = wmap(r * COLS + (c + 1) % COLS)
        for (const n of new Set([...Object.keys(w), ...Object.keys(nb)])) jump = Math.max(jump, Math.abs((w[n] ?? 0) - (nb[n] ?? 0)))
        const calf = (w.calf_l ?? 0) + (w.calf_r ?? 0)
        if (sg.getAttribute('position').getZ(i) + .022 > 1e-6) frontCalf = Math.max(frontCalf, calf)
        else backCalf = Math.max(backCalf, calf)
      }
      const idx = sg.index.array
      let closed = true
      for (let r = 1; r < rings; r++) {
        let seam = false
        for (let t = 0; t < idx.length; t += 3) {
          const tri = [idx[t], idx[t + 1], idx[t + 2]]
          if (tri.includes(r * COLS + COLS - 1) && tri.includes(r * COLS)) { seam = true; break }
        }
        closed &&= seam
      }
      check('f skirt weights: normalised, mirror-symmetric, smooth, calf-free front, closed back seam',
        sumErr < 1e-5 && mirrorErr < 1e-5 && jump <= .25 && frontCalf === 0 && backCalf <= .25 && closed,
        `sum ${sumErr.toExponential(1)}, mirror ${mirrorErr.toExponential(1)}, neighbour ${jump.toFixed(3)}, calf front ${frontCalf} / back ${backCalf.toFixed(2)}`)
      // Posed gait sweep, both legs, every skirt cut (see the R4 note below for the poses and the leg test).
      skirt.skeleton.pose()
      model.scene.updateMatrixWorld(true)
      const legs = ['thigh_l', 'thigh_r', 'calf_l', 'calf_r'].map(n => skirt.skeleton.getBoneByName(n))
      const restQ = legs.map(b => b.quaternion.clone())
      const axis = new THREE.Vector3(1, 0, 0).transformDirection(skirt.bindMatrix)
      const reset = () => { legs.forEach((b, k) => b.quaternion.copy(restQ[k])); model.scene.updateMatrixWorld(true) }
      const turn = (b, a) => {
        const pq = b.parent.getWorldQuaternion(new THREE.Quaternion())
        b.quaternion.premultiply(pq.clone().invert().multiply(new THREE.Quaternion().setFromAxisAngle(axis, a)).multiply(pq))
        model.scene.updateMatrixWorld(true)
      }
      const local = o => o.getWorldPosition(new THREE.Vector3()).applyMatrix4(skirt.bindMatrixInverse)
      const foot = legs[2].children.find(c => c.isBone)
      assert(foot, 'calf_l has a child bone')
      reset(); const knee0 = local(legs[2]).z; turn(legs[0], .5); const hipSign = local(legs[2]).z > knee0 ? 1 : -1
      reset(); const foot0 = local(foot).z; turn(legs[2], .5); const kneeSign = local(foot).z < foot0 ? 1 : -1
      // IDOK-674 R4: the real `walk` clip (48 frames, thigh peak ~30 deg) + symmetric fast-run swings
      // (thigh +0.6 / -0.45 rad, knee 0.35 / 1.0), mirrored. Only legs that are actually DRAWN (skirt-cut index,
      // rest y .38-.56) are tested, for true penetration through the skirt's own posed cross-section at that height.
      const runs = [[.6, -.45, .35, 1], [.45, -.3, .6, .8], [.3, -.2, .9, .2]]
      for (const p of [...runs]) runs.push([p[1], p[0], p[3], p[2]])
      const walkClip = model.animations.find(c => c.name === 'walk')
      const v = new THREE.Vector3()
      const ringPts = Array.from({length: rings}, () => Array.from({length: COLS}, () => new THREE.Vector3()))
      const R = (r, c) => ringPts[r][((c % COLS) + COLS) % COLS]
      let worstCos = Infinity, worstBend = 0, worstPoke = -Infinity, tested = 0, walkPeak = 0
      const visibleLeg = () => {
        const g = mesh.geometry, idx = g.index, end = Math.min(idx.count, g.drawRange.start + g.drawRange.count)
        const set = new Set()
        for (let k = g.drawRange.start; k < end; k++) {
          const i = idx.getX(k)
          if (i < restPos.count && restPos.getY(i) > .38 && restPos.getY(i) < .56 && Math.abs(restPos.getX(i)) < .3) set.add(i)
        }
        return [...set]
      }
      const measure = legIdx => {
        for (let r = 2; r < rings; r++) for (let c = 0; c < COLS; c++)
          skirt.getVertexPosition(r * COLS + c, ringPts[r][c]).applyMatrix4(skirt.matrixWorld)
        for (let c = 0; c < COLS; c++) {
          const a = R(3, c).clone().sub(R(2, c)), b = R(4, c).clone().sub(R(3, c))
          worstCos = Math.min(worstCos, a.dot(b) / (a.length() * b.length()))
        }
        worstBend = Math.max(worstBend, R(4, 22).clone().add(R(4, 26)).sub(R(4, 24).clone().multiplyScalar(2)).length())
        for (const i of legIdx) {
          mesh.getVertexPosition(i, v).applyMatrix4(mesh.matrixWorld)
          // the skirt's horizontal cross-section at the vertex height (hem band first, then the panel)
          const sec = []
          let cx = 0, cz = 0, nValid = 0
          for (let c = 0; c < COLS; c++) {
            let hit = null
            for (const [r0, r1] of [[4, 3], [3, 2]]) {
              const a = R(r0, c), b = R(r1, c)
              if ((a.y - v.y) * (b.y - v.y) > 0 || Math.abs(a.y - b.y) < 1e-6) continue
              const t = (v.y - a.y) / (b.y - a.y)
              hit = [a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t]
              break
            }
            sec.push(hit)
            if (hit) { cx += hit[0]; cz += hit[1]; nValid++ }
          }
          if (nValid < COLS / 2) continue
          cx /= nValid; cz /= nValid
          const dx = v.x - cx, dz = v.z - cz, dl = Math.hypot(dx, dz)
          if (dl < 1e-6) continue
          const ux = dx / dl, uz = dz / dl
          // section radius along the ray from its centre through the vertex
          let edge = null
          for (let c = 0; c < COLS; c++) {
            const a = sec[c], b = sec[(c + 1) % COLS]
            if (!a || !b) continue
            const ax = a[0] - cx, az = a[1] - cz, ex = b[0] - a[0], ez = b[1] - a[1]
            const den = ux * ez - uz * ex
            if (Math.abs(den) < 1e-12) continue
            const s = (ax * ez - az * ex) / den, w = (ax * uz - az * ux) / den
            if (s > 0 && w >= -1e-6 && w <= 1 + 1e-6 && (edge === null || s > edge)) edge = s
          }
          // no edge: the ray leaves through a lifted (open) hem section, so the leg is legitimately visible there
          if (edge === null) continue
          tested++
          worstPoke = Math.max(worstPoke, dl - edge)
        }
      }
      for (const bottom of Object.keys(catalogMod.FEMALE_SKIRT)) {
        wardrobe.applyEquipped({...catalogMod.DEFAULT_EQUIPPED_OUTFIT, bottom})
        assert(skirt.visible, bottom + ' shows the skirt')
        assert.equal(skirt.userData.skirt.uSkirt.value.x, {plain: 0, pleat: 1, check: 2}[catalogMod.FEMALE_SKIRT[bottom].pattern], bottom + ' skirt pattern uniform')
        const legIdx = visibleLeg()
        assert(legIdx.length > 20, bottom + ' visible knee vertices ' + legIdx.length)
        mixer.stopAllAction()
        mixer.clipAction(walkClip).reset().play()
        for (let frame = 0; frame < 48; frame++) {
          mixer.setTime(frame * walkClip.duration / 48)
          model.scene.updateMatrixWorld(true)
          walkPeak = Math.max(walkPeak, legs[0].quaternion.angleTo(restQ[0]), legs[1].quaternion.angleTo(restQ[1]))
          measure(legIdx)
        }
        mixer.stopAllAction()
        skirt.skeleton.pose()
        for (const [tl, tr, kl, kr] of runs) {
          reset()
          turn(legs[0], hipSign * tl); turn(legs[1], hipSign * tr); turn(legs[2], kneeSign * kl); turn(legs[3], kneeSign * kr)
          measure(legIdx)
        }
      }
      reset()
      skirt.skeleton.pose()
      model.scene.updateMatrixWorld(true)
      check('f skirt hem band stays outward and closed at the back through walk + run, drawn legs stay inside',
        worstCos > 0 && worstBend <= .03 && worstPoke <= .004 && tested > 0,
        `fold cos ${worstCos.toFixed(3)}, back-centre bend ${(worstBend * 100).toFixed(2)} cm, leg clearance ${(-worstPoke * 100).toFixed(2)} cm, ` +
        `${tested} leg samples, walk thigh peak ${(walkPeak * 180 / Math.PI).toFixed(1)} deg, signs ${hipSign}/${kneeSign}`)
    }
    // IDOK-674 v7: zero seam tearing + live craft uniforms + sock blend on every redesigned top / bottom.
    {
      const pos = mesh.geometry.attributes.position
      const groups = new Map()
      // glb vertices only: the R4a 3D details appended after them are checked in their own block below
      for (let i = 0; i < restPos.count; i++) {
        if (restPos.getY(i) >= .9) continue
        const key = Math.round(restPos.getX(i) * 1e5) + ',' + Math.round(restPos.getY(i) * 1e5) + ',' + Math.round(restPos.getZ(i) * 1e5)
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(i)
      }
      const seams = [...groups.values()].filter(g => g.length > 1)
      const mat = mesh.material
      const u = mat.userData.clothing
      const col = mesh.geometry.getAttribute('color')
      const base = {...catalogMod.DEFAULT_EQUIPPED_OUTFIT}
      let worstTear = 0, moved = 0
      const tearOf = () => {
        let worst = 0
        for (const g of seams) for (let j = 1; j < g.length; j++) for (let a = 0; a < 3; a++) {
          const d = Math.abs(pos.getComponent(g[j], a) - pos.getComponent(g[0], a))
          assert(Number.isFinite(pos.getComponent(g[j], a)))
          worst = Math.max(worst, d)
        }
        return worst
      }
      for (const top of Object.keys(catalogMod.TOP_CRAFT)) {
        wardrobe.applyEquipped({...base, top})
        assert(u.gTopF.value.x > 0 && u.gTopF.value.z > 0, top + ' craft uniforms live')
        if (top === 'top_linen_shirt' || catalogMod.TOP_CRAFT[top].sleeve === 'short') assert.equal(u.sleeve.value, .36, top + ' is short-sleeved')
        worstTear = Math.max(worstTear, tearOf())
      }
      for (const bottom of Object.keys(catalogMod.BOTTOM_CRAFT)) {
        wardrobe.applyEquipped({...base, bottom})
        assert(u.gBotF.value.x > 0, bottom + ' craft uniforms live')
        const len = catalogMod.BOTTOM_CRAFT[bottom].length
        if (len && !(body === 'f' && catalogMod.FEMALE_SKIRT[bottom])) assert.equal(u.shortHem.value, catalogMod.BOTTOM_HEM_HEIGHT[len], bottom + ' hem height')
        worstTear = Math.max(worstTear, tearOf())
        for (let i = 0; i < restPos.count; i++) if (restPos.getY(i) < .88 && Math.abs(pos.getX(i) - restPos.getX(i)) > 1e-6) { moved++; break }
        if (bottom === 'bottom_default_pants') {
          const sockMax = Math.max(...sockIdx.map(i => Math.max(col.getX(i), col.getY(i), col.getZ(i))))
          assert(sockMax < .3, body + ' sock cuff blends into the trouser hem (max linear ' + sockMax.toFixed(3) + ')')
        }
      }
      check(body + ' v7 trousers keep every coincident seam welded', worstTear < 1e-6 && seams.length > 0 && moved >= 6,
        `${seams.length} seams, worst ${worstTear.toExponential(1)}, ${moved} shaped cuts, ${sockIdx.length} sock verts`)
      wardrobe.applyEquipped(catalogMod.COVER_HERO_OUTFIT)
      assert(u.gTopF.value.x === 0 && u.gBotF.value.x === 0, 'cover hero keeps the v6 look (no craft)')
      wardrobe.applyEquipped({...base, top: 'top_traffic_volunteer', bottom: 'bottom_traffic_duty'})
      assert(u.gTopF.value.x === 0 && u.gBotF.value.x === 0, 'volunteer / duty keep the r10 overlay (no craft)')
      check(body + ' cover + volunteer stay craft-free, volunteer key chains v8', mat.customProgramCacheKey() === 'creator-cloth-v8|' + inkMod.craftSignature(u) + '-volunteer-r10', mat.customProgramCacheKey())
      const outline = model.scene.getObjectByName('creator-body-outline')
      const olShader = {uniforms: {}, vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader}
      outline.material.onBeforeCompile(olShader, null)
      check(body + ' ankle outline is thinned + garment-tinted', /_olCuff/.test(olShader.vertexShader) && /vInkAnkle/.test(olShader.fragmentShader) &&
        outline.material.customProgramCacheKey().includes('cuff'), outline.material.customProgramCacheKey())
    }
    // IDOK-674 R4a: hood + drawcords, funnel / mandarin / rib stand collars and turn-down collars are vertices of the
    // body mesh itself: +0 draws, 0 lights, the body's street shading + uNight + ink hull, spine / neck skinning, no poke.
    {
      const geo = mesh.geometry, pos = geo.attributes.position, base = restPos.count
      const bake = detailMod.starterDetailsOf(geo)
      check(body + ' R4a details baked once into the body geometry',
        !!bake && bake.base === base && bake.count > 0 && pos.count === base + bake.count && geo.userData.starterDetailBase === base,
        bake ? `${base} glb + ${bake.count} detail vertices` : 'no bake')
      const outline = model.scene.getObjectByName('creator-body-outline')
      const on = geo.getAttribute('aOutlineNormal'), ow = geo.getAttribute('aOutlineW')
      const zoneAttr = geo.getAttribute('clothZone'), col = geo.getAttribute('color')
      const olShader = {uniforms: {}, vertexShader: THREE.ShaderLib.basic.vertexShader, fragmentShader: THREE.ShaderLib.basic.fragmentShader}
      outline.material.onBeforeCompile(olShader, null)
      let badHull = 0
      for (let i = base; i < pos.count; i++) {
        const l = Math.hypot(on.getX(i), on.getY(i), on.getZ(i)), w = ow.getX(i)
        if (!(l > .5 && l < 1.5 && w > 0 && w < 1)) badHull++
      }
      check(body + ' R4a details share the ink hull (same geometry, welded normals, fine per-vertex width)',
        outline.geometry === geo && on.count === pos.count && ow.count === pos.count && zoneAttr.count === pos.count && badHull === 0 &&
        /aOutlineW/.test(olShader.vertexShader) && outline.material.customProgramCacheKey().includes('dw-'),
        `${badHull} bad hull vertices, ${outline.material.customProgramCacheKey()}`)
      const probeMat = new THREE.MeshStandardMaterial({vertexColors: true})
      inkMod.streetShading(probeMat, true)
      const probe = {uniforms: {}, vertexShader: THREE.ShaderLib.standard.vertexShader, fragmentShader: THREE.ShaderLib.standard.fragmentShader}
      probeMat.onBeforeCompile(probe, null)
      check(body + ' R4a details light like the body (street key light, uNight dimming, detail weave zones)',
        probe.fragmentShader.includes('mix(1.0, 0.38, uNight)') && probe.fragmentShader.includes('zone > 3.5') &&
        probe.vertexShader.includes('attribute float clothZone') && probeMat.customProgramCacheKey().startsWith('creator-cloth-v8|'))
      // drawn glb vertices above the hips, bucketed for the rest clearance (tangent plane of the nearest body vertex)
      wardrobe.applyEquipped(plainLook)
      const cell = .02, grid = new Map()
      const cellKey = (x, y, z) => Math.floor(x / cell) + ',' + Math.floor(y / cell) + ',' + Math.floor(z / cell)
      // R5 walk-drift partners: torso / neck / clavicle vertices only. The details fold every arm weight onto clavicle /
      // spine_03 (no swinging collar), so pairing a hood shoulder with an upperarm-weighted armpit vertex measured the
      // arm swing itself (R4-Final: m 16.01 / f 16.28 mm), not the detail leaving the cloth.
      // (same arm set starter-details.ts folds away)
      const armBones = new Set(mesh.skeleton.bones.flatMap((bn, k) => /^(upperarm|lowerarm|hand|thumb|index|middle|ring|pinky)_[lr]/.test(bn.name) ? [k] : []))
      const skinIdx = geo.getAttribute('skinIndex'), skinW = geo.getAttribute('skinWeight')
      const armWeight = j => {
        let w = 0
        for (let m = 0; m < 4; m++) if (armBones.has(skinIdx.getComponent(j, m))) w += skinW.getComponent(j, m)
        return w
      }
      assert(armBones.size >= 6, body + ' rig exposes upperarm / lowerarm / hand bones')
      // R6: the R5 worst pair (m 16.01 / f 16.28 mm) was a funnelTall tip (y 1.509, spine_03 1.00) on bare neck skin
      // (neck_01 .67 / head .33) — the head bobbing over the chest, not the collar leaving the cloth. A partner must
      // share the detail's own neck / head weights (L1 <= .35), so a spine_03 collar pairs with the torso / clavicle
      // cloth it rides and a neck-anchored hood lip with the neck it hugs.
      const neckBones = new Set(mesh.skeleton.bones.flatMap((bn, k) => /^neck/.test(bn.name) ? [k] : []))
      const headBones = new Set(mesh.skeleton.bones.flatMap((bn, k) => /^head/.test(bn.name) ? [k] : []))
      assert(neckBones.size >= 1 && headBones.size >= 1, body + ' rig exposes neck / head bones')
      const domainOf = j => {
        let n = 0, h = 0
        for (let m = 0; m < 4; m++) {
          const b = skinIdx.getComponent(j, m), w = skinW.getComponent(j, m)
          if (neckBones.has(b)) n += w
          else if (headBones.has(b)) h += w
        }
        return [n, h]
      }
      {
        const idx = geo.index, end = Math.min(idx.count, geo.drawRange.start + geo.drawRange.count), seen = new Set()
        for (let k = geo.drawRange.start; k < end; k++) {
          const j = idx.getX(k)
          if (j >= base || seen.has(j) || restPos.getY(j) < 1.05 || armWeight(j) > .01) continue
          seen.add(j)
          const key = cellKey(restPos.getX(j), restPos.getY(j), restPos.getZ(j))
          if (!grid.has(key)) grid.set(key, [])
          grid.get(key).push(j)
        }
      }
      const nearestBody = i => {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
        const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell)
        const [ni, hi] = domainOf(i)
        let best = -1, bd = Infinity
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
          for (const j of grid.get((cx + a) + ',' + (cy + b) + ',' + (cz + c)) ?? []) {
            const [nj, hj] = domainOf(j)
            if (Math.abs(nj - ni) + Math.abs(hj - hi) > .35) continue
            const d = (restPos.getX(j) - x) ** 2 + (restPos.getY(j) - y) ** 2 + (restPos.getZ(j) - z) ** 2
            if (d < bd) { bd = d; best = j }
          }
        }
        return best
      }
      // R4-Final rest clearance: signed distance to the closest point on the DRAWN rest body triangles (sign = the
      // welded normal interpolated at that point). The old tangent plane of the nearest glb vertex broke at the neck /
      // shoulder junction (that vertex sits ~2 cm above a collar base with n.y ~ +0.96 -> a false -17 mm). Seam-seal
      // vertices (bake.built.seam: piece bases tucked into the garment's own neckline band, hidden under the piece)
      // are reported, not tested. R6: the seal also holds the hood tube's enclosed inner wall below the standing roll
      // and its hem fold tucked onto the back (R5 host: m -25.00 / f -26.68 mm there, zero visible clipping); the
      // neck-facing roll lining and the outer pile above the hem fold (R7: u < .64, 9 of 13 rows) stay under the
      // -5.5 mm floor, and the hoodie keeps >= 32% of its detail vertices tested.
      const tcell = .025, triGrid = new Map(), triV = []
      {
        const idx = geo.index, end = Math.min(idx.count, geo.drawRange.start + geo.drawRange.count)
        for (let k = geo.drawRange.start; k + 2 < end; k += 3) {
          const tv = [idx.getX(k), idx.getX(k + 1), idx.getX(k + 2)]
          if (tv.some(j => j >= base) || Math.max(...tv.map(j => restPos.getY(j))) < 1.05) continue
          const t = triV.length / 3
          triV.push(...tv)
          const xyz = tv.map(j => [restPos.getX(j), restPos.getY(j), restPos.getZ(j)])
          const lo = [0, 1, 2].map(m => Math.floor(Math.min(xyz[0][m], xyz[1][m], xyz[2][m]) / tcell))
          const hi = [0, 1, 2].map(m => Math.floor(Math.max(xyz[0][m], xyz[1][m], xyz[2][m]) / tcell))
          for (let gx = lo[0]; gx <= hi[0]; gx++) for (let gy = lo[1]; gy <= hi[1]; gy++) for (let gz = lo[2]; gz <= hi[2]; gz++) {
            const key = gx + ',' + gy + ',' + gz
            if (!triGrid.has(key)) triGrid.set(key, [])
            triGrid.get(key).push(t)
          }
        }
      }
      const tA = new THREE.Vector3(), tB = new THREE.Vector3(), tC = new THREE.Vector3()
      const tP = new THREE.Vector3(), tQ = new THREE.Vector3(), tW = new THREE.Vector3()
      const tri = new THREE.Triangle(tA, tB, tC)
      const stamp = new Int32Array(triV.length / 3).fill(-1), gapCache = new Map()
      // every surface point within one cell (2.5 cm) is found; farther (hood shell) is clear by definition
      const gapOf = i => {
        if (gapCache.has(i)) return gapCache.get(i)
        tP.set(pos.getX(i), pos.getY(i), pos.getZ(i))
        const cx = Math.floor(tP.x / tcell), cy = Math.floor(tP.y / tcell), cz = Math.floor(tP.z / tcell)
        let bd = Infinity, sign = 1
        for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
          for (const t of triGrid.get((cx + a) + ',' + (cy + b) + ',' + (cz + c)) ?? []) {
            if (stamp[t] === i) continue
            stamp[t] = i
            const ia = triV[t * 3], ib = triV[t * 3 + 1], ic = triV[t * 3 + 2]
            tA.fromBufferAttribute(restPos, ia); tB.fromBufferAttribute(restPos, ib); tC.fromBufferAttribute(restPos, ic)
            tri.closestPointToPoint(tP, tQ)
            const d = tP.distanceToSquared(tQ)
            if (!(d < bd) || !tri.getBarycoord(tQ, tW)) continue
            bd = d
            const nx = on.getX(ia) * tW.x + on.getX(ib) * tW.y + on.getX(ic) * tW.z
            const ny = on.getY(ia) * tW.x + on.getY(ib) * tW.y + on.getY(ic) * tW.z
            const nz = on.getZ(ia) * tW.x + on.getZ(ib) * tW.y + on.getZ(ic) * tW.z
            sign = (tP.x - tQ.x) * nx + (tP.y - tQ.y) * ny + (tP.z - tQ.z) * nz < 0 ? -1 : 1
          }
        }
        const gap = bd === Infinity ? Infinity : sign * Math.sqrt(bd)
        gapCache.set(i, gap)
        return gap
      }
      const seam = bake.built.seam
      assert(seam && seam.length === bake.count, body + ' bake carries the neckline seam-seal mask')
      const seamSet = new Set()
      let seamDeep = Infinity, minTested = Infinity
      const lights = []
      model.scene.traverse(o => { if (o.isLight) lights.push(o.type) })
      const detailTops = Object.keys(detailMod.STARTER_DETAIL_LOOKS)
      let worstGap = Infinity, worstGapTop = '', drawnDetail = 0, hoodTested = 0
      for (const top of detailTops) {
        assert(catalogMod.OUTFIT_ITEMS_BY_ID[top], top + ' is a catalog top')
        wardrobe.applyEquipped({...plainLook, top})
        assert.equal(wardrobe.getSnapshot().drawCallDelta, 0, top + ' drawCallDelta')
        assert.equal(drawMeshes(), draws0, top + ' adds no mesh / draw call')
        const idx = geo.index, end = Math.min(idx.count, geo.drawRange.start + geo.drawRange.count)
        const tris = detailMod.starterDetailTriangles(bake, top)
        let n = 0, oob = 0
        const verts = new Set()
        for (let k = geo.drawRange.start; k < end; k++) {
          const i = idx.getX(k)
          if (i >= pos.count) oob++
          else if (i >= base) { n++; verts.add(i) }
        }
        assert(tris && n === tris.length && oob === 0 && verts.size > 0, `${top}: ${n} drawn detail indices (expected ${tris?.length}), ${oob} out of range`)
        let tested = 0
        for (const i of verts) {
          const z = zoneAttr.getX(i), c = [col.getX(i), col.getY(i), col.getZ(i)]
          assert(z >= 4 && z <= 6, `${top} detail zone ${z}`)
          assert(c.every(x => Number.isFinite(x) && x >= 0 && x <= 1.5), `${top} detail colour ${c}`)
          const gap = gapOf(i)
          assert(!Number.isNaN(gap), `${top} detail ${i} clearance NaN`)
          if (seam[i - base]) { seamSet.add(i); seamDeep = Math.min(seamDeep, gap); continue }
          tested++
          if (gap < worstGap) { worstGap = gap; worstGapTop = top }
        }
        minTested = Math.min(minTested, tested / verts.size)
        if (top === 'top_guilin_hoodie') hoodTested = tested / verts.size
        drawnDetail += verts.size
      }
      check(body + ` R4a ${detailTops.length} detail tops: +0 draws, drawn through the body index, zones 4-6, finite colours, 0 lights`,
        lights.length === 0 && drawnDetail > 0, `${drawnDetail} drawn detail vertices, lights [${lights.join(',')}]`)
      // R5 calibrated on the R4-Final host run: the inward-leaning (lean -.16) mandarin stands hug the neck skin —
      // worst m -3.06 mm (top_daily_neochinese), f -4.96 mm (top_guochao_pankou), zero visible clipping in all 24
      // views — so the floor is -5.5 mm (a 1 cm poke through the neck still fails).
      check(body + ' R4a details sit on the garment at rest (true surface distance, neckline seam seal excluded)', worstGap >= -.0055 && minTested > 0 && hoodTested >= .32,
        `worst ${(worstGap * 1000).toFixed(2)} mm on ${worstGapTop}; every top keeps >= ${(minTested * 100).toFixed(0)}% of its detail tested ` +
        `(hoodie ${(hoodTested * 100).toFixed(0)}%), ` +
        `${seamSet.size} seam-seal vertices (deepest tuck ${(seamDeep * 1000).toFixed(1)} mm)`)
      // hood pile folds flat under any bag and comes back exactly
      const bagItem = catalogMod.OUTFIT_ITEMS.find(i => i.slot === 'bag' && i.id !== 'bag_none')
      wardrobe.applyEquipped({...plainLook, top: 'top_guilin_hoodie'})
      const full = Float32Array.from(pos.array)
      wardrobe.applyEquipped({...plainLook, top: 'top_guilin_hoodie', bag: bagItem.id})
      const bagDelta = wardrobe.getSnapshot().drawCallDelta
      let folded = 0
      for (let i = base; i < pos.count; i++) if (Math.abs(pos.getY(i) - full[i * 3 + 1]) + Math.abs(pos.getZ(i) - full[i * 3 + 2]) > 1e-5) folded++
      wardrobe.applyEquipped({...plainLook, top: 'top_guilin_hoodie'})
      let restored = 0
      for (let i = 0; i < pos.count; i++) if (Math.abs(pos.getX(i) - full[i * 3]) + Math.abs(pos.getY(i) - full[i * 3 + 1]) + Math.abs(pos.getZ(i) - full[i * 3 + 2]) > 1e-6) restored++
      check(body + ' R4a hood pile folds flat under a bag and restores (bag stays <= +2 draws)', folded > 0 && restored === 0 && bagDelta <= 2,
        `${folded} folded, ${restored} unrestored, bag delta ${bagDelta}`)
      // walk: every detail vertex keeps its distance to the nearest body vertex of its own neck / head domain
      const pairs = []
      for (let i = base; i < pos.count; i++) {
        const j = nearestBody(i)
        if (j >= 0) pairs.push([i, j, Math.hypot(pos.getX(i) - restPos.getX(j), pos.getY(i) - restPos.getY(j), pos.getZ(i) - restPos.getZ(j))])
      }
      const walkClip = model.animations.find(c => c.name === 'walk')
      const pa = new THREE.Vector3(), pb = new THREE.Vector3()
      let drift = 0
      mixer.stopAllAction()
      mixer.clipAction(walkClip).reset().play()
      for (let frame = 0; frame < 24; frame++) {
        mixer.setTime(frame * walkClip.duration / 24)
        model.scene.updateMatrixWorld(true)
        for (const [i, j, d0] of pairs) drift = Math.max(drift, Math.abs(mesh.getVertexPosition(i, pa).distanceTo(mesh.getVertexPosition(j, pb)) - d0))
      }
      mixer.stopAllAction()
      mesh.skeleton.pose()
      model.scene.updateMatrixWorld(true)
      check(body + ' R4a details ride spine_03 / neck_01 with the cloth through the walk', pairs.length > bake.count / 4 && drift < .008,
        `${pairs.length} pairs, worst drift ${(drift * 1000).toFixed(2)} mm`)
    }
    for(const style of styles[body]){
      const h=hairstyle({...appearance,hair:body+'_'+style},library);let count=0
      h.traverse(n => {
        if (!n.isMesh) return
        count += n.geometry.attributes.position.count
        const indices = n.geometry.index.array
        const edges = new Map()
        for (let i = 0; i < indices.length; i += 3) {
          for (let j = 0; j < 3; j++) {
            const a = indices[i + j], b = indices[i + (j + 1) % 3]
            const key = Math.min(a,b) + '/' + Math.max(a,b)
            edges.set(key, (edges.get(key) ?? 0) + 1)
          }
        }
        assert([...edges.values()].every(incidence => incidence === 2), style + ' open hair surface')
      })
      maxHairVertices = Math.max(count, maxHairVertices)
      assert(count>=300 && count<=600,style+' '+count)
    }
    wardrobe.dispose()
    check(body+' rig, wave, six hairstyles and all wardrobe presets',true)
  }
  check('female to male shoulder width', Math.abs(shoulders[1]/shoulders[0] - .88) < .02, (shoulders[1]/shoulders[0]).toFixed(3))
  check('largest closed hairstyle', maxHairVertices <= 600, maxHairVertices + ' vertices')
  check('creator assets at most 450 KB',addedBytes<=450000,addedBytes+' bytes')
  controller.dispose()
  console.log(`\nALL ${passed} NODE OUTFIT CHECKS PASSED`)
} finally {
  await rm(tmp, {recursive: true, force: true})
}
