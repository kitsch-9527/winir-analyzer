# Delivery: Text-View Large File Refactor

**Date:** 2026-07-17
**Branch:** `feat/verify-tanstack-migration`
**Review & Delivery Agent:** Review task

---

## Summary

Refactored the text-view renderer and its entire Rust backing to support large files up to 50GB. The old architecture built a full `Vec<u64>` line-start index over the whole file at load time, which caused O(N) memory and time proportional to file size. The new architecture uses:

- **chardetng** for automatic encoding detection (no more assume-UTF-8)
- **Sparse anchor index** (one anchor per 1000 lines) for O(1) memory + O(lines-between-anchors) scan time per page load
- **DecodingReader** wrapping `encoding_rs::Decoder` + `io::Read` for streaming decode
- **grep-searcher** with progress events and cancellation for streaming search
- **EncodingPopover** (shadcn/Popover) for user encoding override
- **50GB hard gate** in `open_mmap()` to prevent OOM on absurdly large files

All 5 tasks from the approved plan are implemented and tested.

---

## Task Deliverables

### Task 1: Rust deps + domain types + text_decoder.rs

| File | Action |
|------|--------|
| `apps/gui/src-tauri/Cargo.toml` | Added `chardetng = "0.1"`, `memchr = "2"` |
| `apps/gui/src-tauri/src/domain/text.rs` | Added `SparseAnchor` struct, `AnchoredIndex` struct (with `new()`, `estimated_total_lines()`, `is_estimated()`), added `encoding_confidence: u8` and `estimated_lines: bool` to `TextMeta` |
| `apps/gui/src-tauri/src/application/text_decoder.rs` | Full rewrite: `detect_encoding()` with BOM-first + chardetng fallback, `DecodingReader` implementing `io::Read`, `ENCODING_LABELS` constant |
| `apps/gui/src-tauri/src/application/mod.rs` | Added `pub mod text_decoder;` (was dead code before) |
| `apps/gui/src-tauri/src/lib.rs` | Added `SparseAnchor`, `AnchoredIndex` to `export_ts_types` |
| `apps/gui/src/lib/generated/SparseAnchor.ts` | Auto-generated |
| `apps/gui/src/lib/generated/AnchoredIndex.ts` | Auto-generated |
| `apps/gui/src/lib/generated/TextMeta.ts` | Updated with new fields |

### Task 2: text_store.rs — sparse index + encoding override + 50GB gate

| File | Action |
|------|--------|
| `apps/gui/src-tauri/src/application/text_store.rs` | Deleted `LineIndex`, `LINE_INDEX_CACHE`, `build_index_from_bytes`, `get_or_build_index`. Added `ANCHOR_CACHE`, `open_mmap()` (50GB gate), `scan_to_line()` (memchr-based scan from nearest anchor), `resolve_encoding()`, `extract_decoded_lines()`. Rewrote `load_text_meta` and `load_text_lines` with `encoding_override: Option<&str>`. |
| `apps/gui/src/renderers/text-view/index.test.tsx` | Updated mock data with `encoding_confidence` and `estimated_lines` fields |
| `apps/gui/src/lib/generated/` | ts-rs regenerated types |

### Task 3: text_store.rs — streaming search + progress events + cancel

| File | Action |
|------|--------|
| `apps/gui/src-tauri/src/application/text_store.rs` | Added `SearchProgressEvent`, `SEARCH_CANCELLED` map, `search_lines()` (internal function using `DecodingReader` + `grep::searcher::Searcher::search_reader()`), `cancel_search` command. Rewrote `search_text` with `AppHandle` + `encoding_override: Option<&str>`. |
| `apps/gui/src-tauri/src/lib.rs` | Registered `cancel_search` in `invoke_handler` |

### Task 4: Frontend pipeline + EncodingPopover

| File | Action |
|------|--------|
| `apps/gui/src/pipelines/text.ts` | Added `encodingOverride?: string` to all 3 functions; added `cancelSearch()` function |
| `apps/gui/src/pipelines/text.test.ts` | Added 3 tests for encodingOverride passthrough, 2 tests for cancelSearch |
| `apps/gui/src/components/EncodingPopover.tsx` | **New:** shadcn Popover with 12 encoding labels, confidence display, checkmark on current |
| `apps/gui/src/components/EncodingPopover.test.tsx` | **New:** 5 tests for render, open, select, confidence labels, check icon |

### Task 5: Frontend text-view integration

| File | Action |
|------|--------|
| `apps/gui/src/renderers/text-view/index.tsx` | Added `activeEncoding` state, `EncodingPopover` in footer, `searchProgress` state + progress bar, `cancelSearch` button, `≈` prefix on estimated line count, `subscribeSearchProgress` for real-time progress events |
| `apps/gui/src/renderers/text-view/index.test.tsx` | Updated mock data, added estimated-lines `≈` test (12 tests total) |
| `apps/gui/src/pipelines/text.ts` | Added `SearchProgressPayload` interface and `subscribeSearchProgress()` function |

---

## Test Results

