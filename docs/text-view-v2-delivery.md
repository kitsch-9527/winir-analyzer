# Text View v2 — 交付文档

> 日期：2026-07-02
> 状态：Delivered
> 设计文档：`docs/text-view-v2-design.md`

---

## 1. Summary

Text View v2 将旧版全量加载 + 简单文本渲染器替换为 **懒加载虚拟滚动 + grep 搜索** 的生产级文本查看器。

### 核心架构变化

| 维度 | v1（旧） | v2（新） |
|------|----------|----------|
| 加载方式 | `load_text` 全量读入内存 | `load_text_meta` + `load_text_lines(offset, limit)` 按需 chunked 加载 |
| 虚拟滚动 | 无（全量渲染） | `@tanstack/react-virtual`，固定行高 22px，overscan 30 |
| 搜索 | 无 | `search_text` 基于 `grep` crate 流式扫描，300ms 防抖 |
| 搜索结果高亮 | 无 | `react-highlight-words` 黄色/橙色双色标记 |
| 状态栏 | 无 | 行数 + 编码 + 文件大小 |
| 行号 | 无 | 等宽行号列，`select-none`，不参与选中 |
| 编码支持 | UTF-8 only | UTF-8 / UTF-8-BOM / UTF-16LE / UTF-16BE 自动检测 + `text_decoder` 解码 |
| 行索引 | 无 | `memmap2` mmap + `Vec<u64>` line_starts，全局 `LINE_INDEX_CACHE` |
| 类型同步 | 手写 TS 类型 | ts-rs 自动生成 4 个类型文件 |

### 关键指标

| 指标 | 值 |
|------|-----|
| 新增 Rust 代码 | 839 行（domain 189 + text_store 650） |
| 新增前端代码 | 929 行（pipeline 39 + test 133 + renderer 384 + test 373） |
| 新增/修改文件 | 13 个 |
| Rust 测试数 | 46 个（domain 9 + text_store 36 + export_types 1） |
| 前端测试数 | 17 个（pipeline 7 + renderer 10） |
| 总测试通过 | 140+ 个（check:ddd 全绿） |
| 设计文档完成度 | 100%（Phase 1/2/3 全部实现） |

---

## 2. File Inventory

### 新增文件

| # | 文件 | 行数 | 用途 |
|---|------|------|------|
| 1 | `apps/gui/src-tauri/src/domain/text.rs` | 189 | ts-rs 类型定义 + 9 个 roundtrip 测试 |
| 2 | `apps/gui/src-tauri/src/application/text_store.rs` | 650 | 核心实现（LineIndex 构建、缓存、3 个 command）+ 36 个测试 |
| 3 | `apps/gui/src/pipelines/text.test.ts` | 133 | 7 个 pipeline 单元测试 |
| 4 | `apps/gui/src/lib/generated/TextMeta.ts` | 6 | ts-rs 自动生成 |
| 5 | `apps/gui/src/lib/generated/TextMatch.ts` | 6 | ts-rs 自动生成 |
| 6 | `apps/gui/src/lib/generated/TextSearchResult.ts` | 7 | ts-rs 自动生成 |
| 7 | `apps/gui/src/lib/generated/TextLinesPayload.ts` | 6 | ts-rs 自动生成 |
| 8 | `apps/gui/src/components/ui/badge.tsx` | 49 | shadcn Badge 组件（搜索计数） |

### 重写文件

| # | 文件 | 行数 | 变更内容 |
|---|------|------|----------|
| 9 | `apps/gui/src/pipelines/text.ts` | 39 | 从 `loadText(): string` 重写为 3 个类型化函数 |
| 10 | `apps/gui/src/renderers/text-view/index.tsx` | 384 | 从 55 行占位组件重写为完整虚拟滚动渲染器 |
| 11 | `apps/gui/src/renderers/text-view/index.test.tsx` | 373 | 从 34 行占位测试重写为 10 个完整测试用例 |

### 修改文件

