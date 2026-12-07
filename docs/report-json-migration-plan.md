# report.json 消费改造计划

> 状态: 阶段三完成（Analyzer 完全下线，config.toml 移除）
> 更新: 2026-06-23
> 关联: `docs/report-json.md`, `docs/report-json.md`（设计文档）

## 概述

将 GUI 从 Analyzer + config.toml 驱动的架构完全迁移到 report.json 驱动。
本计划覆盖阶段二和阶段三（Analyzer 完全下线）。

## 当前架构 vs 目标架构

```
当前:  拖入 ZIP → 解压 → config.toml → Analyzer.init() → ready
         └── Nav 依赖 analyzer() 判断显示哪些标签
         └── 页面路由分析器()读取CSV/JSON

目标:  拖入 ZIP → Peek(report.json) → 确认 → 解压 → 预加载 → ready
         └── Nav 从 report.sources 动态生成
         └── /data?tab=xxx resolvePage() 渲染组件
```

## 文件变更清单

### Rust 后端（apps/gui/src-tauri/）

| 文件 | 操作 | 说明 |
|------|------|------|
| `src/report.rs` | **新增** | Report 结构体、peek_report / get_app_config / read_source_file 命令 |
| `src/lib.rs` | 修改 | 注册新命令，移除 config/get_app_config 相关 |
| `src/config.rs` | **删除** | config.toml 解析不再需要 |
| `config/default_config.toml` | **删除** | 不再需要 |
| `Cargo.toml` | 可能简化 | 移除 toml 依赖（如果没其他用途） |

### 前端 — 新增文件

| 文件 | 说明 |
|------|------|
| `src/lib/report.ts` | Report TS 类型 + invoke 封装 + buildNavItems + resolvePage |
| `src/routes/data.tsx` | 动态数据路由：/?tab=xxx → 取 sources → resolvePage |
| `src/components/PeekOverlay.tsx` | Peek 步骤 UI：概览 + 确认按钮 |
| `src/components/ReportOverview.tsx` | 首页 report.json 概览 |
| `src/components/JsonTablePage.tsx` | JSON→表格通用渲染器 |
| `src/components/CsvTablePage.tsx` | CSV 虚拟滚动表格渲染器（包裹 VirtualListPage） |
| `src/components/TextViewPage.tsx` | 文本/日志渲染器 |
| `src/components/ImageViewPage.tsx` | 图片渲染器 |
| `src/components/GenericJsonViewer.tsx` | 兜底 JSON 查看器 |

### 前端 — 修改文件

| 文件 | 改动 |
|------|------|
| `src/components/GlobalCache.tsx` | 替换分析器→报告；新增 Peek 状态；修改管道 |
| `src/components/Nav.tsx` | 分析器→报告来源；动态标签；底部加「工具」下拉 |
| `src/app.tsx` | 加 Peek 步骤；删除旧路由预加载 |
| `src/routes/index.tsx` | 替换为 ReportOverview |
| `src/routes/tool.tsx` | 加子导航（hrlog / about） |

### 前端 — 删除文件

| 文件 | 原因 |
|------|------|
| `src/lib/analyzer.ts` | 完全替换 |
| `src/lib/findpath.ts` | 不再需要 |
| `src/dto/config.ts` | 不再需要 |
| `src/routes/sysinfo.tsx` | → /数据?tab=系统信息 |
| `src/routes/processlist.tsx` | → /数据?tab=进程列表 |
| `src/routes/driverlist.tsx` | → /数据?tab=驱动列表 |
| `src/routes/netlist.tsx` | → /数据?tab=端口占用 |
| `src/routes/eventviewer.tsx` | → 已解决 |
| `src/routes/evtx.tsx` | → 已解决 |
| `src/routes/logs.tsx` | → /数据?tab=日志 |
| `src/routes/esendpoint.tsx` | 不再需要 |
| `src/routes/escenter.tsx` | 不再需要 |

## 分步实现计划

### 第一步：Rust 后端 — report 命令

**文件：** `src-tauri/src/report.rs`

