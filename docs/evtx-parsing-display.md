# EVTX 解析与显示模块 — 完整说明文档

> **最后核对：2026-10-02**（基于当前代码逐处核对，行号锚点均可点击验证）。
> 范围：`.evtx` 文件从**解析**（Rust 后端）到**显示**（React 前端 evtx-view 渲染器）的完整链路。
> 全局架构/约束的权威在 `CLAUDE.md`、`docs/constraints.md`、`CONTEXT.md`，本文不复制。
>
> ⚠️ **2026-10-02 迁移更新（本文同日两版）**：解析管线已从「evtx 0.11.2 + 缩水快照」迁移到
> **vendored evtx-tools-core（上游 evtx-tools R43）**，见 `docs/evtx-tools-migration-plan.md` 与
> `crates/evtx-tools-core/VENDORED.md`。与本文正文（迁移前事实）的关键差异：
> 1. 解析核心 = `evtx_tools_core::pipeline::run`（上游 11.6k 行，含 %1 %2 消息渲染/场景路由/统计），
>    底层 evtx crate 0.12.2；`parse_evtx_to_db` 只是 GUI 侧编排（计数遍 + v9 校验 + pipeline 调用）。
> 2. events 表 24 → **25 列**（+`sequence_number`）；`event_time` 为**本地时间**
>    `YYYY-MM-DD HH:MM:SS.ffffff`（前端过滤器已同步）；排序白名单 +`sequence_number`。
> 3. §7 已知问题刷新：7.1（时间列排序错位）**已修**（EventTable 前端映射 event_time）；
>    7.3 消息桩**已换真实现**（v9 库硬校验+中文引导，GUI 样本 v4 不兼容）；
>    7.6 user_name=SID **已修**（上游正确分离）；7.4/7.5 仍在；7.10 的 30s 超时已改为
>    「收到进度即解除」+ **phase 阶段事件**（preparing 加载消息库 / parsing，2026-10-03）——
>    v9 消息库冷缓存加载窗口不再触发超时误报。**性能优先（2026-10-03 用户决策）**：
>    计数遍已砍——parsing 阶段 total 恒 0，进度显示「已处理 N 条」+ 不定态进度条，
>    不再有精确百分比（计数遍等价于一次全文件 JSON 渲染，大文件吃掉解析近半时间；
>    基准探针 `bench_count_pass_impact` 保留可复测）。消息库必须 v9（msgdb-dump 生成，~300MB）。
>    GUI 对拍基线已刷新（tools/parity/probe.md 迁移节）。
> 5. **选择器不再被通道扫描阻塞（2026-10-03）**：规则列表即时渲染（listRules 毫秒级），
>    通道扫描后台限流执行（`scan_evtx_channels` 增 `limit` 参数，选择器传 1000——通道高度
>    重复，首千条足够预勾选匹配），到货后**增量**刷新预勾选与徽章（不清用户手动勾选）。
> 4. **Phase 4 已补齐（同日）**：grid 工具栏新增「事件列表 / 统计」切换——统计视图
>    （`StatsPanel`，消费 7 张 stat_* 表：级别/Top EventID/Provider/通道/机器/每小时）
>    + 场景命中浏览（规则路由表动态列，`operator_scenario_tables/_data`，表名白名单防注入）；
>    选择器新增「保留原始 XML」开关（`with_xml`，默认关，开启后 raw_xml 列有值、
>    详情「原始 JSON」Tab 生效）。
>
> ⚠️ **旧文档关系**：`docs/evtx-implementation.md`（2026-07-06）含 AG Grid / react-virtuoso / @base-ui
> 等已移除的化石选型，**不要照它找代码**；`docs/event-viewer-architecture.md`（2026-05-28，
> SolidJS 时代）已标注存档；`docs/evtx-schema-migration.md` 是历史迁移对照表。
> 本文档是 EVTX 链路的**当前事实**。

---

## 1. 一条数据的旅程（总览）

