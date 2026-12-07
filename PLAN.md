# Domain-Driven Design Architecture — hotech-analyzer-gui

> ⚠️ **历史迁移计划（存档）** —— 本文档记录的是"单体 → DDD/算子化"那一轮迁移的**计划书**，
> 其 §9 Phase 1-4 **已执行完**；而它描述的"目标态"随后又被**插件化 / monorepo 改造**叠了一层。
> 已知失效处：**§5.1/§5.2 的目录结构**（`csv_store.rs`/`evtx_store.rs` 已不存在、`renderers/` 并未"废除"、
> `lib/report.ts` 并未删除）、**§6 的 C4/C6**（已被后续提交推翻，现为 `docs/constraints.md`）。
> **权威入口**：C1-C8 → `docs/constraints.md`；术语 → `CONTEXT.md`；理念 → `PHILOSOPHY.md`；
> 当前状态 → `docs/project-status.md`。保留它是为了留存这条决策链（先拆 GlobalCache → 再上算子 → 再插件化），
> **不要照 §5 改代码**。

> 本文档定义项目的 DDD 架构、约束和演进规则，指导后续所有功能的开发。

---

## 1. Domain Vision

```
核心域: 通用数据可视化平台 (General Data Visualization Platform)
  ├── 支撑子域: 日志分析引擎 (Log Analysis Engine)
  ├── 支撑子域: 合规检查 (Compliance Checking) — 规划中
  └── 支撑子域: 主机取证分析 (Host Forensics) — 规划中
```

项目的核心价值是：**将结构化/半结构化的采集数据，通过声明式 manifest 路由到对应的渲染管道，以最优的交互形式呈现给分析人员。**

---

## 2. Bounded Contexts

```
┌─────────────────────────────────────────────────────────────────────┐
│                         有界上下文概览                                │
├─────────────────────────────────────────────────────────────────────┤
│                                                                     │
│  ┌──────────────────────┐   ┌──────────────────────────────────┐   │
│  │ Manifest Schema (BC) │   │  Report Ingestion (BC)          │   │
│  │ 纯类型定义，零副作用    │   │  Archive → 解压 → manifest 发现  │   │
│  │ Report, ReportSource  │   │  唯一的 IO 入口点                │   │
│  └──────────┬───────────┘   └──────────────┬───────────────────┘   │
│             │                              │                        │
│             └──────────┬───────────────────┘                        │
│                        ▼                                           │
│  ┌─────────────────────────────────────────────────────────────┐   │
│  │                   Data Pipeline (BC)                        │   │
│  │                                                             │   │
│  │  CSV Pipeline: Load(IO) → Parse(纯) → Transform(纯) → VM   │   │
│  │  JSON Pipeline: Load(IO) → Parse(纯) → Transform(纯) → VM  │   │
│  │  EVTX Pipeline: Load(IO) → Import → Query(只读) → VM       │   │
│  │  HRLog Pipeline: Load(IO) → Import → Query(只读) → VM      │   │
│  │  Text Pipeline: Load(IO) → (Pass) → (Pass) → VM            │   │
│  └──────────────────────────┬──────────────────────────────────┘   │
│                             │                                       │
│                             ▼                                       │
│  ┌─────────────────────────────────────────────────────────────┐   │
│  │             Renderer (BC) — 纯展示层                          │   │
│  │  CSVTable <data: TableData>  — 只消费 props，不调 API        │   │
│  │  JsonTable <data: TableData>                                 │   │
│  │  TextViewer <text: string>                                   │   │
│  │  EvtxViewer <meta: EvtxMeta>                                 │   │
│  │  HrlogViewer <meta: HrLogMeta>                               │   │
│  └─────────────────────────────────────────────────────────────┘   │
│                                                                     │
│  ┌─────────────────────────────────────────────────────────────┐   │
│  │            Log Analysis (BC) — 规划中                        │   │
│  │  事件关联、时间线分析、模式发现                                 │   │
│  └─────────────────────────────────────────────────────────────┘   │
│                                                                     │
└─────────────────────────────────────────────────────────────────────┘
```

---

## 3. Layered Architecture

### 3.1 原则

