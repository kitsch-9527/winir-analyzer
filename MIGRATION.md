# 迁移计划 — 当前架构 → DDD 纯管道架构

> 本文档是 `PLAN.md` 的执行手册。按阶段、按步骤、按文件列出所有改动。
> 每步完成后执行验证命令，确认无回归。

---

## Phase 0: 前提条件

```bash
# 确保当前工作区干净
git status                    # 无未提交文件

# 创建迁移分支
git checkout -b refactor/ddd-architecture

# 记录当前测试基线
cd apps/gui/src-tauri
cargo test 2>&1 | tail -5     # 预期: all tests passed
```

---

## Phase 1: Rust 端重组 — core/* → domain/ + application/

> **目标**: 纯代码搬迁，不改变行为。cargo test 每一步都通过。
> **原则**: 一个模块一个 commit，每步可验证。

### Step 1.1: 创建目录结构

```bash
mkdir -p src-tauri/src/domain/parsers
mkdir -p src-tauri/src/application
```

**涉及文件:**
- `src-tauri/src/domain/mod.rs` — 新建
- `src-tauri/src/domain/parsers/mod.rs` — 新建
- `src-tauri/src/application/mod.rs` — 新建
- `src-tauri/src/lib.rs` — 修改

**验收:** `cargo build` 通过

---

### Step 1.2: 搬迁 core/ → domain/ (纯 struct + 纯函数)

**搬迁映射:**

| 源文件 | 目标文件 | 说明 |
|---|---|---|
| `core/mod.rs` | `domain/mod.rs` (合并) | 只保留 mod 声明 |
| `core/table_types.rs` | `domain/table_types.rs` | 纯 struct，不变 |
| `core/csv_parser.rs` | `domain/parsers/csv.rs` | 纯函数 &[u8] → Vec<Row> |
| `core/json_flattener.rs` | `domain/parsers/json.rs` | 纯函数 &[u8] → Vec<Row> |

**变更:**

1. 创建 `domain/mod.rs`:
   ```rust
   pub mod table_types;
   pub mod parsers;
   ```

2. 创建 `domain/parsers/mod.rs`:
   ```rust
   pub mod csv;
   pub mod json;
   ```

3. 创建 `domain/parsers/csv.rs` — 复制 `core/csv_parser.rs` 内容，函数签名不变：
   ```rust
   pub fn parse(input: &[u8]) -> Result<...>
   ```

4. 创建 `domain/parsers/json.rs` — 复制 `core/json_flattener.rs` 内容

5. 更新 `lib.rs`:
   ```rust
   // 删除: mod core;
   // 添加:
   mod domain;
   ```

6. 更新所有 `use crate::core::*` → `use crate::domain::*`

**涉及文件:**
- 新建: `domain/mod.rs`, `domain/table_types.rs`, `domain/parsers/mod.rs`, `domain/parsers/csv.rs`, `domain/parsers/json.rs`
- 删除: `core/mod.rs`, `core/table_types.rs`, `core/csv_parser.rs`, `core/json_flattener.rs`
- 修改: `lib.rs`, 以及所有引用 `core::` 的文件

**引用检查命令:**
```bash
# 确保没有任何文件引用 core::
rg "crate::core" src-tauri/src/ --type rust
# 预期: 0 matches

# 确保新模块被引用
rg "mod domain" src-tauri/src/
# 预期: lib.rs 中有 mod domain;
```

**验收:** `cargo build` → `cargo test`

---

### Step 1.3: 搬迁有状态模块到 application/

**搬迁映射:**

| 源文件 | 目标文件 | 说明 |
|---|---|---|
| `csv_store.rs` | `application/csv_store.rs` | 有状态 Store + Tauri command |
| `evtx_store.rs` | `application/evtx_store.rs` | SQLite Store + command |
| `evtx_sqlite.rs` | `application/evtx_sqlite.rs` | SQLite schema + queries |
| `hrlog_store.rs` | `application/hrlog_store.rs` | SQLite Store + command |
| `decompress.rs` | `application/decompress.rs` | 解压工具 |
| `file_reader.rs` | `application/file_reader.rs` | 安全路径解析 |
| `error.rs` | `application/error.rs` | 错误类型 |
| `sha1.rs` | `application/sha1.rs` | SHA1 工具 |

