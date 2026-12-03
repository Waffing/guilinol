import * as T from 'three'
import type {BottomCraft, GarmentFabric, TopCraft} from '../game/catalog'
import {characterLight} from './character-light'

function makeClothing() {
  return {
    sleeve: {value: 1.0},
    shortHem: {value: 0},
    sandal: {value: 0},
    schoolTop: {value: 0},
    schoolBlue: {value: new T.Color('#536e90')},
    skinTone: {value: new T.Color()},
    // IDOK-229 starter patterns: 0 none, 1 open front, 2 plaid open overshirt, 3 track stripes, 4 shell yoke, 5 hoodie,
    // 6 IDOK-386 cover crew knit (figure_m only: tonal rib in patB)
    pattern: {value: 0},
    legStripe: {value: 0},
    patA: {value: new T.Color()},
    patB: {value: new T.Color()},
    // IDOK-674 v7 garment construction (x = 0 disables): F = (fabric, scale, amp, 0),
    // top A = (neck, placket, pocket, shoulder), top B = (cuff, stripes, layer, motif),
    // bottom F.w = knee micro-folds, bottom A = (front, pocket, knee, hem), bottom B = (side, block, drape, crotch volume).
    gTopF: {value: new T.Vector4()},
    gTopA: {value: new T.Vector4()},
    gTopB: {value: new T.Vector4()},
    gBotF: {value: new T.Vector4()},
    gBotA: {value: new T.Vector4()},
    gBotB: {value: new T.Vector4()},
    gTopStitch: {value: new T.Color()},
    gTopDetail: {value: new T.Color()},
    gTopGlint: {value: new T.Color()},
    gTopPanel: {value: new T.Color()},
    gBotStitch: {value: new T.Color()},
    gBotDetail: {value: new T.Color()},
    gBotGlint: {value: new T.Color()},
    gBotPanel: {value: new T.Color()},
  }
}
export type CreatorClothUniforms = ReturnType<typeof makeClothing>

/** [shader id, wale scale, texture amplitude] */
const FABRIC: Record<GarmentFabric, readonly [number, number, number]> = {
  jersey: [1, 1, .16], fleece: [2, 1, .2], linen: [3, 1, .3], twill: [4, 1, .22], denim: [5, 1, .3], rib: [6, 1, .28],
  corduroy: [6, 1.7, .32], ripstop: [7, 1, .2], ballistic: [8, 1, .24], suiting: [9, 1, .18], crepe: [10, 1, .14], softshell: [11, 1, .12],
  canvas: [12, 1, .26], check: [13, 1, .2], pique: [14, 1, .22],
}
/** IDOK-674 R4a: shader id of the polar-fleece pile grain (`TopCraft.pile` on a fleece top). */
const PILE_FLEECE = 15
const NECK: Record<TopCraft['neck'], number> = {none: 0, rib: 1, shirt: 2, mandarin: 3, funnel: 4, camp: 5, boat: 6, polo: 7, varsity: 8, layered: 9}
const PLACKET: Record<TopCraft['placket'], number> = {none: 0, buttons: 1, zip: 2, pankou: 3, openButtons: 4, snaps: 5, halfzip: 6, henley: 7, cross: 8}
const TOP_POCKET: Record<TopCraft['pocket'], number> = {none: 0, chest: 1, flaps: 2, zipchest: 3, kangaroo: 4, cargo: 5, utility: 6, welt: 7}
const SHOULDER: Record<TopCraft['shoulder'], number> = {setin: 0, drop: 1, yokeSeam: 2, yokePanel: 3, raglan: 4, armor: 5, sleevePanel: 6}
const CUFF: Record<TopCraft['cuff'], number> = {none: 0, rib: 1, velcro: 2, binding: 3}
const STRIPES: Record<TopCraft['stripes'], number> = {none: 0, vestband: 1, geo: 2, sleeve2: 3, side: 4, breton: 5, tipping: 6}
const LAYER: Record<TopCraft['layer'], number> = {none: 0, vest: 1, shirt: 2}
const MOTIF: Record<TopCraft['motif'], number> = {none: 0, cloud: 1, emblem: 2, karst: 3, cable: 4, badge: 5, graphic: 6, patch: 7}
const FRONT: Record<BottomCraft['front'], number> = {none: 0, fly: 1, crease: 2, pleats: 3, drawcord: 4, sash: 5}
const BOTTOM_POCKET: Record<BottomCraft['pocket'], number> = {none: 0, slant: 1, cargo: 2, zip: 3, jeans: 4, welt: 5, slantzip: 6, cargoFront: 7}
const KNEE: Record<BottomCraft['knee'], number> = {none: 0, darts: 1, armor: 2, panel: 3, fade: 4, accordion: 5}
const HEM: Record<BottomCraft['hem'], number> = {plain: 0, rib: 1, zipvent: 2, turnup: 3, elastic: 4, deep: 5, selvedge: 6, fray: 7, split: 8}
const SIDE: Record<BottomCraft['side'], number> = {none: 0, piping: 1, reflect: 2, stripe2: 3, pipingReflect: 4}
const BLOCK: Record<BottomCraft['block'], number> = {none: 0, lowerleg: 1, seat: 2}

/** '#rrggbb' or '~k' (= base x k in the linear working space). */
function craftTone(out: T.Color, spec: string, base: T.Color) {
  if (spec.startsWith('~')) out.copy(base).multiplyScalar(Number(spec.slice(1)))
  else out.set(spec)
}

/** Feeds a top's construction to the v7 cloth shader; `undefined` (volunteer / cover / officer) turns it off. */
export function setTopCraftUniforms(u: CreatorClothUniforms, craft: TopCraft | undefined, base: T.Color) {
  if (!craft) {
    u.gTopF.value.set(0, 0, 0, 0)
    syncCraftProgram(u)
    return
  }
  const [id, scale, amp] = FABRIC[craft.fabric]
  u.gTopF.value.set(craft.pile && craft.fabric === 'fleece' ? PILE_FLEECE : id, scale, amp * (craft.weave ?? 1), 0)
  u.gTopA.value.set(NECK[craft.neck], PLACKET[craft.placket], TOP_POCKET[craft.pocket], SHOULDER[craft.shoulder])
  u.gTopB.value.set(CUFF[craft.cuff], STRIPES[craft.stripes], LAYER[craft.layer], MOTIF[craft.motif])
  craftTone(u.gTopStitch.value, craft.stitch, base)
  craftTone(u.gTopDetail.value, craft.detail, base)
  craftTone(u.gTopGlint.value, craft.glint, base)
  craftTone(u.gTopPanel.value, craft.panel, base)
  syncCraftProgram(u)
}

/** Bottom counterpart of `setTopCraftUniforms` (the leg silhouette itself is `legCutScale` in outfits.ts). */
export function setBottomCraftUniforms(u: CreatorClothUniforms, craft: BottomCraft | undefined, base: T.Color) {
  if (!craft) {
    u.gBotF.value.set(0, 0, 0, 0)
    syncCraftProgram(u)
    return
  }
  const [id, scale, amp] = FABRIC[craft.fabric]
  u.gBotF.value.set(id, scale, amp * (craft.weave ?? 1), craft.volume?.knee ?? 0)
  u.gBotA.value.set(FRONT[craft.front], BOTTOM_POCKET[craft.pocket], KNEE[craft.knee], HEM[craft.hem])
  u.gBotB.value.set(SIDE[craft.side], BLOCK[craft.block], craft.drape, craft.volume?.crotch ?? 0)
  craftTone(u.gBotStitch.value, craft.stitch, base)
  craftTone(u.gBotDetail.value, craft.detail, base)
  craftTone(u.gBotGlint.value, craft.glint, base)
  craftTone(u.gBotPanel.value, craft.panel, base)
  syncCraftProgram(u)
}

/*
 * IDOK-846: the six construction vectors pick which fabric / collar / pocket / hem branches run. As uniforms they kept
 * every branch alive, and on Windows (ANGLE -> D3D11 fxc) one cloth program took 15-28 s to compile, 8 variants on the
 * way into the game: the browser froze. They are now compile-time constants of each program (fxc drops the dead
 * branches: ~1 s), so the program cache key carries them and a changed garment asks for a new program.
 */
const CRAFT_KEYS = ['gTopF', 'gTopA', 'gTopB', 'gBotF', 'gBotA', 'gBotB'] as const
const CRAFT_UNIFORMS = 'uniform vec4 gTopF, gTopA, gTopB, gBotF, gBotA, gBotB;'
const craftOwners = new WeakMap<CreatorClothUniforms, {material: T.Material; compiled: string}>()
const glslFloat = (value: number) => (Number.isFinite(value) ? value : 0).toFixed(4)
/** Rounded so float noise never splits a program; 4 decimals is far below anything the shader can show. */
export function craftSignature(u: CreatorClothUniforms) {
  return CRAFT_KEYS.map(key => u[key].value.toArray().map(glslFloat).join(',')).join(';')
}
function craftConstants(u: CreatorClothUniforms) {
  return CRAFT_KEYS.map(key => `const vec4 ${key} = vec4(${u[key].value.toArray().map(glslFloat).join(', ')});`).join('\n')
}
/** Recompile only when the garment construction really changed (colours stay uniforms and update for free). */
function syncCraftProgram(u: CreatorClothUniforms) {
  const owner = craftOwners.get(u)
  if (!owner || owner.compiled === craftSignature(u)) return
  owner.compiled = craftSignature(u)
  owner.material.needsUpdate = true
}

/*
 * v7 GLSL. Everything is evaluated on the rest pose (`rest` = bind position; front z>0, anatomical left +x,
 * T-pose arms along x with the axis at y 1.44 / z -0.059, leg axes at x ±0.092 / z -0.014, trouser hem 0.106).
 * Lengths are metres, so `gwAA` (rest-space pixel footprint) antialiases every line and fades sub-pixel weave.
 */