```rust
// 数据模型
#[derive(Debug, Deserialize, Serialize)]
struct Report {
    config_name: String,
    time: String,
    total_seconds: f64,
    error: Option<String>,
    summary: ReportSummary,
    sources: Vec<ReportSource>,
    variables: HashMap<String, Value>,
}

struct ReportSummary { total, passed, failed, skipped: u32 }
struct ReportSource { path, module, label, render, badge, duration, summary, error }

// 命令
#[tauri::command]
fn peek_report(path: &str) -> Result<Report, String> {
    // ZIP: 枚举目录→流式解压 report.json
    // Dir: 读 path/report.json
}

#[tauri::command]
fn get_app_config(...) -> Report {  // 复用现有入口名，但返回 Report
    // 由前端在确认 Peek 后调用
    // 解压完成后读 report.json
}

#[tauri::command]
fn read_source_file(report_root: &str, source_path: &str) -> Result<Vec<u8>, String> {
    // 读 report_root + source_path
}

#[tauri::command]
fn read_evtx_source(report_root: &str, source_path: &str) -> Result<(), String> {
    // 导入 EVTX → SQLite
}
```

**在 `lib.rs` 中**：
- 注册 `peek_report`、`get_report`、`read_source_file`、`read_evtx_source`
- 注销 `get_app_config`（原来返回 Config → 改为返回 Report）
- 删除 `config` 模块导入
- 保留 `CsvStore`、`EvtxStore`、`HrLogStore`（这些仍然需要）

**注意：** 命令设计可能与现存的 `get_app_config` 有命名冲突。
建议 `peek_report` 和 `load_report`（复用解压后的路径）。

### 第二大步：前端类型 + GlobalCache 改造

**文件：** `src/lib/report.ts`

```typescript
// ── Types ──

interface Report {
  config_name: string;
  time: string;
  total_seconds: number;
  error?: string;
  summary: ReportSummary;
  sources: ReportSource[];
  variables: Record<string, unknown>;
}

interface ReportSummary {
  total: number; passed: number; failed: number; skipped: number;
}

interface ReportSource {
  path: string; module: string; label: string; render: string;
  badge: number; duration: number; summary?: string; error?: string;
}

interface NavItem {
  label: string;
  module: string;
  path: string;
  badge: number;
  sources: ReportSource[];  // 同 label 合并
}

// ── API ──

async function peekReport(path: string): Promise<Report> {
  return invoke("peek_report", { path });
}

async function loadReport(path: string): Promise<Report> {
  return invoke("load_report", { path });
}

async function readSourceFile(reportRoot: string, sourcePath: string): Promise<Uint8Array> {
  return invoke("read_source_file", { reportRoot, sourcePath });
}

// ── Navigation ──

function buildNavItems(sources: ReportSource[]): NavItem[] {
  const seen = new Set<string>();
  const items: NavItem[] = [];
  for (const src of sources) {
    if (!src.label || seen.has(src.label)) continue;
    seen.add(src.label);
    const sameLabel = sources.filter(s => s.label === src.label);
    const maxBadge = Math.max(...sameLabel.map(s => s.badge));
    items.push({ label: src.label, module: src.module, path: src.path, badge: maxBadge, sources: sameLabel });
  }
  return items;
}

// ── Renderer Resolution ──

type PageProps = { sources: ReportSource[]; reportRoot: string };

function resolvePage(module: string, render: string): Component<PageProps> {
  // Tier 1: 特殊 module+render 组合
  if (module === "event-log" && render === "evtx-view") return EventViewerPage;

  // Tier 2: 通用渲染族
  switch (render) {
    case "json-table":  return JsonTablePage;
    case "json-tree":   return JsonTreePage;
    case "csv-table":   return CsvTablePage;
    case "text-view":   return TextViewPage;
    case "reg-view":    return TextViewPage;
    case "image-view":  return ImageViewPage;
    default:            return GenericJsonViewer;
  }
}
```

**文件：** `GlobalCache.tsx`

```typescript
// 新增状态
const [report, setReport] = createSignal<Report>();
const [reportRoot, setReportRoot] = createSignal<string>();
const [peekData, setPeekData] = createSignal<Report>();
const [peekConfirmed, setPeekConfirmed] = createSignal(false);

// 新管道流程:
createEffect(() => {
  const archivePath = archive();
  const hashText = hash();
  if (!archivePath || !hashText) return;

  // 1. 流式读 report.json（Peek）
  peekReport(archivePath).then(r => setPeekData(r));

  // 2. 用户确认 Peek → 全量解压
  // （确认通过 setPeekConfirmed(true) 触发）

  // 3. 解压 + 读 report + 预加载 CSV
  if (peekConfirmed()) {
    // 解压 ZIP / 使用目录
    // loadReport(reportRoot)
    // 遍历 sources: render=csv-table → loadCsv()
    // setReport(report)
    // 设为 ready
  }
});

// 移除: analyzer, config 信号
```

### 第三大步：Peek UI

**文件：** `src/components/PeekOverlay.tsx`

