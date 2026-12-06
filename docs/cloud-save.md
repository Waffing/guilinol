# 存档与云存档

> 状态：现行
> 负责范围：本地存档 `glol.save.v1` 的 schema、版本迁移和异常处理，以及登录玩家与服务端 `player_saves` 的同步、冲突规则
> 代码入口：`lib/save-schema.ts`、`web/src/game/save.ts`、`web/src/game/cloud-session.ts`、`lib/cloud-save.ts`、`scripts/test-save-schema.mjs`、`scripts/fixtures/saves/`、`scripts/verify-cloud-save.mjs`
> 最后核对：2026-12-05

玩家进度（钱、拥有物、任务进度、各玩法块）存在浏览器 `localStorage['glol.save.v1']`；登录后同一份 JSON 同步到 `player_saves.payload_json`。本文写给要改存档字段、读存档或排查"存档丢了"的人。

## 存档 schema

存档顶层有 `schemaVersion`，当前为 **2**（`lib/save-schema.ts` 的 `SAVE_SCHEMA_VERSION`）。

| 版本 | 时间 | 结构 |
|---|---|---|
| v1 | 2026-11-21 之前 | `{money, owned, spotsFound, missionsDone, updatedAt}`，没有 `schemaVersion` 或为 1；部分任务分支把领奖记录写在顶层 `spotsClaimed`、`firstClearClaimed`、`missionHistory` |
| v2 | 2026-11-21（IDOK-122）起 | v1 的键名不变，另有 `wardrobe`、`garage`、`economy`、`saveMeta` 和各玩法块 |

v2 的顶层字段登记在 `SAVE_V2_FIELDS`（字段 → 加入时间与来源，可缺省的标 `optional`）：

| 字段 | 加入 | 说明 |
|---|---|---|
| `money`、`owned`、`spotsFound`、`missionsDone`、`updatedAt` | v1 | 钱（整数元，0–99,999,999）、拥有物、已发现景点、已完成任务、客户端毫秒时间戳 |
| `wardrobe`、`garage`、`economy`、`saveMeta` | IDOK-122 | 衣柜、个人电动车、领奖与流水（`txHistoryRing` 最多 64 条）、同步元数据 |
| `glol.avatar.v1` | IDOK-136 | 角色外观，可缺省 |
| `packs` | IDOK-289 | 烟盒，可缺省 |
| `fishing` | IDOK-337 | 钓鱼，可缺省 |
| `achievements` | IDOK-643 | 成就，可缺省 |
| `cards` | 牌局 | 可缺省 |
| `onboarding` | IDOK-903 | 新手引导；没有这个块 = 老玩家 |
| `checkpoints` | IDOK-501 | 存档点，可缺省；玩法已于 IDOK-1100 撤除，字段仅兼容保留 |

各玩法块的细节结构由各自的 `read*` / `sanitize*` 函数定义（如 `web/src/fishing/save-block.ts`），`lib/save-schema.ts` 只约束共用骨架。

## 读取流程

任何来源的存档按同一顺序处理：

1. **识别版本**：`detectSaveVersion`。非对象（数组、`null`、损坏 JSON）不是存档。
2. **结构迁移**：`migrateSave` 按 `SAVE_MIGRATIONS` 从起始版本逐级执行到最新版本。每一步是纯函数，不改入参。现有一步：v1→v2 把顶层别名并入 `economy.claimedSpotBounties` / `claimedMissionFirstClear` / `missionHistory`。
3. **逐字段清洗**（仅客户端）：`sanitizeSave` 先调 `migrateSave`，再补默认值、裁剪越界数值、去重、丢弃未知字段；`owned` 里的个人电动车补进 `garage`。车辆的 `ownedVisualIds`（已拥有外观，IDOK-1115）缺省时按出厂外观、当前外观和本地流水里只能装在这辆车上的 `ebike_visual:<id>` 回填，之后只认该字段。清洗结果再清洗一次不变（幂等）。

异常处理：

| 情况 | 客户端 | 服务端 |
|---|---|---|
| JSON 损坏或不是对象 | 原文备份到 `glol.save.v1.corrupt`，重置为默认存档并提示，不白屏 | 读取时当作没有存档 |
| 缺字段、类型错误、数值越界；清洗时抛错 | 补默认值或裁剪，照常进入游戏；清洗抛错按损坏处理 | 写入时 `checkSaveV2` 拒收（400） |
| 版本比当前新（如旧标签页读到新版本） | 尽力按当前结构读取，原文备份到 `glol.save.v1.newer` | 写入时拒收 |
| 超过 64 KiB | 本地能读；未知字段和超长流水被清洗掉 | 请求体或结果超过 65,536 字节返回 413 |
| 旧 `glol.stamps` | 首次加载并入 `spotsFound`，不删旧键、不补发奖励 | — |
| 没有 `money` 的行（线上有只存头像和衣柜的老行） | — | `GET` 返回 `save: null` |

