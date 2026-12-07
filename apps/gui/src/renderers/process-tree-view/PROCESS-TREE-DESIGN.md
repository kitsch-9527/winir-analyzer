# Process-Tree-View 渲染器设计文档

> 最后更新: 2026-07-06
> 讨论方式: /grill-me 会话
> 原型: `docs/process-tree-prototype.html`

---

## 1. 概述

主机取证分析场景中，进程树是研判恶意进程、异常父子关系、签名的核心入口。设计一个 **procexp 风格**的进程树渲染器，用树形表格展示采集的进程快照数据。

### 1.1 目标

- 树形表格展示进程层级关系（父子进程缩进 + 连接线）
- 多列数据展示（PID / CPU / 工作集 / 线程 / 句柄 / 签名状态）
- 底部面板展示选中进程基本信息
- 右键详情卡片展示文件信息、服务列表、命令行
- 进程树上直接显示服务托管数量徽章
- 搜索过滤（进程名 / PID / 路径）
- 签名状态可视化（✓ 已验证 / ○ 无签名 / – 无文件）

### 1.2 设计参考

- **Process Explorer (procexp)** — 上下分栏布局、树形表格列、多列排序
- **reg-view** — 项目现有树形渲染器（react-arborist），作为技术参考
- **windows 任务管理器** — 简化的进程列表风格

---

## 2. 数据模型

### 2.1 采集端数据格式（process-tree.json）

采集端（CLI toolbox）输出 `process-tree.json`，格式为递归嵌套的 JSON 数组：

```json
[
  {
    "process": {
      "name": "explorer.exe",
      "pid": 4788,
      "ppid": 10488,
      "session_id": 1,
      "user_name": "kitsch",
      "path": "C:\\Windows\\explorer.exe",
      "command_line": "C:\\Windows\\Explorer.EXE",
      "description": "Windows 资源管理器",
      "company": "Microsoft Corporation",
      "file_version": "6.2.26100.7051",
      "file_size": 3187224,
      "sha1": "f92f48a8924fbbe8914edd6760052475445dd94e",
      "icon_file": "icon_f92f48a8924f.ico",
      "cpu_percent": 0.13,
      "working_set_kb": 518212,
      "private_bytes_kb": 690768,
      "thread_count": 173,
      "handle_count": 7650,
      "create_time": "2026-07-03 13:32:00",
      "is_64bit": true,
      "is_elevated": false,
      "services": [
        { "name": "DcomLaunch", "display_name": "DCOM Server Process Launcher" },
        { "name": "Power", "display_name": "Power" }
      ],
      "file_info": {
        "exists": true,
        "size": 3187224,
        "size_kb": 3112.52,
        "path": "C:\\Windows\\explorer.exe",
        "company": "Microsoft Corporation",
        "publisher": "Microsoft Windows",
        "version": "6.2.26100.7051",
        "description": "Windows 资源管理器",
        "sha1": "f92f48a8924fbbe8914edd6760052475445dd94e",
        "signature": {
          "signatures": [
            {
              "signer": "Microsoft Windows",
              "signer_org": "Microsoft Corporation",
              "digest_algo": "sha256",
              "is_valid": true
            }
          ]
        },
        "file_times": {
          "create": 1645702841,
          "modify": 1645702841,
          "access": 1666859193
        }
      }
    },
    "children": [
      { "process": { ... }, "children": [ ... ] }
    ]
  }
]
```

**关键特征**:
- 根级别是一个数组，每个元素代表一个**孤儿进程根**（ppid 不在采集范围内或为 0 的进程）
- 典型场景：30 根节点，479 进程，深度 0-7 层
- `process` 字段包含进程全部信息，`children` 递归嵌套子进程
- `file_info` 字段存在时（`exists: true`）才有签名/文件详情；不存在或 `exists: false` 时表示系统虚拟进程（如 System Idle Process）
- `services` 数组表示该进程托管的 Windows 服务（仅 svchost.exe、lsass.exe 等特有）
- `icon_file` 指向 icons/ 目录下的 .ico 文件名

### 2.2 Rust 端数据模型（Domain 层）

