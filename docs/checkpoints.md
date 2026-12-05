# 存档点
> 状态：现行
> 负责范围：存档点的分布与坐标、记录/传送/复位/重进的衔接、存档字段与云同步语义
> 代码入口：`web/src/game/checkpoints.ts`、`web/src/game/checkpoints-state.ts`、`web/src/play/checkpoint-world.ts`、`web/src/play/checkpoint-ui.ts`、`web/src/game/save.ts`、`web/src/main.ts`
> 最后核对：2026-12-05

存档点是「已验证能站住的城市锚点」：走到石碑旁自动记录，之后可以随时回来，复位和重进也优先落在这里。55 处覆盖中区与全域各片区，与景册十景（`play/spots.ts`）解耦——存档点不参与集印、不给赏金。

## 怎么用

- **记录**：走到石碑 6 m 内自动记录，碑面当场从墨线换成朱红，并弹「已记录存档点「逍遥楼」」。已在记录里的点会刷新时间并重新置为活跃。
- **面板**：工具册页「存档」或按 `K`。列出已记录的点，可以「用」（设为重生点）、「回」（传送过去）、「×」（删除）。
- **复位**：卡住/落水时按 `R` 或点左上「复位」。城内优先回活跃存档点，回报「已回到存档点「X」」；回不去才退回原来的就近平地。坐在载具上仍保留原来的二次确认（会把车留在原地）。
- **重进**：没有「上次位置」可恢复时（换设备、清缓存、首次进入该模式），落到活跃存档点；再失败依次退广场、出生门。

联机模式下「回」走 `walkTo → enterLanding → mp-travel` 的 `travel` 协议，由**服务端**裁决落点（`travel-sites` 白名单 + precheck），客户端不直接写坐标。

**联机的实际边界**：`net.ts` 对 200 m 以外的目标，只有命中 `travel-sites` 白名单才放行，否则当场 `rejectTravel('site')`。存档点用的 reason 是 `checkpoint:<id>`，而 `checkpoint` 这个组不在白名单里，坐标也对不上白名单里的点（差几十米），所以**联机中 200 m 以外的存档点「回」不了**。这是有意的反外挂边界，本 PR 不放宽：

- 面板会按距离把远端点的「回」**置灰**，并写明「联机只能回 200 m 内的存档点，个人模式可随时回」；
- 200 m 以内照常可以回；
- 失败时不再叠加「附近还在加载」的提示，让 `rejectTravel` 给出的原因留在屏幕上。

要把存档点加进 ops 的 `private/rt/travel-sites.json` 从而实现联机远距离回点，属于反外挂边界的产品决定，不在本 PR 范围内。

## 设计与接口

### 目录（`web/src/game/checkpoints.ts`）

```ts
interface CheckpointDef {
  id: string        // 与 map-landmarks.ts 的 id 一一对应
  name: string
  glyph: string     // 印章单字
  region: string    // 中区 / 临桂 / 城西 / 城北 / 城南 / 城东 / 东拓
  x: number; z: number   // 世界坐标（米），必须是可站面
  yaw?: number      // 落地朝向（弧度）
}
```

- `checkpoints`：全部 55 处（中区 11 + 全域 44）。
- `CHECKPOINT_IDS`：唯一 id 列表，**白名单只由这里生成**，不允许在别处手写第二份。
- 新增/移动存档点时只改这个文件，`web/src/game/checkpoints-state.ts` 的 `VALID_CHECKPOINT_IDS` 自动跟随。

坐标必须落在可站面。地标原点（`map-landmarks.ts`）常落在江心、山体、隧道或建筑内部，**不能直接拿来当坐标**；本目录的坐标是以真实地标坐标为起点取最近道路顶点、再用 `walker.enter()` 实跑校准的结果。

### 存档字段（`LocalSaveV1.checkpoints`）