const GW_HELPERS = `
uniform vec4 gTopF, gTopA, gTopB, gBotF, gBotA, gBotB;
uniform vec3 gTopStitch, gTopDetail, gTopGlint, gTopPanel, gBotStitch, gBotDetail, gBotGlint, gBotPanel;
float gwAtan(float y, float x) { return (abs(x) + abs(y) < 1e-7) ? 0.0 : atan(y, x); }
float gwHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float gwNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(gwHash(i), gwHash(i + vec2(1.0, 0.0)), u.x), mix(gwHash(i + vec2(0.0, 1.0)), gwHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float gwTri(float t) { return 1.0 - 4.0 * abs(fract(t) - 0.5); }
float gwSee(float period, float aa) { return 1.0 - smoothstep(0.22 * period, 0.55 * period, aa); }
float gwLine(float d, float w, float aa) { float h = max(w, 0.5 * aa); return (1.0 - smoothstep(h - 0.5 * aa, h + 0.5 * aa, abs(d))) * (w / h); }
float gwIn(float sdf, float aa) { return 1.0 - smoothstep(-0.5 * aa, 0.5 * aa, sdf); }
float gwDash(float s, float period, float aa) {
  float on = 1.0 - smoothstep(0.3 * period - 0.5 * aa, 0.3 * period + 0.5 * aa, abs(fract(s / period) - 0.5) * period);
  return mix(on, 0.6, smoothstep(0.2 * period, 0.5 * period, aa));
}
float gwBox(vec2 p, vec2 c, vec2 h, float r) { vec2 q = abs(p - c) - h + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
float gwSeg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a; vec2 ba = b - a; float t = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * t); }
// Signed distance to the line a->b (negative on its left); max of the three edges of a CCW triangle is < 0 inside.
float gwEdge(vec2 p, vec2 a, vec2 b) { vec2 e = b - a; return ((p.x - a.x) * e.y - (p.y - a.y) * e.x) / length(e); }
vec3 gwWeave(vec3 c, float m, float amp) { float hi = clamp(m * amp, 0.0, 1.0); float lo = clamp(-m * amp, 0.0, 1.0); return mix(c, c * 1.55 + 0.010, hi) * (1.0 - 0.45 * lo); }
vec3 gwSeam(vec3 c, float d, float aa) { float g = gwLine(d, 0.0009, aa); float lip = gwLine(d - 0.0024, 0.0011, aa); return c * (1.0 - 0.45 * g) * (1.0 + 0.12 * lip) + 0.006 * lip; }
vec3 gwStitch(vec3 c, float d, float s, vec3 thread, float aa) { return mix(c, thread, 0.9 * gwLine(d, 0.0008, aa) * gwDash(s, 0.0062, aa)); }
vec3 gwTeeth(vec3 c, float d, float along, vec3 tape, vec3 metal, float aa) {
  c = mix(c, tape, gwIn(abs(d) - 0.0042, aa));
  float vis = gwSee(0.0042, aa);
  float tooth = smoothstep(-0.35, 0.35, gwTri(along * 240.0)) * vis + 0.5 * (1.0 - vis);
  return mix(c, metal * (0.7 + 0.3 * tooth), gwIn(abs(d) - 0.0019, aa) * (0.55 + 0.45 * tooth));
}
float gwFabric(int id, float scl, vec2 p, float aa) {
  float m = 0.0;
  if (id == 1) { // jersey: knit wales + heather
    m = 0.6 * gwTri(p.x * 230.0) * gwSee(0.0043, aa) + 0.8 * (gwNoise(p * vec2(170.0, 260.0)) - 0.5) * gwSee(0.006, aa);
  } else if (id == 2) { // fleece: brushed melange
    m = 1.1 * (gwNoise(p * 85.0) - 0.5) + 0.9 * (gwNoise(p * 310.0 + 7.0) - 0.5) * gwSee(0.0032, aa);
  } else if (id == 3) { // linen: slub streaks both ways over an open plain weave
    float sl = gwNoise(vec2(p.x * 26.0, p.y * 470.0)) + gwNoise(vec2(p.x * 470.0, p.y * 26.0 + 3.0)) - 1.0;
    m = 1.5 * sl * gwSee(0.0042, aa) + 0.35 * gwTri(p.x * 340.0) * gwTri(p.y * 340.0) * gwSee(0.003, aa);
  } else if (id == 4) { // twill: 45 degree ribs
    m = 0.85 * gwTri((p.x + p.y) * 250.0) * gwSee(0.004, aa) + 0.5 * (gwNoise(p * 140.0) - 0.5);
  } else if (id == 5) { // denim: right-hand twill + vertical slub yarn
    m = 0.6 * gwTri((p.y - p.x) * 290.0) * gwSee(0.0035, aa) + 1.4 * (gwNoise(vec2(p.x * 260.0, p.y * 16.0)) - 0.5) * gwSee(0.0038, aa) + 0.5 * (gwNoise(p * 40.0) - 0.5);
  } else if (id == 6) { // rib knit / corduroy wales (scl widens the wale)
    if (scl > 1.5) { // IDOK-674 R4a corduroy: rounded pile wales over a soft matte nap (no hard rib ridges)
      float w = 0.5 + 0.5 * cos(p.x * 6.2831853 * 160.0 / scl);
      m = 0.6 * (w * w - 0.4) * gwSee(0.00625 * scl, aa) + 0.4 * (gwNoise(p * vec2(140.0, 520.0)) - 0.5) * gwSee(0.004, aa)
        + 0.25 * (gwNoise(p * 30.0) - 0.5);
    } else
    m = 0.9 * gwTri(p.x * 160.0 / scl) * gwSee(0.00625 * scl, aa) + 0.3 * (gwNoise(p * vec2(90.0, 400.0)) - 0.5);
  } else if (id == 15) { // IDOK-674 R4a polar fleece: a fine pebbled pile grain over a brushed melange
    vec2 g = fract(p * vec2(520.0, 470.0) + vec2(0.37 * floor(p.y * 470.0), 0.0)) - 0.5;
    m = 0.9 * (0.18 - dot(g, g)) * gwSee(0.0026, aa) + 0.7 * (gwNoise(p * 210.0 + 3.0) - 0.5) * gwSee(0.004, aa)
      + 0.6 * (gwNoise(p * 70.0) - 0.5);
  } else if (id == 7) { // ripstop: reinforcement grid
    vec2 g = (0.5 - abs(fract(p * 170.0) - 0.5)) / 170.0;
    m = 0.9 * max(gwLine(g.x, 0.00045, aa), gwLine(g.y, 0.00045, aa)) * gwSee(0.0059, aa) - 0.2 + 0.5 * (gwNoise(p * 300.0) - 0.5) * gwSee(0.0033, aa);
  } else if (id == 8) { // ballistic nylon: coarse basket
    m = 0.75 * gwTri(p.x * 190.0) * gwTri(p.y * 190.0) * gwSee(0.0053, aa) + 0.6 * (gwNoise(p * 120.0) - 0.5);
  } else if (id == 9) { // suiting: fine herringbone
    float col = mod(floor(p.x * 55.0), 2.0) * 2.0 - 1.0;
    m = 0.7 * gwTri((p.y + col * p.x) * 280.0) * gwSee(0.0036, aa) + 0.3 * (gwNoise(p * 200.0) - 0.5);
  } else if (id == 10) { // crepe: pebble
    m = 1.2 * (gwNoise(p * 420.0) - 0.5) * gwSee(0.0024, aa) + 0.6 * (gwNoise(p * 130.0) - 0.5);
  } else if (id == 11) { // softshell: smooth face, faint melange
    m = 0.8 * (gwNoise(p * 60.0) - 0.5) + 0.6 * (gwNoise(p * 350.0) - 0.5) * gwSee(0.0029, aa);
  } else if (id == 12) { // canvas: coarse plain weave + slubby warp
    m = 0.7 * gwTri(p.x * 210.0) * gwTri(p.y * 210.0) * gwSee(0.0048, aa) + 0.55 * (gwNoise(p * vec2(60.0, 140.0)) - 0.5)
      + 0.4 * (gwNoise(vec2(p.x * 300.0, p.y * 20.0)) - 0.5) * gwSee(0.0034, aa);
  } else if (id == 13) { // check: fine twill ground (the tartan bands are filled in stage A)
    m = 0.6 * gwTri((p.x + p.y) * 260.0) * gwSee(0.0038, aa) + 0.35 * (gwNoise(p * 160.0) - 0.5);
  } else if (id == 14) { // pique: honeycomb knit cells
    vec2 g = fract(p * vec2(300.0, 260.0)) - 0.5;
    m = 1.6 * (0.25 - dot(g, g)) * gwSee(0.0036, aa) + 0.3 * (gwNoise(p * 120.0) - 0.5);
  }
  return m;
}
`

/** Shared rest-pose frames + stage A (panel fills) — runs before the legacy starter patterns so they stay on top. */
const GW_FILLS = `
        float gwAA = max(length(fwidth(rest)), 1e-4);
        bool gwFr = rest.z > 0.0;
        bool gwArm = x > 0.19;
        float gwTh = gwAtan(rest.z + 0.059, rest.y - 1.44);
        float gwTu = gwAtan(x / 0.17, (rest.z + 0.01) / 0.10) * 0.135;
        float gwLegDx = x - 0.092;
        float gwLegDz = rest.z + 0.014;
        float gwPhi = 1.5707963 - gwAtan(gwLegDz, gwLegDx);
        float gwLegR = clamp(length(vec2(gwLegDx, gwLegDz)), 0.035, 0.12);
        vec2 gwP = zone == 2.0 ? vec2(gwPhi * gwLegR, rest.y) : (gwArm ? vec2(gwTh * 0.046, x) : vec2(gwTu, rest.y));
        vec3 gwBase = diffuseColor.rgb;
        float gwInner = 0.0;
        float gwRib = 0.0;
        float gwSkinV = 0.0;
        if (zone == 1.0 && gTopF.x > 0.5) {
          vec3 c = diffuseColor.rgb;
          float y = rest.y;
          int nk = int(gTopA.x + 0.5); int sh = int(gTopA.w + 0.5);
          int cf = int(gTopB.x + 0.5); int ly = int(gTopB.z + 0.5); int fb = int(gTopF.x + 0.5);
          float cuffEnd = sleeve < 0.7 ? sleeve : 0.725;
          if (sh == 4 && (gwArm || y > 1.355 + (0.19 - x) * 1.095)) c = gTopPanel;
          if (sh == 3) {
            float yoke = gwArm ? max((abs(gwTh) - 1.9) * 0.046, x - 0.31 - 0.02 * cos(gwTh)) : (1.33 + 0.13 * x) - y;
            c = mix(c, gTopPanel, gwIn(yoke, gwAA));
          }
          if (sh == 5 && gwArm) {
            vec2 ap = vec2(x, gwTh * 0.05);
            float pad = min(gwBox(ap, vec2(0.255, 0.0), vec2(0.055, 0.058), 0.018), gwBox(ap, vec2(0.47, -0.0785), vec2(0.045, 0.036), 0.014));
            c = mix(c, gTopPanel, gwIn(pad, gwAA));
          }
          if (sh == 6 && gwArm) c = gTopPanel;
          if (ly == 1) {
            float vee = (y - 1.27 - 2.4 * x) / 2.6;
            if (gwArm || (x > 0.178 && y > 1.33) || (gwFr && vee > 0.0) || (!gwFr && x < 0.09 && y > 1.452)) { c = gTopPanel; gwInner = 1.0; }
          }
          if ((nk == 1 || nk == 9) && !gwArm && x < 0.09 && y > 1.447) { c = gTopPanel; gwRib = 1.0; }
          if (nk == 9 && !gwArm && gwFr) {
            // shirt collar points peeking out under the crew rib
            vec2 cq = vec2(x, y);
            float cp = max(max(gwEdge(cq, vec2(0.006, 1.449), vec2(0.03, 1.401)), gwEdge(cq, vec2(0.03, 1.401), vec2(0.066, 1.449))), gwEdge(cq, vec2(0.066, 1.449), vec2(0.006, 1.449)));
            c = mix(c, gTopGlint, gwIn(cp, gwAA));
            if (cp < 0.0) gwInner = 1.0;
          }
          if (nk == 3 && !gwArm && x < 0.092 && y > 1.44) c = gTopPanel;
          if (nk == 4 && !gwArm && x < 0.096 && y > 1.425) c = mix(gwBase, gTopPanel, 0.35);
          if (nk == 6 && !gwArm && x < 0.13 && y > 1.449) c = gwBase * 1.03;
          if (nk == 8 && !gwArm && x < 0.095 && y > 1.43) { c = gwBase; gwRib = 1.0; }
          if ((nk == 2 || nk == 5 || nk == 7) && !gwArm) {
            float lap = (y - (nk == 5 ? 1.405 : 1.44) - (nk == 5 ? 1.45 : 1.0) * x) / (nk == 5 ? 1.761 : 1.414);
            vec3 col = nk == 7 ? gTopPanel : gwBase * 1.03;
            if (gwFr && lap > -0.0255 && x < 0.115) { c = col; if (nk == 7) gwRib = 1.0; }
            if (!gwFr && x < 0.1 && y > 1.43) { c = nk == 7 ? gTopPanel : gwBase * 0.94; if (nk == 7) gwRib = 1.0; }
            if (nk == 5 && gwFr) gwSkinV = gwIn(-lap, gwAA);
          }
          if (gwArm && cf == 1 && x > cuffEnd - 0.032) { c = sh == 6 ? gwBase : gTopPanel; gwRib = 1.0; }
          if (!gwArm && cf == 1 && (fb == 2 || fb == 6 || fb == 11) && y < 0.972) { c = sh == 6 ? gwBase : gTopPanel; gwRib = 1.0; }
          if (ly == 2) {
            // shirt tail and cuffs under a knit
            if ((!gwArm && y < 0.946) || (gwArm && x > cuffEnd - 0.01)) { c = gTopGlint; gwInner = 1.0; gwRib = 0.0; }
          }
          if (gwArm && cf == 2 && x > cuffEnd - 0.024) c *= 0.88;
          if (gwArm && cf == 3 && x > cuffEnd - 0.009) c = gTopDetail;
          diffuseColor.rgb = c;
        }
        if (zone == 2.0 && gBotF.x > 0.5) {
          vec3 c = diffuseColor.rgb;
          float y = rest.y;
          int kn = int(gBotA.z + 0.5); int hm = int(gBotA.w + 0.5); int bk = int(gBotB.y + 0.5);
          float hy = y - (shortHem > 0.0 ? shortHem : 0.106);
          if (bk == 1) c = mix(c, gBotPanel, gwIn(y - 0.335 - 0.025 * sin(gwPhi), gwAA));
          if (bk == 2) c = mix(c, gBotPanel, gwIn(gwBox(vec2((gwPhi - 3.1415927) * 0.065, y), vec2(0.0, 0.85), vec2(0.07, 0.085), 0.025), gwAA));
          if (kn == 3) c = mix(c, gBotPanel, gwIn(max(max(y - 0.60 + 0.02 * gwPhi * gwPhi, 0.44 + 0.015 * gwPhi * gwPhi - y), (abs(gwPhi) - 1.35) * 0.06), gwAA));
          if (kn == 2) c = mix(c, gBotPanel, gwIn(gwBox(vec2(gwPhi * 0.06, y), vec2(0.0, 0.515), vec2(0.036, 0.066), 0.016), gwAA));
          if (int(gBotF.x + 0.5) == 13) {
            // tartan: 8 repeats round the leg (periodic in phi, so the inseam wrap stays continuous)
            vec2 tq = vec2(gwPhi * 1.2732395, y / 0.06);
            vec2 tf = abs(fract(tq) - 0.5) * 0.06;
            float bx = gwIn(tf.x - 0.011, gwAA); float by = gwIn(tf.y - 0.011, gwAA);
            float tAvg = smoothstep(0.006, 0.02, gwAA);
            c = mix(c, gBotPanel, mix(0.5 * max(bx, by) + 0.3 * bx * by, 0.24, tAvg));
            vec2 tl = abs(fract(tq + 0.5) - 0.5) * 0.06;
            c = mix(c, gBotDetail, 0.8 * max(gwLine(tl.x, 0.0008, gwAA), gwLine(tl.y, 0.0008, gwAA)) * gwSee(0.004, gwAA));
          }
          if (hm == 1 && hy < 0.03) { c = gBotPanel; gwRib = 1.0; }
          if (hm == 3 || hm == 6) {
            // IDOK-674 R4a: a check trouser's turn-up is the same cloth seen from the reverse — a deep shade of its
            // own ground (the tartan barely shows through), not the contrast panel colour.
            vec3 cuffC = int(gBotF.x + 0.5) == 13 ? mix(c, gwBase * 0.62, 0.85) : gBotPanel;
            c = mix(c, cuffC, gwIn(hy - (hm == 6 ? 0.042 : 0.036), gwAA));
          }
          if (hm == 4) c = mix(c, c * 0.86, gwIn(hy - 0.022, gwAA));
          diffuseColor.rgb = c;
        }`

