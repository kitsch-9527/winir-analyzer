# Text View v2 — 完整实现计划

> 日期：2026-07-01
> 状态：待实现
> 参考：stardustai/dataset-viewer（`@tanstack/react-virtual` + chunked loading）

---

## 1. 架构总览

```
┌─── Frontend (tsx) ─────────────────────────────────────────────┐
│                                                                │
│  <TextViewRenderer>                                            │
│   ├── <SearchBar>            shadcn Input + Button + Badge     │
│   │    ├── Input[type=search]       Ctrl+F 自动聚焦            │
│   │    ├── Badge                     "3/42 matches"            │
│   │    └── Button(icon)             ▲ ▼  prev / next          │
│   │                                                                │
│   ├── <div ref=containerRef>  ↕ overflow-hidden, flex-1       │
│   │    └── @tanstack/react-virtual                             │
│   │         ├── Virtualizer({ count: totalLines, ... })        │
│   │         └── virtualItems.map → <Line>                     │
│   │              ├── <span> 行号（固定宽，选择禁用）           │
│   │              └── <react-highlight-words>                   │
│   │                   └── searchWords=[query]                  │
│   │                      textToHighlight=lineText              │
│   │                                                                │
│   └── <StatusBar>           shadcn 文字                        │
│        └── "共 42,195 行  |  UTF-8  |  2.3 MB"                │
│                                                                │
│  ┌── pipelines/text.ts ──────────────────────────────────────┐ │
│  │  loadTextMeta() → invoke("load_text_meta")                 │ │
│  │  loadTextLines(offset, limit) → invoke("load_text_lines")  │ │
│  │  searchText(query) → invoke("search_text")                 │ │
│  └────────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────┘
         ▲ invoke (tauri IPC)
         │
┌─── Rust Backend ───────────────────────────────────────────────┐
│                                                                │
│  text_store.rs                                                 │
│   ├── load_text_meta                                           │
│   │    → mmap 文件 → 扫 \n 建行索引 → 返回 TextMeta           │
│   │    → 缓存 LineIndex 到 HashMap<path, LineIndex>            │
│   │                                                             │
│   ├── load_text_lines(offset, limit)                            │
│   │    → 取 LineIndex → line_starts[offset] → byte offset      │
│   │    → mmap[offset..end] → decode → split → Vec<String>      │
│   │    → 返回 TextLinesPayload                                  │
│   │                                                             │
│   └── search_text(query, case_sensitive)                        │
│        → grep::Searcher 流式扫描 mmap                           │
│        → 逐行匹配 → (line, col_start, col_end)                  │
│        → 返回 TextSearchResult                                  │
│                                                                │
│  text_decoder.rs（复用）                                        │
│  file_reader.rs（复用）                                         │
└─────────────────────────────────────────────────────────────────┘
```

---

## 2. Rust 层详细设计

### 2.1 Domain 类型 — `domain/text.rs`

```rust
use serde::{Serialize, Deserialize};
use ts_rs::TS;

/// 文本文件的元信息
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TextMeta {
    pub total_lines: u64,       // 总行数
    pub total_bytes: u64,       // 文件总字节数
    pub encoding: String,       // 检测到的编码（"UTF-8" / "UTF-16LE" / etc）
}

/// 单个搜索结果匹配位置
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TextMatch {
    pub line: u64,              // 行号（0-based）
    pub col_start: u32,         // 匹配起始列（byte offset from line start）
    pub col_end: u32,           // 匹配结束列（exclusive）
}

/// 搜索结果
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TextSearchResult {
    pub matches: Vec<TextMatch>,
    pub total_matches: u64,     // 总匹配数（可能 > matches.len() 如果截断）
}

/// 行段加载结果
#[derive(Debug, Clone, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct TextLinesPayload {
    pub lines: Vec<String>,
    pub total_lines: u64,
    pub offset: u64,            // 请求的起始行号（回显，方便前端校验）
}
```

