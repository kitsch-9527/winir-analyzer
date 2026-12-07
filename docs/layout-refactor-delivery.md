# Layout Refactor Delivery Document

## 1. 动机

本次重构的核心目标：统一应用中两个树形组件（Sources 文件树 / Registry 注册表树）的视觉风格与交互行为，消除之前 Sidebar 布局在可调节性上的限制。

### 具体驱动因素

- **Sources 树** 此前使用 shadcn Sidebar 自带的菜单组件（`SidebarMenuButton` + `SidebarMenuSub`），不支持虚拟滚动、搜索过滤、多层级嵌套展开。随着报告源数量增长（50+ 节点），性能与可用性问题凸显。
- **reg-view 渲染器** 需要水平分割面板（左树 + 右值），原来的 Sidebar 布局无法提供可拖拽调节的分割条。
- **两棵树**（Sources 树 / Registry 树）的图标和尺寸测量逻辑重复，需要抽取公用组件消除冗余。
- 原有 `GlobalCache` 和 `Nav` 组件已被废弃但未删除，借此次重构一并清理。

---

## 2. 架构决策点

### ADR-1: 用 react-arborist 替换 Sidebar 树

**决策**：Sources 树不再使用 shadcn Sidebar 的 `SidebarMenuButton` / `SidebarMenuSub` 嵌套菜单，改用 `react-arborist` 虚拟滚动树组件。

**理由**：
- `react-arborist` 内置 react-window 虚拟化，支撑 10000+ 节点
- 支持搜索过滤（`searchTerm` + `searchMatch`）
- 支持懒加载子节点（`onLoadChildren`），适合 Registry 树的按需展开
- 与 reg-view 共用同一 Arborist 配置参数，保持交互一致

**影响**：
- 新增依赖 `react-arborist: ^3.12.0`
- 删除 `GlobalCache.tsx`、`Nav.tsx` 等旧组件
- `file-tree.tsx` 从约 50 行（SidebarMenu 嵌套）扩展到约 260 行（完整 Arborist 集成）

### ADR-2: 用 ResizablePanelGroup 替代固定分割

**决策**：reg-view 内使用 `react-resizable-panels` 的 `ResizablePanelGroup` 实现可拖拽水平分割面板，替代之前的手写 flex 布局。

**理由**：
- 用户可自由调节树面板与值面板的宽度比例
- `ResizableHandle` 提供视觉分割条
- 与 shadcn Sidebar 的 offcanvas 模式不冲突 — DataPage 继续使用 Sidebar 作为主布局外壳

**影响**：
- 新增依赖 `react-resizable-panels: ^4.12.0`
- 新增 `resizable.tsx` 作为 shadcn/ui 组件封装
- 仅在 reg-view 内使用，DataPage 布局不变

### ADR-3: 抽取公用 tree-icons 和 use-tree-dimensions

**决策**：将两棵树共用的 SVG 图标和尺寸测量逻辑抽取为独立模块。

**文件**：
- `components/ui/tree-icons.tsx` — `ChevronArrow`, `FolderOpenIcon`, `FolderClosedIcon`, `FileSheetIcon`
- `hooks/use-tree-dimensions.ts` — `useTreeDimensions(ref)` 返回 `{width, height}`

**为什么抽取不是内联**：
- 两棵树（Sources 树 + Registry 树）使用相同的图标路径数据、CSS class 约定（`h-4 w-4 shrink-0 text-muted-foreground`）
- 尺寸测量逻辑完全相同，避免在两处分别维护 `ResizeObserver` 代码
- 符合 KISS 的三次重复规则：目测两处重复，但预期后续可能继续增加树组件

### ADR-4: buildTreeItems 作为 Sources 树的标准化数据管道

**决策**：从 `ReportSource[]` 到 `TreeNode[]` 的转换集中在 `lib/tree-items.ts` 中，不分散在各组件。

