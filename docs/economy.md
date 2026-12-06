# 服务端权威经济

> 状态：现行
> 负责范围：钱、物品所有权、任务奖励、成就奖励由谁裁定，结算规则、结算接口和金额流水
> 代码入口：`lib/economy.ts`、`server/economy.mjs`、`lib/cloud-save.ts`、`server/helicopter.mjs`、`server/ownership.mjs`、`web/src/game/economy-sync.ts`、`web/src/game/cloud-session.ts`、`web/src/admin-economy.ts`、`deploy/postgres/040-economy.sql`、`scripts/test-economy.mjs`、`scripts/test-economy-server.mjs`
> 最后核对：2026-12-06

网上桂林的钱由服务端说了算：客户端照常本地记账保证手感，但只"报告行为"，服务端按规则裁定后入账，云存档里的余额以服务端钱包为准。本文档给改动经济、商店、任务奖励、成就的开发者用。

## 权威范围

| 归服务端裁定 | 留在客户端 |
|---|---|
| 余额、每笔金额变动（已上线） | 位置、动画、镜头 |
| 任务奖励与首通、成就奖励、观景点赏金（按金额裁定，已上线） | 任务过程（计时、洒汤、导航）、成就进度展示 |
| 服装、套装、电动车、改装等级的所有权（按购买流水核对，已上线） | 装备搭配、显示设置 |

## 怎么用

- **新玩法要发钱或扣钱**：仍调用钱包拥有者的命令（`web/src/game/commerce.ts` 的 `creditReward` / `applyFine` / `executePurchase`，或写入 `economy.txHistoryRing` 的同类函数），`refId` 用 `来源:引用`。发钱的来源要先登记到 `lib/economy.ts` 的 `REWARD_RULES` 或任务表，否则服务端拒绝入账（`UNKNOWN_SOURCE`），玩家下次同步时钱会消失。
- **任务奖励**：`settleMissionReward` 传 `startedAt`，会登记开始/结束时间作为证据一起提交。
- **查某个玩家的钱**：管理后台「用户与社区 → 金额流水」，输入 UID；或在用户详情点「金额流水 →」。可以冲正某一笔、加减余额（必须写原因，进流水和操作记录）。

## 数据流

```mermaid
sequenceDiagram
  participant C as 客户端
  participant S as API
  participant DB as player_wallets / player_ledger_txns
  C->>C: 本地记账（txHistoryRing），余额立即变化
  C->>S: POST /api/economy/settle 未结算的交易
  S->>DB: 逐笔 judgeTx，通过的入账，拒绝的记 player_ledger_rejects
  S-->>C: 权威余额 + 逐笔结果
  C->>S: GET/PUT /api/me/save
  S-->>C: 存档 money = 钱包余额（客户端提交的 money 被忽略）
```

`web/src/game/cloud-session.ts` 每次同步先调 `settleEconomy`（`web/src/game/economy-sync.ts`），再读写云存档。已提交的幂等键记在 `localStorage['glol.economy.acked.<账号>']`（最近 512 个）；这台设备第一次为某账号同步时，现有账本只记为基线、不重复提交（它们已体现在云存档余额里，并作为期初导入）。

## 设计与接口

### 交易

客户端每笔金额变动生成一条交易，与存档 `economy.txHistoryRing` 同形：

| 字段 | 类型 | 说明 |
|---|---|---|
| `key` | string | 幂等键，账号内唯一（存档里的 `idempotencyKey`），`[\w.:-]{1,160}` |
| `kind` | `purchase` / `service` / `fine` / `refund` / `reward` | 客户端只能提交这五种 |
| `delta` | 整数，元 | 正数入账、负数扣款，不能为 0 |
| `refId` | string | `来源:引用`，如 `mission_delivery:noodle-01`、`fishing:sale`、`outfit_item:hat-01` |
| `at` | 整数，毫秒 | 客户端记账时间，允许比服务端早 7 天、晚 5 分钟 |
| `evidence` | `{startedAt, finishedAt}`，毫秒 | 任务奖励必填 |

服务端专用种类：`opening`（期初余额）、`guest_merge`（游客合并）、`adjust`（管理员调整）、`reversal`（冲正）。

### 裁定规则（`judgeTx`）

