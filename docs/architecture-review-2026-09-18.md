# 架构评审 — hotech-analyzer-gui（理念对齐与门禁修复）

> 日期：**2026-09-18** · 上一轮：[`docs/architecture-review-2026-09-14.md`](./architecture-review-2026-09-14.md)
> 触发：以 `PHILOSOPHY.md`（五本书提炼）为尺子梳理本仓，同时订正 `CLAUDE.md`。
> 术语沿用 `CONTEXT.md`；C1-C8 条文见 [`docs/constraints.md`](./constraints.md)。

---

## 结论

**主干仍然是健康的，本轮发现的病只有一种：`文档/门禁` 与 `代码` 之间断了线，而且断得很安静。**

- **门禁是红的，没人知道**：`apps/render-verify/src/check.rs` 的跨语言同步测试一直刮 `index.tsx` 的
  `render: "` 字面量，而元数据早已迁到 `renderers.json`——刮出来是**空集**，
  `assert_eq!(10 个, [])` 必红。实测：`cargo test` 21 passed / **1 FAILED**（修复后 22 passed / 0 failed）。
- **同一约束有三份拷贝且各错各的**：`PLAN.md` §6 的 C4/C6 被后续提交推翻、`CONTEXT.md` 的 C5 字段
  清单不全、`CLAUDE.md` 只有摘录。
- **文档描述的对象已经搬走**：`CLAUDE.md` 说渲染器唯一事实源是 `renderers/index.tsx`、规模
  "129 → 2075 行"；实测是 `renderers.json`、**65 → 799 行**。
- **插件体系名存实亡**：`src-tauri/` 对 `plugins/` **零引用**，插件后端是一份不参与编译的副本，
  插件前端缺 `vite.config.ts`。

**处置**：低风险的部分本轮直接修（门禁 + 死码 + 文档）；涉及体系接线的留给后续（见 §三）。

---

## 一、度量基线（2026-09-18）

**窄口径**（`apps/gui/src-tauri/src`，即主程序 Rust）：

| 指标 | 数值 |
|---|---|
| Rust 源文件 / LOC | 38 / 10,408（2026-09-18 hrlog 下线后；此前 41 / 14,273） |
| Rust `#[test]` | 451 处标注（hrlog 下线前） |
| 已注册 Tauri command | **26**（10 算子 + 16 遗留）。与上一行 `#[tauri::command]` 标注数**相等**——hrlog 下线清掉了最后一个"有标注却未注册"的死命令（`load_hrlog`）。注册表条数本身未变：`load_hrlog` 从未被注册 |
| `#[tauri::command]` 标注 | **26**（2026-09-18 hrlog 下线删除 `load_hrlog` 前为 27；全部 26 条均已注册） |

**宽口径**（`apps/gui/src-tauri/src` + `apps/render-verify/src` + `crates/*/src`）：

| 指标 | 数值 |
|---|---|
| Rust 源文件 / LOC | 54 / 18,202 |
| Rust `#[test]` | 516 |

**前端**（`apps/gui/src`，排除 `lib/generated`）：125 文件 / 16,430 行；**vitest 385 用例 / 43 文件**。

**结构规模**：渲染器 **9**（全部完整实现——`hrlog-view` 41 行占位已随 hrlog 功能下线删除）· 算子 **5**（csv/json/text/evtx/reg）· 插件 **1** · workspace crates **5**
（`evtx-tools-core` / `hotech-evtx` / `hotech-operator-sdk` / `hotech_evtx` / `hotech_log_summary`）· Tauri 插件 **3**。

> **不与上轮同比**：09-14 那轮的 22,894 行 / 565 测试未声明口径（是否含当时仍在的孤儿文件
> `evtx_format.rs`、`.claude/worktrees/` 下的副本），本轮数字**不用于声称增减趋势**。

---

## 二、本轮已处置（H 级，均已验证）