**理由**：
- Sources 树和 reg-view 树使用不同的数据模型，分开处理
- `buildTreeItems` 处理了 module+label 去重、badge 汇总、空 label 过滤
- 纯函数，零外部依赖，便于单元测试

---

## 3. 改动文件清单

### 新增文件

| 文件路径 | 类型 | 用途 |
|---|---|---|
| `apps/gui/src/components/ui/resizable.tsx` | UI 组件 | ResizablePanelGroup / ResizablePanel / ResizableHandle 封装（shadcn/ui 风格） |
| `apps/gui/src/components/ui/tree-icons.tsx` | UI 组件 | ChevronArrow, FolderOpenIcon, FolderClosedIcon, FileSheetIcon (内联 SVG) |
| `apps/gui/src/components/ui/tree-icons.test.tsx` | 测试 | 图标渲染测试（路径数据、CSS class 约定） |
| `apps/gui/src/hooks/use-tree-dimensions.ts` | Hook | ResizeObserver 驱动的容器尺寸测量 |
| `apps/gui/src/hooks/use-tree-dimensions.test.ts` | 测试 | 尺寸测量测试（初始值、resize 更新、空 ref 守卫） |
| `apps/gui/src/lib/tree-items.ts` | 工具 | buildTreeItems() — ReportSource[] 到 TreeNode[] 转换 |
| `apps/gui/src/lib/tree-items.test.ts` | 测试 | tree-items 纯函数测试（去重、badge 汇总、空 label 过滤） |
| `apps/gui/src/components/sidebar/file-tree.tsx` | 组件 | react-arborist 封装的 Sources 文件树（含搜索过滤 + 初始展开） |
| `apps/gui/src/components/sidebar/file-tree.test.tsx` | 测试 | 文件树测试（展开/折叠、搜索过滤、activePath 初始展开、多层级） |
| `apps/gui/src/pipelines/reg.ts` | 管道 | loadRegTable / queryRegChildren / queryRegValues / searchReg invoke 包装 |
| `apps/gui/src/pipelines/index.ts` | 管道 | 统一导出所有 pipeline 模块 |
| `apps/gui/src/lib/report.ts` | API | peekReport / loadReport / readSourceFile 包装 |
| `apps/gui/src/lib/report.test.ts` | 测试 | report API 测试 |
| `apps/gui/src/renderers/reg-view/index.tsx` | 渲染器 | Registry 树渲染器（Arborist + ResizablePanelGroup + 懒加载） |
| `apps/gui/src/renderers/reg-view/index.test.tsx` | 测试 | reg-view 渲染测试（19 个用例） |
| `apps/gui/src/renderers/reg-view/reg-value-panel.tsx` | 渲染器 | Registry 值面板（shadcn Table + 类型化展示） |
| `apps/gui/src/renderers/reg-view/reg-value-panel.test.tsx` | 测试 | 值面板测试 |

### 修改文件

