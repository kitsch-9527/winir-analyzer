# report.json 消费设计 — hotech-analyzer-gui

> 版本: 1.1
> 更新: 2026-06-23
> 状态: 已实现（对应 toolBoxCli v4+）
> 关联: `toolBoxCli/docs/report-json-design.md`

## 概述

本文件描述 Rust/Tauri GUI（`hotech-analyzer-gui`）如何消费 `toolbox collect` 生成的 `report.json`，
实现**纯配置驱动**的可视化：GUI 不硬编码模块、不注册组件、不依赖 `config.toml`，
完全由 `report.json.sources[]` 动态驱动导航和渲染。

## 设计原则

1. **自描述** — `report.json` 是唯一入口，GUI 不扫描目录结构、不猜路径规则
2. **分层匹配** — GUI 通过 `module + render` 两层决定渲染组件：
   - `module=event-log + render=evtx-view` → 事件查看器专用组件
   - `render=json-table` → JSON 表格（通用渲染族，不依赖 module）
   - 未知组合 → `GenericJsonViewer`（兜底，不崩溃）
3. **前向兼容** — 新增 `module+render` 组合不会导致崩溃，只是 fallback 到通用查看器
4. **Analyzer 废弃** — 不再需要独立的 Analyzer 发现逻辑

## 启动流程

```
用户操作:
  拖拽 ZIP / 选择目录
       │
       ▼
┌─ Step 1: Peek ─────────────────────────────────────┐
│   ZIP 模式下：读取 ZIP 目录，流式解压 report.json    │
│   目录模式下：直接读 root/report.json               │
│                                                     │
│   结果: 可以显示概览信息（config_name, summary）     │
│         让用户决定是否继续完整解压/加载               │
└─────────────────────────────────────────────────────┘
       │
       ▼
┌─ Step 2: 解压 / 加载 ──────────────────────────────┐
│   ZIP → 全量解压到临时目录                           │
│   目录 → 直接使用                                    │
└─────────────────────────────────────────────────────┘
       │
       ▼
┌─ Step 3: 读取 report.json ────────────────────────┐
│   完整解析 → 存入全局状态                            │
│   sources[] → 动态生成导航                          │
│   variables → 保留上下文                             │
└─────────────────────────────────────────────────────┘
       │
       ▼
┌─ Step 4: 渲染 ─────────────────────────────────────┐
│   Nav 标签页 = sources[].label（去重后）             │
│   每个标签页 → 按 render 选渲染器                    │
│   点击文件 → sources[].path 查 module 打开           │
└─────────────────────────────────────────────────────┘
```

## 数据模型

### report.json（Rust 侧反序列化）

```rust
#[derive(Debug, Deserialize, Serialize)]
pub struct Report {
    pub config_name: String,
    pub time: String,
    pub total_seconds: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub summary: ReportSummary,
    pub sources: Vec<ReportSource>,
    pub variables: HashMap<String, Value>,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ReportSummary {
    pub total: u32,
    pub passed: u32,
    pub failed: u32,
    pub skipped: u32,
}

#[derive(Debug, Deserialize, Serialize)]
pub struct ReportSource {
    pub path: String,
    pub module: String,
    pub label: String,
    pub render: String,
    pub badge: u8,
    pub duration: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}
```

### Tauri 命令

```rust
// Rust 后端
#[tauri::command]
fn peek_report(path: &str) -> Result<Report, String> {
    // ZIP 模式：读 ZIP 目录 → 流式解压 report.json → 反序列化
    // 目录模式：直接读 path/report.json
}

#[tauri::command]
fn get_report(path: &str) -> Result<Report, String> {
    // 解压/加载完成后，读完整 report.json
}

#[tauri::command]
fn read_source_file(report_root: &str, source_path: &str) -> Result<Vec<u8>, String> {
    // 根据 report.json 所在目录 + sources[].path 读取文件内容
    // 适用于 CSV、JSON、文本文件
}

#[tauri::command]
fn read_evtx_source(report_root: &str, source_path: &str) -> Result<(), String> {
    // 针对 render=evtx-view 的专用命令：
    // 读取 .evtx 文件 → 导入 SQLite → 后续通过 query_evtx 分页查询
}
```

