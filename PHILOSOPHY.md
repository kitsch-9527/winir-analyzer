# 本仓工程理念（约束来源）

> 本文件是 **hotech-analyzer-gui 这个仓库**的工程理念层：每条只记录「是什么 + 在本仓落到哪」。
> - 产品 / 系统层理念（跨 toolBoxCli 与本仓）见 `docs/philosophy.md`；
> - 术语以 `CONTEXT.md` 为准；不可违反的编号约束见 `docs/constraints.md`；决策见 `docs/adr/`；
> - 仓库结构与操作规范见 `CLAUDE.md`；架构体检见 `docs/architecture-review-*.md`。
>
> **证据写法**（2026-09-18 定）：只写 `文件::符号`，**不写行号**——行号必漂（`CLAUDE.md` 曾把
> "129 行 → 2075 行"写成现状，实际已是 "65 行 → 799 行"）。强制手段写全（命令或测试名）；
> **无门禁的显式写「仅约定」**，不写"部分实现""正在补"这类会腐化的过程态。
>
> 维护：理念条目 resolved 当即写盘；新增映射先记「候选」再转正。

---

## 1. 程序员修炼之道（Pragmatic Programmer）

- **DRY 单一真相**：每个概念只允许一份权威定义。
  落地：渲染器元数据唯一源 `apps/gui/src/renderers/renderers.json`；代码绑定在
  `renderers/index.tsx::RENDERER_BINDINGS`，由 `buildRendererDefs` 合并时对"缺绑定/多余绑定"
  **当场抛错**。类型侧唯一源是 Rust struct（`domain/report.rs` → `lib/generated/`）。
  强制手段：`renderers/index.test.tsx` + `lib.rs::assert_export_list_is_complete`（C6）+
  `operators/mod.rs::operator_metadata_matches_renderers_json`（**算子元数据 ≡ renderers.json**，
  2026-09-18 加；已用"故意漂移"验证会红）。
- **正交性**：改 A 不震荡 B。
  落地：单向依赖 Presentation → Application → Domain；`domain/` 内 `std::fs`/`rusqlite`/`tauri::` 零出现。
  强制手段：C1/C7 **仅约定**（实测靠 grep）；C4 有 eslint 门禁。
- **曳光弹开发**：先打通一条端到端薄链路，再铺开。
  落地：csv 算子打样（`application/parity_probe_csv.rs`）→ 5 个算子；插件双模式以
  `plugins/csv-table` 打样。强制手段：**仅约定**（`plugins-contract.test.ts` 锁住双模式等价，
  但不阻止"先铺开"）。
- **契约式设计**：前置、后置、不变量显式化。
  落地：`crates/hotech-operator-sdk/src/lib.rs::Operator` 是全仓算子统一接口；
  `plugins/csv-table/plugin.json` 是插件声明契约；`docs/report-json.md` 是 report.json 消费规范。
  强制手段：`apps/gui/src/plugins-contract.test.ts`（断言 `plugin.json` 与注册表一致）。
- **高内聚自动化**：归零验收进 CI。
  落地：`bun check:ddd` = lint + vitest + `apps/render-verify` 的 cargo test +
  **主程序 `cargo test -- --skip evtx`（251/298）**。
  强制手段：该命令本身。两段历史必须记着：
  - 2026-09-18 之前它**一直是红的**（`check.rs` 刮空门禁）——见 `docs/architecture-review-2026-09-18.md`；
  - 同日才发现它**从不跑主程序的测试套**（当时 483 个，含 C6 门禁、6 组对拍、苛性证据包），
    即"门禁存在"与"资产受保护"是两件事——见 `docs/philosophy-review-2026-09-18.md` §二。

## 2. 领域驱动设计（DDD）

- **统一语言**：术语表是字典，代码与文档同词。
  落地：`CONTEXT.md` 唯一。强制手段：**仅约定**。