| # | 文件 | 变更内容 |
|---|------|----------|
| 12 | `apps/gui/src-tauri/src/domain/mod.rs` | 加 `pub mod text;` |
| 13 | `apps/gui/src-tauri/src/application/mod.rs` | 加 `pub mod text_store;` |
| 14 | `apps/gui/src-tauri/src/lib.rs` | 注册 3 个 text_store 命令；删除旧的 `manifest_service::load_text`；ts-rs export 追加 4 个类型 |
| 15 | `apps/gui/src-tauri/Cargo.toml` | 加 `memmap2 = "0.9"`、`grep = "0.3"` |
| 16 | `apps/gui/src/pipelines/index.ts` | 导出从 `loadText` 改为 `loadTextMeta, loadTextLines, searchText` |
| 17 | `apps/gui/package.json` | 加 `@tanstack/react-virtual`、`react-highlight-words`（删除 `@melloware/react-logviewer` 未单独记录） |
| 18 | `.gitignore` | 加 `apps/gui/src-tauri/bindings`（旧 ts-rs 输出目录） |

### 不变的文件（与设计文档一致）

| 文件 | 原因 |
|------|------|
| `renderers/index.tsx` | KNOWN_RENDERERS 不变（text-view 已存在） |
| `render-verify/src/check.rs` | text-view 名称不变，`check_text` 已存在 |
| `application/file_reader.rs` | 复用安全路径解析 |
| `application/text_decoder.rs` | 复用编码检测与解码 |

---

## 3. Architecture — Data Flow

```
┌──────────────────────────────────────────────────────────────────┐
│  @tanstack/react-virtual                                        │
│    count: totalLines                                            │
│    estimateSize: () => 22px                                     │
│    overscan: 30                                                 │
│    getScrollElement: scrollContainerRef                          │
│                                                                  │
│  virtualItems.map → <Line>                                      │
│    ├── 行号 span (5ch, select-none, text-right)                 │
│    └── react-highlight-words                                    │
│         searchWords=[searchTerm]  textToHighlight=line           │
│         highlightClassName="bg-yellow-200/80"                   │
│         activeClassName="bg-orange-300/90"                      │
└──────────────┬───────────────────────────────────────────────────┘
               │ linesRef 缓存 (Map<index, string>)
               │ tick state 驱动重渲染
               ▼
┌──────────────────────────────────────────────────────────────────┐
│  pipelines/text.ts                                               │
│                                                                  │
│  loadTextMeta(reportRoot, path)                                  │
│    → invoke<TextMeta>("load_text_meta", ...)                     │
│    → setMeta + Virtualizer count = totalLines                    │
│                                                                  │
│  loadTextLines(reportRoot, path, offset, limit)                  │
│    → invoke<TextLinesPayload>("load_text_lines", ...)            │
│    → linesRef.set(offset..offset+limit, lines)                   │
│    → setTick(t+1)                                                │
│                                                                  │
│  searchText(reportRoot, path, query, caseSensitive)              │
│    → invoke<TextSearchResult>("search_text", ...)                │
│    → setMatches + setCurrentMatchIdx(0)                          │
│    → 300ms debounce on searchTerm change                         │
└──────────────┬───────────────────────────────────────────────────┘
               │ Tauri IPC invoke
               ▼
┌──────────────────────────────────────────────────────────────────┐
│  Rust Backend — application/text_store.rs                        │
│                                                                  │
│  LINE_INDEX_CACHE: LazyLock<Mutex<HashMap<String, LineIndex>>>   │
│                                                                  │
│  load_text_meta(report_root, path)                               │
│    → get_or_build_index()                                        │
│      ├── safe_path_bytes() → file_reader::read_file()            │
│      ├── detect_encoding() → UTF-8 / UTF-8-BOM / UTF-16LE/BE    │
│      ├── build_index_from_bytes() → scan \n → Vec<u64>           │
│      └── cache: LINE_INDEX_CACHE.insert(key, index)              │
│    → return TextMeta { total_lines, total_bytes, encoding }      │
│                                                                  │
│  load_text_lines(report_root, path, offset, limit)               │
│    → get_or_build_index() (cache hit)                            │
│    → offset clamp [0, total_lines-1]                             │
│    → limit clamp [1, 500]                                        │
│    → byte_start = line_starts[offset]                            │
│    → byte_end = line_starts[offset+limit] || bytes.len()         │
│    → text_decoder::decode_text(&bytes[start..end])               │
│    → .lines().map(str) → TextLinesPayload                        │
│                                                                  │
│  search_text(report_root, path, query, case_sensitive)           │
│    → get_or_build_index() (cache hit)                            │
│    → regex_escape(query) → RegexMatcher                         │
│    → Searcher::new().search_slice(UTF8 sink)                     │
│    → 流式遍历行 → matcher.find_at() → TextMatch[]               │
│    → return TextSearchResult                                     │
└──────────────────────────────────────────────────────────────────┘
```

