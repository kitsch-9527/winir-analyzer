# EVTX Rules Engine Integration

## 1. Summary

The EVTX Rules Engine brings rule-driven analysis to EVTX files within the GUI. Users select YAML rule files matching EVTX channels/event IDs, run a parsing pipeline with real-time progress, and inspect the resulting SQLite database through a tabbed AG Grid interface.

Capabilities added:

- **Rule discovery** — scan a directory for YAML rule definitions, pre-filter by EVTX channel match
- **Event parsing with progress** — count and batch-insert events into SQLite with `parse-progress` Tauri events (0–100%)
- **Generated manifest** — `report.json` with `render: "evtx-view"` so the output is auto-discovered by the app's manifest-driven architecture
- **Tabbed table browser** — list analysis DB tables, switch between them, paginate, search, filter, sort
- **Re-analysis** — re-run analysis on the same EVTX with different rules

## 2. Architecture (DDD Layers)

```
┌─────────────────────────────────────────────────────────────┐
│                    Presentation (TS/React)                    │
│                                                              │
│  EvtxRuleSelector  ─── scanEvtxChannels() / listRules()      │
│       │                     (invoke → Rust commands)          │
│       ▼                                                       │
│  EvtxProgress  ◄──── parse-progress Tauri events              │
│       │                                                       │
│       ▼                                                       │
│  EvtxViewRenderer ─── parseEvtxFile() → start parse           │
│       │              getEvtxAnalysisTables() / queryEvtxAnalysis()
│       │                     (invoke → Rust commands)           │
│       ▼                                                       │
│  AG Grid (tabbed, paginated, searchable)                      │
│                                                              │
│  Pipeline layer:                                             │
│    apps/gui/src/pipelines/evtx-analysis.ts                    │
└───────────────────────┬─────────────────────────────────────┘
                        │  Tauri invoke
┌───────────────────────▼─────────────────────────────────────┐
│                   Application (Rust + IO)                     │
│                                                              │
│  evtx_analysis::scan_evtx_channels()  — scan .evtx channels  │
│  evtx_analysis::list_rules()          — read YAML rule files │
│  evtx_analysis::parse_evtx_file()     — parse → events.db    │
│  evtx_analysis::get_evtx_analysis_tables()                   │
│  evtx_analysis::query_evtx_analysis()  — paginated SQL query │
│                                                              │
│  Internal: parse_evtx_to_db() (no Tauri dep, testable)       │
│            write_evtx_report() (generates report.json)       │
│            count_evtx_events() (fast pre-pass)               │
└───────────────────────┬─────────────────────────────────────┘
                        │  depends on
┌───────────────────────▼─────────────────────────────────────┐
│                    Domain (Rust, zero IO)                     │
│                                                              │
│  hotech-evtx-core::                                        │
│    parser::open_evtx / iter_events   — EVTX binary parsing   │
│    storage::sqlite::EventsDb         — bulk-insert wrapper   │
│    ParsedEvent                       — event data struct     │
└─────────────────────────────────────────────────────────────┘
```

### Data flow

1. User opens an EVTX file (`source.path` ends in `.evtx`)
2. `EvtxViewRenderer` enters "selector" mode, shows `EvtxRuleSelector`
3. Selector loads channels (via `scan_evtx_channels`) and rules (via `list_rules`), pre-selects channel-matched rules
4. User picks `messages.db` and clicks "Start"
5. `EvtxViewRenderer` transitions to "running" mode → `ParseRunner` → `parseEvtxFile()`
6. Rust `parse_evtx_file()` emits `parse-progress` events; `EvtxProgress` listens and displays progress bar
7. On completion, `EvtxProgress` auto-navigates to the output directory
8. App finds `report.json` → source has `render: "evtx-view"` → `EvtxViewRenderer` mounts in "grid" mode
9. Renderer loads table list, queries first table, renders in tabbed AG Grid

### Three-state machine

`EvtxViewRenderer` has three mutually-exclusive modes:

| Mode       | Trigger                                          | UI                                          |
|------------|--------------------------------------------------|---------------------------------------------|
| `selector` | `source.path` ends in `.evtx`                    | `EvtxRuleSelector` (rules + msg.db picker)  |
| `running`  | User clicks "Start"                              | `EvtxProgress` (progress bar + auto-nav)    |
| `grid`     | `source.path` is `.db` (from manifest)           | Tabbed AG Grid with table browser           |

