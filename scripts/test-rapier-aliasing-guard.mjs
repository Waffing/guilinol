// GUILINOL-FRONTEND-1E 回归：碰撞体创建失败后，禁止在同一栈里继续调用 rapier。
// wasm-bindgen 在 trap 之后仍可能持有 &mut 借用，同步调用 body.translation()
// 会抛 "recursive use of an object detected which would lead to unsafe aliasing in rust"。
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const src = readFileSync(new URL('../web/src/walk/physics.ts', import.meta.url), 'utf8')

// 1) 失败路径里的探测必须被推迟，不能再同步 return
assert.ok(!/if\(probeBodyLocked\(label\)\)return/.test(src),
  'noteColliderFailure 仍在同步探测 rapier（会触发 wasm aliasing）')
assert.ok(/queueMicrotask\(\(\)=>\{\s*try\{\s*probeBodyLocked\(label\)\s*\}catch\{\}\s*\}\)/.test(src),
  '缺少推迟探测：期望 queueMicrotask(()=>{try{probeBodyLocked(label)}catch{}})')

// 2) 世界锁定的判定仍然保留（只是改到微任务里）
assert.ok(/function probeBodyLocked\(/.test(src), 'probeBodyLocked 被删掉了')
assert.ok(/markWorldLocked\(label,error\)/.test(src), 'markWorldLocked 调用丢失')

console.log('rapier aliasing guard: ok')
