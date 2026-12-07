# Phase 3 Handoff: Remove GlobalCache, URL-Driven DataPage

## Summary

Phase 3 removes the frontend `GlobalCache` context and `Nav` component, replaces them with URL-param-driven state and a props-driven `TabBar` embedded in `DataPage`. The `TauriOverlay` now calls `cmd_load_archive` directly and navigates to `/data?root=...`. The `DataPage` fetches the manifest via `get_manifest` on mount.

## Changes Made

### 1. Deleted

- **`apps/gui/src/core/GlobalCache.tsx`** — entire context (report caching, setArchive, resetSession)
- **`apps/gui/src/core/GlobalCache.test.tsx`**
- **`apps/gui/src/core/Nav.tsx`** — replaced by props-driven TabBar
- **`apps/gui/src/core/Nav.test.tsx`**

### 2. New Files

- **`apps/gui/src/components/tab-bar/index.tsx`** — props-driven tab bar extracted from old `Nav.tsx`
  - Props: `sources`, `activeModule`, `activePath`, `onTabSelect`, `onNewSession`
  - Grouping logic, dropdowns, badges preserved from old Nav
- **`apps/gui/src/components/tab-bar/index.test.tsx`** — 5 smoke tests
- **`apps/gui/src/pipelines/csv.ts`** — `loadCsvTable(reportRoot, path)` wrapping `cmd_load_csv`
- **`apps/gui/src/pipelines/json.ts`** — `loadJsonTable(reportRoot, path)` wrapping `cmd_load_json_table`
- **`apps/gui/src/pipelines/text.ts`** — `loadText(reportRoot, path)` wrapping `cmd_load_text`
- **`apps/gui/src/pipelines/evtx.ts`** — `loadEvtx(reportRoot)` wrapping `cmd_load_evtx`
- **`apps/gui/src/pipelines/hrlog.ts`** — `loadHrLog(reportRoot)` wrapping `cmd_load_hrlog`
- **`apps/gui/src/pipelines/index.ts`** — barrel re-export

### 3. Modified Files

- **`apps/gui/src/App.tsx`**
  - Removed `GlobalCacheProvider` and `Nav`
  - Kept `BrowserRouter` wrapping `Suspense` + `Routes`
  - No more `AppContent` wrapper — routes rendered directly inside `<main>`
- **`apps/gui/src/routes/data.tsx`**
  - Reads `root`, `tab`, `path` from URL search params
  - On mount (or `root` change): calls `get_manifest` via Tauri invoke
  - Auto-selects first source tab if none selected
  - Renders `TabBar` from sources array
  - `SourceView` sub-component shows summary bar + `resolveRenderer(source, reportRoot)`
- **`apps/gui/src/routes/index.tsx`**
  - Removed `useGlobalCache` — just renders `<TauriOverlay />` directly
- **`apps/gui/src/components/TauriOverlay.tsx`**
  - Removed all `useGlobalCache` usage
  - Manages own `loading`, `error` state
  - `loadArchive(path)` calls `cmd_load_archive` then navigates to `/data?root=...`
  - Uses module-level lazy `getInvoke()` to avoid dynamic import inside handler
- **`apps/gui/src/components/TauriOverlay.test.tsx`**
  - Adapted to new interface: mocks `useNavigate`, relies on `cmd_load_archive` invoke
- **`apps/gui/src/App.test.tsx`**
  - Removed unused `React` import

## Architecture After Phase 3

```
App (BrowserRouter)
  / -> IndexPage -> TauriOverlay (handles drag-drop, calls cmd_load_archive, navigates to /data)
  /data -> DataPage (reads URL params, fetches manifest, renders TabBar + renderer)
```

Data flow:
1. User drops archive -> `TauriOverlay` calls `cmd_load_archive(path)` -> returns `root` path -> `navigate("/data?root=...")`
2. `DataPage` mounts -> `get_manifest(root)` returns `Report` -> builds `TabBar` from `report.sources`
3. Tab click updates URL params -> `DataPage` finds matching source -> `resolveRenderer(source, reportRoot)`
4. Each renderer calls its own invoke internally (unchanged from Phase 2)

## Key Constraints Maintained

- Renderers unchanged — same `{source, reportRoot}` interface
- No mapping abstraction layer — `resolveRenderer` uses switch-map
- TDD followed: TabBar and TauriOverlay tests written first
- `noUnusedLocals`/`noUnusedParameters` enabled (strict mode)

## Test Status

- **39 tests pass** (9 test files)
- **0 failures**
- **TypeScript compiles clean** (`tsc --noEmit` passes)
- **Vite build succeeds**

## Key Paths

- TabBar component: `apps/gui/src/components/tab-bar/index.tsx`
- Data page: `apps/gui/src/routes/data.tsx`
- Index page: `apps/gui/src/routes/index.tsx`
- TauriOverlay: `apps/gui/src/components/TauriOverlay.tsx`
- Pipeline modules: `apps/gui/src/pipelines/*.ts`
- App root: `apps/gui/src/App.tsx`

## What's Next (Phase 4)

Potential follow-ups:
1. Pipe pipeline functions into DataPage for pre-loading data before render
2. Build out evtx-view and hrlog-view stubs with actual AG Grid tables
3. Lazy-load TabBar or DataPage chunks for faster initial load
4. Remove unused `lib/report.ts` helpers (peekReport, loadReport) that were for GlobalCache