```
┌─────────────────────────────────────────────────────────────┐
│  Presentation Layer (TypeScript/React)                       │
│  ┌───────────────────────────────────────────────────────┐  │
│  │  DataPage: 编排器。switch(source.render) → 调用管道    │  │
│  │  Renderers: 纯展示组件，只消费 props，不调 Tauri API   │  │
│  │  Pipelines: ViewModel 加载函数，封装 invoke 逻辑      │  │
│  └───────────────────────────────────────────────────────┘  │
│                              │                               │
│                              ▼ (Tauri invoke)                │
├─────────────────────────────────────────────────────────────┤
│  Application Layer (Rust)                                    │
│  ┌───────────────────────────────────────────────────────┐  │
│  │  Tauri Commands: 编排 + IO。唯一能读磁盘、操作 State   │  │
│  │  Store (有状态): CSV/EVTX/HRLog 的数据存活层           │  │
│  │  Domain Layer 的纯函数在这里被调度                       │  │
│  └───────────────────────────────────────────────────────┘  │
│                              │                               │
├─────────────────────────────────────────────────────────────┤
│  Domain Layer (Rust) — 纯函数层，零外部依赖                 │
│  ┌───────────────────────────────────────────────────────┐  │
│  │  Data Structs: Report, TableData, ColumnDef,          │  │
│  │                EvtxEvent, HrLogEvent                   │  │
│  │  Pure Functions: 解析、转换、过滤、排序、ViewModel 构建  │  │
│  │  不调 IO, 不使用 Mutex, 不使用 SQLite                  │  │
│  └───────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
```

### 3.2 依赖方向

```
Presentation → Application → Domain
                (invoke)     (纯函数调用)
```

- **Domain 层不依赖 Application 层**
- **Application 层不依赖 Presentation 层**
- **Presentation 层通过 Tauri invoke 与 Application 层通信**

---

## 4. Data Pipeline — 单链路管道架构

### 4.1 管道契约

每个数据源（`ReportSource`）的 `render` 字段值决定使用哪条管道：

| render | 管道 | 输入 | ViewModel | 渲染器 |
|---|---|---|---|---|
| `csv-table` | CSV Pipeline | bytes → parse → VM | `TableData` | `<CsvTable data={...} />` |
| `json-table` | JSON Pipeline | bytes → flatten → VM | `TableData` | `<JsonTable data={...} />` |
| `text-view` | Text Pipeline | bytes → string → VM | `string` | `<TextViewer text={...} />` |
| `evtx-view` | EVTX Pipeline | bytes → import → SQLite → query → VM | `EvtxMeta` | `<EvtxViewer meta={...} />` |
| `hrlog-view` | HRLog Pipeline | bytes → import → SQLite → query → VM | `HrLogMeta` | `<HrlogViewer meta={...} />` |

### 4.2 管道设计规则

```
每条管道遵循四层结构:

  Loader (IO)           — Application 层, Tauri command 内
  Parser (纯函数)        — Domain 层, &[u8] → domain struct
  Transform (纯函数)     — Domain 层, domain struct → ViewModel
  Renderer (Props)      — Presentation 层, React 组件消费 ViewModel

约束:
  ✅ Loader 是管道中唯一有 IO 副作用的层
  ✅ Parser + Transform 是纯函数，可独立测试
  ✅ Renderer 只从 props 接收 ViewModel，不调 Tauri API
  ✅ 管道之间互不感知，无共享状态
```

### 4.3 有状态数据源（EVTX / HRLog）

这两种数据源需要 SQLite 缓存，因此它们的管道与其他不同：

```
EVTX 管道:
  导入阶段 (Application 层, 有副作用):
    read .evtx file → parse events → write SQLite (导入)
  查询阶段 (Application 层, 只读):
    SQLite query → EvtxEvent[] → EvtxViewModel

  Domain 层贡献:
    struct EvtxEvent, EvtxQuery, EvtxDetail (纯数据结构)
    fn filter_by_level(events, level) (纯函数)
    fn sort_by_time(events) (纯函数)

  约束:
    ✅ SQLite 连接只存在于 Application 层的 Store 中
    ✅ Domain 层不感知 SQLite，只有 struct + 纯函数
    ✅ 查询（read）可以频繁调用，导入（write）只在初始化
```

---

## 5. Code Organization

### 5.1 Rust 端

