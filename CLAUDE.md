# Hotech Analyzer GUI — 开发规范

## 项目概述
主机取证分析 GUI 桌面应用。Tauri v2 壳 + React 前端 + Rust 后端。
bun 唯一包管理器，pnpm/pkg 已清理。

> **最后核对：2026-09-18**（理念层重建 + 约束抽取 + 门禁修复，见 `docs/architecture-review-2026-09-18.md`）。
> 本文档中每一处"选型/状态"都应与代码一一对应；发现对不上时**以代码为准并立刻改本文档**，
> 不要留"文档说 A、代码是 B"的第三态。
>
> **权威分工**（2026-09-18 划定——**本文件不复制下列内容**）：
> 理念 / 约束来源 → `PHILOSOPHY.md`；C1-C8 条文 → `docs/constraints.md`；术语 → `CONTEXT.md`；
> 决策 → `docs/adr/`；架构体检 → `docs/architecture-review-*.md`。

## 仓库结构

根为 bun workspace（`apps/*`、`packages/*`）；`crates/*` 与 `plugins/*` **不在** npm workspace 内。
版本控制：仓库同时有 `.jj/`（Jujutsu）与 `.git/`，提交信息多为 `chore(jj)` / `refactor(...)`。

| 路径 | 是什么 |
|---|---|
| `apps/gui` | **主程序**：Tauri 2 壳 + React/Vite 前端；Rust 在 `apps/gui/src-tauri/` |
| `apps/render-verify` | **Rust 校验器**（独立 crate）：渲染前校验 report.json；`cargo test` 含跨语言同步门禁 |
| `apps/cli` | Bun 小命令行示例，依赖 `packages/analyzer` |
| `packages/hotech-ui` | 共享前端包：**只有 `PluginAPI` 契约，无组件**（生产代码暂无消费者） |
| `packages/analyzer` | 诊断包路径映射的 TS 库 |
| `crates/hotech-operator-sdk` | **算子契约**：`Operator` trait + `OperatorError` |
| `crates/hotech_evtx` / `hotech_log_summary` / `evtx-tools-core` | Rust 库，被 `src-tauri` 以 path 依赖 |
| `plugins/` | 插件目录（当前仅 `csv-table`，**不在编译路径内**，见「插件」节） |
| `tools/parity` | 双检对拍比对器（`compare.mjs` + `allowlist.toml`） |
| `tests/fixtures` / `scripts/` / `out/` | 测试夹具 / 生成脚本 / 产物 |

## 技术栈

### 前端
| 层 | 选型 |
|---|---|
| 框架 | React 18.3 + TypeScript 5.5 |
| 构建 | Vite 5 |
| 路由 | react-router-dom 7 |
| UI 库 | shadcn 4（`radix-ui` 1.6 + class-variance-authority + tailwind-merge + tw-animate-css）+ Tailwind v4 |
| 图标 | lucide-react |
| 表格 + 虚拟滚动 | `src/components/VirtualTable`（`@tanstack/react-table` 8 + `@tanstack/react-virtual` 3） |
| 树 | react-arborist 3 |
| 代码/关键字高亮 | prismjs + react-highlight-words |
| 可拖拽分栏 | react-resizable-panels |
| 测试 | Vitest 2 + happy-dom + @testing-library/react |
| E2E | Playwright **已归档**（2026-10-01）：用例草稿在 `apps/gui/e2e/` 但依赖从未声明/安装过，`perf:e2e` 死脚本已删除；复活步骤见 `apps/gui/e2e/README.md`（前置：先修本机 bun install） |
| Tauri 插件（前端） | `@tauri-apps/plugin-dialog` 2.7 + `@tauri-apps/plugin-fs` 2.4；事件监听另有 `@tauri-apps/api` 的 `listen`（`components/evtx-progress.tsx`）；**文件拖拽**用 `api/webview` 的 `onDragDropEvent`（`lib/file-drop.ts` → `hooks/use-file-drop.ts`，挂在宿主页面） |