## 3. File Manifest

### New files

| File | Description |
|------|-------------|
| `apps/gui/src-tauri/src/application/evtx_analysis.rs` | All Rust backend commands for EVTX analysis: rule listing, channel scanning, parsing with progress, SQLite table listing and paginated querying |
| `apps/gui/src/pipelines/evtx-analysis.ts` | Frontend pipeline: `invoke` wrappers for all 5 Tauri commands + TS interfaces (`RuleInfo`, `ParseProgress`, `TableInfo`, `QueryResult`) |
| `apps/gui/src/renderers/evtx-view/index.tsx` | `EvtxViewRenderer` — dual-mode renderer (selector → running → grid), tabbed AG Grid with re-analyze button |
| `apps/gui/src/renderers/evtx-view/index.test.tsx` | 12 test cases for EvtxViewRenderer: selector mode, grid mode loading, tab switching, pagination, empty state, re-analyze flow |
| `apps/gui/src/components/evtx-rule-selector.tsx` | `EvtxRuleSelector` — scans EVTX channels + lists YAML rules, shows matched/unmatched, pick messages.db, start analysis |
| `apps/gui/src/components/evtx-rule-selector.test.tsx` | 5 test cases: loading, rules display with channel match badge, error state, empty rules, disabled start |
| `apps/gui/src/components/evtx-progress.tsx` | `EvtxProgress` — listens for `parse-progress` events, shows progress bar, auto-navigates to output dir on completion |
| `apps/gui/src/components/evtx-progress.test.tsx` | 6 test cases: initial state, percentage display, progress bar width, navigation on completion, onDone callback, single-navigation guard |

### Modified files

| File | Change |
|------|--------|
| `apps/gui/src-tauri/src/lib.rs` | Registered 5 new Tauri commands: `scan_evtx_channels`, `list_rules`, `parse_evtx_file`, `get_evtx_analysis_tables`, `query_evtx_analysis` |
| `apps/gui/src-tauri/Cargo.toml` | Added `serde_yaml = "0.9"` dependency for YAML rule file parsing; `hotech-evtx-core` dep for event parsing |
| `apps/gui/src/renderers/index.tsx` | Added `"evtx-view"` to `KNOWN_RENDERERS` array and `rendererMap` |
| `apps/render-verify/src/check.rs` | Added `"evtx-view"` to `KNOWN_RENDERERS` constant (sync test enforces match) |

### Dependencies added

| Crate | Version | Reason |
|-------|---------|--------|
| `serde_yaml` | 0.9 | Parse YAML rule definition files |
| `hotech-evtx-core` | local | EVTX parsing (`parser`, `storage::sqlite`, `ParsedEvent`) |

## 4. Command Reference (Tauri)

### `scan_evtx_channels`

- **Purpose**: Scan an EVTX file and return all unique Windows Event Log channel names present
- **Params**:
  - `path: String` — absolute path to `.evtx` file
- **Returns**: `Vec<String>` — channel names (e.g. `["Security", "System"]`)
- **Errors**: Invalid path, unreadable EVTX

### `list_rules`

- **Purpose**: Read and parse all `.yaml` rule files from a directory, returning structured `RuleInfo`
- **Params**:
  - `rules_dir: String` — directory containing YAML rule files
- **Returns**: `Vec<RuleInfo>` where:
  - `name: String` — human-readable rule name
  - `table: String` — target table name in analysis DB
  - `channels: Vec<String>` — matching channels
  - `event_ids: Vec<u32>` — matching event IDs
  - `file_path: String` — absolute path to YAML file
- **Skips**: non-`.yaml` files, unreadable files, malformed YAML (logs errors to stderr)

### `parse_evtx_file`

- **Purpose**: Parse an EVTX file, write events to SQLite DB, emit progress events, generate `report.json`
- **Params**:
  - `evtx_path: String` — absolute path to `.evtx` file
  - `rules_paths: Vec<String>` — selected YAML rule file paths
  - `_msg_db_path: String` — path to `messages.db` (reserved for future message resolution)
  - `output_dir: String` — directory to write `events.db` + `report.json`
