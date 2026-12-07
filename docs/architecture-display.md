# 大文件显示架构文档

> ⚠️ **设计阶段存档（SolidJS 时代，2026-05 前后）** —— 本文档描述的三层显示架构是按 **SolidJS 响应式**
> （信号精确追踪、`For` 组件）写的；前端现为 **React 18 + Vite**。当前显示层的实现是
> `apps/gui/src/components/VirtualTable/`（`@tanstack/react-table` + `react-virtual`）与
> `apps/gui/src/hooks/use-async-data.ts` 等；**权威入口见 `CLAUDE.md`**。
> 保留本文档是为了留存"为什么要把大表做成三层"的推演，**不要照它改代码**。

## 概述

驱动列表页面需要展示 10 万行以上的 CSV 数据。为做到首屏秒开、滚动顺滑，系统采用了三层架构：

```
┌──────────────────────────────────────────────────────────┐
│  Rust 后端 (Tauri Command)                               │
│  ┌────────────────────────────────────────────────────┐  │
│  │  CsvStore                                         │  │
│  │  - 全量数据在内存 (Vec<Vec<String>>)               │  │
│  │  - 排序/搜索/分页均在 Rust 侧一次性完成             │  │
│  │  - 只返回当前页数据给前端 (默认 500 条/页)          │  │
│  └────────────────────────────────────────────────────┘  │
├──────────────────────────────────────────────────────────┤
│  SolidJS 响应式层                                       │
│  ┌────────────────────────────────────────────────────┐  │
│  │  driverlist.tsx  (路由)                             │  │
│  │  - createEffect 触发 queryCsv                      │  │
│  │  - loadedRows / totalRows 信号                     │  │
│  │  - 经过 4 层 memo 链                                │  │
│  │    loadedRows → driverRows → filteredRows          │  │
│  │    → sortedRows → tableRows                        │  │
│  │  - scrollToTopKey 信号搜索/排序时重置滚动位置       │  │
│  └────────────────────────────────────────────────────┘  │
│  ┌────────────────────────────────────────────────────┐  │
│  │  CsvListShell  (通用 CSV 列表壳)                    │  │
│  │  - 标题/空状态/筛选栏/搜索栏/表格布局              │  │
│  │  - hasRowCount 守卫：行头加载才显示表格             │  │
│  └────────────────────────────────────────────────────┘  │
├──────────────────────────────────────────────────────────┤
│  虚拟滚动层                                             │
│  ┌────────────────────────────────────────────────────┐  │
│  │  VirtualTable + useVirtualScroll                    │  │
│  │  - 只渲染可视区域 ~33 行（含 overscan 15）          │  │
│  │  - position: absolute + translateY 定位             │  │
│  │  - range 缓存避免无效重算                           │  │
│  │  - createEffect 驱动响应式更新                      │  │
│  └────────────────────────────────────────────────────┘  │
└──────────────────────────────────────────────────────────┘
```

---

## 一、Rust 后端：全量数据在内存

### CsvTable

```rust
pub struct CsvTable {
    pub header: Vec<String>,        // 表头
    pub records: Vec<Vec<String>>,  // 全量行数据
}
```

CSV 解析时全部读入 `Vec<Vec<String>>`。对于 10 万行 × 15 列的驱动列表，内存占用约 50-80MB（视文本长度而定）。

### CsvQuery（排序 + 搜索 + 分页）

查询在 Rust 侧**一次性完成**，返回仅当前页数据，减少跨进程传输：

```
indices = [0, 1, 2, ..., N-1]    ← 构建索引
   ↓ sort_by (数值/字符串)        ← 按排序列排序
   ↓ retain (全文搜索)             ← 全局搜索过滤
   ↓ indices[start..end]           ← 分页切片
   ↓ map → records[idx].clone()    ← 按索引取数据
   ↓ 序列化为 JSON → invoke 返回
```

前端的 `queryCsv` 函数通过 Tauri `invoke` 调用：