/** Stage B: weave, seams, topstitching, closures, pockets, stripes and motifs (after the legacy patterns). */
const GW_DETAILS = `
        if (zone == 1.0 && gTopF.x > 0.5) {
          vec3 c = diffuseColor.rgb;
          float y = rest.y; float rx = rest.x; float aa = gwAA;
          int nk = int(gTopA.x + 0.5); int pl = int(gTopA.y + 0.5); int pk = int(gTopA.z + 0.5); int sh = int(gTopA.w + 0.5);
          int cf = int(gTopB.x + 0.5); int st = int(gTopB.y + 0.5); int ly = int(gTopB.z + 0.5); int mo = int(gTopB.w + 0.5);
          int fb = int(gTopF.x + 0.5);
          int pat0 = int(pattern + 0.5);
          float cuffEnd = sleeve < 0.7 ? sleeve : 0.725;
          float cuffW = cf == 1 ? 0.032 : (cf == 2 ? 0.024 : 0.009);
          bool openIn = (pat0 == 1 || pat0 == 2) && gwFr && x < 0.05 && y < 1.4;
          bool torso = !gwArm;
          bool outer = gwInner < 0.5 && !openIn;
          vec3 th = gTopStitch;
          bool plainKnit = gwInner > 0.5 || openIn;
          int fab = plainKnit ? 1 : (gwRib > 0.5 ? 6 : fb);
          c = gwWeave(c, gwFabric(fab, (plainKnit || gwRib > 0.5) ? 1.0 : gTopF.y, gwP, aa), plainKnit ? 0.16 : (gwRib > 0.5 ? 0.28 : gTopF.z));
          // shoulders
          if ((sh == 0 || sh == 2 || sh == 3 || sh == 5 || sh == 6) && ly != 1 && y > 1.375 && x > 0.17 && x < 0.215) c = gwSeam(c, x - 0.192, aa);
          // full armhole ring: set-in plaid sleeves and contrast sleeves read as a separate cut panel
          if ((pat0 == 2 || sh == 6) && gwArm && x < 0.215) { c = gwSeam(c, x - 0.192, aa); c = gwStitch(c, x - 0.1975, gwTh * 0.046, th, aa); }
          // short sleeves without a cuff get a coverstitch hem
          if (cf == 0 && gwArm && sleeve < 0.7) { c = gwStitch(c, x - cuffEnd + 0.011, gwTh * 0.046, th, aa); c = gwStitch(c, x - cuffEnd + 0.016, gwTh * 0.046, th, aa); }
          if (sh == 1 && gwArm) { c = gwSeam(c, x - 0.25, aa); c = gwStitch(c, x - 0.2565, gwTh * 0.046, th, aa); }
          if (sh == 2 && torso) {
            float yy = y - 1.355 - 0.6 * x * x;
            c = gwSeam(c, yy, aa); c = gwStitch(c, yy - 0.004, gwTu, th, aa); c = gwStitch(c, yy - 0.008, gwTu, th, aa);
          }
          if (sh == 3) {
            float yoke = gwArm ? max((abs(gwTh) - 1.9) * 0.046, x - 0.31 - 0.02 * cos(gwTh)) : (1.33 + 0.13 * x) - y;
            c = gwSeam(c, -yoke, aa); c = gwStitch(c, yoke + 0.0045, x + y + gwTh * 0.046, th, aa);
          }
          if (sh == 4 && torso && y > 1.3) {
            float rg = (y - 1.355 - (0.19 - x) * 1.095) * 0.674;
            c = gwSeam(c, rg, aa); c = gwStitch(c, rg - 0.0045, y, th, aa);
          }
          if (sh == 5 && gwArm) {
            vec2 ap = vec2(x, gwTh * 0.05);
            float pad = min(gwBox(ap, vec2(0.255, 0.0), vec2(0.055, 0.058), 0.018), gwBox(ap, vec2(0.47, -0.0785), vec2(0.045, 0.036), 0.014));
            if (pad < 0.0) c = gwSeam(c, (fract(x * 55.0) - 0.5) / 55.0, aa);
            c = gwSeam(c, -pad, aa);
            c = gwStitch(c, pad + 0.0045, ap.x + ap.y, th, aa);
            c = mix(c, gTopDetail, 0.85 * gwLine(pad + 0.0012, 0.001, aa));
          }
          // vest layer bindings
          if (ly == 1 && torso) {
            float vee = (y - 1.27 - 2.4 * x) / 2.6;
            float hole = max(0.178 - x, 1.33 - y);
            if (gwFr) c = mix(c, gTopDetail, gwIn(abs(vee + 0.0038) - 0.0038, aa));
            c = mix(c, gTopDetail, gwIn(abs(hole - 0.0038) - 0.0038, aa) * step(gwInner, 0.5));
          }
          // collars
          if ((nk == 1 || nk == 9) && torso) c = gwSeam(c, -max(x - 0.09, 1.447 - y), aa);
          if (nk == 9 && torso && gwFr) {
            vec2 cq = vec2(x, y);
            float cp = max(max(gwEdge(cq, vec2(0.006, 1.449), vec2(0.03, 1.401)), gwEdge(cq, vec2(0.03, 1.401), vec2(0.066, 1.449))), gwEdge(cq, vec2(0.066, 1.449), vec2(0.006, 1.449)));
            // IDOK-674 R4a: a crisp pressed edge — a tight cast line hugging the points plus a short soft falloff —
            // and a dark collar-stand line where the wine rib meets the white points.
            float cpOut = step(0.0, cp) * step(y, 1.447);
            c *= 1.0 - (0.52 * gwLine(cp - 0.001, 0.0009, aa) + 0.18 * (1.0 - smoothstep(0.0, 0.0065, cp))) * cpOut;
            c *= 1.0 - 0.46 * gwLine(y - 1.4472, 0.001, aa) * step(cp, 0.0025);
            if (cp < 0.0) {
              c *= 1.0 - 0.13 * smoothstep(-0.0045, 0.0, cp);
              c = gwStitch(c, cp + 0.003, x + y, gTopGlint * 0.86, aa);
            }
          }
          if (nk == 6 && torso && x < 0.13) {
            c = gwSeam(c, 1.449 - y, aa);
            c = gwStitch(c, y - 1.4545, gwTu, th, aa);
          }
          if (nk == 8 && torso && x < 0.1) {
            float vd = max(x - 0.095, 1.43 - y);
            c = gwSeam(c, -vd, aa);
            if (st == 6 && vd < 0.0) {
              c = mix(c, gTopDetail, gwIn(abs(y - 1.437) - 0.0012, aa));
              c = mix(c, gTopDetail, gwIn(abs(y - 1.4435) - 0.0012, aa));
            }
          }
          if (nk == 3 && torso) {
            c = mix(c, gTopDetail, gwIn(abs(max(x - 0.092, 1.44 - y)) - 0.0016, aa));
            if (gwFr && y > 1.44) c = mix(c, gTopDetail, gwIn(x - 0.0022, aa));
          }
          if (nk == 4 && torso) {
            float fc = max(x - 0.096, 1.425 - y);
            c = gwSeam(c, -fc, aa); c = gwStitch(c, fc + 0.0045, gwTu + y, th, aa);
          }
          if ((nk == 2 || nk == 5 || nk == 7) && torso) {
            float lap = (y - (nk == 5 ? 1.405 : 1.44) - (nk == 5 ? 1.45 : 1.0) * x) / (nk == 5 ? 1.761 : 1.414);
            if (gwFr && x < 0.118) {
              // soft cast shadow under the collar fall, then the crisp edge
              float under = -(lap + 0.0262);
              c *= 1.0 - (nk == 5 ? 0.26 : 0.18) * (1.0 - smoothstep(0.0, nk == 5 ? 0.014 : 0.01, under)) * step(0.0, under);
              c *= 1.0 - 0.48 * gwLine(lap + 0.0262, 0.0014, aa);
              c = gwStitch(c, lap + 0.0045, y, th, aa);
              if (nk == 7) c = mix(c, gTopDetail, gwIn(abs(lap + 0.0205) - 0.0013, aa) * step(-0.0255, lap));
            }
            if (!gwFr && x < 0.1) {
              c = gwSeam(c, y - 1.43, aa);
              if (nk == 7) c = mix(c, gTopDetail, gwIn(abs(y - 1.4355) - 0.0013, aa));
            }
          }
          // stripes (under closures and pockets)
          if (st == 1 && torso && gwInner < 0.5) {
            float band = abs(y - 1.065) - 0.013;
            if (y > 1.052) band = min(band, abs(x - 0.14) - 0.013);
            // retro-reflective face: micro glass-bead grain + a soft top-lit gradient on the hem band
            float grad = mix(0.92 + 0.13 * smoothstep(1.052, 1.078, y), 1.0, smoothstep(1.075, 1.09, y));
            c = mix(c, gTopGlint * grad * (0.92 + 0.16 * gwNoise(gwP * 700.0) * gwSee(0.0014, aa)), gwIn(band, aa));
            // binding round the tape, stitched through
            c = mix(c, gTopDetail, gwIn(abs(band + 0.0011) - 0.0011, aa));
            c = gwStitch(c, band + 0.0011, gwTu + y, gTopGlint * 0.75, aa);
            c *= 1.0 - 0.25 * gwLine(band - 0.0007, 0.0007, aa);
          }
          if (st == 2 && torso && x > 0.018 && x < 0.165) {
            float dC = (y - 1.15 - 0.6 * x) / 1.166;
            float ink = 0.78 * (0.9 + 0.1 * gwNoise(gwP * 500.0));
            c = mix(c, gTopDetail * 1.04, ink * gwIn(abs(dC) - 0.0042, aa));
            c = mix(c, gTopGlint, ink * gwIn(abs(dC + 0.021) - 0.0042, aa));
          }
          if (st == 2 && gwArm) {
            float sector = mod(floor((gwTh + 3.1415927) / 0.7853982), 2.0);
            c = mix(c, sector < 0.5 ? gTopDetail : gTopGlint, 0.74 * gwIn(abs(x - 0.34) - 0.0045, aa));
            c = mix(c, sector < 0.5 ? gTopGlint : gTopDetail, 0.74 * gwIn(abs(x - 0.6) - 0.004, aa));
          }
          if (st == 2 && torso) {
            // bonded seam tape over the chest, abdomen and shoulder-yoke seams
            float td = min(min(abs(y - 1.275 - 0.15 * x * x), abs(y - 1.07)), x > 0.05 ? abs(y - 1.39 - 0.25 * x) : 1.0);
            c = mix(c, gTopPanel, 0.85 * gwIn(td - 0.0022, aa));
            c *= 1.0 - 0.22 * gwLine(td - 0.0026, 0.0005, aa);
            c = mix(c, c * 1.12 + 0.006, 0.5 * gwLine(td - 0.0012, 0.0004, aa));
          }
          if (st == 5 && outer && (torso ? (y > 0.975 && y < 1.36) : (x > 0.215 && x < cuffEnd - 0.025))) {
            float sp = (fract(((torso ? y - 0.975 : x - 0.215)) / 0.03) - 0.5) * 0.03;
            c = mix(c, gTopDetail, mix(gwIn(abs(sp) - 0.0045, aa), 0.3, smoothstep(0.006, 0.014, aa)));
          }
          if (st == 5 && torso && gwFr && rx < 0.0) {
            // woven hem label
            float lb = gwBox(vec2(rx, y), vec2(-0.135, 0.968), vec2(0.0075, 0.0045), 0.0008);
            c = mix(c, gTopGlint, gwIn(lb, aa));
            c *= 1.0 - 0.3 * gwLine(lb, 0.0005, aa);
          }
          if (st == 6) {
            // twin tipping stripes on the rib edges
            float t1 = 1.0;
            if (gwArm && cf == 1) t1 = min(abs(x - cuffEnd + 0.012), abs(x - cuffEnd + 0.0195));
            if (torso && cf == 1 && (fb == 2 || fb == 6 || fb == 11)) t1 = min(abs(y - 0.951), abs(y - 0.9585));
            c = mix(c, gTopDetail, gwIn(t1 - 0.0013, aa));
          }
          if (st == 3 && gwArm && x < cuffEnd - cuffW) c = mix(c, gTopDetail, gwIn(abs(abs(gwTh * 0.046) - 0.0075) - 0.0028, aa));
          if (st == 4 && torso && y < 1.37) {
            float sd = abs(gwTu - 0.212);
            c = mix(c, gTopDetail, gwIn(sd - 0.009, aa));
            c = mix(c, gTopPanel, gwIn(sd - 0.0022, aa));
          }
          // closures
          if (torso && gwFr && outer) {
            if (pl == 1) {
              float yTop = nk == 5 ? 1.385 : 1.43;
              // raised placket: lit face, shaded fold edge
              if (y < yTop + 0.01) {
                c = mix(c, c * 1.05 + 0.004, gwIn(x - 0.0155, aa));
                c *= 1.0 - 0.24 * gwLine(x - 0.0178, 0.0009, aa);
                c = gwStitch(c, x - 0.0165, y, th, aa);
              }
              c *= 1.0 - 0.52 * gwLine(rx - 0.0045, 0.0007, aa);
              float k = clamp(floor((y - 0.958) / 0.072 + 0.5), 0.0, floor((yTop - 0.958) / 0.072));
              vec2 bq = vec2(rx, y - 0.958 - k * 0.072);
              float bd = length(bq) - 0.0052;
              c *= 1.0 - 0.3 * (1.0 - smoothstep(0.0, 0.0022, bd)) * step(0.0, bd) * step(bq.y, 0.0);
              c = mix(c, gTopDetail, gwIn(bd, aa));
              c *= 1.0 - 0.45 * gwLine(bd, 0.0007, aa);
              c = mix(c, gTopGlint, 0.7 * gwIn(length(bq - vec2(-0.0016, 0.0017)) - 0.0014, aa));
              c *= 1.0 - 0.35 * gwIn(min(length(bq - vec2(0.0013, 0.0)), length(bq + vec2(0.0013, 0.0))) - 0.0006, aa);
            }
            if (pl == 2) {
              float zTop = ly == 1 ? 1.262 : (nk == 4 ? 1.49 : 1.445);
              if (y < zTop) {
                c = gwTeeth(c, x, y, gTopDetail, gTopGlint, aa);
                if (cf == 2) { c = mix(c, c * 1.35 + 0.012, 0.65 * gwIn(abs(x - 0.0095) - 0.0028, aa)); c = gwStitch(c, x - 0.016, y, th, aa); }
              }
              float pull = gwBox(vec2(rx, y), vec2(0.0, zTop - 0.012), vec2(0.0034, 0.0095), 0.0015);
              c = mix(c, gTopGlint, gwIn(pull, aa));
              c *= 1.0 - 0.35 * gwLine(pull, 0.0006, aa);
            }
            if (pl == 3) {
              c = mix(c, gTopDetail, gwIn(x - 0.0023, aa) * step(y, 1.44));
              float k = clamp(floor((y - 1.02) / 0.082 + 0.5), 0.0, 4.0);
              float yk = 1.02 + k * 0.082;
              float br = length(vec2(x, y - yk));
              float ball = br - 0.0068;
              float knot = min(min(length(vec2(max(x - 0.03, 0.0), y - yk)) - 0.0028, ball), abs(length(vec2(x - 0.0335, y - yk)) - 0.0042) - 0.0014);
              c *= 1.0 - 0.5 * gwLine(knot - 0.0011, 0.0011, aa);
              c = mix(c, gTopGlint, gwIn(knot, aa));
              // round, corded knot: radial falloff, braided twist and a soft highlight
              float rim = smoothstep(0.0015, 0.0068, br) * step(ball, 0.0);
              c *= 1.0 - 0.34 * rim;
              c *= 1.0 - 0.16 * gwLine(sin(gwAtan(y - yk, x) * 3.0 + br * 900.0) * 0.003, 0.0005, aa) * step(ball, 0.0);
              c = mix(c, gTopGlint * 1.3 + 0.03, 0.62 * gwIn(length(vec2(x - 0.0019, y - yk - 0.0024)) - 0.0021, aa));
              if (nk == 3) c = mix(c, gTopGlint, gwIn(min(length(vec2(max(x - 0.018, 0.0), y - 1.462)) - 0.0022, length(vec2(x, y - 1.462)) - 0.0045), aa));
            }
            if (pl == 4 && y > 0.975 && y < 1.39) {
              float k = clamp(floor((y - 1.0) / 0.075 + 0.5), 0.0, 5.0);
              float bd = length(vec2(x - 0.056, y - 1.0 - k * 0.075)) - 0.005;
              c = mix(c, gTopGlint, gwIn(bd, aa));
              c *= 1.0 - 0.3 * gwLine(bd, 0.0007, aa);
            }
            if (pl == 5) {
              // snap placket: twin needle edge, ring snaps with a dished centre
              float yTop = nk == 8 ? 1.42 : 1.43;
              c *= 1.0 - 0.5 * gwLine(rx - 0.0045, 0.0007, aa);
              if (y < yTop + 0.01) { c = gwStitch(c, x - 0.017, y, th, aa); c *= 1.0 - 0.2 * gwLine(x - 0.0195, 0.0008, aa); }
              float k = clamp(floor((y - 0.985) / 0.07 + 0.5), 0.0, floor((yTop - 0.985) / 0.07));
              vec2 sq = vec2(rx - 0.0045, y - 0.985 - k * 0.07);
              float sr = length(sq);
              c = mix(c, gTopGlint * (1.08 - 0.3 * smoothstep(0.0018, 0.0048, sr)), gwIn(sr - 0.0052, aa));
              c *= 1.0 - 0.45 * gwLine(sr - 0.0052, 0.0006, aa) - 0.3 * gwLine(sr - 0.0021, 0.0005, aa);
              c = mix(c, gTopGlint * 1.35 + 0.03, 0.55 * gwIn(length(sq - vec2(-0.0017, 0.0018)) - 0.0012, aa));
            }
            if (pl == 6) {
              float zTop = nk == 4 ? 1.49 : 1.445;
              float zBot = 1.25;
              if (y < zTop && y > zBot) {
                c *= 1.0 - 0.3 * gwLine(x - 0.0062, 0.0012, aa);
                c = gwTeeth(c, x, y, gTopDetail, gTopGlint, aa);
              }
              c = gwStitch(c, gwBox(vec2(x, y), vec2(0.0, 0.5 * (zTop + zBot)), vec2(0.0115, 0.5 * (zTop - zBot)), 0.0015), x + y, th, aa);
              c = mix(c, th, gwIn(gwBox(vec2(x, y), vec2(0.0, zBot - 0.002), vec2(0.0075, 0.0011), 0.0005), aa));
              float pull = gwBox(vec2(rx - 0.0015, y), vec2(0.0, zTop - 0.016), vec2(0.0034, 0.011), 0.0016);
              c = mix(c, gTopGlint * 0.95, gwIn(pull, aa));
              c *= 1.0 - 0.35 * gwLine(pull, 0.0006, aa);
              c = mix(c, gTopGlint * 1.3 + 0.03, 0.5 * gwIn(gwBox(vec2(rx - 0.0005, y), vec2(0.0, zTop - 0.012), vec2(0.0008, 0.005), 0.0006), aa));
            }
            if (pl == 7) {
              // henley/polo placket with three buttons
              float pd = gwBox(vec2(rx, y), vec2(0.0, 1.368), vec2(0.0115, 0.04), 0.002);
              c = gwSeam(c, pd, aa);
              c = gwStitch(c, pd + 0.0028, x + y, th, aa);
              if (pd < 0.0) c *= 1.0 - 0.4 * gwLine(rx + 0.002, 0.0006, aa);
              for (int i = 0; i < 3; i++) {
                vec2 bq = vec2(rx + 0.002, y - 1.344 - float(i) * 0.024);
                float bd = length(bq) - 0.0042;
                c = mix(c, gTopGlint, gwIn(bd, aa));
                c *= 1.0 - 0.35 * gwLine(bd, 0.0006, aa);
                c *= 1.0 - 0.3 * gwIn(min(length(bq - vec2(0.0011, 0.0)), length(bq + vec2(0.0011, 0.0))) - 0.0005, aa);
              }
              c = mix(c, th, gwIn(gwBox(vec2(rx, y), vec2(0.0, 1.327), vec2(0.0115, 0.0012), 0.0005), aa));
            }
            if (pl == 8) {
              // 大襟 cross-over: bound edge from the collar to the wearer's right underarm, three frog knots
              vec2 p = vec2(rx, y);
              vec2 a = vec2(0.004, 1.44); vec2 b = vec2(-0.07, 1.372); vec2 e = vec2(-0.152, 1.318);
              float cd = min(gwSeg(p, a, b), gwSeg(p, b, e));
              // IDOK-674 R4a: the flap is a second layer — a soft overlap shadow on the exposed under-layer side
              // (gwEdge > 0), a crisp dark edge on the binding and a lighter piping cord down its centre.
              float ovSide = gwSeg(p, a, b) < gwSeg(p, b, e) ? gwEdge(p, a, b) : gwEdge(p, b, e);
              c *= 1.0 - 0.3 * (1.0 - smoothstep(0.0036, 0.011, cd)) * step(0.0, ovSide) * step(y, 1.441);
              c *= 1.0 - 0.3 * gwLine(cd - 0.0052, 0.0011, aa);
              c = mix(c, gTopDetail, gwIn(cd - 0.0034, aa));
              c *= 1.0 - 0.5 * gwLine(cd - 0.0034, 0.0006, aa);
              c = mix(c, gTopDetail * 1.45 + 0.02, 0.45 * gwLine(cd, 0.0007, aa));
              c = gwStitch(c, cd - 0.0024, p.x + p.y, gTopGlint * 0.8, aa);
              for (int i = 0; i < 3; i++) {
                vec2 kp = i == 0 ? vec2(0.0, 1.425) : (i == 1 ? vec2(-0.068, 1.373) : vec2(-0.14, 1.326));
                vec2 kq = p - kp;
                float kb = length(kq) - 0.0048;
                float kl = gwSeg(p, kp - vec2(0.011, 0.012), kp + vec2(0.011, 0.012)) - 0.0018;
                c *= 1.0 - 0.4 * gwLine(min(kb, kl) - 0.0009, 0.0009, aa);
                c = mix(c, gTopGlint * 0.92, gwIn(min(kb, kl), aa));
                c *= 1.0 - 0.28 * smoothstep(0.001, 0.0048, length(kq)) * step(kb, 0.0);
                c = mix(c, gTopGlint * 1.3 + 0.03, 0.55 * gwIn(length(kq - vec2(-0.0013, 0.0016)) - 0.0014, aa));
              }
            }
            // pockets
            if (pk == 1 && rx > 0.0) {
              float pd = gwBox(vec2(rx, y), vec2(0.078, 1.285), vec2(0.027, 0.031), 0.004);
              c = gwSeam(c, pd, aa);
              c = gwStitch(c, pd + 0.0035, rx + y, th, aa);
              if (pd < 0.0) c = gwStitch(c, y - 1.3085, rx, th, aa);
            }
            if (pk == 6) {
              // utility: lower bellows bags with a self flap, shadowed gusset and a brass snap
              float pd = gwBox(vec2(x, y), vec2(0.094, 1.05), vec2(0.034, 0.042), 0.004);
              float fd = gwBox(vec2(x, y), vec2(0.094, 1.086), vec2(0.037, 0.012), 0.004);
              c = gwSeam(c, pd, aa);
              c = gwStitch(c, pd + 0.0035, x + y, th, aa);
              c *= 1.0 - 0.22 * gwLine(pd + 0.0078, 0.0009, aa);
              c *= 1.0 - 0.3 * (1.0 - smoothstep(0.0, 0.008, 1.074 - y)) * step(y, 1.074) * gwIn(abs(x - 0.094) - 0.034, aa);
              c = mix(c, c * 0.92, gwIn(fd, aa));
              c *= 1.0 - 0.45 * gwLine(fd - 0.0012, 0.0011, aa);
              c = gwStitch(c, fd + 0.003, x + y, th, aa);
              float sn = length(vec2(x - 0.094, y - 1.08)) - 0.0038;
              c = mix(c, gTopGlint, gwIn(sn, aa));
              c *= 1.0 - 0.3 * gwLine(sn, 0.0006, aa);
            }
            if (pk == 7) {
              // slanted welt hand pockets
              vec2 wa = vec2(0.082, 1.0); vec2 wb = vec2(0.112, 1.088);
              float wd = gwSeg(vec2(x, y), wa, wb);
              c = mix(c, c * 1.06 + 0.004, gwIn(wd - 0.0042, aa));
              c *= 1.0 - 0.45 * gwLine(wd - 0.0042, 0.0008, aa);
              c *= 1.0 - 0.5 * gwLine(gwEdge(vec2(x, y), wa, wb) + 0.0042, 0.0007, aa) * step(wd, 0.006);
              c = mix(c, th, gwIn(min(gwSeg(vec2(x, y), wa - vec2(0.004, 0.0), wa + vec2(0.004, 0.0)), gwSeg(vec2(x, y), wb - vec2(0.004, 0.0), wb + vec2(0.004, 0.0))) - 0.001, aa));
            }
            if (pk == 2 || pk == 6) {
              float pd = gwBox(vec2(x, y), vec2(0.096, 1.252), vec2(0.026, 0.03), 0.003);
              float fd = gwBox(vec2(x, y), vec2(0.096, 1.287), vec2(0.029, 0.011), 0.003);
              c = gwSeam(c, pd, aa);
              c = gwStitch(c, pd + 0.0032, x + y, th, aa);
              c = mix(c, c * 0.9, gwIn(fd, aa));
              c *= 1.0 - 0.4 * gwLine(fd - 0.0016, 0.0012, aa) * step(y, 1.278);
              c = gwStitch(c, fd + 0.0032, x + y, th, aa);
              float sn = length(vec2(x - 0.096, y - 1.281)) - 0.0038;
              c = mix(c, gTopGlint, gwIn(sn, aa));
              c *= 1.0 - 0.3 * gwLine(sn, 0.0006, aa);
            }
            if (pk == 3 && rx > 0.0) {
              vec2 za = vec2(0.04, 1.235); vec2 zb = vec2(0.118, 1.33);
              float zd = gwSeg(vec2(rx, y), za, zb);
              c *= 1.0 - 0.3 * gwLine(zd - 0.0062, 0.0012, aa);
              c = gwTeeth(c, zd, dot(vec2(rx, y) - za, normalize(zb - za)), gTopDetail, gTopGlint, aa);
              c = mix(c, gTopGlint, gwIn(gwBox(vec2(rx, y), zb - vec2(0.004, 0.006), vec2(0.0035, 0.0035), 0.0012), aa));
            }
            if (pk == 4) {
              float xe = 0.106 - 0.2 * max(y - 1.03, 0.0);
              float kd = max(max(0.985 - y, y - 1.12), x - xe);
              c = gwSeam(c, kd, aa);
              c = gwStitch(c, kd + 0.004, x + y, th, aa);
              if (y > 1.03 && y < 1.12) c *= 1.0 - 0.38 * (1.0 - smoothstep(0.0, 0.009, xe - x)) * step(x, xe);
            }
            if (pk == 5) {
              float pd = gwBox(vec2(x, y), vec2(0.085, 1.2), vec2(0.032, 0.038), 0.003);
              float fd = gwBox(vec2(x, y), vec2(0.085, 1.232), vec2(0.035, 0.012), 0.003);
              c = gwSeam(c, pd, aa);
              c = gwStitch(c, pd + 0.0035, x + y, th, aa);
              c *= 1.0 - 0.2 * gwLine(pd + 0.0075, 0.0008, aa);
              c = mix(c, gTopDetail, gwIn(fd, aa));
              c *= 1.0 - 0.4 * gwLine(fd - 0.0016, 0.0012, aa) * step(y, 1.222);
              c = mix(c, gTopGlint, gwIn(gwBox(vec2(x, y), vec2(0.085, 1.228), vec2(0.012, 0.0028), 0.001), aa));
            }
          }
          // cuffs and hem
          if (gwArm) {
            float cs = cuffEnd - cuffW;
            if (cf == 1 || cf == 2) c = gwSeam(c, cs - x, aa);
            if (cf == 2) {
              vec2 tq = vec2(x, gwTh * 0.046);
              float tab = gwBox(tq, vec2(cuffEnd - 0.014, 0.0), vec2(0.012, 0.0105), 0.0025);
              c = mix(c, gTopDetail * (0.85 + 0.3 * gwNoise(tq * 900.0) * gwSee(0.0022, aa)), gwIn(tab, aa));
              c = gwStitch(c, tab + 0.0022, tq.x + tq.y, th, aa);
              c = gwSeam(c, tab, aa);
            }
            if (cf == 3) c = gwStitch(c, x - cs + 0.003, gwTh * 0.046, th, aa);
          }
          if (torso) {
            if (cf == 1 && (fb == 2 || fb == 6 || fb == 11)) c = gwSeam(c, 0.972 - y, aa);
            else if (outer) { c = gwStitch(c, y - 0.948, gwTu, th, aa); if (fb != 1) c = gwStitch(c, y - 0.9545, gwTu, th, aa); }
          }
          if (ly == 2) {
            // the knit's rib edge casts a soft shadow on the shirt tail / cuff below it
            float sd2 = torso ? 0.946 - y : x - cuffEnd + 0.01;
            if (torso || x > cuffEnd - 0.012) {
              c *= 1.0 - 0.28 * (1.0 - smoothstep(0.0, 0.005, sd2)) * step(0.0, sd2);
              c *= 1.0 - 0.3 * gwLine(sd2, 0.0007, aa);
            }
            if (torso) c = gwStitch(c, y - 0.937, gwTu, gTopGlint * 0.82, aa);
          }
          // motifs
          if (mo == 1 && torso && outer && x > 0.012 && y < 1.43) {
            float row = floor(y / 0.085);
            float cu = gwTu + mod(row, 2.0) * 0.055;
            vec2 cq = vec2(mod(cu, 0.11) - 0.055, mod(y, 0.085) - 0.0425);
            float cl = min(min(length(cq) - 0.013, length(cq - vec2(0.017, -0.004)) - 0.009), length(cq + vec2(0.017, 0.004)) - 0.009);
            float curl = max(abs(length(cq - vec2(0.0, 0.002)) - 0.0062), 0.002 - cq.y);
            c = mix(c, gTopStitch * 1.08, 0.68 * gwLine(min(abs(cl), curl), 0.0009, aa));
            if (gwHash(vec2(floor(cu / 0.11), row)) > 0.7) c = mix(c, gTopDetail, 0.9 * gwIn(length(cq) - 0.0026, aa));
          }
          if (mo == 2 && torso && gwFr && rx > 0.0) {
            vec2 eq = vec2(rx - 0.072, y - 1.31);
            float fl = 1.0;
            for (int i = 0; i < 3; i++) {
              vec2 fq = eq - (i == 0 ? vec2(0.0) : (i == 1 ? vec2(0.009, -0.007) : vec2(-0.008, -0.006)));
              fl = min(fl, length(fq) - 0.0052 * (0.7 + 0.3 * cos(4.0 * gwAtan(fq.y, fq.x))));
            }
            c = mix(c, gTopGlint * 0.78, gwIn(gwSeg(eq, vec2(-0.002, -0.013), vec2(0.013, -0.017)) - 0.0018, aa));
            c = mix(c, gTopGlint, gwIn(fl, aa));
            c *= 1.0 - 0.25 * gwLine(fl, 0.0006, aa);
            c = mix(c, gTopDetail * 0.7, gwIn(length(eq) - 0.0013, aa));
          }
          if (mo == 3 && torso && gwFr && x < 0.115) {
            float yb = 1.17;
            float u0 = rx / 0.03; float u1 = (rx - 0.045) / 0.024; float u2 = (rx + 0.05) / 0.026; float u3 = (rx - 0.085) / 0.018; float u4 = (rx + 0.09) / 0.02;
            float hk = yb + max(max(max(0.085 * sqrt(max(0.0, 1.0 - u0 * u0)), 0.06 * sqrt(max(0.0, 1.0 - u1 * u1))),
              max(0.07 * sqrt(max(0.0, 1.0 - u2 * u2)), 0.04 * sqrt(max(0.0, 1.0 - u3 * u3)))), 0.045 * sqrt(max(0.0, 1.0 - u4 * u4)));
            c = mix(c, gTopDetail, gwIn(max(yb - y, y - hk), aa) * step(0.0005, hk - yb));
            c = mix(c, gTopGlint, gwIn(abs(y - yb + 0.0055) - 0.0017, aa) * step(x, 0.105));
            c = mix(c, gTopGlint, gwIn(length(vec2(rx - 0.062, y - 1.278)) - 0.011, aa) * step(hk, y));
          }
          if (mo == 4 && torso && outer && y > 0.975 && y < 1.4 && x > 0.075 && x < 0.125) {
            float sw = 0.008 * sin(y * 125.66);
            float strand = min(abs(x - 0.1 - sw), abs(x - 0.1 + sw));
            c *= 1.0 + 0.22 * gwLine(strand, 0.0032, aa) - 0.2 * gwLine(strand - 0.0046, 0.001, aa);
            c *= 1.0 - 0.3 * gwLine(abs(x - 0.1) - 0.0175, 0.0015, aa);
          }
          if (mo == 5 && torso && gwFr && rx > 0.0) {
            vec2 bq = vec2(rx - 0.078, y - 1.3);
            float bd = length(bq) - 0.016;
            c = mix(c, gTopPanel, gwIn(bd, aa));
            c = mix(c, gTopGlint, gwIn(abs(bd + 0.0022) - 0.0011, aa));
            c = mix(c, gTopDetail, gwIn(gwBox(bq, vec2(0.0), vec2(0.0075, 0.0055), 0.0015), aa));
            c = mix(c, gTopPanel, gwIn(abs(bq.x) - 0.0007, aa) * gwIn(abs(bq.y) - 0.0055, aa));
          }
          if (mo == 6 && torso && gwFr && x < 0.085 && y > 1.13 && y < 1.33) {
            // screen print: sun over karst peaks and the river, inside a ring; cracked ink
            vec2 gq = vec2(rx, y - 1.225);
            float ring = length(gq) - 0.07;
            float inkT = 0.82 + 0.18 * step(0.3, gwNoise(gwP * 900.0)) * gwSee(0.0016, aa) + 0.18 * (1.0 - gwSee(0.0016, aa));
            float sun = length(gq - vec2(0.016, 0.026)) - 0.021;
            float u0 = (rx + 0.022) / 0.03; float u1 = (rx - 0.024) / 0.022; float u2 = (rx + 0.056) / 0.018; float u3 = (rx - 0.055) / 0.02;
            float hk = 1.205 + max(max(0.06 * sqrt(max(0.0, 1.0 - u0 * u0)), 0.042 * sqrt(max(0.0, 1.0 - u1 * u1))),
              max(0.032 * sqrt(max(0.0, 1.0 - u2 * u2)), 0.028 * sqrt(max(0.0, 1.0 - u3 * u3))));
            float inside = gwIn(ring, aa);
            c = mix(c, gTopGlint, inkT * inside * gwIn(sun, aa));
            c = mix(c, gTopDetail, inkT * inside * gwIn(max(1.205 - y, y - hk), aa));
            float wave = (fract((y - 1.16) / 0.011) - 0.5) * 0.011;
            c = mix(c, gTopPanel, inkT * inside * step(y, 1.2) * gwLine(wave + 0.0012 * sin(rx * 260.0), 0.0012, aa));
            c = mix(c, gTopDetail, inkT * gwIn(abs(ring) - 0.0022, aa));
          }
          if (mo == 7 && torso && gwFr && rx > 0.0) {
            // chenille osmanthus patch: felt edge, fuzzy pile, embroidered centre
            vec2 oq = vec2(rx - 0.074, y - 1.268);
            float an = gwAtan(oq.y, oq.x);
            float fl = length(oq) - 0.018 * (0.6 + 0.4 * abs(cos(2.0 * an)));
            c = mix(c, gTopDetail, gwIn(fl - 0.0038, aa));
            c *= 1.0 - 0.3 * gwLine(fl - 0.0038, 0.0006, aa);
            float pile = 0.86 + 0.24 * gwNoise(gwP * 1300.0) * gwSee(0.0012, aa) + 0.12 * (1.0 - gwSee(0.0012, aa));
            c = mix(c, gTopGlint * pile * (1.04 - 0.14 * smoothstep(0.0, 0.016, length(oq))), gwIn(fl, aa));
            c = gwStitch(c, fl + 0.0019, an * 0.01, gTopDetail * 0.8, aa);
            c = mix(c, gwBase, gwIn(length(oq) - 0.0034, aa));
          }
          diffuseColor.rgb = c;
        }
        if (zone == 2.0 && gBotF.x > 0.5) {
          vec3 c = diffuseColor.rgb;
          float y = rest.y; float rx = rest.x; float aa = gwAA;
          int fr0 = int(gBotA.x + 0.5); int bp = int(gBotA.y + 0.5); int kn = int(gBotA.z + 0.5); int hm = int(gBotA.w + 0.5);
          int sd = int(gBotB.x + 0.5); int bk = int(gBotB.y + 0.5);
          float hy = y - (shortHem > 0.0 ? shortHem : 0.106);
          float s = gwPhi * gwLegR;
          vec3 th = gBotStitch;
          float drp = gBotB.z;
          if (drp > 0.0) {
            // soft folds; periodic in phi so the inseam wrap stays continuous
            float n = gwNoise(vec2(cos(gwPhi) * 1.4 + y * 2.5, sin(gwPhi) * 1.4 + 11.0));
            float fold = sin(gwPhi * 6.0 + n * 4.0 + y * 3.0);
            float wgt = drp * (0.55 + 0.45 * (1.0 - smoothstep(0.25, 0.8, y))) * (1.0 - smoothstep(0.8, 0.9, y));
            c *= 1.0 + 0.16 * wgt * fold;
            c += 0.004 * wgt * max(fold, 0.0);
          }
          c = gwWeave(c, gwFabric(gwRib > 0.5 ? 6 : int(gBotF.x + 0.5), gwRib > 0.5 ? 1.0 : gBotF.y, gwP, aa), gwRib > 0.5 ? 0.28 : gBotF.z);
          float dOut = (gwPhi - 1.5707963) * gwLegR;
          float dIn = (gwPhi < 1.5707963 ? gwPhi + 1.5707963 : 4.712389 - gwPhi) * gwLegR;
          if (y < 0.935) c = gwSeam(c, dOut, aa);
          if (y < 0.84) c = gwSeam(c, dIn, aa);
          // IDOK-674 R4a body volume (gBotB.w = crotch/inner leg, gBotF.w = knee): the inner leg turns away from the
          // key light, short whisker folds radiate off the crotch, and soft micro-folds gather round the knee.
          float vol = gBotB.w;
          if (vol > 0.0 && y < 0.86) {
            float upper = smoothstep(0.5, 0.7, y) * (1.0 - smoothstep(0.835, 0.86, y));
            c *= 1.0 - 0.14 * vol * (1.0 - smoothstep(0.0, 0.034, dIn)) * (0.4 + 0.6 * upper);
            if (gwPhi < 0.5 && y > 0.7) {
              for (int i = 0; i < 3; i++) {
                float fi = float(i);
                float wl = y - (0.828 - 0.017 * fi) + 0.45 * dIn;
                float wm = (1.0 - smoothstep(0.035 + 0.012 * fi, 0.07 + 0.012 * fi, dIn)) * smoothstep(0.0, 0.008, dIn);
                c *= 1.0 - 0.2 * vol * wm * gwLine(wl, 0.0016, aa);
                c *= 1.0 + 0.09 * vol * wm * gwLine(wl - 0.0034, 0.002, aa);
              }
            }
          }
          float knf = gBotF.w;
          if (knf > 0.0) {
            float kw = knf * (1.0 - smoothstep(0.03, 0.09, abs(y - 0.515))) * (1.0 - smoothstep(0.9, 1.7, abs(gwPhi)));
            float kf = sin((y - 0.515) * 230.0 + 1.6 * sin(gwPhi * 2.0 + 0.7));
            float lf = sin(gwPhi * 9.0 + y * 21.0 + 2.0 * gwNoise(vec2(gwPhi * 1.3, y * 9.0)));
            c *= 1.0 + 0.085 * kw * kf + 0.05 * knf * lf * (1.0 - smoothstep(0.7, 0.84, y)) * smoothstep(0.12, 0.25, y);
          }
          if (bp == 4) { c = gwStitch(c, dOut - 0.0045, y, th, aa); if (y < 0.84) c = gwStitch(c, dIn - 0.0045, y, th, aa); }
          // IDOK-674 R4a: pale cloth (cream chinos) washes thin seams out, so construction lines deepen with lightness.
          float lightK = smoothstep(0.3, 0.7, dot(gwBase, vec3(0.299, 0.587, 0.114)));
          if (y > 0.79 && y < 0.935) c *= 1.0 - (0.4 + 0.2 * lightK) * gwLine(rx, 0.0008, aa);
          // front
          if ((fr0 == 1 || fr0 == 2 || fr0 == 3) && gwFr && y > 0.8 && y < 0.935 && rx > -0.004 && rx < 0.04) {
            float jd = y > 0.835 ? rx - 0.028 : length(vec2(rx, y - 0.835)) - 0.028;
            c = gwStitch(c, jd, y + rx, th, aa);
            c *= 1.0 - (0.16 + 0.24 * lightK) * gwLine(jd - 0.0022, 0.0007 + 0.0003 * lightK, aa);
            if (fr0 == 1) c *= 1.0 - 0.12 * lightK * (1.0 - smoothstep(0.0, 0.006, -jd)) * step(jd, 0.0);
          }
          if (fr0 == 2 && y < 0.84) {
            c *= 1.0 + 0.2 * gwLine(s, 0.001, aa) - 0.12 * gwLine(s - 0.003, 0.0018, aa);
            c *= 1.0 + 0.14 * gwLine((gwPhi - 3.1415927) * gwLegR, 0.001, aa);
          }
          if (fr0 == 3) {
            float pw = smoothstep(0.66, 0.8, y) * (1.0 - smoothstep(0.92, 0.94, y));
            for (int i = 0; i < 2; i++) {
              float pd = (gwPhi - (i == 0 ? 0.05 : -0.42)) * gwLegR;
              c *= 1.0 - 0.32 * pw * gwLine(pd, 0.0011, aa);
              c *= 1.0 + 0.18 * pw * gwLine(pd - 0.004, 0.0025, aa);
            }
            if (y < 0.8) c *= 1.0 + 0.12 * gwLine((gwPhi - 0.05) * gwLegR, 0.0012, aa);
          }
          if (fr0 == 4 && gwFr && y > 0.872 && y < 0.95) {
            float cd = abs(x - 0.012 - 0.05 * (0.95 - y));
            c = mix(c, gBotDetail, gwIn(cd - 0.0016, aa));
            c = mix(c, gBotGlint, gwIn(cd - 0.0021, aa) * (1.0 - smoothstep(0.882, 0.885, y)));
          }
          if (fr0 == 5) {
            // paperbag waist: gathered band + a self-fabric sash knotted off-centre
            if (y > 0.9) {
              c *= 1.0 - 0.14 * smoothstep(0.1, 0.9, gwTri(s * 140.0)) * gwSee(0.007, aa);
              c = gwSeam(c, y - 0.9, aa);
            }
            if (gwFr && y > 0.8) {
              vec2 p = vec2(rx, y);
              float kd = gwBox(p, vec2(0.022, 0.914), vec2(0.011, 0.0085), 0.004);
              float t1 = gwSeg(p, vec2(0.02, 0.906), vec2(0.03, 0.83)) - 0.0042;
              float t2 = gwSeg(p, vec2(0.024, 0.906), vec2(0.009, 0.842)) - 0.004;
              float tie = min(t1, t2);
              c *= 1.0 - 0.28 * (1.0 - smoothstep(0.0, 0.006, tie)) * step(0.0, tie) * step(y, 0.9);
              c = mix(c, c * 0.97, gwIn(tie, aa));
              c *= 1.0 - 0.38 * gwLine(tie, 0.0007, aa);
              c = mix(c, c * 1.07 + 0.005, gwIn(kd, aa));
              c *= 1.0 - 0.42 * gwLine(kd, 0.0008, aa);
              c *= 1.0 - 0.25 * gwLine(abs(p.y - 0.914) - 0.0035, 0.0006, aa) * step(kd, 0.0);
            }
          }
          // pockets
          if ((bp == 1 || bp == 2 || bp == 6 || bp == 7) && gwFr) {
            vec2 q = vec2(x, y) - vec2(0.088, 0.935);
            float along = dot(q, vec2(0.573, -0.819));
            if (along > 0.0 && along < 0.122) {
              float sl = dot(q, vec2(0.819, 0.573));
              if (bp == 6) {
                if (along > 0.006 && along < 0.112) { c *= 1.0 - 0.3 * gwLine(sl - 0.0062, 0.0012, aa); c = gwTeeth(c, sl, along, gBotStitch * 0.8, gBotGlint * 0.85, aa); }
              } else {
                c *= 1.0 - 0.5 * gwLine(sl, 0.0009, aa);
              }
              c = gwStitch(c, sl - (bp == 6 ? 0.0075 : 0.0045), along, th, aa);
            }
            if (bp == 6) {
              // glossy moulded pull with a lanyard tab
              vec2 pq = vec2(dot(q, vec2(0.819, 0.573)), dot(q, vec2(0.573, -0.819)));
              float pd = gwBox(pq, vec2(-0.0005, 0.02), vec2(0.0036, 0.0095), 0.0018);
              c *= 1.0 - 0.3 * (1.0 - smoothstep(0.0, 0.003, pd)) * step(0.0, pd);
              c = mix(c, gBotGlint * 0.9, gwIn(pd, aa));
              c = mix(c, gBotGlint * 1.25 + 0.04, 0.7 * gwIn(gwBox(pq, vec2(-0.0015, 0.0215), vec2(0.0009, 0.0062), 0.0008), aa));
              c = mix(c, gBotDetail, gwIn(gwBox(pq, vec2(-0.0005, 0.034), vec2(0.0025, 0.0045), 0.0012), aa));
            }
          }
          if (bp == 5) {
            // jetted pockets: piped slit front, buttoned welt at the back
            float wy = gwFr ? 0.885 : 0.85;
            float wd = gwBox(vec2(x, y), vec2(gwFr ? 0.098 : 0.088, wy), vec2(0.026, 0.0032), 0.0008);
            c = mix(c, c * 1.04 + 0.003, gwIn(wd, aa));
            c *= 1.0 - (0.45 + 0.25 * lightK) * gwLine(wd, 0.0007 + 0.0002 * lightK, aa);
            c *= 1.0 - (0.6 + 0.25 * lightK) * gwLine(y - wy, 0.0006 + 0.0002 * lightK, aa) * gwIn(wd, aa);
            c *= 1.0 - (0.2 + 0.16 * lightK) * (1.0 - smoothstep(0.0, 0.0045, wy - 0.0032 - y)) * step(y, wy - 0.0032) * gwIn(abs(x - (gwFr ? 0.098 : 0.088)) - 0.026, aa);
            if (!gwFr) {
              float bd = length(vec2(x - 0.088, y - 0.842)) - 0.0034;
              c = mix(c, gBotGlint, gwIn(bd, aa));
              c *= 1.0 - 0.35 * gwLine(bd, 0.0006, aa);
            }
          }
          if ((bp == 1 || bp == 2 || bp == 3 || bp == 6 || bp == 7) && !gwFr && x > 0.05 && x < 0.135) {
            c *= 1.0 - 0.45 * gwLine(y - 0.865, 0.0008, aa);
            c = gwStitch(c, y - 0.8612, x, th, aa);
            c = gwStitch(c, y - 0.8688, x, th, aa);
          }
          if (bp == 2 || bp == 7) {
            // Bellows cargo bag, set forward of the side seam (phi ~1.18) so the flap and snap read from the front.
            // R5 bp 7 (five-length cargo): a gusset side wall, a centre box pleat and a double topstitch.
            // R6 bp 7: centred on the true front-outer thigh (phi .45, was .74 — at the wall yaw .26 both legs show the
            // whole bag face, not a side-seam sliver), a larger bag + flap up the thigh (y .58-.77), deeper flap / pleat /
            // gusset shadows, a light canvas double topstitch between dark grooves and a bigger ringed bronze snap.
            bool fwd = bp == 7;
            float yc = fwd ? 0.672 : shortHem > 0.3 ? shortHem + 0.085 : 0.62;
            float hh = fwd ? 0.09 : shortHem > 0.3 ? 0.045 : 0.062;
            float hw = fwd ? 0.037 : 0.03;
            vec2 q = vec2((gwPhi - (fwd ? 0.45 : 1.18)) * 0.065, y);
            float pd = gwBox(q, vec2(0.0, yc), vec2(hw, hh), 0.005);
            float fy = yc + hh - (fwd ? 0.014 : 0.012), fh = fwd ? 0.016 : 0.013;
            float yf = fy - fh;
            float fd = gwBox(q, vec2(0.0, fy), vec2(hw + 0.003, fh), 0.004);
            // IDOK-674 R4a contour: dark bag seam, gusset line, rounded inner edge and a cast just outside the bag,
            // so it reads as a raised box (not a printed outline) from the front.
            // R4-Final: light grounds (sandstone canvas) multiply the same shadows deeper (dark grounds keep lk = 1).
            float lk = 1.0 + 0.8 * smoothstep(0.07, 0.2, dot(gwBase, vec3(0.2126, 0.7152, 0.0722)));
            // R6: the five-length bag pushes every shadow ~30% deeper; its topstitch is a light canvas thread
            float ck = fwd ? 1.3 : 1.0;
            vec3 thB = fwd ? min(gwBase * 1.75 + 0.03, vec3(1.0)) : th;
            c = gwSeam(c, pd, aa);
            c *= 1.0 - min(0.32 * lk * ck, fwd ? 0.72 : 0.62) * gwLine(pd, fwd ? 0.0014 : 0.0011, aa);
            c = gwStitch(c, pd + 0.0035, q.x + y, thB, aa);
            c *= 1.0 - min(0.3 * lk * ck, fwd ? 0.68 : 0.58) * gwLine(pd + 0.0075, 0.001, aa);
            c *= 1.0 - min(0.17 * lk * ck, 0.36) * (1.0 - smoothstep(0.0, 0.008, -pd)) * step(pd, 0.0);
            c *= 1.0 - min(0.2 * lk * ck, 0.42) * (1.0 - smoothstep(0.0, fwd ? 0.008 : 0.006, pd)) * step(0.0, pd) * step(y, yc + hh - 0.02);
            if (fwd) {
              // gusset side wall: the front edge folds out lit toward the viewer, the side-seam edge casts deeper
              float wsd = smoothstep(hw - 0.006, hw - 0.001, abs(q.x));
              float wall = step(0.0, pd) * (1.0 - smoothstep(0.0035, 0.0055, pd)) * wsd * step(y, yf);
              c = mix(c, c * 1.18 + 0.008, wall * step(q.x, 0.0));
              c *= 1.0 - min(0.36 * lk, 0.62) * wall * step(0.0, q.x);
              c *= 1.0 - min(0.5 * lk, 0.76) * gwLine(pd - 0.0055, 0.0011, aa) * wsd * step(y, yf);
              // centre box pleat under the flap: lit pleat face between two dark fold lines, folded-under depth outside
              float pl = abs(q.x) - 0.0085;
              float bag = gwIn(pd + 0.006, aa) * step(y, yf - 0.003);
              c = mix(c, c * 1.1 + 0.006, bag * gwIn(pl, aa));
              c *= 1.0 - min(0.52 * lk, 0.8) * gwLine(pl, 0.0011, aa) * bag;
              c *= 1.0 - min(0.14 * lk, 0.26) * (1.0 - smoothstep(0.0, 0.005, pl)) * step(0.0, pl) * bag;
              // double topstitch round the bag
              c = gwStitch(c, pd + 0.0058, q.x + y, thB, aa);
            }
            // flap: lifted face, deep soft drop shadow on the bag, heavy dark outline, lit top fold
            c *= 1.0 - (fwd ? min(0.8 * lk, 0.92) : min(0.6 * lk, 0.82)) * (1.0 - smoothstep(0.0, fwd ? 0.018 : 0.013, yf - y)) * step(y, yf) * gwIn(abs(q.x) - hw - 0.003, aa);
            c = mix(c, c * (1.0 - 0.1 * lk), gwIn(fd, aa));
            c = mix(c, c * 1.12 + 0.006, gwIn(fd + 0.004, aa) * smoothstep(yf + 0.92 * fh, yf + 1.85 * fh, y));
            c *= 1.0 - (fwd ? min(0.9 * lk, 0.94) : min(0.75 * lk, 0.9)) * gwLine(fd, fwd ? 0.0015 : 0.0012, aa);
            c = mix(c, c * 1.22 + 0.01, (fwd ? 0.85 : 0.6) * gwLine(fd + 0.0024, 0.0008, aa) * step(yf + 1.54 * fh, y));
            c = gwStitch(c, fd + 0.003, q.x + y, thB, aa);
            if (fwd) c = gwStitch(c, fd + 0.0055, q.x + y, thB, aa);
            // ring snap: metal cap, dished centre, rim shadow, a bright bevel ring (R6, bp 7) and a highlight
            float sR = fwd ? 0.0062 : 0.0042;
            vec2 sq = q - vec2(0.0, fy - (fwd ? 0.002 : 0.005));
            float sr = length(sq);
            c *= 1.0 - min(0.3 * lk * ck, 0.62) * (1.0 - smoothstep(0.0, 0.003, sr - sR)) * step(sR, sr) * step(sq.y, 0.0);
            c = mix(c, gBotGlint * (1.06 - 0.26 * smoothstep(sR * 0.36, sR, sr)), gwIn(sr - sR, aa));
            c *= 1.0 - min(0.45 * lk, 0.7) * gwLine(sr - sR, fwd ? 0.0008 : 0.0006, aa) - 0.25 * gwLine(sr - sR * 0.4, 0.0005, aa);
            if (fwd) c = mix(c, gBotGlint * 1.75 + 0.08, (0.45 + 0.4 * smoothstep(-sR, sR, sq.y - sq.x)) * gwLine(sr - sR * 0.74, 0.0006, aa));
            c = mix(c, gBotGlint * (fwd ? 1.6 : 1.35) + (fwd ? 0.06 : 0.04), 0.6 * gwIn(length(sq - vec2(-0.0013, 0.0014) * (sR / 0.0042)) - 0.0011 * (sR / 0.0042), aa));
          }
          if (bp == 3) {
            vec2 q = vec2(gwPhi * 0.065, y);
            vec2 za = vec2(0.0228, 0.8); vec2 zb = vec2(0.0683, 0.7);
            float zd = gwSeg(q, za, zb);
            c *= 1.0 - 0.3 * gwLine(zd - 0.0062, 0.0012, aa);
            c = gwTeeth(c, zd, dot(q - za, normalize(zb - za)), gBotDetail, gBotGlint, aa);
            c = mix(c, gBotGlint, gwIn(gwBox(q, za + vec2(0.0, 0.006), vec2(0.0035, 0.006), 0.0012), aa));
          }
          if (bp == 4) {
            if (gwFr && x < 0.17 && y < 0.94 && y > 0.85) {
              float sc = length(vec2(x - 0.17, y - 0.94)) - 0.072;
              c *= 1.0 - 0.5 * gwLine(sc, 0.0009, aa);
              c = gwStitch(c, sc - 0.004, y - x, th, aa);
              c = gwStitch(c, sc - 0.0075, y - x, th, aa);
            }
            if (gwFr) c = mix(c, gBotGlint, gwIn(length(vec2(x - 0.168, y - 0.868)) - 0.0028, aa));
            if (gwFr && rx < 0.0) c = gwStitch(c, gwBox(vec2(rx, y), vec2(-0.128, 0.905), vec2(0.015, 0.012), 0.002), rx + y, th, aa);
            if (!gwFr) {
              float yk = y - 0.875 - 0.25 * x;
              if (y > 0.85) { c = gwSeam(c, yk, aa); c = gwStitch(c, yk - 0.004, x, th, aa); c = gwStitch(c, yk - 0.0075, x, th, aa); }
              float bpd = gwBox(vec2(x, y), vec2(0.088, 0.828), vec2(0.034, 0.036), 0.004);
              c = gwSeam(c, bpd, aa);
              c = gwStitch(c, bpd + 0.0032, x + y, th, aa);
              if (bpd < 0.0) c = gwStitch(c, y - 0.832 - 0.008 * sin((x - 0.054) * 92.0), x, th, aa);
            }
          }
          // knees
          if (kn == 1 && abs(gwPhi) < 1.1) {
            float q2 = 0.4 * s * s;
            c = gwSeam(c, y - 0.475 - q2, aa); c = gwStitch(c, y - 0.479 - q2, s, th, aa);
            c = gwSeam(c, 0.555 + q2 - y, aa); c = gwStitch(c, 0.551 + q2 - y, s, th, aa);
            c *= 1.0 - 0.3 * (1.0 - smoothstep(0.2, 0.6, abs(gwPhi))) * gwLine(y - 0.515 - q2, 0.0008, aa);
          }
          if (kn == 2) {
            vec2 q = vec2(gwPhi * 0.06, y);
            float ad = gwBox(q, vec2(0.0, 0.515), vec2(0.036, 0.066), 0.016);
            if (ad < 0.0) {
              float qd = (fract((y - 0.515) / 0.022 + 0.5) - 0.5) * 0.022;
              c *= 1.0 - 0.3 * gwLine(qd, 0.0009, aa);
              c *= 1.0 - 0.25 * gwLine(q.x, 0.0008, aa);
              c *= 1.0 + 0.1 * gwLine(qd - 0.003, 0.002, aa);
            }
            c = gwSeam(c, -ad, aa);
            c = gwStitch(c, ad + 0.0042, q.x + y, gBotDetail, aa);
            if (abs(gwPhi) < 0.6) c = mix(c, gBotGlint, gwIn(abs(y - 0.436) - 0.004, aa));
          }
          if (kn == 3) {
            float kd = max(max(y - 0.60 + 0.02 * gwPhi * gwPhi, 0.44 + 0.015 * gwPhi * gwPhi - y), (abs(gwPhi) - 1.35) * 0.06);
            c = gwSeam(c, -kd, aa);
            c = gwStitch(c, kd + 0.0042, s + y, th, aa);
          }
          if (kn == 4) {
            float k1 = s / 0.035; float k2 = (y - 0.52) / 0.055; float k3 = s / 0.04; float k4 = (y - 0.7) / 0.085;
            float fa = 0.6 * exp(-k1 * k1 - k2 * k2) + 0.45 * exp(-k3 * k3 - k4 * k4);
            float wv = (fract((y - 0.79 + 0.35 * s) / 0.013) - 0.5) * 0.013;
            fa += 0.6 * gwLine(wv, 0.0012, aa) * (1.0 - smoothstep(0.0, 0.05, abs(s + 0.035))) * smoothstep(0.78, 0.8, y) * (1.0 - smoothstep(0.835, 0.85, y));
            c = mix(c, gBotPanel, 0.7 * clamp(fa, 0.0, 1.0) * (0.75 + 0.5 * (gwNoise(gwP * 90.0) - 0.5)));
          }
          if (kn == 5 && abs(gwPhi) < 1.4) {
            // accordion knee: five bellows folds in a panel framed by twin-needle seams
            float ky = y - 0.4 * s * s;
            float kd = max(abs(ky - 0.542) - 0.044, (abs(gwPhi) - 1.2) * gwLegR);
            float inK = gwIn(kd, aa);
            float af = (fract((ky - 0.5) / 0.0168) - 0.5) * 0.0168;
            c *= 1.0 - 0.34 * inK * gwLine(af, 0.0008, aa);
            c *= 1.0 + 0.16 * inK * gwLine(af - 0.0036, 0.0022, aa);
            c *= 1.0 - 0.1 * inK * gwLine(af + 0.0042, 0.0018, aa);
            c = gwSeam(c, -kd, aa);
            c = gwStitch(c, kd + 0.004, s + y, th, aa);
            c = gwStitch(c, kd + 0.0075, s + y, th, aa);
          }
          // hems
          if (hm == 0) { c = gwStitch(c, hy - 0.012, s, th, aa); c *= 1.0 - 0.3 * gwLine(hy - 0.0015, 0.0012, aa); }
          if (hm == 1) c = gwSeam(c, 0.03 - hy, aa);
          if (hm == 2) {
            if (hy < 0.095) c = gwTeeth(c, abs(dOut), hy, gBotDetail, gBotGlint, aa);
            c = mix(c, gBotGlint, gwIn(gwBox(vec2(dOut, hy), vec2(0.0, 0.088), vec2(0.0032, 0.0075), 0.0012), aa));
            c = gwStitch(c, hy - 0.01, s, th, aa);
          }
          if (hm == 3) {
            c *= 1.0 + 0.25 * gwLine(hy - 0.034, 0.0015, aa);
            c *= 1.0 - 0.35 * gwLine(hy - 0.0378, 0.0018, aa);
            c = gwStitch(c, hy - 0.006, s, th, aa);
          }
          if (hm == 4) {
            c *= 1.0 - 0.18 * smoothstep(0.2, 1.0, gwTri(s * 180.0)) * gwSee(0.0055, aa) * gwIn(hy - 0.022, aa);
            c = gwSeam(c, 0.022 - hy, aa);
          }
          if (hm == 5) { c = gwStitch(c, hy - 0.042, s, th, aa); c *= 1.0 - 0.3 * gwLine(hy - 0.0015, 0.0012, aa); }
          if (hm == 6) {
            // selvedge turn-up: fold line, chain-stitch hem and the white/red self-edge on the outseam
            c *= 1.0 + 0.22 * gwLine(hy - 0.04, 0.0015, aa);
            c *= 1.0 - 0.38 * gwLine(hy - 0.0438, 0.0018, aa);
            c = gwStitch(c, hy - 0.007, s, th, aa);
            if (hy < 0.042) {
              c = mix(c, vec3(0.86, 0.84, 0.8), gwIn(abs(dOut) - 0.0034, aa));
              c = mix(c, vec3(0.55, 0.13, 0.11), gwIn(abs(dOut - 0.0012) - 0.0007, aa));
            }
          }
          if (hm == 7) {
            // cut-off hem: loose white weft threads and a worn band above
            float fz = gwNoise(vec2(s * 700.0, 1.3));
            c = mix(c, c * 1.16 + 0.02, 0.5 * (1.0 - smoothstep(0.0, 0.03, hy)));
            c = mix(c, vec3(0.84, 0.83, 0.79) * (0.82 + 0.18 * fz), 0.88 * (1.0 - smoothstep(0.0, 0.002 + 0.01 * fz, hy)) * gwSee(0.0015, aa) + 0.3 * (1.0 - gwSee(0.0015, aa)) * (1.0 - smoothstep(0.0, 0.006, hy)));
          }
          if (hm == 8) {
            // side vent at the outseam with a bartack, blind hem
            c *= 1.0 - 0.55 * gwLine(dOut, 0.0011, aa) * (1.0 - smoothstep(0.042, 0.046, hy));
            c = mix(c, th, gwIn(gwBox(vec2(dOut, hy), vec2(0.0, 0.047), vec2(0.0045, 0.0012), 0.0005), aa));
            c *= 1.0 - 0.3 * gwLine(hy - 0.0015, 0.0012, aa);
            c *= 1.0 - 0.15 * gwLine(hy - 0.03, 0.0006, aa);
          }
          // side seams and blocks
          if (sd == 1 && y < 0.935) c = mix(c, gBotDetail, gwIn(abs(dOut) - 0.0017, aa));
          if (sd == 2 && y < 0.86 && hy > 0.03) {
            float on = gwIn(abs(dOut) - 0.0055, aa);
            c = mix(c, (mod(floor(y / 0.05), 2.0) < 0.5 ? gBotDetail : gBotGlint) * 1.08, on);
            c *= 1.0 - 0.4 * gwLine(fract(y / 0.05) * 0.05, 0.0006, aa) * on;
          }
          if (sd == 3 && y < 0.935) c = mix(c, gBotDetail, gwIn(abs(abs(dOut) - 0.0065) - 0.0024, aa));
          if (sd == 4 && y < 0.935) {
            // gold piping on the outseam, flanked behind by a deep-grey retro-reflective binding
            c = mix(c, gBotDetail, gwIn(abs(dOut) - 0.0016, aa));
            c *= 1.0 - 0.3 * gwLine(abs(dOut) - 0.002, 0.0005, aa);
            float rb = abs(dOut - 0.0068) - 0.0034;
            float bead = step(0.9, gwHash(floor(gwP * 1500.0))) * gwSee(0.0012, aa);
            vec3 refl = vec3(0.16, 0.17, 0.185) * (0.9 + 0.2 * gwNoise(gwP * 600.0)) + vec3(0.22) * bead + 0.03 * (1.0 - gwSee(0.0012, aa));
            c = mix(c, refl, gwIn(rb, aa) * step(0.03, hy));
            c *= 1.0 - 0.3 * gwLine(rb, 0.0005, aa) * step(0.03, hy);
          }
          if (bk == 1) {
            float bd = y - 0.335 - 0.025 * sin(gwPhi);
            c = gwSeam(c, -bd, aa); c = gwStitch(c, bd - 0.0042, s, th, aa);
          }
          if (bk == 2) {
            float sp = gwBox(vec2((gwPhi - 3.1415927) * 0.065, y), vec2(0.0, 0.85), vec2(0.07, 0.085), 0.025);
            c = gwSeam(c, -sp, aa); c = gwStitch(c, sp + 0.0042, y + s, th, aa);
          }
          diffuseColor.rgb = c;
        }`