- **扣款**（`purchase` / `service` / `fine`）：`delta` 必须为负。余额不够时，罚款扣到 0，购买和服务拒绝（`INSUFFICIENT_FUNDS`）。
- **退款**（`refund`）：不能超过同一 `refId` 已扣、未退的金额（`NO_PURCHASE` / `OVER_TX_CAP`）。
- **任务奖励**（来源 `mission_delivery` / `mission_errand` / `mission_taxi` / `mission_race` / `mission_first_clear`，引用为 `web/src/missions/*.json` 的任务 id）：
  - 金额不超过 `missionPayoutCap`：首通或重复的基础赏金 + 满汤奖励；米粉含骑手补贴 ×1.3；出租加计价上限：与客户端每段计价的上限一致，里程按登记里程 × 1.3，时间按这段里程以 40 km/h 走完的秒数，再按 0.08 元/米 + 0.1 元/秒计。
  - 用时 `finishedAt - startedAt` 不少于 `missionMinDurationMs`：沿各步直线距离 ÷ 45 m/s（`TOO_FAST`）；同一任务两次入账间隔同样不少于此值（`TOO_SOON`）。
  - 首通每个账号一次（`ALREADY_CLAIMED`）。
- **其它入账**：查 `REWARD_RULES`，键为 `来源` 或 `来源:引用`，更具体的优先：

| 键 | 单笔上限 | 每天上限 | 间隔 |
|---|---|---|---|
| `spot_bounty` | 120 | 7200 | 每个观景点一次 |
| `achievement` | 20000 | 50000 | — |
| `fishing` | 3000 | 20000 | — |
| `cards` | 5000 | 30000 | — |
| `shared_ebike_compensation` | 200 | 1000 | 10 分钟 |
| `mission_errand:mixue_staff_shift` | 180 | 5400 | 1 分钟 |
| `mission_errand:traffic_duty_jiefang` | 3000 | 15000 | 1 分钟 |

  "每天"按北京时间自然日（`shanghaiDay`）。不在表里的正数来源一律拒绝（`UNKNOWN_SOURCE`）。新玩法要发钱，先在这张表或任务表里登记。
- 余额上限 99,999,999 元，入账超过时截断。
- 更严格的检测规则不放公开仓库，服务端通过 `JudgeContext.rules` 覆盖上表或额外拦截。

### 接口

| 接口 | 说明 |
|---|---|
| `POST /api/economy/settle` | 请求体 `{txs: SettleTx[]}`，1–32 笔。返回 `{balance, results: [{key, status: 'ok' \| 'replay' \| 'rejected', delta, code?}]}`。`replay` 表示同一幂等键已处理过。格式错误整批 400 |
| `GET /api/economy/wallet` | `{balance, guestMerged}` |
| `POST /api/economy/guest-merge` | `{money}`：游客本地余额，返回 `{balance, credited}` |
| `GET /api/admin/economy/ledger?q=<uid 或账号 id>&before=<seq>` | 钱包、流水（新到旧，每页 200 笔）、最近 100 笔被拒绝的提交 |
| `POST /api/admin/economy/reverse` | `{txId, note}`：反向记一笔（余额不够扣到 0），每笔只能冲正一次 |
| `POST /api/admin/economy/adjust` | `{userId, delta, note}`：加减余额，`note` 必填 |

玩家接口都要求登录会话、同源 `Origin`（POST）和匹配的 `X-Save-Owner`。后台接口要求管理员，写操作同时写 `admin_audit`。服务端没就绪（未跑 `040-economy.sql` 或镜像里没有任务表）时返回 503 `economy_disabled`，客户端照旧只同步存档，服务端每分钟重试启用。

云存档 `GET/PUT /api/me/save`：有钱包时返回的 `save.money` 一律是钱包余额，PUT 里的 `money` 被替换成钱包余额再存。直升机票（`server/helicopter.mjs`）直接从钱包扣，幂等键 `heli:<票号>`。

### 表

| 表 | 内容 |
|---|---|
| `player_wallets` | `user_id`、`balance`（0–99,999,999）、`guest_merged`、`updated_at`（秒） |
| `player_ledger_txns` | 每笔一行：`tx_id`、`seq`（入账顺序）、`idempotency_key`（账号内唯一）、`kind`、`source`、`delta`、`balance_after`、`ref_id`、`client_at` / `server_at`（毫秒）、`actor_id`（后台操作人）、`reversal_of`、`note` |
| `player_ledger_rejects` | 被拒绝的提交：幂等键、种类、金额、`ref_id`、原因 `code`、时间 |

