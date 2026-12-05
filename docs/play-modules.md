# 副玩法模块：进入、退出、每帧更新、释放资源

> 状态：现行
> 负责范围：副玩法统一接口 `PlayModule`、模块管理器 `playModules`、退出后的资源检查、动画循环白名单
> 代码入口：`web/src/play-module.ts`、`web/src/main.ts`、`scripts/verify-play-modules.mjs`、`scripts/check-raf.mjs`
> 最后核对：2026-12-05

副玩法（牌局、钓鱼检视、奶茶店、交警开单等）不再自己调用 `requestAnimationFrame` / `setAnimationLoop`。它们实现 `PlayModule`，进入时交给全局管理器 `playModules`，由主循环统一推进每帧、按同一顺序退出并释放资源。管理器在退出时记录 three.js 几何体、贴图数量与 JS 堆的前后差，用来查泄漏。

## 怎么用

```ts
import {playModules, type PlayModule} from '../play-module'

const module: PlayModule = {
  name: 'cards-table',            // 全局唯一
  group: 'cards',                 // 同组同时只留一个；不填等于 name
  runsWhileCityPaused: true,      // 城市暂停时是否仍要 update（自带画布的 UI 类才开）
  resources: {owner: 'module', renderer: 'own'},
  update(dt, alpha) { /* 每帧展示 */ },
  dispose() { /* 释放：renderer.dispose()+forceContextLoss()、移除 DOM 和监听 */ },
}
playModules.enter(module, undefined)   // 打开时
playModules.exit(module)               // 关闭时；会依次调用 exit() 和 dispose()
```

- 对外的"关闭"入口（如 `table.dispose()`、对话框 `close` 事件）只调用 `playModules.exit(module)`，真正的清理写在模块的 `dispose` 里。这样管理器能在清理完成之后量资源，被同组新模块顶掉或报错退出时也走同一条清理路径。
- 模块自己退出时传对象，不传名字：同名的新实例可能已经顶替了旧实例，按名字退会误退新的。
- 只需一次性等一帧（插入节点后加 class 触发 CSS 过渡、等一帧再聚焦）的不算动画循环，可以继续用单次 `requestAnimationFrame`，但要在白名单登记（见"约束"）。

## 设计与接口

`PlayModule<Ctx>`（`web/src/play-module.ts`）：

| 字段 | 说明 |
|---|---|
| `name` | 模块名，全局唯一；验收与记录都按它统计 |
| `group?` | 互斥组。进入时先 `exit` 同组（含同名旧实例）再 `enter` 新模块；不同组可以并存 |
| `resources?` | `owner`：`module` 退出时自己释放 / `shared` 复用全局缓存不释放；`renderer`：`main` 用主画布、`own` 自建 WebGLRenderer、`none` 纯 DOM；`textures` / `models` 列出占用的资源名 |
| `runsWhileCityPaused?` | 城市不推进的帧（菜单暂停、牌局盖住全城、单人模式未落地、主画布丢上下文）是否仍调用 `update`。玩法模拟不要开 |
| `enter?(ctx)` | 进入；抛错时管理器立即 `exit` + `dispose` |
| `exit?()` | 退出玩法逻辑（停声音、交还控制等） |
| `fixedUpdate?(dt)` | 固定步推进，`dt` = 1/60 s，规则同[主循环](game-loop.md) |
| `update?(dt, alpha)` | 每帧展示，`dt` 为实际帧间隔（秒，≤ 0.1） |
| `dispose?()` | 释放资源，`exit` 之后调用，之后管理器量资源 |

管理器 `playModules`：

| 方法 | 说明 |
|---|---|
| `system` | 由主循环 `gameplay` 系统转调的 `GameSystem`（`fixedUpdate` / `update`） |
| `enter(module, ctx)` | 返回是否新进入；同一对象重复进入返回 `false` |
| `exit(module \| name)` | 退出并释放，返回 `ExitRecord`（未激活返回 `undefined`） |
| `exitAll()`、`isActive(name)`、`active()` | 批量退出、查询 |
| `pausedFrame(nowMs)` | 城市不推进的帧调用，只驱动 `runsWhileCityPaused` 的模块，`dt` 自己按时间戳算并限到 0.1 s |
| `records()` | 最近 200 条退出记录：`{name, ms, before, after, geometries, textures, heapBytes?}`，差值 = 退出后 − 进入前 |
| `configure({memory})` | `main.ts` 注入取样函数：主渲染器 `info.memory` 和 `performance.memory`（Chrome） |

运行中可在控制台读 `viewer.playModules.active()` / `viewer.playModules.records()`。