```
用户拖入 .evtx / 报告包(zip)
  │
  ▼ load_archive (archive_service.rs)          zip/目录 → %TEMP% 解压 → report.json(manifest) 进内存缓存
  │
  ▼ operator_load_file → EvtxOperator.load()   查 <stem>.evtx-analysis/analysis.json 是否已有分析
  │      ├─ 有 → 建 session(session_id) ──────────────► 【grid 模式】
  │      └─ 无 → 报错 → 前端进 selector
  │
  ▼ 【selector 模式】EvtxRuleSelector           扫通道(scan_evtx_channels) + 列规则(list_rules)
  │                                             选 YAML 规则 + messages.db(必选) → 开始
  ▼ 【running 模式】parse_evtx_file (async)
  │    spawn_blocking → parse_evtx_to_db:
  │      第一遍: 计数 + 收集 (provider, event_id) 对
  │      消息库: MessageDb 打开(预热为桩,见 §7.3)
  │      第二遍: evtx crate 逐条 → extract_parsed_event → 消息回填 → 每 500 条批量入 SQLite
  │      每条: app.emit("parse-progress") → 前端进度条(30s 超时守护)
  │      收尾: report.json + analysis.json 落盘
  │
  ▼ 重新 operator_load_file → session ─────────► 【grid 模式】
       EventTable: operator_query_events → query_events(SQL 分页/过滤/排序, limit≤500)
       EventDetailPanel: operator_event_detail → get_event_detail(按 event_record_id 取 23 列)
       FilterSidebar: 组 EventsFilters → 随分页查询下发
```

**核心设计**：解析结果**落盘 SQLite**（`<stem>.evtx-analysis/<stem>.db`），查询时现开连接，
无内存事件缓存；前端经算子会话（session_id）取数，**不接触 DB 路径**。

---

## 2. 代码地图

### 2.1 后端（Rust）

| 层 | 文件 | 职责 |
|---|---|---|
| 解析封装 | `crates/evtx-tools-core/src/parser.rs` | 打开 EVTX、迭代记录、提取结构化字段 |
| 类型 | `crates/evtx-tools-core/src/lib.rs:11` | `ParsedEvent`（解析产物，22+1 字段） |
| 消息回填 | `crates/evtx-tools-core/src/resolver.rs` | `MessageDb`（messages.db 查询，**部分为桩**） |
| 存储 | `crates/evtx-tools-core/src/storage.rs` | `EventsDb`：建表 + 批量插入（BATCH_SIZE=500） |
| 主流程 | `apps/gui/src-tauri/src/application/evtx_analysis.rs` | 两遍解析、Tauri 命令、查询/详情、类型族 |
| 算子 | `apps/gui/src-tauri/src/application/operators/evtx_operator.rs` | `EvtxOperator`（id=`evtx-view`）：分析发现与会话 |
| 会话/路由 | `.../operators/session_store.rs`、`operator_manager.rs` | session 幂等存储；命令路由到具体算子 |
| 归档入口 | `apps/gui/src-tauri/src/application/archive_service.rs` | zip/目录 → 临时目录 → manifest |
| 摘要旁路 | `crates/hotech_evtx/src/lib.rs`、`crates/hotech_log_summary/src/lib.rs` | 采集包摘要/异常检测（独立于 GUI 显示链路，§6） |

> ⚠️ **命名陷阱**：`crates/hotech_evtx`（下划线）是 **crate**；`crates/hotech-evtx`（连字符）
> **不是 crate**，是数据集/文档目录（test-dataset、schemas、本地消息库样本）。
> 集成测试用相对路径引用后者。

### 2.2 前端（apps/gui/src）

| 文件 | 职责 |
|---|---|
| `renderers/evtx-view/index.tsx`（284 行） | 容器 + 四态模式机（loading/selector/running/grid） |
| `renderers/evtx-view/EventTable.tsx`（159 行） | 虚拟表格 + 分页 PageLoader |
| `renderers/evtx-view/EventDetailPanel.tsx`（259 行） | 事件详情三 Tab |
| `renderers/evtx-view/FilterSidebar.tsx`（341 行） | 筛选侧栏（搜索/级别/时间/快速预设） |
| `renderers/evtx-view/EventToolbar.tsx`（37 行） | 顶栏（标题/文件名/总数/重新分析） |
| `components/evtx-rule-selector.tsx`（273 行） | selector 模式 UI |
| `components/evtx-progress.tsx`（93 行） | 解析进度 + 超时守护 |
| `pipelines/evtx-analysis.ts`（91 行） | Tauri invoke 封装（**前端取数唯一入口**，C4） |
| `lib/generated/*.ts` | ts-rs 生成的类型（C6 门禁看护，**不得手写**） |

渲染器注册：`renderers/renderers.json:34-41`（`render: "evtx-view"`、label「事件日志」、
extensions `["evtx"]`）+ `renderers/index.tsx:32,80` 绑定 `EvtxViewRenderer`。

---

## 3. 解析层

### 3.1 解析器：第三方 `evtx` crate，不自研 BinXML

