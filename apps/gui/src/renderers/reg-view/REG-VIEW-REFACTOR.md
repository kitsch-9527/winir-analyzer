# Reg-View 渲染器重构设计文档

> 最后更新: 2026-07-01
> 讨论方式: /grill-me 会话

---

## 1. 概述

对 reg-view 渲染器进行 shadcn 风格改造，修复交互 Bug，完善搜索功能。

### 1.1 目标

- 左侧树 + 右侧值面板整体迁移到 shadcn 组件体系
- 修复"点击已展开节点无法折叠"的问题
- 修复键盘方向键无法导航的问题
- 实现搜索按钮触发的全量搜索（key + value）
- 不替换核心树组件（保留 react-arborist）

### 1.2 涉及文件

| 文件 | 角色 |
|---|---|
| `renderers/reg-view/index.tsx` | 主组件：树 + 搜索 + 布局 |
| `renderers/reg-view/reg-value-panel.tsx` | 值面板组件 |
| `renderers/reg-view/index.test.tsx` | 测试（需同步更新） |
| `pipelines/reg.ts` | 管道层（不动，但搜索命令需确认） |
| `components/ui/` | 引用现有 shadcn 组件 |

---

## 2. 布局结构

```
┌──────────────────────────────────────────────────┐
│  [ 🔍 Input + 搜索 button ]                       │  ← shadcn Input + button (内嵌布局)
├────────────────────────┬─────────────────────────┤
│  Card (树)             │  Card (值面板)           │
│  ┌──────────────────┐  │  ┌───────────────────┐  │
│  │ Tree (arborist)  │  │  │ Table            │  │
│  │ + Skeleton(加载)  │  │  │ Name│Type│Value  │  │
│  │ + Empty(无数据)   │  │  │ ...│....│.....  │  │
│  └──────────────────┘  │  └───────────────────┘  │
└────────────────────────┴─────────────────────────┘
```

### 2.1 CSS 布局

```css
/* 外层容器 */
.reg-view-container {
  display: flex;
  flex-direction: column;
  height: 100%;
}

/* 搜索栏区域 */
.reg-search-bar {
  /* shadcn Input with inline button */
}

/* 主内容区：左右分栏 */
.reg-content {
  display: flex;
  flex: 1;
  overflow: hidden;
}

/* 左栏：树 Card */
.reg-tree-panel {
  width: 50%;
  border-right: 1px solid; /* border-border */
}

/* 右栏：值 Card */
.reg-value-panel {
  width: 50%;
  overflow: auto;
}
```

---

## 3. 组件树

```
RegViewRenderer
├── SearchBar (shadcn Input + Search icon + 搜索 Button)
├── Card (左: 树面板)
│   ├── CardContent
│   │   ├── [loading] → Skeleton × 3
│   │   ├── [empty]   → "No data"
│   │   ├── [error]   → Error状态面板
│   │   └── [data]    → Tree (react-arborist)
│   │                    └── RegNodeRenderer
│   └── CardHeader (可选: title)
├── Card (右: 值面板)
│   ├── [no selection]   → "Select a key to view its values"
│   ├── [loading values] → "Loading values..."
│   ├── [empty values]   → "No values for this key"
│   └── [values loaded]  → Table (shadcn Table)
│                          ├── Name (mono font)
│                          ├── Type (REG_SZ/DWORD/QWORD/BINARY...)
│                          └── Value (type-dependent display)
└── [error overlay] → Source metadata table (保持现有结构)
```

---

## 4. 样式细节

### 4.1 shadcn Token 映射

| Token | CSS 变量 | 用途 |
|---|---|---|
| `bg-card` | `--card` | 左右面板背景 |
| `text-card-foreground` | `--card-foreground` | 面板文字 |
| `bg-accent` | `--accent` | 树节点选中态背景 |
| `text-accent-foreground` | `--accent-foreground` | 树节点选中态文字 |
| `bg-muted` | `--muted` | 树节点 hover 态 |
| `text-muted-foreground` | `--muted-foreground` | 辅助文字（placeholder、empty 提示） |
| `border-border` | `--border` | 分隔线 |
| `ring-ring` | `--ring` | 焦点环 |

### 4.2 树节点渲染