```ts
interface CheckpointsSaveBlock {
  records: {id: string; at: number}[]   // 按记录时刻升序，上限 16
  activeId: string | null               // 当前活跃点
  removed: Record<string, number>       // 删除墓碑：id → 删除时刻
}
```

- 随 `glol.save.v1` 走既有云存档 `/api/me/save` 与离线合并，不需要新接口。
- **墓碑**用于删除：合并时「墓碑比记录新」就丢弃该记录，否则在 A 设备删掉的点会被云端旧记录合并回来。
- `sanitizeCheckpoints` 丢弃未知 id、非法时刻、已被删除的记录，并裁剪到 16 条上限；云端 payload 预算（64 KiB）内。
- 重记一个点会清掉它的墓碑（`withRecordedCheckpoint`），避免刚记完又被自己的旧墓碑删掉。

### 世界层（`web/src/play/checkpoint-world.ts`）

- 一个 `InstancedMesh` 立柱承载全部碑座，每点一枚 Sprite 碑牌；碑牌只在 300 m 内显形，按瓦片地面网格采样贴地。
- 实例矩阵每帧重排，因此 `frustumCulled = false`：three 的 `boundingSphere` 只在首次视锥检测时算一次并缓存，走远后整批会被误剔除。
- 瓦片索引只在挂载时建一次（`chunkIndex`），不做每帧线性查找。
- 拍照、无人机、面板打开时不触发记录（不干扰出片和操作）。

### 与主循环的关系

`play/index.ts` 的 `tick()` 每帧调用 `checkpointWorld.tick(dt)`，不新增动画循环。复位与重进的落地都复用 `main.walkTo → walk.enter` 的既有传送流程，不直接改 walker 坐标。

## 约束

- **代码必须放在 `web/src/` 内**：CI 的 `route-perf / measure` 只构建 `web/`，根 `lib/` 取的是 main 上的旧版本；
  新增在 `lib/` 的文件会导致那边构建失败（`Could not resolve "../../../lib/..."`）。存档点目录与状态逻辑因此放在
  `web/src/game/`，而不是 `lib/`。
- **坐标必须可站**：新增点先跑 `node scripts/check-checkpoint-spawn.mjs`，要求全部 PASS（落地偏移 < 3 m）。
- **上限 16 条**：超出按时间淘汰最旧，避免云存档膨胀。
- **联机远点受限**：联机中只有 200 m 内的存档点能「回」，超出会被 `net.ts` 当场拒绝（`checkpoint:` 组不在 `travel-sites` 白名单里）。面板会把远端点的「回」置灰并说清原因；不放宽白名单。
- **不做**：不在存档点做商店/任务/奖励；不新增独立存档文件（复用 `glol.save.v1`）。
- 碑牌与面板的视觉（图标、手机布局、远看是否穿墙）归设计侧统一调整。

## 验收

```sh
npm run test:checkpoints            # 单测：目录单一数据源、墓碑不复活、消毒、save 接线、面板
node scripts/check-checkpoint-spawn.mjs   # 真浏览器逐个落地；只验当前世界包覆盖到的点，范围外的会 SKIP 并提示"部分验证"
node scripts/verify-checkpoints.mjs       # 端到端：自动记录、面板、「回」、复位、重进、删除、手机档
```

通过标准：

- 单测全绿（含「删除后与云端合并不复活」）；
- `check-checkpoint-spawn` 对被覆盖到的点全部 PASS（`RESULT ok`）。**注意**：开发世界包（`npm run world:dev`）只有市中心，
  全城 55 点里只有十来个在范围内，其余会 SKIP 并输出「部分验证」；全城可落地性必须在完整世界包环境里复跑这条命令才算数。
  另外这条检查只能证明「能落地」，不能证明「位置合理」——坐标本身就是用 `walker.enter()` 反推校准的。
- `verify-checkpoints` 输出 `RESULT ok`，且「重进落在活跃存档点」「复位回到活跃存档点」两项断言的是**落地坐标**（25 m 内），不只是存档字段；
- 0 pageerror。
