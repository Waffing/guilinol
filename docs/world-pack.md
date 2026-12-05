# 世界包

> 状态：现行
> 负责范围：线上世界包怎么从管线源数据构建、步骤怎么登记、格式版本、两版对比与回退
> 代码入口：`pipeline/world-steps/`、`pipeline/world_format.py`、`lib/world-format.json`、`scripts/check-world-format.mjs`、`scripts/test-world-format.mjs`
> 最后核对：2026-12-06

世界包是 `public/world/` 的打包产物（`world.tar.gz`），线上和开发包都由私有部署仓库发布，按 SHA-256 固定版本。本文写给要改世界数据的人：**PR 只提交管线代码和源数据，不提交世界包**；合并后由发布流水线统一构建。分块和 manifest 的字段见 [GL04 分块格式](chunk-format.md)。

## 怎么构建

线上世界包 = **锚点包** + 按编号顺序重放的**世界步骤**：

1. 锚点：某一版已发布的完整世界包（当前是 IDOK-1019 的 `af68aa42c802`）。之前的包都是手工叠加出来的，从锚点开始只靠步骤重放。
2. 世界步骤有两种，共用一套四位编号，按编号从小到大执行：
   - **脚本步骤**（本仓库 `pipeline/world-steps/NNNN-名字.json`）：在被构建的公开 main 提交上执行 `uv run --locked python <script> <世界目录>`，读当前世界目录、就地修改。管线 Python 代码和数据文件（如 `pipeline/bridge-landings.json`）都取自这次 main。
   - **补丁步骤**（部署仓库登记）：需要原始数据（raw、DEM、整段重烘）才能产出的改动，由维护者从“以当前线上包为底”的构建结果里切出改动文件，每个文件记录改前、改后哈希。
3. 全部步骤执行完，把 manifest 里所有 `{file, bytes}` 的 `bytes` 改成落盘大小，再用固定参数打包（`tar --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner | gzip -n -9`）。同一份源码和步骤构建两次，SHA-256 相同。
4. 发布流水线在定时发版前检查公开 main：`pipeline/`、`lib/world-format.json`、`pyproject.toml`、`uv.lock` 或步骤有变就重建；结果和当前固定版本不同时发布新包并更新固定版本，随发版上线。

### 两个数据 PR 不再互相覆盖

每次都从锚点按 main 上的全部步骤重放，所以先后合并的两个 PR 的改动都会出现在新包里，不需要手工三方合并：

- 脚本步骤读的是前面步骤做完后的世界，天然叠加。
- 补丁步骤按文件合并：文件的当前哈希等于“改前”就替换，等于“改后”就跳过；都不等说明前面的步骤也改了这个文件，**整次构建失败**、固定版本不动，维护者以新的线上包为底重新生成补丁。manifest 按顶层键合并，`chunks` 按 `file` 逐条合并（忽略 `bytes`）。

## 设计与接口

### 登记一个脚本步骤

在 `pipeline/world-steps/` 加一个文件，编号取当前最大编号 + 1：

```json
{
  "issue": "IDOK-1234",
  "note": "一句话说明这一步改什么",
  "script": "pipeline/your_overlay.py",
  "args": ["{world}"]
}
```

- 文件名 `NNNN-小写名字.json`；`script` 必须是 `pipeline/` 下的 `.py`；`args` 里的 `{world}` 换成世界目录。
- 脚本要求：
  - **只读世界目录和本仓库文件**，不联网、不读 `raw/`（需要原始数据的走补丁步骤，PR 里说明）。
  - **确定性**：同样输入同样输出；不用当前时间、`random` 不带种子、不依赖字典或文件系统遍历顺序。
  - **可重入**：对已经处理过的世界再跑一次不变（发布流水线每次都从锚点重放，但本地调试常会重复跑）。
  - 写 manifest 时保持原写法：`json.dumps(m, ensure_ascii=False, separators=(',', ':')) + '\n'`。
  - 只改自己负责的块和 manifest 键；改了块文件不用管 `bytes`，构建会统一校正。
- 已有的叠加脚本（例如 `pipeline/bridge_landings.py`）要改成每次发布自动生效，就为它登记一个步骤，并在 PR 里说明对锚点重跑的结果（哈希不变或只改了预期的块）。

### 格式版本

`lib/world-format.json` 是唯一来源，规则和变更表见 [GL04 分块格式 · 格式版本](chunk-format.md#格式版本formatversion)。构建时会用被构建的公开提交里的 `scripts/check-world-format.mjs` 检查：包的 `formatVersion` 不在客户端支持范围内，就不会发布。

### 两版对比与回退（维护者）

每个自动构建的 Release 附带三个文件：`world.tar.gz`、`world-files.json`（每个文件的 SHA-256）、`world-lock.json`（锚点、公开源码提交、按顺序执行的步骤）。部署仓库的构建工具提供：

- `diff A B`：列出两版之间改了哪些分块和其他文件（A/B 是包的 SHA 前 12 位）。
- `rollback [--to SHA12]`：固定版本退回上一版（或指定版），同时暂停自动构建；修复合并后再恢复。
- `make-patch`：从两个世界目录生成补丁步骤。

## 约束

- 不提交 `public/world/`、`world.tar.gz` 或任何构建产物（`AGENTS.md`「提交与 PR」）。
- 步骤编号全局唯一；编号小于等于锚点 `after` 的步骤已经烘进锚点，不再执行。换锚点（把已发布包设为新起点）由维护者做。
- 新包随下一次公开 main 提交的定时发版上线（发版按公开提交判断有没有新版本）。

## 验收

```sh
npm run test:world-format     # 版本检查、world_format.py 可重入、步骤文件合法
npm run check:world-format    # 当前 public/world 是否能被这份客户端读
# 本地验证一个脚本步骤的确定性：同一个开发包跑两次，哈希一致
uv run --locked python pipeline/your_overlay.py public/world && find public/world -type f -print0 | sort -z | xargs -0 sha256sum | sha256sum
```
