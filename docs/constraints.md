# 架构约束 C1-C8（不可违反）

> 本文件是 C1-C8 的**唯一定义**。`PLAN.md` §6（历史迁移计划）、`CONTEXT.md`（术语表）、
> `CLAUDE.md`（操作手册）都不再复制条文，只保留编号与链接。
>
> 最后核对：**2026-09-18**。此前 C1-C8 存在**三份拷贝且各自出错**——`PLAN.md` §6 的 C4/C6 被
> 后续提交推翻、`CONTEXT.md` 的 C5 字段清单不全、`CLAUDE.md` 只有摘录。核对过程与证据见
> `docs/architecture-review-2026-09-18.md`。
>
> **「强制手段」列只写两类事实**：**有门禁**（给命令或测试名）或**仅约定**（无自动化门禁，
> 靠评审与人工核查）。不写"部分实现""正在补"这类会腐化的过程态。

---

## 约束表

| 编号 | 约束 | 强制手段 |
|---|---|---|
| C1 | 依赖方向 | domain 侧**有门禁**（`tests/arch_purity.rs`）；App→Pres 方向仅约定 |
| C2 | 全局状态禁止 | **有门禁**（eslint 禁 `createContext` + 3 处局部 Provider 白名单，2026-10-02 起） |
| C3 | 每管道独立 | 仅约定 |
| C4 | Renderer 不调 Tauri API / 不接管壳 | eslint `no-restricted-imports` + `no-restricted-syntax` + `bun run lint` |
| C5 | report.json 轻量化 | **有门禁**（`check.rs::test_render_mapping` render 白名单 + `test_report_fields_are_allowlisted` 字段白名单，2026-10-02 起） |
| C6 | 类型同步 | `lib.rs::export_types` → `assert_export_list_is_complete()`（已纳入 `check:ddd`） |
| C7 | IO 隔离 | domain 侧**有门禁**（同 C1 的 `tests/arch_purity.rs`）；command 边界仅约定 |
| C8 | DataPage 编排 | 调用面纯度**有门禁**（`data.test.tsx` C8 用例）；编排归属仅约定（有渲染测试） |

---

### C1 依赖方向

Domain 层不依赖 Application / Presentation；Application 层不依赖 Presentation；
Presentation 只经 Tauri invoke 与 Application 通信。

**实测（2026-09-18）**：`apps/gui/src-tauri/src/domain/` 内 `std::fs` / `rusqlite` / `tauri::` /
`use std::path` **命中 0**。

**强制手段：有门禁（2026-10-02 起，domain 侧）。**
`apps/gui/src-tauri/tests/arch_purity.rs::domain_layer_has_no_io_or_framework_dependencies`——
递归扫 `src/domain/` 全部 `.rs`，裸子串匹配上面四类符号，命中即红并点名文件（已用故意漂移
临时文件验证有牙）。代价：domain 源码**含注释**都不得出现这些符号（措辞用「数据库驱动」等指代）；
换来门禁与本文"实测"同一把尺子。Application→Presentation 方向仍仅约定（grep 复核）。

### C2 全局状态禁止

前端禁止用 Context / useReducer 作**全局**状态；唯一的前端"状态"是 URL search params
（`?root=xxx&tab=yyy&path=zzz`）。Rust 端 `Mutex<T>` 只存在于 Application 层 Store。

**实测（2026-09-18）**：`createContext` 共 3 处，均为**局部 Provider**
（`renderers/reg-view/index.tsx`、`components/sidebar/file-tree.tsx`、`components/ui/sidebar.tsx`）。

**强制手段：有门禁（2026-10-02 起，前端侧）。** `bun run lint` 的 `no-restricted-syntax`
双选择器（`createContext` 直接调用与 `React.createContext` 成员调用）覆盖 `src/**`，
3 处既有局部 Provider 在 `eslint.config.mjs` 末尾白名单（组件库两处整条豁免；
`reg-view` 保留 C4 的 input-file 禁令只摘 C2——flat config 后块覆盖前块，
渲染器块因此也带全 C2 选择器防开洞）。已用故意漂移双点位验证有牙：非白名单
`createContext` 红、渲染器 `<input type="file">` 仍红。Rust 端 `Mutex<T>` 归属仍仅约定。
条文原文"禁止 Context/useReducer"措辞**过宽**的注记保留：它禁的是全局状态，
局部 Provider 是合规的。