**变更:**

1. 创建 `application/mod.rs`:
   ```rust
   pub mod csv_store;
   pub mod evtx_store;
   pub mod evtx_sqlite;
   pub mod hrlog_store;
   pub mod decompress;
   pub mod file_reader;
   pub mod error;
   pub mod sha1;
   ```

2. 逐文件搬迁，保持内部 `pub` 接口不变

3. 更新 `lib.rs`:
   ```rust
   // 删除: mod csv_store; mod evtx_store; mod hrlog_store; etc.
   // 添加:
   mod application;
   ```

4. 更新 `lib.rs` 中的 use 路径:
   ```rust
   // use csv_store::{CsvQuery, CsvStore, SortDir};
   // → 
   use application::csv_store::{CsvQuery, CsvStore, SortDir};
   ```

**涉及文件:**
- 新建: `application/mod.rs` + 8 个 .rs 文件
- 删除: `csv_store.rs`, `evtx_store.rs`, `evtx_sqlite.rs`, `hrlog_store.rs`, `decompress.rs`, `file_reader.rs`, `error.rs`, `sha1.rs`
- 修改: `lib.rs`, `evtx_format.rs` (如果有引用)

**验收:** `cargo build` → `cargo test`

---

### Step 1.4: 废除 renderers/ 薄封装层 + 重组 report.rs

**现状:** `renderers/` 是薄封装层，每个 cmd_* 函数只有一两行，调对应的 store/parser 后返回 ViewModel。

**拆分方案:**

| 当前 | 目标 |
|---|---|
| `renderers/mod.rs` | **删除** |
| `renderers/csv_table.rs` | 内联到 `application/csv_store.rs` |
| `renderers/json_table.rs` | 新增 `application/csv_store.rs` (JSON 走 CSV 的 TableData) |
| `renderers/text_view.rs` | 内联到 `application/manifest_service.rs` |
| `renderers/evtx_view.rs` | 内联到 `application/evtx_store.rs` |
| `renderers/hrlog_view.rs` | 内联到 `application/hrlog_store.rs` |
| `report.rs` (完整文件) | 拆分为 `domain/report.rs` + `application/manifest_service.rs` |

**1.4a — 内联 cmd_csv_table / cmd_json_table:**

当前 `renderers/csv_table.rs`:
```rust
pub fn cmd_load_csv(report_root: &str, source_path: &str) -> Result<TableData, String> {
    let bytes = file_reader::read(report_root, source_path)?;  // IO
    let rows = csv_parser::parse(&bytes)?;                     // 纯函数
    Ok(TableData::from_rows(rows))                             // VM 构建
}
```

→ 内联到 `application/csv_store.rs`:
```rust
// 在 csv_store.rs 最后添加
#[tauri::command]
pub fn cmd_load_csv(report_root: &str, source_path: &str) -> Result<TableData, String> {
    let bytes = super::file_reader::read(report_root, source_path)?;
    let rows = crate::domain::parsers::csv::parse(&bytes)?;
    Ok(crate::domain::table_types::TableData::from_rows(rows))
}

#[tauri::command]
pub fn cmd_load_json_table(report_root: &str, source_path: &str) -> Result<TableData, String> {
    let bytes = super::file_reader::read(report_root, source_path)?;
    let rows = crate::domain::parsers::json::flatten(&bytes)?;
    Ok(crate::domain::table_types::TableData::from_rows(rows))
}
```

**1.4b — 内联 cmd_evtx / cmd_hrlog:**

当前 `renderers/evtx_view.rs`:
```rust
pub fn cmd_load_evtx(report_root: &str, source_path: &str, state: ...) -> Result<EvtxMeta, String> {
    // 调 evtx_store 的 load
}
```

→ 内联到 `application/evtx_store.rs`，作为模块的 `pub fn cmd_load_evtx`

**1.4c — Text 命令内联（不建独立文件）:**

当前 `renderers/text_view.rs` 的 `cmd_load_text` 只有 4 行（IO → UTF-8 转换）。按照 KISS 原则，不创建 `text_pipeline.rs` 独立文件，直接内联到 `application/manifest_service.rs`（该模块已负责文件读取和解析）。

