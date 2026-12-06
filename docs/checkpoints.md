# 存档点（已撤除）
> 状态：已撤除（2026-12-06 IDOK-1100）
> 负责范围：存档字段 `checkpoints` 的兼容保留
> 代码入口：`web/src/game/checkpoints.ts`、`web/src/game/checkpoints-state.ts`、`web/src/game/save.ts`
> 最后核对：2026-12-06

IDOK-501 曾在各片区立了 55 根「存档点」石柱（立柱 + 朱印碑牌），走进 6 m 自动记录，可在工具册页「存档」/ `K` 面板里设重生点、传送、删除，重进和复位也会优先落到活跃存档点。石柱立在路口、人行道上挡路，玩法也和地图传送、复位重复，2026-12-06 按 Rock 的要求整体撤掉：

- 世界里不再有石柱，不再自动记录；工具册页没有「存档」入口，`K` 不再开面板。
- 重进按原来的「上次位置 → 出生广场」落地；复位按「安全位置 → 最近路面 → 最近平地 → 中心广场」，不再回存档点。
- 联机 `checkpoint:` 传送理由不再出现。

## 保留了什么

存档里的 `checkpoints` 字段（`lib/save-schema.ts` 里登记为可缺省）原样保留：`sanitizeCheckpoints` / `mergeCheckpoints` 继续消毒与合并，旧本地存档和云存档照常往返、不报错。`web/src/game/checkpoints.ts` 只剩 id 白名单的数据源作用，不再有任何界面或世界层读取它。

需要彻底删字段时：先在 `lib/save-schema.ts` 单独提一个 PR（route-perf 用 main 上的 lib），再删 `save.ts` 里的字段、`checkpoints*.ts` 和 `scripts/test-checkpoints.mjs`。

## 验证

```bash
npm run test:checkpoints   # 字段消毒、墓碑合并、目录单一数据源
npm run test:save          # 存档 schema 往返（含 v2-current 夹具里的 checkpoints）
```