### C3 每管道独立

管道之间不共享状态、不共享配置、互不感知。渲染路由点是
`renderers/index.tsx::resolveRenderer`（调用点：`routes/data.tsx::DataPage`、
`routes/tools/tool-scaffold.tsx`）。

**强制手段：仅约定。** 唯一相关测试 `renderers/index.test.tsx` 断言的是
"元数据集合 == 代码绑定集合"，**不覆盖**"管道间无共享状态"。

### C4 Renderer 不调 Tauri API

渲染器**不得** import `@tauri-apps/*`；取数必须经 `pipelines/`。
**不是**"渲染器不取数"——渲染器自己取数，props 里传的是**标识符** `{ source, reportRoot }`。

> **壳与选文件同属宿主（2026-09-20 补）**：渲染器还**不得**接管壳——不 import
> `react-router-dom`（返回/跳转）、不 import `~/lib/dialog`、不渲染 `<input type="file">`；
> 也**不得**持有"当前打开哪个文件"的状态——那是宿主的（工具区
> `routes/tools/tool-scaffold.tsx::ToolScaffold`、数据页 `routes/data.tsx::MemberViewToolbar`）。
> 踩坑史：`renderers/sqlite-view/index.tsx` 曾自带「选择 DB 文件」+ 返回箭头，套进工具区脚手架后
> 变成两个选文件入口，且脚手架栏显示的文件名不随渲染器内换库更新（同屏两份"当前文件"真相）；
> 2026-09-20 删掉该壳，`renderers/index.tsx::RENDERER_BINDINGS` 的 sqlite-view 行不再特判。
>
> **拖拽落盘同理（2026-09-20 补）**：文件拖拽是**窗口级**原生事件（`lib/file-drop.ts`），
> 挂在宿主页面（`components/TauriOverlay`、`routes/tools/tool-scaffold.tsx`）上；
> 渲染器**不得**再挂一次——Tauri 用同 label 广播，两处监听 = 同一个文件被加载两遍
> （取证见 `docs/superpowers/research/2026-09-20-file-drag-drop-path-research.md` §3.1）。

**实测（2026-09-20 二次复核，拖拽落地后重跑）**：`renderers/` **产品代码**内
`@tauri-apps/*` 命中 **0**、`react-router-dom` **0**、`~/lib/file-drop` / `~/hooks/use-file-drop` **0**；
`import ~/pipelines/*` **12 处**。（同目录**测试文件**里有 5 处 `@tauri-apps` mock，不计入门禁。）

**强制手段：有门禁** —— `apps/gui/eslint.config.mjs` 对 `src/renderers/**`（**测试文件除外**）的
`no-restricted-imports`（`@tauri-apps/*` / `react-router-dom` / `~/lib/dialog` /
`~/lib/file-drop` / `~/hooks/use-file-drop`）+ `no-restricted-syntax`（`<input type="file">`），
由 `bun run lint` 执行。