```tsx
// 字号: text-sm (13px)
// 行高: 28px (同步现有 rowHeight)
// 缩进: 16px (同步现有 indent)

// 状态类:
// - 未选中: "text-foreground hover:bg-muted"
// - 选中:   "bg-accent text-accent-foreground font-medium"
// - 焦点:   "focus-visible:ring-2 focus-visible:ring-ring"

// 图标: 全部用 lucide-react, 遵循 shadcn sidebar 图标规范
// - size: h-4 w-4 (16px, 匹配 shadcn [&_svg]:size-4)
// - color: text-muted-foreground
// - 颜色映射:
//   - ChevronRight / ChevronDown → text-muted-foreground (展开/折叠箭头)
//   - Folder / FolderOpen        → text-muted-foreground (文件夹)
//   - File                       → text-muted-foreground/50 (叶子文件)

import { ChevronRight, ChevronDown, Folder, FolderOpen, File } from "lucide-react";

// 展开箭头: ChevronRight + rotate 过渡
<ChevronRight
  className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-150 ${
    node.isOpen ? "rotate-90" : ""
  }`}
/>

// 文件夹图标: FolderOpen / Folder / File
{node.data.has_children
  ? node.isOpen
    ? <FolderOpen className="h-4 w-4 shrink-0 text-muted-foreground" />
    : <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
  : <File className="h-4 w-4 shrink-0 text-muted-foreground/50" />
}
```

### 4.3 搜索栏

```tsx
// shadcn Input 基础上增加内嵌搜索按钮
// Input 右侧绝对定位 Button variant="ghost" size="icon-sm"
<Input
  placeholder="Search keys or values..."
  value={searchQuery}
  onChange={(e) => setSearchQuery(e.target.value)}
  className="pr-9" // 给内嵌按钮留空间
/>
<Button
  variant="ghost"
  size="icon-sm"
  className="absolute right-1 top-1/2 -translate-y-1/2"
  onClick={handleSearch}
>
  <Search className="h-4 w-4" />
</Button>
```

### 4.4 树连接线设计

为直观显示文件夹层级关系，在树节点左边缘绘制虚线连接线。

#### 4.4.1 视觉效果

```
▶ 📁 HKEY_CURRENT_USER
├─ ▶ 📁 Software
│  ├─ ▶ 📁 TestApp
│  │  ├─ 📄 config.ini
│  │  └─ 📄 settings.json
│  ├─ 📁 Drivers
│  └─ 📁 Microsoft
└─ ▶ 📁 System
   └─ 📄 boot.log
```

符号说明:
| 符号 | 含义 |
|---|---|
| `├─` | 有下一个兄弟节点的分支节点 |
| `└─` | 最后一个子节点 |
| `│`  | 上层父节点有后续兄弟节点时，延续的竖线 |
| `  ` （空格） | 上层父节点无后续兄弟节点，留空 |

#### 4.4.2 实现方式

用 CSS 伪元素 + depth 级联，不在 `RegNode` 数据结构加字段（纯渲染层）：

**方案 A：CSS `::before` 伪元素绘制**

利用 react-arborist 的 `node.level` 和 `indent`，用 `::before` 渲染竖线：

```tsx
function RegNodeRenderer({ node, style, dragHandle }: NodeRendererProps<RegNode>) {
  const depth = node.level ?? 0;
  const isLastChild = /* 通过树结构计算 */;
  
  return (
    <div
      ref={dragHandle}
      style={style}
      className="relative ..."
    >
      {/* 连线层: 每层深度缩进单位用 inline-block 模拟 */}
      {Array.from({ length: depth }, (_, i) => (
        <span
          key={i}
          className="inline-block w-4 shrink-0"
          aria-hidden="true"
        >
          {/* 对每个非自身的深度级别，判断是否需画竖线 */}
          <span className="block h-full border-l border-dashed border-border" />
        </span>
      ))}
      
      {/* 当前节点水平的连接线: ├─ 或 └─ */}
      <span className="w-4 shrink-0 text-muted-foreground/50">
        {isLastChild ? "└" : "├"}
      </span>
      
      {/* 展开/折叠箭头 */}
      <span className="w-4 shrink-0 text-muted-foreground">
        {node.data.has_children ? (node.isOpen ? "▼" : "▶") : null}
      </span>
      
      {/* 节点名称 */}
      <span className="truncate font-mono text-xs">{node.data.name}</span>
    </div>
  );
}
```

**关键问题：如何判断 `isLastChild`？**

react-arborist 不直接提供"是否为最后子节点"信息。需要从数据层计算。

→ **方案 A1（推荐）：从 `nodeMapRef` 查 siblings**

在 rebuildTree 时，对每个节点注入其父节点的 children 信息：

```ts
// 在全局建一个 isLastChild 索引
const lastChildIndex = useMemo(() => {
  const idx = new Set<string>();
  function walk(nodes: RegNode[], parentPath: string | null) {
    for (let i = 0; i < nodes.length; i++) {
      if (i === nodes.length - 1) {
        idx.add(nodes[i].full_path);
      }
      walk(nodes[i].children, nodes[i].full_path);
    }
  }
  walk(treeData, null);
  return idx;
}, [treeData]);