- 依赖：`evtx = { version = "0.11.2", default-features = false, features = ["multithreading"] }`。
  BinXML chunk 解码、模板（template）与替换值（substitution）展开**全部由 evtx crate 内部完成**，
  项目侧拿到的是展开后的 `serde_json::Value`（`Event/System/...`、属性在 `#attributes`）。
- 唯一入口 `open_evtx(path, _num_threads)` — `parser.rs:10`：`num_threads` 参数**未使用**
  （evtx 0.11 用内部线程池按 chunk 并行）。
- 遍历 `iter_events(parser, file_name)` — `parser.rs:17`：包装 `records_json_value()`，
  产出 `(ParsedEvent, SerializedEvtxRecord<Value>)`，解析失败的记录变 `Err(String)`。

### 3.2 字段提取：`extract_parsed_event`（parser.rs:33-164）

从 `record.data["Event"]["System"]` 提取，产出 `ParsedEvent`
（定义 `crates/evtx-tools-core/src/lib.rs:11-36`）：

| ParsedEvent 字段 | 来源（System 下） | 说明 |
|---|---|---|
| `event_record_id` | record 元数据 | i64 |
| `event_time` | `TimeCreated.#attributes.SystemTime` | ISO 字符串 |
| `provider_name` / `provider_guid` | `Provider.#attributes.Name/Guid`；无属性时退 `$`/`#text` | |
| `event_id` | `EventID`（Number/String/`$` 三态兼容） | |
| `level` / `level_name` / `severity` | `Level` | 映射见下；**severity = level_name 的克隆**（parser.rs:220），非独立数据 |
| `task_category` | `Task` → `TaskName` → `Keywords`（parser.rs:59-71） | 注意兜底链最后会落到 Keywords |
| `opcode` | `Opcode` | |
| `keywords` / `keywords_name` | `Keywords` | **两字段是同一值**（parser.rs:224-234） |
| `channel` / `computer` | `Channel` / `Computer` | |
| `process_id` / `thread_id` | `Execution.#attributes.ProcessID/ThreadID` | |
| `user_name` / `user_sid` | `Security.#attributes.UserID` | ⚠️ **user_name 实为 SID**（parser.rs:264 返回 `(user_sid.clone(), user_sid)`），见 §7.6 |
| `activity_id` / `related_activity_id` | `Correlation.#attributes.*` | |
| `message` | `EventData.Message`（少见）；为空时由消息库回填 | |
| `event_data` | `EventData.Data[]`（`Name`→值）或扁平对象 → JSON 字符串 | parser.rs:286-321 |
| `raw_xml` | — | **恒为 None**（parser.rs:161），见 §7.2 |
| `file_name` | 迭代时传入 | |

**兼容性**：提取逻辑同时兼容 evtx 0.8 风格（`#attributes/Name`）与 0.12 风格（`$`/`#text`）的
JSON 形态——每个叶子值读取基本都走 `$.or_else(#text)` 双路。

**Level 映射**（parser.rs:212-219）：`1=Critical, 2=Error, 3=Warning, 4=Information, 5=Verbose`，
其余为 None（前端按 0/其他显示为「信息」）。

### 3.3 两遍解析主流程：`parse_evtx_to_db`（evtx_analysis.rs:242-346）

纯 Rust 函数，无 Tauri 依赖（便于测试与对拍探针复用）。签名：
`parse_evtx_to_db(evtx_path, output_dir, rules_paths, msg_db_path: Option<&str>, progress_cb) -> Result<(), String>`

1. **第一遍（计数 + 配对收集）**：`count_evtx_events_and_collect_pairs`（evtx_analysis.rs:108-129）
   走廉价路径 `extract_provider_and_event_id`（:135-173），只取 provider/event_id，产出
   总数 `total` 与唯一 `(provider, event_id)` 对集合。total=0 直接报「EVTX 文件中没有事件」。
2. **消息库打开与预热**（:260-280）：有 `msg_db_path` 则开 `MessageDb`，调 `warmup(pairs)` +
   `load_param_refs("en-US")`——**两者都是 no-op 桩**（resolver.rs:19-29），失败仅 `eprintln` 不阻断。