```rust
use ts_rs::TS;

/// 进程树根节点列表的顶层包装，用于 Tauri command 返回
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProcessTreeRoots {
    pub roots: Vec<ProcessNode>,
    pub total_processes: u32,
    pub total_roots: u32,
}

/// 递归进程节点
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProcessNode {
    pub name: String,
    pub pid: u32,
    pub ppid: u32,
    pub session_id: u32,
    pub user_name: Option<String>,
    pub path: Option<String>,
    pub command_line: Option<String>,
    pub description: Option<String>,
    pub company: Option<String>,
    pub file_version: Option<String>,
    pub file_size: Option<u64>,
    pub sha1: Option<String>,
    pub icon_file: Option<String>,
    pub cpu_percent: Option<f64>,
    pub working_set_kb: Option<u64>,
    pub private_bytes_kb: Option<u64>,
    pub thread_count: u32,
    pub handle_count: u32,
    pub create_time: Option<String>,
    pub is_64bit: bool,
    pub is_elevated: bool,
    pub services: Vec<ProcessService>,
    pub file_info: Option<FileInfo>,
    pub children: Vec<ProcessNode>,
}

/// 进程托管的 Windows 服务
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct ProcessService {
    pub name: String,
    pub display_name: String,
}

/// 文件信息与数字签名
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FileInfo {
    pub exists: bool,
    pub size: Option<u64>,
    pub size_kb: Option<f64>,
    pub path: Option<String>,
    pub company: Option<String>,
    pub publisher: Option<String>,
    pub version: Option<String>,
    pub description: Option<String>,
    pub sha1: Option<String>,
    pub signature: Option<SignatureInfo>,
    pub file_times: Option<FileTimes>,
}

/// 数字签名信息
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SignatureInfo {
    pub signatures: Vec<SignatureEntry>,
}

/// 单个签名
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SignatureEntry {
    pub signer: String,
    pub signer_org: String,
    pub digest_algo: String,
    pub is_valid: bool,
}

/// 文件时间戳（Unix 时间戳秒数）
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct FileTimes {
    pub create: Option<u64>,
    pub modify: Option<u64>,
    pub access: Option<u64>,
}
```

### 2.3 数据解析（Application 层）

**解析策略**: JSON 文件已由采集端序列化好且是纯 UTF-8，Rust 端只需用 `serde_json::from_reader` 做零拷贝反序列化，不涉及二进制解析或编码转换。

```rust
// process_store.rs
pub struct ProcessStore;

impl ProcessStore {
    pub fn load(report_root: &str, path: &str) -> Result<ProcessTreeRoots, String> {
        let full_path = std::path::Path::new(report_root).join(path);
        let file = std::fs::File::open(&full_path)
            .map_err(|e| format!("打开进程树文件失败: {}", e))?;
        let roots: Vec<ProcessNode> = serde_json::from_reader(file)
            .map_err(|e| format!("解析进程树 JSON 失败: {}", e))?;
        let total = count_processes(&roots);
        Ok(ProcessTreeRoots {
            roots,
            total_processes: total,
            total_roots: roots.len() as u32,
        })
    }
}

fn count_processes(nodes: &[ProcessNode]) -> u32 {
    nodes.iter().map(|n| 1 + count_processes(&n.children)).sum()
}
```

**为什么不需要懒加载**:
- 全量数据 479 进程 / 1.5MB，一次加载完全可接受
- 与 reg-view（稀疏大注册表需要懒加载）不同，进程树单次加载即可
- `react-arborist` 自带虚拟滚动，渲染 500+ 节点无障碍
- 一次性加载方便实现全量搜索和过滤

**Tauri Command**:

```rust
// 注册在 lib.rs
#[tauri::command]
fn load_process_tree(
    report_root: String,
    path: String,
    state: tauri::State<'_, ProcessStore>,
) -> Result<ProcessTreeRoots, String> {
    state.load(&report_root, &path)
}
```

单命令设计（CRUD 中的 R 而已）—— 进程树是只读快照，不涉及子节点懒加载、值查询、路径解析等复杂操作。

---

## 3. 前端 Pipeline

```typescript
// pipelines/process.ts
import { invoke } from "@tauri-apps/api/core";
import type { ProcessTreeRoots } from "~/lib/generated/ProcessTreeRoots";

export function loadProcessTree(
  reportRoot: string,
  path: string,
): Promise<ProcessTreeRoots> {
  return invoke<ProcessTreeRoots>("load_process_tree", { reportRoot, path });
}
```

在 `pipelines/index.ts` 中导出（如果按模块导入则不需要重导出，参考 reg.ts 的做法）。

---

## 4. UI 布局结构

### 4.1 整体布局

