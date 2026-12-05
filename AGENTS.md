# AGENTS.md · 网上桂林开发说明

本文件写给所有在本仓库工作的人和 AI agent（Codex、Claude、Cursor、Gemini 等）。**开工前先读完本文件**，再按"开工前必读"读对应文档。规则和代码冲突时以本文件为准；本文件过时了，就在同一个 PR 里改它。`CLAUDE.md` 只是引用本文件，不要在里面另写规则；其他工具（如 Cursor、Gemini）的规则文件同样只指向本文件。

## 项目一句话

真实地理布局的桂林第三人称 3D 开放城市（https://glol.rcpd.cc ），浏览器即开即玩，桌面和手机都要能玩。three.js 渲染、Rapier 物理，世界数据由离线管线从 OSM / Overture / DEM 烘焙成 256 m 分块，运行时流式加载。

## 目录地图

| 目录 | 内容 | 语言 |
|---|---|---|
| `pipeline/` | 离线数据管线：地形、道路、建筑、地标、路网、公交、树 → 世界包 | Python（`uv`） |
| `web/src/` | 游戏客户端：流式加载、渲染、步行/载具、交通、玩法、UI | TypeScript |
| `web/src/look/` | 画风、材质、光照、雾 | TypeScript |
| `web/src/walk/`、`drive/`、`traffic/` | 角色与载具控制、交通模拟 | TypeScript |
| `web/src/game/`、`missions/` | 游戏状态、存档、任务 | TypeScript |
| `web/src/<玩法名>/` | 副玩法：`mifen/`、`fishing/`、`drinks/`、`cards/`、`drone/`、`helicopter/` 等 | TypeScript |
| `server/` | API 服务（账号、云存档、遥测、反馈等） | Node（`.mjs`） |
| `lib/` | 前后端共用的类型和纯逻辑 | TypeScript / `.mjs` |
| `scripts/` | 构建、验收（`verify:*`）、测试（`test:*`）、审计脚本 | Node / Python |
| `deploy/postgres/` | 数据库表结构与迁移 SQL | SQL |
| `docs/` | 开发文档，索引见 `docs/README.md` | Markdown |

`raw/`、`public/world/`、`captures/`、`dist/` 是原始数据或构建产物，不提交。部分模块不随本仓库分发，见 `PRIVATE_MODULES.md`；单独 clone 无法完整构建属于预期。

## 开工前必读

| 你要做的事 | 先读 |
|---|---|
| 任何改动 | 本文件、`docs/README.md`、相关模块文档的"代码入口"一节 |
| 副玩法（进入/退出、每帧更新、资源释放） | `docs/play-modules.md` |
| 主循环、每帧逻辑、系统间调用 | `docs/game-loop.md`（主循环重构中，合并前沿用现有循环，但仍不得新增动画循环） |
| 性能相关、加新物体/新特效 | `docs/perf-budget.md`、`docs/telemetry.md`、`docs/perf-audit.md` |
| 世界数据、地标、道路、地面 | `docs/chunk-format.md`、`docs/landmark-pipeline.md`、`docs/landmarks.md` |
| 画面、材质、UI、HUD | `docs/style.md`、`docs/ui.md`、`docs/design-rules.md` |
| 玩法、任务、经济 | `docs/plan-2.md`、对应玩法文档 |
| 联机 | `docs/multiplayer.md` |

## 常用命令

```sh
npm ci                       # 安装依赖
npm run world:dev            # 下载并校验开发用世界包（旧市中心）
npm run dev                  # 开发服务器
npm run build                # 类型检查（tsc）+ 生产构建
npm test                     # 基础测试
npm run docs:check           # 文档索引、链接、头部检查
npm run perf                 # 性能采样
npm run verify:walk          # 步行回归（另有 verify:ride / verify:flight 等，见 package.json）
uv sync --locked             # 管线 Python 依赖
```

浏览器验收默认用 SwiftShader，能证明画面和逻辑，**不能证明真机性能**；性能结论要用真 GPU 或遥测数据。

## 架构规则（硬性）

