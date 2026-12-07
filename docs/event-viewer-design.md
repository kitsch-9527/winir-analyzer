# 事件查看器 — 设计文档

## 1. 概述

将现有 EVTX 事件模块重构为独立的功能页面「事件查看器」，替代 Windows 事件查看器的核心查看能力。

### 数据源
- **A**: 取证归档中所有 `.evtx` 文件（递归扫描整个 root 目录）
- **B**: `/event` 配置映射目录下的 `.evtx` 文件
- 仅支持 `.evtx` 格式，无其他格式

---

## 2. 路线图

| 阶段 | 内容 | 说明 |
|---|---|---|
| P1 | 核心引擎 + 基础列表 | EvtxStore、Level/Channel 筛选、虚拟滚动列表、全局搜索 |
| P2 | 增强筛选 | 时间范围筛选、Level/Channel 自由组合、计数显示 |
| P3 | 底部详情面板 | 点击行在底部固定面板显示完整事件格式化视图（替代原设计的行内展开，避免与虚拟滚动冲突） |
| P4 | 预设模板 | 预设分析模板（6 个：系统错误/安全事件/应用程序错误/异常关机/内存问题/时间异常） |
| P5 | 增强搜索 | field:value 语法搜索（provider:/eventid:/channel:/computer:/text:/file:）+ 时间范围筛选 |

当前 **P1~P5 已全部实现**。

---

## 3. 数据模型

### 3.1 Rust: `EvtxEvent`

```rust
struct EvtxEvent {
    /// 事件在 .evtx 文件中的序号
    record_id: u64,
    /// 来源 EVTX 文件名（如 "System.evtx"）
    file_name: String,
    /// 完整路径（用于详情定位）
    path_label: String,

    // ---- 核心字段 ----
    /// 事件时间戳（i64 时间戳，用于排序和范围筛选）
    timestamp: Option<i64>,
    /// Provider Name（如 "Kernel-Power", "Microsoft-Windows-Security-Auditing"）
    provider: Option<String>,
    /// Event ID
    event_id: Option<String>,
    /// Level: 1=Critical 2=Error 3=Warning 4=Info 5=Verbose
    level: u8,
    /// Channel（System / Security / Application / ...）
    channel: Option<String>,
    /// 计算机名
    computer: Option<String>,

    // ---- 异常标记 ----
    anomaly_hint: Option<String>,

    // ---- 预览与描述 ----
    /// 事件内容预览（180 字符截断，用于表格显示）
    preview: String,
    /// 中文事件描述（加载时通过 FormatMessage / 静态映射填充）
    description: Option<String>,
    /// 任务类别（<Task> 字段的中文名称）
    task_category: Option<String>,
}
```

### 3.2 Rust: `EvtxStore`

```rust
struct EvtxStoreInner {
    events: Vec<EvtxEvent>,
    channels: Vec<(String, usize)>, // (channel_name, count)
    provider_count: HashMap<String, i64>,
    event_id_count: HashMap<String, i64>,
    level_count: [usize; 6], // index by level 1-5
    cached_sort: Option<...>, // 排序缓存
}
```

### 3.3 Rust: `EvtxQuery`

```rust
struct EvtxQuery {
    sort_dir: SortDir,          // 按时间 Asc / Desc（默认 Desc）
    search: Option<String>,     // 全局搜索
    levels: Option<Vec<u8>>,    // 筛选 Level 列表（如 [2, 3] = Error + Warning）
    channels: Option<Vec<String>>, // 筛选 Channel 列表
    offset: usize,
    limit: usize,
}
```

### 3.4 Rust: `EvtxQueryResult`

```rust
struct EvtxQueryResult {
    rows: Vec<EvtxEvent>,
    total: usize,
    offset: usize,
    limit: usize,
    level_counts: [usize; 6],
    channels: Vec<(String, usize)>,
}
```

### 3.5 Rust: `EvtxEventDetail`

详情展开时实时解析返回完整事件数据：

```rust
struct EvtxEventDetail {
    record_id: u64,
    file_name: String,
    path_label: String,
    timestamp: Option<i64>,
    provider: Option<String>,
    event_id: Option<String>,
    level: u8,
    channel: Option<String>,
    computer: Option<String>,
    anomaly_hint: Option<String>,
    /** 字段列表（友好视图，含描述、EventData、System 字段） */
    fields: Vec<EvtxEventField>,
    /** 原始 XML（与设计文档的 raw_json 不同，实际输出原始 XML） */
    raw_xml: String,
}

struct EvtxEventField {
    label: String,
    value: String,
}
```