```
apps/gui/src-tauri/src/
│
├── domain/                          ← Domain 层: 纯 struct + 纯函数
│   ├── mod.rs
│   ├── report.rs                    ← Report, ReportSource (纯 struct, 无 Tauri command)
│   ├── table_types.rs               ← TableData, ColumnDef, CellValue, ColumnType
│   └── parsers/                     ← 纯函数解析器
│       ├── mod.rs
│       ├── csv.rs                   ← &[u8] → Vec<Row> (无 IO, 纯函数)
│       └── json.rs                  ← &[u8] → Vec<Row> (无 IO, 纯函数)
│
├── application/                     ← Application 层: 编排 + Store(TM) + Tauri command
│   ├── mod.rs
│   ├── archive_service.rs           ← load_archive (解压 + 缓存 manifest)
│   ├── manifest_service.rs          ← get_manifest (从缓存或文件读取)
│   ├── csv_store.rs                 ← CSV 有状态 Store + Tauri command
│   ├── evtx_store.rs                ← EVTX SQLite Store + Tauri command
│   ├── evtx_sqlite.rs               ← EVTX SQLite schema + queries
│   ├── hrlog_store.rs               ← HRLog SQLite Store + Tauri command
│   ├── decompress.rs                ← 解压 ZIP
│   ├── file_reader.rs               ← 安全路径解析 + 读文件
│   ├── error.rs                     ← 错误类型
│   └── sha1.rs                      ← SHA1 工具
│
├── renderers/                       ← 【废除】迁移后删除
│
├── lib.rs                           ← 只做模块声明 + Tauri command 注册
│                                     不包含业务逻辑
│
├── main.rs                          ← 入口
│
└── cli.rs                           ← CLI 参数解析
```

### 5.2 TypeScript 端

```
apps/gui/src/
│
├── routes/                          ← 页面级路由
│   ├── index.tsx                    ← HomePage: TauriOverlay (导入页)
│   └── data.tsx                     ← DataPage: TabBar + ViewArea (编排器)
│
├── pipelines/                       ← 数据加载层 (每渲染器类型一个文件)
│   ├── csv.ts                       ← loadCsvTable(reportRoot, path) → TableData
│   ├── json.ts                      ← loadJsonTable(reportRoot, path) → TableData
│   ├── text.ts                      ← loadText(reportRoot, path) → string
│   ├── evtx.ts                      ← loadEvtxMeta(reportRoot, path) → EvtxMeta
│   └── hrlog.ts                     ← loadHrlogMeta(reportRoot, path) → HrLogMeta
│
├── renderers/                       ← 纯展示组件 (只消费 props)
│   ├── index.tsx                    ← render 字符串 → 组件映射表
│   ├── csv-table/index.tsx          ← <CsvTable data={TableData} />
│   ├── json-table/index.tsx         ← <JsonTable data={TableData} />
│   ├── text-view/index.tsx          ← <TextViewer text={string} />
│   ├── evtx-view/index.tsx          ← <EvtxViewer meta={EvtxMeta} />
│   └── hrlog-view/index.tsx         ← <HrlogViewer meta={HrLogMeta} />
│
├── components/                      ← 共享 UI 组件
│   ├── tauri-overlay/index.tsx      ← 拖拽导入 (原 TauriOverlay)
│   ├── tab-bar/index.tsx            ← Tab 导航 (原 Nav)
│   └── ui/                          ← 基础 UI 组件 (Spinner, ErrorBanner, EmptyTip)
│
├── lib/
│   ├── generated/                   ← ts-rs 自动生成的 TS 类型 (与 Rust struct 同步)
│   │   ├── report.ts                ← Report, ReportSource (自动生成)
│   │   └── table-types.ts           ← TableData, ColumnDef (自动生成)
│   └── types.ts                     ← 前端独有类型 (手工维护)
│
├── App.tsx                          ← 纯路由: <Routes> 无 Nav, 无 GlobalCache
├── main.tsx                         ← 入口
├── index.css                        ← Tailwind v4
└── vite-env.d.ts
```

### 5.3 关键删除