```rust
// 在 application/manifest_service.rs 添加
/// 读取文本文件，返回文件内容的字符串。
#[tauri::command]
pub fn cmd_load_text(report_root: &str, path: &str) -> Result<String, String> {
    let root = std::path::Path::new(report_root);
    let bytes = super::file_reader::read_file(root, path).map_err(|e| e.message)?;
    String::from_utf8(bytes).map_err(|e| format!("文件不是有效的 UTF-8: {}", e))
}
```

**1.4d — 拆分 report.rs:**

```rust
// domain/report.rs — 只保留 struct
#[derive(Debug, Deserialize, Serialize, Clone, PartialEq)]
pub struct Report { ... }
pub struct ReportSource { ... }
pub struct ReportSummary { ... }

// application/manifest_service.rs — Tauri command + 缓存
#[tauri::command]
pub fn peek_report(path: &str) -> Result<Report, String> { ... }

#[tauri::command]
pub fn get_report(path: &str) -> Result<Report, String> { ... }

#[tauri::command]
pub fn read_source_file(report_root: &str, source_path: &str) -> Result<Vec<u8>, String> { ... }

// 新增缓存层 (供 get_report 快捷返回)
static MANIFEST_CACHE: LazyLock<Mutex<HashMap<String, Report>>> = ...;
```

**注意:** 拆分后 `lib.rs` 中 `report::peek_report` 的路径变为 `application::manifest_service::peek_report`
同时需要将 `manifest_service` 加入 `application/mod.rs`:
```rust
pub mod manifest_service;
```

**1.4e — 更新 lib.rs:**

```rust
// 删除:
mod renderers;
// use renderers::csv_table::cmd_load_csv;
// use renderers::evtx_view::cmd_load_evtx; ... etc

// invoke_handler 中更新路径:
invoke_handler(tauri::generate_handler![
    application::csv_store::cmd_load_csv,
    application::csv_store::cmd_load_json_table,
    application::manifest_service::cmd_load_text,
    application::evtx_store::cmd_load_evtx,
    application::hrlog_store::cmd_load_hrlog,
    application::manifest_service::peek_report,
    application::manifest_service::get_report,
    application::manifest_service::read_source_file,
    ...
])
```

**涉及文件:**
- 新建: `domain/report.rs`, `application/manifest_service.rs`
- 删除: `renderers/` 目录下所有 6 个文件, `report.rs`
- 修改: `lib.rs`, `application/csv_store.rs`, `application/evtx_store.rs`, `application/hrlog_store.rs`, `application/mod.rs`

**验收:** `cargo build` → `cargo test` (预期仍全部通过)

---

### Step 1.5: 清理 lib.rs

**现状:** `lib.rs` 目前混合了模块声明 + use 导入 + command 定义 + Tauri 注册 + 内联测试。
此外，`lib.rs` 定义了三个 query payload struct（`CsvQueryPayload`, `EvtxQueryPayload`, `HrLogQueryPayload`），
它们本质上是 Application 层的反序列化接口，不属于 lib.rs。

**目标:** `lib.rs` 精简为只承担"组合"角色，不做业务逻辑。payload struct 迁入对应 store 文件。

**Payload struct 迁移:**

| 当前在 lib.rs | 迁入目标 | 说明 |
|---|---|---|
| `CsvQueryPayload` | `application/csv_store.rs` (pub) | CSV 查询参数 |
| `EvtxQueryPayload` | `application/evtx_store.rs` (pub) | EVTX 查询参数 |
| `HrLogQueryPayload` | `application/hrlog_store.rs` (pub) | HRLog 查询参数 |

修改命令函数签名使用 `super::` 或 `crate::application::*_store::*Payload` 引用。
注意 `EvtxQueryPayload` 在 `report.rs` 和 `lib.rs` 的测试中也用到，需同步更新 test 中的 use 路径。

**目标:** `lib.rs` 精简为只承担"组合"角色，不做业务逻辑。

**最终 lib.rs 结构:**