```typescript
// apps/gui/src/lib/rsCsvEngine.ts
export async function queryCsv(tableName: string, payload: CsvQueryPayload) {
  return await invoke("query_csv", { tableName, payload });
}
```

关键设计：**索引排序**而不是行数据排序，避免大块内存拷贝。分页时只 clone 当前页数据。

---

## 二、前端响应式数据管道

### 信号 → Memo 链

```
loadedRows (createSignal)
    │ setLoadedRows(result.rows) — 500 行 string[][]
    ▼
driverRows (createMemo)
    │ .map(r => ({ values: r })) — 转为 DriverRow 对象
    ▼
filteredRows (createMemo)
    │ 列筛选器（JS 侧过滤）
    ▼
sortedRows (createMemo)
    │ Rust 已排序，JS 侧直接返回 filteredRows
    ▼
tableRows (createMemo)
    │ .map(r => r.values) — 转回 string[][] 传给表格
    ▼
CsvListShell → VirtualTable → props.rows
```

**为什么用 Memo 链？**

- 惰性求值：只有被读取时才计算，避免无效计算
- 精确追踪：SolidJS 自动追踪依赖，仅依赖变化时重新求值
- 引用不变性：同一批数据返回同一引用，避免 VirtualTable 不必要重渲染

### Pagination 自动触发

```typescript
// driverlist.tsx — Rust 分页
createEffect(() => {
  queryCsv("driver", { sort_col, sort_dir, search, page, page_size: 500 })
    .then(result => {
      setTotalRows(result.total);
      setLoadedRows(page <= 1 ? result.rows : prev => [...prev, ...result.rows]);
    });
});

// 滚动触发的翻页 — useVirtualScroll 的 onNeedMoreRows
onNeedMoreRows(fromIndex) {
  const nextPage = Math.floor(fromIndex / PAGE_SIZE) + 1;
  if (nextPage > currentPage()) setCurrentPage(nextPage);
}
```

首次加载 500 条，滚动到底部时自动加载下一页（追加到 `loadedRows`）。

---

## 三、虚拟滚动：流畅的核心

### 原理

10 万行不会渲染 10 万个 DOM 节点。`useVirtualScroll` 计算当前可视区域需要哪些行：

```typescript
function buildVisibleItems() {
  const viewH = el.clientHeight;          // 可视区高度 ≈ 638px
  const scrollTop = el.scrollTop;         // 滚动偏移
  const rowH = 35;                        // 每行固定 35px

  // 首行索引 = 向下取整(滚动偏移/行高) - overscan
  const firstIdx = max(0, floor(scrollTop / rowH) - 15);
  // 末行索引 = 向上取整((滚动偏移 + 可视高度)/行高) + overscan
  const lastIdx = min(total - 1, ceil((scrollTop + viewH) / rowH) + 15 - 1);

  // 只渲染 firstIdx ~ lastIdx（约 33 行）
}
```

### DOM 结构

```html
<div class="virtual-table-shell" style="overflow: auto">
  <!-- Sticky 表头 -->
  <div style="position: sticky; top: 0; grid-template-columns: ...">...</div>

  <!-- 虚拟滚动体 -->
  <div role="rowgroup">
    <div style="height: 3500000px; position: relative">        ← 撑开滚动条
      <div style="position: absolute; top: 0; left: 0; width: 100%;
                  height: 35px; transform: translateY(0px)">    ← 第 1 行
        <div role="gridcell">模块名</div>
        <div role="gridcell">驱动名</div>
        ...
      </div>
      <div style="position: absolute; top: 0; left: 0; width: 100%;
                  height: 35px; transform: translateY(35px)">   ← 第 2 行
        ...
      </div>
      ...
    </div>
  </div>
</div>
```

关键点：
- **Spacer 高度** = `totalRows × rowHeight`，撑出正确滚动条
- **绝对定位** + `translateY(index × 35px)`，不用浏览器流式布局
- **只创建可视行**，滚动时销毁旧行、创建新行（SolidJS `For` 组件自动管理）