### 2.2 Application 层 — `application/text_store.rs`

**LineIndex 结构：**

```rust
struct LineIndex {
    /// 每行在文件中的起始 byte offset（mmap 中的索引）
    /// line_starts[0] = 0, line_starts[1] = 第一行 \n 后的位置, ...
    line_starts: Vec<u64>,
    total_lines: u64,
    total_bytes: u64,
    encoding: String,
}
```

**缓存：**

```rust
use std::sync::{LazyLock, Mutex};
use std::collections::HashMap;

static LINE_INDEX_CACHE: LazyLock<Mutex<HashMap<String, LineIndex>>> = 
    LazyLock::new(|| Mutex::new(HashMap::new()));
```

**行索引构建算法（`build_line_index`）：**

```
1. file_reader::read_file() 取路径，安全解析
2. mmap 文件（std::fs::File → memmap2::Mmap）
3. 读取前 4 字节检测编码（复用 text_decoder 逻辑）
4. 扫描 mmap，找 \n（0x0A）：
   - 记录每个 \n 的 next byte offset
   - bytes[0] 为 line_starts[0]
   - 每次遇到 \n，记录 bp + 1 为下一行起点
   - 跳过 \r（0x0D，处理 CRLF）
5. 构建 LineIndex { line_starts, total_lines, total_bytes, encoding }
6. 缓存
```

**`load_text_lines` 实现：**

```
1. 从缓存取 LineIndex（无则调用 build_line_index）
2. offset 边界检查（min/max clamp）
3. limit 边界检查（max 500 行/次）
4. start_byte = line_starts[offset]
5. end_byte = line_starts[min(offset + limit, total_lines) - 1] 后的行尾
   简化：读取到 line_starts[offset + limit] 为止
6. 从 mmap 截取 [start_byte..end_byte) 段
7. 用 text_decoder::decode_text 解码该段
8. 按 \n split → Vec<String>
9. 返回 TextLinesPayload
```

**`search_text` 实现（grep crate 方案）：**

```rust
use grep::matcher::Matcher;
use grep::regex::RegexMatcher;
use grep::searcher::Searcher;
use grep::searcher::sinks::UTF8;

fn search_text(...) -> Result<TextSearchResult, String> {
    let line_index = get_line_index(report_root, path)?;

    let pattern = if case_sensitive {
        regex::escape(&query)
    } else {
        format!("(?i){}", regex::escape(&query))
    };

    let matcher = RegexMatcher::new(&pattern)
        .map_err(|e| format!("正则编译失败: {}", e))?;

    let mut matches = Vec::new();
    let mmap = ...;  // 从 line_index 取 mmap

    Searcher::new().search_slice(
        &matcher,
        &mmap,
        UTF8(|lnum, line| {
            // lnum 是 0-based 行号
            let mut start = 0;
            while let Some(m) = matcher.find(line[start..].as_bytes())? {
                matches.push(TextMatch {
                    line: lnum,
                    col_start: (start + m.start()) as u32,
                    col_end: (start + m.end()) as u32,
                });
                start += m.end();
                if start >= line.len() { break; }
            }
            Ok(true)  // true = 继续搜索
        }),
    ).map_err(|e| format!("搜索失败: {}", e))?;

    Ok(TextSearchResult {
        total_matches: matches.len() as u64,
        matches,
    })
}
```

### 2.3 lib.rs 变更

**注册命令：**

```rust
.invoke_handler(tauri::generate_handler![
    // ... existing ...
    application::text_store::load_text_meta,
    application::text_store::load_text_lines,
    application::text_store::search_text,
])
```

**ts-rs export 追加：**

```rust
#[cfg(test)]
mod export_ts_types {
    // ... existing ...
    use crate::domain::text::{TextMeta, TextMatch, TextSearchResult, TextLinesPayload};

    #[test]
    fn export_types() {
        // ... existing ...
        write_ts::<TextMeta>("TextMeta", cfg);
        write_ts::<TextMatch>("TextMatch", cfg);
        write_ts::<TextSearchResult>("TextSearchResult", cfg);
        write_ts::<TextLinesPayload>("TextLinesPayload", cfg);
    }
}
```