```rust
// ── Module declarations ──
mod cli;
mod domain;
mod application;
#[cfg(windows)]
mod evtx_format;

// ── Re-exports (公共 API) ──
pub use hotech_log_summary as log_summary;

// ── Tauri state types ──
use std::sync::Mutex;
use application::csv_store::CsvStore;
use application::evtx_store::EvtxStore;
use application::hrlog_store::HrLogStore;

struct LaunchArchiveOption(Mutex<Option<String>>);

// ── Tauri commands that live in lib.rs ──
// (只有 3 个跨模块的编排 command:
//  summarize_logs, query_evtx_events, take_startup_archive_path)
// 它们属于 application 层但涉及两个外部 crate (hotech_evtx, hotech_log_summary)
// 所以留在 lib.rs 作为外观

// ── App entry ──
pub fn run() { ... }
```

**涉及文件:** `lib.rs` 修改

**验收:** `cargo build` → `cargo test`

---

### Phase 1 验收清单

```bash
# 1. 所有测试通过
cd apps/gui/src-tauri && cargo test 2>&1 | tail -10
# 预期: test result: ok. 360+ passed; 0 failed

# 2. 不再有 core/ 和 renderers/ 目录
ls src-tauri/src/core/    # 预期: No such file or directory
ls src-tauri/src/renderers/  # 预期: No such file or directory

# 3. 目录结构符合 DDD
ls src-tauri/src/domain/
# 预期: mod.rs  table_types.rs  parsers/

ls src-tauri/src/application/
# 预期: mod.rs  csv_store.rs  evtx_store.rs  hrlog_store.rs
#       evtx_sqlite.rs  manifest_service.rs
#       decompress.rs  file_reader.rs  error.rs  sha1.rs

# 4. lib.rs 中没有 mod renderers 和 mod report
rg "mod renderers|mod report|mod core" src-tauri/src/lib.rs
# 预期: 0 matches

# 5. domain/ 中没有 IO 相关引用
rg "std::fs|File::|Mutex|tauri" src-tauri/src/domain/ --type rust
# 预期: 0 matches (除非有合理例外)
```

---

## Phase 2: Rust 新功能 — manifest 缓存 + load_archive

> **目标**: 提供前端所需的新 Tauri command，消除 GlobalCache 的需求。

### Step 2.1: manifest 缓存

在 `application/manifest_service.rs` 中添加:

```rust
use std::sync::LazyLock;
use std::sync::Mutex;

static MANIFEST_CACHE: LazyLock<Mutex<HashMap<String, Report>>> = LazyLock::new(|| {
    Mutex::new(HashMap::new())
});

/// 读取 manifest，优先从缓存返回
#[tauri::command]
pub fn get_manifest(report_root: &str) -> Result<Report, String> {
    // 1. 尝试缓存命中
    if let Some(report) = MANIFEST_CACHE.lock().ok()
        .and_then(|mut c| c.get(report_root).cloned()) {
        return Ok(report);
    }
    // 2. 缓存未命中，读文件
    let report = read_report_from_dir(Path::new(report_root))?;
    // 3. 写入缓存
    if let Ok(mut cache) = MANIFEST_CACHE.lock() {
        cache.insert(report_root.to_string(), report.clone());
    }
    Ok(report)
}
```

**注意:** `peek_report` 同时写入缓存（复写逻辑），这样导入后直接 /data 路由不需要再读磁盘。

**涉及文件:** `application/manifest_service.rs` 修改

**验收:** `cargo test` 通过

---

### Step 2.2: load_archive command

在 `application/archive_service.rs` 中:

```rust
/// 接收 archive 路径 → 解压 (如果是 ZIP) → 缓存 manifest → 返回 reportRoot
#[tauri::command]
pub fn load_archive(path: &str) -> Result<String, String> {
    let p = Path::new(path);
    if !p.exists() {
        return Err(format!("路径不存在: {}", path));
    }

    let report_root = if p.is_file() {
        match p.extension().and_then(|s| s.to_str()) {
            Some("zip" | "7z" | "rar") => {
                // KISS: 直接调 decompress，不封装 is_archive/extract_archive 辅助函数
                let output_dir = p.with_extension("");  // foo.zip → foo
                crate::application::decompress::decompress_file(
                    p.to_str().unwrap(),
                    output_dir.to_str().unwrap(),
                )?;
                output_dir.to_string_lossy().to_string()
            }
            _ => return Err("文件不是受支持的存档格式 (zip/7z/rar)".to_string()),
        }
    } else if p.is_dir() && p.join("report.json").exists() {
        p.to_string_lossy().to_string()
    } else {
        return Err("不是有效的报告文件或目录".to_string());
    };

    // 读并缓存 manifest
    let report = crate::application::manifest_service::peek_report(&report_root)?;

    Ok(report_root)
}
```