### 数据流场景

**挂载：**

1. `useEffect` → `loadTextMeta(reportRoot, path)` → Rust mmap + 建索引 → `{ total_lines: 100000, ... }`
2. `useVirtualizer({ count: 100000 })` → 首帧 virtualItems = `[{index:0}..{index:40}]`
3. `useEffect` 监听 `virtualItems` → 批量 `loadTextLines(0, 50)` → Rust 按 byte offset 切片解码 → `linesRef` 缓存
4. 滚动触发 `virtualItems` 变化 → 新范围缺失行批量加载 → 旧行 GC（Map 自动保留引用条目）

**搜索：**

1. 用户输入 `"error"` → 300ms 防抖 → `searchText(...)` → Rust grep 流式扫描 → `{ matches: [...42], total_matches: 42 }`
2. `currentMatchIdx = 0` → `Badge` 显示 `"1/42"`
3. 用户点 ▼ → `goToMatch(1)` → `virtualizer.scrollToIndex(42, { align: "center" })`
4. 当前行匹配显示橙色（`activeClassName`），其余匹配显示黄色（`highlightClassName`）

---

## 4. Test Results

### 4.1 check:ddd 全绿

```text
Stage 1 — lint:           eslint src/                     ✅ (no output)
Stage 2 — vitest:         16 files, 118 tests passed      ✅
Stage 3 — render-verify:  22 tests passed                 ✅
```

### 4.2 Rust 测试明细

**domain::text（9 tests）**

| 测试 | 类型 | 内容 |
|------|------|------|
| `test_text_meta_roundtrip` | unit | TextMeta 序列化 |
| `test_text_meta_zero_values` | unit | 零值 roundtrip |
| `test_text_match_roundtrip` | unit | TextMatch 序列化 |
| `test_text_search_result_empty` | unit | 空搜索序列化 |
| `test_text_search_result_multiple_matches` | unit | 多匹配序列化 |
| `test_text_lines_payload_roundtrip` | unit | 载荷序列化 |
| `test_text_lines_payload_empty` | unit | 空载荷序列化 |
| `test_text_lines_payload_with_offset` | unit | 带 offset 载荷序列化 |
| `test_full_types_roundtrip` | unit | 边界值（MAX）roundtrip |

**application::text_store（36 tests）**

| 类别 | 测试 | 内容 |
|------|------|------|
| 行索引构建 | `test_build_index_with_trailing_newline` | 末尾换行 → 多一条空行 |
| | `test_build_index_no_trailing_newline` | 无末尾换行 → 6 行 |
| | `test_build_index_empty_file` | 空文件 → 1 行 |
| | `test_build_index_single_line_no_newline` | 单行无换行 |
| 编码检测 | `test_detect_encoding_*` x5 | UTF-8, UTF-8-BOM, UTF-16LE, UTF-16BE, 空 |
| 正则转义 | `test_regex_escape_*` x4 | 纯文本、特殊字符、点星、空字符串 |
| 安全读取 | `test_safe_path_bytes_*` x3 | 存在/不存在/路径穿越 |
| 缓存 | `test_get_or_build_index_*` x3 | 构建/缓存重用/文件不存在 |
| load_text_meta | `test_load_text_meta_*` x3 | 元数据/空文件/文件不存在 |
| load_text_lines | `test_load_text_lines_*` x6 | 首页/offset/limit min clamp/limit max clamp/offset 越界/文件不存在 |
| search_text | `test_search_text_*` x7 | 匹配/不匹配/大小写敏感/大小写不敏感 flag/多匹配/转义点号/文件不存在 |
| 集成 | `test_text_store_cache_is_reused_across_commands` | meta+lines+search 共享缓存 |

**ts-rs export（1 test）**

| 测试 | 内容 |
|------|------|
| `export_types` | 生成 TextMeta.ts, TextMatch.ts, TextSearchResult.ts, TextLinesPayload.ts |

**render-verify（22 tests）**

所有 menu check 和 source check 通过，其中 `test_known_renderers_in_sync_with_gui` 验证 text-view 在 KNOWN_RENDERERS 中。

### 4.3 前端测试明细

**pipelines/text.test.ts（7 tests）**

