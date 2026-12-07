# Phase 3 Architecture Review

## Summary

Phase 3 successfully removes GlobalCache and replaces it with URL-driven state. All 10 verification criteria pass. The architecture is clean, minimal, and well-structured.

## Verification Results

### 1. GlobalCache.tsx deleted -- PASS
- `apps/gui/src/core/GlobalCache.tsx` does not exist
- `apps/gui/src/core/GlobalCache.test.tsx` does not exist
- `apps/gui/src/core/Nav.tsx` does not exist
- Zero references to `GlobalCache`, `GlobalCacheProvider`, `useGlobalCache`, `createContext`, or `useContext` found anywhere under `apps/gui/src`

### 2. App.tsx has no GlobalCacheProvider -- PASS
- `App.tsx` (line 15-31) is clean: `BrowserRouter` wrapping `Suspense` + `Routes`, no providers

### 3. DataPage from URL params, no Context -- PASS
- `routes/data.tsx` uses `useSearchParams()` to read `root`, `tab`, `path` (line 31-33)
- Fetches manifest via Tauri `invoke("get_manifest", ...)` on mount (line 40-64)
- No imports of any Context or cache module

### 4. TauriOverlay navigates to /data after load_archive -- PASS
- `TauriOverlay.tsx` line 117: `navigate(\`/data?root=${encodeURIComponent(root)}\`)`
- Manages own `loading`, `error` state internally (no cache)

### 5. TabBar is controlled (props-driven) -- PASS
- `TabBar` component receives `sources`, `activeModule`, `activePath`, `onTabSelect`, `onNewSession` as props
- No internal reads of URL params or global state
- The only internal state is `expandedGroup` (dropdown toggle), which is purely presentational
- `handleNavigate` delegates to `onTabSelect` prop

### 6. resolveRenderer switch covers all 5 types -- PASS
- `renderers/index.tsx` defines `rendererMap` with all 5 keys: `"csv-table"`, `"json-table"`, `"text-view"`, `"evtx-view"`, `"hrlog-view"`
- Fallback renders an error message for unknown `source.render` values

### 7. Build passes -- PASS
- `tsc --noEmit` passes (no type errors)
- `vite build` succeeds (60 modules, ~1.4 MB output)
- All 39 tests pass across 9 test files

## Dead Code Found

The following exports exist but are **unused anywhere in the project**:

| File | Export | Notes |
|---|---|---|
| `apps/gui/src/lib/report.ts` | `peekReport(path)` | GlobalCache remnant; never imported |
| `apps/gui/src/lib/report.ts` | `loadReport(path)` | GlobalCache remnant; never imported |
| `apps/gui/src/lib/report.ts` | `readSourceFile(...)` | GlobalCache remnant; never imported |
| `apps/gui/src/lib/report.ts` | `PageProps` interface | GlobalCache remnant; never imported |
| `apps/gui/src/pipelines/*.ts` | all 5 pipeline modules | Unreferenced from any source file (planned for Phase 4) |

These survive because TypeScript's `noUnusedLocals` only covers non-exported declarations. None cause build failures but they add noise.

### Recommended cleanup (Phase 4 or now)
- Remove `peekReport`, `loadReport`, `readSourceFile`, `PageProps` from `apps/gui/src/lib/report.ts`
- Either remove the `pipelines/` directory or add a `// TODO Phase 4` comment in each module

## No Over-engineering Found

- No unnecessary abstraction layers -- `resolveRenderer` is a flat switch-map
- No Context API usage anywhere
- No prop-drilling beyond 1 level (DataPage -> SourceView -> renderer)
- No class components, no higher-order components, no render props
- No duplicate state: URL is the single source of truth for navigation
- TauriOverlay is self-contained with local state only

## Conclusion

Phase 3 correctly delivers its goal. The architecture is simpler and more testable than Phase 2. 9 dead exports are the only quality issue, and they do not block the build or break functionality.