```
┌─────────────────────────────────────┐
│  📋 发现收集报告                     │
│                                      │
│  配置: base-windows                  │
│  执行时间: 5.4s                      │
│                                      │
│  ✅ 通过: 8   ❌ 失败: 0   ⏭ 跳过: 0 │
│                                      │
│  来源文件:                            │
│  ├── 系统信息 (system/sysinfo.json)  │
│  ├── 进程列表 (system/procList.csv)  │
│  ├── 端口占用 (system/netports.csv)  │
│  └── 事件日志 ×4 (event/*.evtx)     │
│                                      │
│  [加载完整数据]  [取消]              │
└─────────────────────────────────────┘
```

在 `app.tsx` 中：当 `peekData()` 存在且 `!peekConfirmed()` 时显示此覆盖层。

### 第四大步：渲染器组件

每个渲染器接收 `(sources: ReportSource[], reportRoot: string)`：

**CsvTablePage** — 用已有的 `VirtualListPage` + `VirtualTable` 封装：

```typescript
function CsvTablePage({ sources, reportRoot }: PageProps) {
  // sources 是同一 label 下所有 module 的入口
  // 通常只有一个 CSV
  // 通过 readSourceFile → csvParser 或 CsvStore 分页查询
  // 渲染 VirtualListPage（现有组件）
}
```

**JsonTablePage** — JSON 数组 → 表格：

```typescript
function JsonTablePage({ sources, reportRoot }: PageProps) {
  // readSourceFile → JSON.parse
  // 如果是对象数组 → 表格
  // 渲染 VirtualTable
}
```

**TextViewPage** — 文本/日志查看器：

```typescript
function TextViewPage({ sources, reportRoot }: PageProps) {
  // readSourceFile → 纯文本展示
  // 搜索高亮（复用现有逻辑）
}
```

**EventViewerPage** — 保持现有 EVTX 查看器逻辑：

```typescript
function EventViewerPage({ sources, reportRoot }: PageProps) {
  // 从 sources 过滤 module=event-log 的入口
  // 调用 read_evtx_source 导入 SQLite
  // 显示事件列表（复用 EventViewerDetail 等现有组件）
}
```

### 第五大步：Nav 改造

**文件：** `src/components/Nav.tsx`

```typescript
const tabs = createMemo(() => {
  const reportData = report();
  if (!reportData) return [];

  const navItems = buildNavItems(reportData.sources);
  const seen = new Set<string>();

  return [
    { label: "首页", path: "/" },
    ...navItems.map(item => ({
      label: item.label,
      path: `/data?tab=${encodeURIComponent(item.label)}`,
      badge: item.badge,
    })),
    { label: "工具", path: "/tool", isDropdown: true, children: [
      { label: "安全日志", path: "/hrlog" },
      { label: "关于", path: "/about" },
    ]},
  ];
});
```

- 删除 `analyzer()` 相关条件判断（processList、driverList、networkList）
- 删除产品相关标签（终端模块、中心模块）
- badge 逻辑：NavItem.badge 来自同 label sources 的最大 badge 值

### 第六大步：`/data` 路由

**文件：** `src/routes/data.tsx`

```typescript
export default function DataPage() {
  const [searchParams] = useSearchParams();
  const { report, reportRoot } = useGlobalCache();
  const tab = () => searchParams.tab;

  const currentSources = createMemo(() => {
    const r = report();
    const t = tab();
    if (!r || !t) return [];
    return r.sources.filter(s => s.label === t);
  });

  const groupedSources = createMemo(() => {
    // 按 module 分组
    const groups = new Map<string, ReportSource[]>();
    for (const src of currentSources()) {
      const list = groups.get(src.module) ?? [];
      list.push(src);
      groups.set(src.module, list);
    }
    return [...groups.entries()];
  });

  return (
    <main class="route-view">
      <div class="page-shell">
        <For each={groupedSources()}>
          {([module, sources]) => {
            const Page = resolvePage(module, sources[0].render);
            return <Page sources={sources} reportRoot={reportRoot()!} />;
          }}
        </For>
      </div>
    </main>
  );
}
```

### 第七大步：首页 → ReportOverview

**文件：** `routes/index.tsx`

移除所有 Analyzer 相关内容（产品卡片、进程 CSV 预览等），改为：