/**
 * Soft key ramp in world space (same in the studio and on the street), tinted cool on the shadow side and warm
 * on the lit side, plus a Fresnel rim and — for hair — a smooth-normal sheen. All knobs are the shared
 * uniforms in character-light.ts, so the player, the crowd and the creator stage stay one look.
 */
export function streetShading(material: T.MeshStandardMaterial, garment = false, hair = false) {
  const clothing = makeClothing()
  if (garment) {
    material.userData.clothing = clothing
    craftOwners.set(clothing, {material, compiled: craftSignature(clothing)})
  }
  material.customProgramCacheKey = () => (garment ? 'creator-cloth-v8|' + craftSignature(clothing) : hair ? 'creator-hair-v2' : 'creator-solid-v2')
  // Facet normals keep coincident garment/skin layers identical (smooth normals z-fight). Hard bands on
  // facets read as a patchwork, so the key light is a soft ramp instead.
  material.flatShading = true
  material.onBeforeCompile = (shader, renderer) => {
    T.Material.prototype.onBeforeCompile.call(material, shader, renderer)
    if (garment) {
      Object.assign(shader.uniforms, clothing)
      for (const key of CRAFT_KEYS) delete shader.uniforms[key]
      // A zone is a per-face ID. Interpolating it can turn e.g. 1 into 0.99999994
      // between vertices and make fragments switch between cloth and skin.
      shader.vertexShader =
        'attribute float clothZone; flat out float zone; varying vec3 rest; varying vec3 vSmoothN;\n' +
        shader.vertexShader
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nzone = clothZone; rest = position;')
          .replace('#include <defaultnormal_vertex>', '#include <defaultnormal_vertex>\nvSmoothN = transformedNormal;')
      shader.fragmentShader =
        'flat in float zone; varying vec3 rest; varying vec3 vSmoothN; uniform float sleeve, shortHem, sandal, schoolTop, pattern, legStripe; uniform vec3 skinTone, schoolBlue, patA, patB;\n' +
        GW_HELPERS.replace(CRAFT_UNIFORMS, craftConstants(clothing)) +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `#include <color_fragment>
        #define PAT_ARM_TOP 1.475
        #define PAT_LEG_OUT 0.15
        #define PAT_LEG_Z -0.014
        float x = abs(rest.x);
        ${GW_FILLS}
        if (schoolTop > 0.5 && zone == 1.0 && (x > 0.19 || rest.y > 1.37)) diffuseColor.rgb = schoolBlue;
        if (pattern > 0.5) {
          int pat = int(pattern + 0.5);
          bool front = rest.z > 0.0 && x < 0.2;
          if (zone == 1.0) {
            if (pat == 2) {
              // Check laid on the garment's own cut frame (torso wrap / sleeve length) instead of a planar
              // projection, so it doesn't smear over the shoulder cap. The sleeve's first ring sits on the
              // armhole seam and its centre line on the shoulder line, so the checks meet at the seam.
              vec2 q = (gwArm ? vec2(gwTh * 0.046, x - 0.192) : vec2(gwTu, rest.y - 1.375)) * 13.0 + 0.5;
              vec2 qd = abs(fract(q) - 0.5);
              float qa = gwAA * 13.0;
              float lx = 1.0 - smoothstep(0.1 - qa, 0.1 + qa, qd.x), ly = 1.0 - smoothstep(0.1 - qa, 0.1 + qa, qd.y);
              diffuseColor.rgb = mix(diffuseColor.rgb, patB, 0.5 * max(lx, ly)) * (1.0 - 0.16 * lx * ly);
            }
            if ((pat == 1 || pat == 2) && front && rest.y < 1.4) {
              if (x < 0.05) {
                // inner tee: crew rib at the neck, a faint collarbone, the jacket's soft cast shadow at the edges
                vec3 tee = patA;
                // IDOK-674 R4a: under a rib cardigan (fabric 6) the opening casts a deeper, crisper edge shadow.
                float knitOpen = float(int(gTopF.x + 0.5) == 6);
                tee *= 1.0 - (0.2 + 0.14 * knitOpen) * smoothstep(0.03 - 0.008 * knitOpen, 0.05, x);
                tee *= 1.0 - 0.3 * knitOpen * gwLine(x - 0.0494, 0.0009, gwAA);
                tee *= 1.0 - 0.06 * (1.0 - smoothstep(0.0, 0.01, abs(rest.y - 1.366 + 0.3 * x))) * smoothstep(0.008, 0.024, x);
                if (rest.y > 1.386) tee *= 0.95 + 0.04 * gwTri(rest.x * 260.0) * gwSee(0.0038, gwAA);
                tee *= 1.0 - 0.25 * gwLine(rest.y - 1.386, 0.0006, gwAA);
                diffuseColor.rgb = tee;
              } else if (x < 0.062) {
                if (int(gTopF.x + 0.5) == 6) {
                  // cardigan: a firm bound placket — dark turned edge at the opening, a lit roll, a seam line
                  vec3 bc = diffuseColor.rgb * 0.92;
                  bc *= 1.0 - 0.45 * gwLine(x - 0.0505, 0.0008, gwAA);
                  bc = mix(bc, bc * 1.25 + 0.01, 0.55 * gwLine(x - 0.0529, 0.0009, gwAA));
                  bc *= 1.0 - 0.32 * gwLine(x - 0.0613, 0.0007, gwAA);
                  diffuseColor.rgb = bc;
                } else diffuseColor.rgb *= 0.8 + 0.1 * smoothstep(0.05, 0.062, x);
              }
            }
            if (pat == 3 && ((x > 0.2 && rest.y > PAT_ARM_TOP) || (front && x < 0.006))) diffuseColor.rgb = patA;
            if (pat == 4 && ((rest.y > 1.31 && x < 0.34) || (front && x < 0.007))) diffuseColor.rgb = patA;
            if (pat == 5 && front && x < 0.105 && rest.y > 1.0 && rest.y < 1.13) diffuseColor.rgb *= rest.y > 1.118 ? 0.7 : 0.88;
            if (pat == 6) {
              // IDOK-386 cover crew knit. Rest pose: torso y 0.93-1.50, arms along x 0.23-0.75 (T-pose top = outer arm).
              // Tonal rib (patB) at hem / cuffs / collar.
              bool arm = x > 0.2;
              float ribs = 0.9 + 0.1 * step(0.5, fract((arm ? rest.y : rest.x) * 150.0));
              if ((!arm && (rest.y < 0.968 || (x < 0.085 && rest.y > 1.445))) || (arm && x > 0.705)) diffuseColor.rgb = patB * ribs;
            }
          }
        }
        if (legStripe > 0.5 && zone == 2.0 && x > PAT_LEG_OUT && abs(rest.z - PAT_LEG_Z) < 0.022) diffuseColor.rgb = vec3(0.93, 0.93, 0.9);
        ${GW_DETAILS}
        if (zone > 3.5) {
          // IDOK-674 R4a baked 3D details (hood, drawcords, collars; starter-details.ts): the vertex colour carries
          // tone + AO; zone 4 takes the garment's own weave, zone 5 a vertical rib knit, zone 6 (zips, cords) stays smooth.
          if (zone < 4.5) {
            if (gTopF.x > 0.5) diffuseColor.rgb = gwWeave(diffuseColor.rgb, gwFabric(int(gTopF.x + 0.5), gTopF.y, vec2(gwTu, rest.y), gwAA), gTopF.z);
          } else if (zone < 5.5) {
            diffuseColor.rgb = gwWeave(diffuseColor.rgb, gwFabric(6, 1.0, vec2(gwAtan(rest.x, rest.z + 0.02) * 0.06, rest.y), gwAA), 0.26);
          }
        }
        bool neck = sleeve < 0.2 && rest.z > -0.015 && rest.y > 1.365 + 0.102 * pow(min(1.0,x / 0.074),2.0);
        if (zone == 1.0 && gwSkinV > 0.0) diffuseColor.rgb = mix(diffuseColor.rgb, skinTone, gwSkinV);
        if ((zone == 1.0 && (x > sleeve || neck)) || (zone == 2.0 && rest.y < shortHem)) diffuseColor.rgb = skinTone;
        if (zone == 3.0 && sandal > 0.5 && rest.y > 0.026) {
          float strap = abs(rest.z - 0.10 + abs(x - 0.092)*0.7);
          diffuseColor.rgb = strap < 0.013 ? vec3(.13,.12,.10) : skinTone;
        }`,
        )
    }
    Object.assign(shader.uniforms, characterLight)
    if (hair)
      shader.vertexShader = 'varying vec3 vSheenNormal;\n' + shader.vertexShader.replace(
        '#include <defaultnormal_vertex>',
        '#include <defaultnormal_vertex>\nvSheenNormal = transformedNormal;',
      )
    shader.fragmentShader =
      'uniform float uNight, uRim, uSheen, uContrast, uLevel; uniform vec3 uRimColor, uRimFrom, uShade, uLit, uKeyFrom;\n' +
      (hair ? 'varying vec3 vSheenNormal;\n' : '') +
      shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        `
      vec3 keyDir = normalize(mat3(viewMatrix) * uKeyFrom);
      vec3 shadeN = normal;
      ${garment
        ? `// The face is one skin layer (nothing coincident to z-fight), so it may shade smoothly: facet patches
      // on a close-up face read as blotches. The hands (bind |x| past the wrist) are single soft tubes too:
      // facets there read as bony knuckles.
      if (zone == 0.0) shadeN = normalize(mix(normal, normalize(vSmoothN), max(step(1.47, rest.y), smoothstep(0.725, 0.75, abs(rest.x)))));`
        : ''}
      float lit = smoothstep(-0.55, 0.85, dot(shadeN, keyDir));
      vec3 toEye = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vViewPosition);
      vec3 tone = mix(uShade, uLit, lit) * (1.02 - uContrast * (1.0 - lit));
      outgoingLight = diffuseColor.rgb * tone * mix(1.0, 0.38, uNight) * uLevel;
      float edge = 1.0 - clamp(dot(shadeN, toEye), 0.0, 1.0);
      float rim = uRim * smoothstep(0.42, 0.95, edge) * smoothstep(-0.25, 0.55, dot(shadeN, normalize(mat3(viewMatrix) * uRimFrom)));
      outgoingLight += rim * mix(1.0, 0.7, uNight) * uRimColor * mix(vec3(0.55), diffuseColor.rgb * 1.6 + 0.2, 0.45);
      ${hair
        ? `vec3 sheenN = normalize(vSheenNormal);
      // Angel ring: a band where the hair turns from facing up to facing the viewer, brightest toward the eye.
      float up = dot(sheenN, normalize(mat3(viewMatrix) * vec3(0.0, 1.0, 0.0)));
      float ring = smoothstep(0.18, 0.42, up) * (1.0 - smoothstep(0.5, 0.74, up)) * smoothstep(0.15, 0.75, dot(sheenN, toEye));
      outgoingLight += uSheen * uLevel * mix(1.0, 0.45, uNight) * ring * mix(vec3(0.62, 0.64, 0.68), diffuseColor.rgb * 2.2 + 0.1, 0.55);`
        : ''}
      #include <opaque_fragment>`,
      )
  }
}