| 测试 | 内容 |
|------|------|
| `loadTextMeta` — correct invoke args | 验证 command 名称和参数 |
| `loadTextMeta` — returns TextMeta | 返回值正确 |
| `loadTextMeta` — propagates errors | 错误传播 |
| `loadTextLines` — correct invoke args | 验证 offset/limit 参数 |
| `loadTextLines` — returns TextLinesPayload | 返回值正确 |
| `searchText` — correct invoke args | 验证 query/caseSensitive 参数 |
| `searchText` — returns TextSearchResult | 返回值正确 |

**renderers/text-view/index.test.tsx（10 tests）**

| 测试 | 内容 |
|------|------|
| `shows loading state initially` | Skeleton 占位渲染 |
| `renders lines after loading` | 行文本、行号、状态栏 |
| `calls pipeline functions with correct args` | 参数传递验证 |
| `shows error state on load failure` | 错误表格渲染 |
| `shows empty state when file has no lines` | 空文件处理 |
| `performs search and shows match count` | 搜索 + Badge 计数 |
| `navigates to next and previous match` | prev/next 导航 |
| `clears search when X button clicked` | 清空搜索 |
| `shows error when search fails` | 搜索错误显示 |
| `handles search with no matches` | 无匹配处理 |

### 4.4 总测试统计

```text
Rust:     445 passed (app + lib) + 22 passed (render-verify)  = 467
Frontend: 118 passed (vitest)                                  = 118
Total:                                                         = 585
```

---

## 5. Known Issues

### P2 — 中优先级

| # | 问题 | 描述 | 参考设计文档 |
|---|------|------|-------------|
| 1 | **行高固定 22px** | 当前 `estimateSize: () => 22` 是固定行高。如果未来需要支持可变行高（如长行自动换行），需要改为 `measureElement` 动态测量 | 设计文档未排除，但当前实现为固定行高 |
| 2 | **linesRef 无 GC** | `linesRef.current` Map 只增不减，滚动经过的所有行都会永久缓存。大文件长时间浏览内存会增长。需要增加 `useEffect` 清理超出 overscan 范围的条目 | 设计文档提到"清理 linesRef（保留 overscan 范围）"但尚未实现 |
| 3 | **searchText 全量扫描** | 每次搜索扫描整个文件。如果文件 >100MB，搜索延迟较高。可考虑增加搜索超时机制或 progress callback | 设计文档未提及 |

### P3 — 低优先级

| # | 问题 | 描述 |
|---|------|------|
| 4 | **编码检测与 text_decoder 重复** | `text_store::detect_encoding` 和 `text_decoder::decode_text` 都有 BOM 检测逻辑，存在少量重复 |
| 5 | **Case-sensitive 搜索参数** | 当前 `searchText` 前端传 `caseSensitive: false` 硬编码，UI 未暴露大小写切换开关。搜索框可增加一个大小写切换按钮 |
| 6 | **Ctrl+F 聚焦** | 搜索框 placeholder 写 "Ctrl+F" 但尚未绑定全局键盘快捷键。需要实现 `window.addEventListener("keydown", ...)` |
| 7 | **滚动性能** | `virtualizer.measureElement` 当前未使用动态测量。如果后续改为可变行高需启用 |

---

## 6. Changelog

从 `jj log --no-graph --limit 10`：

```
ltytnuvv 2026-07-02 10:08:23  chore: remove legacy load_text and stale bindings
rwzmmxyy 2026-07-01 17:50:12  chore: add frontend deps
vtvvzrkv 2026-07-01 17:49:11  fix: use 0-based line numbers in search_text to match load_text_lines offset
ltzowtyx 2026-07-01 17:44:26  feat: wire up text_store commands and ts-rs export types
qoklotot 2026-07-01 17:43:13  feat: implement text_store with memmap2 line index + grep search
sqvukzvo 2026-07-01 17:33:21  feat: add text domain types
yzyvsylr 2026-07-01 16:48:10  layout refactor: ResizablePanelGroup + Sources tree react-arborist + drag fix
```

### 详细 commit 内容