// RegNodeRenderer 中:
const isLastChild = lastChildIndex.has(node.data.full_path);
```

此方案不修改 Rust 数据结构，纯前端计算。

**连线颜色**: `border-border`（shadcn border token）
**连线样式**: 实线（匹配 shadcn SidebarMenuSub 的 `border-l border-sidebar-border` 风格）
**粗细**: 1px (`border`)


### 4.5 值面板 Table

使用 `npx shadcn@latest add table` 新增的 shadcn Table 组件：

```tsx
<Table>
  <TableHeader>
    <TableRow>
      <TableHead>Name</TableHead>
      <TableHead>Type</TableHead>
      <TableHead>Value</TableHead>
    </TableRow>
  </TableHeader>
  <TableBody>
    {values.map((val, i) => (
      <TableRow key={i}>
        <TableCell className="font-mono">{val.name}</TableCell>
        <TableCell>{typeLabel(val.value_type)}</TableCell>
        <TableCell><ValueDisplay value={val} /></TableCell>
      </TableRow>
    ))}
  </TableBody>
</Table>
```

---

## 5. Bug 修复

### 5.1 展开/折叠（#P1）

**问题**: `onSelect` 回调从未调用 `node.toggle()`，展开过的节点第二次点击不会折叠。

**修复**: 在 `handleSelect` 中对内部节点加 `toggle()`：

```tsx
const handleSelect = useCallback((nodes: NodeApi<RegNode>[]) => {
  if (nodes.length === 0) return;
  const node = nodes[0];

  // ── 展开/折叠 ──
  if (node.isInternal) node.toggle();

  // ── 加载值 + 子节点（不变）──
  // ...
}, [reportRoot, source.path]);
```

### 5.2 箭头图标正确性（#P1）

**问题**: react-arborist 的 `node.isInternal` 基于 `children.length` 判断。懒加载节点（`has_children = true` 但 `children = []`）被误判为叶子，箭头不显示。

**修复**: 箭头用 `RegNode.has_children` 控制，不依赖 `node.isInternal`：

```tsx
<span className="w-4 flex-shrink-0 text-muted-foreground">
  {node.data.has_children ? (node.isOpen ? "▼" : "▶") : null}
</span>
```

### 5.3 键盘导航（#P2）

**问题**: Tree 容器不获得焦点，方向键无法导航。

**修复**: 容器加 `tabIndex={0}` 和 `outline-none`：

```tsx
<div ref={treeContainerRef} className="..." tabIndex={0}>
  <Tree ... />
</div>
```

---

## 6. 搜索功能

### 6.1 搜索触发

- 仅通过搜索按钮触发，不实时过滤
- 搜索按钮内嵌在 Input 右侧
- Enter 键也可触发搜索（Input `onKeyDown`）

### 6.2 搜索流程

```
用户输入查询词 → 点 [搜索] 或按 Enter
                ↓
          调用 searchReg(reportRoot, path, query)
                ↓
          返回 string[]（匹配的 full_path 列表）
                ↓
          树过滤: 只显示匹配路径及其父链
                ↓
          匹配节点自动展开
                ↓
          值面板更新为搜索结果的第一个匹配节点
                ↓
          清空搜索框 → 树恢复完整 + 清除选中
```

### 6.3 搜索状态管理

```tsx
const [searchActive, setSearchActive] = useState(false);
const searchQueryRef = useRef(""); // 不受清理流程影响

// 搜索结果：匹配的 full_path 集合
const [searchMatches, setSearchMatches] = useState<Set<string> | null>(null);