> **不要照着旧文档找 AG Grid / react-virtuoso**：两者在 `src/` 里**零 import**。
> `apps/gui/node_modules` 里残留的 `ag-grid-community` / `ag-grid-react` / `@base-ui` / `@melloware`
> 是早期选型的化石依赖（未被任何 package.json 声明），因 `bun install` 在本机崩溃而无法清理，
> 见 `docs/architecture-review-2026-09-14.md` §五。

### Rust 后端
| 层 | 选型 |
|---|---|
| 框架 | Tauri 2 |
| 数据库 | rusqlite 0.37（bundled） |
| 序列化 | serde + serde_json（+ serde_yaml） |
| 类型同步 | ts-rs 12（自动生成 TS interface，**带完备性门禁**：漏一行清单即测试红） |
| 内存映射 | memmap2 0.9 |
| 文本搜索 | `grep` 0.3（grep-searcher）+ memchr + regex |
| 编码检测 | encoding_rs + chardetng + data-encoding |
| .reg 解析 | regashii 0.4 |
| EVTX | **path 引用上游 `E:\Code\evet\evtx-tools\evtx-tools-core` 真身**（2026-10-05 起 vendor 副本退役删除；上游 R36+ 性能优化与 R44+ 索引/白名单即时生效；渲染语义修正一律先落上游再引用，勿再建 vendor） |
| 归档 | zip 2 |
| **算子契约** | `crates/hotech-operator-sdk`（`Operator` trait + `OperatorError`），算法全在该 trait 后面 |
| workspace crates | `crates/hotech_evtx` + `hotech_log_summary`（0.11.2 摘要旁路）；`evtx-tools-core` 通过 Git 引用 [evtx-tools](https://github.com/kitsch-9527/evtx-tools)，版本固定在桌面端 Cargo.toml 的 rev |
| Tauri 插件（Rust） | `tauri-plugin-dialog` 2.7 + `tauri-plugin-fs` 2 + `tauri-plugin-opener` 2（注册于 `src-tauri/src/lib.rs`） |
| 哈希 | ring 0.17（SHA1） |

## 架构：DDD + KISS

### 三层分层
```
Presentation (TS/React) → Application (Rust Store + Command) → Domain (Rust 纯函数)
  通过 Tauri invoke 通信       有 IO + 有状态                   零外部依赖，纯 struct
```

### 管道架构
每个渲染器遵循：`Loader(IO) → Parser(纯) → Transform(纯) → Renderer(Props)`
- Loader 是管道中唯一有 IO 的层（Application 层）
- Parser + Transform 是纯函数（Domain 层）
- **Renderer 拿到的是标识符，不是数据**：`RendererProps = { source, reportRoot }`。
  渲染器自己调 `pipelines/` 里的 loader 取数——但**不得直接调 `@tauri-apps/*`**。
  同等强制的还有**壳**：不接管返回/跳转（不 import `react-router-dom`）、不自己弹文件框
  （不 import `~/lib/dialog`、不渲染 `<input type="file">`）、不自己接管拖拽落盘
  （不 import `~/lib/file-drop` / `~/hooks/use-file-drop`——窗口级监听挂在宿主，挂两次会重复加载）、
  不持有"当前打开哪个文件"的状态——选源文件与返回按钮归 `routes/`
  （工具区 `tool-scaffold.tsx::ToolScaffold` / 数据页 `data.tsx::MemberViewToolbar`）。
  （eslint `no-restricted-imports` + `no-restricted-syntax` 强制，这是 C4 的可检查形式。）

  > **以管理员身份运行时拖拽必然不通**（Windows UIPI 拦掉跨完整性级别的窗口消息；实测见
  > `docs/superpowers/research/2026-09-20-file-drag-drop-path-research.md` §10）——不是代码问题，
  > 靠改代码修不好，也**不要**用 `ChangeWindowMessageFilterEx` 去绕过。程序已内置检测与提示
  > （Rust `is_elevated` + `components/elevation-notice.tsx`）；开发时从**普通权限终端**启动。
  >
  > **拖拽只在 `dragDropEnabled: true` 下工作，且 Windows 上 DOM 收不到文件拖放**——
  > 别照着旧文档/旧代码写 `onDrop + dataTransfer.files`（Tauri 从不给 DOM `File` 注入路径，
  > 那是 Electron）。取绝对路径只能走原生事件；反过来，页内 HTML5 拖拽在 Windows 上会一起失效。
  > 取证与坑清单：`docs/superpowers/research/2026-09-20-file-drag-drop-path-research.md`。
- 管道之间互不感知，无共享状态

### 8 条不可违反约束 (C1-C8)
**唯一定义在 `docs/constraints.md`**（含每条的"强制手段：有门禁 / 仅约定"，并记着三份旧拷贝
各自错在哪）。此处只列名：
- C1 依赖方向 / C2 全局状态禁止 / C3 每管道独立 / **C4 Renderer 不调 Tauri API（且不接管壳）**
- C5 report.json 轻量化 / C6 类型同步 / C7 IO 隔离 / C8 DataPage 编排

> **C4 / C8 的准确含义**（原文"Renderer 只从 props 接收数据"与实现不符，2026-09-14 订正）：
> - **C4** = 渲染器不得 import `@tauri-apps/*`；取数必须经 `pipelines/`。**不是**"渲染器不取数"。
>   2026-09-20 补：**壳**同样归宿主——`sqlite-view` 曾自带选文件/返回，套进工具区后出现两个选文件入口。
> - **C8** = `DataPage` 只做 `switch(render) → resolveRenderer` 并传 `{ source, reportRoot }`；
>   DataPage **会取 report（manifest）本身**（它必须知道有哪些 source），但**不取任何数据源内容**——
>   数据源取数在各渲染器自己（因此每个渲染器都自带 loading / error 态）。原文"取数不在 DataPage"
>   比实现窄，2026-09-18 订正。
>   取数形态的现状与取舍见 `docs/architecture-review-2026-09-14.md` H3。

## 开发约束

### 强制规则
1. **bun 唯一包管理器** — 不加 pnpm/yarn/npm lock 文件
2. **测试 Required** — 新增功能必须带测试，PR 无测试不合并
   - Domain 层纯函数：必须单元测试
   - Renderer：必须 vitest 渲染测试
   - Application Store：必须集成测试
3. **新增依赖：现有依赖优先** — 必须新加时 PR 说明 WHY
4. **shadcn/ui 优先** — 新 UI 组件 `npx shadcn@latest add`，不手写 Tailwind
5. **表格一律走 `components/VirtualTable`** — 结构化多列表格用 VirtualTable（`@tanstack/react-table` + `react-virtual`）；日志/树形用其他组件。**不要引入 AG Grid**——它已不在依赖里，`src/` 零引用。
6. **错误处理** — 分两层：**命令边界**用 Rust `Result<T, String>`（数量随命令面浮动，不写死；
   多在 `application/*`）+ 前端 error state；**算子层**统一用 `hotech-operator-sdk::OperatorError`，
   由 `operator_manager.rs` 以 `.map_err(|e| e.to_string())` 在命令边界转换。注册命令面由
   `src-tauri/tests/command_surface.rs` 看护（注册集 ≡ 前端调用集，白名单须附理由）
7. **版本策略** — semver 宽松（保留 `^`），lock 文件锁定

### 命名约定
- Rust Tauri command：统一 `load_xxx` / `query_xxx` 模式，**不加 `cmd_` 前缀**
- 前端 pipeline 函数：camelCase（`loadCsvTable`, `loadText`）
- Rust 函数：snake_case
- 前端组件：**渲染器**一律 `renderers/<render>/index.tsx`，导出**具名**组件（注册表按名
   import，如 `{ CsvTableRenderer }`）；部分渲染器另留 `export default` 作兼容。其余组件文件名
   两种风格并存（`ErrorBoundary.tsx` 与 `evtx-progress.tsx` 都有），按所在目录既有风格为准

### 文件设计
- **不设硬性行数上限**，以"职责是否单一"判断
- **不建空目录**，模块按需求自然生长
- **类型同步**：Rust struct 加 `#[derive(TS)]`，ts-rs 自动生成 TS 类型到 `lib/generated/`
  - 不得在 `lib/` 下手写镜像类型

### KISS 原则
- 重复但自说明 ≥ 抽象但需跳转
- 不预构不提前抽象（Rule of Three：第三遍重复才考虑提取）
- "解释力也是简洁的一部分"

## 开发流程

### 新增渲染器标准步骤
1. 设计：数据结构 → Rust struct + `#[derive(TS)]`，并在 `src-tauri/src/lib.rs::export_types`
   补一行 `write_ts::<T>(…)`（漏了 C6 门禁即红）
2. Rust 实现：`application/operators/<name>_operator.rs` 实现 `hotech-operator-sdk::Operator` + cargo test。
   `id()` 必须等于 `renderers.json` 的 `render`，`name()`/`extensions()` 必须与那一行的
   `label`/`extensions` 一致——`metadata_sync_tests` 门禁会红。`render_type()` 已是 trait 默认方法
   （= `id()`），无需实现
3. 前端 pipeline：`pipelines/<type>.ts` 薄壳，复用 `pipelines/operator-source.ts` 的
   `loadOperatorSource` / `createOperatorPageLoader`
4. 前端 renderer：`renderers/<render>/index.tsx` + vitest
5. 注册：`renderers/renderers.json` 加一条元数据 + `renderers/index.tsx::RENDERER_BINDINGS` 加一行绑定
   （`buildRendererDefs` 不一致时当场抛错）；`apps/render-verify/src/check.rs::KNOWN_RENDERERS`
   补一行（`test_known_renderers_in_sync_with_gui` 会红，直到你补）
6. 验证：`bun check:ddd` 全绿（lint + vitest + render-verify cargo test）

### 修改现有功能
- 只改需要的层，不变更 DDD 依赖方向
- 改后 `bun check:ddd` 全绿

## DDD 强制执行（三层检查）

| 层 | 手段 | 检测项 |
|---|---|---|
| 1️⃣ 编译期 | Rust 模块可见性 + cargo test | 依赖方向 + KNOWN_RENDERERS 同步 |
| 2️⃣ 静态检查 | eslint `no-restricted-imports` + `no-restricted-syntax` | Renderer 禁调 `@tauri-apps/*` / 禁接管路由与文件框 |
| 3️⃣ CI 脚本 | `bun check:ddd` | lint（0 警告棘轮）+ vitest（覆盖率棘轮）+ render-verify cargo test + clippy + 主程序 cargo test（`--skip evtx`，见下） |

`check:ddd` 命令（**定义在 `apps/gui/package.json`**；根 `package.json` 有同名转发脚本）：
```json
"check:ddd": "bun run lint && bun vitest run && cd ../render-verify && cargo test && cd ../gui/src-tauri && cargo clippy -q -- -D clippy::all -A warnings && cargo test -- --skip evtx"
```
（数量会漂，一律以门禁实跑为准；2026-10-02 加 clippy 环节——`-A warnings` 豁免 ts-rs 上游
`serde(alias)` 解析警告，取舍见 `docs/execution/reports/task-18-report.md`。）

**覆盖面**：主程序 `cargo test` 全量含 EVTX 解析类（占绝对多数耗时，实测约 4.6 分钟）；
本地 `--skip evtx` 跳过它们（数十个）让门禁保持"每次跑"的节奏。
**代价由 CI 兜住**——`.github/workflows/test.yml` 的 `rust-app` job 跑**全量** `cargo test`
（见 `docs/philosophy-review-2026-09-18.md` §二与 §五）。
⚠️ 命令体里的 `cd ../render-verify` 是**相对路径**，所以从仓库根调用时必须走根转发脚本
（`bun run check:ddd`），或先 `cd apps/gui`。另外末环 `cargo test` 需要 MSVC 环境——
Git Bash 下直接跑会因 `/usr/bin/link.exe` 遮蔽 MSVC `link.exe` 而**误报链接失败**，
注入方式见 `docs/` 与项目记忆（不是代码红灯）。

## 渲染器与插件

### 渲染器

**元数据的唯一事实源是 `apps/gui/src/renderers/renderers.json`**（`render` / `label` /
`description` / `module` / `extensions` / `memberDirect`）；组件与图标是代码、JSON 存不下，
按 `render` 值绑在 `renderers/index.tsx::RENDERER_BINDINGS`。两侧集合必须**完全相等**——
`buildRendererDefs` 在模块加载时断言（缺绑定/多余绑定当场抛错），另有测试。

`KNOWN_RENDERERS`、`rendererMap`、`resolveRenderer`、`memberRendererOptions`、`memberRender`
扩展名兜底、工具区工具卡全部自 `RENDERER_DEFS` 派生。**新增渲染器 = 加一条 `renderers.json`
+ 加一行 `RENDERER_BINDINGS`**（外加 `check.rs::KNOWN_RENDERERS` 一行，见「新增渲染器标准步骤」）。

> ⚠️ **"不要手抄渲染器表格"这条规矩刚刚被本文件自己违反过**：旧版写"唯一事实源是
> `renderers/index.tsx` 的 `RENDERER_DEFS`""同步测试直接读它的 `render` 字面量""规模 129 → 2075 行"，
> 而 2026-09-18 实测是：元数据在 `renderers.json`、`check.rs` 刮字面量已刮成空集（门禁长期红灯）、
> 规模实为 **65 行（folder-view）→ 799 行（reg-view）**。要看清单，打开 `renderers.json`。

当前 **9 个渲染器全部完整实现**（2026-09-18 之前唯一的占位——`hrlog-view`（41 行、"只显示总条数"）
——已随 **hrlog 功能整条下线**移除：渲染器 / 管线 / 算子 / `hrlog_store.rs`（3655 行）/ 对拍探针 /
夹具 / 元数据行全部删除，`HipsLog-format-reference.md` 作为格式知识保留）。下线决策见
`docs/philosophy-review-2026-09-18.md`；连带效应：跨语言门禁的 render 值 10 → 9、算子 6 → 5。

> ⚠️ **`.db` 有三种语义**（通用多表库 / EVTX 分析库 / EVTX 消息库），靠**入口**区分而非扩展名；
> **没有任何算子可按扩展名认领 `db`/`sqlite`/`sqlite3`**（有门禁）。细节见 `docs/constraints.md` 的
> 「路由不变量 R1」与 `CONTEXT.md` 的术语行。

### 插件

插件体系的设计见 `docs/adr/0001-plugin-system-design.md` 与 `0004-renderer-plugin-system.md`。
**现状只有 1 个插件**：`plugins/csv-table/`（`plugin.json` 声明 + `backend/` + `frontend/`）。

⚠️ **三条必须知道的事实，否则会改错层**：

1. **宿主运行时没有插件发现 / 加载器** —— `src-tauri/` 对 `plugins/` **零引用**；渲染器注册表
   仍是 `renderers/renderers.json`。全仓唯一读 `plugin.json` 的代码是
   `apps/gui/src/plugins-contract.test.ts`（测试）。
2. **插件后端副本已删（2026-10-02，task-12/ADR-0006）** —— `plugins/csv-table/backend/`
   曾是一份不参与编译的 7.6KB 副本，与被编译的 `src-tauri/src/application/operators/csv_operator.rs`
   （23KB，有测试）构成双真相，已删除。**csv 算子的唯一实现在 `src-tauri/`**；
   `plugin.json` 的 `backend.type = "operator"` 指向宿主算子系统这一事实不变。
   历史：`docs/architecture-review-2026-09-18.md` 的 M 级条目。
3. **插件前端可打包（2026-10-02 起）** —— `plugins/csv-table/frontend/vite.config.ts` 已就位
   （ADR-0004 §5 的 lib 模式，react / @hotech/ui / @tauri-apps 全 external = 宿主单例契约）；
   构建入口是 **`apps/gui` 的 `bun run build:plugin-csv-table`**（plugins/ 不在 bun workspace 内，
   插件目录解析不到 vite，配置因此只做类型导入 + `root` 锚定）。产物 `dist/csv-table-plugin.js`
   已验证。宿主动态加载该 bundle **仍未实现**（ADR-0006 范围冻结，kill criterion 约束）。

## 取数三态：用 `useAsyncData`，不要手写

`src/hooks/use-async-data.ts` 的 `useAsyncData(loader, deps, errorMessage?)` 已封装
`loading / error / data` 三态 + cancel 语义（`let cancelled = false` 那套）。**新的取数一律用它。**

现有 **3 个**渲染器里手写的 cancel 逻辑**是有意保留的**，不要机械替换——见
`docs/architecture-review-2026-09-14.md` §四 第 5 步的实测表：只有 `file-tree-view` 是纯取数可换
（已于 2026-09-14 迁到 `useAsyncData`），其余三个（text-view / reg-view / evtx-view）的 effect
里混着各自的派生状态或视图模式机，硬换会把单一事实源拆成两个。

## 项目文件参考
- `PHILOSOPHY.md` — 本仓工程理念（五本书 + 本仓自有机制 + 「本仓无此面」）
- `docs/constraints.md` — **C1-C8 唯一定义**（含每条的强制手段）
- `CONTEXT.md` — 领域术语表（唯一）
- `docs/adr/0001~0007` — 插件系统 / Sigma 关联 / Operator SDK / 渲染器插件 / SQLite BLOB 长度优先 / 插件体系裁决（0006=ADR-0004 维持+范围冻结，2026-10-02）/ IR 通道判据（0007=SQLite vs 直接 JSON 三题判据，2026-10-02）
- `docs/architecture-review-2026-09-18.md` — 本轮体检（理念对齐 + 文档漂移 + 门禁修复）
- `docs/architecture-review-2026-09-14.md` — 上轮架构评审（H/M/L 分级）+ 建议执行顺序
- `PLAN.md` — ⚠️ **历史迁移计划（存档）**：其 §5 目录结构与 §6 约束已被后续插件化架构取代
- `apps/gui/src/renderers/renderers.json` — **渲染器元数据唯一事实源**（渲染器清单看这里，不要手抄）
- `crates/hotech-operator-sdk/src/lib.rs` — `Operator` trait（全部算子的统一契约）
- `plugins/csv-table/plugin.json` — 唯一插件的声明
- `packages/hotech-ui/src/api/plugin-api.ts` — PluginAPI 契约（生产代码暂无消费者）
- `apps/render-verify/src/check.rs` — KNOWN_RENDERERS 同步门禁（`test_known_renderers_in_sync_with_gui`）
- `apps/gui/src/pipelines/` — Tauri invoke 包装层（**取数命令的唯一入口**）。2026-10-01 起
  取数 invoke **只在 pipelines/**（最后两处管线外遗留——`routes/data.tsx` 取 report、
  `components/TauriOverlay.tsx` 装归档——已收口为 `pipelines/report.ts` / `pipelines/archive.ts`，
  见 `docs/constraints.md` C4 落点表）
- `apps/gui/src/lib/` — 胶水层（类型、列映射、四态 hook）；**不放取数 `invoke`**（2026-09-18 删除了 3 个零调用的死包装）。宿主能力查询是例外且各自有门禁：`lib/dialog.ts`（原生文件框）、`lib/file-drop.ts`（拖拽落盘）、`lib/host-env.ts`（`is_elevated`，见 §10 的 UIPI 说明）
- `apps/gui/src-tauri/src/` — Rust 代码：domain/ + application/ + lib.rs
- `.workbuddy-ai/memory/` — 项目记忆目录（`MEMORY.md` 长期笔记 + `YYYY-MM-DD.md` 日志；已在 `.git/info/exclude` 排除）
