# 公交线路（IDOK-639 / IDOK-811）

> 状态：现行
> 负责范围：公交线路数据来源、生成脚本、车队模拟与客户端运行
> 代码入口：`pipeline/bus-routes/source.json`、`scripts/bake-bus-routes.mjs`、`lib/bus-fleet.mjs`、`web/src/bus/`
> 最后核对：2026-12-04

游戏里的公交按桂林现实线路跑：线路号、站序、起终点用真实数据，只保留开放区域内的部分。

## 数据来源

- 站序（双向）：piaojia.net 桂林各线页面，最后更新 2024-02-24；每条线的网址在 `pipeline/bus-routes/source.json` 的 `source`。
- 现行线路号、起终点、首末班：维基百科「桂林公交」。2 路、91 路、100 路在中心城区的走向另有桂林晚报 2026-02-15 的改道公告可对照。
- 站牌位置：OSM 2026-11 快照（219 块）。OSM 没有的站按道路、地物推定，`anchors` 里逐条写了依据；没有依据的，在前后两站之间按路程等分。

| 线路 | 现实起终点 | 游戏内 | 与现实的差别 |
|---|---|---|---|
| 1 路 | 桂林北站—鼎富大厦 | 全程 | |
| 2 路 | 叠彩山—福达农产品物流园 | 叠彩山—琴潭中隐路口 | 西段在开放区域外，截断后绕街区掉头 |
| 3 路 | 天鹅塘—长海五村 | 天鹅塘—芦笛岩 | 北段在区域外；蜈蚣山、犁头山隧道没有开挖，改走地面道路 |
| 9 路 | 天鹅塘—奇峰路东 | 天鹅塘—龙门村委 | 东南段在区域外 |
| 10 路 | 联达广场—电子科大东区 | 全程 | |
| 11 路 | 万福广场—七星公园 | 全程 | 万福广场—平山之间的站序没有查到，直达 |
| 13 路 | 电子科大东区—电子科大尧山校区 | 全程 | 现实中寒暑假定班发车，游戏里全天有车；「临时站(练车场)」不做 |
| 16 路 | 公交东环车场—园林植物园 | 全程 | |
| 24 路 | 航天工业学院南校区—信义市场 | 全程 | |
| 91 路 | 平桂西路北—解放桥 | 全程 | |
| 100 路 | 桂林北站—和平村 | 全程 | |
| 88 路 | 临桂区政府—文明路 | 全程 | 临桂区政府站位置按临政路推定 |
| 85 路 | 西城南路（飞虎林居）—和平村 | 全程 | |
| K2 路 | 临桂大道西（吾悦广场）—公交东环车场 | 全程 | |
| 65 路 | 临桂区政府—三中路（吾悦华府） | 全程 | |

「临时站」不做。首末班时间只在地图上显示，游戏里全天有车。

## 生成

世界必须是完整世界（开发世界只有市中心）。依次运行：

```
node --import tsx scripts/resolve-bus-routes.mjs <world>      # 站序 → 站牌与车道：resolved.json、extra-sites.json
uv run --locked python pipeline/bus_extra_stops.py --world <world> --osm <快照> --stops public/street-furniture/bus-stops.json
node --import tsx scripts/bake-bus-routes.mjs <world>         # 行车折线、停靠点、红绿灯：web/src/bus/routes-data.json
EDGE_TTS="uvx edge-tts" node --import tsx scripts/gen-bus-audio.mjs   # 新站名的语音
```

- 世界重烘焙后先跑 `pipeline/bus_stops.py`，再从头跑一遍；`bus-stops.json` 前 `osmRows` 行是 OSM 站牌，后面是补立的。
- 选站牌时只考虑行车方向右侧；不走没有开挖的隧道，住宅区小路和原地掉头有很高的代价。脚本会列出绕路和掉头的路段。
- 加线：在 `source.json` 加一项（站序、`code`、`name`、`hours`、`accent`），缺位置的站补 `anchors`。

## 运行

- 车数：按线路长度分配基准车队（全城预算 64 辆，最挤路段两个方向合计每公里不超过 4 辆；每条线至少 3 辆、间隔最长 20 分钟），再整体乘 3（IDOK-853：等车时间缩到原来的三分之一），现在全城 177 辆、每条线约 5–7.5 分钟一班（`bake-bus-routes.mjs` 的 `FLEET_BUDGET` / `MAX_PER_KM` / `FREQUENCY_FACTOR`）。
- 车队（IDOK-853）：`lib/bus-fleet.mjs` 是唯一的模拟，联机时跑在联机服务端（5 Hz），单人离线时浏览器跑同一份。车队只看时刻表、站点、红绿灯（`lib/bus-signals.json`，时钟 = 全服时间）、前方同向的公交车和站在车头前的玩家（最多等 6 秒）；上下车的乘客、车门口有人时多停最多 15 秒。本机的路人车流、路边停的车不进车队，所以不会再把车卡住。
- 客户端画车（`web/src/bus/follow.ts`）：跟着权威位置走，本机车流挡在前面时最多落后 33 m / 5 s，之后直接穿过去追上；车追上停站位置后才开门。玩家 420 m 内的车逐帧画，其余只记位置（站台倒计时用）。联机时红绿灯时钟对齐全服时间，看到的灯和车队用的是同一个颜色。
- 广播：服务端每 0.5 s 给每个玩家发 650 m 内的车（`t:'bus'`），每 5 s 附带全城所有车的位置；线路数据指纹（`k`）对不上的旧客户端继续用本机车队。
- 座位：车上 14 个座位，上车在空座里随机挑；位置包带 `bu = 车序号.座位号.阶段`，旁人据此把乘客画在座位上，两人撞座时后坐下的换座。
- 运营后台「公交运营」（`?view=bus`）：每条线的车辆分布、状态、准点、乘客，3 秒刷新。
- 加线、改线或世界重烘焙后重跑 `node scripts/export-bus-signals.mjs <world>` 更新 `lib/bus-signals.json`（必须是完整世界）；漏跑时 `test-bus-fleet.mjs` 会报缺配时的路口。
- 测试：`node --test scripts/test-bus-fleet.mjs`（全线跑 3 小时，`BUS_FLEET_HOURS` 可调）、`node --import tsx --test scripts/test-bus-follow.mjs`。
- 地图：`web/src/play/bus-map.ts`。公交站不受迷雾限制；点站牌显示停靠线路，点线路号只看那一条。

骑行回归 `npm run verify:ride` 使用 `?verify&busFleet=empty` 建立空公交车队。脚本会快进骑手，固定车队可避免按真实时刻运行的公交占住必经路点。公交相撞、停站和让行使用常规车队验收。