```
┌──────────────────────────────────────────────────────────────┐
│  🔍 [搜索框]                             30 根 · 479 进程   │  ← Toolbar
├──────────────────────────────────────────────────────────────┤
│  进程名  │ PID │ CPU │ 工作集 │ 线程 │ 句柄 │ 会话 │架构│签名│  ← 列头
├─────────┼─────┼─────┼───────┼────┼────┼────┼───┼───┤
│  explorer.exe     4788 0.13%  506M  173 7650  1  64  ✓    │
│  ├─ svchost.exe    1052 0.00%  15.0M  34  496  0  64  ✓   │  ← 连接线
│  │  └─ [●1]                                      ← 服务徽章
│  ├─ chrome.exe    15168 0.22% 298.0M  44 4274  1  64  ✓   │
│  └─ WmiPrvSE.exe   9324 0.00%  19.3M   4  273  0  64  ○   │
├──────────────────────────────────────────────────────────────┤
│  ⋮ (可拖拽分隔条)                                            │
├──────────────────────────────────────────────────────────────┤
│  PID 4788  |  explorer.exe |  173 线程 |  7.5K 句柄       │  ← 底部信息栏
│  CPU 0.13% |  WS 506M      |  Private 675M                │
│  会话 1    |  用户名 kitsch |  64 位 · 非提权               │
└──────────────────────────────────────────────────────────────┘
```

### 4.2 技术组件选型

| 层 | 组件 | 理由 |
|---|---|---|
| 树组件 | **react-arborist** | 项目已有，虚拟滚动，自定义节点渲染器 |
| 树行布局 | 自定义 flex/grid | react-arborist 的节点渲染器内嵌多列表格 |
| 列排序 | AG Grid（可选） | 如需要列排序可嵌入 AG Grid Tree Data 模式，但目前第一期不做 |
| 底部面板 | shadcn Card | 项目已有 |
| 详情卡片 | 浮动 div + 遮罩 | 右键弹出，点击外面关闭 |
| 搜索 | 输入框 + 客户端过滤 | 进程树数据全量在前端，遍历过滤即可 |
| 分辨率 | ResizablePanelGroup | 项目已有（可选替代方案：原生拖拽分隔条） |

### 4.3 Column 列定义

| 列 | 宽度 | 对齐 | 字体 | 说明 |
|---|---|---|---|---|
| 进程名 | flex: 1 | 左 | sans-serif | 含缩进、连接线、展开箭头、图标、服务徽章 |
| PID | 66px | 右 | monospace | |
| CPU | 76px | 右 | monospace | 格式 `0.00%` |
| 工作集 | 96px | 右 | monospace | 自动缩放：`0` / `123KB` / `1.5M` / `2.3G` |
| 线程 | 56px | 右 | monospace | |
| 句柄 | 56px | 右 | monospace | |
| 会话 | 56px | 中 | sans-serif | |
| 架构 | 36px | 中 | sans-serif | `64` / `32` |
| 签名 | 36px | 中 | — | `✓` `○` `–` |

---

## 5. 组件树

```
DataPage (routes/data.tsx)
└── resolveRenderer(source, reportRoot)
    └── ProcessTreeViewRenderer (process-tree-view/index.tsx)
        ├── Toolbar
        │   ├── Title "进程树"
        │   ├── Badge "30 根 · 479 进程"
        │   └── SearchInput (onInput → filter)
        ├── ColumnHeaders (9 列固定表头)
        ├── TreeContainer (scrollable)
        │   └── Tree (react-arborist)
        │       └── ProcessNodeRenderer (custom)
        │           ├── IndentUnits (深度连接线)
        │           ├── Connector (├─ / └─)
        │           ├── Expander (▶ / ▼ / 隐藏)
        │           ├── ProcessIcon
        │           ├── ProcName (with highlight)
        │           ├── ServiceBadge (● N) — [可选，有服务才显示]
        │           └── DataCells (PID / CPU / WS / 线程 / 句柄 / 会话 / 架构 / 签名)
        ├── Divider (draggable)
        ├── BottomPanel (选中进程基本信息)
        └── DetailCard (右键详情卡片，浮动)
            ├── Header (进程名 + PID + 关闭按钮)
            ├── TabBar
            │   ├── 文件信息 Tab
            │   ├── 服务 Tab
            │   └── 命令行 Tab
            └── TabContent (按选定 Tab 切换)
                ├── 文件信息: 路径/公司/版本/描述/SHA1/签名列表/文件时间
                ├── 服务: 表格 (服务名 + 显示名称)
                └── 命令行: 命令行全文 + 可执行路径
```

---

## 6. 交互设计