- **聚合与边界**：每个限界上下文各守边界，跨边界只用标识符引用。
  落地：4 个有界上下文（Manifest Schema / Report Ingestion / Operator Runtime /
  Data Pipeline + Renderer），图见 `CONTEXT.md` 的「有界上下文」。
  强制手段：**仅约定**（无门禁）。
- **实体与值对象**：身份与可变性决定造型。
  落地：`ReportSource`/`FileMeta` 是不可变值对象（只读消费）；会话身份是
  `session_id`（`application/operator_manager.rs`）。
  强制手段：**仅约定**。
- **防腐层**：隔离外部系统差异。
  落地：`hotech-operator-sdk::Operator` 把 6 种数据源的差异收在一个 trait 后面。
  本仓**无**领域事件 / Outbox（见「本仓无此面」）。强制手段：**仅约定**。
- **CQRS 读写分离**：读形状与写行为分治。
  落地：写 = `Operator::load`（文件 → SQLite）；读 = `Operator::query`（对 SQLite 分页查询）。
  前端经 `pipelines/operator-source.ts::createOperatorPageLoader` 消费。
  强制手段：双检对拍（`application/parity_probe_*.rs` + `tools/parity/compare.mjs`）。

## 3. 极限编程（XP）

- **价值观**：沟通、简单、反馈、勇气、尊重。
  落地：小步问答收敛 + ADR + 评审快照（`docs/architecture-review-*.md`）。
  强制手段：**仅约定**。
- **TDD 与重构**：红绿重构循环。
  落地：`CLAUDE.md` 强制规则 2（新增功能必须带测试）；重构以"对拍零 diff"保证行为等价。
  强制手段：`bun check:ddd`。
- **小批量与持续集成**：小步提交、每步可回退。
  落地：`docs/test-migration-plan.md` 的 11 阶段（stage-00a → stage-09），每阶段一个绿提交。
  强制手段：**仅约定**。
- **简单设计**：够用即好，不预构。
  落地：`CLAUDE.md` 的 KISS 节（Rule of Three）；`hooks/use-async-data.ts` 只封装三态 + cancel，
  不引入状态机。强制手段：**仅约定**。

## 4. 软件设计的哲学（Ousterhout）

- **深模块**：接口小、功能深。
  落地：`hooks/use-async-data.ts::useAsyncData` 一行替代手写 `cancelled` 三态；
  `pipelines/operator-source.ts::loadOperatorSource` 把 csv/json 两份逐字重复收成一份
  （见 `docs/architecture-review-2026-09-14.md` §二附）。
  强制手段：`pipelines/operator-source.test.ts` + `pipelines/text.test.ts`。
- **信息隐藏与注释即设计**：注释解释"为什么"，不是"做什么"。
  落地：`renderers/index.tsx::buildRendererDefs` 写清了为何要当场抛错；
  `operators/mod.rs::resolve_within_root` 写清了 fail-closed 的理由。
  强制手段：**仅约定**。
- **定义错误使其不存在**：统一错误出口。
  落地：算子层统一 `hotech-operator-sdk::OperatorError`；路径穿越由
  `operators/mod.rs::resolve_within_root` 在入口一次拒绝（目标不存在也拒绝）。
  强制手段：`operators/mod.rs::path_traversal_tests`（**实测**：csv 2 条 + json/reg/evtx 各 1 条
  逃逸用例，外加 1 条 `resolve_within_root` 单元测试；**text 算子未覆盖**。hrlog 那条已随功能下线移除）。
  ⚠️ 张力：`CLAUDE.md` 强制规则 6 只写了 "`Result<T, String>`"（实测 57 处，多在
  `application/*` 的命令边界），与算子层的 `OperatorError` 并存——规则已按此订正。