服务端读到老版本的行时，`GET` 返回迁移后的结果，但不回写数据库；下一次客户端写入时以最新版本保存，`player_saves.schema_version` 记录写入时的版本。

## 新增或修改存档字段

任何改存档字段的 PR 必须同时提交迁移规则和测试样本，否则 `npm run test:save` 失败：

- **新增带默认值的可选字段**（最常见）：不升版本。
  1. 在 `lib/save-schema.ts` 的 `SAVE_V2_FIELDS` 登记字段和来源 issue；
  2. 在 `sanitizeSave` 里读取并给默认值，老存档没有这个字段也能读；
  3. 更新 `scripts/fixtures/saves/v2-current.json`，让它包含新字段；
  4. 在 `scripts/test-save-schema.mjs` 加一条断言，证明老样本读出后新字段为默认值、新样本的值不丢。
- **改名、改含义、改单位、删除字段**：升版本。
  1. `SAVE_SCHEMA_VERSION` 加 1，新增 `SaveV<n>` 类型、`SAVE_V<n>_FIELDS` 登记表；
  2. 在 `SAVE_MIGRATIONS` 加 `n-1 → n` 一步纯函数；
  3. 把当前的 `v<n-1>-current.json` 保留为历史样本，新增 `v<n>-current.json`；
  4. `checkSaveV2` 换成新版本校验。已打开的旧标签页还会提交旧版本，服务端写入时先用 `migrateSave` 升级再校验，不要直接拒收旧版本。
- 不要在迁移里改业务数值（钱、奖励金额）；数值规则改动走服务端结算。

`lib/` 和 `web/` 之间的约束：`lib/save-schema.ts` 被服务端和客户端同时引用。性能门禁只用 PR 的 `web/` 和 main 的 `lib/` 构建，所以**新增 `lib/` 文件后，客户端开始引用它的改动要等 `lib/` 合并后另开 PR**。

## 测试样本

`scripts/fixtures/saves/`：

| 前缀 | 来源 |
|---|---|
| `prod-v2-*.json` | 2026-12-05 从线上 `player_saves` 按"顶层字段 + economy 字段"组合各取一份（共 10 种形状，覆盖每个字段加入前后的存档）。UUID 已替换为确定性假值，不含账号、昵称、邮箱 |
| `v1-*.json` | 按 v1 结构构造：`v1-plan2` 为原始五字段，`v1-aliases` 带顶层别名 |
| `v2-current.json` | 当前全部字段（含存档点、新手引导） |
| `bad-*` | 异常样本：截断 JSON、数组根、`null`、缺字段、类型全错、钱溢出、版本比当前新 |

超大样本在测试里由 `v2-current.json` 生成（> 64 KiB）。

## 登录存档同步

登录后，客户端将 `glol.save.v1` 同步到 `player_saves` 表。游客继续只写本地。每次登录先读取云端；游戏写档后合并发请求，恢复联网、窗口重新获得焦点以及前台每 30 秒也会检查。相同设备切换账号时缓存按用户 ID 隔离，以便保留尚未上传的改动。

同一存档按客户端毫秒时间戳 `updatedAt` 整份取新，不把两份余额或奖励相加；平局取服务器已有的版本。**钱以服务端钱包为准**（IDOK-934）：同步前先把本地账本交给 `POST /api/economy/settle` 结算，服务端返回和保存的存档 `money` 一律是钱包余额，客户端提交的 `money` 不生效；游客余额登录时按规则折算。见 [服务端权威经济](economy.md)。`GET /api/me/save` 返回 `save`（可以是 `null`）和 `revision`。PUT 以 `If-Match: "<revision>"` 提交，版本冲突重新读取；两种请求都要求有效会话和匹配的 `X-Save-Owner`。限制 64 KiB；早于云端的写入不更新数据库。头像仍由 `/api/me/avatar` 管理，两条写入路径共用同一个版本号。

## 验收

```sh
npm run test:save          # schema、迁移、全部样本、异常样本、/api/me/save 读写（不需要数据库），约 1 s
npm run verify:cloud-save  # 浏览器 + 临时 PostgreSQL 的端到端同步
```

`npm run test:save` 已包含在 `npm test` 里，并由 GitHub Actions「Save schema」在每个 PR 上运行。

`npm run verify:cloud-save` 需要 Docker、本机已有 `postgres:16-alpine` 镜像及 Playwright Chromium。脚本只启动绑定回环地址的临时 PostgreSQL，使用项目迁移、生产数据库适配器和实际会话处理器，结束后移除容器，不访问生产数据库。