## 导航生成

GUI 不再有硬编码的 Nav 标签列表。改为动态生成：

```typescript
// 从 report.json.sources 提取导航条目
// 按 TOML 声明顺序排序，去重（同 label 的 module 合并）
function buildNavItems(sources: ReportSource[]): NavItem[] {
  const seen = new Set<string>();
  const items: NavItem[] = [];
  
  for (const src of sources) {
    if (!src.label || seen.has(src.label)) continue;
    seen.add(src.label);
    items.push({
      label: src.label,
      module: src.module,
      path: src.path,
      badge: src.badge,
      entries: [src],
    });
  }
  return items;
}
```

### badge 聚合规则


| 条件                              | 导航栏角标           |
| --------------------------------- | -------------------- |
| 该 module 所有 source.badge === 0 | 无角标（正常）       |
| 任一 source.badge === 1           | 红色圆点（有失败）   |
| 所有 source.badge === 2           | 灰色角标（全部跳过） |

## 渲染器映射

GUI 通过 **分层匹配** 决定渲染组件：优先匹配 `module + render` 特殊组合，
再回退到仅按 `render` 选通用渲染族，最后兜底到 `GenericJsonViewer`。

### 匹配优先级

```
1. module + render 特殊组合     → 专用组件（最高优先级）
2. render 通用渲染族            → 通用组件
3. 未知 render                  → GenericJsonViewer（兜底）
```

### 映射函数

```typescript
function resolvePage(module: string, render: string): Component {
  // ── Tier 1: 特殊 module + render 组合 ──
  if (module === "event-log" && render === "evtx-view") return EventViewerPage;

  // ── Tier 2: 通用渲染族 ──
  switch (render) {
    case "json-table":  return JsonTablePage;
    case "json-tree":   return JsonTreePage;
    case "csv-table":   return CsvTablePage;
    case "text-view":   return TextViewPage;
    case "reg-view":    return TextViewPage;
    case "image-view":  return ImageViewPage;

    // ── Tier 3: 兜底 fallback ──
    default:            return GenericJsonViewer;
  }
}
```

**前向兼容**：未知 `module+render` 组合不会导致崩溃。`GenericJsonViewer` 自动展示 JSON 原始数据，
即使 GUI 还没有针对新 render 值写专用组件，用户仍然能看到数据。

### 渲染器参考


| render 值    | 渲染家族            | 说明                   | 特殊 module 配合           |
| ------------ | ------------------- | ---------------------- | -------------------------- |
| `json-table` | JSON 数组 → 表格   | 扁平数据渲染为可排序列 | —                         |
| `json-tree`  | JSON → 可折叠树    | 嵌套数据渲染为树       | —                         |
| `csv-table`  | CSV → 虚拟滚动表格 | 大数据量表格+虚拟滚动  | —                         |
| `text-view`  | 纯文本/日志         | 行文本查看器+搜索高亮  | —                         |
| `evtx-view`  | EVTX 事件           | 事件查看器+级别过滤    | `module=event-log` 配合    |
| `tree-view`  | 嵌套树结构          | 可展开树形视图         | `module=process-tree` 配合 |
| `reg-view`   | 注册表导出          | 文本查看器             | —                         |
| `image-view` | 图片预览            | 图片查看器             | —                         |

### 当前 report.json 实际产出的组合

以下是在 `base-windows` 配置下验证通过的实际 module+render 组合及其 GUI 路由结果：