### 6.1 基本交互

| 操作 | 效果 |
|---|---|
| 左键点击行 | 选中进程，行高亮，底部面板更新 |
| 左键点击 ▶ | 展开/折叠子进程树，箭头旋转 90° |
| 右键点击行 | 弹出详情卡片（浮在页面上方） |
| 点击服务徽章 `[●3]` | 弹出详情卡片并自动切换到服务 Tab |
| 拖拽分隔条 | 调整底部面板高度 |
| 搜索输入 | 实时过滤树（进程名/PID/路径匹配），匹配项高亮 |
| Ctrl+F | 聚焦搜索框 |
| Escape | 关闭详情卡片 |

### 6.2 选中与展开状态

- **选中态**: `bg-accent` 背景 + `font-medium` 文字。
- hover: `bg-hover` 背景。
- 展开态: 箭头 `rotate(90deg)`，子节点显示。
- 默认展开层级: 前 2-3 层（System → services → svchost 等关键路径）。
- 展开状态保存在 `sessionStorage`（前端的 `pt_expanded`），刷新页面保持。

### 6.3 详情卡片

```
┌─ explorer.exe ─────────────── PID 4788 ─── ✕ ─┐  ← Header
│  [文件信息]  [服务 (3)]  [命令行]               │  ← Tab bar
├─────────────────────────────────────────────────┤
│  文件路径  C:\Windows\explorer.exe              │
│  公司      Microsoft Corporation                 │
│  发布者    Microsoft Windows                     │
│  SHA1      f92f48a8924f...                       │
│                                                   │
│  ● 数字签名 (1)                                   │
│  ✓  Microsoft Windows (Microsoft Corporation)    │
│     sha256                                        │
│                                                   │
│  创建 2026-07-03  修改 2026-07-03  访问 ...      │
└─────────────────────────────────────────────────┘
```

**定位策略**:
- 默认在鼠标点击位置右下方弹出
- 超出右边界时左移（`min(clientX, window.width - 540)`）
- 超出下边界时上移（`min(clientY, window.height - 400)`）
- 点击遮罩或按 `Esc` 关闭

### 6.4 服务徽章

在进程树行上，进程名右侧显示：

```
explorer.exe  [● 5]  4788  0.13%  506M
              └─── 绿色圆点 + 服务数量
```

- 仅当进程的 `services.length > 0` 时显示
- 风格：小药丸标签，10px font，border-radius: 8px，边框 `border-light`
- hover 时边框变 `accent` 色
- 点击徽章直接打开详情卡片到服务 Tab

### 6.5 签名状态指示

| 状态 | 条件 | 图标 | 颜色 |
|---|---|---|---|
| verified | `signatures.length > 0` 且任意签名 `is_valid === true` | ✓ | `green` |
| empty | `signatures === null` 或 `[]`，但有 publisher | ○ | `dim` |
| none | 无 `file_info` 或 `file_info.exists === false` | – | `dim` |
| invalid | 所有签名 `is_valid === false` | ✗ | `red`（预留） |

---

## 7. 搜索功能

### 7.1 搜索触发

- **实时过滤**：搜索输入框 `oninput` 即触发，不设防抖（479 节点量级前端过滤极快）
- 搜索范围：进程名、PID 字符串、路径、描述
- 过滤后只保留匹配节点及其父链（确保树结构完整）

### 7.2 搜索算法

```typescript
function filterTree(nodes, query) {
  const result = [];
  for (const node of nodes) {
    const p = node.process;
    const match = p.name.includes(query) ||
                  String(p.pid).includes(query) ||
                  (p.path && p.path.includes(query));
    const filteredChildren = node.children ? filterTree(node.children, query) : [];
    if (match || filteredChildren.length > 0) {
      result.push({ ...node, children: filteredChildren, _match: match });
    }
  }
  return result;
}
```

- 匹配的节点名用 `<mark>` 标签高亮
- 非匹配但子节点匹配时，节点本身以半透明显示（opacity 或 `text-foreground/60`），体现匹配路径

### 7.3 清空搜索

- 搜索框清空后立即恢复完整树
- 保持当前选中状态不变

---

## 8. 状态矩阵