> **边界更正（2026-09-18，第二次订正）**：曾写"唯一允许 `@tauri-apps/*` 的目录是 `pipelines/`"，
> 后又写"**`invoke` 只出现在 `pipelines/`**"——**两句都不准确**。按 `@tauri-apps` 全形态检索（含动态
> `import(...)` 与 `typeof import(...)`）的实测清单：
>
> | 落点 | 用途 |
> |---|---|
> | `pipelines/{text,sqlite,reg,evtx-analysis,operator-source,report,archive}.ts` | `invoke`：**取数命令的唯一入口** |
> | `lib/dialog.ts` | `plugin-dialog`（非取数；壳的"选文件"入口） |
> | `lib/file-drop.ts` | `api/core` 的 `isTauri` + `api/webview` 的 `onDragDropEvent`（非取数；壳的"拖拽落盘"入口） |
> | `lib/host-env.ts` | `api/core` 的 `isTauri`/`invoke`：`is_elevated`（**非取数的宿主能力查询**；管理员运行时 UIPI 会拦掉拖放，见 research §10） |
> | `components/evtx-progress.tsx` | `api/event` 的 `listen`（非取数） |
>
> 2026-09-20 订正：`routes/tools/tool-scaffold.tsx` 已不再 import `api/path`——它改用纯函数
> `lib/path.ts` 的 `dirname`/`fileName`（少一次 IPC，且反斜杠归一为正斜杠），文件身份改由 URL 承载。
>
> **2026-10-01 收口**：最后两处管线外遗留 invoke——`routes/data.tsx` 取 report、
> `components/TauriOverlay.tsx` 装归档——分别迁入 `pipelines/report.ts::loadManifest` 与
> `pipelines/archive.ts::loadArchive`。**取数 invoke 从此只在 `pipelines/`**；上表其余落点
> 均为非取数的壳能力（选文件/拖拽/宿主环境/事件），不算违例。
>
> **教训**：第一次漏判是因为检索模式只覆盖 `invoke(` 与 `from "@tauri-apps/…"`，漏掉动态 import——
> 与本文件 §"三份旧拷贝"同类的"检索面决定结论面"错误。

### C5 report.json 轻量化

manifest（`report.json`）只包含必要字段；**禁止**加 `presentation` / `pipeline` / `transform`
等扩展字段——渲染行为在代码中定默认值，不在 manifest 里声明。

**真实字段（`domain/report.rs::ReportSource`，2026-09-18，共 10 个）**：
`path` / `module` / `label` / `render` / `group` / `files` / `badge` / `duration` /
`summary` / `error`；`Report` 层另有 `config_name` / `time` / `total_seconds` / `error` /
`summary` / `sources` / `variables`。

> 两份旧拷贝都错：`PLAN.md` 列 6 个（漏 `group`/`files`/`summary`/`error`），
> `CONTEXT.md` 列 4 个。另需注意：**`report.json` 含运行统计**（`total_seconds`、
> `summary{passed,failed,skipped}`、`badge`、`duration`）——"manifest 不含运行时信息"是
> 已废弃的命题，见 `docs/philosophy.md` 的订正说明。

**强制手段：有门禁（2026-10-02 起，字段白名单全量）。**
`apps/render-verify/src/check.rs::test_report_fields_are_allowlisted`——对
`tests/fixtures/report/**/report.json` 的**原始 JSON** 查键（serde 会静默丢弃未知字段，
类型化解析看不见扩展字段，必须查原始键）：Report 层 ⊆ 7 字段、ReportSource 层 ⊆ 10 字段
（口径=上面实字段清单），多余字段即红并点名（已用含 `presentation`/`pipeline` 的
canary 夹具验证有牙）。**白名单而非黑名单**：新合法字段须显式进 `REPORT_KEYS`/
`SOURCE_KEYS` 并附说明，禁令双向生效。`render` 值白名单仍由
`check.rs::test_render_mapping` 把守。

### C6 类型同步

Rust `struct` 是 ViewModel 类型的 source of truth；ts-rs 自动生成到 `apps/gui/src/lib/generated/`；
**不得手写镜像类型**。

**实测（2026-09-18）**：`lib/generated/` 34 个产物。

**强制手段：有门禁**（2026-09-18 起真正被 `check:ddd` 执行到）——
`apps/gui/src-tauri/src/lib.rs::export_types` 在写清单后调用
`assert_export_list_is_complete()`：扫描源码里所有带 `TS` derive 的类型，
与导出清单做差集，**漏一个即 panic**（评审 H4 落地）。

> `PLAN.md` §6 的旧 C6 写"TS 侧**优先手工维护镜像**……未来可引入 ts-rs"——已被推翻。

### C7 IO 隔离