### 2.4 Cargo.toml 新增

```toml
memmap2 = "0.9"
grep = "0.3"
```

> 注：grep = "0.3" 是 ripgrep 的 facade crate，包含 grep-searcher, grep-regex, grep-matcher。一行引入所有搜索能力。

---

## 3. 前端层详细设计

### 3.1 新增/变更依赖

```bash
bun add @tanstack/react-virtual
bun add react-highlight-words
bun remove @melloware/react-logviewer   # 不再需要
npx shadcn@latest add badge              # 搜索计数显示
```

### 3.2 生成 TypeScript 类型

`cargo test export_types` 后生成到 `apps/gui/src/lib/generated/`：

| 文件 | 说明 |
|------|------|
| `TextMeta.ts` | `{ total_lines: number, total_bytes: number, encoding: string }` |
| `TextMatch.ts` | `{ line: number, col_start: number, col_end: number }` |
| `TextSearchResult.ts` | `{ matches: TextMatch[], total_matches: number }` |
| `TextLinesPayload.ts` | `{ lines: string[], total_lines: number, offset: number }` |

### 3.3 Pipeline — `pipelines/text.ts`

```typescript
import { invoke } from "@tauri-apps/api/core";
import type { TextMeta, TextLinesPayload, TextSearchResult } from "~/lib/generated/TextMeta";
// ... 其他类型 import

export function loadTextMeta(reportRoot: string, path: string): Promise<TextMeta> {
  return invoke<TextMeta>("load_text_meta", { reportRoot, path });
}

export function loadTextLines(
  reportRoot: string,
  path: string,
  offset: number,
  limit: number,
): Promise<TextLinesPayload> {
  return invoke<TextLinesPayload>("load_text_lines", {
    reportRoot,
    path,
    offset,
    limit,
  });
}

export function searchText(
  reportRoot: string,
  path: string,
  query: string,
  caseSensitive: boolean,
): Promise<TextSearchResult> {
  return invoke<TextSearchResult>("search_text", {
    reportRoot,
    path,
    query,
    caseSensitive,
  });
}
```

### 3.4 渲染器 — `renderers/text-view/index.tsx`

**组件树：**

```
<TextViewRenderer>
 ├── <header> SearchBar ──────── sticky top-0, bg-background, z-10
 │    ├── <Input type="search">    placeholder="搜索… (Ctrl+F)"
 │    │   └── 右侧 X 清空按钮      当 searchTerm 非空时显示
 │    ├── <div> 导航区
 │    │   ├── <Badge>              "3/42"
 │    │   └── <Button size="icon-xs" variant="ghost"> ▲ ▼
 │    └── 加载中 <Loader2>         searchLoading 时显示
 │
 ├── <main ref=scrollContainer> ── flex-1 overflow-auto, font-mono, text-sm
 │    └── @tanstack/react-virtual
 │         └── virtualItems → 每行一个 <Line>
 │              ├── <span> 行号   width: 5ch, text-right, text-muted-foreground
 │              │                 用户 select-none, 不参与选中
 │              └── react-highlight-words
 │                   searchWords=[query]
 │                   textToHighlight={line}
 │                   highlightClassName="bg-yellow-200 dark:bg-yellow-800/60"
 │                   activeClassName="bg-orange-300 dark:bg-orange-700/70"
 │                   activeIndex={activeMatchIndexOnThisLine}
 │                   autoEscape
 │                   caseSensitive={false}
 │
 └── <footer> StatusBar ───────── sticky bottom-0
      └── "共 42,195 行  |  UTF-8  |  文件大小 2.3 MB"
```

**核心状态：**

