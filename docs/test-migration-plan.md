# 架构迁移测试循环计划

> 制定日期：2026-09-07
> 状态：已执行（2026-09-09，11 阶段全 done，见 docs/test-log.md）
>
> 未竟项（循环后工作）：
> 1. ~~evtx 公开样本~~ 已解决（循环后）：官方样本 samples/system.evtx 下载成功并双侧重对拍 PASS（sha256 60e5fd8f…6623，见 fixtures README）
> 2. csv/text/json 算子对 `level_name` 取值、`search_text`（Tauri 耦合）等未覆盖轴见 test-log.md 各 handoff
> 3. csv 算子无路径穿越防护（escape 条目按现状记录，stage-09 _notes）；修复属循环后
> 4. 冒烟清单 docs/smoke-checklist.md 6 条待人工执行
> **执行层**：AI 可持续执行的阶段化提示词见 [docs/execution/](./execution/README.md)（12 个自包含阶段文件 + 编排手册，8 小时节奏）
> 关联：[CONTEXT.md](../CONTEXT.md) · [project-status.md](./project-status.md) · [ADR 0001~0004](./adr/)

---

## 1. 目标与范围

验证**整个架构迁移**（单体 → monorepo 插件化 + 算子化收尾）后系统行为与迁移前一致：

- **层 1 算子等价**：六个算子（csv / evtx / hrlog / json / reg / text）在新管道下的行为与旧 store/commands 路径一致
- **层 2 SDK 契约**：Operator trait / OperatorRegistry / OperatorManifest 契约稳定
- **层 3 插件双模式**：csv-table 插件「被宿主加载」与「独立运行」两条路径等价
- **层 4 总体验收**：混装多源证据包下，路由、会话、错误降级等系统级涌现行为符合预期

## 2. 循环协议

- **粒度**：按算子分轮，共 9 轮（6 算子 + SDK + 插件双模式 + 总体集成验收）
- **对拍基线**：双检对拍——从 git 历史检出迁移前最后的稳定提交，同一批固定样本分别跑旧/新路径，diff 输出
- **对拍层**：Tauri command 层 JSON 输出 + 算子产出的 SQLite dump（`.dump` 文本 diff）
- **diff 归一化规则**（归一化后零 diff 硬失败，豁免须登记）：
  - SQLite 只比 `.dump` 逻辑导出，不比文件字节
  - 绝对路径 → `<ROOT>`；导入时间戳 → `<TS>`；session UUID → `<UUID>`
  - JSON 键排序；CRLF/LF 统一；浮点表示统一
  - 新增豁免必须写入 `tools/parity/allowlist.toml` 并附理由；归一化器自身用变异样本做单元测试
- **门禁（每轮双门禁，串行推进）**：
  - 入口门禁：`cargo check` + `cargo test` + `vitest run` 全绿
  - 出口门禁：对拍 diff 为空（归一化后）+ 该轮新增测试绿 + 覆盖率不低于上一轮（棘轮，见 §5）
  - 每轮结束在本文档勾选状态，可随时中断续跑
- **jj 提交纪律**：本仓库为 jj colocated 仓库（jj 0.40.0）。每轮 = 一个 jj 提交：
  - 轮内开发期间改动留在 working-copy commit（`@`），不中途提交
  - 出口门禁通过后：`jj describe -m "<type>(<scope>): <本轮内容>"`，再 `jj new` 开启下一轮
  - 门禁未过不许 `jj new`，保证每个提交都是绿的（bisect 友好）
  - 若一轮内出现多个独立主题（如 fixtures 与测试），用 `jj split -i` 拆开

## 3. 样本语料（分级 fixtures）

目录：`tests/fixtures/`（生成脚本 `tests/fixtures/gen/build.mjs`，幂等可重建）

| 级别 | 内容 | 管理 |
|---|---|---|
| 小样本（入库） | `csv/`：normal(20行含中文/引号/逗号转义)、empty(仅表头)、broken(第10行列数错)、gbk(GBK编码3行)；`text/`：normal、empty、binary-ish(含NUL)；`json/`：normal(嵌套+数组)、broken(截断)；`reg/`：normal(HKCU两键三值)、broken(截断)；`report/minimal-report/`：目录形态证据包(report.json+1个csv成员)；校验和见 `tests/fixtures/README.md` | 直接入 git |
| 大样本 | `large/`（stage-05 接入真实 evtx，gitignore；公开样本待人工提供）、`hrlog/`（脚本合成，stage-06）、证据包 zip（stage-09 合成） | gitignore，来源与 sha256 登记 README |
| 已有素材 | `apps/gui/public/test-data/`（100k 行 csv/txt、backup-tree.json） | 直接引用 |

每个 fixture 附 README + checksum。大文件脚本放 `tests/fixtures/gen/`。

## 4. 九轮清单