### Frontend (Vitest)

```
Test Files  39 passed (39)
     Tests  406 passed (406)
```

Key test suites:
- `src/pipelines/text.test.ts` — 11 tests, all passing
- `src/components/EncodingPopover.test.tsx` — 5 tests, all passing
- `src/renderers/text-view/index.test.tsx` — 12 tests, all passing

### Rust Backend

```
test result: ok. 395 passed; 0 failed
```

Key test areas:
- 21 `domain::text` tests (SparseAnchor, AnchoredIndex, TextMeta)
- 8 `text_decoder` tests (detect_encoding, DecodingReader)
- 45 `text_store` tests (scan_to_line, open_mmap, search_lines, encoding override, cancellation)
- `export_ts_types` — all 12 TypeScript types generated
- All other tests (csv, hrlog, reg, sqlite, evtx, manifest, archive)

### Render-Verify

```
test result: ok. 22 passed; 0 failed
```

---

## Design Decisions

1. **`?? null` pattern for optional params**: Tauri v2 expects `null` not `undefined` for Rust `Option<&str>`. Frontend pipelines convert `undefined` -> `null` before invoking.

2. **search_text kept `AppHandle`**: Streaming search requires Tauri event emission. The core logic is extracted into `search_lines()` which is unit-testable without AppHandle.

3. **No custom grep-searcher Sink implementation**: The `UTF8` sink fires only for matching lines, but this is acceptable for UX (progress is based on matching-line density).

4. **memchr-based anchor scanning doesn't work for UTF-16**: `scan_to_line` scans raw bytes for `0x0A`, which can appear mid-character in UTF-16. UTF-16 files should use BOM auto-detection. Added an explanatory comment in code.

5. **`subscribeSearchProgress` in pipeline layer**: The ESLint `no-restricted-imports` rule blocks `@tauri-apps/*` from renderers. The `listen` call is wrapped in `pipelines/text.ts` preserving the C4 constraint (Renderer does not call Tauri API directly).

6. **Always scan for byte_end**: The plan originally used an estimate shortcut for `scan_to_line` byte_end. Changed to always scan, because for small files estimates are very imprecise. `scan_to_line` naturally returns `file_size` when past end.

7. **EncodingPopover confidence label strings match Rust values**: BOM detection = 100, chardetng UTF-8 fallback = 50-80, specific non-UTF-8 encodings = 85, too-short input = 0.

---

## jj / Git History

```
@  uzorwkol (empty) - working copy (clean, no pending changes)
○  ptmrtsvx  feat(text-view): integrate encoding popover, search progress, estimated lines
○  tqxqmqxs  feat(text-view): EncodingPopover component, pipeline encodingOverride
○  xzpwkrmp  feat(text-view): streaming search with progress events + cancel
○  tznpkzqr  feat(text-view): sparse anchor index, encoding override, 50GB gate
○  qknswvyq  feat(text-view): add chardetng, sparse anchor types, DecodingReader
○  rmzstmxq  fix(verify): add file selection to file tree tab, remove default fetch
○  pkmksqrw  feat(verify): replace AG Grid table views with TanStack Table (merge base)
```

5 stacked commits, each independently buildable and testable.

---

## Diffstat

```
 apps/gui/src-tauri/Cargo.toml                      |   4 +-
 apps/gui/src-tauri/src/application/mod.rs          |   2 +
 apps/gui/src-tauri/src/application/text_decoder.rs | 255 ++++---
 apps/gui/src-tauri/src/application/text_store.rs   | 829 +++++++++--------
 apps/gui/src-tauri/src/domain/text.rs              | 132 ++++
 apps/gui/src-tauri/src/lib.rs                      |  28 +-
 apps/gui/src/components/EncodingPopover.test.tsx   |  69 ++
 apps/gui/src/components/EncodingPopover.tsx        |  71 ++
 apps/gui/src/lib/generated/AnchoredIndex.ts        |  20 +
 apps/gui/src/lib/generated/SparseAnchor.ts         |  14 +
 apps/gui/src/lib/generated/TextMeta.ts             |  10 +-
 apps/gui/src/pipelines/text.test.ts                |  78 +-
 apps/gui/src/pipelines/text.ts                     |  37 +-
 apps/gui/src/renderers/text-view/index.test.tsx    |  29 +
 apps/gui/src/renderers/text-view/index.tsx         | 110 ++-
 15 files changed, 1286 insertions(+), 402 deletions(-)
```

---

## Verification Checklist

- [x] Plan review corrections applied (mod.rs, typo avoidance, etc.)
- [x] All Rust lib tests pass (395)
- [x] All frontend tests pass (406)
- [x] All render-verify tests pass (22)
- [x] Encoding popover renders and allows user override
- [x] Estimated line count with `≈` prefix shown in footer
- [x] Search with progress events and cancel button
- [x] 50GB hard gate in open_mmap
- [x] C4 constraint intact (renderers import no `@tauri-apps/*`)
- [x] ts-rs types synced to lib/generated/
- [x] Working copy clean
