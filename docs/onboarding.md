# 新手引导与 Guilin Pass

> 状态：现行
> 负责范围：新角色入场动画之后的三步引导（柜台领 Guilin Pass → 门口 → 龟龟打车首单免费）、新手存档块
> 代码入口：`web/src/onboarding/`、`web/src/airport-hall/guide-path.ts`
> 最后核对：2026-12-04

新角色捏完人第一次进城，看完入场动画（`web/src/intro/`）后出生在两江机场到达厅（`web/src/airport-hall/`），接着走这套引导。Guilin Pass 就是原来的「市民卡」，只改了叫法，接口和扫码链接不变（见 [citizen.md](citizen.md)）。

## 怎么用

1. **领卡**：顶部步骤卡「1/3 领取 Guilin Pass」，地上一条青色箭头线从 2 号转盘引到「旅客服务」柜台。走到柜台前出现「F 领取 Guilin Pass」键（手机点这个键），卡面从柜台递出、盖「桂」印、收进右上角菜单（背包入口）。
2. **到门口**：箭头线改引到 3 号门（`HALL_TAXI_DOORS`），出门就是上客区。
3. **打车进城**：步骤卡「3/3 叫龟龟打车进城」，按 H 或点「叫龟龟打车」。上车后地图已预选十字街，订单写「新手首单免费」。到站后步骤卡显示「欢迎来到桂林」，5 秒后消失，引导结束。

- 引导期间入场动画的循环版 BGM（`public/audio/intro/loop.*`）按环境音量的 32% 小声循环，上车（打车 `boarding`）时淡出。
- 步骤卡上的「跳过」随时结束引导；没领卡的话，之后进到达厅仍会在柜台给出领取键（`counter` 模式，没有步骤卡和音乐）。
- 联机同样适用：引导、地面线、卡面动画都是本机演出。

## 设计与接口

- 存档字段 `onboarding?: {version:1, pass:'pending'|'held', ride:'pending'|'used', since:number}`（`web/src/onboarding/save-block.ts`）。
  - **没有这个字段 = 老玩家**：Guilin Pass 视为已持有，没有免费单。只有新角色出生时 `beginNewcomer()` 写入（存档已有账目、景点或任务记录的不写）。
  - 合并（`mergeCloudAndLocalSave`）只往前走：任一端 `held` 就是 `held`，任一端 `used` 就是 `used`。坏字段按已完成处理。
- `web/src/onboarding/pass.ts`：`hasPass()`、`claimPass()`、`freeRideAvailable()`、`spendFreeRide()`，都通过 `persistSaveSync` 写盘，云档照常同步。
- `web/src/onboarding/entry.ts` 的 `mountNewcomer(host)` 是 main.ts 唯一的接入点：`start()`（新角色出生后调用）、`tick(dt)`（主循环每帧）、`taxi`（传给 `createTaxiRide` 的 `newcomer` 选项）。界面在 `./guide` 懒加载。
- 龟龟打车 `TaxiOptions.newcomer`：`freeRide()` 为真时，个人模式下这一单不收费、不检查余额（游览模式本来就免费，免费单留着）；`preset()` 在引导第 3 步返回十字街；到站回调 `arrived(waived)`，`waived` 为真才记为用掉。
- 到达厅 `LazyAirportHall.setGuide(points|null)`：地面导航线（`guide-path.ts`，样式同街面导航，2 个 draw call），线路在 `web/src/onboarding/routes.ts`。
- 背包页：新角色领卡前 Guilin Pass 一行显示「未激活 · 到两江机场到达厅「旅客服务」柜台领取」。
- QA：`?verify` 时 `viewer.newcomer.start()` / `viewer.newcomer.probe` 可直接驱动。

## 约束

- 免费单和其他打车费一样在客户端存档里结算（龟龟打车现有做法），单笔最多 ¥20。
- 界面不挡屏幕中央：步骤卡在顶部居中、个人模式钱包条下方（手机在左上菜单下方），动作键在底部；领卡动画约 3.4 秒，点一下提前收起。

## 验收

```sh
npm run test:onboarding    # 存档块合并、导航线不穿柜台/座椅/隔墙、十字街坐标
```

浏览器全流程（QA 树，需私有覆盖层）：新角色 → 到达厅步骤卡和导航线 → 柜台按 F 领卡 → 出门 → 叫车预选十字街、订单显示「新手首单免费」→ 到站余额不变 → 第二单正常扣费。
