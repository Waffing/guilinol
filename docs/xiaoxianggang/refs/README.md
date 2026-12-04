# 小香港地下商业城实拍参考图库与材质对照清单

> 状态：记录
> 负责范围：小香港 20 张实拍参考图的来源清单，以及 4 组材质与实拍同角度对照图
> 代码入口：`web/src/xiaoxianggang/look/`、`scripts/xiaoxianggang/shoot-xxg-refs.mjs`
> 最后核对：2026-12-04

> **位置**：`docs/xiaoxianggang/refs/`
> **对应代码**：[web/src/xiaoxianggang/look/](../../../web/src/xiaoxianggang/look)
> **清单数据**：[manifest.json](manifest.json)

本目录归档 **20 张**经人工视觉逐图核验的小香港地下商业城及中心广场实拍照片（小红书 18 张 + 携程 2 张），并附 **4 组**直接由 `createXiaoxianggangMaterials()` 与 `applySignAtlasRect()` 在 Three.js WebGL 实景渲染的同角度材质对照图，用于约束地下商业城地砖、吊顶灯带、店铺招牌与波纹卷帘门的配色、字体与质感基准。

---

## 一、材质与实拍同角度对照（4 组）

| 组别 | 对照图 | 对标实拍原图 | 检验材质与图集槽位 | 一致性校核要点 |
| :---: | :--- | :--- | :--- | :--- |
| 01 | [compare-01-corridor-floor-ceiling.jpg](compare-01-corridor-floor-ceiling.jpg) | [11-corridor-main-hallway-wide.jpg](11-corridor-main-hallway-wide.jpg)<br>[12-corridor-terrazzo-yuyu-jiulin.jpg](12-corridor-terrazzo-yuyu-jiulin.jpg) | `floorTerrazzo` / `floorRenovated`<br>`ceilingGrid` / `lightStripCool`<br>`safetyExit` | 水磨石骨料颗粒与 600mm 深灰分格缝、翻新浅米灰石纹地砖、`2×2` 方灯矩阵吊顶嵌灯、5200K 顶槽灯带与绿底 `安全出口 EXIT` 吊牌 |
| 02 | [compare-02-storefront-signage-b181-yilian.jpg](compare-02-storefront-signage-b181-yilian.jpg) | [15-shop-boutique-b181-queenshan.jpg](15-shop-boutique-b181-queenshan.jpg)<br>[16-shop-stall-yilian-mid12.jpg](16-shop-stall-yilian-mid12.jpg) | `wallBoutiquePink` / `storefrontGlass`<br>`lightStripWarm`<br>`boutiqueB181` / `stallYilianMid12` / `atriumTiaodiao` | `QUEEN .SHANSHAN.` + 右上 `B181` 门牌与柔粉灰框、3400K 暖白橱窗灯带、`依莲 yilian / 中区12号` 奶白背光招牌、微青透光橱窗玻璃 |
| 03 | [compare-03-portal-sign-17-18.jpg](compare-03-portal-sign-17-18.jpg) | [06-portal-18-market-sign-steps.jpg](06-portal-18-market-sign-steps.jpg)<br>[07-portal-17-gold-sign-stairs.jpg](07-portal-17-gold-sign-stairs.jpg) | `stairGranite` / `skylightGlass` / `globeLamp`<br>`portal18Navy` / `portal17Gold` | 18 号出入口海军蓝底白金字与 17 号金属金铜底朱红主字 `小香港商业城 Xiao Xiang Gang Commercial Market`、防滑花岗岩石阶、乳白球灯与天窗玻璃 |
| 04 | [compare-04-vintage-alley-shutter.jpg](compare-04-vintage-alley-shutter.jpg) | [20-alley-vintage-hk-street-sign.jpg](20-alley-vintage-hk-street-sign.jpg)<br>[19-alley-retro-discount-racks.jpg](19-alley-retro-discount-racks.jpg) | `rollerShutterSilver` / `rollerShutterCream`<br>`alleyHkStreet` / `discountTag19..49` / `boutiqueJiulin` | 宝蓝底白字 `小香港 · 港街 FASHION 韩国女装`、红黄 `¥19/¥29/¥39/¥49` 特价吊牌、银灰与米灰横向波纹卷帘门（法线起伏、锁孔、底胶条） |

---

## 二、20 张实拍图逐张来源清单

