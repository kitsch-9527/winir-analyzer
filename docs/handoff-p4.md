# Phase 4 Handoff: Renderer Pure Presentation (No Tauri API Calls)

## Summary

Phase 4 removes all `@tauri-apps/api/core` direct imports from the 5 renderers. Each renderer now imports its data via `~/pipelines/*` modules, self-manages loading/error/empty three-state, and only receives `{source, reportRoot}` from props.

Previously, renderers used dynamic `import("@tauri-apps/api/core")` + `.invoke(...)` inside `useEffect`. Now they call `load*` functions from `pipelines/` which encapsulate the Tauri invoke.

## Changes Made

### 1. csv-table/index.tsx
- Removed `import("@tauri-apps/api/core")` dynamic import
- Now imports `loadCsvTable` and `TableData` from `~/pipelines/csv`
- Same three-state pattern: loading/error/empty (visuals unchanged)

### 2. json-table/index.tsx
- Same transformation as csv-table
- Now imports `loadJsonTable` and `TableData` from `~/pipelines/json`

### 3. text-view/index.tsx
- Same transformation
- Now imports `loadText` from `~/pipelines/text`

### 4. evtx-view/index.tsx
- Transformed from static placeholder to three-state component
- Now imports `loadEvtx` and `EvtxMeta` from `~/pipelines/evtx`
- Shows loading/error/empty states; renders meta (total, channels) on success
- Visual: still shows the placeholder "EVTX 事件日志" text plus `Total events: N`

### 5. hrlog-view/index.tsx
- Same transformation as evtx-view
- Now imports `loadHrLog` and `HrLogMeta` from `~/pipelines/hrlog`
- Shows loading/error/empty states; renders meta (total) on success
- Visual: still shows the placeholder "HrLog 安全日志" text plus `Total logs: N`

### 6. Test Files Updated
- **csv-table/index.test.tsx**: Mock `~/pipelines/csv` instead of `@tauri-apps/api/core`
- **json-table/index.test.tsx**: Mock `~/pipelines/json` instead of `@tauri-apps/api/core`
- **text-view/index.test.tsx**: Mock `~/pipelines/text` instead of `@tauri-apps/api/core`
- **evtx-view/index.test.tsx**: Expanded from 1 smoke test to 5 tests (loading, success, args, error, empty)
- **hrlog-view/index.test.tsx**: Expanded from 1 smoke test to 5 tests (loading, success, args, error, empty)

### 7. Files Deleted (confirmed non-existent)
- `lib/rs-invoke.ts` — already absent
- `lib/evtx.ts` — already absent
- `lib/perf.ts` — already absent
- `renderers/index.ts` — already absent (only `index.tsx` exists)

### 8. renderers/index.tsx
No changes needed — it was already a pure mapping table. Still uses `rendererMap` and `resolveRenderer`.

## Architecture After Phase 4

```
Renderers (pure presentation)
├── csv-table/       → loadCsvTable(reportRoot, path) via pipelines/csv
├── json-table/      → loadJsonTable(reportRoot, path) via pipelines/json
├── text-view/       → loadText(reportRoot, path) via pipelines/text
├── evtx-view/       → loadEvtx(reportRoot) via pipelines/evtx
├── hrlog-view/      → loadHrLog(reportRoot) via pipelines/hrlog
└── index.tsx        → rendererMap + resolveRenderer (unchanged)

Pipelines (thin invoke wrappers)
├── csv.ts           → invoke("cmd_load_csv")
├── json.ts          → invoke("cmd_load_json_table")
├── text.ts          → invoke("cmd_load_text")
├── evtx.ts          → invoke("cmd_load_evtx")
├── hrlog.ts         → invoke("cmd_load_hrlog")
└── index.ts         → barrel re-export
```

No renderer imports `@tauri-apps/api/core` directly. The only remaining direct Tauri API imports are in `pipelines/*.ts`, `routes/data.tsx`, and `components/TauriOverlay.tsx`.

## Test Status

- **47 tests pass** (9 test files)
- **0 failures**
- **Build succeeds** (`tsc --noEmit && vite build` passes)

## Key Paths

- csv-table: `apps/gui/src/renderers/csv-table/index.tsx`
- json-table: `apps/gui/src/renderers/json-table/index.tsx`
- text-view: `apps/gui/src/renderers/text-view/index.tsx`
- evtx-view: `apps/gui/src/renderers/evtx-view/index.tsx`
- hrlog-view: `apps/gui/src/renderers/hrlog-view/index.tsx`
- Renderer barrel: `apps/gui/src/renderers/index.tsx`
- Pipeline modules: `apps/gui/src/pipelines/*.ts`
- Data page: `apps/gui/src/routes/data.tsx`
- Tauri overlay: `apps/gui/src/components/TauriOverlay.tsx`

## What's Next (Phase 5)

Potential follow-ups:
1. Pre-load data in DataPage before routing to renderer (pass data as props)
2. Use lazy components / code-split each renderer chunk
3. Deduplicate the three-state pattern if desired (not currently planned — KISS)
4. Remove unused `lib/report.ts` helpers `peekReport`, `loadReport`, `readSourceFile` if confirmed dead