| 文件/模块 | 原因 |
|---|---|
| `core/GlobalCache.tsx` | 无全局状态，被 Routes + Rust 端缓存替代 |
| `lib/report.ts` | 类型移入 `lib/generated/`，peek/load 移入 pipelines 或 Rust |
| `lib/rs-invoke.ts` | 废除，功能分散到各 pipeline 文件 |
| `renderers/index.ts` (旧) | 文件扩展名错误，被 `index.tsx` (新) 替代 |
| `core/Nav.tsx` (旧) | 移入 `components/tab-bar/` |
| `renders/` (Rust) | 薄封装层废除，cmd 函数内联到对应 store |

---

## 6. Architectural Constraints (不可违反)

> ⚠️ **本章已移交**：C1-C8 的唯一定义在 [`docs/constraints.md`](docs/constraints.md)。
> 下面的条文是**当年版本**，其中 **C4**（"Renderer 只从 props 接收 ViewModel 数据"）与
> **C6**（"TS 侧优先手工维护镜像"）**已被后续提交推翻**，**C5** 的字段清单也不全。历史留存，勿引用。

### C1: 依赖方向

Domain 层不可依赖 Application 层或 Presentation 层。
Application 层不可依赖 Presentation 层。
Presentation 层只能通过 Tauri invoke 与 Application 层通信。

### C2: 全局状态禁止

前端禁止使用 Context / useReducer 作为全局状态。
唯一的前端"状态"是 URL search params (`?root=xxx&tab=yyy&path=zzz`)。
Rust 端的 `Mutex<T>` 状态只存在于 Application 层的 Store 中。

### C3: 每管道独立

每个渲染管道（CSV / JSON / EVTX / HRLog / Text）是一个独立的纯函数链路。
管道之间不共享状态，不共享配置，不互相感知。
DataPage 的 `switch(source.render)` 是唯一的管道路由点。

### C4: Renderer 不调 API

Renderer 组件不得调用 `invoke`、`@tauri-apps/api`、或任何 Tauri API。
Renderer 只从 props 接收 ViewModel 数据。
Loading / Error / Empty 状态由每个 Renderer 组件自身管理。

### C5: Manifest 轻量化

Manifest (`report.json`) 只包含 `path`、`render`、`label`、`module`、`badge`、`duration` 等必要字段。
禁止向 manifest 添加 `presentation`、`pipeline`、`transform` 等扩展字段。
渲染行为在代码中硬编码默认值，不在 manifest 中声明。

### C6: 类型同步

Rust `struct` 是 ViewModel 类型的 source of truth。
TypeScript 侧的类型**优先**手工维护一份镜像（小型项目手工同步成本低，且零额外依赖）。
如果未来发现类型不同步导致 bug，可引入 `ts-rs` 自动生成（参见 Phase 6）。
ts-rs 自动生成的文件存放在 `lib/generated/`，不手动修改。

### C7: IO 隔离

Tauri command 函数体内，IO（文件读取、SQLite 写入）必须在 Application 层完成。
Domain 层的所有函数必须是无副作用的纯函数：输入 bytes/struct，输出 struct/ViewModel。
Parser 函数的签名应为 `fn parse(input: &[u8]) -> Result<T, Error>`——不含 `Path`、`File`、`Connection`。

### C8: DataPage 编排规则

DataPage 是 TypeScript 端唯一的"编排器"。
它的职责只有一个：`switch(source.render)` → 选管道 → 调 pipelines 函数 → 传 props 给 renderer。
DataPage 不做数据变换、不做状态缓存、不自己管理 loading（loading 归 renderer 自己）。

---

## 7. Data Flow (完整流程)

### 导入流程 (Import Flow)

```
User drops archive (.zip/.7z)
  │
  ▼
TauriOverlay:
  navigate("/data?root=/tmp/extracted_xxx")
  │
  ▼                              ──────── Rust 端 ────────
index.tsx → /data 路由            application/archive_service.rs:
  │                                解压 → 缓存 manifest
DataPage mount:                   返回 reportRoot
  │
  ├── invoke("get_manifest", root) ──→ application/manifest_service.rs
  │                                     从缓存取 → return manifest
  │
  ├── TabBar ← sources[]
  │
  └── current source → switch(render)
```

### 数据渲染流程 (Data Rendering Flow)

