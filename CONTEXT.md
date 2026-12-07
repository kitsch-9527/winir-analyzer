# CONTEXT.md — hotech-analyzer-gui 领域模型

> 最后更新：2026-09-20（新增「SQLite 值解码」五术语：存储类别 / 值形态 / 推测语义 / 判定链 / 显式断言）。
> 上一轮 2026-09-18（术语裁决 R1-R5：`report.json` 正名 / 补「插件」词条 / 「外部模块」移出 /
> 共享包消费者表述订正 / 扩展名推断方向订正；**C1-C8 表移交给 `docs/constraints.md`**）。
> 上一轮 2026-09-14：算子清单 / 管线举例 / 共享包表述，C4/C8 措辞订正。

---

## 核心域

**通用数据可视化平台**（General Data Visualization Platform）

将结构化/半结构化的采集数据，通过声明式插件路由到对应的渲染管道，以最优的交互形式呈现给分析人员。

---

## 术语表

### 数据源相关

| 术语 | 定义 | 示例 |
|---|---|---|
| **证据包** | 采集端产出的 ZIP/目录，包含 report.json + 数据文件 | `output.zip` |
| **report.json** | 证据包内的声明文件，描述每个数据文件的渲染方式。**含运行统计**：报告级 `total_seconds` / `summary{passed,failed,skipped}`，源级 `badge` / `duration` | `report.json` |
| **manifest** | `report.json` 的**历史别名**（旧称）。它仍活在本仓的两处：C5 约束名与 `application/manifest_service.rs` 文件名。文档与代码提到「manifest」时**一律指 report.json** | — |
| **ReportSource** | report.json 中的一个数据源条目。**实际 10 个字段**（`domain/report.rs`）：`path` / `module` / `label` / `render` / `group` / `files` / `badge` / `duration` / `summary` / `error` | `{ path, module, render, label }` |
| **数据源** | 一个需要渲染的文件（由 ReportSource 描述） | `process/list.csv` |
| **`.db` 文件（三种语义）** | 同一扩展名在本仓有三种互不相同的用途，**靠入口而非扩展名区分**：① 通用多表数据库 → `sqlite-view`（走 `sqlite_store` 命令，多表浏览）；② EVTX 分析库（`parse_evtx_to_db` 产物）→ `EvtxOperator`，**必须带 `module="evtx-analysis"` 提示**；③ EVTX 消息库（`hotech-msg-*.db`）→ 不是渲染数据集，由 `parse_evtx_file` 当**查表参数**用。**没有任何算子按扩展名认领 `db`/`sqlite`/`sqlite3`**（有门禁，见 `docs/constraints.md` 路由不变量 R1）。_Avoid_: 只说「db 文件」而不点明是哪种 | `log.db` / `analysis.db` / `hotech-msg-*.db` |

### SQLite 值解码相关

| 术语 | 定义 | 示例 |
|---|---|---|
| **存储类别 (Storage Class)** | SQLite **值级**的实际存储形态：null / integer / real / text / blob。与列的**声明类型**及其亲和性无关——同一列里可以出现任意类别。_Avoid_: 泛指「类型」 | `data` 列声明 `BLOB`，274 行实际全是 blob 类别 |
| **值形态 (Form)** | **判定链**对字节**形状**给出的结论，是**确定的结构判据**：`empty` / `u32` / `u64` / `nul-text` / `json` / `hexdump`。只描述字节是什么形状，**不含**对含义的猜测 | `01 00 00 00` → 值形态 `u32` |
| **推测语义 (Hint)** | 在**值形态**之上对**含义**的低置信猜测：`unix-seconds` / `filetime` / `bool`。必须在 UI 上标注为推测，**不得覆盖**主显示值 | `1789612681` → hint `unix-seconds` |
| **显式断言 (Explicit Assertion)** | 分析师通过**列时间戳开关**声明「这一列是时间」。优先级高于**推测语义**：断言一旦成立，该列不再显示 `⏱`——猜测已被人的确认取代。UI 必须让两者可辨，不得混为一谈 | 点开 `create_ts` 列开关 → 全列按时间渲染，`⏱` 消失 |
| **判定链 (Decode Chain)** | 把 BLOB 字节映射到**值形态**的有序规则。顺序为**长度优先**（理由见 `docs/adr/0005`），末尾必有 hexdump 兜底，因此**永远不回答「未知」**——这正是它必须配「原始字节可回看」的原因 | `len==4 → u32` 排在「尾部 NUL → 文本」**之前** |