- **撕掉复杂度**：不容两种真相并存。
  落地：2026-09-18 删除 `lib/report.ts` 的三个死 invoke 包装、把 C1-C8 从三份拷贝收成一份
  （`docs/constraints.md`）、修好刮空的门禁；2026-09-20 删掉 `renderers/sqlite-view/index.tsx` 自带的
  「选择 DB 文件」+ 返回箭头（与宿主壳重复的第二份"当前文件"真相），渲染器统一只吃
  `{ source, reportRoot }`，路径拼接收敛到 `lib/path.ts::joinAbs`。强制手段见 C4 的门禁。
  **仍在**：command 双轨迁移债（见 `docs/architecture-review-2026-09-14.md`）与
  `plugins/csv-table/backend/` 那份不参与编译的副本。

## 5. 人月神话（Brooks）

- **概念完整性**：界面由总体冻结。
  落地：`CONTEXT.md`（术语）+ `docs/constraints.md`（约束）+ `docs/adr/`（决策）三件套。
  强制手段：**仅约定**。
- **第二系统效应**：警惕三事叠加求大求全。
  落地：**本仓是这条的实例**——单体应用 →（算子化 + Operator SDK + monorepo 插件化）三事叠加，
  主线 102 个提交；收口状况见 `docs/project-status.md`。
  强制手段：**仅约定**。
- **时间不可压缩**：基线迁移与换协议需要 runbook。
  落地：`docs/test-migration-plan.md` 的 11 阶段 + 每轮入口/出口门禁（`CONTEXT.md` 的
  「测试循环」「循环门禁」）。强制手段：**仅约定**。
- **外科手术团队**：主刀 + 副手，不堆人。
  **本仓无此面**（单人 + agent 协作，无团队规模问题）。

---

## 本仓自有机制（不出自上述五本书）

这些是本仓自己长出来的约束，**引用时必须指到这里而不是指到某本书**：

| 机制 | 是什么 | 落点 |
|---|---|---|
| **C1-C8 不可违反约束** | 8 条编号约束，其中 5 条带门禁（C1/C7 domain 侧、C2、C4、C6、C8 调用面；2026-10-02 起） | `docs/constraints.md`（唯一定义） |
| **双检对拍 (Parity Diff)** | 迁移前后同一批样本跑旧/新路径，diff command JSON 与 SQLite dump | `application/parity_probe_*.rs` + `tools/parity/compare.mjs` |
| **棘轮 (Ratchet)** | 覆盖率只许不降，绝不许回退 | **前端有门禁**（2026-10-02 起：`vitest.config.ts` coverage thresholds，基线=当日实测 lines 30.69%，`bun vitest run --coverage` 执行）；Rust 已有工具与基线（`cargo llvm-cov --lib -- --skip evtx` = lines 71.34%，同日实测），CI 接线待定 |
| **故障归零 (Failure Closure)** | 同故障二次出现即定位层/说清机理/最小复现/补回归 | **仅约定** |
| **苛性证据包 (Adversarial Report)** | 故意混装多源数据并埋故障成员的合成证据包 | `application/integration_adversarial.rs` + `docs/adversarial-evidence.md` |
| **双模式 (Dual Mode)** | 同一插件在宿主内与独立运行两条路径产出一致 | `apps/gui/src/plugins-contract.test.ts` |
| **测试循环 (Test Loop) / 循环门禁 (Gate)** | 以算子为粒度的串行验证轮次与入口/出口条件 | `docs/test-migration-plan.md` + `docs/execution/` |

---

## 本仓无此面（下一个 agent 不要照搬）

写在这里的唯一目的：挡住"从别的项目搬一套概念来套本仓"。

| 概念 | 为什么本仓没有 |
|---|---|
| 鉴权 / 权限系统 / 多租户 | 单机离线桌面应用：无服务端、无用户会话、无服务端鉴权边界 |
| 领域事件 / Outbox / 事务性发件箱 | 无写入聚合、无跨聚合最终一致需求；数据流是"读文件 → 落 SQLite → 分页查询" |
| SLA / 任务转派 / 工作流状态机 | 本仓无任务域 |
| 服务端排期 / 团队规模管理 | 单人 + agent，不是外包项目 |
| 类生产对账 / dev 可重建 | 有**近似物**：双检对拍 + 苛性证据包（不是同一件事，不要混称） |