```typescript
// ── 文件元信息 ──
const [meta, setMeta] = useState<TextMeta | null>(null);

// ── 行缓存 ──
// 只缓存当前 viewport ± overscan 的行
const linesRef = useRef<Map<number, string>>(new Map());
const [tick, setTick] = useState(0);  // 增量更新

// ── 搜索结果 ──
const [searchTerm, setSearchTerm] = useState("");
const [matches, setMatches] = useState<TextMatch[]>([]);
const [currentMatchIdx, setCurrentMatchIdx] = useState(-1);
const [searchLoading, setSearchLoading] = useState(false);

// ── tanstack virtualizer ──
const virtualizer = useVirtualizer({
  count: meta?.total_lines ?? 0,
  estimateSize: () => 22,          // 固定行高 22px
  overscan: 30,
  getScrollElement: () => scrollContainerRef.current,
});
```

**核心逻辑 — 行按需加载：**

```typescript
// 监听 virtual items 变化 → 加载缺失行
useEffect(() => {
  const items = virtualizer.getVirtualItems();
  if (items.length === 0) return;

  const toLoad: { offset: number; limit: number }[] = [];
  let batchStart = -1;
  let batchEnd = -1;

  // 合并连续缺失行为批量请求
  for (const item of items) {
    const idx = item.index;
    if (!linesRef.current.has(idx)) {
      if (batchStart === -1) {
        batchStart = idx;
        batchEnd = idx + 1;
      } else {
        batchEnd = idx + 1;
      }
    } else {
      if (batchStart !== -1) {
        toLoad.push({ offset: batchStart, limit: batchEnd - batchStart });
        batchStart = -1;
      }
    }
  }
  if (batchStart !== -1) {
    toLoad.push({ offset: batchStart, limit: batchEnd - batchStart });
  }

  // 批量加载
  Promise.all(
    toLoad.map(({ offset, limit }) =>
      loadTextLines(reportRoot, source.path, offset, limit)
        .then((res) => {
          res.lines.forEach((line, i) => {
            linesRef.current.set(offset + i, line);
          });
          setTick((t) => t + 1);
        })
        .catch((err) => {
          // 设置错误行占位
          for (let i = offset; i < offset + limit; i++) {
            if (!linesRef.current.has(i)) {
              linesRef.current.set(i, `[加载失败: ${err}]`);
            }
          }
          setTick((t) => t + 1);
        }),
    ),
  );
}, [virtualizer.getVirtualItems()]);
```

**核心逻辑 — 搜索：**

```typescript
// 搜索防抖 300ms
useEffect(() => {
  if (!searchTerm || searchTerm.length < 1) {
    setMatches([]);
    setCurrentMatchIdx(-1);
    return;
  }
  const timer = setTimeout(async () => {
    setSearchLoading(true);
    try {
      const result = await searchText(reportRoot, source.path, searchTerm, false);
      setMatches(result.matches);
      setCurrentMatchIdx(result.matches.length > 0 ? 0 : -1);
    } finally {
      setSearchLoading(false);
    }
  }, 300);
  return () => clearTimeout(timer);
}, [searchTerm]);
```

**核心逻辑 — 导航到匹配行：**

```typescript
const goToMatch = (dir: 1 | -1) => {
  if (matches.length === 0) return;
  const next = (currentMatchIdx + dir + matches.length) % matches.length;
  setCurrentMatchIdx(next);
  virtualizer.scrollToIndex(matches[next].line, { align: "center" });
};
```

**react-highlight-words 使用要点：**

- Rust 搜索返回的 `TextMatch[]` 通过 `getMatchIndices(lineNumber)` 转换为当前行匹配索引
- `activeIndex` 控制当前激活匹配（prev/next 高亮）
- `activeClassName` 用橙色区分普通高亮（黄色）和当前匹配（橙色）
- `autoEscape` 防正则注入
- 搜索词为空时，`searchWords={[]}` 不触发高亮

### 3.5 组件 CSS（Tailwind v4）

所有样式通过 Tailwind utility class 控制，关键：

