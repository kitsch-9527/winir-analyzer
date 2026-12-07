# 事件查看器 — 实现架构分析

> ⚠️ **设计阶段存档（2026-05-28，SolidJS 时代）** —— 这是对**当时**代码的逆向梳理，其中事件查看器
> 的实现路径已整体改变：现在走 **算子体系**（`application/operators/evtx_operator.rs` → SQLite →
> `pipelines/operator-source.ts` 分页查询 → `renderers/evtx-view/`），不再是文档里描述的 UI 侧结构。
> 当前状态见 `docs/event-viewer-design.md`、`docs/evtx-implementation.md` 与 `CLAUDE.md`。
> **不要照它改代码**。

> 基于现有代码逆向梳理的事件查看器完整架构。生成日期: 2026-05-28

---

## 1. 文件清单

```
apps/gui/src-tauri/src/
├── evtx_store.rs          # EvtxStore 核心引擎（~2035 行，含测试）
├── evtx_format.rs         # Windows FormatMessageW 驱动描述格式化（~555 行，含测试）
└── lib.rs                 # Tauri 命令注册（load_evtx, query_evtx, fetch_evtx_detail）

apps/gui/src/
├── routes/
│   └── eventviewer.tsx           # 主路由页面（~488 行）
├── lib/
│   ├── evtxStore.ts             # Tauri invoke 封装 + 类型定义（~109 行）
│   └── useVirtualScroll.ts      # 自定义虚拟滚动 hook（~166 行）
└── components/
    ├── EventViewerLevelBar.tsx    # Level 筛选按钮组
    ├── EventViewerChannelSelect.tsx # Channel 下拉多选
    ├── EventViewerDetail.tsx      # 事件详情面板（底部）
    └── EventViewerPresets.tsx     # 分析模板（6 个预设）
```

---

## 2. 数据模型 (Rust)

### 2.1 核心类型链

```
EvtxStore (内存存储)
  │
  ├── load_evtx_from_dir(root) → EvtxMeta
  │     ├── 扫描目录 → 解析 .evtx → 存入 events Vec
  │     ├── 构建 level_counts[6] / channels Vec<(String, usize)>
  │     └── 加载时调用 format_event_description 填充描述
  │
  ├── query(&EvtxQuery) → EvtxQueryResult
  │     ├── sorted_indices → 按时间排序
  │     ├── filter: levels / channels / search / time_from / time_to
  │     ├── paginate: offset + limit
  │     └── 返回 rows + total + level_counts + channels
  │
  └── fetch_evtx_detail(path, record_id) → EvtxEventDetail
        ├── 重新解析 .evtx 定位 record
        ├── 提取 System 字段
        ├── FormatMessageW 格式化描述
        ├── collect_event_data_fields → 字段列表（中文标签）
        └── fetch_evtx_xml → 原始 XML
```

### 2.2 新增字段（对比设计文档）

| 字段 | 所在类型 | 说明 |
|---|---|---|
| `description: Option<String>` | `EvtxEvent` | 中文事件描述，在 load 时通过 FormatMessage / 静态映射填充 |
| `description` (用法改变) | `EvtxEventDetail` | 详情中也通过 FormatMessageW 实时格式化（含 EventData 替换） |
| `raw_xml: String` | `EvtxEventDetail` | 原始 XML（设计文档写的是 `raw_json`，实际为 XML） |
| `time_from / time_to` | `EvtxQuery` | 时间范围筛选（原设计 P2，实际 P1 已实现） |

---

## 3. Rust 后端架构

### 3.1 Tauri 命令

| 命令 | 签名 | 说明 |
|---|---|---|
| `load_evtx` | `(root: String) → EvtxMeta` | 扫描目录、解析 EVTX、加载到 EvtxStore |
| `query_evtx` | `(payload: EvtxQueryPayload) → EvtxQueryResult` | 筛选/排序/分页查询 |
| `fetch_evtx_detail` | `(path: String, record_id: u64) → EvtxEventDetail` | 实时解析单个事件详情 |

### 3.2 EvtxStore 状态管理

```rust
// build.rs 中管理
.manage(std::sync::Mutex::new(EvtxStore::new()))
```

- 全局单例 `Mutex<EvtxStore>`
- 线程安全（Mutex 保护）
- `load_evtx` 获取写锁；`query_evtx` 获取读锁