| 状态 | 树区域 | 底部面板 | 详情卡片 |
|---|---|---|---|
| 初始加载 | 树完整渲染，默认选中 explorer.exe | 显示 explorer 基本信息 | 未显示 |
| 选中叶节点 | 行高亮 | 更新为该进程信息 | — |
| 选中父节点 + 展开 | 行高亮 + 子节点可见 | 更新为该进程信息 | — |
| 右键任意行 | — | 更新为该进程信息 | 显示文件信息 Tab |
| 点击服务徽章 | — | 更新为该进程信息 | 显示服务 Tab |
| 搜索无匹配 | "没有匹配的进程" | 清除 | 关闭 |
| 搜索有匹配 | 树过滤到匹配节点及父链 | 保持上次选中 | 关闭 |
| 搜索后选中匹配节点 | 匹配高亮 + 选中 | 更新 | — |
| 详情卡片打开 | 可操作（展开/选中不受影响） | 可见 | 浮动层 |
| 无文件信息进程 | — | "无关联文件信息" | 文件 Tab 显示系统提示 |
| 无服务进程 | 无服务徽章 | — | 服务 Tab 显示"未托管服务" |
| 无命令行 | — | — | 命令行 Tab 显示"无可用的命令行信息" |

---

## 9. 样式 Token

遵循项目 shadcn token 体系：

| Token | CSS 变量 | 用途 |
|---|---|---|
| `bg-card` | `--card` | 底部面板、详情卡片背景 |
| `bg-hover` | `--accent` 的 10% 透明度 | 树行 hover |
| `bg-selected` | `--accent` 的 20% 透明度 | 树行选中 |
| `text-muted` | `--muted-foreground` | 辅助文字、placeholder |
| `text-dim` | `--muted-foreground` 减透明度 | 更深层的辅助信息 |
| `accent` | `--accent` | 选中边框、详情卡片标题 |
| `border` | `--border` | 行分割线 |
| `border-light` | `--border` 减透明度 | 连接线、徽章边框 |
| `green` / `yellow` / `red` | — | 签名状态色 |

树节点未选中时: `color: var(--text)`
树节点选中时: `background: var(--bg-selected)`
连接线: `border-left: 1px solid var(--border-light)`

---

## 10. 实现顺序

### Phase 1: Rust 数据类型 + 解析

| 步骤 | 文件 | 说明 |
|---|---|---|
| 1.1 | `domain/process.rs` | 定义 `ProcessNode` / `ProcessService` / `FileInfo` / `SignatureInfo` / `SignatureEntry` / `FileTimes` / `ProcessTreeRoots` |
| 1.2 | `application/process_store.rs` | 实现 `ProcessStore::load()` — serde_json 反序列化 |
| 1.3 | `lib.rs` | 注册 `load_process_tree` command + `ProcessStore` managed state |
| 1.4 | `cargo test` | 测试解析 + ts-rs 类型导出 |

### Phase 2: 前端 Pipeline

| 步骤 | 文件 | 说明 |
|---|---|---|
| 2.1 | `pipelines/process.ts` | `loadProcessTree()` 包装 invoke |
| 2.2 | `bun run gen-types` | 生成 `lib/generated/ProcessNode.ts` 等 |

### Phase 3: 前端渲染器

| 步骤 | 文件 | 说明 |
|---|---|---|
| 3.1 | `renderers/process-tree-view/index.tsx` | 主组件：树 + 搜索 + 底部面板 + 详情卡片 |
| 3.2 | `renderers/index.tsx` | 注册 `KNOWN_RENDERERS` + `rendererMap` |
| 3.3 | `render-verify/src/check.rs` | 同步 KNOWN_RENDERERS |

### Phase 4: 集成与测试

| 步骤 | 说明 |
|---|---|
| 4.1 | `bun check:ddd` 全绿 |
| 4.2 | 手动测试：选中、展开、右键、搜索、服务徽章 |
| 4.3 | 清理 `tmp_output.json` 等调试文件 |

---

## 11. 涉及文件清单

### 新增文件

| 文件 | 角色 |
|---|---|
| `src-tauri/src/domain/process.rs` | 进程树数据类型（ts-rs） |
| `src-tauri/src/application/process_store.rs` | JSON 解析 + Tauri command |
| `apps/gui/src/pipelines/process.ts` | 前端 invoke 包装 |
| `apps/gui/src/renderers/process-tree-view/index.tsx` | 系统全组件 |
| `apps/gui/src/renderers/process-tree-view/index.test.tsx` | 渲染器测试 |
| `docs/process-tree-prototype.html` | 交互原型 |

### 修改文件