```css
/* 无需额外 CSS：*/
/* - shadcn Input/Button/Badge 自带样式 */
/* - react-highlight-words 用 highlightClassName 控制 */
/* - tanstack virtual 只控制 container 尺寸 */
```

搜索高亮样式通过 `highlightClassName` 和 `activeClassName` 的 tailwind class 控制：

```
highlightClassName:  "bg-yellow-200/80 dark:bg-yellow-600/30 rounded-sm"
activeClassName:     "bg-orange-300/90 dark:bg-orange-500/40 rounded-sm ring-1 ring-orange-400"
```

---

## 4. 数据流全景

```
Mount
  │
  ├─► loadTextMeta()
  │     → Rust: mmap, 建行索引
  │     → 返回 { total_lines: 100000, total_bytes: 5242880, encoding: "UTF-8" }
  │     → setMeta, Virtualizer count = total_lines
  │
  └─► 用户看到初始 viewport（行 0-40）
        → virtualizer.getVirtualItems() → [{index: 0}, ..., {index: 40}]
        → linesRef 缺 0-40
        → loadTextLines(0, 50)  ← 批量 + overscan
          → Rust: line_starts[0] → offset 0
          → mmap 读 50 行 bytes → decode → split
          → 返回 { lines: [...50], total_lines: 100000, offset: 0 }
          → linesRef.set(0..50, ...)
          → setTick(t+1) → 重渲染可见行

用户向下滚动
  │
  ├─► virtualizer.getVirtualItems() 变化
  │     → 新范围 { index: 30 }..{ index: 80 }
  │     → linesRef check: 缺 51-80
  │     → loadTextLines(51, 30)
  │       → Rust: line_starts[51] → offset X
  │       → mmap 读 → 返回 → linesRef.set(51..81, ...)
  │
  └─► linesRef 中 0-20 不再可见
        → 清理 linesRef（保留 overscan 范围）

用户 Ctrl+F 输入 "error"
  │
  ├─► 300ms debounce
  │     → searchText("error", false)
  │       → Rust: grep::Searcher 流式扫描
  │       → 返回 { matches: [{line:5,col:20,col_end:25}, ...], total_matches: 42 }
  │     → setMatches([...42])
  │     → setCurrentMatchIdx(0)
  │
  ├─► 当前可见行渲染 → react-highlight-words
  │     → searchWords={["error"]}
  │     → 每行 textToHighlight → 自动 split + <mark>
  │     → 第 5 行显示黄色高亮
  │
  └─► 用户点击 ▼
        → goToMatch(1) → currentMatchIdx = 1
        → rust 返回 matches[1] = { line: 42, ... }
        → virtualizer.scrollToIndex(42, { align: "center" })
        → 第 42 行自动滚动到中间
        → react-highlight-words 第 42 行的匹配显示橙色（active）
```

---

## 5. 组件使用清单

| 组件 | 来源 | 用途 |
|------|------|------|
| `Input` | shadcn ✅ 已有 | 搜索输入框 |
| `Button` | shadcn ✅ 已有 | prev/next 按钮，清空按钮 |
| `Badge` | shadcn ⬇️ `npx shadcn@latest add badge` | "3/42" 匹配计数 |
| `Skeleton` | shadcn ✅ 已有 | 初始加载占位 |
| `Tooltip` | shadcn ✅ 已有 | 按钮提示文字 |
| `lucide-react Search` | ✅ 已有 | 搜索图标 |
| `lucide-react ChevronUp/Down` | ✅ 已有 | prev/next 图标 |
| `lucide-react X` | ✅ 已有 | 清空图标 |
| `lucide-react Loader2` | ✅ 已有 | 加载动画 |
| `@tanstack/react-virtual` | ⬇️ `bun add` | 虚拟列表核心 |
| `react-highlight-words` | ⬇️ `bun add` | 搜索结果高亮渲染 |

---

## 6. 文件变更清单