| 文件路径 | 改动 |
|---|---|
| `apps/gui/eslint.config.mjs` | 新增 no-restricted-imports 规则，禁止 renderers 引入 `@tauri-apps/*` |
| `apps/gui/package.json` | 新增依赖：react-arborist, react-resizable-panels |
| `apps/gui/src/App.tsx` | 精简为 BrowserRouter + TooltipProvider 外壳 |
| `apps/gui/src/routes/data.tsx` | 使用 shadcn Sidebar 布局 + FileTree 组件 + 数据加载逻辑 |
| `apps/gui/src/routes/index.tsx` | 精简为单行 TauriOverlay |
| `apps/gui/src/components/TauriOverlay.tsx` | 重写为统一加载/错误/初始态的卡片式上传界面 |
| `apps/gui/src/components/TauriOverlay.test.tsx` | 更新测试适配新 UI |
| `apps/gui/src/renderers/index.tsx` | 注册 reg-view 渲染器到 rendererMap |
| `apps/gui/src/renderers/csv-table/index.tsx` | 适配新 DataPage props 签名 |
| `apps/gui/src/renderers/evtx-view/index.tsx` | 适配新 DataPage props 签名 |
| `apps/gui/src/renderers/hrlog-view/index.tsx` | 适配新 DataPage props 签名 |
| `apps/gui/src/renderers/json-table/index.tsx` | 适配新 DataPage props 签名 |
| `apps/gui/src/renderers/text-view/index.tsx` | 适配新 DataPage props 签名 |
| `apps/gui/src/pipelines/csv.ts` | 统一签名，去除旧参数 |
| `apps/gui/src/pipelines/evtx.ts` | 统一签名 |
| `apps/gui/src/pipelines/hrlog.ts` | 统一签名 |
| `apps/gui/src/pipelines/json.ts` | 统一签名 |
| `apps/gui/src/pipelines/text.ts` | 统一签名 |
| `apps/gui/src/components/ui/button.tsx` | shadcn 风格 Button（含 icon-sm size variant） |
| `apps/gui/src/components/ui/card.tsx` | shadcn 风格 Card（含 size="sm" variant） |
| `apps/gui/src/components/ui/collapsible.tsx` | shadcn 风格 Collapsible |
| `apps/gui/src/components/ui/input.tsx` | shadcn 风格 Input |
| `apps/gui/src/components/ui/separator.tsx` | shadcn 风格 Separator |
| `apps/gui/src/components/ui/sheet.tsx` | shadcn 风格 Sheet（Sidebar mobile 依赖） |
| `apps/gui/src/components/ui/sidebar.tsx` | shadcn 完整 Sidebar 系统（700+ 行） |
| `apps/gui/src/components/ui/skeleton.tsx` | shadcn 风格 Skeleton |
| `apps/gui/src/components/ui/table.tsx` | shadcn 风格 Table（reg-value-panel 依赖） |
| `apps/gui/src/components/ui/tooltip.tsx` | shadcn 风格 Tooltip |
| `apps/gui/src/hooks/use-mobile.ts` | 移动端检测 hook（Sidebar 依赖） |
| `apps/gui/src/lib/utils.ts` | cn() + formatBytes() 等通用工具 |
| `apps/gui/src/index.css` | Tailwind v4 + shadcn CSS 变量 + 自定义样式 |

### 删除文件

| 文件路径 | 原因 |
|---|---|
| `apps/gui/src/core/GlobalCache.tsx` | 被 lib/report.ts 替代 |
| `apps/gui/src/core/GlobalCache.test.tsx` | 关联删除 |
| `apps/gui/src/core/Nav.tsx` | 被 Sidebar 布局替代 |
| `apps/gui/src/core/Nav.test.tsx` | 关联删除 |
| `apps/gui/src/app.tsx` | 重命名为 App.tsx |
| `apps/gui/src/app.css` | 合并到 index.css |
| `apps/gui/src/components/DataTable.tsx` | 被渲染器专用组件替代 |
| `apps/gui/src/components/CsvListShell.tsx` | 被 csv-table 渲染器替代 |
| `apps/gui/src/components/VirtualListPage.tsx` | 被渲染器专用组件替代 |
| `apps/gui/src/components/VirtualTable.tsx` | 被渲染器专用组件替代 |
| `apps/gui/src/components/GlobalSearchBar.tsx` | 布局重构后不再需要 |
| `apps/gui/src/components/ColumnFilterBar.tsx` | 被 AG Grid 原生过滤替代 |

---

## 4. 测试状态

### 测试结果（最终确认）

| 测试套件 | 用例数 | 状态 |
|---|---|---|
| Vitest (全部 14 文件) | 94/94 | 全部通过 (5.63s) |
| Cargo test (render-verify) | 22/22 | 全部通过 (0.25s) |
| eslint | 0 errors | renderers 和 pipelines 均无违规 |

### 测试覆盖要点