### 帧从哪里来

- 城市正常推进：`main.ts` 主循环的 `gameplay` 系统先调用 `playModules.system`（排在 `traffic` 之后、`npc` 之前），每个固定步调 `fixedUpdate`，每帧调一次 `update`，再推进成就、米粉店、奶茶店等旧玩法。
- 城市暂停（`paused`、`data-cards-open`、单人模式角色未落地）：`animate` 早退前调用 `playModules.pausedFrame(now)`。
- 主画布 WebGL 上下文丢失：主循环停摆，`main.ts` 在 `onLost` 里起一条兜底帧只调 `pausedFrame`，`glGuard.lost` 变回 false 后自动停。牌桌、鱼类检视有自己的画布，不能跟着主画布一起停。

### 已接入的模块

| 模块名 | 组 | 代码入口 | 进入 / 退出 | 资源 |
|---|---|---|---|---|
| `cards-table` | `cards` | `web/src/cards/table3d.ts` | `createTable3D()` 成功后进入；`table.dispose()` 退出 | 自建 WebGLRenderer、后处理、牌面贴图；`dispose` 全部释放并 `forceContextLoss` |
| `cards-countup` | — | `web/src/cards/anim.ts` | 结算数字开始滚动时进入，全部滚完或离桌（`stopCounts`）退出 | 纯 DOM |
| `fishing-inspect` | — | `web/src/fishing/inspect.ts` | 高级/传说渔获检视对话框打开时进入；对话框 `close` 退出 | 自建 WebGLRenderer；鱼模型是 `buildFish` 缓存克隆，几何与材质共享（`shared`），不释放 |
| `drinks-staff-beat` | — | `web/src/drinks/staff/hud.ts` | 店员班次节拍环显示时进入，隐藏或 HUD `dispose` 时退出 | 纯 DOM |
| `fine-terminal` | — | `web/src/traffic-duty/fine-terminal/ui.ts` | 罚单终端打开时进入；会话结束（`session.result` 落定）或取消时退出 | 终端模型，`dispose` 时释放 |

无人机、直升机、米粉店、吸烟、交警执勤主流程目前没有自己的动画循环，仍由 `main.ts` 直接按帧调用（`heli.tick`、`mifen.step`、`drinks.step`、`trafficDuty.step` 等），之后迁成 `PlayModule` 时登记到这张表。

## 约束

- **白名单**：副玩法不登记在 `scripts/check-raf.mjs`（`npm run check:raf`）里。其余仍直接调用 `requestAnimationFrame` / `setAnimationLoop` 的文件按[主循环 · 动画循环白名单](game-loop.md#动画循环白名单)登记次数和理由，新增调用会失败。
- 仍在白名单里的有时长短循环：`ui/compensation-banner.ts` 金额滚动、`play/index.ts` 的 `flyCamera` 镜头补间（待迁入 `camera`）。
- 有自建渲染器的模块，`dispose` 必须 `renderer.dispose()` 再 `renderer.forceContextLoss()`，否则 iOS 上下文数很快到顶。
- 资源差值只对用主画布的模块有意义；自建渲染器的模块看 WebGL 上下文数和 JS 堆（见验收）。主画布的几何体数会随分块加载变化，单次差值要在静止场景里看。

## 验收

```sh
node --import tsx --test web/src/play-module.test.mjs   # 管理器：生命周期顺序、互斥组、按对象退出、暂停帧、报错隔离
npm run check:raf                                        # 动画循环白名单
CHROMIUM=/usr/bin/chromium node scripts/verify-play-modules.mjs                  # 每模块 10 次进出，各停 2 s
CYCLES=1 HOLD_MS=30000 CHROMIUM=/usr/bin/chromium node scripts/verify-play-modules.mjs   # 单次玩 30 s
```

`npm run test:play-modules` 跑第一项。`verify-play-modules.mjs` 用 vite 开发服务器单独加载模块，不需要世界包；帧由脚本模拟主循环调用 `pausedFrame`。目前覆盖自建渲染器的 `cards-table`、`fishing-inspect`。先预热一次（加载代码和共享缓存），再进出 10 次，通过标准：

- 退出后 `playModules.active()` 为空，每轮停留期间模块收到帧；
- 活着的 WebGL 上下文数回到基线；`body` 子节点数回到基线；
- 强制 GC 后 JS 堆增长 < 5 MB。

2026-12-05 SwiftShader 结果：`cards-table` 堆 +2.0 MB，`fishing-inspect` 堆 +1.9 MB，上下文 0 → 0，DOM 0 → 0。