/** Compute position-welded smooth normals so inverted-hull outlines never crack open along color seams (ankles/waist). */
function ensureWeldedOutlineNormals(geometry: T.BufferGeometry) {
  if (geometry.hasAttribute('aOutlineNormal')) return
  const pos = geometry.getAttribute('position')
  if (!pos) return
  const count = pos.count
  const accum = new Map<string, [number, number, number]>()
  const keys = new Array<string>(count)
  for (let i = 0; i < count; i++) {
    const k = `${Math.round(pos.getX(i) * 1e4)},${Math.round(pos.getY(i) * 1e4)},${Math.round(pos.getZ(i) * 1e4)}`
    keys[i] = k
    if (!accum.has(k)) accum.set(k, [0, 0, 0])
  }
  const index = geometry.getIndex()
  const a = new T.Vector3(), b = new T.Vector3(), c = new T.Vector3()
  const ab = new T.Vector3(), ac = new T.Vector3(), fn = new T.Vector3()
  const triCount = index ? index.count : count
  for (let t = 0; t + 2 < triCount; t += 3) {
    const ia = index ? index.getX(t) : t
    const ib = index ? index.getX(t + 1) : t + 1
    const ic = index ? index.getX(t + 2) : t + 2
    a.fromBufferAttribute(pos, ia)
    b.fromBufferAttribute(pos, ib)
    c.fromBufferAttribute(pos, ic)
    ab.subVectors(b, a)
    ac.subVectors(c, a)
    fn.crossVectors(ab, ac)
    if (fn.lengthSq() < 1e-14) continue
    for (const vi of [ia, ib, ic]) {
      const bucket = accum.get(keys[vi])!
      bucket[0] += fn.x
      bucket[1] += fn.y
      bucket[2] += fn.z
    }
  }
  const out = new Float32Array(count * 3)
  const fallback = geometry.getAttribute('normal')
  for (let i = 0; i < count; i++) {
    const bucket = accum.get(keys[i])!
    const len = Math.hypot(bucket[0], bucket[1], bucket[2])
    if (len > 1e-8) {
      out[i * 3] = bucket[0] / len
      out[i * 3 + 1] = bucket[1] / len
      out[i * 3 + 2] = bucket[2] / len
    } else if (fallback) {
      out[i * 3] = fallback.getX(i)
      out[i * 3 + 1] = fallback.getY(i)
      out[i * 3 + 2] = fallback.getZ(i)
    } else {
      out[i * 3 + 1] = 1
    }
  }
  geometry.setAttribute('aOutlineNormal', new T.BufferAttribute(out, 3))
}