### 第 0 步：脚手架（一次性）
- [x] **jj 基线整理**：当前工作区约 80 个文件的算子化迁移改动按主题拆分提交
  - `jj split -i` 依次拆出：后端算子迁移 / 前端 generated+pipeline 适配 / 删除旧 store+commands / 文档
  - 每次拆分后 `cargo check && pnpm test` 确认绿，最后 `jj new` 开启循环工作区
  - 建立书签：`jj bookmark create refactor/test-migration -r @`（替代 git 分支，自动同步到 git 侧）
- [x] **垃圾清理**：`graphflow-out/*.sqlite` 从提交中移除（`jj restore` 或 split 时丢弃）并加 `.gitignore`；target/ 下 `.d` 文件停止跟踪
- [x] `tests/fixtures/` 目录 + 生成脚本 + README/checksum
- [x] 对拍脚手架：`tools/parity/` 脚本，输入 = fixture + command 名 + 参数，输出 = 归一化 JSON + SQLite dump；实现 §2 归一化规则 + `allowlist.toml` + 归一化器变异自测
- [x] 旧版本工作副本：`jj workspace add ../hotech-old <迁移前稳定提交>`（jj 原生方式；也可用 `git worktree`，二者只取其一）
- [x] **基线可信度确认**：旧提交自身测试套件全绿 + 旧路径可编译运行；不绿则换基线提交，对拍结论挂起
- [x] 首次覆盖率基数测定（§5 表格第 0 行）
- [x] jj 提交：`chore(test): 迁移测试脚手架 + fixtures 骨架`，`jj new`

### 第 1 轮 csv 算子
- [x] 入口门禁
- [x] 对拍：csv_operator vs 旧 csv_store + commands/csv（含 100k-lines.csv）
- [x] 新增测试：损坏 CSV、编码边缘、session 生命周期
- [x] 出口门禁
- [x] jj 提交：`test(csv): csv 算子对拍 + 边缘用例`，`jj new`

### 第 2 轮 text 算子
- [x] 入口门禁
- [x] 对拍：text_operator vs 旧 text_store
- [x] 出口门禁
- [x] jj 提交：`test(text): text 算子对拍`，`jj new`

### 第 3 轮 json 算子
- [x] 入口门禁
- [x] 对拍：json_operator vs 旧路径（含 backup-tree.json）
- [x] 出口门禁
- [x] jj 提交：`test(json): json 算子对拍`，`jj new`

### 第 4 轮 reg 算子
- [x] 入口门禁
- [x] 对拍：reg_operator vs 旧 reg_store
- [x] 出口门禁
- [x] jj 提交：`test(reg): reg 算子对拍`，`jj new`

### 第 5 轮 evtx 算子
- [x] 入口门禁
- [x] 下载公开 evtx 样本入 fixtures/large
- [x] 对拍：evtx_operator vs 旧 evtx_analysis（SQLite dump 对拍为主）
- [x] 出口门禁
- [x] jj 提交：`test(evtx): evtx 算子对拍 + 公开样本接入`，`jj new`

### 第 6 轮 hrlog 算子
- [x] 入口门禁
- [x] 合成 hrlog 样本（gen 脚本）
- [x] 对拍：hrlog_operator vs 旧 hrlog_store
- [x] 出口门禁
- [x] jj 提交：`test(hrlog): hrlog 算子对拍 + 合成样本脚本`，`jj new`

### 第 7 轮 SDK 契约
- [x] 入口门禁
- [x] hotech-operator-sdk 契约测试：Operator trait 实现矩阵、Registry 注册/查找/冲突、Manifest 校验规则
- [x] 证据包端到端：合成 zip → manifest 路由 → 各算子 session → 查询
- [x] 出口门禁
- [x] jj 提交：`test(sdk): operator-sdk 契约测试 + 证据包端到端`，`jj new`

### 第 8 轮 插件双模式（契约 + 冒烟清单）
- [x] 入口门禁
- [x] 宿主侧契约测试：plugin.json 加载、PluginAPI（api.loadFile / api.query）调用录制
- [x] 独立侧契约测试：同输入同输出
- [x] 手工冒烟清单入库（`docs/smoke-checklist.md`）：宿主加载渲染 + 工具区独立运行，各一条路径，人工勾选
- [x] 出口门禁
- [x] jj 提交：`test(plugin): csv-table 双模式契约测试 + 冒烟清单`，`jj new`

### 第 9 轮 总体集成验收（苛性证据包）
- [x] 入口门禁
- [x] 生成脚本 `tests/fixtures/gen/adversarial_report`：六种源混装 + 埋三个故障（条目指向缺失文件 / 未知 module 值 / 路径穿越条目）
- [x] 预期行为表做成 JSON spec（成员 → `ok` / `member-error` / `package-error`），测试消费该 spec 断言（锚点：Report schema 已有 per-source `error` 字段）
- [x] 断言：路由映射与 spec 一致；故障降级为错误成员而非 panic/整包失败；同 (report_root, path) 重载复用 session_id；六成员并发加载全部完成
- [x] 会话行为按现状断言（幂等复用、无重复会话）；「只增不减」记入 §8 已知限制
- [x] 出口门禁
- [x] jj 提交：`test(integration): 总体集成验收 + 苛性证据包`，`jj new`