**涉及文件:** 新建 `application/archive_service.rs`, 修改 `application/mod.rs`

在 `application/mod.rs` 添加:
```rust
pub mod archive_service;
```

**验证:** `cargo build` → `cargo test`

---

### Phase 2 验收

```bash
# 1. 测试全部通过
cd apps/gui/src-tauri && cargo test 2>&1 | tail -5
# 预期: all passed

# 2. archive_service 存在
ls src-tauri/src/application/archive_service.rs
# 预期: 文件存在

# 3. mod.rs 含 archive_service
rg "pub mod archive_service" src-tauri/src/application/mod.rs
# 预期: 1 match
```

---

## Phase 3: 前端 GlobalCache 拆除 + DataPage 重构

> **目标**: 消除 GlobalCache Context，URL 驱动，TabBar 移入 DataPage。

### Step 3.1: 新建目录结构

```bash
mkdir -p apps/gui/src/pipelines
mkdir -p apps/gui/src/components/tab-bar
mkdir -p apps/gui/src/components/ui
mkdir -p apps/gui/src/lib/generated
```

### Step 3.2: 新建 pipelines/ 层

**`pipelines/csv.ts`:**
```typescript
import { invoke } from "@tauri-apps/api/core";
import type { TableData } from "~/lib/generated/table-types";

export async function loadCsvTable(
  reportRoot: string,
  sourcePath: string,
): Promise<TableData> {
  return invoke<TableData>("cmd_load_csv", {
    reportRoot,
    sourcePath,
  });
}

export async function loadJsonTable(
  reportRoot: string,
  sourcePath: string,
): Promise<TableData> {
  return invoke<TableData>("cmd_load_json_table", {
    reportRoot,
    sourcePath,
  });
}
```

**`pipelines/text.ts`:**
```typescript
import { invoke } from "@tauri-apps/api/core";

export async function loadText(
  reportRoot: string,
  sourcePath: string,
): Promise<string> {
  return invoke<string>("cmd_load_text", {
    reportRoot,
    sourcePath,
  });
}
```

**`pipelines/evtx.ts`:**
```typescript
import { invoke } from "@tauri-apps/api/core";
import type { EvtxMeta } from "~/lib/generated/evtx-types";

export async function loadEvtxMeta(
  reportRoot: string,
  sourcePath: string,
): Promise<EvtxMeta> {
  return invoke<EvtxMeta>("cmd_load_evtx", {
    reportRoot,
    sourcePath,
  });
}
```

**`pipelines/hrlog.ts`:**
```typescript
import { invoke } from "@tauri-apps/api/core";
import type { HrLogMeta } from "~/lib/generated/hrlog-types";

export async function loadHrlogMeta(
  reportRoot: string,
  sourcePath: string,
): Promise<HrLogMeta> {
  return invoke<HrLogMeta>("cmd_load_hrlog", {
    reportRoot,
    sourcePath,
  });
}
```

**每一小步完成后需验证:** `cd apps/gui && npm run build` 无 TS 错误。

### Step 3.3: TauriOverlay 改造

**改动:**
- 不再调 GlobalCache 的 `setArchive`
- 直接调 `invoke("load_archive", { path })` → 拿 reportRoot
- 用 `useNavigate` 跳转到 `/data?root=${reportRoot}`

```typescript
// components/tauri-overlay/index.tsx (部分)
const navigate = useNavigate();

async function handleDrop(path: string) {
  const root = await invoke<string>("load_archive", { path });
  navigate(`/data?root=${encodeURIComponent(root)}`);
}
```

### Step 3.4: TabBar 组件

从当前 `Nav.tsx` 重构:

```typescript
// components/tab-bar/index.tsx
interface TabBarProps {
  sources: ReportSource[];
  currentModule: string;
  currentPath: string;
  onTabChange: (module: string, path: string) => void;
}
```

TabBar 是受控组件，由 DataPage 传入 sources 和当前选中项。
不再依赖任何 Context。

### Step 3.5: DataPage 重构

**新 DataPage 逻辑:**

```tsx
// routes/data.tsx
function DataPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const root = searchParams.get("root") || "";
  const tab = searchParams.get("tab") || "";
  const path = searchParams.get("path") || "";

  // 获取 manifest
  const [sources, setSources] = useState<ReportSource[]>([]);
  const [manifestLoading, setManifestLoading] = useState(true);
  const [manifestError, setManifestError] = useState<string | null>(null);

  useEffect(() => {
    if (!root) return;
    setManifestLoading(true);
    invoke<Report>("get_manifest", { reportRoot: root })
      .then(report => {
        setSources(report.sources);
        setManifestLoading(false);
        // 默认选中第一个 source
        if (!tab && report.sources.length > 0) {
          setSearchParams({
            root,
            tab: report.sources[0].module,
            path: report.sources[0].path,
          });
        }
      })
      .catch(e => {
        setManifestError(e);
        setManifestLoading(false);
      });
  }, [root]);

  // 找当前 source
  const currentSource = sources.find(s => s.module === tab && s.path === path);

  // 路由
  if (!root) return <Navigate to="/" />;
  if (manifestLoading) return <FullPageSpinner />;
  if (manifestError) return <ErrorPage message={manifestError} />;

  return (
    <div className="flex flex-col h-full">
      <TabBar
        sources={sources}
        currentModule={tab}
        currentPath={path}
        onTabChange={(m, p) => setSearchParams({ root, tab: m, path: p })}
      />
      <main className="flex-1 overflow-hidden">
        {currentSource ? renderContent(currentSource, root) : <EmptyState />}
      </main>
    </div>
  );
}

function renderContent(source: ReportSource, root: string) {
  switch (source.render) {
    case "csv-table":
      return <CsvTableRenderer source={source} reportRoot={root} />;
    case "json-table":
      return <JsonTableRenderer source={source} reportRoot={root} />;
    case "text-view":
      return <TextViewRenderer source={source} reportRoot={root} />;
    case "evtx-view":
      return <EvtxViewRenderer source={source} reportRoot={root} />;
    case "hrlog-view":
      return <HrlogViewRenderer source={source} reportRoot={root} />;
    default:
      return <UnknownRenderType type={source.render} />;
  }
}
```

**验证:** `cd apps/gui && npm run build` 通过

### Step 3.6: 删除 GlobalCache

删除文件:
- `src/core/GlobalCache.tsx`

修改文件:
- `App.tsx` — 删除 `<GlobalCacheProvider>` wrappe
- `vite.config.ts` — 如果配置了 core alias 不需要动

**验证:** `cd apps/gui && npm run build` 通过

### Step 3.7: App.tsx 精简

```tsx
// App.tsx — 最终版
function App() {
  return (
    <BrowserRouter>
      <Suspense fallback={<FullPageSpinner />}>
        <Routes>
          <Route path="/" element={<IndexPage />} />
          <Route path="/data" element={<DataPage />} />
        </Routes>
      </Suspense>
    </BrowserRouter>
  );
}
```

### Phase 3 涉及文件汇总

| 操作 | 文件 |
|---|---|
| **新建** | `pipelines/csv.ts`, `pipelines/json.ts`, `pipelines/text.ts`, `pipelines/evtx.ts`, `pipelines/hrlog.ts` |
| **新建** | `components/tab-bar/index.tsx`, `components/ui/spinner.tsx`, `components/ui/error-banner.tsx` |
| **修改** | `routes/data.tsx`, `components/tauri-overlay/index.tsx`, `App.tsx`, `renderers/*/index.tsx` (5 个 renderer) |
| **删除** | `core/GlobalCache.tsx`, `core/Nav.tsx` (Nav 迁移到 tab-bar) |
| **保留不变** | `main.tsx`, `index.css`, `vite.config.ts` |

### Phase 3 验收