| # | 文件 | 操作 | 说明 |
|---|------|------|------|
| 1 | `src-tauri/src/domain/text.rs` | **创建** | ts-rs 类型定义，~40 行 |
| 2 | `src-tauri/src/domain/mod.rs` | 编辑 | 加 `pub mod text;` |
| 3 | `src-tauri/src/application/text_store.rs` | **创建** | 核心实现，~250 行 |
| 4 | `src-tauri/src/application/mod.rs` | 编辑 | 加 `pub mod text_store;` |
| 5 | `src-tauri/src/lib.rs` | 编辑 | 注册 3 个命令 + ts-rs export |
| 6 | `src-tauri/Cargo.toml` | 编辑 | 加 `memmap2`、`grep` |
| 7 | `apps/gui/src/pipelines/text.ts` | **重写** | 3 个新 API 包装 |
| 8 | `apps/gui/src/renderers/text-view/index.tsx` | **重写** | 新渲染器，~250 行 |
| 9 | `apps/gui/src/renderers/text-view/index.test.tsx` | **重写** | 新测试，~120 行 |

**不变的文件：**

| 文件 | 原因 |
|------|------|
| `renderers/index.tsx` | KNOWN_RENDERERS 不变 |
| `render-verify/src/check.rs` | text-view 名称不变 |
| `domain/mod.rs` (原有) | 不冲突 |
| `application/file_reader.rs` | 复用 |
| `application/text_decoder.rs` | 复用 |
| `tailwind.config.*` | Tailwind v4，无需额外配置 |

---

## 7. 测试计划

### Rust 层测试

| 测试 | 类型 | 内容 |
|------|------|------|
| `test_build_line_index_small_file` | unit | 4行文件，验证 line_starts 正确 |
| `test_load_text_meta` | unit | 验证返回 meta 字段 |
| `test_load_text_lines_offset` | unit | offset=2, limit=2 返回正确行 |
| `test_load_text_lines_clamp` | unit | offset>total 返回空；limit>剩余返回剩余 |
| `test_search_text_found` | unit | 搜索 "hello" 返回正确 match 位置 |
| `test_search_text_not_found` | unit | 搜索结果为空 |
| `test_search_text_case_sensitive` | unit | 大小写敏感 |
| `test_search_text_multiple_matches` | unit | 一行多个 match |
| `test_utf16_file` | integration | UTF-16LE 文件可读行 |
| `test_ts_export` | compile | cargo test export_types |

### 前端层测试

| 测试 | 类型 | 内容 |
|------|------|------|
| `shows loading state` | vitest | 初始 loading 显示 Skeleton |
| `renders lines after loading` | vitest | 行加载后显示行号和文本 |
| `shows error state` | vitest | load 失败显示错误信息 |
| `search returns results` | vitest | 输入搜索词后显示匹配计数和导航 |
| `prev/next navigation` | vitest | 点击 ▼ 滚动到下一匹配行 |
| `clears search` | vitest | 清空搜索词恢复无高亮状态 |
| `handles empty file` | vitest | 空文件显示"没有内容" |
| `loads more lines on scroll` | vitest | 虚拟滚动触发 loadTextLines |
| `pipeline functions` | vitest | invoke 参数正确 |

---

## 8. 实现顺序

```
Phase 1 — Rust 层
├── 1.1 domain/text.rs          类型定义
├── 1.2 application/text_store.rs    核心实现（含测试）
├── 1.3 lib.rs                  注册 + ts-rs
└── 1.4 cargo test              ✅

Phase 2 — 前端层
├── 2.1 bun add 依赖
├── 2.2 cargo test export_types   同步类型
├── 2.3 pipelines/text.ts       新 pipeline
├── 2.4 renderers/text-view/index.tsx  主组件
├── 2.5 renderers/text-view/index.test.tsx  测试
└── 2.6 vitest run              ✅

Phase 3 — 验证
├── 3.1 bun run lint
├── 3.2 bun vitest run
├── 3.3 cargo test -p render-verify
└── 3.4 bun check:ddd           ✅
```