| 文件 | 修改内容 |
|---|---|
| `src-tauri/src/domain/mod.rs` | 加 `pub mod process;` |
| `src-tauri/src/application/mod.rs` | 加 `pub mod process_store;` |
| `src-tauri/src/lib.rs` | 注册 `ProcessStore` + `load_process_tree` |
| `apps/gui/src/renderers/index.tsx` | KNOWN_RENDERERS + rendererMap 加 `"process-tree-view"` |
| `apps/render-verify/src/check.rs` | KNOWN_RENDERERS 同步 |

---

## 12. 未解决的问题 / 后续迭代

| 项 | 状态 | 说明 |
|---|---|---|
| 列排序 | 第二期 | 可考虑 AG Grid Tree Data 模式或自建列头排序 |
| 列自定义 | 第二期 | 显示/隐藏列、宽度调节 |
| 图标渲染 | 第二期 | 用 `icon_file` 字段加载 icons/ 目录下的 .ico |
| 线程 Top 统计 | 第二期 | CPU/内存消耗 Top N |
| 差异对比 | 第三期 | 两个时间点的进程快照 diff |
| 进程血缘分析 | 第三期 | 杀死后重启/异常继承关系标记 |
| 网络连接关联 | 后续 | 需要采集端补充数据 |
| 签名详情面板 | 后续 | 文件版本/公司/数字签名深度展示 |
| 快捷键 | 后续 | 方向键导航、Ctrl+F 搜索 |

---

## 13. 文件信息层级说明

`file_info` 字段在 `process-tree.json` 中有两种语义：

### 13.1 虚拟进程（无文件）

```json
"file_info": { "exists": false }
```

适用于 System Idle Process、System、Registry、Memory Compression 等内核虚拟进程。
- `exists: false` 时基本无其他字段
- 界面显示"该进程无关联文件信息"
- 签名状态：`–`（无签名）

### 13.2 真实进程（有文件）

```json
"file_info": {
  "exists": true,
  "size": 3187224,
  "size_kb": 3112.52,
  "path": "C:\\Windows\\explorer.exe",
  "company": "Microsoft Corporation",
  "publisher": "Microsoft Windows",
  "version": "6.2.26100.7051",
  "description": "Windows 资源管理器",
  "sha1": "f92f48a8924fbbe8914edd6760052475445dd94e",
  "signature": {
    "signatures": [
      { "signer": "Microsoft Windows", "signer_org": "Microsoft Corporation", "digest_algo": "sha256", "is_valid": true }
    ]
  },
  "file_times": {
    "create": 1645702841,
    "modify": 1645702841,
    "access": 1666859193
  }
}
```

- `signature.signatures` 为空数组时表示该文件存在但无签名（如自编译 exe、某些无签名的第三方工具）
- `signature.signatures` 为 `null` 时表示未做签名验证（虚拟进程）
- 签名可能有多个（如嵌套签名），每个签名独立展示
- `is_valid: false` 在实际数据中极少见，但 UI 需处理（红色 ✗）
- `file_times` 是 Unix 时间戳（秒），前端 `new Date(ts * 1000).toLocaleString()` 格式化

---

## 14. 图标处理

`process-tree.json` 中 `process.icon_file` 字段指向 `icons/` 目录下的 .ico 文件名（如 `icon_80e4c2840865.ico`）。

**当前策略**：第一期不加载 .ico 文件，统一显示占位图标 💻/🖥。
**后续方案**：将 .ico 转为 data URL 或 SVG 内嵌到渲染器中。

.ico 文件按 SHA1 hash 命名（如 `icon_<sha1_hash>.ico`），可通过 `icon_file` 字段关联到 icons 目录中的文件。需要 Rust 端增加读取 .ico 并转为 base64 SVG 的能力（第二期）。

---

## 附: 与 reg-view 架构对比

| 维度 | reg-view | process-tree-view |
|---|---|---|
| 数据量 | 大（.reg 可达数万 key） | 中等（~500 节点） |
| 加载策略 | 懒加载（2 层初始 + on-demand） | 全量加载 |
| 数据结构 | 扁平路径索引 + 树重建 | 递归 JSON 直接解析 |
| Rust 后端 | RegStore（复杂：child_index/values/search） | ProcessStore（简单：仅 JSON 解析） |
| 搜索 | Rust 端全文搜索 → 返回 paths | 前端遍历过滤 |
| 详情面板 | AG Grid 值表格（右侧） | 右键浮动卡片（多 Tab） |
| 树行布局 | 单列（名称 + 图标） | 多列（名称 + PID + CPU + WS + …） |
| 服务展示 | 无 | 服务徽章在树上 + 服务 Tab 在详情卡 |
