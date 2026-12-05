# 世界编辑器

> 状态：现行
> 负责范围：管理后台「世界编辑」页：微调地标摆放、标注地图点位、圈问题区域生成反馈单；导出 `pipeline/fixes/landmark-moves.json`、`map-marks.json`
> 代码入口：`web/src/admin/world-editor.ts`、`web/src/admin/world-edits.ts`、`web/src/admin/world-editor.css`、`web/src/world-draft.ts`、`web/src/world-draft-marks.ts`、`pipeline/landmark_moves.py`、`pipeline/map_marks.py`、`pipeline/manifest_edit.py`、`scripts/test-world-edits.mjs`
> 最后核对：2026-12-06

给不写代码的同事用的二维地图编辑器。改动先存在本机浏览器里，可以在游戏里预览；确认后导出成数据文件发 PR，审核合并后由世界包构建烘焙、随定时发版上线。**编辑器不直接改线上数据。**

## 怎么用

入口：管理后台 → 运营侧「内容与玩法」→ **世界编辑**（`/admin/?view=world`，管理员可见）。桌面是左图右栏；手机上地图在上、表单在下。

底图是当前世界包的 atlas（道路、水系、绿地、建筑轮廓），右下角「卫星参考」叠加 Esri 卫星影像（可调透明度，仅作对照）。滚轮或双指缩放，拖动平移，右上角搜地标或地名。

1. **填 issue**：右栏顶部填这批改动对应的 issue（如 `IDOK-932`），新条目自动带上。
2. **移动地标**：点地图上的绿色圆点选中地标，再按住它拖到新位置。右栏可改朝向（度，逆时针为正，与 `pipeline/landmarks.json` 的 `rotation` 一致）和高度调整（米），并**必须写一句说明**。改过的地标变成朱红色，虚线连回原位。一次最多移 50 m，更远的要改 `pipeline/landmarks.json` 的 `anchor` 并重建世界（找程序同事），因为地面挖填和替换的旧房子不会跟着动。缩放要重做模型，这里不改。
3. **加点位**：右栏选「新点位类型」（任务点 / 拍照点 / 停车点 / 码头），点工具条「加点位」，再点地图。填名称、朝向（0 = 朝北，顺时针）、触发半径和说明。点位可以拖动、删除。学校范围是安静区，不放任务点。
4. **圈问题**：点「圈问题」，在地图上依次点出问题区域的角（一个点也行），填标题和描述，点「生成反馈单」。会以当前账号提交一条「游戏 bug」类反馈，正文自动带分块编号、中心经纬度、范围多边形和预览链接，之后按反馈流程处理。
5. **预览**：选中条目后点「在游戏里预览」，或点「预览地图中心」。新标签页打开 `/?worldDraft&view=…`：游戏读取本机草稿，把地标挪到新位置、把点位画成竖直光柱（任务点朱红、拍照点橙、停车点蓝、码头青绿），镜头从南侧斜上方看过去。只有带 `?worldDraft` 的这个页面受影响。
6. **提交**：右栏「改动与提交」里检查无报错后，点「下载 landmark-moves.json」「下载 map-marks.json」（没改的那个不用下）。打开 GitHub 上传页 `idoknow/guilinol/upload/main/pipeline/fixes`，把文件拖进去，选「新建分支并发起 PR」，标题写 issue 编号。合并后下一次世界包构建自动烘焙（[世界包](world-pack.md) 步骤 `0002-fixes`），随定时发版上线。

草稿自动保存在本机 `localStorage`（键 `glol.worldDraft.v1`）。打开编辑器时，如果本机没有草稿，就从打包进页面的仓库现有文件开始；「丢弃草稿」回到仓库版本。下载的是**整份文件**（仓库已有条目 + 本次改动），直接覆盖仓库里的同名文件。

## 设计与接口

### 数据文件