const handleSearch = useCallback(async () => {
  const query = searchQueryRef.current.trim();
  if (!query) {
    // 清空搜索 → 恢复完整树
    setSearchMatches(null);
    setSearchActive(false);
    setTreeData(rebuildTree(nodeMapRef.current));
    return;
  }

  setSearchActive(true);
  try {
    const matches = await searchReg(reportRoot, source.path, query);
    const matchSet = new Set(matches);
    setSearchMatches(matchSet);

    // 过滤树：只保留匹配路径及其父链
    const filteredRoots = filterTreeToMatches(
      rebuildTree(nodeMapRef.current),
      matchSet,
    );
    setTreeData(filteredRoots);
  } catch {
    // 搜索失败时保持现有树
  }
}, [reportRoot, source.path]);
```

### 6.4 树过滤算法

```tsx
function filterTreeToMatches(nodes: RegNode[], matches: Set<string>): RegNode[] {
  const result: RegNode[] = [];
  for (const node of nodes) {
    const isMatch = matches.has(node.full_path);
    const filteredChildren = filterTreeToMatches(node.children, matches);
    if (isMatch || filteredChildren.length > 0) {
      result.push({ ...node, children: filteredChildren });
    }
  }
  return result;
}
```

### 6.5 搜索与展开联动

搜索后自动展开匹配路径：

```tsx
// react-arborist 的初始展开状态通过 initialOpenState 控制
// 或用 TreeApi.openParents(path) 自动展开
// 因为搜索后树只包含匹配分支，可以用 Tree ref + openAll 展开全部
```

---

## 7. 状态矩阵

| 状态 | 左面板（树） | 右面板（值） |
|---|---|---|
| `loading = true` | Skeleton × 3 | — |
| `error !== null` | 错误信息卡（含 source 元数据） | — |
| `treeData.length === 0` | "No data" | — |
| 树有数据，无选中 | Tree 完整渲染 | "Select a key to view its values" |
| 选中节点，值加载中 | Tree（选中高亮） | "Loading values..." |
| 选中节点，值为空 | Tree（选中高亮） | "No values for this key" |
| 选中节点，值已加载 | Tree（选中高亮） | Table（Name / Type / Value） |
| `searchActive` | 树过滤到匹配路径 | 自动显示第一个匹配节点的值 |

---

## 8. 新增依赖

| 组件 | 命令 | 状态 |
|---|---|---|
| shadcn Table | `npx shadcn@latest add table` | 新增 |

其余均使用项目已有 shadcn 组件：`Card`, `Input`, `Button`, `Skeleton`。

---

## 9. 测试更新

现有 8 个测试在重构后需同步更新：

| 测试 | 需更新点 |
|---|---|
| "shows loading state initially" | 检查是否有 Skeleton 类名（不仅是文字） |
| "renders the root node after loading" | 检查是否正确用 Card 包裹树 |
| "calls loadRegTable with correct arguments" | 逻辑不变（mock 调用验证）|
| "shows error state on load failure" | 检查 Error 状态是否在 Card 内 |
| "shows child nodes on select" | 检查选中后树展开+值面板状态 |
| "lazy-loads children on expand" | 逻辑不变（mock 调用验证）|
| "loads values when selecting a node" | 检查值是否出现在 shadcn Table 内 |
| "shows no values message" | 检查是否用 shadcn 空状态文本 |

新增测试：

| 测试名 | 需要 mock |
|---|---|
| "clicking expanded folder collapses it" | loadRegTable → 含子节点数据 |
| "clicking collapsed folder expands it" | loadRegTable → 含子节点数据 |
| "search button triggers searchReg" | searchReg mock |
| "clear search restores full tree" | searchReg mock |
| "Enter key triggers search" | searchReg mock |
| "arrow keys navigate the tree" | loadRegTable → 多节点树 |
| "node with has_children shows expand arrow" | loadRegTable → has_children=true 的子节点 |

---

## 10. 实现顺序

```
Phase 1: 基础重构（样式）
  ├── 添加 shadcn Table 组件
  ├── 引入 Card / Input / Skeleton / Button
  ├── 重构布局为 Card 分栏
  ├── 替换树节点渲染为 shadcn token
  ├── 替换值面板为 shadcn Table
  ├── 加载/空/错误状态换 Skeleton
  └── 更新测试

Phase 2: Bug 修复
  ├── handleSelect 加 node.toggle()
  ├── 箭头用 has_children 控制
  ├── 容器 tabIndex={0}
  └── 更新测试

Phase 3: 搜索功能
  ├── 搜索按钮 + Enter 键触发
  ├── searchReg 调用 + 树过滤
  ├── 匹配节点自动展开
  ├── 搜索清空恢复
  └── 新增测试
```