| Module             | Render                     | GUI 路由                     | 说明                            |
| ------------------ | -------------------------- | ---------------------------- | ------------------------------- |
| `system-info`      | `json-table`               | JsonTablePage                | system.info 输出                |
| `process-tree`     | `csv-table`                | CsvTablePage                 | process.list 输出（表格，非树） |
| `process-detail`   | `json-table`               | JsonTablePage                | process.pid 输出                |
| `net-ports`        | `csv-table`                | CsvTablePage                 | network.ports 输出              |
| `net-wfp`          | `csv-table`                | CsvTablePage                 | network.wfp 输出                |
| `net-if`           | `csv-table`                | CsvTablePage                 | network.if 输出                 |
| `net-route`        | `csv-table`                | CsvTablePage                 | network.route 输出              |
| `driver-list`      | `csv-table`                | CsvTablePage                 | driver.list 输出                |
| `service-list`     | `csv-table`                | CsvTablePage                 | svc.list 输出                   |
| `scheduled-task`   | `csv-table`                | CsvTablePage                 | task.list 输出                  |
| `file-list`        | `csv-table`                | CsvTablePage                 | filesystem.list/find 输出       |
| `event-log`        | `evtx-view`                | **EventViewerPage**          | 特殊匹配（唯一特殊页面）        |
| `text-output`      | `text-view`                | TextViewPage                 | command.run / file.read 输出    |
| `file-tree`        | `json-table` / `text-view` | JsonTablePage / TextViewPage | filesystem.tree 双输出          |
| `file-info`        | `json-table`               | JsonTablePage                | file.info 输出                  |
| `autorun-*`        | `csv-table`                | CsvTablePage                 | autorun.* 各子模块              |
| `software-*`       | `json-table` / `reg-view`  | JsonTablePage / TextViewPage | software.info 多输出            |
| `registry-browser` | `json-table`               | JsonTablePage                | registry.export 输出            |

### sources[].path 的来源


| 来源           | 条件                                         | 典型 collector                              |
| -------------- | -------------------------------------------- | ------------------------------------------- |
| `step.Output`  | TOML 中显式声明`output = "..."`              | 多数 collector（system.info, process.list） |
| `res.Files[0]` | collector 内部自行决定路径，不走 TOML output | `eventlog.export`（evtx 文件）              |

GUI 统一通过 `invoke("read_source_file", {reportRoot, sourcePath: source.path})` 读取，无需区分来源。
但 EVTX 需要特殊处理：拿到路径后调用 `read_evtx_source` → SQLite 导入 → `query_evtx` 系列命令，而非直接读文件。

## 文件结构对应

解压后目录结构示例：

```
output_20260622_150405/
  report.json             ← GUI 唯一入口
  toolbox_run.log         ← 文本日志（不渲染）
  system/
    sysinfo.json          ← sources[0].path = "system/sysinfo.json"
  process/
    proclist.csv          ← sources[1].path = "process/proclist.csv"
  network/
    ports.csv             ← sources[2].path = "network/ports.csv"
```

GUI 读取文件时：

```typescript
const root = reportDir; // report.json 所在目录
const content = await invoke("read_source_file", {
  reportPath: root,
  sourcePath: source.path, // 相对路径，如 "system/sysinfo.json"
});
```

## 与现有系统的关系


| 现有组件                  | 新设计中                                   |
| ------------------------- | ------------------------------------------ |
| `Analyzer` class          | **废弃**。report.json 替代产品发现         |
| `default_config.toml`     | **废弃**。不再需要硬编码文件路径           |
| `Nav.tsx` 硬编码标签      | **改为**从 `sources[].label` 动态生成      |
| `routes/*.tsx` 硬编码页面 | **保留**作为渲染器组件，但不再直接绑定路由 |
| `GlobalCache`             | **保留**，新增 Report 状态                 |
| `dto/config.ts`           | **废弃**或大幅简化                         |

## 迁移策略

1. **阶段一：共存**（当前） — report.json 已生成，可并行接入，Analyzer 暂保留
2. **阶段二：GUI 读取 report.json** — 实现 `peek_report` / `get_report` 命令，动态导航
3. **阶段三：Analyzer 下线** — 确认 report.json 覆盖所有场景后，移除 Analyzer

