# HrLog Viewer (火绒安全日志查看器) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development + superpowers:test-driven-development for each task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a security log viewer to hotech-analyzer-gui that reads HrLogV3 from log.db (火绒 ESET endpoint data packets) and displays it with HipsLog-equivalent UI.

**Architecture:** Rust backend reads SQLite (log.db), parses detail JSON, provides paginated/queried results. SolidJS frontend renders a filterable table with category hierarchy, time range, search, and detail panel. Follows existing CsvStore/EvtxStore patterns.

**Tech Stack:** Rust (rusqlite, serde_json, chrono), Tauri 2, SolidJS, DaisyUI

**Data Source:** `{root}/db/log.db` → table `HrLogV3(id, fid, fname, ts, detail)` where `detail` is JSON

---

### Task 1: Rust Backend Store (hrlog_store.rs)

**Files:**
- Create: `apps/gui/src-tauri/src/hrlog_store.rs`

- [ ] **Step 1: Write models and constants tests**

```rust
#[cfg(test)]
mod tests {
    use super::*;

    fn sample_detail() -> &'static str {
        r#"{"detail_proc":"C:\\Windows\\notepad.exe","detail_cmdline":"notepad.exe test.txt","detail_pid":"1234","detail_opt_res":"blocked","detail_prot_type":"文件防护规则","detail_target_file":"C:\\test.exe","detail_virname":"Trojan.Generic"}"#
    }

    fn make_event(fname: &str, detail: &str) -> InternalEvent { ... }

    // Category lookup tests
    #[test]
    fn test_cn_name_for_filemon() { assert_eq!(fname_to_cn("filemon"), "文件实时监控"); }
    #[test]
    fn test_cn_name_for_sysprot() { assert_eq!(fname_to_cn("sysprot"), "系统加固"); }
    #[test]
    fn test_group_for_filemon() { assert_eq!(fname_to_group("filemon"), "病毒防护"); }
    #[test]
    fn test_group_for_intrusion() { assert_eq!(fname_to_group("intrusion"), "网络防护"); }
    #[test]
    fn test_group_for_unknown() { assert_eq!(fname_to_group("nonexistent"), "其他"); }
    
    // Result translation tests
    #[test]
    fn test_translate_blocked() { assert_eq!(translate_result("blocked"), "已阻止"); }
    #[test]
    fn test_translate_permitted() { assert_eq!(translate_result("permitted"), "已允许"); }
    #[test]
    fn test_translate_unknown_passthrough() { assert_eq!(translate_result("xyz"), "xyz"); }

    // Label translation tests
    #[test]
    fn test_label_virname() { assert_eq!(translate_detail_label("detail_virname"), "病毒名称"); }
    #[test]
    fn test_label_proc() { assert_eq!(translate_detail_label("detail_proc"), "操作进程"); }
    #[test]
    fn test_label_unknown_fallback() { assert_eq!(translate_detail_label("detail_unknown"), "unknown"); }

    // JSON flatten tests
    #[test]
    fn test_flatten_flat_object() { ... }
    #[test]
    fn test_flatten_empty_json_returns_empty() { ... }
    #[test]
    fn test_flatten_invalid_json_returns_empty() { ... }
    #[test]
    fn test_flatten_evtx_style_named_data() { ... }
    #[test]
    fn test_flatten_skips_hash_attr() { ... }

    // Summary tests
    #[test]
    fn test_summary_filemon_with_virus() { ... }
    #[test]
    fn test_summary_sysprot_with_proc() { ... }
    #[test]
    fn test_summary_intrusion_with_raddr() { ... }
    #[test]
    fn test_summary_update_auto() { ... }
    #[test]
    fn test_summary_malsite_with_url() { ... }
    #[test]
    fn test_summary_generic_fallback() { ... }
    #[test]
    fn test_summary_truncates_long() { ... }

    // Subtype tests
    #[test]
    fn test_subtype_filemon_uses_virname() { ... }
    #[test]
    fn test_subtype_sysprot_uses_prot_type() { ... }
    #[test]
    fn test_subtype_intrusion_uses_attack_type() { ... }

    // Path shortening
    #[test]
    fn test_shorten_full_path() { ... }
    #[test]
    fn test_shorten_just_name() { ... }
}
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/gui/src-tauri && cargo test hrlog_store 2>&1 | head -30`
Expected: compilation errors, no hrlog_store module

