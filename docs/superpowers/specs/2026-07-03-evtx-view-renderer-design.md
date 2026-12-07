# EVTX 事件查看器渲染器 — 设计文档

> 基于 2026-07-03 设计讨论（grill-me session）生成的最终设计。
> 对应渲染器：`apps/gui/src/renderers/evtx-view/index.tsx`（替换当前占位符）。

---

## 1. 布局结构

两列布局，左列上下分两块，右列筛选面板占满全高。

```
┌─── 左列（flex: 1）───────────────┬─── 右列（280px）──────────────┐
│                                  │                              │
│  AG Grid 事件列表                 │  🔍 搜索                     │
│  ┌────┬────┬────┬────┬────┬────┐ │    [输入框] [搜索]           │
│  │图标│级别│时间│Provider│EID│描述│ │    [实时][Aa][AND]  [.*]    │
│  ├────┼────┼────┼────┼────┼────┤ │    field:value 语法提示      │
│  │ ✕  │错误│14:32│Securi│4625│...│ │  ────────────────────────  │
│  │ ⚠  │警告│14:30│Kernel│ 41 │...│ │  📊 级别（下拉多选）        │
│  │ i   │信息│14:28│Securi│4624│...│ │  [‼关键 ✕错误 ⚠警告 ... ▼]│
│  │ ‼  │关键│14:25│SCM   │7036│...│ │  ────────────────────────  │
│  └────┴────┴────┴────┴────┴────┘ │  📅 时间范围                 │
│                                  │  全部 │ 今天 │ 24h │ 7天 │... │
├──────────────────────────────────┤  [开始时间] [结束时间]        │
│  详情面板（200px，3 个 Tab）       │  ────────────────────────    │
│  [字段列表] [XML] [格式化描述]     │  ⚡ 快速分析                  │
│  ── 事件详情 ──                  │  🔴 系统错误                  │
│  ── 帐户 ──                      │  🔐 登录失败                 │
│  ── 网络 ──                      │  🦠 Sysmon 告警              │
│  ── 系统 ──                      │  ...                        │
└──────────────────────────────────┴──────────────────────────────┘
```

### 1.1 关键约束

| 区域 | 约束 |
|------|------|
| 左列 | flex: 1，不设固定宽度 |
| 右列 | 固定 280px 宽 |
| 详情面板 | 固定 200px 高度 |
| 右列筛选面板 | 占满右列全高，纵向滚动 |

---

## 2. 筛选面板（右侧）

### 2.1 搜索

**输入模式：统一搜索框 + 智能解析**

| 输入 | 行为 |
|------|------|
| `4625` | 全文 FTS5 搜索匹配 "4625" |
| `eventid:4625` | 字段精准搜索 |
| `provider:Kernel-Power` | Provider 精准匹配 |
| `file:Security.evtx` | 文件名精准匹配 |
| `text:error` | 仅在 FTS5 的特定字段搜索 |
| `channel:System` | Channel 精准匹配 |
| `computer:DESKTOP` | 计算机名 LIKE 匹配 |
| 多个词 `error disk` | 默认 OR（任一匹配），AND 开关切换 |
| 正则模式 `DC[0-9]+` | 启用 .* 切换后按正则匹配 |

**触发行为：**
- 默认：按 Enter 或点击搜索按钮触发
- 实时搜索开关：开启后 debounce 300ms 自动触发
- 搜索中在表格上方显示过滤条件标签（如 `搜索: 4625`），可点击 ✕ 移除

**搜索选项行（横向排列）：**

| 选项 | 默认 | 说明 |
|------|------|------|
| 实时 | OFF | 开关 toggle |
| Aa 忽略大小写 | OFF | 仅对 field:value 精准搜索生效；FTS5 默认不区分大小写 |
| AND | OR | 多关键词组合逻辑切换 |
| .* 正则 | OFF | 开启后搜索框语义从全文变为正则匹配 |

**语法提示：** 搜索框下方始终显示 `provider:xxx eventid:xxx file:xxx text:xxx` 等语法提示。

### 2.2 Level 筛选（下拉多选）

替代原来的按钮组（占用空间过大），改为自定义多选下拉组件：

- **Trigger：** 显示已选项的彩色标签 badge，如 `‼关键 ✕错误 ⚠警告`
- **下拉面板：** 展开后显示 5 个 Level 选项，每行含：
  - 复选框（✓ 表示已选）
  - Level 彩色圆点图标
  - Level 名称（中英文）
  - 事件计数（如 2、56、189...）
