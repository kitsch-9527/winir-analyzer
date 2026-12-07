# 菜单渲染逻辑

## 概述

采集报告（`report.json`）的 source 列表会在 GUI 中渲染为顶部 Tab 导航栏，CLI 验证工具 `render-verify` 复制了这一渲染逻辑以进行验证。

---

## 数据结构

```rust
struct ReportSource {
    path: String,     // 数据文件路径（相对 report root）
    module: String,   // 模块名（Tab 分组依据之一）
    label: String,    // 显示名称（Tab 按钮文字）
    render: String,   // 渲染器类型
    badge: u8,        // 角标（0=正常, 1=有错误）
    duration: f64,    // 采集耗时
    summary: Option<String>,
    error: Option<String>,
}
```

---

## GUI 渲染步骤

### Step 1: `buildNavItems` — 过滤空 label

```typescript
function buildNavItems(sources: ReportSource[]): NavItem[] {
    const items = [];
    for (const src of sources) {
        if (!src.label) continue;  // ← 跳过 label 为空的 source
        items.push({
            label: src.label,
            module: src.module,
            path: src.path,
            badge: src.badge,
            sources: [src],
        });
    }
    return items;
}
```

**关键行为**: 任何 `label === ""` 的 source 在 GUI 中**不可见**，不产生 Tab 按钮。

### Step 2: `groupTabs` — 分组

```typescript
function groupTabs(items: NavItem[]): GroupedTab[] {
    const map = new Map();
    for (const item of items) {
        const key = `${item.module}::${item.label}`;  // ← 按 module + label 联合分组
        // 同 key 的归为一组
    }
    return Array.from(map.values());
}
```

**分组键**: `module::label`。只有 module 和 label 都相同的 source 才归入同一组。

### Step 3: 渲染 Tab 栏

- **单条组**（组内 1 个 source）→ 平 Tab：`[label]`
- **多条组**（组内 ≥2 个 source）→ 下拉 Tab：`[label (count)]`
  - 点击展开组内列表，每项显示 `extractFileName(path)`（仅文件名，不含目录）
- **Badge 角标**: 组内 badge 求和，`> 0` 时在 Tab 按钮右侧显示红色圆形数字

### 辅助函数: `extractFileName`

```typescript
function extractFileName(path: string): string {
    const parts = path.replace(/\\/g, "/").split("/");
    return parts[parts.length - 1] || parts[parts.length - 2] || path;
}
```

取路径最后一段（文件名）。如果路径为空，返回 `"(无文件)"`。

---

## CLI 渲染 (`render-verify`)

`render-verify` 的菜单树渲染位于 `apps/render-verify/src/main.rs`，分为两段：

### 段 A: GUI 可见 source (精确复制 GUI TabBar)

有非空 label 的 source → `buildNavItems` → `groupTabs` → 渲染。与 GUI 行为完全一致。

### 段 B: 仅 CLI source (无 label, 有数据文件)

空 label、但有实际数据文件的 source（如 `.reg`、`.json`、`.log`）。GUI 完全跳过，CLI 按文件扩展名自动归类，每项末尾显示原始 `label`、`module`、`render`、`summary` 字段：

```
  Tab 栏 (仅 CLI — 无 label, GUI 不可见):
  JSON 数据(2)   文本文件   注册表 (.reg)(7)   SQLite 数据库(2)   未分类   日志文件(4)

  ── 注册表 (.reg) ──── badge: 0 ── 7 个 source (仅 CLI)
    ├─ Wow6432Node_Updates.reg   [label:(空) module:(空) render:(空) summary:exported HKLM\…]
    ├─ NETFramework_NDP.reg      [label:(空) module:(空) render:(空) summary:exported HKLM\…]
    ├─ InternetExplorer.reg      [label:(空) module:(空) render:(空) summary:exported HKLM\…]
    ├─ ComponentBasedServicing.reg [label:(空) module:(空) render:(空) summary:exported HKLM\…]
    ├─ Services.reg              [label:(空) module:(空) render:(空) summary:exported HKLM\…]
    ├─ SideBySide.reg            [label:(空) module:(空) render:(空) summary:exported HKLM\…]
    └─ Uninstall.reg             [label:(空) module:(空) render:(空) summary:exported HKLM\…]

  ── SQLite 数据库 ──── badge: 0 ── 2 个 source (仅 CLI)
    ├─ config.db   [label:(空) module:(空) render:(空) summary:ok (1 files)]
    └─ log.db      [label:(空) module:(空) render:(空) summary:ok (3 files)]

  (17/33 个 source 因 label 为空, GUI 不渲染)
```

**过滤规则**: 无 label + 无路径（`path:""`）的 source（如注册表查询结果）直接排除，不进入菜单树。这些 source 的信息仅在逐源验证表的 NotChecked 行中体现。

### 差异说明

| 方面 | GUI | CLI |
|---|---|---|
| 输出形式 | 交互式 Tab 按钮 + 下拉菜单 | 终端文本树 |
| 表头 | Tab 栏（可点击） | Tab 栏预览 + 展开树 |
| 分组头 | 无（靠 Tab 位置识别） | `module · label` 文字标识 |
| 下拉列表 | 点击展开 | 直接展开显示 |
| 空 label source | 完全跳过 | 按扩展名归类显示 |
| 空路径 source | 完全跳过 | 直接排除（不在菜单树出现） |
| 原始字段 | 仅显示 label | 仅 CLI 段显示完整 `[label: module: render: summary:]` |