> **Flagged ambiguity（2026-09-20）**：「类型」在本仓有三个不通用法——SQLite **列声明类型**（`PRAGMA table_info` 的 `type`）、
> **存储类别**（`typeof()` 的值级结果）、以及 ts-rs 生成的 **TS 类型**。凡指 SQLite 值级那一个，一律写**存储类别**，不写「类型」。
> 「值形态」也不得简写成「类型」。

### 插件体系相关

| 术语 | 定义 | 示例 |
|---|---|---|
| **算子 (Operator)** | 能处理特定文件格式的独立模块；实现 `hotech-operator-sdk::Operator` trait | CsvOperator, EvtxOperator |
| **系统模块** | **算子**的一种分类：编译进主程序的算子（当前全部 5 个算子都是这一类）。注意它与「插件」是**两个正交的轴**——算子 = 后端处理能力，插件 = plugin.json 声明的前后端打包单元 | csv, json, text, evtx, reg |
| **插件 (Plugin)** | `plugins/<id>/` 下自包含的声明单元：`plugin.json` + `backend/`（算子实现，**可缺省**——csv-table 的算子唯一实现在宿主 `src-tauri/src/application/operators/`，插件侧副本已于 2026-10-02 删除，见 ADR-0006）+ `frontend/`（UI）。**当前只有 1 个**：`csv-table`（现为 `plugin.json` + `frontend/`）。⚠️ 宿主运行时**没有**插件发现 / 加载器——`src-tauri/` 对 `plugins/` 零引用，渲染器注册表仍是 `renderers/renderers.json` | `plugins/csv-table/plugin.json` |
| **算子注册表 (OperatorRegistry)** | 管理所有已注册算子的容器 | `registry.register(CsvOperator)` |
| **算子描述符 (OperatorManifest)** | 算子的声明式元数据 | id, name, extensions, render |
| **会话 (Session)** | 一个算子加载文件后的状态 | session_id → db_path |

> **已移出术语表（2026-09-18）**：「**外部模块**」（独立编译、经子进程加载的算子，如 `hrlog-decoder`）——
> 该机制**从未在本仓存在**：全仓 `src-tauri/src/` 零 `Command::new`，SDK 也无对应概念。
> 它现在的唯一去处是 `docs/adr/0001-plugin-system-design.md` 的历史注记。

### 渲染相关

| 术语 | 定义 | 示例 |
|---|---|---|
| **渲染器 (Renderer)** | 前端展示组件；入参是标识符（`source`/`reportRoot`），自己经管线取数 | CsvTableRenderer, EvtxViewRenderer |
| **渲染类型 (render)** | 渲染器的唯一标识 | "csv-table", "evtx-view" |
| **管线 (Pipeline)** | 封装 Tauri invoke 的数据加载层（**取数命令的唯一入口**）。2026-10-01 收口后**取数 invoke 只在 `pipelines/*`**（7 个文件，含 `report.ts` / `archive.ts`）；`@tauri-apps/*` 其余落点均为非取数壳能力：`lib/dialog.ts`（plugin-dialog）、`lib/file-drop.ts`（拖拽）、`lib/host-env.ts`（is_elevated）、`components/evtx-progress.tsx`（api/event） | `loadCsvOperator`, `loadJsonOperator`, `loadEvtxOperator`, `loadRegOperator`, `loadManifest`, `loadArchive`；共享适配器 `loadOperatorSource` |
| **ViewModel** | 渲染器消费的数据结构 | TableData, EvtxMeta, TextMeta |