- **交互：** 点击选项切换选中/取消，不关闭面板（多选）
- **默认：** 全部 5 个 Level 均选中
- **计数来源：** 后端 `EvtxMeta.level_counts` / `EvtxQueryResult.level_counts`

### 2.3 时间范围

- **预设快捷按钮行：** 全部 / 今天 / 24小时 / 7天 / 自定义
- **手动输入：** 两个 input 框（开始 / 结束时间），格式 `Y-m-d H:i`
- 预设按钮点击自动填充时间范围 + 刷新查询
- "自定义" 保留当前手动输入的时间不做改变

### 2.4 快速分析模板

点击即查询（一键执行），同时表格上方显示生成的筛选条件标签。

| 模板 | 查询条件 |
|------|---------|
| 🔴 系统错误 | `level:(1 OR 2) AND (eventid:41 OR eventid:6008 OR eventid:6009)` |
| 🔐 登录失败 | `eventid:4625` |
| 🦠 Sysmon 告警 | `provider:Sysmon AND eventid:(1 OR 3 OR 22)` |
| 📦 服务安装 | `eventid:7045` |
| 👤 帐户操作 | `eventid:(4720 OR 4722 OR 4725 OR 4726)` |

---

## 3. 事件列表（AG Grid）

### 3.1 列定义

| 列 | 宽度 | 排序 | 说明 |
|----|------|------|------|
| Level 图标 | 36px | 不可排序 | 彩色圆点：🔴Critical / 🟠Error / 🟡Warning / 🔵Info |
| 级别文字 | 56px | 可排序 | 中文：关键 / 错误 / 警告 / 信息 / 详细 |
| 时间 | 150px | 默认倒序 ▼ | `YYYY-MM-DD HH:mm:ss` |
| Provider | 170px | 可排序 | 提供程序名称 |
| EventID | 64px | 可排序 | 右对齐，加粗 |
| 任务类别 | 100px | 可排序 | 如"登录"、"进程创建" |
| 描述 | flex | 不可排序 | ~200px 截断，hover tooltip 全文 |
| 文件名 | 120px | 可选/默认隐藏 | 来源 .evtx 文件名 |
| 计算机 | 120px | 可选/默认隐藏 | Computer 字段 |
| 关键字 | 100px | 可选/默认隐藏 | 审核成功/失败 |

### 3.2 交互

- **行点击：** 选中行 + 加载底部详情面板
- **排序：** 点击列头切换 ASC/DESC，时间列默认 DESC
- **搜索高亮：** 匹配关键词在描述列中 `<mark>` 高亮（黄色背景）
- **列菜单：** AG Grid 原生列菜单（显示/隐藏列、固定列等）

### 3.3 分页

使用 AG Grid 内置分页或虚拟滚动（paginationPageSize=50），表格上方显示 "1-50 / 1,234"。

---

## 4. 详情面板（底部）

### 4.1 Tab 切换

| Tab | 内容 |
|-----|------|
| 📋 字段列表 | 分组 Key-Value 展示（默认 Tab） |
| 📄 原始 XML | EVTX 原始 XML `System` + `EventData` 部分 |
| 💬 格式化描述 | FormatMessageW 完整格式化文本 |

右上角显示 `Record ID: 1234 · Security.evtx`。

### 4.2 字段分组（可折叠）

描述和异常提示始终展开。其余分组默认展开，点击 ▼ 箭头折叠。

**描述**（始终展开，独立于分组外）
- 显示 `format_event_description()` 结果

**异常提示**（条件显示，红色文字）
- 如有 `anomaly_hint` 则显示，否则隐藏

**▼ 事件详情**

| 字段 | 来源 |
|------|------|
| 事件 ID | `event_id` |
| 级别 | `level_name` + `(Level N)` |
| 时间 | `timestamp` → 格式化 |
| 任务类别 | `task_category` |
| 关键字 | `keywords` |
| 操作码 | `opcode` |

**▼ 帐户**

| 字段 | 来源 |
|------|------|
| 帐户名 | EventData Account Name |
| 帐户域 | EventData Account Domain |
| 登录 ID | EventData Logon ID |
| 登录类型 | EventData Logon Type + `logon_type_desc()` |
| 用户 | `user_name` |

**▼ 网络**

