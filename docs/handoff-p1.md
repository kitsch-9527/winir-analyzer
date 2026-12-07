# Phase 1 Handoff: Rust DDD Reorganization

## Current State

Phase 1 of the DDD migration is **complete**. The Rust source tree has been reorganized from flat modules into a DDD-aligned layered structure.

### Directory Structure

```
apps/gui/src-tauri/src/
├── domain/                          ← Pure domain layer (no IO, no Tauri)
│   ├── mod.rs
│   ├── table_types.rs               ← TableData, ColumnDef, CellValue, ColumnType
│   ├── report.rs                    ← Report, ReportSource, ReportSummary (pure structs)
│   └── parsers/
│       ├── mod.rs
│       ├── csv.rs                   ← &[u8] → Vec<Row> (pure function)
│       └── json.rs                  ← &[u8] → Vec<Row> (pure function)
├── application/                     ← Application layer (Tauri commands, stores, IO)
│   ├── mod.rs
│   ├── csv_store.rs                 ← CSV store + CsvQueryPayload + cmd_load_csv/cmd_load_json_table
│   ├── evtx_store.rs                ← EVTX store + EvtxQueryPayload/LoadEvtxPayload + cmd_load_evtx
│   ├── evtx_sqlite.rs               ← SQLite schema + queries for EVTX
│   ├── hrlog_store.rs               ← HRLog store + HrLogQueryPayload + cmd_load_hrlog
│   ├── manifest_service.rs          ← peek_report/get_report/read_source_file/cmd_load_text
│   ├── decompress.rs                ← ZIP decompression
│   ├── file_reader.rs               ← Safe path-validated file reading
│   ├── error.rs                     ← Error types
│   └── sha1.rs                      ← SHA1 hashing
├── lib.rs                           ← Module declarations + Tauri command registration only
├── main.rs
├── cli.rs
├── bin/
└── evtx_format.rs                   ← Windows-specific EVTX formatting
```

### What Changed

1. **core/ → domain/**: `table_types.rs`, `csv_parser.rs`, `json_flattener.rs` moved to `domain/`. `file_reader.rs` moved to `application/`.
2. **Flat stateful modules → application/**: `csv_store`, `evtx_store`, `evtx_sqlite`, `hrlog_store`, `decompress`, `file_reader`, `error`, `sha1` all moved into `application/` subdirectory.
3. **renderers/ abolished**: The thin renderer facade files (`csv_table.rs`, `json_table.rs`, `text_view.rs`, `evtx_view.rs`, `hrlog_view.rs`) were deleted, with their `cmd_*` functions inlined into the corresponding store files.
4. **report.rs split**: Pure structs (`Report`, `ReportSource`, `ReportSummary`) → `domain/report.rs`. Tauri commands (`peek_report`, `get_report`, `read_source_file`, `cmd_load_text`) → `application/manifest_service.rs`.
5. **lib.rs cleaned**: Removed `mod core`, `mod renderers`, `mod report`, `mod csv_store` (etc.). Payload structs (`CsvQueryPayload`, `EvtxQueryPayload`, `LoadEvtxPayload`, `HrLogQueryPayload`) moved to respective store files. lib.rs now only declares `mod cli`, `mod domain`, `mod application`, `mod evtx_format`.
6. **All internal references updated**: `crate::core::*` → `crate::domain::*` or `crate::application::*`. Internal cross-references updated (e.g., `evtx_sqlite` references to `SortDir` now go through `crate::application::csv_store::SortDir`).

### Test Status

- **345 tests pass** (was 360 before migration; 15 tests were in the now-deleted renderer facade files)
- **0 failures**
- The 15 missing tests came from `renderers/csv_table.rs`, `renderers/json_table.rs`, `renderers/text_view.rs`, `renderers/evtx_view.rs`, `renderers/hrlog_view.rs` — these were thin integration tests that tested the facades which have been inlined. The underlying store/parser logic tests remain intact.

### Key Paths

- Domain types (structs): `E:\Code\rust\hotech-analyzer-gui\apps\gui\src-tauri\src\domain\table_types.rs`
- Domain parsers: `E:\Code\rust\hotech-analyzer-gui\apps\gui\src-tauri\src\domain\parsers\csv.rs`, `parsers\json.rs`
- Domain report structs: `E:\Code\rust\hotech-analyzer-gui\apps\gui\src-tauri\src\domain\report.rs`
- Application CSV store: `E:\Code\rust\hotech-analyzer-gui\apps\gui\src-tauri\src\application\csv_store.rs`
- Application EVTX store: `E:\Code\rust\hotech-analyzer-gui\apps\gui\src-tauri\src\application\evtx_store.rs`
- Application HRLog store: `E:\Code\rust\hotech-analyzer-gui\apps\gui\src-tauri\src\application\hrlog_store.rs`
- Application manifest service: `E:\Code\rust\hotech-analyzer-gui\apps\gui\src-tauri\src\application\manifest_service.rs`
- lib.rs: `E:\Code\rust\hotech-analyzer-gui\apps\gui\src-tauri\src\lib.rs`

### What's Next (Phase 2)

Phase 2 adds new Rust functionality:
1. **manifest cache**: Add `get_manifest` command with `MANIFEST_CACHE` (LazyLock<Mutex<HashMap>>) to `application/manifest_service.rs`
2. **load_archive command**: New `application/archive_service.rs` that accepts an archive path, decompresses it, caches the manifest, and returns the reportRoot

### Constraints Maintained

- Domain layer has **zero** IO references — no `std::fs`, `File::`, `Mutex`, or `tauri`
- Application layer depends on domain layer, not vice versa
- All function signatures are unchanged from before migration
- `cargo build` succeeds with no errors, `cargo test` passes