```
DataPage:
  ├── source.render = "csv-table"
  │   └── pipelines/csv.ts:
  │       invoke("cmd_load_csv", { root, path })
  │         └── Rust application/csv_store.rs:
  │             read file → domain/csv_parser → TableData
  │       ↓
  │   <CsvTable data={TableData} />
  │     └── 自管 loading/error/empty, AG Grid 渲染
  │
  ├── source.render = "evtx-view"
  │   └── pipelines/evtx.ts:
  │       invoke("cmd_load_evtx", { root, path })
  │         └── Rust application/evtx_store.rs:
  │             read .evtx → parse → SQLite import → return EvtxMeta
  │       ↓
  │   <EvtxViewer meta={EvtxMeta} />
  │     └── 自管 loading/error/empty, AG Grid + detail dialog
  │
  └── ... (json-table, text-view, hrlog-view 同理)
```

---

## 8. Testing Strategy

### 8.1 测试层次

```
┌──────────────────────────────────────────────────────────┐
│  E2E Tests (Tauri + React)                                │
│  Tauri driver 启动 App → 模拟拖拽 → 验证渲染结果          │
│  使用: @tauri-apps/test 或 WebDriver                      │
├──────────────────────────────────────────────────────────┤
│  Renderer Tests (Vitest + Testing Library)                │
│  <CsvTable data={mockTableData} /> → 验证网格渲染正确     │
│  <TextViewer text={"hello"} /> → 验证文本正确             │
│  直接传 props, 不需要 mock Tauri API                     │
├──────────────────────────────────────────────────────────┤
│  Pipeline Tests (Vitest)                                  │
│  loadCsvTable → mock invoke 返回 → 验证返回 ViewModel     │
│  loadEvtxMeta → mock invoke 返回 → 验证返回 EvtxMeta     │
├──────────────────────────────────────────────────────────┤
│  Domain Pure Function Tests (Rust cargo test)             │
│  csv_parser::parse(b"name,age\nAlice,30") → 验证 Row[]   │
│  filter_by_level(events, 4) → 验证过滤结果               │
│  零 IO, 零 mock, 纯输入/输出测试                          │
├──────────────────────────────────────────────────────────┤
│  Application Layer Tests (Rust cargo test)                │
│  csv_store: 内存中测试 load + query + clear               │
│  evtx_store: 临时 SQLite 测试 import + query + detail    │
│  有 IO, 但使用临时目录/临时数据库，自包含                   │
└──────────────────────────────────────────────────────────┘
```

### 8.2 测试规则

- Domain 层函数：**必须**有单元测试，测试即文档
- Renderer 组件：**必须**有 Storybook 或 Vitest 渲染测试
- Application 层 Store：**必须**有集成测试（临时数据库/内存 store）
- E2E 测试：选择性覆盖，每个管道至少一个

---

## 9. Migration Plan（从当前架构迁移到 DDD 架构）

### Phase 1: Rust 端重组 (不改变行为)

```
目标: core/* → domain/*, 废除 renderers/ 薄封装层

步骤:
1. 创建 domain/ 目录，将现有 core/ 模块迁入
2. 创建 application/ 目录，将现有 store/ 模块迁入
3. 将 renderers/ 的 cmd_* 函数内联到对应 store 文件
4. report.rs 拆分为 domain/report.rs (struct) + application/manifest_service.rs (命令)
5. lib.rs 精简为只导入 + 注册
6. 迁移后：cargo test 全部通过
```

### Phase 2: 前端 GlobalCache 拆除

```
目标: 消除全局状态，改为 URL params + Rust 端缓存

步骤:
1. Rust 端实现 manifest 缓存 (application/manifest_service.rs)
   暴露 get_manifest(root) → Report, 从缓存或文件读取
2. TauriOverlay: 调用 load_archive(path) → navigate("/data?root=xxx")
3. DataPage: 从 URL 取 root → invoke get_manifest → 构建 tab
4. 删除 GlobalCache.tsx, 删除 App.tsx 中的 Provider
5. Nav.tsx → TabBar, 移入 DataPage 内部
```

### Phase 3: Renderer 纯展示化

```
目标: Renderer 只消费 props, 内部自管 loading/error/empty

步骤:
1. 新建 pipelines/ 目录, 每个 render 类型一个文件
2. pipelines/csv.ts: loadCsvTable(root, path) → invoke + 返回 TableData
3. 修改每个 Renderer:
   - 移除内部 invoke
   - 从 props 接收 data
   - 自管 loading/error/empty 三态
4. DataPage: 调 pipelines → 传 props → 渲染
5. 每个 Renderer 添加 Storybook/Vitest 测试
```