两份文件都是[世界数据修补](landmark-pipeline.md#世界数据修补pipelinefixes)格式（`class` B，`crs` lonlat，每个地点一个 `Point`），由 `pipeline/fixes.py` 按文件名顺序执行：文件不存在就表示没有改动；`check` 会额外调用两个步骤模块的 `check(fix)` 校验 `params`。

`landmark-moves.json`，步骤 `pipeline/landmark_moves.py`：

| 字段 | 说明 |
|---|---|
| `places[].id` | 地标 id 把 `_` 换成 `-` |
| `geometry` | 新位置 `[经度,纬度]` |
| `params.landmark` | 地标 id（`manifest.landmarks[].id`） |
| `params.rotation` | 新朝向，度，绕 y 轴逆时针为正 |
| `params.dy` | 高度调整，米，可省略（0） |
| `tiles` | 新位置所在分块，便于审核 |

步骤改 `manifest.landmarks` 里对应条目的 `position`（x、z 设为新位置，y 加 `dy`）和 `rotation`，带 `solid` 的条目同步平移旋转。位移超过 50 m（`MAX_SHIFT`）构建失败。世界包里没有的地标（开发包只含旧城）列在日志里并跳过。

`map-marks.json`，步骤 `pipeline/map_marks.py`：`params.kind`（`mission` / `photo` / `parking` / `dock`）、`params.name`（玩家可见，≤ 24 字）、可选 `params.yaw`（度，0 = 北，顺时针）、`params.radius`（米，默认 6）、`params.props`（给读取该类型的玩法模块的自由参数）。步骤把完整列表写进 `manifest.marks`（格式见[分块格式](chunk-format.md)），地面高度由运行时取。

两个步骤都按[世界包](world-pack.md)「脚本步骤」要求写 manifest（`pipeline/manifest_edit.py`：紧凑 JSON、不转义中文、保留原文件的结尾换行），只改自己负责的键。

### 草稿与预览

`web/src/world-draft.ts` 定义草稿（世界米制坐标）和 `applyWorldDraft(manifest)`；游戏 `main.ts` 只在 URL 带 `worldDraft` 时调用它和 `showDraftMarks(scene, marks)`（`web/src/world-draft-marks.ts`，一组静态半透明圆柱，不随帧更新）。仓库文件已经烘进当前包（`bakedFixes` 含 `landmark-moves`）时，预览扣掉已烘焙的 `dy`，不重复抬高。

`web/src/admin/world-edits.ts` 是纯逻辑：草稿 ⇄ 文件、分块编号（按清单里任一分块的文件名推偏移，每块 256 m）、导出前检查、预览链接。

### 反馈单

「生成反馈单」调用玩家反馈接口：`POST /api/feedback`（`kind` = `游戏 bug`，不带视角和照片）后 `POST /api/feedback/<id>/submit`。管理员在自动批准名单里时直接进入已批准。

## 约束

- 只改摆放和点位，不做三维建模；模型仍走[地标管线](landmark-pipeline.md)。
- 不能绕过审核：编辑器只导出文件，生效必须经 PR 合并和世界包构建。
- 卫星影像来自外部服务，只作对照；加载不出来时用 atlas 底图即可。
- `manifest.marks` 目前只用于预览和后续玩法读取；新玩法要用某类点位时，读取 `manifest.marks` 并按 `kind` 过滤。

## 验收

```sh
npm run test:world-edits   # 草稿 ⇄ 文件、分块编号、预览链接、Python 校验器接受导出的文件
npm run test:fixes         # 格式校验 + 两个步骤的单元测试
uv run --locked python pipeline/fixes.py apply WORLD_DIR --only landmark-moves --only map-marks
```

人工验收：桌面（1440×900）和手机（390×844）各走一遍「移动地标 → 加点位 → 下载 → 预览」，下载的文件放进 `pipeline/fixes/` 后 `fixes.py check` 通过，`apply` 到开发包后 `manifest.landmarks` 和 `manifest.marks` 符合预期。
