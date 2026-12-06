# 新手引导与 Guilin Pass

> 状态：现行
> 负责范围：新角色入场动画之后的三步引导（柜台领 Guilin Pass → 门口 → 龟龟打车首单免费）、新手存档块
> 代码入口：`web/src/onboarding/`、`web/src/airport-hall/guide-path.ts`、`web/src/mp-travel.ts`
> 最后核对：2026-12-06

新角色捏完人第一次进城，看完入场影片（`web/src/intro/`，见 [intro.md](intro.md)）后出生在两江机场到达厅（`web/src/airport-hall/`），接着走这套引导。Guilin Pass 就是原来的「市民卡」，只改了叫法，接口和扫码链接不变（见 [citizen.md](citizen.md)）。

## 怎么用

1. **领卡**：顶部步骤卡「1/3 领取 Guilin Pass」，地上一条青色箭头线从 2 号转盘引到「旅客服务」柜台。走到柜台前出现「F 领取 Guilin Pass」键（手机点这个键），卡面从柜台递出、盖「桂」印、收进右上角菜单（背包入口）。
2. **到门口**：箭头线改引到 3 号门（`HALL_TAXI_DOORS`），出门就是上客区。
3. **打车进城**：步骤卡「3/3 叫龟龟打车进城」，按 H 或点「叫龟龟打车」。上车后地图已预选十字街，订单写「新手首单免费」。到站后步骤卡显示「欢迎来到桂林」，5 秒后消失，引导结束。

- 引导期间入场动画的循环版 BGM（`public/audio/intro/loop.*`）按环境音量的 32% 小声循环，上车（打车 `boarding`）时淡出。
- 步骤卡上的「跳过」随时结束引导；没领卡的话，之后进到达厅仍会在柜台给出领取键（`counter` 模式，没有步骤卡和音乐）。
- 联机同样适用：引导、地面线、卡面动画都是本机演出。

## 入场落点和回落

- 新角色在个人模式和联机模式都落在 T2 3 号门外（`airportArrival`），随后进到达厅 2 号转盘旁（`aptHall.enter('spawn')`），引导这时才开始。
- 联机时落点要服务端认可（`web/src/mp-travel.ts`）：落地前 `claimCreatorArrival()` 登记一次声明。还没连上的，`join` 带 `arrival:'creator'` 和当前位置；已经在线的，走普通 `travel`（`reason:'creator'`，站点 `creator:airport`）。服务端只给「这次连上时还没有联机存位」的账号放行一次，限 10 分钟；地图和航班传送不能借用 `creator:*` 站点。`creatorVerdict()` 等结果，最多 15 秒。
- 引导和它的循环 BGM 只在确认之后开始；回落时不开始引导，也不写 `onboarding` 存档块，并且弹 toast 说明原因：
  - 联机拒绝：服务端把人放回联机存位或出生点，提示「联机服务没有确认机场落点…」；
  - 机场落地失败：改落中心广场（`walkConfig.gate`）；
  - 到达厅加载失败：留在 3 号门外；
  - 联机 15 秒内没有答复：跳过引导。之后才放行的，人还在门口附近就补开引导。
- 引导已经开始后换模式（`leaveLocation`）或回到标题（`glol:title-open`）：`newcomer.abort()` 立即停 BGM、结束引导，不留柜台提示；存档块保持原样。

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
npm run test:mp-travel     # creator:airport 站点匹配、声明确认/拒绝/超时（需私有覆盖层）
```

浏览器全流程（QA 树，需私有覆盖层）：新角色 → 到达厅步骤卡和导航线 → 柜台按 F 领卡 → 出门 → 叫车预选十字街、订单显示「新手首单免费」→ 到站余额不变 → 第二单正常扣费。