### Phase 4: ts-rs 接入 (可选，依赖 Rust tooling)

```
目标: Rust struct → TS interface 自动同步

步骤:
1. 在 table_types.rs, report.rs 添加 #[derive(TS)] + #[ts(export)]
2. cargo build 时自动生成 TS 类型到 lib/generated/
3. 前端 import { TableData } from "~/lib/generated/table-types"
4. 删除手动维护的 report.ts 对应部分
```

---

## 10. 工具区子系统（单文件独立分析）

> 决策日期：2026-08-23（grill-me 共识）

### 10.1 系统目的与边界

系统分为两条工作流，目的不同、界面不混：

| 系统 | 目的 | 数据 | 入口 |
|---|---|---|---|
| **报告分析**（既有） | 分析整份采集报告（manifest 驱动） | 归档报告 → `/data?root=` | 主页拖拽导入 |
| **工具区 `/tools`**（新） | 单文件独立分析：不开归档，选一个文件用正式渲染器查看/分析 | 任意单个文件 | 主页「独立分析工具区」链接块 |

- 原 `verify/验证` 命名**全部去除**：路由、页面、组件、文件名、`data-testid`、内部标签。
- 原 `/verify*` 验证页**解体**：Tree/FileTree/Text 迁入工具区；AG Grid 死视图（DetailA/B/C/D、旧 ScrollTableView）删除；TanStack 压测台并入压测子系统（§12）。

### 10.2 工具区三层结构

```
契约层（不变）
  renderers/index.tsx  KNOWN_RENDERERS（8 项）—— 唯一渲染器事实源，render-verify Rust 同步零改动
  ReportSource / reportRoot 渲染器契约不动

组件层（转正 + 收敛）
  components/VirtualTable/  —— 唯一表格基座（§11）
  Tree / FileTreeView / FileListTable —— 从 verify 抽出转正

页面层（/tools 独立子系统：路由 + 通用脚手架）
  routes/tools/index.tsx     启动页：TOOL_DEFINITIONS 卡片渲染
  routes/tools/<tool>.tsx    每工具页：选文件 → 合成 ReportSource → 挂载
```

### 10.3 工具页脚手架

- 一个通用工具页组件 + `TOOL_DEFINITIONS` 声明表（共 11 项）：
  - 8 个 **KNOWN_RENDERERS 卡**（渲染器单一来源生成）
  - 3 个工具附卡：**SQLite、树、文件树**（组件直挂，不进 KNOWN_RENDERERS）
- 每工具页同构：**选文件 → 合成 ReportSource（`reportRoot=dirname`、`path=basename`）→ 挂正式渲染器**；重新选文件触发重载。
- 附卡（SQLite/树/文件树）为"组件直挂"项，不走渲染器注册表。

### 10.4 主页入口

- 主页（TauriOverlay）移除四个硬编码按钮（CSV验证 / 树验证 / 日志验证 / SQLite）。
- 新增「独立分析工具区」链接块（图标 + 文案"不开归档、单文件查看/分析"）→ `/tools`。

### 10.5 文件组织

| 旧 | 新 |
|---|---|
| `routes/verify-log.tsx` | `routes/tools/log.tsx` |
| `routes/verify-tree.tsx` | `routes/tools/tree.tsx` + `tools/filetree.tsx` |
| `routes/verify-csv.tsx` / `verify-tanstack.tsx` / `verify.tsx` | 解体删除（能力并入 tools / VirtualTable / 压测） |
| `routes/verify-data-context.tsx` / `verify-toolbar.tsx` | 折叠进工具脚手架的 per-tool 数据态 |
| `routes/verify-tanstack-filter.tsx` / `verify-cell-text.tsx` | 迁入 `components/VirtualTable/`（FilterPopover / CellText），去"验证"命名 |
| `renderers/sqlite-view` | 路由 `/sqlite` → `/tools/sqlite` |

---

## 11. 表格基座：components/VirtualTable 收敛

### 11.1 决策

`components/VirtualTable`（`useVirtualTable` hook + `VirtualTable` 组件）为**唯一表格基座**。`verify-tanstack-table` 的 `CsvVirtualTable` 不再平行存在。

### 11.2 迁移清单

