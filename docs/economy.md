# 服务端权威经济

> 状态：草案
> 负责范围：钱、物品所有权、任务奖励、成就奖励由谁裁定，结算规则、结算接口和金额流水
> 代码入口：`lib/economy.ts`、`scripts/test-economy.mjs`
> 最后核对：2026-12-05

网上桂林的钱和物品由服务端说了算：客户端照常本地记账保证手感，但只"报告行为"，服务端按规则裁定后入账，云存档里的余额以服务端为准。本文档给改动经济、商店、任务奖励、成就的开发者用。IDOK-934 分几个 PR 落地，本文档随之从草案改为现行；目前已合并的是共用规则 `lib/economy.ts`。

## 权威范围

| 归服务端裁定 | 留在客户端 |
|---|---|
| 余额、每笔金额变动 | 位置、动画、镜头 |
| 背包物品、车辆、服装所有权 | 装备搭配、显示设置 |
| 任务完成与奖励、首通 | 任务过程（计时、洒汤、导航） |
| 成就奖励、排行 | 成就进度展示 |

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
  - 金额不超过 `missionPayoutCap`：首通或重复的基础赏金 + 满汤奖励；米粉含骑手补贴 ×1.3；出租加计价上限（登记里程 × 0.08 元/米 + 各段限时 × 0.1 元/秒）。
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

### 游客与期初余额

- 游客的钱只在本地。登录合并时，本地比起始资金（200 元）多出来的部分按 `guestMergeCredit` 折算入账，最多 2000 元，每个账号一次。
- 现有云存档按 `openingBalance` 导入为期初余额：`money` 截到 0–99,999,999，没有游戏存档的账号按 200 元。

## 约束

- 不改经济数值（价格、奖励多少）；上表上限按现有玩法的最大单笔留余量，不影响正常收入。
- 一次 settle 最多 32 笔（`SETTLE_BATCH_MAX`）。

## 验收

```sh
npm run test:economy
```

通过标准：12 项全部通过，包括"未登记来源不能入账""任务表里所有合法奖励都不超过上限""游客合并最多 2000 元"。