迁移 `deploy/postgres/040-economy.sql` 可重复执行。API 服务运行时要能读到 `web/src/missions/*.json`（任务表），读不到时结算不启用。

### 物品所有权

云存档上传时（`PUT /api/me/save`），`server/ownership.mjs` 按购买流水过滤：

| 条目 | 承认的范围 |
|---|---|
| `wardrobe.ownedPresetIds` | 默认套装 + 原云存档里有的 + 流水里 `outfit_preset:<id>` |
| `wardrobe.ownedItemIds` | 默认单品 + 原有的 + 流水里 `outfit_item:<id>` + 上面承认的套装所含单品 |
| `wardrobe.equipped` | 穿着未承认单品的槽位换回默认穿搭 |
| `garage.vehicles` | 原有车辆（按车辆 id）保留；新车辆每辆要对应一笔同车型的 `ebike_model:<车型>` 购买 |
| 车辆 `upgrades` 各项等级 | 不超过该车原有等级与流水里买过的最高等级（`ebike_upgrade:<种类>:<等级>`）中较大者 |
| 车辆 `ownedVisualIds`（已拥有外观，IDOK-1115） | 该车原有的 + 出厂外观已含的 + 流水里 `ebike_visual:<id>`；库里该车还没有这个字段时，再承认它当时外观已完整包含的商品，并把服务端流水里只能装在这一辆车上的外观补登进去 |
| `owned`、`garage.activeVehicleId` | 跟随保留下来的车辆 |

被冲正的购买不再承认，但已经存进云存档的物品不追回。服装、车辆以外的物品（香烟包、称号、成就装饰）仍由客户端记录。服务端读不到商品目录 `web/src/game/catalog.ts` 时只核对钱、不核对物品。

### 游客与期初余额

- 游客的钱只在本地。登录合并时，本地比起始资金（200 元）多出来的部分按 `guestMergeCredit` 折算入账，最多 2000 元，每个账号一次。
- 记账时间早于该账号期初的交易（例如另一台设备上线前的账本随云存档同步过来）已经算在期初余额里，再提交时按 `replay` 返回、不入账。
- 现有云存档按 `openingBalance` 导入为期初余额：`040-economy.sql` 给有游戏存档的账号建钱包，`money` 截到 0–99,999,999，记一笔 `opening`；没有钱包的账号第一次访问时按同一规则懒建（没有游戏存档按 200 元）。

## 约束

- 不改经济数值（价格、奖励多少）；上表上限按现有玩法的最大单笔留余量，不影响正常收入。
- 一次 settle 最多 32 笔（`SETTLE_BATCH_MAX`）。

- 被拒绝的交易不会自动重交；客户端下次拉存档时余额回到服务端值，没有入账的购买对应的物品也会在上传时去掉。
- 游客期间买的服装和车辆在第一次登录合并时不带入（没有服务端购买记录）；游客余额按上面的规则折算。
- 账本环最多 64 笔：离线期间超过 64 笔，最早的会丢，丢的钱不会入账。

## 验收

```sh
npm run test:economy          # 规则单测，约 1 s
npm run test:economy-server   # 真实 Postgres（docker）+ 真实 API 处理函数，约 15 s
npm run test:ebike-visual-ownership  # 电动车外观已拥有：重复购买不收费、旧档回填、G 键预设、服务端过滤，约 2 s
```

通过标准：两项全部通过。`test:economy-server` 覆盖：迁移导入期初余额且可重复执行；提交 99,999,999 元的存档、伪造 9 种结算请求（未登记来源、超上限、无扣款退款、正数购买、重复领观景点、瞬间完成任务、缺证据、不存在的任务），服务端余额只因合法的那一笔变化；米粉 ×2、出租、夜赛按客户端算法结算后，余额 = 流水求和，每笔 `balance_after` 链条一致；游客合并最多 2000 元且只一次；后台按 UID 查到全部流水和 8 笔被拒提交，冲正、重复冲正、调整余额；直升机票从钱包扣；没买的服装、套装、电动车被去掉，改装等级被压回买过的等级，买过的保留。