| 源 | 去向 |
|---|---|
| csv-table renderer | CsvVirtualTable → VirtualTable 特化（loadPage 透传 sorts/filters/search → Rust `query_csv`） |
| json-table renderer | AG Grid → VirtualTable |
| evtx-view `EventTable` | AG Grid → VirtualTable（最大工程，PageLoader 懒加载适配大事件集） |

AG Grid 从渲染器全面退出。`KNOWN_RENDERERS` 8 项不变。

### 11.3 能力保留（CsvVirtualTable 全部并入 VirtualTable）

- 三种显示模式（仅表格 / 列预览 / 字段表）→ VirtualTable 可选 capability（`toolbarExtras` / 内建 prop）
- Rust 加速排序 → loadPage 签名已透传 sorts/filters/search
- 长文本截断 tooltip（CsvCellText）→ VirtualTable 基础 CellText
- 选中行高亮、列开关（至少留一列）→ VirtualTable 基础能力

---

## 12. 性能压测子系统

### 12.1 现状缺陷（已确认）

- `gen:csv / gen:text / gen:tree` 生成器脚本当前**不在磁盘**，`public/test-data/*` **未入 git** —— 压测不可复现。
- Rust 侧无 criterion bench，仅 `csv_store` / `evtx_analysis` 测试内零星计时。
- E2E（Playwright）只做功能断言，无性能指标。

### 12.2 三层递进

| 层 | 位置 | 数据 | 指标 | 门禁 |
|---|---|---|---|---|
| L1 浏览器回归 | `apps/gui/e2e/perf/table-perf.spec.ts` | `scripts/gen-data/` 内存生成器 → 注入 tauri-mock | 首屏渲染 ms、滚动 20k px rAF 帧率、搜索/筛选/排序延迟 | **软阈值 + 趋势报告**（`perf-results.json` vs `perf-baseline.json`，超阈值标红不 fail CI） |
| L2 Rust 管道 | cargo test 计时（已有先例） | 生成字节 / 大 limit | query_csv 大 limit、evtx/reg 解析 | 宽松上限防抖，记录耗时 |
| L3 vitest 冒烟 | useVirtualTable / csv / json 测试 | 10k 行内存数据 | loadPage 限时完成、防 O(n²) 级回归 | 极宽松上限 |

### 12.3 配套

- 数据生成器**重新入库**（纯 TS，无新依赖）：E2E 内存模式 + 手动模式写 `public/test-data/` 供工具页打开。
- VirtualTable 增加**可选 `showPerfStats`**（加载 / 筛选 ms，默认关）：工具页打开大文件即肉眼压测。
- 基线按机器刷新，避免跨机器硬判。

### 12.4 代价

- L1 为新增 Playwright spec（真浏览器较慢）。
- evtx 压测待其 VirtualTable 迁移完成后补（避免测已成定局的东西）。

---

## 13. FAQ

**Q: CSV 什么时候用 SQLite？**

现阶段的 csv_store 是内存 store（所有数据常驻内存），因为 CSV 数据量通常可控（<10万行）。如果将来出现百万级 CSV，可以改为 SQLite 模式，但 pipeline 架构不变——只是 store 实现从内存改为 SQLite。

**Q: "Loading 归 Renderer 自己管"会不会产生代码重复？**

Renderer 各自的 loading/error 视觉可能不同（CSV 用骨架屏，Text 用简单的 `加载中...`）。如果确实需要统一视觉，提取 `<Spinner />`、`<ErrorBanner />`、`<EmptyTip />` 到 `components/ui/`——Renderer 内部按需使用，而不是用一个 Wrapper 包裹所有 Renderer。

**Q: Rust 端的 domain/ 和 application/ 谁负责测试？**

```
cargo test --lib                    # domain/ + application/ 所有测试
cargo test -p hotech_evtx          # EVTX 解析 crate 测试
cargo test -p hotech_log_summary   # 日志汇总 crate 测试
```

Domain 层: 单元测试（零 IO, 纯函数输入/输出）
Application 层: 集成测试（临时文件/临时 SQLite）
这两层都通过 `cargo test` 覆盖，不需要 Tauri 运行时。

---

*本文档是项目的架构契约。后续所有功能开发、PR review、技术决策都应以本文档为基准。如需破坏约束 C1-C8，必须经过团队讨论并更新本文档。*