- [ ] **Step 3: Implement models, constants, helpers**

```rust
// Data models
pub struct HrLogEventRow { pub id: i64, pub ts: i64, pub type_name: String, pub subtype: String, pub summary: String, pub fname: String }
pub struct HrLogField { pub label: String, pub value: String }
pub struct HrLogDetail { pub id: i64, pub ts: i64, pub raw_detail: String, pub fields: Vec<HrLogField> }
pub struct HrLogQuery { pub sort_dir: SortDir, pub fnames: Option<Vec<String>>, pub search: Option<String>, pub time_from: Option<i64>, pub time_to: Option<i64>, pub offset: usize, pub limit: usize }
pub struct HrLogQueryResult { pub rows: Vec<HrLogEventRow>, pub total: usize, pub offset: usize, pub limit: usize, pub fname_counts: Vec<(String, String, usize)>, pub group_counts: Vec<(String, usize)> }
pub struct HrLogMeta { pub total: usize, pub fname_counts: Vec<(String, String, usize)>, pub group_counts: Vec<(String, usize)> }

// Functions: fname_to_cn, fname_to_group, translate_result, translate_detail_label, shorten_path, flatten_json_detail, derive_subtype, format_summary, sort_detail_fields
// Store: HrLogStore with load_from_dir, query, detail methods
struct InternalEvent { id, fid, fname, ts, fields: HashMap<String, String>, raw_detail }
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/gui/src-tauri && cargo test hrlog_store 2>&1`
Expected: all tests pass

- [ ] **Step 5: Write store method tests**

```rust
#[test]
fn test_new_store_empty_query() { ... }
#[test]
fn test_sorted_indices_desc() { ... }
#[test]
fn test_sorted_indices_asc() { ... }
#[test]
fn test_query_filter_by_fname() { ... }
#[test]
fn test_query_filter_by_search() { ... }
#[test]
fn test_query_filter_by_time() { ... }
#[test]
fn test_query_pagination() { ... }
#[test]
fn test_detail_lookup_found() { ... }
#[test]
fn test_detail_lookup_not_found() { ... }
#[test]
fn test_detail_fields_ordered() { ... }
```

- [ ] **Step 6: Run store tests to verify they fail**

Run: `cd apps/gui/src-tauri && cargo test 2>&1 | grep "FAILED\|error"`
Expected: FAILED tests for unimplemented methods

- [ ] **Step 7: Implement store methods**

HrLogStore:
- `new()` → empty store
- `load_from_dir(root)` → open `root/db/log.db`, query HrLogV3, parse JSON, build fname/group counts
- `sorted_indices(dir)` → indices sorted by ts
- `query(q)` → filter + sort + paginate, return rows with derived display fields
- `detail(id)` → find by id, return parsed fields with labels

- [ ] **Step 8: Run all tests to verify they pass**

Run: `cd apps/gui/src-tauri && cargo test hrlog_store 2>&1`
Expected: all hrlog_store tests pass

### Task 2: Rust Backend Tauri Integration (lib.rs)

**Files:**
- Modify: `apps/gui/src-tauri/src/lib.rs`

- [ ] **Step 1: Add module declaration**

Add `mod hrlog_store;` to lib.rs after the existing module declarations (around line 9).

- [ ] **Step 2: Register HrLogStore in Tauri state**

Add `.manage(std::sync::Mutex::new(hrlog_store::HrLogStore::new()))` alongside existing stores.

- [ ] **Step 3: Add Tauri commands**