### 3.3 查询管道（evtx_store.rs:150-281）

```
query_evtx(EvtxQuery)
  │
  ├── 1. sorted_indices(sort_dir)
  │     按 timestamp 排序（null 排在末尾）
  │
  ├── 2. 链式筛选（依次 AND）:
  │     ├── levels 筛选（vec contains）
  │     ├── channels 筛选（vec contains）
  │     ├── 全局搜索:
  │     │   ├── 无冒号 → 跨所有字段全文搜索
  │     │   └── field:value → 字段定位搜索（provider/eventid/channel/computer/text/file）
  │     ├── time_from（timestamp >=）
  │     └── time_to（timestamp <=）
  │
  └── 3. 分页 offset + limit → rows
       └── 返回 total / level_counts / channels（均为全局值，不受筛选影响）
```

**重要: level_counts / channels 返回的是全局值，非筛选后的值**。这是一种设计选择——前端始终显示完整的级别计数和 channel 列表。

### 3.4 事件描述格式化系统

两条路径，优先使用 FormatMessageW：

```
format_event_description(channel, provider, event_id, event_data_values)
  │
  ├── [Windows] evtx_format::try_format_event_description
  │     ├── 读注册表: HKLM\...\EventLog\{channel}\{provider}\EventMessageFile
  │     ├── 展开环境变量 %SystemRoot% → "C:\Windows"
  │     ├── 加载 DLL（LOAD_LIBRARY_AS_DATAFILE，全局缓存 DLL_HANDLE）
  │     └── FormatMessageW:
  │           ├── 列表描述列 → FORMAT_MESSAGE_IGNORE_INSERTS（保留 %1 %2）
  │           └── 详情视图 → FORMAT_MESSAGE_ARGUMENT_ARRAY（替换 %1 %2 为 EventData 值）
  │
  └── [Fallback] get_event_description(provider, event_id)
        └── 静态映射表（Security 4624/4625、Kernel-Power 41、Sysmon、SCM 等）
```

### 3.5 字段翻译系统

```
translate_field_label("Account Name") → "帐户名"
translate_channel("System") → "系统"
logon_type_desc("10") → "远程交互（RDP 终端服务）"
```

- `evtx_store.rs:577-682`: 英文 → 中文标签映射（80+ 常见字段）
- `evtx_store.rs:684-699`: Channel 中文名称映射
- `evtx_store.rs:701-716`: LogonType 数字 → 中文描述
- `get_event_description`: 80+ 已知事件 ID 的中文描述

### 3.6 测试覆盖

| 测试模块 | 文件 | 测试数 |
|---|---|---|
| 数据提取测试 | `evtx_store.rs:extraction_tests` | ~8 |
| 核心查询测试 | `evtx_store.rs:tests` | ~42 |
| FormatMessage 测试 | `evtx_format.rs:tests` | ~25 |

测试覆盖：
- 空 store 查询
- 加载 + 排序（asc/desc）
- Level 筛选
- Channel 筛选
- 全局搜索、字段搜索（provider:/eventid:/channel:/text:/file:）
- 分页（offset/limit）
- Level counts / channels 元数据
- 时间范围筛选（from/to/both）
- 时间戳解析（Z/时区/毫秒）
- EventData 字段提取（带属性/扁平/嵌套）
- FormatMessage DLL 缓存、路径解析、多 DLL 回退

---

## 4. 前端架构

### 4.1 路由

- 路径: `/eventviewer`
- 渲染: `EventViewerRoute`（默认导出组件）
- 导航标签: "事件查看器"

### 4.2 页面布局