> **H1/H2 的来龙**：本轮开始时，工作区里躺着一份**未提交的在途迁移**——`renderers/index.tsx`（93 行改动）、
> 新增 `renderers/renderers.json`（82 行）、`tsconfig.json` 加 `resolveJsonModule`。它把渲染器元数据
> 搬到了 JSON，并在 `index.tsx` 的新头注释里写下「**Rust 侧 `check.rs` 直接解析该 JSON，不再刮本文件的
> 源文本**」——**但 `check.rs` 并没有改**。于是：注释描述的是**意图**，门禁执行的是**旧逻辑**，
> `CLAUDE.md` 描述的是**更旧的形态**。三者互不一致，且**没有一处会报错**——直到有人跑 `cargo test`。
> 本轮把 `check.rs` 补上，让代码追上注释。
>
> **给提交者**：这份迁移尚未提交（`renderers.json` 已 `git add`，另两处未 add）。本轮的 `check.rs` 修复
> 属于同一笔变更的一部分，建议与它一起提交。

| 编号 | 发现 | 证据 | 处置 |
|---|---|---|---|
| **H1** | 跨语言同步门禁**长期红灯** | `check.rs::test_known_renderers_in_sync_with_gui` 刮 `index.tsx` 的 `render: "` → 命中 0；实测 `assertion failed: left=[10 个] right=[]`，21 passed / 1 FAILED | 改为解析 `renderers.json`（用 `serde_json`，不再刮文本）。复验：**22 passed / 0 failed** |
| **H2** | 渲染器唯一事实源写错 | `CLAUDE.md` 说事实源是 `index.tsx` 的 `RENDERER_DEFS`、同步测试"直接读它的 `render` 字面量"、规模"129 → 2075 行" | 订正为 `renderers/renderers.json` + `RENDERER_BINDINGS`；规模实测 **65（folder-view）→ 799（reg-view）** |
| **H3** | C1-C8 **三份拷贝各自出错** | `PLAN.md` §6 C4（"Renderer 只从 props 接收数据"）/ C6（"优先手工维护镜像"）已被推翻；`CONTEXT.md` C5 只列 4 字段，实际 `ReportSource` **10 字段** | 抽出 [`docs/constraints.md`](./constraints.md) 作唯一定义（逐条给条文 + 实测 + 强制手段）；`PLAN.md` §6、`CONTEXT.md` 改为链接；`CLAUDE.md` 只留名字 |
| **H4** | `lib/report.ts` 三个 invoke 包装**零调用**，且带一个**被绿 tsc 掩盖的类型错误** | 递归 grep：`peekReport/loadReport/readSourceFile` 仅自匹配 6 处；签名 `Promise<Report>` 里的 `Report` 实为 **DOM Reporting API 的 `Report`**（`lib.dom.d.ts:26038`）——该文件对 `Report` 只有 `export type … from` 再导出，并无本地绑定 | 删除三个函数，保留类型转出口（17 处 `import type` 在用）。**勘误（同日）**：本条原写"全部 `invoke` 只在 `pipelines/` 由此重新成立"——**错的**：`routes/data.tsx` 与 `components/TauriOverlay.tsx` 各有一处同款懒加载 `invoke` 包装。当时检索漏了动态 `import(...)` 形态，属"检索面决定结论面"错误，已在 `docs/constraints.md` C4 给出完整清单 |
| **H5** | 文档描述的对象已搬走（批量） | `docs/README.md` 自称 `system-forensics-analyzer`、写 SolidJS / 33 模块 / `module` 路由；根 `README.md` 写 SolidStart(Vinxi)；`PLAN.md` §5 写 `csv_store.rs`/`evtx_store.rs`/"`renderers/` 已废除"；`docs/philosophy.md` §2.3 断言 manifest 不含运行时信息 | 三份设计阶段文档加**存档头**；`PLAN.md` 摘掉"完整 DDD 架构定义"身份；`docs/philosophy.md` 逐条**事实订正**（命题保留）；根 README 补两处框架事实 |

---

## 三、未处置的发现（留给后续）

### M 级（有明确风险，建议排期）

