# 项目状态报告

> ⚠️ **本文件已过期（2026-10-02 落款，task-20）**：内容为 2026-09-07 时点快照——其后的
> hrlog 功能下线（算子 6→5、渲染器 10→9）、EVTX 通道演进、sqlite-view 系列功能、
> 2026-09-29/10-01 经典解法改造（见 `docs/refactor-plan-2026-10-01.md`）均未反映。
> 现状描述以 `CLAUDE.md` / `docs/constraints.md` / `docs/refactor-plan-2026-10-01.md` 为准；
> 本文件仅作历史存档。

> 生成日期：2026-09-07
> 对应提交：detached HEAD @ `3433e782`（领先 `main` 102 个提交，落后 0）
> 领域模型与架构约束见 [CONTEXT.md](../CONTEXT.md)，架构决策见 [docs/adr/](./adr/)

---

## 一、项目定位

**hotech-analyzer-gui** 是一个通用数据可视化平台（Tauri + React + Rust）：采集端产出的证据包（ZIP/目录 + manifest）经声明式插件路由，由各算子（Operator）处理后在对应渲染器中呈现给分析人员。

分层架构：

```
Presentation (TS/React) → Application (Rust Store + Command) → Domain (Rust 纯函数)
      Tauri invoke               有 IO + 有状态                 零外部依赖
```

---

## 二、当前主线：插件化 / 算子架构重构

主线上 102 个提交完成了从 `apps/gui` 单体到 monorepo 插件化架构的迁移，核心成果：

| 位置 | 内容 |
|---|---|
| `crates/evtx-tools-core` | EVTX 解析核心（parser / resolver / storage） |
| `crates/hotech-operator-sdk` | 算子 SDK：Operator trait、OperatorRegistry、OperatorManifest、错误类型 |
| `packages/hotech-ui` | 共享前端库：plugin-api、use-plugin-api |
| `plugins/csv-table` | 第一个完整插件样板（plugin.json + backend + frontend） |
| `docs/adr/0001~0004` | 插件系统、Sigma 关联集成、Operator SDK、渲染器插件四份 ADR |
| `CONTEXT.md` | 领域术语表 + 8 条架构约束（C1~C8） |

近期提交主题：工具区迁移收尾、渲染器注册表单一化、成员「打开方式」切换、VirtualTable 重载契约、sqlite-view / file-tree-view 系列修复、copy-view 源分组修复。

---

## 三、工作区未提交改动（约 80 个文件）

核心是「**算子化迁移**」收尾：

### 后端（Rust）
- 新增 `application/operator_manager.rs` + `application/operators/`
  - 算子实现：`csv_operator.rs`、`evtx_operator.rs`、`hrlog_operator.rs`、`json_operator.rs`、`reg_operator.rs`、`text_operator.rs`
  - 会话管理：`session_store.rs`
- 删除旧结构：`csv_store.rs`、`reg_store.rs`、`commands/csv.rs`、`commands/hrlog.rs`、`commands/mod.rs`
- 清理临时产物：`out.txt`、`qb_out.txt`、`test-output.txt`、`architecture-review-*.html`

### 前端（TS/React）
- 新增 `lib/generated/`：ts-rs 自动生成的 TS 类型（C6 约束落地），含 AnalysisMeta、EventSummary、EventsQuery、EvtxQueryResult、HrLogMeta、ParseProgress 等
- 新增 `lib/table-adapter.ts`、`hooks/use-async-data.ts`、`components/TreeShell.tsx`、`components/ui/primitives.tsx`
- 删除旧的 `plugin-api.ts` / `plugin-api-impl.ts` / `hooks/use-plugin-api.ts`（迁移至 packages/hotech-ui）
- 全部 pipelines / renderers / routes 适配新架构

### Untracked（未 add）
- `plugins/csv-table/backend/`
- 部分 operator 源文件（见上）

---

## 四、风险与待办

| # | 事项 | 优先级 |
|---|---|---|
| 1 | **未验证编译与测试**：工作区大改动尚未确认 `cargo check` / 前端测试通过 | 高 |
| 2 | **detached HEAD**：建议将 102 个提交落回 `main` 或建 `refactor/operator-architecture` 分支，避免误丢 | 高 |
| 3 | `graphflow-out/graphflow-graph.sqlite` 被误 add，应移入 `.gitignore` | 中 |
| 4 | `plugins/csv-table/backend/` 及部分 operator 文件仍 untracked，需 `git add` | 中 |
| 5 | `target/` 下 `.d` 文件被 git 跟踪，应清理并 ignore | 低 |
| 6 | CONTEXT.md「最后更新 2026-08-24」需随重构完成刷新 | 低 |

---

## 五、下阶段方向

按 CONTEXT.md 规划的分析管线：

1. **Sigma 规则**：行业标准 YAML 检测规则接入
2. **标准化事件**：第一层规则输出的统一事件格式
3. **Sigma Correlation**：跨事件关联（计数、值关联、时间差）

Operator trait 已预留 Sigma 扩展点，字段命名约定（timestamp / process_name / event_id 等）已在 CONTEXT.md 中为 Sigma 消费预留。

---

## 五、迁移验证循环结果（2026-09-09）

按 [docs/test-migration-plan.md](./test-migration-plan.md) 执行的 11 阶段循环全部 done（stage-00a 基线整理 → 6 算子对拍轮 → SDK 契约 → 插件双模式 → 总体集成验收），提交链 `chore(jj)` 起每个阶段一个绿提交（bisect 友好），书签 `refactor/operator-architecture` 落在链尾。

- **对拍结论**：csv / text / json / reg / evtx / hrlog 六算子新旧路径归一化后零 diff（工具：tools/parity/compare.mjs，豁免 4 条均附理由）；证据包端到端与苛性包（3 故障成员 → 降级为成员错误，整包不失败）通过。
- **覆盖率**（棘轮逐轮抬升）：Rust 行 82.23% → **84.48%**；前端行 30.25% → **30.51%**。
- **已知限制**（按现状断言、未修复）：见计划文档 §8（会话只增不减、临时目录靠 Drop 清理）及计划头部未竟项清单。