---

## 4. Rust 后端架构

### 4.1 新增文件

```
apps/gui/src-tauri/src/
├── evtx_store.rs          # EvtxStore 实现
└── main.rs / lib.rs       # + 新增 Tauri 命令
```

### 4.2 新增 Tauri 命令

| 命令 | 描述 |
|---|---|
| `load_evtx(root: String)` | 扫描并解析所有 .evtx 文件，加载到 EvtxStore。返回 `EvtxMeta`（总事件数、channel 列表、level 计数）。 |
| `query_evtx(query: EvtxQuery)` | 从 EvtxStore 查询事件（offset/limit/sort/search/levels/channels）。 |
| `fetch_evtx_detail(path: String, record_id: u64)` | 点击行展开时，实时解析单个事件的完整数据，返回 `EvtxEventDetail`。 |

### 4.3 EvtxStore 查询流程

```
query_evtx(EvtxQuery)
    ↓
1. 确定 event indices 范围（全量）
2. 若 sort 缓存未命中 → 重建排序索引（按 timestamp）
3. 筛选 levels（若指定）→ filtered_indices
4. 筛选 channels（若指定）→ filtered_indices
5. 搜索全文（若指定）→ filtered_indices
6. 分页：offset + limit → 取出对应 rows
7. 返回 EvtxQueryResult + 各级别计数
```

### 4.4 Level/Channel 元数据

`query_evtx` 每次返回时附带：
- `level_counts`: `[0, 12, 143, 89, 1200, 3]` 表示 [skip, Critical, Error, Warning, Info, Verbose] 计数
- `channels`: `[("System", 500), ("Security", 300), ...]` 全部 channel 及其计数

前端用这些数据渲染 Level 筛选按钮和 Channel 下拉。

---

## 5. 前端架构

### 5.1 新增文件

```
apps/gui/src/
├── routes/
│   └── eventviewer.tsx     # 新路由
├── lib/
│   └── evtxStore.ts        # Tauri invoke 封装
└── components/
    └── EventViewerLevelBar.tsx  # Level/Critical/Error/Warning/Info/Verbose 筛选栏
    └── EventViewerChannelSelect.tsx # Channel 下拉多选
    └── EventViewerDetail.tsx  # 行内展开详情
```

### 5.2 路由

- 路径: `/eventviewer`
- 导航栏: 「事件查看器」
- 替换旧导航栏中的「EVTX 事件」标签
- 旧 `/evtx` 保留，但建议最终合并

### 5.3 页面布局

```
┌─────────────────────────────────────────────────┐
│  事件查看器                                       │
│  展示归档中所有 EVTX 事件日志...                    │
├─────────────────────────────────────────────────┤
│  [☑ Critical(12)] [☑ Error(143)] [☐ Warning(89)] │
│  [☑ Info(1200)] [☐ Verbose(3)]                   │
├─────────────────────────────────────────────────┤
│  Channel: [▼ System ▼ Security ▼ Application]   │
├─────────────────────────────────────────────────┤
│  🔍 全局搜索: _______________________________    │
├─────────────────────────────────────────────────┤
│  │ 时间              │ Level │ Provider    │ ... │
│  ├──────────────────────────────────────────────┤
│  │ 2026-05-28 12:00  │ ⚠     │ Kernel-P... │ ... │
│  │  ... 点击行展开详情 ...                       │
│  │ ┌────────────────────────────────────────┐   │
│  │ │ 友好视图                                │   │
│  │ │ 提供程序: Kernel-Power                  │   │
│  │ │ 事件 ID: 41                             │   │
│  │ │ 级别: Critical                         │   │
│  │ │ 描述: 系统未正常关机...                  │   │
│  │ │ [查看原始 JSON]                         │   │
│  │ └────────────────────────────────────────┘   │
│  │ 2026-05-28 11:30  │ ℹ     │ Microso... │ ... │
│  └──────────────────────────────────────────────┘
```

### 5.4 组件结构

```
<EventViewerRoute>
  ├── <header> 标题 + 副标题 + 总计数 </header>
  ├── <EventViewerPresets>          ← 分析模板按钮
  ├── <EventViewerLevelBar>         ← Level 多选按钮组
  ├── <EventViewerChannelSelect>    ← Channel 下拉多选
  ├── 时间范围筛选 (datetime-local × 2)
  ├── <GlobalSearchBar>             ← 全局搜索
  ├── VirtualTable (自定义虚拟滚动)  ← 事件列表
  │   └── 行点击 → setSelectedEvent
  └── <EventViewerDetail>           ← 底部详情面板（始终挂载，≤45vh）
```