- **Returns**:`String` — the `output_dir` path (success signal)
- **Events emitted**: `parse-progress` with `{ current: usize, total: usize, percent: f64 }`
- **Side effects**:
  - Creates `output_dir/events.db` (SQLite with `events` table, 5 indexes)
  - Creates `output_dir/report.json` with `render: "evtx-view"`

### `get_evtx_analysis_tables`

- **Purpose**: List all user tables in the EVTX analysis SQLite database
- **Params**:
  - `db_path: String` — absolute path to `events.db`
- **Returns**: `Vec<TableInfo>` where:
  - `name: String` — raw table name
  - `label: String` — human-readable label (snake_case → Title Case)

### `query_evtx_analysis`

- **Purpose**: Paginated query of any table in the analysis database
- **Params**:
  - `db_path: String` — absolute path to database
  - `table: String` — table name (validated: alphanumeric + underscore only)
  - `offset: usize` — row offset
  - `limit: usize` — page size (clamped to 1–500, default 500)
- **Returns**: `QueryResult`:
  - `columns: Vec<String>` — column names
  - `rows: Vec<Vec<JsonValue>>` — data rows (all values as strings or null)
  - `total: usize` — total row count (unfiltered)
- **Security**: Table name validated against SQL injection (`validate_table_name`)

## 5. API Reference (Frontend Pipeline)

File: `apps/gui/src/pipelines/evtx-analysis.ts`

### `scanEvtxChannels(path: string): Promise<string[]>`
Invokes `scan_evtx_channels` — scan EVTX for channel names.

### `listRules(rulesDir: string): Promise<RuleInfo[]>`
Invokes `list_rules` — list YAML rule definitions.

### `parseEvtxFile(evtxPath: string, rulesPaths: string[], msgDbPath: string, outputDir: string): Promise<string>`
Invokes `parse_evtx_file` — start EVTX parsing. The `ParseProgress` events are received separately via Tauri event listener (see `EvtxProgress` component).

### `getEvtxAnalysisTables(dbPath: string): Promise<TableInfo[]>`
Invokes `get_evtx_analysis_tables` — list tables in analysis DB.

### `queryEvtxAnalysis(dbPath: string, table: string, offset: number, limit: number): Promise<QueryResult>`
Invokes `query_evtx_analysis` — paginated SQL query.

### TypeScript Interfaces

```typescript
interface RuleInfo {
  name: string;
  table: string;
  channels: string[];
  event_ids: number[];
  file_path: string;
}

interface ParseProgress {
  current: number;
  total: number;
  percent: number;
}

interface TableInfo {
  name: string;
  label: string;
}

interface QueryResult {
  columns: string[];
  rows: string[][];
  total: number;
}
```

## 6. Test Coverage

### Rust tests (in `evtx_analysis.rs`)

| Test | What it verifies |
|------|-----------------|
| `test_scan_evtx_channels_invalid_path` | Returns error on nonexistent file |
| `test_scan_evtx_channels_with_real_file` | Scans real EVTX, finds "Security" channel |
| `test_list_rules_nonexistent_dir` | Returns error on nonexistent directory |
| `test_list_rules_empty_dir` | Returns empty vec for empty directory |
| `test_list_rules_with_valid_yaml` | Parses valid YAML, checks all RuleInfo fields |
| `test_list_rules_skips_non_yaml_files` | Only `.yaml` files are parsed |
| `test_list_rules_skips_malformed_yaml` | Skips bad YAML, parses good ones |
| `test_parse_evtx_to_db_creates_events_db` | Full pipeline: parse → events.db with rows, report.json with all fields |
| `test_parse_evtx_to_db_invalid_path` | Returns error on nonexistent EVTX |
| `test_get_evtx_analysis_tables_from_real_db` | Lists tables from parsed DB, checks label formatting |
| `test_get_evtx_analysis_tables_invalid_path` | Returns error on nonexistent DB |
| `test_query_evtx_analysis_with_events_table` | Paginated query, column presence, row count, offset pagination |
| `test_query_evtx_analysis_invalid_table` | Error on nonexistent table |
| `test_query_evtx_analysis_invalid_table_name` | Rejects SQL injection attempt |
| `test_query_evtx_analysis_limit_clamping` | Limit 0→1, limit 1000→500 |

Run: `cargo test -p hotech-analyzer-gui -- application::evtx_analysis`

### Frontend tests (vitest)