3. **第二遍（全量提取 + 批量落库）**：重新 `open_evtx`，`iter_events` 逐条：
   - `resolve_event_message`：**仅当事件本身无 message** 时，用
     `SELECT message FROM messages WHERE provider = ?1 AND event_id = ?2 LIMIT 1` 回填
     （resolver.rs:49-58）；
   - 攒批，每 `BATCH_SIZE = 500`（storage.rs:7）条 `EventsDb::insert`（storage.rs:58）；
   - 每条调 `progress_cb(processed, total)`；
   - **解析错误的事件 `eprintln` 后跳过，processed 仍 +1**（:327-331）——进度不会卡死，
     但坏事件静默丢失（只在 stderr/parse_debug.log 留痕）。
4. **收尾**：`write_evtx_report`（:179-235）写 manifest 形态 `report.json`（`render:"evtx-view"`，
   供 `get_manifest` 发现）；`write_analysis_json`（:460-523）写 `AnalysisMeta`（:528-542，
   含 total_events/channels/rules/duration_secs 等）。

### 3.4 产物目录布局

```
<evtx 所在目录>/<stem>.evtx-analysis/
├── <stem>.db          # SQLite events 表（解析结果，唯一查询源）
├── report.json        # manifest（render:"evtx-view"，让报告包发现此源）
├── analysis.json      # AnalysisMeta（check_evtx_analysis 用它判断"已分析"，:548-556）
└── parse_debug.log    # 解析过程 stderr 留痕
```

### 3.5 Tauri 命令与进度上报

- `parse_evtx_file`（evtx_analysis.rs:354-444）是 **async 命令**，用
  `tauri::async_runtime::spawn_blocking` 把 `parse_evtx_to_db` 丢进阻塞线程池（:395-419）。
  **为什么必须 async**：Tauri v2 同步命令会阻塞 IPC，导致 `emit` 的进度事件排队到命令返回
  才送达前端——注释（:350-353）明确记录了这一踩坑。
- 进度事件：`app.emit("parse-progress", &ParseProgress { current, total, percent })`（:411），
  同时写 `parse_debug.log`。`ParseProgress` 定义 :95-101。
- 其余相关命令：`scan_evtx_channels`（:24-43，BTreeSet 收集唯一 channel）、
  `list_rules`（:46-88，读 YAML 规则目录 → `RuleInfo { name, table, channels, event_ids, file_path }`）。
- 命令注册集中在 `apps/gui/src-tauri/src/lib.rs:106-133`；注册集 ≡ 前端调用集由
  `src-tauri/tests/command_surface.rs` 看护。

---

## 4. 存储与查询层

### 4.1 events 表（storage.rs:23-55，24 列）

`event_record_id, event_time, provider_name, provider_guid, event_id, level, severity,
task_category, opcode, keywords, channel, computer, process_id, thread_id, user_name,
user_sid, activity_id, related_activity_id, message, level_name, keywords_name,
event_data, raw_xml, file_name`

（注意时间列名是 **`event_time`**——与前端排序的恩怨见 §7.1。无主键/索引声明，靠逐条插入顺序。）

### 4.2 查询契约（类型族定义 evtx_analysis.rs:562-653，ts-rs 导出）

| 类型 | 字段要点 |
|---|---|
| `EventsQuery` | `db_path, offset, limit, sort_field?, sort_order?, filters?` —— 前端只用 `Omit<…,"db_path">`，db_path 由会话在服务端解析 |
| `EventsFilters` | `search_text?`、`search_mode? ("AND"\|"OR")`、`levels?: number[]`、`time_start?/time_end?`（ISO） |
| `EventSummary` | 列表行 8 字段；`timestamp` 带 `#[serde(alias = "event_time")]`（:600，改名迁移期兼容） |
| `EventsResult` | `{ events: EventSummary[], total }` |
| `EventDetail` | 详情 23 字段（比 Summary 多 provider_guid/severity/opcode/keywords(+name)/computer/PID/TID/账户/关联/message/event_data/raw_xml） |
| `ParseProgress` | `{ current, total, percent }` |
| `AnalysisMeta` | `{ version, source_path, evtx_file, db_file, parsed_at, total_events, channels, messages_db, rules, duration_secs }` |

### 4.3 查询实现：`query_events`（evtx_analysis.rs:755-825）

- `limit.clamp(1, 500)`（:756）；每次查询**新开** `rusqlite::Connection`，无连接池。
- 排序：`ALLOWED_SORT_COLUMNS` 白名单（:656-659）= `event_record_id, event_time,
  provider_name, event_id, level, level_name, task_category, message`；不在名单报
  「不允许的排序列」（SQL 注入防护），通过后以带引号标识符拼 `ORDER BY`（:762-774），
  缺省 `event_record_id DESC`。