```bash
cd apps/gui && npm run build
# 预期: 无 TypeScript 错误, 构建成功

cd apps/gui && npm run test 2>&1 | tail -5
# 预期: 前端测试全部通过
```

---

## Phase 4: Renderer 纯展示化

> **目标**: Renderer 不调 Tauri API，只消费 props，自管三态。

### Step 4.1: 修改每个 Renderer

以 csv-table 为例:

```tsx
// renderers/csv-table/index.tsx (重构后)
import type { TableData } from "~/lib/generated/table-types";
import { loadCsvTable } from "~/pipelines/csv";
import { AgGridReact } from "ag-grid-react";
import { useMemo } from "react";

interface CsvTableProps {
  source: ReportSource;
  reportRoot: string;
}

export function CsvTableRenderer({ source, reportRoot }: CsvTableProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<TableData | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);

    loadCsvTable(reportRoot, source.path)
      .then(result => {
        if (!cancelled) {
          setData(result);
          setLoading(false);
        }
      })
      .catch(err => {
        if (!cancelled) {
          setError(err?.message || String(err));
          setLoading(false);
        }
      });

    return () => { cancelled = true; };
  }, [reportRoot, source.path]);

  // ── 三态 ──
  if (loading) return <TableSkeleton />;
  if (error) return <ErrorBanner message={error} />;
  if (!data || data.rows.length === 0) return <EmptyTip message="无数据" />;

  // ── 正常渲染 ──
  return <AgGridReact ... />;
}
```

**所有 5 个 Renderer 做同样的改造:**
- 移除内部 `invoke` 调用
- 改为调 `pipelines/` 对应函数
- 自管 loading / error / empty 三态

### Step 4.2: Renderer registry 更新

`renderers/index.tsx` 不再需要接收 `rendererMap` 参数（因为每个 Renderer 不再要求外部传 data），但 switch 已经在 DataPage 中，所以这个文件可以保留为纯映射表：

```tsx
// renderers/index.tsx — 映射表 (KISS: ComponentType 直引用, 不套函数工厂)
import type { ComponentType } from "react";
import type { ReportSource } from "~/lib/report";

export interface RendererProps {
  source: ReportSource;
  reportRoot: string;
}

export const rendererMap: Record<string, ComponentType<RendererProps>> = {
  "csv-table": CsvTableRenderer,
  "json-table": JsonTableRenderer,
  "text-view": TextViewRenderer,
  "evtx-view": EvtxViewRenderer,
  "hrlog-view": HrlogViewRenderer,
};

export function resolveRenderer(
  source: ReportSource,
  reportRoot: string,
): ReactNode {
  const Comp = rendererMap[source.render];
  if (!Comp) {
    return <div ...>Unknown render type: {source.render}</div>;
  }
  return <Comp source={source} reportRoot={reportRoot} />;
}
```

### Step 4.3: 清理旧文件

```bash
# 删除旧 renderer 代码
rm apps/gui/src/renderers/index.ts   # 旧文件（扩展名不对）

# 移除 lib 中不再使用的文件
rm apps/gui/src/lib/rs-invoke.ts
rm apps/gui/src/lib/evtx.ts
rm apps/gui/src/lib/perf.ts
```

### Phase 4 涉及文件

| 操作 | 文件 |
|---|---|
| **修改** | `renderers/csv-table/index.tsx`, `renderers/json-table/index.tsx`, `renderers/text-view/index.tsx`, `renderers/evtx-view/index.tsx`, `renderers/hrlog-view/index.tsx` |
| **修改** | `renderers/index.tsx` (精简为纯映射) |
| **新增** | `components/ui/table-skeleton.tsx`, `components/ui/empty-tip.tsx` (可选共享组件) |
| **删除** | `lib/rs-invoke.ts`, `lib/evtx.ts`, `lib/perf.ts`, `renderers/index.ts` |

---

## Phase 5: 测试与验证

### Step 5.1: Rust 测试

```bash
cd apps/gui/src-tauri && cargo test
# 预期: 与迁移前数量持平 (360+ tests)
```

### Step 5.2: 前端 build

```bash
cd apps/gui && npm run build
# 预期: 无 TypeScript 错误
```

### Step 5.3: Renderer 测试

每个 Renderer 添加纯 props 测试:

```tsx
// renderers/csv-table/index.test.tsx
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { CsvTableRenderer } from "./index";

const mockSource = { path: "test.csv", module: "test", label: "测试",
  render: "csv-table", badge: 0, duration: 1.0 };
const mockRoot = "/tmp/test";

it("shows loading initially", () => {
  const { container } = render(
    <CsvTableRenderer source={mockSource} reportRoot={mockRoot} />
  );
  // 检查 spinner 存在 (loading 状态下组件渲染 .animate-spin)
  expect(container.querySelector(".animate-spin")).toBeTruthy();
});
```

### Step 5.4: 旧分支对比

```bash
# 切回 main 对比测试计数
git checkout main
cd apps/gui/src-tauri && cargo test 2>&1 | grep "test result"
# 记录: test result: ok. 360 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out

git checkout refactor/ddd-architecture
cd apps/gui/src-tauri && cargo test 2>&1 | grep "test result"
# 预期: 测试数 >= main
```

---

## Phase 6 (可选): ts-rs 自动类型生成

如果项目需要进一步消除 Rust/TS 类型不同步的风险，可引入 `ts-rs`。

### Step 6.1: 添加依赖

```toml
# Cargo.toml (apps/gui/src-tauri/)
ts-rs = { version = "10", features = ["serde-compat"] }
```

### Step 6.2: 添加 derive

```rust
use ts_rs::TS;

#[derive(Debug, Deserialize, Serialize, Clone, PartialEq, TS)]
#[ts(export, export_to = "../../src/lib/generated/table-types.ts")]
pub struct TableData {
    pub headers: Vec<ColumnDef>,
    pub rows: Vec<Vec<CellValue>>,
}
```

### Step 6.3: 生成

```bash
cd apps/gui/src-tauri && cargo test
# ts-rs 在测试或 build 时自动生成 .ts 文件
```

**注意:** ts-rs 不是强制性的，Phase 1-5 完成后即可交付。Phase 6 属于持续优化项。

---

## 执行顺序总图

```
Phase 1 (Rust 重组)
  ├── 1.1 目录创建                    5 min
  ├── 1.2 core/ → domain/           15 min
  ├── 1.3 有状态 → application/      15 min
  ├── 1.4 废除 renderers/ + 拆分    30 min
  └── 1.5 清理 lib.rs               10 min
  └── ✅ cargo test 通过               5 min
                                      ──────
                                       80 min

Phase 2 (Rust 新功能)
  ├── 2.1 manifest 缓存              15 min
  └── 2.2 load_archive command       15 min
  └── ✅ cargo test 通过               5 min
                                      ──────
                                       35 min

Phase 3 (前端 GlobalCache 拆除)
  ├── 3.1 目录创建                    5 min
  ├── 3.2 pipelines/ 新建            15 min
  ├── 3.3 TauriOverlay 改造          15 min
  ├── 3.4 TabBar 组件                20 min
  ├── 3.5 DataPage 重构              30 min
  ├── 3.6 删除 GlobalCache            5 min
  └── 3.7 App.tsx 精简                5 min
  └── ✅ npm run build 通过            5 min
                                      ──────
                                      100 min

Phase 4 (Renderer 纯展示化)
  ├── 4.1 改造 5 个 Renderer         60 min
  ├── 4.2 Renderer registry 更新      5 min
  └── 4.3 清理旧文件                  5 min
  └── ✅ npm run build + test         5 min
                                      ──────
                                       75 min

Phase 5 (测试)
  ├── 5.1 Rust 全量测试               5 min
  ├── 5.2 前端 build                  3 min
  ├── 5.3 Renderer 测试              30 min
  └── 5.4 旧分支对比                  5 min
                                      ──────
                                       43 min
                                      ─══════
                                总: ~333 min (~5.5h)
```

---

## 回滚策略

每步都是在 git 上的独立 commit，因此可以轻松回滚:

```bash
# 查看迁移 commit 历史
git log --oneline refactor/ddd-architecture

# 回滚到特定步
git revert <commit-hash>

# 或整体回滚（在 merge 之前）
git checkout main && git branch -D refactor/ddd-architecture
```

**不要 squash commit** — 保持每一步独立可回滚。
