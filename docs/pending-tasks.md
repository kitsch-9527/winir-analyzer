# 待办任务清单

> ⚠️ **本文件已过期（2026-10-02 落款，task-20）**：内容为 2026-06-30 的快照，其中 #5 ts-rs
> 已完成、#9 的 `load_hrlog` 已随 hrlog 功能下线消失、多数 DDD 违反项已由门禁固化
> （C4 eslint / C6 ts-rs 完备性 / C1/C7 纯度测试 / C2·C8 门禁——见 `docs/constraints.md`）。
> **当前待办的事实源是 `docs/refactor-plan-2026-10-01.md` §8 任务表**；本文件仅作历史存档。

> 2026-06-30 grill-me 确认的开发规范待落地项。
> 优先级: P0(阻塞) → P1(高) → P2(中) → P3(低)

---

## ✅ 已完成 — Phase 1&2 (2026-06-30)

| 任务 | 状态 |
|---|---|
| #1 cmd_ 前缀重命名 | ✅ |
| #2 eslint 配置 + no-restricted-imports | ✅ |
| #3 check:ddd 脚本 | ✅ |
| #4 KNOWN_RENDERERS 同步测试 | ✅ |

详见 `docs/handoff-phase1.md`。

## 待办 — Phase 3+

## P2 — 中优

### 5. ts-rs 集成

**描述：** 引入 ts-rs crate，Rust struct 加 `#[derive(TS)]` 自动生成 TypeScript 类型

**步骤：**
1. `cargo add ts-rs` + ts-rs build 依赖配置
2. 在 `domain/report.rs`、`domain/table_types.rs` 等加 `#[derive(TS)]` + `#[ts(export)]`
3. 配置生成目录为 `lib/generated/`
4. 前端 import 改为 `~/lib/generated/xxx`
5. 删除手写 `lib/report.ts` 中的类型部分（保留函数部分）

**涉及文件：**
- `apps/gui/src-tauri/Cargo.toml`（加 ts-rs）
- `apps/gui/src-tauri/build.rs`（加 ts-rs 构建步骤）
- Rust: `domain/report.rs`, `domain/table_types.rs` 等
- 删除: `lib/report.ts` 类型部分
- 前端多处 import 更换

### 6. manifest_service.rs 拆分

**描述：** C6 违反——当前 700+ 行在做多件事（文本解码 + manifest 管理 + 文件读取）。按职责拆为：
- `manifest_service.rs` — manifest 加载 + 缓存
- `text_decoder.rs` — 文本解码（UTF-8/UTF-16LE/UTF-16BE）
- `read_file` 并入 `file_reader.rs`

## P3 — 低优

### 7. DDD 违反修复

**描述：** 确认的三处 DDD 违反

- **C6 违反**（类型同步）→ ts-rs 解决后自动修复（P2 #5）
- **C8 违反**（DataPage 编排职责不纯）→ review `data.tsx`，将编排之外的逻辑外移
- **C4 违反**（Renderer 调 API）→ eslint 规则解决后防止新增，已有违反需逐个清理

### 8. `data.tsx` 编排器净化

**描述：** 检查 `data.tsx` 是否只做 `switch(source.render)`，不做数据变换和状态缓存以外的逻辑

### 9. 旧 store command 清理

**描述：** 确认旧 store 命令（`load_csv`、`load_evtx`、`load_hrlog`）是否还有前端调用方；若无则从 `invoke_handler` 移除

---

## 执行顺序建议

```
阶段 1（当前 session）:  #1 cmd_ 重命名 + #3 check:ddd 脚本 + #4 KNOWN_RENDERERS 测试
阶段 2（近期）:           #2 eslint 配置 + #5 ts-rs
阶段 3（后续迭代）:       #6 manifest_service 拆分 + #7 DDD 违反修复
阶段 4（长期）:           #8 data.tsx 净化 + #9 旧命令清理
```