```
┌────────────────────────────────────────────────────────┐
│  Header: 事件查看器 + 副标题 + 总数                      │
├────────────────────────────────────────────────────────┤
│  分析模板: [系统错误] [安全事件] [异常关机] ...          │
├────────────────────────────────────────────────────────┤
│  级别: [关键 12] [错误 143] [警告 89] [信息 1200] ...   │
├────────────────────────────────────────────────────────┤
│  日志分类: [▼ 全部日志]                                 │
├────────────────────────────────────────────────────────┤
│  起始时间: [datetime-local]  结束时间: [datetime-local] │
├────────────────────────────────────────────────────────┤
│  🔍 全局搜索: _______________________________          │
├────────────────────────────────────────────────────────┤
│  ┌──── 表格（虚拟滚动）──────────────────────────────┐ │
│  │ 时间│级别│Event ID│Provider│Channel│计算机│任务类别│ │
│  ├────────────────────────────────────────────────────┤ │
│  │ ... 虚拟行（仅渲染可见区域 + overscan 15 行） ...  │ │
│  └────────────────────────────────────────────────────┘ │
├────────────────────────────────────────────────────────┤
│  状态栏: 显示 XXX / NNN 条                              │
├────────────────────────────────────────────────────────┤
│  事件详情（底部面板，固定在 45vh 内）                    │
│  ┌──────────────────────────────────────────────────┐  │
│  │ 描述: ...                                        │  │
│  │ 登录类型: ...                                    │  │
│  │ ...                                              │  │
│  │ [复制 XML] [▼ 详细 XML]                           │  │
│  └──────────────────────────────────────────────────┘  │
└────────────────────────────────────────────────────────┘
```

### 4.3 组件树

```
<EventViewerRoute>
  ├── <header> 标题 + 副标题 + 总计数 </header>
  ├── <EventViewerPresets>            ← 分析模板按钮
  ├── <EventViewerLevelBar>           ← Level 多选按钮组
  ├── <EventViewerChannelSelect>      ← Channel 下拉多选
  ├── 时间范围筛选 (datetime-local × 2)
  ├── <GlobalSearchBar>               ← 全局搜索框
  ├── VirtualTable (自定义虚拟滚动)     ← 事件列表
  │   └── 行点击 → setSelectedEvent
  └── <EventViewerDetail>             ← 底部详情面板（始终挂载）
```

### 4.4 状态管理

全部使用 SolidJS 信号（无 Store 或外部状态管理）：

| 信号 | 类型 | 用途 |
|---|---|---|
| `loadedRows` | `EvtxEvent[]` | 已加载的行缓存（增量追加） |
| `totalRows` | `number` | 筛选后总行数 |
| `loadOffset` | `number` | 当前分页偏移 |
| `loading` | `boolean` | 加载状态 |
| `qcKey` | `number` | 查询触发器（每次 resetPagination 自增） |
| `scrollToTopKey` | `number` | 滚动复位触发器 |
| `levelCounts` | `[6]number` | 各级别计数 |
| `channels` | `[string, number][]` | 全部 channel 列表 |
| `selectedLevels` | `number[]` | 已选级别 |
| `selectedChannels` | `string[]` | 已选 channel |
| `searchTerm` | `string` | 搜索词 |
| `timeFrom / timeTo` | `string` | 时间范围（datetime-local 字符串） |
| `activePreset` | `string\|null` | 当前激活的模板 ID |
| `selectedEvent` | `EvtxEvent\|null` | 当前详情选中事件 |

### 4.5 虚拟滚动

使用 `useVirtualScroll` hook（`~/lib/useVirtualScroll`），核心参数：

```ts
const { visibleItems, totalSize } = useVirtualScroll({
  containerRef: shellRef,     // 可滚动容器
  rowCount: () => totalRows(), // 总行数
  loadedCount: () => loadedRows().length, // 已加载行数
  rowHeight: 35,               // 固定行高
  overscan: 15,                // 上下额外渲染行数
  onNeedMoreRows,              // 触发加载回调
  scrollKey: scrollToTopKey,   // 滚动复位
});
```

- 固定行高 35px
- 分页尺寸 500 条
- 加载策略: 滚动到新页 → `onNeedMoreRows` → `setLoadOffset` → 触发 `createEffect` → 调用 `queryEvtx`
- 渲染: absolute 定位行 + `translateY`

### 4.6 数据流

```
[用户点击导航 → /eventviewer]
    │
    ├── createResource → loadEvtx(root)
    │     └── EvtxMeta { total, level_counts, channels }
    │
    ├── createEffect (依赖 qckey + loadOffset + filter 信号)
    │     └── queryEvtx(payload)
    │           └── EvtxQueryResult { rows, total, level_counts, channels }
    │                 ├── setTotalRows
    │                 ├── setLevelCounts / setChannels（更新元数据）
    │                 └── setLoadedRows（增量合并到 offset 位置）
    │
    ├── [用户调整筛选 → resetPagination]
    │     └── setLoadedRows([]) + setLoadOffset(0) + qcKey++
    │           └── createEffect 重新触发
    │
    └── [用户点击行 → setSelectedEvent]
          └── EventViewerDetail → createResource → fetchEvtxDetail
```