### 测试相关

| 术语 | 定义 | 示例 |
|---|---|---|
| **双检对拍 (Parity Diff)** | 同一批固定样本分别在迁移前旧路径与迁移后新路径上执行，diff 两者的 command JSON 输出与 SQLite dump，以判定行为等价 | csv 样本经旧 csv_store 与新 csv_operator 各跑一遍，`.dump` 无差异 |
| **测试循环 (Test Loop)** | 以算子为粒度的串行验证轮次：每轮经入口门禁 → 对拍 → 新增测试 → 出口门禁，全绿才进入下一轮 | csv 轮 → text 轮 → … → 插件双模式轮 |
| **循环门禁 (Gate)** | 一轮开始与结束必须满足的条件；入口门禁 = 全量测试绿，出口门禁 = 对拍 diff 为空且该轮新增测试绿 | — |
| **双模式 (Dual Mode)** | 插件既可被宿主加载运行，也可独立运行（工具区场景），两条路径对同一输入产出一致结果 | csv-table 插件宿主渲染 vs 独立 dev 模式 |
| **棘轮 (Ratchet)** | 覆盖率类指标的门禁方式：只要求不低于上一轮，绝不许回退；绝对阈值待数据充分后再定 | csv 轮 82% → text 轮不得低于 82% |
| **故障归零 (Failure Closure)** | 同一故障重复出现两次后触发的处置制度：定位层、说清机理、给出最小复现，并补回归测试方可继续 | — |
| **苛性证据包 (Adversarial Report)** | 故意混装多源数据并埋入故障成员的合成证据包，用于总体集成验收 | 含缺失文件条目、未知 module 值、路径穿越条目的合成 zip |
| **预期行为表 (Expectation Spec)** | 苛性证据包中每个成员的期望结局声明（正常 / 成员级错误 / 包级错误），是总体验收的断言依据 | `{ "process/list.csv": "ok", "bad/x.evtx": "member-error" }` |

### 分析相关（下阶段）

| 术语 | 定义 | 示例 |
|---|---|---|
| **Sigma 规则** | 行业标准的日志检测规则格式 | YAML 格式，定义检测条件 |
| **标准化事件** | 第一层 Sigma 规则输出的统一事件格式 | 专属 Sigma Correlation 消费 |
| **Sigma Correlation** | Sigma 的跨事件关联扩展 | 事件计数、值关联、时间差关联 |

---

## 有界上下文

```
┌─────────────────────────────────────────────────────────────┐
│                         有界上下文概览                        │
├─────────────────────────────────────────────────────────────┤
│                                                             │
│  ┌──────────────────────┐   ┌──────────────────────────┐   │
│  │ Manifest Schema (BC) │   │  Report Ingestion (BC)   │   │
│  │ 纯类型定义，零副作用    │   │  Archive → 解压 → manifest │   │
│  │ Report, ReportSource  │   │  唯一的 IO 入口点          │   │
│  └──────────┬───────────┘   └──────────────┬───────────┘   │
│             │                              │                │
│             └──────────┬───────────────────┘                │
│                        ▼                                   │
│  ┌─────────────────────────────────────────────────────┐   │
│  │              Operator Runtime (BC)                   │   │
│  │                                                      │   │
│  │  OperatorRegistry: 管理所有算子                       │   │
│  │  Operator trait: 统一的算子接口                       │   │
│  │  OperatorManifest: 声明式元数据                       │   │
│  └──────────────────────────┬───────────────────────────┘   │
│                             │                               │
│                             ▼                               │
│  ┌─────────────────────────────────────────────────────┐   │
│  │              Data Pipeline (BC)                      │   │
│  │                                                      │   │
│  │  CSV Pipeline: Load(IO) → Parse(纯) → Transform(纯) │   │
│  │  EVTX Pipeline: Load(IO) → Import → SQLite          │   │
│  │  Text Pipeline: Load(IO) → (Pass)                   │   │
│  └──────────────────────────┬───────────────────────────┘   │
│                             │                               │
│                             ▼                               │
│  ┌─────────────────────────────────────────────────────┐   │
│  │             Renderer (BC) — 纯展示层                  │   │
│  │  入参 = { source, reportRoot }（标识符，不是数据）      │   │
│  │  自己经 pipelines/ 取数（禁止 import @tauri-apps/*）    │   │
│  └─────────────────────────────────────────────────────┘   │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

---

## 分层架构

```
Presentation (TS/React) → Application (Rust Store + Command) → Domain (Rust 纯函数)
  通过 Tauri invoke 通信       有 IO + 有状态                   零外部依赖，纯 struct
