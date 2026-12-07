# VirtualListPage — 通用虚拟列表页面组件

## 目标

将 `apps/gui/src/routes/hrlog.tsx` 和 `apps/gui/src/routes/eventviewer.tsx` 中重复的虚拟滚动页面样板代码抽取为通用 `VirtualListPage` 组件，消除 ~120 行/路由的重复代码，统一页面布局。

## 范围（Pattern 2 虚拟滚动表）

仅覆盖上述两个路由中「自定义虚拟滚动表」的模式。不包括：

- `CsvListShell` + `VirtualTable` 的 CSV 字符串表（Pattern 1）——后续可考虑对齐
- `evidence.tsx` / `sysinfo.tsx` 中的简单分页表（Pattern 3）

## 接口设计

```typescript
interface VirtualListPageProps<T> {
  // ———— 页面头部 ————
  title: string | JSX.Element;
  subtitle?: string | JSX.Element;

  // ———— 数据 ————
  rows: Accessor<readonly T[]>;    // 已加载的行
  total: Accessor<number>;         // 总行数

  // ———— 加载/错误状态 ————
  loading: Accessor<boolean>;
  initialLoading?: Accessor<boolean>;  // 首次加载（居中 spinner）
  error?: Accessor<string | null>;     // 错误信息

  // ———— 虚拟滚动参数 ————
  rowHeight?: number;                   // 默认 35
  rowOverscan?: number;                 // 默认 15
  onNeedMoreRows?: (fromIndex: number) => void;
  scrollKey?: Accessor<unknown>;        // 变化时滚到顶部

  // ———— 表格渲染 ————
  headerCells: Accessor<JSX.Element[]> | JSX.Element[];
  gridTemplate: Accessor<string> | string;
  rowRender: (row: T, index: number) => JSX.Element;

  // ———— 行交互 ————
  selectedKey?: Accessor<unknown>;      // 当前选中行标识，用于高亮
  onRowClick?: (row: T, index: number) => void;

  // ———— 详情面板（表格下方，可折叠/固定高度） ————
  detailPanel?: Accessor<JSX.Element> | JSX.Element;
  detailPanelMinHeight?: string;        // 默认 "0"

  // ———— 无数据回退 ————
  emptyMessage?: string | JSX.Element;  // 默认 "暂无数据"

  // ———— 底部状态栏 ————
  footer?: Accessor<JSX.Element> | JSX.Element;  // 始终显示

  // ———— 筛选区域（渲染在 header 内表格上方） ————
  children?: JSX.Element;
}
```

## 布局结构

```
┌─────────────────────────────────────┐
│ [shrink-0] Page Header              │
│  ┌─ title / subtitle ─────────────┐ │
│  │                                 │ │
│  ├─ children (filter area) ───────┤ │
│  │  (EventViewerLevelBar,          │ │
│  │   EventViewerChannelSelect,     │ │
│  │   GlobalSearchBar, …)           │ │
│  └─────────────────────────────────┘ │
├─────────────────────────────────────┤
│ [flex-1 overflow-hidden] Main       │
│  ┌─ Scroll Container ────────────┐  │
│  │  ┌─ Sticky Header (grid) ───┐ │  │
│  │  │  custom headerCells      │ │  │
│  │  └──────────────────────────┘ │  │
│  │  ┌─ Virtual Body ───────────┐ │  │
│  │  │  position:relative       │ │  │
│  │  │  ┌─ absolute rows ──┐   │ │  │
│  │  │  │ custom rowRender │   │ │  │
│  │  │  └──────────────────┘   │ │  │
│  │  └──────────────────────────┘ │  │
│  │  ┌─ Bottom Loading ────────┐  │  │
│  │  │  (spinner when loading)  │  │  │
│  │  └──────────────────────────┘  │  │
│  └────────────────────────────────┘  │
│  ┌─ Detail Panel (optional) ───────┐ │
│  │  (custom detailPanel)           │ │
│  └──────────────────────────────────┘ │
├─────────────────────────────────────┤
│ [shrink-0] Footer (always visible)  │
│  显示 {loaded} / {total} 条         │
└─────────────────────────────────────┘
```

## 内部状态管理

组件接管以下全部 boilerplate，路由不再需要：

```typescript
function VirtualListPage<T>(props: VirtualListPageProps<T>) {
  const [shellRef, setShellRef] = createSignal<HTMLDivElement | undefined>();

  // Virtualizer 实例
  const virtualizer = useVirtualScroll({
    containerRef: shellRef,
    rowCount: () => props.total(),
    loadedCount: () => props.rows().length,
    rowHeight: props.rowHeight ?? 35,
    overscan: props.rowOverscan ?? 15,
    onNeedMoreRows,
    scrollKey: props.scrollKey,
  });

  // 容器出现后重新测量
  createEffect(() => {
    const el = shellRef();
    const hasRows = props.rows().length > 0;
    if (el && hasRows) virtualizer.measure();
  });

  // Virtual items memo
  const virtualItems = createMemo(() => {
    virtualizer.itemsVersion();
    void props.total();
    void props.rows.length;
    return virtualizer.getVirtualItems().map((r) => ({ ...r }));
  });

  const totalSize = createMemo(() => virtualizer.getTotalSize());
  // ... 渲染
}
```

## 渲染逻辑优先级

1. `initialLoading` → 居中 spinner（跳过所有其他状态）
2. `error()` 且非 loading → 错误 alert
3. `total() === 0` 且非 loading → emptyMessage
4. 正常表格渲染（header + virtual body + footer）

## 各路由迁移后结构预估

### hrlog.tsx 迁移后
```
title="安全日志"
subtitle="展示 HrLog 安全日志"
filter children: group pills + fname pills + time presets + 搜索框
headerCells: 4 列 (时间/类别/功能/摘要)
rowRender: HrLogEventRow 的 4 列渲染
selectedKey: selectedEventId
detailPanel: attack-chain tree / key-value grid
```

### eventviewer.tsx 迁移后
```
title="事件查看器"
subtitle="展示 EVTX 事件"
filter children: Presets + LevelBar + ChannelSelect + 时间范围 + GlobalSearchBar
headerCells: 11 列
rowRender: EvtxEvent 的 11 列渲染
selectedKey: record_id + file_name 复合
detailPanel: EventViewerDetail
```

## 文件路径

- `apps/gui/src/components/VirtualListPage.tsx` — 组件实现 ✓
- `apps/gui/src/components/VirtualListPage.test.tsx` — 12 个测试 ✓
- `apps/gui/src/routes/hrlog.tsx` — 已迁移（-110 行） ✓
- `apps/gui/src/routes/eventviewer.tsx` — 已迁移（-120 行） ✓

## 迁移结果

- `hrlog.tsx` 从 ~750 行 → ~390 行（移除 virtualizer boilerplate、页面布局、空状态/错误/加载状态、footer）
- `eventviewer.tsx` 从 ~560 行 → ~300 行（同上）
- 两个路由数据查询逻辑、筛选 UI、详情面板完全保留，100% 测试通过

## 后续可做

- CsvListShell 后续能否迁移使用 VirtualListPage 的内部布局（统一两个抽象层）——留待后续
- 默认 footer 文案是否要可定制——当前硬编码 `显示 {loaded} / {total} 条`，可通过 `footer` prop 覆写
