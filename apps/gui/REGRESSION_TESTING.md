# 回归测试流程说明

三层回归测试架构，覆盖排序/搜索/过滤的核心交互路径。

## 测试层级

```
Level 1 — 纯单元测试        bun:test      144 测试  零 DOM，<100ms
Level 2 — 组件测试          vitest          4 测试  jsdom，~3s
Level 3 — 端到端测试        Playwright     12 测试  Chromium，~30s
```

---

## Level 1：纯单元测试

### 运行

```bash
cd apps/gui
bun test src/lib/
```

### 覆盖范围

| 模块 | 测试数 | 覆盖函数 |
|------|--------|---------|
| `src/lib/driverCompare.test.ts` | 26 | `compareDriverCells`, `parseNumericCell`, `driverNumericColumnKey`, `parseDriverCellNumber` |
| `src/lib/processCompare.test.ts` | 48 | `compareProcessCells`, `parseHumanSizeToBytes`, `memoryColumnSortBytes`, `formatCellForDisplay`, `MEMORY_KEYS` 等 |
| `src/lib/netCompare.test.ts` | 31 | `compareNetCells`, `parseNumericCell` |
| `src/lib/tableFilter.test.ts` | 32 | 已有列过滤逻辑 |
| `src/lib/csvParser.test.ts` | 7 | 已有 CSV 解析逻辑 |

### 关键测试点

- **数字列排序**：逗号千分位（`"1,024"`）、人类可读大小（`"384 MiB"`）、去 `%`（`"12.5%"`）
- **边界值**：空字符串、NaN、非法输入均排在有效值之后
- **纯文本排序**：`localeCompare` + `numeric: true` + `sensitivity: "base"`

### 无 DOM 依赖

这些测试不依赖任何 DOM 环境，直接使用 `bun:test` 运行。如果 CI 中测试失败，优先排查排序比较函数的逻辑变更。

---

## Level 2：组件测试

### 运行

```bash
cd apps/gui
bunx vitest run --config vitest.config.ts
```

### 覆盖范围

| 测试文件 | 测试数 | 测试场景 |
|----------|--------|---------|
| `src/components/VirtualTable.test.tsx` | 4 | 基础渲染、排序后数据立即更新、搜索过滤、匹配行高亮 |

### 关键测试点

**排序后数据立即更新**（本次修复的核心回归）：

```ts
// 模拟排序后的数据重排
setRows(reversedRows);
// 验证新数据立即出现，无需滚动
expect(container.textContent).toContain("Sorted First");
```

### 环境要求

- `happy-dom` 提供 DOM 环境
- `@tanstack/solid-virtual` 被 mock（避免需要真实滚动容器尺寸）
- `Element.prototype.getBoundingClientRect` 被 mock（返回固定尺寸 1200x800）

### 常见故障

**测试失败——渲染行数为 0：**
- 确认 `getBoundingClientRect` mock 正确提供了 `height: 800`
- 检查 virtualizer mock 的 `getVirtualItems()` 是否返回了正确数量的虚拟条目

**测试失败——搜索高亮未出现：**
- 检查 `searchTerm` prop 是否正确传入
- 确认 `rowMatchesSearch` 的匹配逻辑与组件一致（`.toLowerCase().includes()`）

---

## Level 3：端到端测试

### 运行

```bash
cd apps/gui
bun run test:e2e
```

### 覆盖范围

每个列表页（driverlist / processlist / netlist）各 4 个测试：

| 测试 | 操作 | 验证点 |
|------|------|--------|
| **排序** | 依次点击表头 | `◇` → `▲`（asc） → `▼`（desc） |
| **全局搜索** | 搜索框输入关键词，等待 600ms | 匹配行出现 `<mark>` 高亮 |
| **搜索 + 排序** | 搜索后点击表头排序 | 排序指示器 + 高亮同时存在 |
| **列过滤 + 排序** | 打开过滤弹窗 → 选择列 → 勾选 → 确认 → 排序 | 过滤后的数据按排序显示 |

