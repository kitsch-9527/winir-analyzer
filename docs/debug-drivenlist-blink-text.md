# 驱动列表虚表文本空白问题排查记录

## 现象

驱动列表加载 10 万条数据后进入页面，所有数据列单元格显示空白（背景色正常渲染、行号列正常显示数字）。鼠标滚轮滚动或拖拽滚动条后文本才出现。搜索、排序等操作同样有此问题。

## 复现步骤

1. 打开驱动列表页面（`/driverlist`）
2. 等待 Rust 引擎返回 500 条分页数据（totalRows = 100000）
3. 观察：行号列显示数字正常，所有数据列单元格显示 `&nbsp;`
4. 滚动任意距离 → 文本出现

## 根因分析

### 数据流链路

```txt
setTotalRows(result.total)  ──→  totalRows signal ──→ count memo ──→ rowCount()
                                          ║
setLoadedRows(result.rows)  ──→  loadedRows signal ──→ driverRows memo
                                          ║
                                    filteredRows memo
                                          ║
                                    sortedRows memo
                                          ║
                                    tableRows memo
                                          ║
                                    CsvListShell props.table.rows
                                          ║
                                    VirtualTable props.rows ──→ loadedCount()
```

`totalRows` 是**直接信号**（经过 1 层 memo），`loadedRows` 需要经过 **4 层 memo** + 1 层组件 props 传递。两者在 Solid.js 的 reactive batch 中传播速度不一致。

### 触发时序

```txt
[driverlist .then callback]
  setTotalRows(100000)
  setLoadedRows([...500])     ← 同一同步块内

[Solid.js batch 处理]
  totalRows 信号更新 ✓
  loadedRows 信号更新 ✓
  所有 memo 标记为 dirty
  createEffect 被调度（microtask）

[第 1 次 createEffect]
  rowCount()  → 100000       ← totalRows 已传播
  loadedCount() → 0          ← props.rows 尚未更新（memo 链未走完）
  firstIdx=0, lastIdx=33
  _rangeFirst=0, _rangeLast=33
  setVisibleItems([0..33])   ← **items 设置但与 props.rows 数据不匹配**

[props.rows 完成更新]
  500 行数据 → props.rows.length = 500

[第 2 次 createEffect]
  loadedCount() → 500        ← 此时 props.rows 正确
  firstIdx=0, lastIdx=33     ← 滚动位置未变
  _rangeFirst=0, _rangeLast=33 → **命中缓存，跳过更新**
  visibleItems 保持第 1 次的错误值
```

**关键问题**：`buildVisibleItems()` 内部的 `_rangeFirst`/`_rangeLast` 缓存优化在数据量变化但滚动范围不变时，阻止了第二次 `createEffect` 更新 `visibleItems` 信号，导致 `For` 组件始终使用第一次计算时看到的空 `props.rows`，所有单元格渲染 `&nbsp;`。

### 不可见文本之谜

既然 `For` 渲染了行元素但数据显示 `&nbsp;`，为什么滚动后文本出现？

滚动触发 scroll event → `buildVisibleItems()` 被调用 → 计算新的 `firstIdx`/`lastIdx`（因 scrollTop 变化）→ 不命中缓存 → `setVisibleItems(newItems)` → `For` 创建新 DOM 元素 → 此时 `props.rows` 数据正确 → 文本正常渲染。

### 为何旧代码正常

旧代码（`c042b36` 之前）的 `buildVisibleItems` 没有 range 缓存，每次调用都执行 `setVisibleItems(next)`，不会跳过第二次 `createEffect` 的更新。

## 修复方案

在 range 缓存基础上增加 `_lastLoadedEnd` 追踪。当 `loadedEnd` 变化时，强制清除 range 缓存，使第二次 `createEffect` 能够更新 `visibleItems`。

### 变更文件

| 文件 | 变更 |
|------|------|
| `apps/gui/src/lib/useVirtualScroll.ts` | 新增 `_lastLoadedEnd` 变量；`buildVisibleItems` 中在读取 `loadedEnd` 后与 `_lastLoadedEnd` 比较，不等则重置 `_rangeFirst`/`_rangeLast` |
| `apps/gui/src/lib/useVirtualScroll.ts` | 将 `createRenderEffect` 改为 `createEffect`（props 值在异步 tick 中更稳定） |
| `apps/gui/src/components/VirtualTable.tsx` | 移除行上 `contain:"strict"` 属性（`position:absolute` + `transform` 已提供独立渲染上下文） |
| `apps/gui/src/lib/useVirtualScroll.test.tsx` | 3 个测试改为 async 等待 `createEffect` 异步时机 |

### 核心改动

```ts
// 新增 _lastLoadedEnd 追踪
if (loadedEnd !== _lastLoadedEnd) {
  _rangeFirst = -1;  // 清除 range 缓存
  _rangeLast = -1;
  _lastLoadedEnd = loadedEnd;
}
```

## 验证

- 9 个 unit tests 全部通过
- 手动测试：页面加载后首屏文本正常显示，滚动、搜索、排序均正常