| 字段 | 来源 |
|------|------|
| 源网络地址 | EventData IpAddress |
| 源端口 | EventData SourcePort |
| 工作站名 | EventData Workstation Name |

**▼ 系统**

| 字段 | 来源 |
|------|------|
| 进程 ID | `process_id` → hex + decimal |
| 线程 ID | `thread_id` |
| 计算机 | `computer` |
| 日志 | `channel` → `translate_channel()` |
| 提供程序 | `provider` |
| 提供程序 GUID | `provider_guid`（可选） |

### 4.3 数据来源

优先从 SQLite 缓存获取（`fetch_detail_from_db`），兜底重新解析 .evtx 文件（`fetch_evtx_detail`）。

---

## 5. /grill-me 空状态引导

当搜索/筛选返回 0 条事件时，在 AG Grid 区域显示覆盖层。

**设计：**
- 半透明白色遮罩（`rgba(255,255,255,0.92)`）
- 居中卡片，内容：
  1. 🔍 大图标
  2. "没有找到匹配的事件" 标题
  3. 描述文字
  4. 当前筛选条件盒（`code` 样式显示 `level: 1+2+3`、`eventid:4625`、`时间: 2026-07-03`）
  5. 建议列表（扩大时间范围 / 换关键词 / 使用快速模板）
  6. 操作按钮：[清除所有筛选] [⚡ 系统错误模板]

**触发条件：**
- `query_evtx` 返回 `total === 0`
- 加载失败/错误
- 尚未加载任何数据（initial loading 结束后空数据）

---

## 6. 后端映射（现有能力确认）

| 前端功能 | 后端命令 | 说明 |
|---------|---------|------|
| 加载 EVTX 元数据 | `load_evtx` → `EvtxMeta` | 已实现 |
| 筛选查询 | `query_evtx` → `EvtxQueryResult` | 已实现，含 FTS5 + field:value |
| 事件详情 | `fetch_evtx_detail` | 已实现 |
| Level 筛选项 | `EvtxQuery.levels` | 已实现 |
| Channel 筛选 | `EvtxQuery.channels` | 已实现 |
| 时间范围 | `EvtxQuery.time_from/time_to` | 已实现 |
| 全文搜索 | `EvtxQuery.search` → FTS5 MATCH | 已实现 |
| 字段搜索 | `provider:/eventid:/channel:/file:/text:` | 已实现 |
| 排序 | `EvtxQuery.sort_dir` | 已实现 |
| 分页 | `EvtxQuery.offset/limit` | 已实现 |

**新增需要的前端 pipeline：**

```typescript
interface EvtxViewState {
  meta: EvtxMeta | null;
  queryResult: EvtxQueryResult | null;
  detail: EvtxEventDetail | null;
  loading: boolean;
  error: string | null;
}

// 需要新增的 pipeline 函数（apps/gui/src/pipelines/evtx.ts）
queryEvtx(payload: EvtxQueryPayload): Promise<EvtxQueryResult>
fetchEvtxDetail(path: string, recordId: number): Promise<EvtxEventDetail>
```

---

## 7. 前端文件清单

| 文件 | 说明 |
|------|------|
| `apps/gui/src/renderers/evtx-view/index.tsx` | 主渲染器组件，替换占位符 |
| `apps/gui/src/renderers/evtx-view/evtx-table.tsx` | AG Grid 封装（可选拆分） |
| `apps/gui/src/renderers/evtx-view/evtx-detail.tsx` | 详情面板（字段列表/XML/描述） |
| `apps/gui/src/renderers/evtx-view/evtx-filter.tsx` | 右侧筛选面板 |
| `apps/gui/src/renderers/evtx-view/evtx-grillme.tsx` | /grill-me 空状态组件 |
| `apps/gui/src/renderers/evtx-view/index.test.tsx` | 渲染器测试（替换当前 placeholder 测试） |
| `apps/gui/src/pipelines/evtx.ts` | 新增 `queryEvtx` / `fetchEvtxDetail` |

---

## 8. 未解决的问题 / Phase 2 机会

- **实时搜索结果导出**：AG Grid 数据导出为 CSV（后续可用 AG Grid 原生 CSV 导出）
- **多事件分析**：选中多行后的聚合统计（当前仅单行详情）
- **预设模板自定义**：用户自定义快速分析模板（Phase 2）
- **聚合统计信息**：表格上方显示 Provider Top-N、EventID 分布等（可选增强）