1. **不新增动画循环。** 系统交给主循环的 `createGameLoop(systems)`，不要自行调用 `requestAnimationFrame` / `setAnimationLoop` 或另建调度器。注册键与执行顺序见 [主循环](docs/game-loop.md)，计时字段与[预算表 §4](docs/perf-budget.md) 同名；`main` 是整帧合计，不注册；纯 UI 小动画用 CSS。`npm run check:raf` 按白名单检查直接调用，新增调用要先说明属于哪一类并登记。
2. **物理和模拟用固定步长。** 在 `fixedUpdate(dt)` 推进模拟，`dt` 为 1/60 秒，每帧最多 6 步。展示在 `update(dt, alpha)` 读取快照并插值，不回写模拟状态。
3. **状态有唯一拥有者。** 不直接改别的系统的字段；通过拥有者的命令改：模拟中途改别人用排队命令（如 `playerCommands.knockdown`、`trafficCommands.hold`），一次性操作用拥有者导出的同步命令（如钱包的 `creditReward`、乘客座位的 `walker.passenger.board`）。所有权表和命令清单见 `docs/game-loop.md`「状态所有权」；新增核心状态先登记再写。`?debug` 下越权写入会在控制台报警，提交前 `window.__glolOwnership.violations()` 应为空。
4. **数据问题在管线修。** 地面、路沿、桥面、地标位置等错误改 `pipeline/` 或其数据文件：按地点的修补写进 `pipeline/fixes/<名字>.json`，格式和流程见 `docs/landmark-pipeline.md`「世界数据修补」。不再在 `web/src/` 新增按地点修补的运行时文件。确实只能在运行时处理的，PR 里写明原因，并登记到该文档的 C 类清单。
5. **守住帧预算。** 新增物体、特效、玩法前对照 `docs/perf-budget.md`；PR 附与 main 的性能对比，变差要说明原因。手机优先，iOS 内存最紧。
6. **大文件先拆再加。** 单文件超过 1500 行时，不要继续往里加新功能，先按"系统 + 它拥有的状态"拆出去。
7. **钱和物品不在客户端说了算。** 余额以服务端钱包为准：客户端照常调用钱包命令本地记账，交易经 `POST /api/economy/settle` 由服务端按 `lib/economy.ts` 裁定入账，云存档里的 `money` 被钱包余额覆盖。新增发钱的来源先在 `lib/economy.ts` 的 `REWARD_RULES`（或任务表）登记上限，否则服务端拒绝；服务端发起的扣费用 `server/economy.mjs` 的 `walletCharge`。反作弊检测规则不进公开仓库。见 [服务端权威经济](docs/economy.md)。
8. **模拟里的随机要可复现。** 新写的模拟逻辑（交通、NPC、任务）用带种子的随机数，不用 `Math.random()`；纯视觉抖动除外。
9. **副玩法实现统一接口。** 实现 `PlayModule`（`enter` / `exit` / `fixedUpdate` / `update` / `dispose`），进入和退出都经 `playModules`，帧由主循环给，不自己起循环；真正的清理写在 `dispose`，退出后 three.js 资源和自建 WebGL 上下文要释放干净。非副玩法确需的 `requestAnimationFrame` 在 `scripts/check-raf.mjs` 登记理由（`npm run check:raf`）。见 [副玩法模块](docs/play-modules.md)。
10. **存档字段改动带迁移和样本。** 新增、改名或删除 `glol.save.v1` 的字段，同一个 PR 里要登记 `lib/save-schema.ts`（新增可选字段登记 `SAVE_V2_FIELDS`；改名、改含义、删除要升 `SAVE_SCHEMA_VERSION` 并加迁移函数），补 `scripts/fixtures/saves/` 样本，`npm run test:save` 通过。见 [存档与云存档](docs/cloud-save.md)。

## 仓库边界

- 本仓库公开发布（BUSL-1.1）。**不得**提交：部署清单、Dockerfile、发版脚本、服务器地址、密钥或凭据、运维文档、反作弊与取证实现。这些放在私有部署仓库，对外理由统一写"确保线上环境安全"。
- 新的 SQL 迁移放 `deploy/postgres/`，文件名按现有编号递增。
- 不提交原始数据和构建产物（见 `.gitignore`）。

## 内容规则

- 没有武器、伤害、血迹、死亡；车撞行人只会躲开或摔倒后爬起。
- 不照搬任何现成游戏的名字、角色、界面、字体、音乐、地图样式；不用真实品牌的车标、店招。
- 学校范围是安静区：不放任务点、出租目的地、追捕路线，车辆不能开进校门。
- 界面必须同时适配桌面和手机，不挡屏幕中央和道路。

## 文档规则

文档是给下一个接手的人（或 agent）用的，**和代码一起改、一起审、一起合并**。

### 什么时候必须改文档

| 改动 | 要更新 |
|---|---|
| 新增或改变系统、模块、对外接口（函数、事件、网络消息、存档字段、URL 参数） | 该模块的文档；没有就新建 |
| 改变主循环顺序、状态所有权 | `docs/game-loop.md` |
| 改变世界包或分块格式 | `docs/chunk-format.md` |
| 改变性能预算、门禁规则 | `docs/perf-budget.md` |
| 新增验收命令、测试脚本 | 对应模块文档的"验收"一节 |
| 新增文档、移动或删除文档 | `docs/README.md` 索引 |
| 改变本文件里的任何规则 | 本文件 |

纯样式微调、bug 修复且不改接口的，可以不改文档。

### 怎么写

- 新文档从 `docs/_template.md` 复制，开头保留头部信息块（状态、负责范围、代码入口、最后核对）。
- 写**现在是什么样、怎么用、怎么验收**，不写开发过程和聊天记录。过程放 PR 描述或 issue。
- 必须写"代码入口"（文件路径），`npm run docs:check` 会据此提醒：改了这些代码但没动文档。
- 数字带单位；命令可以直接复制运行；中文写作。
- 调研、评审、验收记录这类一次性材料，头部状态写"记录"，放进 `docs/README.md` 的"记录"分类，之后不再维护。
- 图片放在文档同名目录下，压缩到宽 ≤ 1600 px。

### 合并前

运行 `npm run docs:check`：

- **报错（必须修）**：文档没登记到 `docs/README.md`、相对链接指向不存在的文件、新文档缺头部信息。
- **提醒（审核时看）**：改动了某文档"代码入口"下的代码，但没改该文档。确认不需要更新的，在 PR 描述里写一句理由。

## 提交与 PR

- 一个 issue 一个 PR。标题带 issue 编号（如 `IDOK-928: ...`）。
- PR 描述写：改了什么、怎么验证（命令和数字）、**更新了哪些文档**（或为什么不需要）。
- 截图每次最多 3 张，宽 ≤ 1024 px，能用数字说明的不贴图。
- 世界包相关 PR 只提交管线源码和源数据，不提交构建产物。

## 完成的定义

- [ ] `npm run build` 通过（含 `tsc`）
- [ ] 相关 `test:*` / `verify:*` 通过
- [ ] 性能相关改动附与 main 的对比
- [ ] 文档按上面的表更新，`npm run docs:check` 无报错
- [ ] PR 描述写明验证方法和文档改动