### `classify_file_format` — 扩展名分类函数

CLI 对空 label source 的格式分类逻辑（仅当 `path` 非空时调用）：

```
.reg     → "注册表 (.reg)"
.evtx    → "事件日志 (.evtx)"
.json    → "JSON 数据"
.csv     → "CSV 表格"
.txt     → "文本文件"
.db      → "SQLite 数据库"
.log     → "日志文件"
_tree.txt → "目录树"
其他      → 提取扩展名如 ".xxx 文件" 或 "未分类"
```

---

## 验证检查项

CLI 的 6 项菜单验证对应此渲染逻辑：

| # | 检查项 | 验证内容 |
|---|---|---|
| 1 | Tab 分组 | 按 module 分组统计，每组至少 1 个 source |
| 2 | Label 非空 | 标记 label 为空的 source（GUI 不可见） |
| 3 | Badge 一致性 | badge=1 ↔ error 字段存在 |
| 4 | Render 映射 | render 值在已知渲染器集合中 |
| 5 | 默认选中 | 至少 1 个 source 可被选中为首项 |
| 6 | 菜单顺序 | 非空 module 分组在数组中连续不交叉 |

---

## 代码位置

- **GUI 渲染**: `apps/gui/src/components/tab-bar/index.tsx`
- **NavItem 构建**: `apps/gui/src/lib/report.ts`
- **CLI 验证**: `apps/render-verify/src/main.rs` (`render_menu_tree` 函数)
- **菜单检查逻辑**: `apps/render-verify/src/check.rs`

---

## 渲染格式清单

`render` 字段决定每个 source 使用哪种渲染器。以下列出当前已实现和规划中的渲染格式。

### 已实现

| render 值 | 名称 | 文件类型 | 验证深度 | 前端组件 | CLI 检查 |
|---|---|---|---|---|---|
| `evtx-view` | 事件日志 | .evtx | 深 | `apps/gui/src/renderers/evtx-view/` | 解析前 100 条记录 |
| `csv-table` | CSV 表格 | .csv | 深 | `apps/gui/src/renderers/csv-table/` | 解析表头 + 全部行 |
| `json-table` | JSON 表格 | .json | 深 | `apps/gui/src/renderers/json-table/` | 解析 JSON + 展平 |
| `text-view` | 文本查看器 | .txt .log 等 | 浅 | `apps/gui/src/renderers/text-view/` | UTF-8/非 UTF-8 检测 |
| `hrlog-view` | 火绒日志 | .db (SQLite) | 浅 | `apps/gui/src/renderers/hrlog-view/` | SQLite 文件头校验 |

### 已知数据格式（当前 render 留空）

以下格式在采集数据中频繁出现，但当前 `render` 字段为空，GUI 不渲染，CLI 不做数据验证：

| 格式 | 文件示例 | 说明 |
|---|---|---|
| .reg (Registry) | `Registry/*.reg` | Windows 注册表导出文件，UTF-16LE 编码 |
| 目录树文本 | `Component/*_tree.txt` | 文件系统目录树（filesystem.tree 采集器输出） |
| JSON 数组（无 module） | `qfe.json`, `Services/sc_status.json` | 采集器直接输出，未分配 module/render |
| 纯文本（WMI/命令输出） | `systeminfo.txt` | 命令输出原始文本 |

### 规划中（待实现）

| 规划 render 值 | 名称 | 目标文件 | 设计要点 |
|---|---|---|---|
| `reg-view` | 注册表浏览器 | .reg | 解析 UTF-16LE .reg 文件，树形显示注册表键值；支持注册表路径导航 |
| `log-view` | 日志查看器 | .log | 行号、时间戳高亮、过滤、折叠相同行 |
| `file-tree` | 文件树浏览器 | _tree.txt | 解析缩进树文本，可折叠展开 |
| `json-view` | JSON 浏览器 | .json (大型) | 大型 JSON 文件的树形浏览，区别于 json-table 的表格展平 |
| `hex-view` | 十六进制查看器 | 任意二进制 | 偏移量 + 十六进制 + ASCII |
| `markdown-view` | Markdown 渲染 | .md | 渲染为 HTML |
| `image-view` | 图片查看器 | .png .jpg .bmp | 简单图片预览 |

### 映射表位置

- **前端 rendererMap**: `apps/gui/src/renderers/index.tsx`
  - 新增渲染器需在此注册 `render` → React 组件映射
- **CLI 已知渲染器**: `apps/render-verify/src/check.rs` 常量 `KNOWN_RENDERERS`
  - 新增渲染器需加入此列表，否则会被标记为"未知 render 类型"
- **CLI 数据检查**: `apps/render-verify/src/check.rs` 函数 `check_render_data`
  - 新增深验渲染器需添加 `match` 分支，浅验用 `_ => DataStatus::NotChecked` 兜底