### 5.5 Level 显示映射

| Level | 前端标签 | 颜色 |
|---|---|---|
| 1 | Critical | badge-error |
| 2 | Error | badge-error |
| 3 | Warning | badge-warning |
| 4 | Info | badge-info |
| 5 | Verbose | badge-ghost |

### 5.6 表格列（实际实现）

| 列 | 宽度（grid-template-columns） | 说明 |
|---|---|---|
| 时间 | `minmax(9rem, 11rem)` | 格式化显示，tabular-nums |
| 级别 | `5rem` | Badge 彩色标签 |
| Event ID | `minmax(5rem, 6rem)` | |
| Provider | `minmax(10rem, 1.5fr)` | Provider 名，flex 比例 |
| Channel | `minmax(6rem, 10rem)` | |
| 计算机 | `minmax(7rem, 10rem)` | |
| 任务类别 | `minmax(10rem, 2fr)` | `<Task>` 字段的中文名称 |

---

## 6. 核心流程

### 6.1 页面首次加载

```
[用户点击"事件查看器"导航]
    ↓
route: /eventviewer mounted
    ↓
createResource → 调用 load_evxt(root)
    ↓
Rust: scan root 目录
    ↓
Rust: 对每个 .evtx 文件:
        解析全部事件
        提取 timestamp/provider/event_id/level/channel
        存入 EvtxStore.events
    ↓
Rust: 构建 level_counts / channels
    ↓
返回 EvtxMeta { total, level_counts, channels }
    ↓
前端: 渲染 Level 按钮组（显示计数）
      渲染 Channel 下拉
      触发第一页 query_evtx
```

### 6.2 筛选/搜索

```
[用户调整筛选条件]
    ↓
触发 createEffect → resetPagination
    ↓
调用 query_evtx({ offset: 0, limit: 500, levels: [...], channels: [...], search: "..." })
    ↓
Rust: EvtxStore.query() 执行筛选排序分页
    ↓
返回 rows + total + level_counts
    ↓
前端合并到 loadedRows，VirtualTable 更新
```

### 6.3 底部详情面板

```
[用户点击某行]
    ↓
setSelectedEvent 更新选中事件
    ↓
EventViewerDetail createResource → fetchEvtxDetail(path, record_id)
    ↓
Rust: 重新解析对应 .evtx 文件，定位 record_id
    ↓
提取完整 Event / System / EventData
    ↓
构建 field list（友好视图）+ FormatMessageW 实时格式化描述
    ↓
前端渲染字段网格 + 可折叠原始 XML + 复制按钮

---

## 7. 已确认的设计决策

| # | 决策 | 选择（实现） |
|---|---|---|
| 1 | 数据源 | A（归档根目录），递归扫描所有 .evtx |
| 2 | 视图功能 | P1-P5 全部实现 |
| 3 | 渲染技术 | 类进程列表：自定义 useVirtualScroll hook + Rust 分页（固定 35px 行高） |
| 4 | EvtxStore | `Mutex<EvtxStore>` + Tauri State（与 CsvStore 不同，CsvStore 无 Mutex） |
| 5 | Level 筛选 | 筛选且显示全局计数 |
| 6 | 详情加载 | 点击时实时解析（底部面板，非行内展开） |
| 7 | 加载时机 | 首次进入路由时触发 |
| 8 | 查询接口 | offset/limit + sort_dir + search + levels + channels + time_from + time_to |
| 9 | Level/Channel UI | 专属筛选区（Level=按钮组，Channel=下拉多选） |
| 10 | Channel 列表 | 从数据聚合，显示计数 |
| 11 | 路由 | 新路由 `/eventviewer`，保留旧 `/evtx` |
| 12 | 导航标签 | 「事件查看器」 |
| 13 | Level/Channel 布局 | 按顺序：分析模板 → Level 计数按钮 → Channel 下拉 → 时间范围 → 全局搜索 |
| 14 | 详情视图 | 底部固定面板（≤45vh）+ 友好字段列表 + 可折叠 XML + 复制按钮 |
| 15 | 时间存储 | i64 时间戳（Unix epoch 秒） |
| 16 | 事件描述 | FormatMessageW（Windows）→ 静态中文映射表（fallback） |
| 17 | 字段翻译 | 80+ 常见 EventData 字段英文 → 中文映射 |
| 18 | 异常检测 | 集成 hotech_evtx::detect_evtx_anomaly |