- 过滤 `build_where_clause`（:674-749）全部参数化：
  - 级别：`level IN (?,...)`（:686-694）；
  - 时间：`event_time >= ? / <= ?`（:697-708）；
  - 关键字：按空白切词，每词 5 个 LIKE 占位符——`(provider_name LIKE ? OR CAST(event_id AS
    TEXT) LIKE ? OR level_name LIKE ? OR task_category LIKE ? OR message LIKE ?)`（:726-728），
    词间用 `search_mode`（缺省 **OR**，:714-718）连接；
  - 各子句间固定 `AND`（:747）。
- 详情 `get_event_detail`（:831-872）：按 `event_record_id` 取全部 23 列。

### 4.4 会话路由与安全边界

- `EvtxOperator`（evtx_operator.rs:26-195，id=`"evtx-view"`，name=「事件日志」）`load()`（:51-168）：
  - **幂等**：同 `(report_root, path)` 复用既有 session（`SessionStore`，session_store.rs:11，
    UUID v4 session_id）；
  - **路径穿越防护**：`resolve_within_root`（operators/mod.rs:33-47）canonicalize 后必须仍在报告根内；
  - **两种输入**：`.db/.sqlite/.sqlite3` 直连分析库；`.evtx` 则查 `check_evtx_analysis`
    （evtx_analysis.rs:548-556）——**无分析结果时报错**（前端转 selector），绝不在 load 里同步解析；
  - `EvtxOperator.query()` 未实现（evtx_operator.rs:176-182，返回 Internal error）——查询走
    专用命令 `operator_query_events`/`operator_event_detail`。
- `.db` 有**三种语义**（通用多表库 / EVTX 分析库 / EVTX 消息库），靠入口与 `module` 参数区分
  而非扩展名（`operator_manager.rs:87-109`）；详见 `docs/constraints.md`「路由不变量 R1」。
- `operator_query_events` / `operator_event_detail`（operator_manager.rs:260-306）：从 session
  取 db_path → 调 `query_events` / `get_event_detail`——**前端永远拿不到 DB 路径**。

---

## 5. 显示层（renderers/evtx-view）

### 5.1 四态模式机（index.tsx）

`ViewMode = "loading" | "selector" | "running" | "grid"`（index.tsx:28），流转：

```
loading ──loadEvtxOperator 成功──► grid
   │ 失败(无既有分析)
   ▼
selector ──选规则+messages.db──► running ──parse-progress 完成(onDone)──► grid
   ▲                                │ parseEvtxFile 失败
   └────── 「重新分析」按钮 ─────────┘        └─► 错误卡(留在 running)
```

- **loading**（:167-173）：mount effect（:70-85）调 `loadEvtxOperator(reportRoot, source.path)`，
  成功存 `sessionId`/`analysisMeta` 进 grid，失败进 selector。
- **selector**（:176-184）：渲染 `EvtxRuleSelector`。
- **running**（:187-198）：`ParseRunner`（:240-284）用 `startedRef` 防重复触发（:255-260），
  唯一调用点调 `parseEvtxFile`；失败显示错误卡（:272-281），成功路径由 `EvtxProgress` 驱动。
- **grid**（:200-235）：布局 = 顶 `EventToolbar` + 左列（`EventTable` flex-1 + `EventDetailPanel`
  固定 200px 高）+ 右 `FilterSidebar` 固定 280px。**未用 react-resizable-panels**（固定分栏）。
- 换筛选时清空选中详情（:156-160）；「重新分析」清空全部会话态回 selector（:138-147）。
- 详情加载是**手写 cancelled 标志**的 effect（:88-113），未用 `useAsyncData`——按 CLAUDE.md
  取数三态一节的约定，evtx-view 属于「effect 里混着模式机/派生状态」的有意保留项。

### 5.2 selector：`EvtxRuleSelector`（components/evtx-rule-selector.tsx）

- 并行调 `scanEvtxChannels` + `listRules`（:51-78），**预勾选**通道与 EVTX 匹配的规则并
  按匹配度排序（:63-70、:121-127）；规则行显示 name/table/event_ids + 「匹配通道」徽章。
- 选 messages.db：`pickFile`（`*.db` 过滤，:22-28）。
- **`canStart = msgDbPath !== null`（:129）——不选 messages.db 不能开始解析**，按钮禁用
  （无 YAML 规则反而可以空规则开始）。
- 产物回调 `onStartAnalysis(selectedRules: string[], msgDbPath: string)`。