| 编号 | 发现 | 证据 | 建议 |
|---|---|---|---|
| **M1** | 插件后端是**不参与编译的副本** | `plugins/csv-table/backend/csv_operator.rs` 7,599 B vs 被编译的 `application/operators/csv_operator.rs` 23,182 B；`operators/mod.rs` 注释自称"ops are defined in their respective plugin directories"，但 `pub mod csv_operator;` 加载的是本地文件 | 要么删副本，要么真接线（把 `plugins/*/backend` 纳入 `include!`/模块树）——**别再留两份不同内容** |
| **M2** | 插件前端**不可构建** | `plugins/csv-table/frontend/` 无 `vite.config.ts`（ADR-0004 §5 要求有），而 `plugin.json` 声明 `frontend.type = "bundle"` | 补 `vite.config.ts`，或把 `type` 改成诚实值（如 `source`） |
| **M3** | 宿主**无插件发现/加载器** | `src-tauri/` 对 `plugins/` 零引用；全仓唯一读 `plugin.json` 的是`apps/gui/src/plugins-contract.test.ts` | 明确二选一：短期把"插件"正名为"**插件样板 + 契约测试**"（诚实），长期补加载器 |
| **M4** | `crates/hotech-evtx`（kebab）是**死 crate** | 三个 Cargo.toml 引用的都是 `hotech_evtx`（snake）；kebab 版零引用 | 删除，或说明其归属（谁编译它？） |
| **M5** | 共享包 `@hotech/ui` 无生产消费者 | 以包名引用的只有 `plugins/csv-table/frontend/index.tsx`（不可构建）；契约测试走**相对路径**；`apps/gui/src` 零引用 | 与 09-14 评审 M2 同源，仍未决 |
| **M6** | ~~`load_hrlog` 是未注册的死命令~~ | ⛔ **已消除（2026-09-18）**：随 hrlog 功能整条下线，`load_hrlog` 与 `hrlog_store.rs` 一并删除 |
| **M7** | 3 条遗留命令**前端零引用** | `peek_report` / `get_report` / `read_source_file` 仍注册（`lib.rs:82,83,85`），而本轮删除的 `lib/report.ts` 包装是它们最后的（死）引用 | 与上轮"摘除 4 条零引用遗留命令"同法处理 |

### L 级（记录在案）

| 编号 | 发现 | 说明 |
|---|---|---|
| **L1** | ~~`hrlog-view` 41 行占位~~ | ⛔ **已消除（2026-09-18）**：随 hrlog 功能整条下线，占位渲染器与其 5 个 vitest 用例一并删除；**当前 9 个渲染器全部完整实现** |
| **L2** | Playwright 未安装 | 09-14 已记录，2026-09-18 复核仍不存在 |
| **L3** | `README.md` 仓库结构表仍缺项 | 本轮加了存档头并修了两处框架事实，未逐条重写（权威表已迁 `CLAUDE.md`） |
| **L4** | vitest 的 React `act(...)` 警告刷 stderr | 43 文件里 `FileListTable` 等未包 `act`；噪音会掩盖真实退出码（见 §四） |
| **L5** | `crates/` 命名双风格 | `evtx-tools-core` / `hotech-evtx`（kebab）与 `hotech_evtx` / `hotech_log_summary`（snake）并存 |
| ~~**L8** 构建产物被纳入版本控制~~ | ✅ **已处置（2026-09-18）**。实测范围比原记的大：**3367 个**（`apps/render-verify/target` 1682 + `crates/hotech_evtx/target` 961 + `crates/hotech-operator-sdk/target` 724；`out/`/`dist/`/`node_modules/` 均为 0）。**本仓由 jj 主导（jj 0.40 + colocated）**，故用 `jj file untrack <三个目录>` 而非 `git rm --cached`——jj 的 `file untrack` 要求路径已被忽略，`.gitignore` 里三者都在（共 7 条 `target` 规则）。**验证**：`jj file list` 里 target 文件数 0；磁盘上文件仍在（`apps/render-verify/target` 3206 个）；跑一次 `cargo test` 后 `git status` 的 target 噪音 **0 条**（原症状消失）。**注意两点**：① `jj status` 会显示这 3367 条 `D`——那是**本次变更要提交的「移出版本控制」**，提交后即消失；② `git ls-files` 仍列着它们，因为 **git 索引要等 jj 导出/提交时才同步**，需要让 git 侧立刻一致可跑 `jj git export` |
| **L6** | `docs/` 下还有**子目录**未逐份清理 | `docs/handoff/*`、`docs/superpowers/plans/*`、`docs/execution/*` 内含 SolidJS 时代的**日期化**交接/计划文档（如 `2026-06-01-evtx-sqlite-migration-plan.md` 的 Tech Stack 仍写 SolidJS）。**本轮未动**——它们有日期、属历史件，误读风险低于"无日期的架构文档" |

