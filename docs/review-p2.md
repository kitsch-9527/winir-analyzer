# Phase 2 Review Report

Review of `manifest_service.rs` (manifest cache) and `archive_service.rs` (load_archive command).

## 1. KISS: Cache Implementation

**PASS** — No over-engineered abstractions.

- `MANIFEST_CACHE` is a plain `LazyLock<Mutex<HashMap<String, Report>>>` — exactly what is needed, nothing more.
- Uses `std::sync::LazyLock` (Rust 1.80+ stable), avoiding external crate `once_cell` or any custom caching trait/struct.
- No LRU eviction, no TTL, no generics, no async — the frontend already owns the lifetime management (refreshes on page reload), so a simple write-through cache is appropriate.
- Both `peek_report` and `get_manifest` write to the same cache; `get_manifest` reads from cache first. This is the only duplication — acceptable for a two-entry-point design.
- The cache is `pub` so `archive_service` can write to it directly. This is a pragmatic choice; the alternative (abstracting behind a cache module with methods) would introduce indirection with no benefit for a single global HashMap.

**Minor style note:** `use std::io::Read` is imported inside the function body (`peek_report_from_zip` line 135) rather than at module scope. Works but inconsistent with the rest of the codebase.

## 2. load_archive: ZIP and Directory Mode

**PASS** — Both modes handled correctly.

- **Directory mode** (`load_archive_from_dir`): reads `report.json` directly, caches manifest, returns the dir path. Correct.
- **ZIP mode** (`load_archive_from_zip`): extracts via `decompress::decompress_file` to a unique temp dir, finds `report.json` (direct or one-level subdir), caches manifest, returns extracted root path. Correct.
- `find_report_root` correctly searches exactly one level deep — no unbounded recursion.
- `create_temp_dir` uses process ID + nanosecond timestamp to avoid collisions.
- Error messages are in Chinese, consistent with the rest of the codebase.

**Minor concern:** Temp directories from ZIP extraction are not cleaned up on error (lines 49-76). If `find_report_root` fails or `report.json` is malformed, the temp dir remains on disk. This is acceptable for the current design (temp dirs are unique and the OS can clean them eventually; the frontend also takes ownership of the path), but worth noting for future robustness.

## 3. Test Status

**PASS** — 363 tests, all passing (same as handoff report).

- `manifest_service::tests`: 6 new tests covering:
  - First call reads from disk
  - Second call returns cached value
  - Nonexistent path returns error
  - `peek_report` populates cache
  - `get_manifest` returns same result as `get_report`
  - Cache cleared before test

- `archive_service::tests`: 8 new tests covering:
  - Directory load: success, cache, missing report.json, nonexistent path
  - ZIP load: direct report.json, subdirectory report.json, cache, missing report.json, invalid ZIP
  - `find_report_root`: direct, subdir, not found

- Existing tests unaffected — all 363 pass.

## 4. Dependencies

**PASS** — No unnecessary dependencies introduced.

- `zip` crate was already a dependency (v2.2, line 29 of Cargo.toml) from the existing `decompress` module.
- `LazyLock` is std (Rust 1.80+), no crate needed.
- No `tempfile`, no `once_cell`, no additional serde derives.

## 5. Minor Issues Found and Fixed

### Issue A: Dangling doc comment in `manifest_service.rs`

**Location:** `manifest_service.rs`, lines 20-21
**Problem:** A bare `/// Peek into a report archive...` doc comment on line 20 is separated from the real doc comment (lines 22-27) by a blank line. This creates a dangling doc comment that attaches to nothing and produces a `cargo doc` warning.

**Fix applied:** Removed the dangling doc comment on line 20.

### Issue B: Duplicate `use std::io::Read` inside function body

**Location:** `manifest_service.rs`, line 135
**Problem:** `use std::io::Read` is imported inside the function body of `peek_report_from_zip` rather than at the top of the module. All other imports in the file use module-level imports.

**Fix applied:** Moved `use std::io::Read` to the module-level imports.

## Summary

**Rating: PASS with minor fixes applied.**

The implementation is straightforward, KISS-compliant, well-tested, and introduces no unnecessary dependencies. Both ZIP and directory modes of `load_archive` are correctly implemented. The two cosmetic issues (dangling doc comment and inline import) have been directly fixed.