### 5.3 running：`EvtxProgress`（components/evtx-progress.tsx）

- `listen<ParseProgress>("parse-progress")`（:24）——**全局监听，不按 outputDir 过滤**
  （outputDir 仅用于无 onDone 时的兜底导航 :39）。
- 完成判定：`total > 0 && current >= total`，经 `hasNavigated` ref 只触发一次 → `onDone()`
  （evtx-view 用这条路回 grid）。
- ⚠️ **30 秒超时（:44-48）不随进度事件重置、也不取消解析**——只是显示错误卡
  （:57-66，提示查 parse_debug.log）；监听器仍在，若解析最终完成，onDone 照常触发进 grid。
  即：大文件解析超过 30 秒会先见「解析超时」，解析完成后**会**自行恢复。
- 后端配套见 §3.5（async + spawn_blocking 是进度能实时到达的前提）。

### 5.4 grid：事件表 `EventTable`（EventTable.tsx）

- `PAGE_SIZE = 100`（:25），`rowHeight={30}`；基于共享组件 `components/VirtualTable`
  （`@tanstack/react-table` 8 + `@tanstack/react-virtual` 3）——按 CLAUDE.md 规则 5，
  结构化表格一律走 VirtualTable。
- **列定义**（:78-106，共 6 列）：

  | 列 id | 表头 | 宽度 | 可排序 | 渲染 |
  |---|---|---|---|---|
  | `level` | （色点） | 40 | 否 | `renderLevelIcon` 彩色圆点 |
  | `level_name` | 级别 | 60 | 是 | 着色名（1关键/2错误/3警告/5详细/其余信息） |
  | `timestamp` | 时间 | 170 | 是 | ISO 字符串 |
  | `provider_name` | Provider | 190 | 是 | |
  | `event_id` | EventID | 75 | 是 | |
  | `task_category` | 类别 | 110 | 是 | |

- **PageLoader**（:110-139）：签名对齐 `useVirtualTable.ts:73-79` 的
  `(offset, limit, sorts, _filters, globalSearch)`。把 VirtualTable 全局搜索框的词合并进
  `filters.search_text`（`search_mode: filters.search_mode ?? "AND"`，:114——与侧栏默认 OR
  不一致，见 §7.4）；排序取 `sorts[0]`，缺省 `event_record_id desc`（:121-122）；查询后
  `onTotalChange(result.total)`，并把 `EventSummary` 映射成字符串行（:127-135）。
  VirtualTable 的逐列筛选参数被忽略（`_filters`）——筛选只走右侧栏。
- 行点击 → `onEventSelect(event_record_id)`（:151-154）驱动详情加载。

### 5.5 grid：详情面板 `EventDetailPanel`（EventDetailPanel.tsx）

- 三 Tab（:9-15）：**📋 字段列表** / **📄 原始 JSON** / **💬 格式化描述**；Tab 栏右侧显示
  Record ID + channel（:115-117）；无 detail 时显示「选择一条事件查看详情 / 加载中...」。
- **FieldsTab**（:132-225）分组展示：
  - 描述（message）+ `level >= 2` 时的红色「异常提示」；
  - 「事件详情」组：事件 ID、级别、时间、任务类别、keywords(+name)、opcode；
  - 「系统」组：PID/TID（十六进制+十进制）、计算机、日志(channel)、提供程序(+GUID)；
  - 「帐户」组（仅 user_name 存在时）：帐户名、SID、活动 ID、相关活动 ID；
  - 「事件数据 (JSON)」组（仅 event_data 存在，默认折叠）：pretty JSON `<pre>`。
- **RawTab**（:227-238）：渲染 `detail.raw_xml`；**当前恒显示「无原始 JSON 数据」**
  （解析端 raw_xml 恒 None，见 §7.2）。**MessageTab**（:240-251）：纯文本 message。
- JSON 美化用 `formatJson`（:253-259，`JSON.stringify(JSON.parse(s), null, 2)`，失败原样返回）。
  **没有用 prismjs 高亮**（prismjs 的 JsonHighlight 只有 sqlite-view 在用）。
- `severity` 字段任何 Tab 都不显示；`event_id/level/process_id/thread_id` 是 TS optional。

### 5.6 grid：筛选侧栏 `FilterSidebar`（FilterSidebar.tsx）

四段（`Section` 包装，宽 280px）：