## 5. 覆盖率仪表（棘轮式）

工具：`cargo llvm-cov`（Rust 行覆盖）+ `vitest --coverage --provider v8`（前端行覆盖）。

规则：
- 第 0 步测定基数（第 0 行），此后每轮出口门禁跑一次，记入下表
- 门禁 = **不低于上一轮**（棘轮）；绝对阈值（如 ≥80%）等三轮实际数据后校准再定
- 下降即出口门禁失败，须补测试或说明原因（如删除死代码导致分母变化，在备注中登记）

| 轮次 | Rust 行覆盖 % | 前端行覆盖 % | 备注 |
|---|---|---|---|
| 0（基数） | 82.23%（cargo llvm-cov --lib，9975 行） | 30.25%（vitest --coverage v8，5489 行） | 2026-09-09 测定 |
| 1 csv | 82.47% | 30.25% | 前端无改动沿用 0 轮；对拍 46 文件对全 PASS（含 100k 与真 GBK 错误路径） |
| 2 text | 82.57% | 30.25% | 对拍 16 文件对全 PASS（meta/lines 轴；search 旧侧 AppHandle 耦合见 handoff） |
| 3 json | 82.83% | 30.25% | 旧入口=csv_store::load_json_table（file_reader+flatten_json），7 文件对全 PASS |
| 4 reg | 83.01% | 30.25% | 对拍 10 文件对全 PASS（preview/children/values/resolve/search 五轴；子列表排序确定） |
| 5 evtx | 83.11% | 30.25% | dump(2.2MB)+query+坏样本三轴 PASS；公开样本网络受限，暂用本机导出（README 登记，待人工替换） |
| 6 hrlog | 83.36% | 30.25% | 合成样本 120 条（bun:sqlite）；对拍 5 文件对 PASS（meta/query/search/broken） |
| 7 SDK | 84.31%（sdk crate 独立 72.31%） | 30.25% | 契约 9 条 + 矩阵/路由/端到端 3 条全绿 |
| 8 插件 | 30.51%（前端） | 30.51% | 双模式录制归一化 PASS；冒烟清单 6 条待人工 |
| 9 总体 | 84.48% | 30.51% | 苛性包 8 成员：5 ok + 3 member-error；数据驱动断言；并发加载无重复会话 |

## 6. 红灯处置与归零（两次触发轻量制）

| 情形 | 处置 |
|---|---|
| 红一次 | 轮内修复，继续，不记录 |
| 同因红两次 | 停轮：在 `docs/test-log.md` 记三问（哪层坏的 / 为什么 / 最小复现是什么），补回归测试后方可 `jj new` |
| 基线红（旧 workspace 自身测试不绿） | 参照系失准：换迁移前另一绿提交或修参照系，期间对拍结论挂起 |
| 回滚 | 该轮改动不可救时 `jj abandon` 该轮提交（或 `jj restore`），红灯处置记录保留 |

## 7. 退出动作（全轮绿后）

1. **收尾提交**：文档勾选状态、CONTEXT.md「最后更新」、project-status.md 刷新，`jj describe -m "docs(test): 迁移测试循环收官"`
2. **书签落地**：`jj bookmark set refactor/operator-architecture -r <末轮提交>`，需要时 `jj git push --bookmark refactor/operator-architecture` 推远端；原 detached HEAD（`3433e782`）问题随书签导出到 git 侧自然消解
3. **同步检查**：`jj log` 确认提交序列完整（第 0 步基线整理 + 9 轮各一提交），`jj git export` 后 `git log` 侧可见对应提交

## 8. 已知限制与循环后工作

循环中**按现状断言、不修复**的契约缺口，验收通过后作为独立工作排期：

| # | 限制 | 现状证据 | 循环后动作 |
|---|---|---|---|
| 1 | 会话只增不减：`SessionStore` 无 remove/evict/close API，operator_manager 九个命令均无关闭类命令 | `session_store.rs` 仅 find_existing/insert/with_session | **已实现（2026-09-14）**：新增 `SessionStore::remove_by_id` + `Operator::close` 默认方法 + 命令 `operator_close_session`。容量上限/驱逐策略仍待办 |
| 2 | 算子临时目录靠进程退出时 `Drop` 清理，长会话磁盘占用单调增长 | evtx_operator/csv_operator 的 `Drop::remove_dir_all` | **已实现（2026-09-14）**：随 #1 的 close 语义落地会话释放。**但盘点结论：现状与前提不符**——六算子 Session 均不持有自建临时目录，`Drop::remove_dir_all` 只存在于各算子 `#[cfg(test)]` 脚手架与 archive_service 的解压临时目录，故 close 不含目录回收（详见 `docs/execution/reports/task-2-report.md`） |

## 9. 术语

见 [CONTEXT.md](../CONTEXT.md)「测试相关」术语表。
