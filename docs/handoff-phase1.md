# Handoff Phase 1 — 开发规范落地

> 2026-06-30
> 基于 `docs/pending-tasks.md` 执行的阶段一落地。

## 执行摘要

Phase 1 完成了三条 P0-P1 落地项：

| # | 任务 | 状态 |
|---|---|---|
| #1 | `cmd_` 前缀重命名（Rust + 前端） | ✅ 完成 |
| #3 | `check:ddd` 脚本 | ✅ 完成 |
| #4 | KNOWN_RENDERERS 同步测试 | ✅ 完成 |

## jj Commit 日志

| Change ID | 消息 | 说明 |
|---|---|---|
| `srtyryrk` | `phase1: cmd_ rename + check:ddd + KNOWN_RENDERERS sync` | 所有变更 |
| `rrurnlpq` | `task: start Phase 1 implementation` | 空 commit，占位用 |
| `tlkozlky` | `pending: rules grilling session output` | CLAUDE.md + memory + pending-tasks.md |

## 文件变更清单

### 新增
(无新增文件)

### 修改

| 文件 | 变更类型 | 说明 |
|---|---|---|
| `apps/render-verify/src/check.rs` | KNOWN_RENDERERS 同步测试 + pub | 加 `#[test] fn test_known_renderers_in_sync_with_gui()` 编译期测试 |
| `apps/gui/package.json` | `check:ddd` 脚本 | 加 `"check:ddd": "bun run lint && bun vitest run && cargo test -p render-verify"` |
| `apps/gui/src-tauri/src/lib.rs` | Command 重命名 | 旧 store command `load_csv` → `load_csv_store`，`load_evtx` → `load_evtx_store`，`load_hrlog` → `load_hrlog_store`；管道 `cmd_load_xxx` → `load_xxx` |
| `apps/gui/src-tauri/src/application/csv_store.rs` | 函数重命名 | `cmd_load_csv` → `load_csv`，`cmd_load_json_table` → `load_json_table` |
| `apps/gui/src-tauri/src/application/evtx_store.rs` | 函数重命名 | `cmd_load_evtx` → `load_evtx` |
| `apps/gui/src-tauri/src/application/hrlog_store.rs` | 函数重命名 | `cmd_load_hrlog` → `load_hrlog` |
| `apps/gui/src-tauri/src/application/manifest_service.rs` | 函数重命名 | `cmd_load_text` → `load_text` |
| `apps/gui/src-tauri/src/application/archive_service.rs` | 函数重命名 + 测试 | `cmd_load_archive` → `load_archive`（含 9 处测试内调用） |
| `apps/gui/src/pipelines/csv.ts` | invoke 字符串 | `"cmd_load_csv"` → `"load_csv"` |
| `apps/gui/src/pipelines/json.ts` | invoke 字符串 | `"cmd_load_json_table"` → `"load_json_table"` |
| `apps/gui/src/pipelines/evtx.ts` | invoke 字符串 | `"cmd_load_evtx"` → `"load_evtx"` |
| `apps/gui/src/pipelines/hrlog.ts` | invoke 字符串 | `"cmd_load_hrlog"` → `"load_hrlog"` |
| `apps/gui/src/pipelines/text.ts` | invoke 字符串 | `"cmd_load_text"` → `"load_text"` |
| `apps/gui/src/components/TauriOverlay.tsx` | invoke 字符串 | `"cmd_load_archive"` → `"load_archive"` |

### 命名冲突处理方案

旧 store command（`load_csv`, `load_evtx`, `load_hrlog`）→ 重命名为 `load_xxx_store`
管道 command（`cmd_load_xxx`）→ 去前缀为 `load_xxx`
前端调用全部使用管道 command 名称。

## 验证

- Rust 确认无残留 `cmd_load_`（grep 全库验证）
- 前端确认无残留 `cmd_load_`（grep 全库验证）
- KNOWN_RENDERERS 同步测试会阻止前端新增渲染器后不同步

## 后续事项

## Phase 2 — eslint 配置

> 2026-06-30

### 执行摘要

| # | 任务 | 状态 |
|---|---|---|
| #2 | eslint 配置 + no-restricted-imports 规则 | ✅ 完成 |

### 操作内容

1. `bun add -D eslint @eslint/js typescript-eslint`
2. 新建 `eslint.config.mjs`：
   - TypeScript parser 支持
   - `no-restricted-imports` 规则：`renderers/**/*.tsx` 禁止 import `@tauri-apps/*`
   - 忽略 dist/、src-tauri/、node_modules/、config 文件
3. 加 `"lint": "eslint src/"` 到 `package.json` scripts

### jj Commit

| Change ID | 消息 | 说明 |
|---|---|---|
| `kptmswmo` | `phase2: eslint config + no-restricted-imports rule` | eslint 配置 + lint 脚本 |

### 验证

```
$ bun run lint
EXIT: 0
```

无现存违规。所有 renderer 正确通过 pipelines/ 加载数据，未直接 import `@tauri-apps/*`。

### 审计

- ✅ `no-restricted-imports` 的 `files` 模式精确匹配 `renderers/`，不误伤 `pipelines/`
- ✅ pipelines 中 `import { invoke } from "@tauri-apps/api/core"` 合法通过
- ✅ KISS：只配了一条规则，解决一个问题（C4 约束）
- ✅ DDD C4：规则能防止 Renderer 直接调 Tauri API

### 未完成（下一阶段）
| # | 任务 | 优先级 | 前置依赖 |
|---|---|---|---|
| #2 | eslint 配置 + no-restricted-imports 规则 | P1 | bun add eslint |
| #5 | ts-rs 集成 | P2 | cargo add ts-rs |
| #6 | manifest_service.rs 拆分 | P2 | — |
| #7 | DDD 违反修复（C8/C4） | P3 | — |
| #8 | data.tsx 编排器净化 | P3 | — |
| #9 | 旧 store command 清理 | P3 | — |