1. **🔍 搜索**：输入框 + 搜索按钮 + **AND/OR 切换胶囊**（:213-224，本地默认 **OR**，:86-88）。
   ⚠️ 提示文案支持 `provider:Kernel-Power` / `eventid:4625` / `text:error` 的 `field:value`
   语法（:228-233），但**后端只做全字段 LIKE，并不解析 field: 前缀**（§7.5）。
2. **📊 级别**：复选列表（LEVEL_OPTIONS :18-24，勾选即推送 :126-144）。
3. **📅 时间范围**：all/today/24h/7d 胶囊 + custom 起止输入（`getTimeRange` :58-80 计算 ISO 区间）。
4. **⚡ 快速分析**：5 个预设（QUICK_PRESETS :33-54）——Kernel-Power 41+6008、登录失败 4625、
   Sysmon 告警、服务安装 7045、帐户操作多 ID（OR 模式）。

所有变更经 `pushFilters`（:97-109）统一上抛 → `index.tsx:156` 存 `filters` → 下次分页查询携带。

### 5.7 前后端契约：`pipelines/evtx-analysis.ts`

| 导出 | 后端命令 | 说明 |
|---|---|---|
| `scanEvtxChannels(path)` | `scan_evtx_channels` | selector 用 |
| `listRules(rulesDir)` | `list_rules` | 列 YAML 规则 |
| `loadEvtxOperator(reportRoot, path)` | `operator_load_file` + `operator_meta` | 会话加载；无分析则抛错（→selector） |
| `parseEvtxFile(evtxPath, rulesPaths, msgDbPath, outputDir, sourcePath)` | `parse_evtx_file` | 触发解析 |
| `queryEvents(sessionId, query)` | `operator_query_events` | `db_path` 由会话在服务端解析 |
| `getEventDetail(sessionId, eventRecordId)` | `operator_event_detail` | 单事件详情 |

类型同步：上述类型的 TS 版本全部由 ts-rs 生成到 `lib/generated/`（EventsQuery/EventsFilters/
EventSummary/EventsResult/EventDetail/RuleInfo/ParseProgress/AnalysisMeta 等 33 个文件），
导出测试 `lib.rs:142-313` 带 **C6 完备性门禁**（漏导出一个类型即测试红）。
`lib/` 下**禁止手写镜像类型**（CLAUDE.md 文件设计节）。

---

## 6. 旁路：摘要/异常检测（不在显示链路上）

`hotech_evtx` crate 提供独立于 GUI 的摘要能力（被 `hotech_log_summary` 与 CLI 消费）：

- `summarize_evtx(files)`（hotech_evtx/src/lib.rs:86-127）：逐文件统计记录数/首末时间戳，
  聚合 Top-20 provider/event_id；
- 异常检测（:518-603）：内置规则——Kernel-Power 41（异常关机/high）、EventLog 6008（high）、
  Kernel-General 1（时间跳变）、W32Time 35/37/47（medium）、Resource-Exhaustion 2004（high）+
  全文关键字兜底；
- 查询 `query_evtx_events_sync`（:130-237，上限 500 行）；
- 上限常量（:8-10）：单文件 250_000 条、查询 500 行、异常 500 行；
- 入口：`hotech_log_summary::summarize_logs_sync`（hotech_log_summary/src/lib.rs:102-122）→
  CLI `summarize_logs_cli.rs:16` 输出单行 JSON（供 Flutter 宿主消费）。

---

## 7. 已知问题与坑（写代码前必读）

按影响排序，均有代码锚点，修复前**不要**假设文档描述的就是理想行为：

1. **时间列排序必报错（真 bug）**：前端时间列 id 是 `timestamp`（EventTable.tsx:100，可排序），
   后端白名单只有 `event_time`（evtx_analysis.rs:656-659）。点「时间」表头 → 发送
   `sort_field="timestamp"` → 后端报「不允许的排序列： timestamp」。其余可排序列均在白名单内。
   修法二选一：前端把 sort 列映射回 `event_time`，或后端白名单加 `timestamp` 别名。
2. **「原始 JSON」Tab 恒为空**：`ParsedEvent.raw_xml` 恒为 None（parser.rs:161）→ DB 列
   `raw_xml` 恒 NULL → `get_event_detail` 取出 None（evtx_analysis.rs:867）→ RawTab 显示
   「无原始 JSON 数据」（EventDetailPanel.tsx:228-231）。要让它有内容需在解析端存
   `record.render()` 之类的原始 XML/JSON。