**reg-view 渲染器 (19 用例)**
- Loading 状态显示 Skeleton
- Root 节点正确加载并展开
- 正确的 `loadRegTable` invoke 调用
- Error 状态展示
- 子节点展开（预加载 + 懒加载）
- 值加载与缓存
- 重新点击切换/折叠
- 空值显示
- Tooltip 溢出检测
- 水平滚动支持
- 视口高度约束
- 可拖拽面板布局

**FileTree (13 用例)**
- 叶子节点点击与选择
- 分支展开/折叠
- activePath 高亮
- 搜索输入与过滤
- 空搜索状态
- SVG 图标渲染
- Badge 显示与汇总
- 多层级树导航
- initialOpenState 深度展开
- 分支点击不触发 onSelect

**tree-icons (8 用例)**
- 各图标 SVG path data 验证
- ChevronArrow rotate-90 状态
- FolderOpen/FolderClosed 路径差异
- CSS class 约定（h-4 w-4 shrink-0 text-muted-foreground）
- FileSheetIcon text-muted-foreground/50

**use-tree-dimensions (7 用例)**
- 初始尺寸测量
- ResizeObserver 连接与断开
- resize 更新
- 空 ref 守卫
- 尺寸未变时跳过渲染
- w/h <= 1 跳过测量

**tree-items (6 用例)**
- 单 source → leaf
- 相同 label → branch
- 不同 label → 独立 leaf
- 空 label 过滤
- 相同 module 不同 label
- badge 汇总求和

---

## 5. 后续注意事项

### P0: 无

### P1: 待处理

1. **reg-view 搜索后端** `handleSearch` 目前是空函数，`searchReg` 已定义但未调用。标记为 Phase 3，等待 Rust 后端 search_reg command 实现后接入。

2. **text-view 懒加载** 当前 text-view 渲染器仍一次性加载全部文本到内存。待 Rust 端接入 `easy_reader` + `grep-searcher` 后，改用 react-virtuoso 分页加载。

### P2: 建议改进

3. **Type cast 在 rebuildTree** `children: children as RegNode[]` 用于 react-arborist 懒加载信号。当前是 Arborist 推荐模式，已文档化在 `REG-VIEW-REFACTOR.md` §5.2。持久方案见该文档讨论。

4. **Sidebar 宽度持久化** 当前 DataPage 的 shadcn Sidebar 宽度通过 CSS cookie 记忆，但 reg-view 的 ResizablePanel 比例（`defaultSize={40}`）无状态持久化。如果用户频繁调整分割比例，可考虑存储到 localStorage。

5. **eslint rule 覆盖范围** 当前 `no-restricted-imports` 仅覆盖 `src/renderers/**`。如果需要扩展到 `src/pipelines/**`（防止 pipeline 调用其他 pipeline），可追加规则。

### 设计提醒

6. **两棵树共享 Arborist 配置** `file-tree.tsx` 和 reg-view 使用相同的 Arborist 参数：
   ```
   rowHeight={28}, indent={16}, overscanCount={5}, disableDrag, disableDrop, disableEdit
   ```
   如果后续树组件增加到第三个，应提取共享配置常量。

7. **组件树结构** DataPage 的布局层次：
   ```
   SidebarProvider
     Sidebar (offcanvas, 可折叠)
       FileTree (react-arborist)
     SidebarInset
       标签栏 (source metadata)
       RegViewRenderer (只在 reg-view 选择时)
         ResizablePanelGroup
           ResizablePanel (40%): Tree (react-arborist)
           ResizableHandle
           ResizablePanel (60%): RegValuePanel (shadcn Table)
   ```

8. **新渲染器注册** 添加新渲染器需同步更新：
   - `src/renderers/index.tsx` → `KNOWN_RENDERERS` 数组 + `rendererMap`
   - `apps/render-verify/src/check.rs` → `KNOWN_RENDERERS` 同步

9. **类型同步** Rust struct 的 ts-rs `#[derive(TS)]` 自动生成 TypeScript 类型到 `lib/generated/`。不要在 `lib/` 下手写镜像类型。