```

### 依赖方向

```
Presentation → Application → Domain
                (invoke)     (纯函数调用)
```

- **Domain 层不依赖 Application 层**
- **Application 层不依赖 Presentation 层**
- **Presentation 层通过 Tauri invoke 与 Application 层通信**

---

## 架构约束

**C1-C8 的唯一定义在 [`docs/constraints.md`](./docs/constraints.md)**——那里逐条给了条文、实测证据与
「强制手段：有门禁 / 仅约定」。本术语表**不再复制条文**：本轮之前它们是三份拷贝且各自出错
（详见该文件与 `docs/architecture-review-2026-09-18.md`）。

---

## 插件体系设计原则

1. **Operator trait 是统一接口**：所有数据源实现相同的 trait
2. **渲染器插件化**（**目标态**）：每个渲染器 = 一个插件目录（plugin.json + backend + frontend）。
   **现状（2026-09-18）：9 个渲染器里只有 `csv-table` 有插件目录**，其余仍在宿主注册表
   `renderers/renderers.json` 内；且宿主尚无插件加载器
3. **PluginAPI 统一交互**：插件只通过 api.loadFile / api.query 与后端交互，不暴露 invoke
4. **SQLite 是数据通道**：插件产出 SQLite，主程序查询 SQLite
5. **共享包 `@hotech/ui`（`packages/hotech-ui`）**：**目前只提供 `PluginAPI` 契约，不含任何组件**——
   `api/plugin-api.ts`（`OPERATOR_COMMANDS` / `OPERATOR_EVENTS` + 类型）与
   `hooks/use-plugin-api.ts`（`usePluginAPI` / `createPluginAPI` / `injectPluginAPI`）。
   **VirtualTable 在 `apps/gui/src/components/VirtualTable/`，TreeShell 在
   `apps/gui/src/components/TreeShell.tsx`，ts-rs 生成的类型在 `apps/gui/src/lib/generated/`——
   都不在这个共享包里。** 消费者现状（2026-09-18 核实）：**以包名** `@hotech/ui` 引用的全仓只有
   `plugins/csv-table/frontend/index.tsx` 一处——而该插件没有 `vite.config.ts`，**不可构建**；
   `apps/gui/src/plugins-contract.test.ts` 是用**相对路径** `../../../packages/hotech-ui/src/…` 引的，
   并不验证包解析；`apps/gui/src` 生产代码**零引用**。删或补齐待定，见
   `docs/architecture-review-2026-09-14.md` M2。
6. **双模式兼容**：插件可被宿主加载，也可独立运行（工具区场景）
7. **Sigma 向后兼容**：Operator trait 预留 Sigma 扩展点，现阶段不实现但接口兼容

## 字段命名约定（Sigma 消费预留）

| 语义 | 推荐字段名 | 类型 |
|---|---|---|
| 时间戳 | timestamp, ts | TEXT (ISO 8601) 或 INTEGER (Unix) |
| 进程名 | process_name | TEXT |
| 进程 ID | process_id | INTEGER |
| 文件路径 | file_path | TEXT |
| 注册表路径 | reg_path | TEXT |
| 用户名 | user_name | TEXT |
| 用户 SID | user_sid | TEXT |
| 事件类型 | event_type | TEXT |
| 事件 ID | event_id | INTEGER |
| 级别 | level | INTEGER |
| 来源 | source | TEXT |
| 计算机 | computer | TEXT |