3. **消息库预热是桩**：`MessageDb::warmup` 与 `load_param_refs` 均为 no-op（resolver.rs:19-29）；
   实际只有 `resolve()` 的单条 SQL（:33-42）在起作用，且**仅当事件自身无 message 时**回填。
   `Cargo.toml` 里的 `evtx-msg = "1.0.1"` 是**预留未用**依赖（src 零引用）。
   消息库样本见 `crates/hotech-evtx/hotech-msg-Windows_10_Education-25H2-26220.7052.db`。
4. **search_mode 默认值三处不一致**：FilterSidebar 本地默认 **OR**（FilterSidebar.tsx:86-88）、
   EventTable 合并全局搜索框时缺省 **AND**（EventTable.tsx:114）、后端缺省 **OR**
   （evtx_analysis.rs:714-718）。表现为：从表格顶部全局搜索框搜索多词时按 AND，
   从侧栏搜索时按 OR，用户视角不一致。
5. **`field:value` 搜索提示是“假”的**：侧栏提示支持 `provider:Kernel-Power` 等语法
   （FilterSidebar.tsx:228-233），但后端 `build_where_clause` 只按空白切词做全字段 LIKE，
   不解析 `field:` 前缀（evtx_analysis.rs:711-742）——输入 `eventid:4625` 实际匹配的是
   5 个字段里含 "eventid:4625" 的行，基本搜不到东西。
6. **`user_name` 实为 SID**：`extract_security` 返回 `(user_sid.clone(), user_sid)`
   （parser.rs:264），即 `user_name` 与 `user_sid` 是同一个 SID 值；详情面板「帐户名」
   与「用户 SID」会显示相同内容。要显示真实帐户名需查消息/SID 映射。
7. **坏事件静默跳过**：解析错误只 `eprintln`（evtx_analysis.rs:327-331），事件丢失不计入
   任何用户可见的错误，仅 parse_debug.log 留痕。total 与入库条数可能不等。
8. **keywords 与 keywords_name 同值、severity 是 level_name 克隆、task_category 兜底链
   会落到 Keywords**（parser.rs:59-71、:220、:224-234）——三处字段冗余/近似冗余，
   改动提取逻辑时注意连锁。
9. **`EventToolbar.anomalyCount` 无调用方**（EventToolbar.tsx:8）：红色异常徽章当前永远不显示。
10. **进度监听是全局的**：`listen("parse-progress")` 不按 outputDir 过滤
    （evtx-progress.tsx:24），并发两个解析时进度会互相覆盖；30s 超时不重置也不取消解析（§5.3）。

另有两个**理解陷阱**（非 bug）：`crates/hotech-evtx`（连字符）不是 crate（§2.1）；
`EvtxOperator.query()` trait 方法未实现，查询走专用命令（§4.4）。

---

## 8. 测试覆盖

- **后端**：`evtx_analysis.rs` 内嵌测试（scan/list_rules/query/detail 等，`--skip evtx` 除外；
  全量在 CI 跑，见 CLAUDE.md「DDD 强制执行」）；`evtx_operator.rs:393-419` 截断/伪造 EVTX
  的可读错误测试；`src-tauri/tests/command_surface.rs` 命令面契约。
- **对拍**：`parity_probe_evtx.rs`（test 构建）把 `parse_evtx_to_db` + `query_events` 全量/分页
  dump 到 `out/parity/evtx/new/`，用 `tools/parity/compare.mjs` 比对。
- **前端（vitest）**：`renderers/evtx-view/index.test.tsx`（5 例：无分析进 selector、.db 直进
  grid、空数据、点行加载详情、重新分析）；`components/evtx-progress.test.tsx`（6 例：等待态/
  百分比/进度条/完成导航/onDone/只导航一次）；`components/evtx-rule-selector.test.tsx`
  （7 例：loading/通道匹配徽章/加载失败/空规则/未选 messages.db 禁用/选后可用）。
- **本地全绿**：`bun check:ddd`（从仓库根跑，Git Bash 需 MSVC 环境注入，见 CLAUDE.md）。

---

## 9. 相关文档

- `CLAUDE.md` — 仓库规范权威（分层/C1-C8/门禁）
- `docs/constraints.md` — C1-C8 唯一定义（C4 取数入口、路由不变量 R1）
- `CONTEXT.md` — 领域术语
- `docs/event-viewer-design.md`、`docs/event-viewer-windows-compare.md` — 设计期资料（旧）
- `docs/evtx-layout-mockup.html` — 布局草图（旧）
- `crates/hotech-evtx/docs/ARCHITECTURE.md` — 数据集/消息库目录的架构说明