Tauri command 是唯一 IO 入口。Domain 层函数必须无副作用：签名形如
`fn parse(input: &[u8]) -> Result<T, E>`，不含 `Path` / `File` / `Connection`。

**实测（2026-09-18）**：同 C1（`domain/` 四类 IO 符号命中 0）。

**强制手段：domain 侧有门禁**（同 C1：`tests/arch_purity.rs`，2026-10-02 起）；
Tauri command 边界的 IO 收口仍仅约定，精确边界见 C4 的"边界更正"。

### C8 DataPage 编排

`DataPage` 只做两件事：**取 report（manifest）本身** + `resolveRenderer(source, reportRoot)` 路由。
**数据源内容的取数不在 DataPage**，而在各渲染器自己（因此每个渲染器自带 loading / error 态）。

> **条文订正（2026-09-18）**：旧条文写"取数不在 DataPage"，但实现里 `routes/data.tsx` 用
> `useAsyncData` + 自己的 `invoke` 包装取 report。这不是"实现违规"，而是**条文比意图窄**——
> DataPage 必须知道有哪些 source 才能路由。已按"取 report 而不取数据源内容"重写。

**强制手段：调用面纯度有门禁（2026-10-02 起）。**
`routes/data.test.tsx` 的「C8 编排纯度」用例：渲染 + 交互一轮后断言 `invoke` 调用面
⊆ report 类命令白名单（当前仅 `get_manifest`），出现任何数据源命令即红并点名
（已用临时给管线加 `operator_meta` 的故意漂移验证有牙）。编排归属本身（路由分支、
不 import 数据源管线）仍仅约定。

---

## 路由不变量（非 C1-C8，2026-09-18 增补）

### R1：没有任何系统算子按扩展名认领 `db` / `sqlite` / `sqlite3`

`.db` 在本仓有**三种语义**（术语见 `CONTEXT.md`），靠**入口**区分，不靠扩展名：

| 入口 | 消费者 |
|---|---|
| 工具区「SQLite 数据库」卡 / `render: "sqlite-view"` | `application/sqlite_store.rs` 的 4 条命令（**无全局状态**，每次传 `db_path`） |
| `module: "evtx-analysis"`（必须带） | `operators/evtx_operator.rs`（算子路径） |
| `evtx-rule-selector` 选文件 → `parse_evtx_file` 的参数 | `application/evtx_analysis.rs`（查表用，不渲染） |

**为什么要这条**：算子若认领了这些扩展名，`operator_load_file` 的 `find_by_extension` 会**静默遮蔽**
`sqlite-view` 的入口，使"谁处理 `.db`"取决于扩展名与注册顺序——hrlog 下线前正是如此。

**强制手段：有门禁** —— `operators/mod.rs::metadata_sync_tests` 的两条：
`no_operator_claims_sqlite_extensions`（清单侧）与
`sqlite_extensions_are_not_resolvable_by_extension_only`（注册表侧，并断言 `evtx-analysis` 提示能命中 `evtx-view`）。
已用「给 `RegOperator` 临时加 `db`」验证两条都会红。

**顺带**：`.db` 分支的错误信息已据此改写——原先笼统的「不支持的文件类型: .db」改为提示
「需要 module=\"evtx-analysis\"；通用 SQLite 请走 sqlite-view」，因为确实没有任何算子按扩展名认领它。

---

## 三份旧拷贝分别错在哪（2026-09-18 取证）

| 约束 | `PLAN.md` §6 | `CONTEXT.md` | 代码实际 |
|---|---|---|---|
| C4 | "Renderer **只从 props 接收 ViewModel 数据**" | 已订正为"不得 import `@tauri-apps/*`" | `renderers/` 内 `invoke(` 0 处、`import ~/pipelines/*` 13 处 → **CONTEXT 对** |
| C6 | "TS 侧**优先手工维护镜像**" | "Rust struct 是 source of truth，ts-rs 自动生成" | `lib/generated/` 34 个产物 + 完备性门禁 → **CONTEXT 对** |
| C5 | 6 个字段 | 4 个字段 | `ReportSource` 实为 **10 个字段** → **两份都不全** |