---

## 扩展性验证

### 场景：新增进程树采集器

以新增 `process.tree` collector 验证设计的扩展链路。

### 新增的 report.json 条目

```json
{
  "path": "process/proctree.json",
  "module": "process-tree",
  "label": "进程树",
  "render": "tree-view",
  "badge": 0,
  "duration": 0.5,
  "summary": "89 processes, 3 root nodes"
}
```

### GUI 最小改动

```typescript
// 1. resolvePage() 加一行（唯一映射代码改动）
if (module === "process-tree" && render === "tree-view") return ProcessTreePage;

// 2. 新组件（独立文件，不侵入现有页面）
function ProcessTreePage({ path, reportRoot }: PageProps) {
  const data = await invoke("read_source_file", { reportRoot, sourcePath: path });
  // 渲染树形结构
}
```

### 改动汇总


| 改动                       | 位置                               | 是否必须                      |
| -------------------------- | ---------------------------------- | ----------------------------- |
| 新增`ProcessTreePage` 组件 | `src/routes/` 或 `src/components/` | ✓（需要专用交互）            |
| `resolvePage()` 加一条映射 | 渲染映射函数                       | ✓                            |
| Nav 导航                   | 自动生成                           | ✗（report.json 驱动）        |
| 路由注册                   | 自动                               | ✗                            |
| 数据加载路径               | 自动                               | ✗（`read_source_file` 通用） |

### 结论

新增一个需要专用交互的模块，GUI 的最小改动量是：**1 行映射 + 1 个组件文件**。
不存在特殊处理时（只需要通用表格/树/文本），GUI **零改动**。

## 附录：与 toolBoxCli 的对接

### report.json 字段来源对照


| report.json 字段     | Go 侧来源                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `sources[].path`     | `StepResult.Output` → 转相对路径 + 正斜杠（回退 `StepResult.Files[0]`）                                                 |
| `sources[].module`   | `OutputFile.Module`（从 `collector.GetOutputSchema` 获取）                                                               |
| `sources[].label`    | `OutputFile.Desc`（从 `collector.GetOutputSchema` 获取）                                                                 |
| `sources[].render`   | `OutputFile.Render`（按 ext 标准映射：json→json-table, csv→csv-table, evtx→evtx-view, reg→reg-view, txt→text-view） |
| `sources[].badge`    | 根据`StepResult` 状态计算（passed=0 / failed=1 / skipped=2）                                                             |
| `sources[].duration` | `StepResult.Duration`                                                                                                    |
| `sources[].summary`  | `StepResult.Summary`                                                                                                     |
| `sources[].error`    | `StepResult.Error` / assert 失败消息（仅 badge=1 时有值）                                                                |
| `variables`          | `runCtx.Vars` 快照（含 `config_name`、`output_dir` 等）                                                                  |

### sources 条目展开规则

- **单输出 collector**（如 `system.info`、`network.ports`）→ 1 个 source 条目
- **多输出 collector**（如 `filesystem.tree` 出 json + txt）→ 多条 source，状态继承
- **skipped 步骤** → badge=2, path=""（无渲染入口），module/label/render 均为空串
- **failed 步骤** → badge=1，error 字段携带错误信息

### 当前支持的全部 Render 值对照


| Render       | 文件扩展名    | 对应的 Go collector                                                                                                                                   |
| ------------ | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `json-table` | `.json`       | system.info, file.info, process.detail, filesystem.tree (json), registry.export, software.info (json), autorun-all                                    |
| `csv-table`  | `.csv`        | process.list, network.ports/wfp/if/route, driver.list, filesystem.list/find, service.list, task.list, autorun.(logon/service/task/...), software.info |
| `text-view`  | `.txt` `.log` | command.run, file.read, filesystem.tree (txt)                                                                                                         |
| `evtx-view`  | `.evtx`       | eventlog.export                                                                                                                                       |
| `reg-view`   | `.reg`        | software.info (registry)                                                                                                                              |