/** A back-facing shell shares the body's skin weights and follows the active clothing index. */
export function addOutline(mesh: T.Mesh, width: number) {
  ensureWeldedOutlineNormals(mesh.geometry)
  // IDOK-674: the body hull reads the (shared) vertex colours so the sock-cuff band (rest y 0.086-0.106) gets a
  // thinner, garment-tinted line instead of a hard black ring between trouser hem and shoe.
  const tint = mesh instanceof T.SkinnedMesh && mesh.geometry.hasAttribute('color')
  // IDOK-674 R4a: baked 3D details (starter-details.ts) carry a per-vertex hull scale so a 5 mm drawcord or a 3 mm
  // collar leaf gets a fine ink line instead of the body's 8 mm shell.
  const detailW = mesh instanceof T.SkinnedMesh && mesh.geometry.hasAttribute('aOutlineW')
  const ink = new T.MeshBasicMaterial({color: '#1f2326', side: T.BackSide})
  ink.onBeforeCompile = (shader, renderer) => {
    T.Material.prototype.onBeforeCompile.call(ink, shader, renderer)
    shader.vertexShader =
      'attribute vec3 aOutlineNormal;\n' +
      (detailW ? 'attribute float aOutlineW;\n' : '') +
      (tint ? 'attribute vec3 color;\nvarying vec3 vInkTint;\nvarying float vInkAnkle;\n' : '') +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\n' +
          (mesh instanceof T.SkinnedMesh
            ? `float _olHand = 1.0 - 0.78 * smoothstep(0.68, 0.76, abs(position.x));
               float _olHead = 1.0 - 0.68 * smoothstep(1.44, 1.56, position.y);
               float _olAnkle = 0.36 + 0.64 * smoothstep(0.08, 0.16, position.y);
               float _olElbow = 1.0 - 0.38 * smoothstep(0.40, 0.46, abs(position.x)) * (1.0 - smoothstep(0.48, 0.54, abs(position.x)));
               float _olCuff = 1.0 - 0.55 * smoothstep(0.072, 0.092, position.y) * (1.0 - smoothstep(0.118, 0.142, position.y));
               transformed += normalize(aOutlineNormal) * ${width.toFixed(4)} * _olHand * _olHead * _olAnkle * _olElbow * _olCuff${detailW ? ' * aOutlineW' : ''};` +
              (tint ? `
               vInkTint = color;
               vInkAnkle = smoothstep(0.066, 0.09, position.y) * (1.0 - smoothstep(0.13, 0.17, position.y));` : '')
            : `transformed += normalize(aOutlineNormal) * ${width.toFixed(4)};`),
      )
    if (tint)
      shader.fragmentShader =
        'varying vec3 vInkTint;\nvarying float vInkAnkle;\n' +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          '#include <color_fragment>\n  diffuseColor.rgb = mix(diffuseColor.rgb, max(vInkTint * 0.34, diffuseColor.rgb), vInkAnkle);',
        )
  }
  ink.customProgramCacheKey = () => 'creator-outline-v3-' + (tint ? 'cuff-' : '') + (detailW ? 'dw-' : '') + width
  let shell: T.Mesh
  if (mesh instanceof T.SkinnedMesh) {
    const skinned = new T.SkinnedMesh(mesh.geometry, ink)
    skinned.bind(mesh.skeleton, mesh.bindMatrix)
    shell = skinned
  } else shell = new T.Mesh(mesh.geometry, ink)
  shell.name = mesh instanceof T.SkinnedMesh ? 'creator-body-outline' : 'creator-outline'
  shell.frustumCulled = false
  mesh.add(shell)
}