### 架构

```
Playwright test
  ↓  page.addInitScript()
Tauri IPC mock（替换 window.__TAURI_INTERNALS__）
  ↓
vinxi dev server（由 Playwright webServer 自动启动）
  ↓
Chromium browser
```

### Tauri IPC Mock

`e2e/tauri-mock.ts` 拦截所有 Tauri IPC 调用：

| IPC 命令 | Mock 行为 |
|---------|----------|
| `get_app_config` | 返回空配置 |
| `plugin:fs\|read_file` | 返回嵌在测试中的 CSV 测试数据 |
| `sort_rows` | 客户端快速排序（模拟后端排序结果） |
| `plugin:path\|*` | 返回空路径 |
| `cache_csv` | 空操作 |

### 测试数据

每个 spec 文件内嵌了该页面专用的 CSV 测试数据：

- `driverlist`：8 行 × 8 列（含大小、pid、模块名等）
- `processlist`：8 行 × 8 列（含内存、CPU、PID 等）
- `netlist`：8 行 × 6 列（含端口、协议、状态等）

### 配置

`e2e/playwright.config.ts`：

```ts
webServer: {
  command: 'bun run build && bun run start',  // CI 模式
  port: 3000,
  reuseExistingServer: !process.env.CI,
}
```

开发环境：先手动启动 `bun run dev`，然后将 `reuseExistingServer` 设为 `true`。

---

## CI 集成

`.github/workflows/test.yml` 在 push / PR 到 `main` 时触发，三个 job 并行运行：

```yaml
unit:        bun test src/lib/                    # ~10s
component:   bunx vitest run                      # ~30s
e2e:         bunx playwright install + test:e2e    # ~60s
```

### 本地模拟 CI

```bash
# 全量测试
bun test src/lib/ && bunx vitest run && bun run test:e2e

# 单独层级
bun test src/lib/                    # 仅单元
bunx vitest run                      # 仅组件
bun run test:e2e                     # 仅 E2E
```

---

## 故障排除

### 测试失败 → 诊断流程

1. 确认是哪个层级的测试失败
2. 检查失败的测试名称，定位到具体模块
3. 使用 `bun test --preload <file>` 或 `vitest --reporter verbose` 获取详细输出
4. 如果是排序逻辑失败，检查 `driverCompare.ts` / `processCompare.ts` / `netCompare.ts` 中的比较函数
5. 如果是组件渲染失败，检查 `VirtualTable.test.tsx` 中的 mock 是否过期
6. 如果是 E2E 失败，检查 Tauri mock 是否覆盖了所有 IPC 调用

### 常见问题

**新增页面需要添加测试：**
1. 在 `src/lib/` 中添加排序比较函数和单元测试
2. 在 `src/components/VirtualTable.test.tsx` 中添加新的渲染场景
3. 在 `e2e/` 中添加新的 spec 文件
4. 在 spec 文件中嵌入该页面的 CSV 测试数据和 Tauri mock handler
5. CI 配置自动发现新测试文件（glob 匹配）

**依赖更新导致 mock 失效：**
- 如果 `@tanstack/solid-virtual` API 变化，更新 `VirtualTable.test.tsx` 中的 mock
- 如果 Tauri IPC 新增命令，更新 `tauri-mock.ts` 添加对应 handler

---

## 附录：测试文件索引

```
apps/gui/src/lib/
├── driverCompare.ts / .test.ts
├── processCompare.ts / .test.ts
├── netCompare.ts / .test.ts
├── tableFilter.ts / .test.ts        (已有)
└── csvParser.ts / .test.ts          (已有)

apps/gui/src/components/
├── VirtualTable.tsx                 (已修复)
└── VirtualTable.test.tsx            (新增)

apps/gui/e2e/
├── playwright.config.ts
├── tauri-mock.ts
├── driverlist.spec.ts
├── processlist.spec.ts
└── netlist.spec.ts

.github/workflows/
└── test.yml                         (新增)
```