| 序号 | 文件名 | 分类 | 分辨率 / 大小 | 平台 | 原帖标题 | 原帖 URL | 原图 URL |
| :---: | :--- | :--- | :---: | :---: | :--- | :--- | :--- |
| 01 | `01-surface-glass-pyramid-exterior.jpg` | 地上地标 | `1080×1439` / `252 KB` | xiaohongshu | 依旧市井喧嚣的桂林“小香港” | https://www.xiaohongshu.com/explore/6aa555e6000000001001d9eb | https://sns-webpic-qc.xhscdn.com/202611251523/f7e3f1bdc691f123f6341d3a7857821c/1040g00832514ul71ju6g5pa3i35j8r0sgh1bfeo!nd_dft_wlteh_webp_3 |
| 02 | `02-surface-central-square-aerial.jpg` | 地上区位 | `1080×810` / `445 KB` | ctrip | 桂林中心广场与桂林市体育馆中轴航拍全景（携程） | https://you.ctrip.com/sight/guilin28/108723.html | https://dimg04.c-ctrip.com/images/0104012000ijeyjrqB841_W_1080_0_Q80.jpg |
| 03 | `03-surface-plaza-pyramids-bagui.jpg` | 地上广场 | `1080×810` / `156 KB` | ctrip | 中心广场小香港玻璃金字塔采光顶与西望八桂大厦（携程） | https://you.ctrip.com/sight/guilin28/108723.html | https://dimg04.c-ctrip.com/images/0106x120008ifah6fD886_W_1080_0_Q80.jpg |
| 04 | `04-skylight-pyramid-interior-stairs.jpg` | 采光顶内景 | `1080×1439` / `345 KB` | xiaohongshu | 依旧市井喧嚣的桂林“小香港” | https://www.xiaohongshu.com/explore/6aa555e6000000001001d9eb | https://sns-webpic-qc.xhscdn.com/202611251523/4b692ffff0a437e099a79a9ca924c139/1040g2sg32514meubji8g5pa3i35j8r0suqhi43o!nd_dft_wlteh_webp_3 |
| 05 | `05-skylight-landing-stairs-globes.jpg` | 采光顶内景 | `1080×1439` / `366 KB` | xiaohongshu | 依旧市井喧嚣的桂林“小香港” | https://www.xiaohongshu.com/explore/6aa555e6000000001001d9eb | https://sns-webpic-qc.xhscdn.com/202611251523/fb91bde0ede6758b8032975dd979c52d/1040g00832514ulqoju605pa3i35j8r0shmq4278!nd_dft_wlteh_webp_3 |
| 06 | `06-portal-18-market-sign-steps.jpg` | 下沉入口 | `1080×1439` / `300 KB` | xiaohongshu | 依旧市井喧嚣的桂林“小香港” | https://www.xiaohongshu.com/explore/6aa555e6000000001001d9eb | https://sns-webpic-qc.xhscdn.com/202611251523/cae4af5a4eef678b62c34ba904d26805/1040g2sg32514meubjicg5pa3i35j8r0sh5u1u8g!nd_dft_wlteh_webp_3 |
| 07 | `07-portal-17-gold-sign-stairs.jpg` | 下沉入口 | `1080×1440` / `337 KB` | xiaohongshu | 桂林学院大四桐桐学姐 昨天 19:50 3 | https://www.xiaohongshu.com/explore/6b0579f7000000002b01a3ab | https://sns-webpic-qc.xhscdn.com/202611251523/dedc11d74f9963d8330d6819dff6f149/1040g2sg327v1bhgpmqd04ak52rhdbg934tu0dpo!nd_dft_wlteh_webp_3 |
| 08 | `08-portal-10-glass-gallery-entry.jpg` | 下沉入口 | `1080×1440` / `226 KB` | xiaohongshu | 桂林！！这里太好逛了！！ | https://www.xiaohongshu.com/explore/69edc7050000000023004b97 | https://sns-webpic-qc.xhscdn.com/202611251523/c27e3b77a2b250baa9dc7895f92428e9/1040g00831vdsl574ia005p91rnlp2rkdgn2emf8!nd_dft_wlteh_webp_3 |
| 09 | `09-portal-escalator-glass-arch-up.jpg` | 扶梯入口 | `1080×1439` / `364 KB` | xiaohongshu | 依旧市井喧嚣的桂林“小香港” | https://www.xiaohongshu.com/explore/6aa555e6000000001001d9eb | https://sns-webpic-qc.xhscdn.com/202611251523/d0ebc6316af455a975b4758689de8260/1040g2sg32514meubjid05pa3i35j8r0svcogjmo!nd_dft_wlteh_webp_3 |
| 10 | `10-portal-escalator-hall-welcome.jpg` | 扶梯门厅 | `1080×1439` / `399 KB` | xiaohongshu | 依旧市井喧嚣的桂林“小香港” | https://www.xiaohongshu.com/explore/6aa555e6000000001001d9eb | https://sns-webpic-qc.xhscdn.com/202611251523/c46aff2625e050c14d5c77cee7b8b95e/1040g2sg32514meubjidg5pa3i35j8r0s9cpgir8!nd_dft_wlteh_webp_3 |
| 11 | `11-corridor-main-hallway-wide.jpg` | 地下主通道 | `1080×1441` / `291 KB` | xiaohongshu | 桂林 “小香港” 现在还值得逛吗？ | https://www.xiaohongshu.com/explore/6936a746000000000d03eb56 | https://sns-webpic-qc.xhscdn.com/202611251523/716bc2e0c8957cc3f2ca31c2a7ca726a/notes_pre_post/1040g3k831pr24ng2l2705n2lem54g4ttdljsim0!nd_dft_wlteh_webp_3 |
| 12 | `12-corridor-terrazzo-yuyu-jiulin.jpg` | 地下走廊 | `1080×1440` / `486 KB` | xiaohongshu | 桂林！！这里太好逛了！！ | https://www.xiaohongshu.com/explore/69edc7050000000023004b97 | https://sns-webpic-qc.xhscdn.com/202611251523/bf80c2a78b62230832469cdc89908c1d/1040g00831vdsl574ia1g5p91rnlp2rkd46j98vg!nd_dft_wlteh_webp_3 |
| 13 | `13-corridor-everyday-shops-1987.jpg` | 日常走廊 | `1080×1439` / `278 KB` | xiaohongshu | 依旧市井喧嚣的桂林“小香港” | https://www.xiaohongshu.com/explore/6aa555e6000000001001d9eb | https://sns-webpic-qc.xhscdn.com/202611251523/17da22d38010d6b872a9097d3ecdfad7/1040g2sg32514meubji805pa3i35j8r0s4qrubu0!nd_dft_wlteh_webp_3 |
| 14 | `14-atrium-renovated-rest-area.jpg` | 翻新中庭 | `1080×1439` / `293 KB` | xiaohongshu | 依旧市井喧嚣的桂林“小香港” | https://www.xiaohongshu.com/explore/6aa555e6000000001001d9eb | https://sns-webpic-qc.xhscdn.com/202611251523/5174ba759b3a58160f355528333b78a8/1040g00832514uli3ju6g5pa3i35j8r0ser6oi6o!nd_dft_wlteh_webp_3 |
| 15 | `15-shop-boutique-b181-queenshan.jpg` | 精品橱窗 | `1080×1440` / `330 KB` | xiaohongshu | 藏在桂林小香港地下商业街的宝藏小店 | https://www.xiaohongshu.com/explore/6a609188000000000f03dbfa | https://sns-webpic-qc.xhscdn.com/202611251523/d5e9fdc2ba35795ff0fd374dc2c9cd8e/notes_pre_post/1040g3k8322tvujd67k405ort20j7r1or308gec0!nd_dft_wlteh_webp_3 |
| 16 | `16-shop-stall-yilian-mid12.jpg` | 中区档口 | `1080×1439` / `303 KB` | xiaohongshu | 依旧市井喧嚣的桂林“小香港” | https://www.xiaohongshu.com/explore/6aa555e6000000001001d9eb | https://sns-webpic-qc.xhscdn.com/202611251523/876a7fc3c744fd2748d335492d5f39bc/1040g2sg32514meubji705pa3i35j8r0s3ljvu90!nd_dft_wlteh_webp_3 |
| 17 | `17-shop-boutique-zhencai-floral.jpg` | 精品女装 | `1080×1439` / `298 KB` | xiaohongshu | 依旧市井喧嚣的桂林“小香港” | https://www.xiaohongshu.com/explore/6aa555e6000000001001d9eb | https://sns-webpic-qc.xhscdn.com/202611251523/e135478eec90834edce31fc45c0116c1/1040g2sg32514ulcfjok05pa3i35j8r0s5o4ha2g!nd_dft_wlteh_webp_3 |
| 18 | `18-shop-interior-boutique-browsing.jpg` | 店内实景 | `1440×1080` / `373 KB` | xiaohongshu | 桂林！小香港疯狂购物的一天！ | https://www.xiaohongshu.com/explore/6a76084b00000000330314a0 | https://sns-webpic-qc.xhscdn.com/202611251523/f1ccd7d5df0e776a1a061e247c84c970/notes_pre_post/1040g3k8323isc22k7ucg5p91rnlp2rkd6832oro!nd_dft_wgth_webp_3 |
| 19 | `19-alley-retro-discount-racks.jpg` | 市井淘货区 | `1080×1441` / `487 KB` | xiaohongshu | 桂林 “小香港” 现在还值得逛吗？ | https://www.xiaohongshu.com/explore/6936a746000000000d03eb56 | https://sns-webpic-qc.xhscdn.com/202611251523/9057f85bee837e3999bbe44d509071d5/notes_pre_post/1040g3k831pr24ng2l2cg5n2lem54g4ttdpbrsf8!nd_dft_wlteh_webp_3 |
| 20 | `20-alley-vintage-hk-street-sign.jpg` | 复古招牌区 | `1080×1441` / `318 KB` | xiaohongshu | 桂林 “小香港” 现在还值得逛吗？ | https://www.xiaohongshu.com/explore/6936a746000000000d03eb56 | https://sns-webpic-qc.xhscdn.com/202611251523/dc908b26de45b0f00f3f758e7732abc1/notes_pre_post/1040g3k831pr24ng2l2a05n2lem54g4ttdruo5jo!nd_dft_wlteh_webp_3 |