```rust
#[derive(serde::Deserialize)]
pub struct HrLogQueryPayload {
    pub sort_dir: Option<String>,
    pub fnames: Option<Vec<String>>,
    pub search: Option<String>,
    pub time_from: Option<i64>,
    pub time_to: Option<i64>,
    pub offset: usize,
    pub limit: usize,
}

#[tauri::command]
fn load_hrlog(
    root: String,
    state: tauri::State<std::sync::Mutex<hrlog_store::HrLogStore>>,
) -> Result<hrlog_store::HrLogMeta, String> {
    let mut store = state.lock().map_err(|e| format!("锁错误: {}", e))?;
    store.load_from_dir(&root)
}

#[tauri::command]
fn query_hrlog(
    payload: HrLogQueryPayload,
    state: tauri::State<std::sync::Mutex<hrlog_store::HrLogStore>>,
) -> Result<hrlog_store::HrLogQueryResult, String> {
    let store = state.lock().map_err(|e| format!("锁错误: {}", e))?;
    let q = hrlog_store::HrLogQuery {
        sort_dir: match payload.sort_dir.as_deref() {
            Some("asc") => csv_store::SortDir::Asc,
            _ => csv_store::SortDir::Desc,
        },
        fnames: payload.fnames,
        search: payload.search,
        time_from: payload.time_from,
        time_to: payload.time_to,
        offset: payload.offset,
        limit: payload.limit.max(1).min(500),
    };
    Ok(store.query(&q))
}

#[tauri::command]
fn fetch_hrlog_detail(
    id: i64,
    state: tauri::State<std::sync::Mutex<hrlog_store::HrLogStore>>,
) -> Result<hrlog_store::HrLogDetail, String> {
    let store = state.lock().map_err(|e| format!("锁错误: {}", e))?;
    store.detail(id).ok_or_else(|| format!("未找到日志记录 id={}", id))
}
```

- [ ] **Step 4: Register commands in invoke_handler**

Add `load_hrlog, query_hrlog, fetch_hrlog_detail,` to the `generate_handler![]` macro.

- [ ] **Step 5: Verify compilation**

Run: `cd apps/gui/src-tauri && cargo check 2>&1`
Expected: Compilation succeeds

### Task 3: Frontend Store (hrlogStore.ts)

**Files:**
- Create: `apps/gui/src/lib/hrlogStore.ts`

- [ ] **Step 1: Write TypeScript types matching Rust structs**

```typescript
export interface HrLogEventRow {
  id: number;
  ts: number;
  type_name: string;
  subtype: string;
  summary: string;
  fname: string;
}

export interface HrLogMeta {
  total: number;
  fname_counts: [string, string, number][];  // [fname, cn_name, count]
  group_counts: [string, number][];           // [group_name, count]
}

export interface HrLogQueryResult {
  rows: HrLogEventRow[];
  total: number;
  offset: number;
  limit: number;
  fname_counts: [string, string, number][];
  group_counts: [string, number][];
}

export interface HrLogField {
  label: string;
  value: string;
}

export interface HrLogDetail {
  id: number;
  ts: number;
  raw_detail: string;
  fields: HrLogField[];
}

export interface HrLogQueryPayload {
  sort_dir?: "asc" | "desc";
  fnames?: string[];
  search?: string;
  time_from?: number;
  time_to?: number;
  offset: number;
  limit: number;
}
```

- [ ] **Step 2: Write invoke wrapper functions**

```typescript
export async function loadHrLog(root: string): Promise<HrLogMeta> { ... }
export async function queryHrLog(payload: HrLogQueryPayload): Promise<HrLogQueryResult> { ... }
export async function fetchHrLogDetail(id: number): Promise<HrLogDetail> { ... }
```

- [ ] **Step 3: Add category/group constants**

```typescript
export const FNAME_TO_CN: Record<string, string> = { ... }
export const GROUP_HIERARCHY: Record<string, string[]> = { ... }
export const GROUP_ORDER: string[] = [ ... ]
```

### Task 4: Frontend Route (hrlog.tsx)

**Files:**
- Create: `apps/gui/src/routes/hrlog.tsx`

This is the main page with:
- "选择数据包" button when no data loaded
- Filter bar: group selector → fname selector, time range (quick presets), search box
- Virtual table with 4 columns: 时间, 类别, 功能, 摘要
- Detail panel (bottom): key-value fields from detail JSON
- Loading/empty states

### Task 5: Nav Integration + Smoke Test

**Files:**
- Modify: `apps/gui/src/components/Nav.tsx`

- [ ] **Step 1: Add /hrlog route to Nav.tsx**

Add `{ label: "安全日志", path: "/hrlog" }` to the tabs list.

- [ ] **Step 2: Add route preloader**

Add `"/hrlog": () => import("~/routes/hrlog"),` to routePreloaders.

- [ ] **Step 3: Build and verify**

Run: `cd apps/gui && pnpm build` (or the project's build command)
Expected: Build succeeds, route appears in navigation.
