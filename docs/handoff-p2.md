# Phase 2 Handoff: Manifest Cache and load_archive

## Current State

Phase 2 is **complete**. Two new Rust-side features have been added to support the upcoming GlobalCache removal on the frontend.

### Changes Made

#### 1. Manifest Cache (`application/manifest_service.rs`)

- Added **`MANIFEST_CACHE`**: `pub static LazyLock<Mutex<HashMap<String, Report>>>`
  - Keyed by canonicalized report directory path
  - Uses `std::sync::LazyLock` (Rust 1.80+, no external crate)
  - Exposed as `pub` so `archive_service` can write to it
- **`peek_report`** now also writes to cache after reading
- New **`get_manifest`** command: checks cache first, falls back to `get_report` (disk read), then caches result
- Registered in `lib.rs` invoke handler

#### 2. Archive Service (`application/archive_service.rs`) — NEW FILE

- New **`cmd_load_archive`** Tauri command:
  - Accepts archive path (ZIP or directory)
  - **Directory mode**: reads `report.json` directly, caches manifest, returns path
  - **ZIP mode**: extracts to temp dir via existing `decompress::decompress_file`, locates `report.json` (direct or one subdirectory deep), caches manifest, returns extracted path
- Helper functions: `create_temp_dir`, `find_report_root`
- Module registered in `application/mod.rs` and command registered in `lib.rs`

### Test Status

- **363 tests pass** (same as Phase 1 count)
- **0 failures**
- New tests (14 total):
  - 6 in `manifest_service::tests`: `test_get_manifest_reads_from_disk_on_first_call`, `test_get_manifest_returns_cached_on_second_call`, `test_get_manifest_nonexistent_path_returns_error`, `test_peek_report_populates_cache`, `test_get_manifest_returns_same_as_get_report`, `test_manifest_cache_cleared_on_full_test`
  - 8 in `archive_service::tests`: `test_load_archive_from_directory`, `test_load_archive_from_directory_caches_manifest`, `test_load_archive_from_directory_no_report_json_returns_error`, `test_load_archive_nonexistent_path_returns_error`, `test_load_archive_from_zip_direct_report_json`, `test_load_archive_from_zip_with_subdir`, `test_load_archive_from_zip_caches_manifest`, `test_load_archive_from_zip_no_report_json_returns_error`, `test_load_archive_invalid_zip_returns_error`, `test_find_report_root_direct`, `test_find_report_root_in_subdir`, `test_find_report_root_not_found`

### Key Constraints Maintained

- Domain layer has **zero** IO references (no `std::fs`, `File`, `Mutex`, `tauri`)
- Application layer depends on domain layer only
- `MANIFEST_CACHE` uses `std::sync::LazyLock` (Rust 1.80+, no `once_cell` needed)
- No traits, no premature abstraction — plain `Mutex<HashMap>`
- TDD followed: tests written first, then implementation

### Key Paths

- Application manifest service: `apps/gui/src-tauri/src/application/manifest_service.rs`
- Application archive service: `apps/gui/src-tauri/src/application/archive_service.rs` (NEW)
- Application module declarations: `apps/gui/src-tauri/src/application/mod.rs`
- Command registration: `apps/gui/src-tauri/src/lib.rs`
- Domain types: `apps/gui/src-tauri/src/domain/report.rs`

### What's Next (Phase 3)

Phase 3 will focus on the frontend:
1. Replace frontend GlobalCache with `get_manifest` calls that use the Rust-side cache
2. Update the data loading flow to use `cmd_load_archive` for ZIP imports
3. Remove the old `loadReport` / `cacheReport` pattern from the frontend