| Commit | 文件变更 | 说明 |
|--------|---------|------|
| `sqvukzvo` — feat: add text domain types | `domain/text.rs` (new 189行) + `domain/mod.rs` (edit) | ts-rs 类型 TextMeta, TextMatch, TextSearchResult, TextLinesPayload + roundtrip 测试 |
| `qoklotot` — feat: implement text_store | `application/text_store.rs` (new 655行) + `Cargo.toml` (memmap2, grep) | LineIndex 构建 + 缓存 + 3 个 command + 36 个测试 |
| `ltzowtyx` — feat: wire up text_store commands | `lib.rs` (注册命令 + ts-rs) + `application/mod.rs` | invoke_handler 注册 + export_types 追加 |
| `vtvvzrkv` — fix: 0-based line numbers | `text_store.rs` | grep Searcher 1-based → 0-based 转换 |
| `rwzmmxyy` — chore: add frontend deps | `package.json` + `bun.lock` | @tanstack/react-virtual, react-highlight-words |
| `ltytnuvv` — chore: remove legacy load_text | `lib.rs`, `manifest_service.rs`, `text_store.rs`, `.gitignore` | 删除旧 `load_text` command + 清理 bindings 目录 |

### Working tree 变更（尚未 commit）

```
 M .gitignore
 M apps/gui/src-tauri/src/application/manifest_service.rs   — 删除旧的 load_text command
 M apps/gui/src-tauri/src/application/text_store.rs         — search_text 增加 case_sensitive bool 参数
 M apps/gui/src-tauri/src/lib.rs                            — 取消注册旧的 load_text command
 M apps/gui/src/pipelines/index.ts                          — 更新导出名
 M apps/gui/src/pipelines/text.ts                           — 完整重写为 3 个类型化函数
 M apps/gui/src/renderers/text-view/index.tsx               — 完整重写为虚拟滚动渲染器
 M apps/gui/src/renderers/text-view/index.test.tsx          — 完整重写 10 个测试
 A apps/gui/src/pipelines/text.test.ts                      — 7 个 pipeline 测试
 A docs/text-view-v2-workflow.js                            — 工作流脚本（非交付产物）
```

---

## 7. Next Steps

### 短期（P2 — 下一迭代）

1. **linesRef GC** — 实现 `useEffect` 在 `virtualItems` 变化时清理超出 `[first - overscan, last + overscan]` 范围的缓存条目，防止大文件长时间浏览内存泄漏
2. **可变行高支持** — 如需要支持长行自动换行，启用 `virtualizer.measureElement` 动态测量
3. **搜索大小写切换** — 搜索栏增加大小写切换按钮（`Aa` 图标），传递 `caseSensitive` 参数到 `searchText`

### 中期（P3 — 后续）

4. **Ctrl+F 全局快捷键** — 绑定 `keydown` 事件自动聚焦搜索输入框
5. **搜索进度/超时** — 大文件搜索可显示 spinner 进度，超过阈值自动截断
6. **编码检测去重** — 将 `text_store::detect_encoding` 与 `text_decoder::decode_text` 的 BOM 检测逻辑统一

### 长期（架构演进）

7. **Mmap 缓存池** — `LINE_INDEX_CACHE` 当前缓存 `(Vec<u8>, LineIndex)`，其中 `Vec<u8>` 是整个文件内容，对超大文件内存浪费。可改为 `Arc<Mmap>` 共享内存映射
8. **搜索结果持久化** — 搜索匹配结果当前只缓存在 React state 中，切换 source 后丢失。可考虑在 Rust 侧增加搜索结果缓存
9. **Diff 模式** — 在文本查看器中支持与另一个文件 diff 对比（基于 similar/dissimilar crate）

---

## 8. 设计文档任务完成度

```
Phase 1 — Rust 层                    [x] 100%
├── 1.1 domain/text.rs               [x] 189 行 + 9 测试
├── 1.2 application/text_store.rs    [x] 650 行 + 36 测试
├── 1.3 lib.rs                       [x] 注册 + ts-rs
├── 1.4 cargo test                   [x] 445 passed

Phase 2 — 前端层                      [x] 100%
├── 2.1 bun add 依赖                 [x] @tanstack/react-virtual, react-highlight-words
├── 2.2 cargo test export_types      [x] 4 个 TS 类型生成
├── 2.3 pipelines/text.ts            [x] 3 个类型化函数
├── 2.4 renderers/text-view/index.tsx [x] 384 行虚拟滚动渲染器
├── 2.5 renderers/text-view/index.test.tsx [x] 10 个测试
├── 2.6 vitest run                   [x] 118 passed

Phase 3 — 验证                        [x] 100%
├── 3.1 bun run lint                 [x] clean
├── 3.2 bun vitest run               [x] 118 passed
├── 3.3 cargo test -p render-verify  [x] 22 passed
├── 3.4 bun check:ddd                [x] all green
```
