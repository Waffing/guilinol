## 一院两馆：临桂，不是老城漓江剧院

- [桂林大剧院外景](https://commons.wikimedia.org/wiki/File:桂林大剧院.jpg)、[桂林图书馆外景](https://commons.wikimedia.org/wiki/File:桂林图书馆.jpg)、[桂林博物馆外景](https://commons.wikimedia.org/wiki/File:桂林博物馆.jpg)：分别用于辨认三座主体；非测绘图，不用于确定标高。
- [广场](https://commons.wikimedia.org/wiki/File:桂林一院两馆广场.jpg)、[风雨廊桥](https://commons.wikimedia.org/wiki/File:桂林一院两馆风雨廊桥.jpg)：区分建筑间的公共空间与水上通道。未将实拍照片作纹理或入库。
- [OSM 南侧剧院](https://www.openstreetmap.org/way/709858271)、[东侧图书馆](https://www.openstreetmap.org/way/709858273)、[西北博物馆](https://www.openstreetmap.org/relation/9874260)：轮廓、方位与内院。平面摘自 © OpenStreetMap contributors（ODbL），按 `pipeline/common.py` 投影，以 `(-14020,3600)` 为原点，本地单位米。四条步道保留 OSM way 键。
- 中央水池保留基准世界的水位；不在建筑外框内放整个场区的盒碰撞。建筑高度、屋顶退台和立面分带是示意，不是测绘还原。未核实精确屋脊、入口开间和夜灯分布。
- 生成前将 `world-24e2b60b5bf5` 解压到 `public/world`，执行 `uv run --locked python pipeline/pack_landmarks.py lingui_culture`（原生 `gltfpack`）。未发布世界包。

外墙与屋顶用 `culture_opaque`，顶点色从生成器 `PALETTE` 的 stone、roof 两项转换；窗带单独使用 `culture_curtain_glass`。近景水面镜像保留建筑轮廓，不重复绘制窗带。滨水铺装由叠加脚本写入 GL04 原生步道批次，不占地标材质槽。`views/plaza.jpg` 为本地叠加后的广场全景。