### Range 缓存

```typescript
let _rangeFirst = -1, _rangeLast = -1;
let _lastLoadedEnd = -1;

function buildVisibleItems() {
  // ...
  if (loadedEnd !== _lastLoadedEnd) {
    _rangeFirst = -1;  // 数据量变化时清除缓存
    _rangeLast = -1;
    _lastLoadedEnd = loadedEnd;
  }
  if (firstIdx === _rangeFirst && lastIdx === _rangeLast) return;  // 滚动不变则跳过
  // ... 创建并设置 items
}
```

防止滚动事件频繁触发时反复创建 VirtualItem 对象。数据量变化时自动失效。

### 为什么顺滑

| 因素 | 具体措施 |
|------|----------|
| **DOM 数量恒定** | 始终 ~33 行，不随总数据量增长 |
| **无布局抖动** | `position: absolute` + `transform` + 固定行高，浏览器无需回流 |
| **CSS containment** | 行独立渲染，不影响外部布局 |
| **增量加载** | 首次只加载 500 条，滚动到底自动翻页 |
| **排序/搜索在 Rust** | 前端不排序，只显示结果 |
| **请求去重** | `_rafPending` + `requestAnimationFrame` 节流滚动事件 |
| **信号精确追踪** | SolidJS 只更新变化的 DOM 节点 |

---

## 四、文本空白 Bug 复盘

### 现象

首次数据加载后所有单元格显示 `&nbsp;`，滚动后正常。

### 根因

```
setTotalRows(100000) + setLoadedRows([...500])   ← 同一同步块
        │                            │
        ▼                            ▼
  totalRows 立即更新            loadedRows 经 4 层 memo + props
        │                            │
        ▼                            ▼
  rowCount() = 100000           loadedCount() = 0  (props 尚未传播)
        │                            │
        ▼                            ▼
  buildVisibleItems 第 1 次       设置 items[0..33]
        │
        ▼
  props.rows 完成传播 → loadedCount = 500
        │
        ▼
  buildVisibleItems 第 2 次       firstIdx/lastIdx 未变 → range 缓存命中 → 跳过
        │
        ▼
  For 组件使用第 1 次的 items → props.rows 仍为空 → &nbsp;
```

### 修复

增加 `_lastLoadedEnd`，在 `loadedEnd` 变化时清除 range 缓存，使第二次 `createEffect` 能够更新 `visibleItems`：

```typescript
if (loadedEnd !== _lastLoadedEnd) {
  _rangeFirst = -1;   // 强制重新计算
  _rangeLast = -1;
  _lastLoadedEnd = loadedEnd;
}
```

详见 [debug-drivenlist-blink-text.md](./debug-drivenlist-blink-text.md)。

---

## 五、性能数据

| 指标 | 数值 |
|------|------|
| 总行数 | 100,000 |
| 每页行数 | 500 |
| 可视行数 | ~33（含 overscan 15） |
| 行高 | 35px |
| 总滚动高度 | 3,500,000px |
| 首次加载 | ~6ms（路由导航 warm） |
| 翻页触发距离 | 距末尾 30 行 |
| 内存（Rust） | 全量数据 ~50-80MB |
| 内存（前端） | 当前页 500 行 + 33 DOM 节点 |

---

## 文件索引

| 文件 | 职责 |
|------|------|
| `src-tauri/src/csv_store.rs` | Rust CSV 存储、排序、搜索、分页 |
| `apps/gui/src/lib/rsCsvEngine.ts` | Tauri invoke 封装（load/query/clear） |
| `apps/gui/src/lib/useVirtualScroll.ts` | 虚拟滚动核心逻辑 |
| `apps/gui/src/components/VirtualTable.tsx` | 虚拟表格组件（渲染、列拖拽、列宽调整） |
| `apps/gui/src/components/CsvListShell.tsx` | CSV 列表布局壳 |
| `apps/gui/src/routes/driverlist.tsx` | 驱动列表路由（数据加载、筛选状态） |