| File | Tests | What it verifies |
|------|-------|-----------------|
| `evtx-rule-selector.test.tsx` | 5 | Loading state, rules display with channel match badge, error state, empty rules message, disabled start button |
| `evtx-progress.test.tsx` | 6 | Initial state, progress percentage, progress bar width, navigation on complete, onDone callback, single-navigation guard |
| `evtx-view/index.test.tsx` | 12 | Selector mode rendering, transition to running, table loading, tab bar, default table query, AG Grid data display, search bar, re-analyze button, re-analyze → selector, tab switching query, empty state |

Run: `bun vitest run`

### Sync check (render-verify)

| Test | What it verifies |
|------|-----------------|
| `test_known_renderers_in_sync_with_gui` | `KNOWN_RENDERERS` in `check.rs` matches frontend's `KNOWN_RENDERERS` (includes `"evtx-view"`) |

Run: `cargo test -p render-verify`

## 7. Commit History

Commits implementing this feature, from earliest to latest:

| Hash | Message |
|------|---------|
| `317e29c7` | feat(evtx-analysis): add hotech-evtx-core dep and scan_evtx_channels command |
| `12f7d38b` | feat(evtx-analysis): register scan_evtx_channels in lib.rs invoke_handler |
| `4803838b` | feat(evtx-view): add pipeline, renderer skeleton, and register in render-verify |
| `0cc35e78` | feat(evtx): add list_rules backend command with RuleInfo struct |
| `2a6c19b2` | feat(evtx): add listRules frontend pipeline and rule selector component |
| `8af38c7e` | feat(evtx): add parse_evtx_file, get_evtx_analysis_tables, query_evtx_analysis commands |
| `8d2e302a` | feat(evtx): add frontend pipeline, progress component, and tabbed grid view |
| `7176fc96` | test(evtx): add frontend tests for EvtxRuleSelector component |
| `9351feae` | feat(evtx): add enhanced report.json generation with duration, channel, and rules_used |

## 8. Usage Guide

### Step 1: Open an EVTX file

Through the app's file browser, navigate to a `.evtx` file and open it. The EVTX Rules Engine integration activates when the file has a `.evtx` extension.

### Step 2: Configure rules

The rule selector shows:

- **Left section**: The EVTX filename and detected channels (e.g. "Security", "System")
- **Rule list**: All `.yaml` rule files found in the report directory
  - Rules matching the EVTX channels are highlighted with a "匹配通道" badge and sorted first
  - Each rule shows its name, target table, and matching event IDs
  - Check/uncheck rules to include/exclude them from analysis
- **Bottom bar**: "选择 messages.db" button to pick a Windows Event Log message database (required)
- **Start button**: Enabled only when at least one rule is selected AND a messages.db is chosen

### Step 3: Run analysis

Click "开始解析 (N 规则)". The view switches to a progress screen showing:

- Spinning loader with "正在解析 EVTX..."
- Current/total event count and percentage
- Progress bar

### Step 4: View results

When parsing completes, the app auto-navigates to the output directory. The `report.json` is discovered by the manifest system and the source is rendered with `evtx-view`:

- **Top bar**: "重新分析" button (back to rule selector) and search input
- **Tab bar**: One tab per table in the analysis database (e.g. "Events", "Alerts", ...)
- **AG Grid**: The selected table displayed with:
  - Pagination (100 rows per page)
  - Column sorting
  - Column filtering
  - Quick text search

### Step 5: Re-analyze

Click "重新分析" to go back to the rule selector, adjust rule selections or messages.db, and run analysis again.

### YAML Rule Format

```yaml
name: Logon Events
table: logons
channels:
  - Security
event_ids:
  - 4624
  - 4625
```

- `name` is displayed in the rule selector UI
- `table` is the target table name in `events.db` (currently reserved; all events go to the `events` table)
- `channels` filters rules by matching EVTX channel
- `event_ids` filters rules by matching event IDs

### Output files

After analysis, the output directory contains:

- `events.db` — SQLite database with an `events` table containing all parsed events (25+ columns: event_record_id, timestamp, provider_name, event_id, level, channel, computer, message, etc.) with 5 indexes (timestamp, level, channel, provider_name, event_id)
- `report.json` — Manifest file with `render: "evtx-view"` for auto-discovery by the app