```typescript
export default function Home() {
  const { report } = useGlobalCache();

  return (
    <main class="route-view">
      <div class="page-shell">
        <Show when={report()} fallback={<EmptyState />}>
          {(r) => (
            <>
              <header>
                <h1>{r().config_name || "信息收集报告"}</h1>
                <p>执行时间: {r().time}（{r().total_seconds}s）</p>
              </header>

              <section class="stats">
                <StatCard label="总计" value={r().summary.total} />
                <StatCard label="通过" value={r().summary.passed} color="success" />
                <StatCard label="失败" value={r().summary.failed} color="error" />
                <StatCard label="跳过" value={r().summary.skipped} color="warning" />
              </section>

              <section class="quick-links">
                <h2>数据页面</h2>
                <For each={buildNavItems(r().sources)}>
                  {(item) => (
                    <A href={`/data?tab=${encodeURIComponent(item.label)}`}>
                      {item.label}
                    </A>
                  )}
                </For>
              </section>

              <details>
                <summary>技术信息</summary>
                <!-- 来源列表、路径等 -->
              </details>
            </>
          )}
        </Show>
      </div>
    </main>
  );
}
```

### 第八大步：删除废弃代码

在以上步骤全部验证通过后，删除：

1. `src/lib/analyzer.ts` — Analyzer 类
2. `src/lib/findpath.ts` — 路径查找
3. `src/dto/config.ts` — Config 类
4. `src-tauri/src/config.rs` — Rust 配置解析
5. `src-tauri/config/default_config.toml` — 默认配置
6. 文件名删除：`sysinfo.tsx` `processlist.tsx` `driverlist.tsx` `netlist.tsx` `eventviewer.tsx` `evtx.tsx` `logs.tsx` `esendpoint.tsx` `escenter.tsx`

## 迁移顺序

```
Step 1: Rust report.rs (+ 注册命令)
    ↓
Step 2: report.ts (TS 类型 + buildNavItems + resolvePage)
    ↓
Step 3: GlobalCache 改造（添加 report + peek 状态）
    ↓
Step 4: PeekOverlay 组件
    ↓
Step 5: Nav 改造（动态 source 标签）
    ↓
Step 6: /data 路由
    ↓
Step 7: 渲染器组件
    ├── CsvTablePage
    ├── JsonTablePage
    ├── TextViewPage
    ├── ImageViewPage
    ├── EventViewerPage (已有，适配接口)
    └── GenericJsonViewer
    ↓
Step 8: 首页改造 (ReportOverview)
    ↓
Step 9: 工具子菜单 (hrlog / tool / about)
    ↓
Step 10: 删除废弃代码
    ↓
Step 11: 测试验证 + 清理
```

## 验证清单

- [x] `peek_report` 对 ZIP 模式和目录模式均正常工作（19 个 Rust 测试覆盖）
- [x] Peek UI 正确显示概览信息（PeekOverlay 组件）
- [x] 点击"加载完整数据"后正确解压 + 预加载（GlobalCache 双管道）
- [x] Nav 从 report.sources 动态生成，标签去重正确（buildNavItems 测试覆盖）
- [x] badge 聚合规则正确（0=无角标, 1=红点, 2=灰色）
- [x] `/data?tab=系统信息` 正确渲染 JsonTablePage
- [x] `/data?tab=进程列表` 正确渲染 CsvTablePage（虚拟滚动）
- [x] `/data?tab=事件日志` 正确渲染 EventViewerPage（多 EVTX 文件合并）
- [x] `/data?tab=驱动列表` 正确渲染 CsvTablePage
- [x] 首页展示 report.json 概览（summary 卡片 + 快捷链接）
- [x] 工具菜单包含 安全日志 / 关于（Nav 共存模式）
- [x] 未知 module+render 组合回退到 GenericJsonViewer（resolvePage 兜底）
- [x] 拖入新归档 → Peek → 加载 → 完整流程可工作
- [x] 测试数据 `F:\test-cli\base_20260623_112145` 被 `peek_report` 单元测试覆盖
- [x] 遗留 analyzer 路由删除（阶段三）

## 注意事项

1. **EVTX 兼容**：`read_evtx_source` 需要复用现有的 `evtx_store::EvtxStore.load_evtx_from_dir()`，
   只是入口从 `loadEvtx(root)` 改为 `read_evtx_source(reportRoot, sourcePath)`。

2. **CsvStore 预加载时机**：在 peek 确认后、report 就绪前，遍历 sources 中 `render=csv-table` 的条目，
   逐个调用 `loadCsv(name, path)`。需要注意缓存 key 与现有用法兼容。

3. **固态路由/data?tab切换**：使用 `useSearchParams` 监听 tab 参数变化，
   切换时重新 filter sources + resolvePage，不需要路由级别 navigate。

4. **工具页面**：`hrlog` 和 `tool` 保持文件路由不变，`Nav` 通过 "工具" 下拉菜单链接到 `/hrlog` 和 `/about`。
   `tool` 页面本身变为工具入口页（展示可用工具列表）。