### 4.7 筛选触发机制

所有筛选变化走同一路径：`resetPagination` → 清空已加载行 → increment `qcKey` → `createEffect` 检测到 `qcKey` 变化 → 执行新查询。

```ts
function resetPagination() {
  setLoadedRows([]);
  setLoadOffset(0);
  setQcKey((k) => k + 1);
  setScrollToTopKey((k) => k + 1);
}
```

触发 resetPagination 的操作：
- 切换 Level 筛选
- 切换 Channel 筛选
- 输入搜索词
- 修改时间范围
- 应用分析模板
- 清除筛选条件

---

## 5. 分析模板（P4 提前实现）

6 个预设模板，定义在 `EventViewerPresets.tsx:17-57`：

| ID | 标签 | 筛选条件 |
|---|---|---|
| `system-error` | 系统错误 | Level 1-2, Channel System |
| `security` | 安全事件 | Channel Security |
| `app-error` | 应用程序错误 | Level 1-2, Channel Application |
| `shutdown` | 异常关机 | 搜索: Kernel-Power\|EventLog 6008\|异常关机 |
| `memory` | 内存问题 | 搜索: out of memory\|内存不足\|资源耗尽 |
| `time` | 时间异常 | Channel System, 搜索: W32Time\|时间跳变\|时间同步 |

应用模板 = 一次 `resetPagination` + 设置对应筛选条件。

---

## 6. 设计文档与实际实现的差异

| # | 设计文档 | 实际实现 |
|---|---|---|
| 1 | P3 行内展开（点击行展开子行） | 底部固定详情面板（上表下详情） |
| 2 | P4 预设模板后续规划 | P1 阶段已提前实现（6 个预设） |
| 3 | P2 时间范围筛选后续规划 | P1 阶段已提前实现（datetime-local 双端） |
| 4 | `raw_json: String` | `raw_xml: String`（输出原始 XML） |
| 5 | Store 直接 `State<EvtxStore>` | `Mutex<EvtxStore>` + Tauri State |
| 6 | 无 FormatMessage | 包含完整的 `evtx_format.rs` 驱动 |
| 7 | 无字段翻译 | 完整中文翻译系统（字段名/Channel/LogonType/事件描述） |
| 8 | 无 anomaly_hint | 集成 `hotech_evtx::detect_evtx_anomaly` |
| 9 | 详情 System 字段在上 | 实际顺序: 描述 → EventData → 异常提示 → 级别 → 时间 → 计算机 → 日志 → 提供程序 → 事件 ID |
| 10 | preview 180 字符截断 | 额外 description 字段（FormatMessage/静态映射） |
| 11 | 详情 JSON 视图 | 详情 XML 视图（可折叠 `<details>` 组件 + 复制按钮） |
| 12 | 查询返回筛选后 level_counts | 实际返回**全局** level_counts（不受筛选影响） |
| 13 | 最后一列设计为"摘要"(preview) | 实际替换为"任务类别"(task_category)字段 |
| 14 | P5 增强搜索后续规划 | P1 已实现：支持 field:value 语法（provider:/eventid:/channel:/computer:/text:/file:） |

---

## 7. 关键设计决策（实测）

### 7.1 为什么详情用底部面板而非行内展开

行内展开需要动态调整表行，与虚拟滚动（absolute 定位行）的坐标系冲突。底部固定面板实现简单、点击切换逻辑清晰（记录级 file_name + record_id 作唯一键）。

### 7.2 为什么 level_counts / channels 返回全局值

筛选 UI 的一致性：Level 和 Channel 下拉始终显示全局计数，用户能感知数据总量。排序不受局部筛选影响。

### 7.3 增量加载策略

`loadedRows` 是一个稀疏数组，按 offset 位置插入。分页查询只请求未加载的页，已加载的页不重复请求。`resetPagination` 时整个清空重载。

### 7.4 FormatMessage DLL 缓存

全局 `LazyLock<Mutex<HashMap<String, usize>>>`。DLL 路径为 key，HMODULE 为 value。避免每次格式化都重新 LoadLibrary/FreeLibrary。
