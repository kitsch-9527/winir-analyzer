# ADR-0006: 插件体系裁决——维持 ADR-0004，范围冻结为 csv-table 曳光弹

> 状态：已接受（2026-10-02 过夜执行按既定计划代行默认项 A；**用户可晨间推翻**，推翻即转备选 B）
> 日期：2026-10-02
> 决策者：kitsch（过夜自动化代行默认项，依据 `docs/refactor-plan-2026-10-01.md` §7）
> 参考：ADR-0004（渲染器插件系统）、`docs/architecture-review-2026-09-18.md`（M 级条目）、
> `docs/architecture-review-2026-09-14.md`（M2：@hotech/ui 去留）

---

## 背景

ADR-0004（2026-08-24，**已接受**）设计了渲染器插件体系。2026-09-18 架构体检的实测差距：

1. 宿主运行时**没有插件发现/加载器**——`src-tauri/` 对 `plugins/` 零引用，渲染器注册表仍是
   `renderers/renderers.json`；
2. `plugins/csv-table/backend/csv_operator.rs`（7.6KB）**不参与编译**，被编译的是
   `src-tauri/src/application/operators/csv_operator.rs`（23KB，有测试）——同一算子两份真相；
3. 插件前端**不可构建**——`plugin.json` 的 `frontend.type = "bundle"` 是空头承诺，
   ADR-0004 §5 规定的 `vite.config.ts` 不存在；
4. `packages/hotech-ui` 只有 PluginAPI 契约，生产代码零消费者（仅测试经相对路径引用）。

改造计划（`docs/refactor-plan-2026-10-01.md` §1 P0.1）把「插件体系去留」列为唯一大决策点：
**A** = 完成最小曳光弹闭环；**B** = 删 `plugins/` 与 `@hotech/ui`、supersede ADR-0004。

## 决策：A（维持 ADR-0004，范围冻结）

**理由**：ADR-0004 状态是「已接受」——继续推进它不是新决策；废除它才需要用户拍板。
计划 §7 已预置此默认并声明 B 为晨间备选。

**范围冻结（第二系统效应防线）**：

- P2 只做 **csv-table 一个曳光弹**：vite lib 打包（ADR-0004 §5）→ 宿主静态发现 loader
  （fail-closed，结果并入 `RENDERER_DEFS` 单一事实源，不许出现第二张注册表）→ 后端副本
  二选一 → `plugins/**` eslint 禁直调 invoke（插件只走 PluginAPI）。
- **其余 8 个渲染器的迁移显式冻结**（ADR-0004 实施计划步骤 4 搁置）。
- PluginAPI（ADR-0004 §4）打样期间**只消费不扩展**。
- 明确不做（KISS）：热加载、远端插件、marketplace、iframe 隔离。

**Kill criterion**：选 A 后 **2 个迭代**打样仍未闭环（loader 未并入单一事实源或双模式
对拍不过）→ 自动转 B，交用户执行。

**联动裁决（P0.4）**：`packages/hotech-ui` **随 A 保留**——csv-table 前端将经
`@hotech/ui` 消费 PluginAPI，共享包获得首个真实生产消费者（M2 悬置的消费者问题以此闭合）；
若未来转 B，则整包随之删除。

## 备选方案（B，保留给用户）

删除 `plugins/`、`packages/hotech-ui`，ADR-0004 标注 superseded-by 本 ADR；
渲染器保持宿主注册表单轨。触发条件：kill criterion 到期，或用户判断插件化收益
不抵维护成本。按 Rule of Three：出现第三个真实的"第三方格式接入"需求时再重立插件体系。

## 影响

- 正面：悬置三连（加载器、双真相副本、不可构建前端）进入**有终点的收口轨道**，
  每项都有出口门禁（task-12/14）；`@hotech/ui` 的去留不再悬置。
- 负面：若用户晨间推翻转 B，task-12/14 的投入沉没（两者均小步可逆，损失可控）。

## 执行映射

| 事项 | 任务 |
|---|---|
| 后端副本二选一 | task-12 |
| vite 打包 + 静态 loader + plugins 禁 invoke | task-14（拉伸任务，kill criterion 约束） |
| 晨间向用户呈报本裁决 | task-15 |