---

## 四、本轮改动清单

**代码（2 处）**

- `apps/render-verify/src/check.rs` —— 同步门禁改读 `renderers.json`（解析 JSON 而非刮源文本），
  顶部注释与断言消息同步更正。
- `apps/gui/src/lib/report.ts` —— 删 3 个零调用 invoke 包装；保留类型转出口并写明缘由。

**文档（9 份）**

| 文件 | 动作 |
|---|---|
| `docs/constraints.md` | **新建**：C1-C8 唯一定义（条文 + 实测 + 强制手段） |
| `PHILOSOPHY.md` | **重写**：五本书骨架 + 本仓符号锚点 + 「本仓自有机制」+「本仓无此面」 |
| `CLAUDE.md` | 订正 7 处事实；新增「仓库结构」「插件」两节；合并「渲染器与插件」；170 → 237 行 |
| `CONTEXT.md` | R1-R5 术语裁决；C1-C8 表移交；补「插件」词条；「外部模块」移出 |
| `PLAN.md` | 加「历史迁移计划（存档）」头；§6 加移交说明 |
| `docs/philosophy.md` | 加层次声明 + 8 处事实订正（命题保留） |
| `docs/README.md`、`docs/architecture-overview.md`、`README.md` | 加存档头（README 另修两处框架事实） |
| `apps/gui/README.md` | **整体替换**：原文是 **SolidStart 脚手架自带 README**（标题 `# SolidStart`，零本仓信息），改为准确的 25 行（常用命令 + 指针） |
| `docs/architecture-display.md`、`docs/event-viewer-architecture.md`、`docs/manifest-driven-architecture.md` | 加存档头（三份都在按 SolidJS 时代描述现状） |

**验证（全部实跑）**

| 命令 | 结果 |
|---|---|
| `cargo test`（`apps/render-verify`） | 22 passed / 0 failed（修复前 21 passed / **1 failed**） |
| `bun vitest run`（`apps/gui`） | 43 files / 385 tests passed |
| `bun run lint` | 0 error / 10 warning（均为既有 `react-hooks/exhaustive-deps`） |
| `bunx tsc --noEmit` | 0 error（修改前基线亦为 0） |
| **`bun run check:ddd`（仓库根，端到端）** | **`CHECK_DDD_EXIT=0`** —— lint + 385 vitest + 22 cargo test 全绿 |

> ⚠️ **两个假信号，记下来避免下次误判**：
> 1. **PowerShell 会把子进程 stderr 当 `NativeCommandError`** —— `cargo test` 与 `bun vitest run` 明明全绿，
>    外层仍报 `exit code: 1`。取证方法：`cmd 2>$null | Out-Null; $LASTEXITCODE`（两者实测均为 **0**）。
> 2. **`Select-String -Path 'x/**/*.ts'` 不做递归**（PowerShell 的 `**` 不是 globstar），
>    据此得出的"零引用"结论**不可信**——本轮的"零调用者"结论是用真递归 grep 复核后才成立的。

---

## 五、建议执行顺序

1. **M6 + M7**（删死命令）：纯删除，零风险，立刻减少"代码里存在但不可达"的噪音。
2. **M1**（插件后端副本）：先定"删副本"还是"真接线"——这是 M3 的前置决策。
3. **M3**（插件体系正名 or 接线）：决定 `plugin.json` 是"契约样板"还是"运行时清单"，直接影响 ADR-0004 的措辞。
4. **M2**（插件前端构建）：M3 定了 `type` 的语义之后再补。
5. **M5 + M4**（共享包 / 死 crate）：删或补，二选一，别再挂着。
6. **L4**（vitest act 警告）：独立小任务，收益是"输出可信"。
