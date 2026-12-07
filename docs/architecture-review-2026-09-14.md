# 架构评审 — hotech-analyzer-gui

> 日期：2026-09-14 · 上一轮：`docs/architecture-review-2026-08-24.html`
> 术语沿用架构词汇表：**模块** = 有接口有实现的东西；**接缝** = 可不动原处代码就改变行为的位置；**删除测试** = 删掉它，复杂度是消失还是散到 N 处调用方。

---

## 结论

**分层主干是健康的，问题集中在"迁移未收口"与"不变量靠文档而非门禁"。**

- C1（依赖方向）**实测成立**：`domain/` 无 `crate::application` 引用、无 `std::fs` / `rusqlite` / `tauri::`，纯净。
- C4（Renderer 不调 API）**字面成立、实质背离**：渲染器不 import `@tauri-apps/*`，但 8 个渲染器直接调 `~/pipelines/*` 自己取数，props 里传的是**标识符**而非数据。
- 双轨迁移债是本轮最大单项风险：30 条 command 同注册，20 条遗留命令中 **8 条前端零引用**；evtx 走"遗留解析 + 算子查询"混合路径。
- 1775 行孤儿文件 `evtx_format.rs` 不在模块树内，占 Rust 总量 7.8%。

---

## 一、度量基线

| 指标 | 数值 |
|---|---|
| Rust 源文件 LOC（排除 target） | 22,894 |
| 前端 TS/TSX LOC（排除 generated/dist） | 20,535 |
| Rust `#[test]` | 565 |
| vitest 用例 | 355 |
| 注册的 Tauri command | **30**（10 算子 + 20 遗留） |
| 前端生产代码实际调用 | **13** |
| 渲染器（`RENDERER_DEFS`） | 10 |
| 有界上下文 | 4（Manifest Schema / Report Ingestion / Operator Runtime / Data Pipeline+Renderer） |

**分层纯净度实测**

```
C1 依赖方向   domain → application 反向引用：0 处        ✅
C7 IO 隔离    domain/ 内 std::fs / rusqlite / tauri::：0 处 ✅
C4 Renderer   renderers/ 内 invoke(：0 处                ✅（字面）
C4 Renderer   renderers/ 内 import ~/pipelines/*：13 处  ❌（实质）
C2 全局状态   createContext：3 处（均为局部 Provider）    ⚠️ 措辞过宽
```

---

## 二、上一轮候选落地核查

| 上轮候选 | 状态 | 核查依据 |
|---|---|---|
| #1 渲染器注册表单一化 | ✅ 已落地 | `renderers/index.tsx` 的 `RENDERER_DEFS` 派生 `KNOWN_RENDERERS` / `rendererMap` / `memberRendererOptions` / `memberRender`；`check.rs:787` 改为真读 TS 源 |
| #4 identity 恒等式编进接口 | ✅ 已落地 | 同上，`memberRender` 顺序即优先级并有测试 |
| 修 tsc 基线 | ✅ 已落地 | `lib/generated/` 由 ts-rs 生成 |
| #2 表格胶水共享适配器 | ✅ 已落地（2026-09-14） | 取数 + 查询引擎收口 `pipelines/operator-source.ts`；四态 hook `useOperatorTableSource` 落 `lib/table-adapter.ts`；csv/json 渲染器各删一份 `useEffect` + 5 个 `useState`。详见 §二附 |
| #3 收窄 useVirtualTable 接缝 | ❌ 未动 | `VirtualTableApi` 仍有 20+ 成员（`useVirtualTable.ts:68-100`） |
| #5 sqlite-view 迁移基座 | ⏳ 待定 | `sqlite_store.rs` 1023 行仍是唯一 SQLite 路径，无 operator |

### 附 · #2 落地记录（2026-09-14）

**接缝划分**：IO 归 IO，胶水归胶水。

```
pipelines/operator-source.ts   ← 新增：wire shapes + loadOperatorSource（含 limit-0 表头探测）
                                  + createOperatorPageLoader + rowsToRecords
pipelines/csv.ts / json.ts     ← 薄壳：仅保留 loadCsvOperator / loadJsonOperator /
                                  createOperatorPageLoader / createJsonOperatorPageLoader 导出名
lib/table-adapter.ts           ← 胶水：headersToColumns + useOperatorTableSource（四态）
renderers/{csv,json}-table     ← 只声明视图状态（显示模式 / 选中行），不再自持取数四态
```

- **消除的重复**：`pipelines/csv.ts` 与 `pipelines/json.ts` 原先逐字相同（114 / 116 行 → 24 / 22 行）；
  两个渲染器各持一份 `useEffect` + `sessionId/headers/totalRecords/loading/error` 五个 `useState` → 一行 hook 调用。
- **口径未变（已用测试锁定）**：csv 列类型一律归 `String`，json 透传算子推断的 `col_type`；
  invoke 序列仍是 `operator_load_file` → `operator_query(limit 0)` → `operator_query(offset, limit)`，
  `plugins-contract.test.ts` 的双模式录制零改动通过。
- **契约未破**：`pipelines/csv.ts` 的 `loadCsvOperator` / `createOperatorPageLoader` 导出名与签名不变，
  csv-table / json-table 的既有渲染器测试（13 条）无需修改即通过。
- **门禁**：`bun run test` 42 files / **371 passed**（基线 40 / 355，+2 files / +16 tests）；
  改动文件 `eslint` 零问题；`tsc --noEmit` 对本轮改动零报错。
- **遗留**：`text` / `hrlog` / `reg` / `evtx` / `file-tree` / `sqlite` 六个渲染器仍各自持有取数三态 ——
  即 §四 第 5 步（H3）的剩余范围。
  > **订正（2026-09-14，做完第 5 步实测后）**：此处原写"接缝已就位，可直接复用
  > `useOperatorTableSource`（非表格类需泛化 hook 名）"——**方向错了**。第 5 步实测表明：
  > ① 三态重复的答案不是新 hook，而是**已存在**的 `useAsyncData`；
  > ② 这 6 个里只有 `file-tree-view` 是纯取数可安全替换，其余 4 个**有意保留**（理由见 H3 实测表）。
  > 详见下方 H3 的"第 5 步实测结论"。

---

## 三、本轮发现

### H1 · 双轨迁移债：30 条 command 同注册，8 条前端零引用

**现象**
`lib.rs` 的 `invoke_handler!` 同时注册了算子系统 10 条与"Legacy commands (kept for backward compatibility)" 20 条，注释明写保留兼容，但**没有任何废弃门禁**。

**证据**

| 遗留命令 | 前端生产代码引用 |
|---|---|
| `decompress_file` / `sumsha1_from_file` / `summarize_logs` / `take_startup_archive_path` | 0 |
| `load_text_meta` / `load_text_lines` / `search_text` / `cancel_search` | 0（已被 `operator_load_file`/`operator_query`/`operator_search` 取代） |
| `get_manifest` / `load_archive` / `peek_report` / `read_source_file` | 1（仍在用） |
| `scan_evtx_channels` / `list_rules` / `parse_evtx_file` | 1（**evtx 仍走遗留解析**） |
| `load_sqlite_db` / `query_sqlite_table` / `query_sqlite_table_paginated` / `execute_sqlite_query` | 1（SQLite 无算子） |

**机理**
按算子逐个迁移（stage-01…09）时，新算子与旧 store **同时注册**以保证对拍可跑。对拍结束后没有"摘除旧命令"这一步，于是迁移的完成态从未被定义——`text_operator.rs:4` 甚至直接写着 "Implements meta() and search() via the text_store helpers"，即新算子反向依赖旧模块，旧模块的 Tauri 命令外壳却还挂着。

**建议**
为每个算子引入显式的**收口判据**（三条同时满足才算迁移完成）：
1. 前端 pipeline 不再出现旧命令字符串**与旧事件名**（事件名是 H1c 的漏网之鱼）；
2. 旧命令从 `invoke_handler!` 摘除（保留实现函数作为内部 helper）；
3. 对拍测试从"新旧对比"改为"新路径快照"。

先做 `text`（4 条已零引用，最干净），再做 `csv`/`json`/`reg`/`hrlog`，`evtx`/`sqlite` 留待 H1b。

**收益**：command 面从 30 → **26**（text 轮摘 4 条，实测）→ 22（再摘 `decompress_file` / `sumsha1_from_file` / `summarize_logs` / `take_startup_archive_path` 4 条）→ 最终 ~12；`lib.rs` 的注册表回到"一条命令一行、无兼容分支"。**成本**：低（text 轮）；**风险**：需确认 CLI 与 e2e 未依赖被摘命令。

> **原文订正**：本节原写"30 → 22（text 收口后）"，括号挂错了对象——text 只摘 4 条，30−4=26；
> 22 对应的是**全部 8 条零引用命令**摘完。上表把 8 条零引用拆成两组（4 组工具函数 + 4 条 text），
> 此处按实测值订正。

> **text 轮已收口（2026-09-14）**：`load_text_meta` / `load_text_lines` / `search_text` / `cancel_search`
> 四条命令从 `invoke_handler!` 摘除（30 → 26）；`text_store` 保留为 TextOperator 的实现底座
> （`load_text_meta_sync` / `load_text_lines_sync` 仍是新算子的地基，**不是死代码**）；
> `parity_probe_text.rs` 表头由"新旧对拍"改为"新路径快照"；`cargo test --lib` 483 passed。
> 判据 #1/#2/#3 三条同时满足。**遗留**：H1c（事件名）需拍板 A/B 后才能算彻底收口。

**H1b · evtx 的混合路径**
`pipelines/evtx-analysis.ts` 同时用 `parse_evtx_file`（遗留，`evtx_analysis.rs` 2083 行）与 `operator_query_events`（新，`evtx_operator.rs`）。即 `EvtxOperator` 已建但**前端未采用其 load 侧**。这是唯一"新模块已存在却未接入"的算子，优先级应高于 sqlite。

**H1c · text 搜索进度：迁移后事件通道断裂（做 text 收口时发现）**

收口判据 #1 只说了"前端 pipeline 不再出现旧命令字符串"——**事件名不在判据覆盖内**，于是漏了这条：

| 端 | 事实 |
|---|---|
| 前端 | `pipelines/text.ts:149` 监听 `"search-progress"`；`text-view/index.tsx:220` 用它驱动搜索进度条 |
| 旧侧 | `text_store::search_text`（`#[tauri::command]`，`AppHandle` 耦合）是**唯一** emit `"search-progress"` 的地方 |
| 新侧 | `operator_manager.rs:95` 只 emit `"operator-progress"`；且 `operator_search`（`:214`）**根本不发事件** |
| SDK | `Operator::search()`（`lib.rs:71`）**不接受进度回调**——只有 `load()` 接受 `&dyn Fn(ProgressEvent)` |

**结论**：算子路径下搜索进度事件**结构性不可能送达**，text-view 的进度条恒停在 `{current:0,total:0,matches:0}`。
摘掉旧命令后连"唯一的发送方"也没了，前端那段订阅成为确定的死管道。

**建议（二选一，需拍板）**
- **A · 补通道**：`Operator::search()` 增 `progress: &dyn Fn(ProgressEvent)`（与 `load()` 对齐），
  `TextOperator::search` 上报行进度，`operator_search` 转发到 `"operator-progress"`，
  前端改听 `"operator-progress"` 并适配载荷（`percent` 而非 `current_bytes/total_bytes`）。
  **代价**：SDK 契约扩展（内部 crate，6 个算子里只有 text 需要实现）+ 前端进度语义改写。
- **B · 删死管道**：承认算子路径不提供搜索进度，删 `subscribeSearchProgress` 与 text-view 的进度条，
  并删 `SearchProgressEvent` 及其 ts-rs 导出。**代价**：低，但用户体验退化（大文件搜索无反馈）。

---

### H2 · 1775 行孤儿文件：`apps/gui/src-tauri/src/evtx_format.rs`

**现象**
`lib.rs` 只声明 `mod cli; mod domain; mod application;`。`evtx_format.rs` 位于 crate 根，**未被任何 `mod` 声明**，全仓唯一引用是它自己内部的两处 `crate::evtx_format::…`（`:841`、`:866`）。

**机理**
某次重构把 EVTX 消息格式化迁往 `crates/hotech_evtx` + `crates/evtx-tools-core` 后，旧文件留在原地。因为不在模块树内，rustc 从不编译它，`cargo test` 与 `check:ddd` 全绿——**门禁对"死代码"零覆盖**。

> **更正（2026-09-14，删除前复核）**：原文说"它还引用 `get_message_dll_path`、`parse_message_table_from_pe` 等本文件并不存在的函数"——**不准确**：这两个函数在本文件内确有定义（`:114`、`:281`），文件是自洽的。它成为化石的真正判据是**不在模块树内 + 全仓零引用**（含 `include!` / `Cargo.toml` 路径引用，均已核）。
> 另：`docs/delivery-report-ddd.md` 曾记录 `evtx_format::tests | 28 | PASS`——说明这 28 条测试在某个时点真实运行过，被移出模块树后**静默失效至今**。

**建议**
删除，或若确有参考价值则移入 `docs/` 归档并注明来历。删除测试：删掉后复杂度消失（无调用方），符合"直接删"判据。
**已删除（2026-09-14）**：`cargo test --lib` 483 passed / 0 failed；Rust LOC 22,894 → **21,119**（−1775）。内容在 jj 历史中可随时取回。

**收益**：Rust 总量 −7.8%，`crates/evtx-tools-core` + `crates/hotech_evtx` 的职责边界第一次清晰。**成本**：极低。

---

### H3 · C4/C8 文档与实现背离：RendererProps 传的是标识符，不是数据

**现象**
文档（`CLAUDE.md` / `CONTEXT.md` C4、C8）声明：

> Renderer 只从 props 接收数据，不调 API
> DataPage 只做 `switch(render) → 调管线 → 传 props`

实际 `renderers/index.tsx`：

```ts
export interface RendererProps {
  source: ReportSource;   // 标识符：path + module + render
  reportRoot: string;     // 标识符：报告根目录
}
```

渲染器拿到的是"去哪儿取数"，于是**每个渲染器都是一台小型 DataPage**：自己管 session、loading、error、分页、取消。

**证据（13 处渲染器→pipeline 直接调用）**

```
csv-table/index.tsx      → ~/pipelines/csv        (loadCsvOperator, createOperatorPageLoader)
json-table/index.tsx     → ~/pipelines/json
text-view/index.tsx      → ~/pipelines/text       (loadTextOperator, searchText, subscribeSearchProgress)
evtx-view/index.tsx      → ~/pipelines/evtx-analysis  (+ EventTable.tsx, FilterSidebar.tsx, EventDetailPanel.tsx)
hrlog-view/index.tsx     → ~/pipelines/hrlog
reg-view/index.tsx       → ~/pipelines/reg
file-tree-view/index.tsx → ~/pipelines/text
sqlite-view/index.tsx    → ~/pipelines/sqlite
```

`csv-table/index.tsx:4` 的自述注释是这条背离的最佳证据：

> `// C4 compliant: all Tauri IO via pipeline layer, renderer only consumes data.`

—— 约束被重读成"不 import `@tauri-apps`"，而原意是"props 里就是数据"。

**机理**
C4 的三层检查里，第 2 层（eslint `no-restricted-imports`）只禁 `@tauri-apps/*`；第 1、3 层不检查渲染器是否自取数。**约束被实现成了它最弱的可检查形式**。这不是谁违规，是约束的可执行部分被窄化后，实现自然漂到了窄化的边界。

**建议（二选一，需拍板）**

| 方案 | 做法 | 适用 |
|---|---|---|
| A · 承认并收窄 | 把 C4 改写为"渲染器不得直接 import `@tauri-apps/*`；取数必须经 `~/pipelines/*`"，并删掉 C8 的"传 props"表述 | 认为每个渲染器自治更贴合采集场景不可预测的现实 |
| B · 拉回原意 | 引入 `useSourceData(render, source, reportRoot)` 统一取数 hook，`RendererProps` 增 `data` 字段；DataPage 负责 `switch` | 认为 8 份重复的 loading/error/session 状态是净负担 |

**推荐 B 的轻量版**：不重写渲染器，只把 8 份重复的 `session/loading/error/cancelled` 四态抽成 `useOperatorSource` hook（与上轮候选 #2 同一接缝，一次抽完）。**收益**：删 ~150–200 行重复；新增渲染器只写 loader + 列定义。**成本**：中（需回归 8 个渲染器的测试）。

**无论选哪个，文档必须改**——现状是文档描述了一个不存在的架构，下一位读者会照着文档写出第三套模式。

> **进展（2026-09-14）**：两个**表格**渲染器（csv-table / json-table）已按"轻量版"落地——
> 四态 hook `useOperatorTableSource` 落在 `lib/table-adapter.ts`（见 §二附）。其余 6 个渲染器
> （text / hrlog / reg / evtx / file-tree / sqlite）仍各自持有取数三态，属 §四 第 5 步剩余范围。

---

#### H3 · 第 5 步实测结论（2026-09-14）：本节的两个前提都不成立

按 §四 第 5 步动手前，先把 10 个渲染器的取数形态逐个量了一遍。结论是**不建议**再抽
`useOperatorSource`，只改了 1 个渲染器。理由如下。

**前提一"8 份重复的四态"——高估了。** 三态（`loading / error / data` + cancel）**早已有共享 hook**：
`src/hooks/use-async-data.ts` 的 `useAsyncData`，其文件头自述就是
"Eliminates the duplicated `let cancelled = false; …` pattern found across 7-8 renderers"。
所以真正的问题不是"缺一个 hook"，而是"有人还在手写"。实测各渲染器：

| 渲染器 | 取数形态 | 是否适用共享 hook |
|---|---|---|
| csv-table / json-table | 算子会话四态 | ✅ 已由 §二 #2 收口（`cancelled` 计数已归零） |
| folder-view / copy-view | **零 IO**（纯渲染 `source.files`） | ✅ 无需改 |
| hrlog-view | 已在用 `useAsyncData` | ✅ 无需改（整体仍是 meta 占位，见下） |
| **file-tree-view** | 手写三态 + cancel（6 处 `cancelled`），effect 是**纯取数** | ✅ **已改**（见下） |
| text-view | 手写三态（meta），但**同一组 state 被两个触发器写**：挂载 effect + `EncodingPopover.onEncodingChange`（`:511-527`） | ❌ 不适用：换 hook 会让 `sessionId/meta/error` 变成"hook 一份 + 命令式一份"**两个事实源**，比现状更差 |
| reg-view | 手写三态，但 effect 里混着派生状态（`flattenIntoMap` + `rebuildTree` + 4 个 ref 重置） | ❌ 不适用：拆成"取数 hook + 派生 effect"是**等量代换**，多一层跳转，违反 KISS |
| evtx-view | **视图模式机**（`loading → grid / selector / running`），不是三态 | ❌ 不适用：`mode` 是真实 UI 状态，不是 `loading` |
| sqlite-view | **命令式动作态**（`setLoading` 写在点击处理器里），且走遗留 sqlite 命令、无算子会话 | ❌ 不适用 |

**前提二"抽 `useOperatorSource`"——方向错了。** 按上表，需要的东西 `useAsyncData` 已经提供；
再造一个 `useOperatorSource` 只会是它的薄包装（`sessionId` + `data`），而每个渲染器对
`data` 的**派生逻辑各不相同**（文本 meta / 注册表 preview / 事件模式机 / 行载荷），
派生 effect 仍得逐个手写。这正是本项目 KISS 原则反对的"预构与提前抽象"。

**已落地的唯一一处（`file-tree-view`）**：
- 38 行手写 effect（`cancelled` + 三段 `.then/.catch/.finally`）→ 1 次 `useAsyncData` 调用 + 1 行 `isJson`
- 「JSON 树优先、文本树兜底」从组件内联提到纯函数 `parseFileTree(text, isJson)`（`parse.ts`），
  **顺带修掉一个真 bug**：旧实现只判 `!parsed`，于是 `JSON.parse("42")` 成功后
  **把数字 42 当树交给下游**（下游按 `.metadata` 取值即崩）。新契约：返回值要么是合法树节点、
  要么是 `null`，绝不是标量/数组。
- **补了渲染器测试**（该目录此前只有 `parse.test.ts`，渲染器本身零测试）：
  新增 `index.test.tsx` 8 例（loading / 调用参数 / 文本树 / JSON 树 / 混排兜底 / 两种解析皆败 / 两类错误文案）
  + `parse.test.ts` 6 例（JSON 优先 / 兜底 / 形状守卫 / children 缺省 / 皆败）。
  实测 `bun vitest run src/renderers/file-tree-view` → **18 passed**。

**收益订正**：原文估"删重复 ~150–200 行"，实测**只有 ~35 行**是可安全删除的重复。
剩余的手写 `cancelled` 是**有意保留**的（上表 ❌ 行）。把这条写进 CLAUDE.md，避免下一位读者
再来做一遍同样的机械替换。

**顺带发现（H3a）**：text-view 的编码切换重载路径（`:511-527`）**重复了挂载时的装载序列**
（`loadTextOperator` → `getTextMeta`），但**不设 `loading`、也不做过期守卫**——
快速连点编码会竞态（后发的响应可能被先发的覆盖）。这是上面"不换 hook"的直接原因，
也值得单独修：把两条路径收敛成一个 `reload(encoding)` 函数。

---

### H4 · C6 类型同步靠人工清单，无完备性测试

**现象**
`lib.rs` 的 `export_types` 测试里，**33 个**类型被**逐个手写**调用 `write_ts::<T>(...)`。给 struct 加 `#[derive(TS)]` 不会自动出现在清单里，也不会让任何测试失败。

**机理**
上轮把渲染器注册表做成了"唯一事实源 + 派生"，但类型导出清单没有享受同一待遇。这是**同一个反模式在同一仓库的第二处残留**：不变量（"所有 `#[derive(TS)]` 类型都已导出"）没有被生成，也没有被检查。

**建议**
在 `export_types` 里加一条完备性断言：扫描 `domain/` + `application/` 源文本提取 `#[derive(...TS...)]` 的 struct 名，与清单求差集，非空则 `panic!`。参照 `check.rs:787` 已有的"读源文本做跨文件校验"手法，成本约 30 行。

**收益**：C6 从"靠自觉"变成"门禁"。**成本**：低。

> **已落地（2026-09-14）**：实现在 `lib.rs` 的 `mod export_ts_types` 内，**+109 行**，四件套：
> `EXPORTED_TYPES`（`Mutex<Vec<&'static str>>` 注册表，由 `write_ts` 用 `std::any::type_name::<T>()`
> 取末段写入）→ `mentions_ts`（**词边界**匹配 `TS` 记号，避免把 `TSV` / `tsx` 误判）→
> `struct_or_enum_name`（跳过 `#` / `//` 行，取 `struct `/`enum ` 的最小下标）→
> `scan_ts_types`（递归 `read_dir` + 逐行状态机，可跨行吃 `#[derive(…)]`）→
> `assert_export_list_is_complete`（`BTreeSet` 求差集，非空 panic 并**列出漏掉的类型名**）。
> 断言置于 `export_types` **末尾**（所有 `write_ts` 之后）——所以红的时候生成文件已全部写完，**不会留下半截生成物**。
>
> **验收证据**
> - 绿：`cargo test --lib export_types` → `1 passed; 0 failed; 482 filtered out`。
> - **反证（红）**：注释掉一行 `write_ts::<RegValueType>` → 精准报
>   `以下类型带 TS derive，但未在 export_types 的清单里导出：["RegValueType"]`，退出码 101。恢复后复绿。
> - **零漂移**：断言会重跑全部导出，`jj diff --stat` 仍只有 `lib.rs` 一个文件（33 个
>   `lib/generated/*.ts` 被重写但内容逐字相同）。
> - **计数订正**：源文本实测 TS-derive 类型 **33** 个，与清单 33 行**恰好 1:1**，
>   故**不需要 allowlist**。唯一例外是 `EvtxQueryResult`（含 `serde_json::Value`，不 impl `TS`），
>   它本就不带 `derive(TS)`，扫描自然不收，注释保留在原处说明原因。
>
> **覆盖范围**：`scan_ts_types` 从 `src/` 根递归，即 `domain/` + `application/` + `lib.rs` 全覆盖
> （比原建议的"只扫两个目录"更宽）。

---

### H5 · `KNOWN_RENDERERS` 双字面量 + 文本刮取

**现象**
`check.rs:8` 硬编码 10 个 render 字面量，`:787` 的同步测试去读 `apps/gui/src/renderers/index.tsx` 源文本、正则提取 `render:` 字面量再比对。

**机理**
上轮修好了"只比两个 Rust 字面量"的空转问题，方向正确。但**文本刮取是脆弱的接缝**：TSX 里出现注释掉的 render、或换用 `const X = "csv-table"` 间接声明，刮取就会静默漏掉或误报。它依赖"源码恰好写成某种文本形状"这一未言明的前提。

**建议**
把 render 清单外移为**数据文件**（`renderers/renderers.json`），TS 侧 `RENDERER_DEFS` 与 Rust 侧 `check.rs` 都读它。跨语言共享的应是数据，不是文本形状。

**收益**：新增渲染器从"改 2 处字面量 + 期望刮取命中"变成"改 1 处 JSON"；校验从"刮取"变成"解析"。**成本**：低–中。

---

### H6 · C2 措辞过宽，且不可执行

**现象**
C2 写"前端禁止 Context/useReducer 全局状态"，实测 3 处 `createContext`：

- `components/sidebar/file-tree.tsx:19` `TreeWidthCtx`
- `renderers/reg-view/index.tsx:105` `SearchCtx`
- `components/ui/sidebar.tsx:42` `SidebarContext`（shadcn 生成）

三处都是**局部 Provider**（子树内传值），不是跨路由全局状态。**没有任何 eslint 规则检查 C2**，所以"禁止"只是倡议。

**建议**
改写成可判定的措辞：**"禁止跨路由/跨会话的全局状态；组件内部或子树范围的 Context 允许"**，并补一条 eslint 规则只禁"模块顶层 `createContext` 且被 `App.tsx` 以上层级引用"这一具体形状。**成本**：低。

---

### M1 · 文档漂移：CLAUDE.md 的渲染器状态表已过期约三个月

`CLAUDE.md` 渲染器状态表 vs 代码实际：

| 渲染器 | CLAUDE.md | 实际 |
|---|---|---|
| `reg-view` | ⏳ 待实现 | ✅ 799 行实现 + 960 行测试 |
| `evtx-view` | ⏳ 占位 | ✅ 284 + 341 + 259 行，多文件 |
| `hrlog-view` | ⏳ 占位 | ✅ 已实现 |
| `sqlite-table` | 📌 插口预留，不实现 | ✅ `sqlite-view` 513 行 + 359 行测试，已在 `RENDERER_DEFS` |
| `text-view` | ⚠️ 待优化 | 已迁移到算子系统 |

同时：`CLAUDE.md` 说根目录有 `bun check:ddd`，实际根 `package.json` **无 `scripts` 字段**，该脚本在 `apps/gui/package.json`；且命令内容与文档所写不同（文档 `cargo test -p render-verify` vs 实际 `cd ../render-verify && cargo test`）。`CLAUDE.md` 末尾指向 `C:\Users\kitsch\.claude\projects\...` 记忆目录，也已不是本项目现用路径。

**建议**：状态表改为从 `RENDERER_DEFS` 派生（或直接删表，指向 `renderers/index.tsx`）；`check:ddd` 补回根 `package.json` 作为唯一入口。

> **已对齐（2026-09-14）**——范围比原文更宽：核对时发现 CLAUDE.md **整张技术栈表都是旧选型**，
> 不只是渲染器状态表。逐项实测后改：
>
> | 项 | 原文 | 实测 |
> |---|---|---|
> | 表格 | AG Grid Community 32 | `@tanstack/react-table` 8.21 + `react-virtual` 3.14（`components/VirtualTable`）；`ag-grid` 全仓 0 import |
> | 虚拟列表 | react-virtuoso | `@tanstack/react-virtual`；`react-virtuoso` **未安装** |
> | UI 库 | shadcn/ui v4（base-nova）+ `@base-ui/react` | shadcn 4.12 + **`radix-ui` 1.6**（`components/ui` 9 处 import）+ Tailwind 4.1；`@base-ui` 0 import |
> | 强制规则 5 | "AG Grid 仅表格" | 改为"表格一律走 `components/VirtualTable`，不要引入 AG Grid" |
> | 行索引 | easy_reader（待加） | 无此依赖（`Cargo.toml` 与源码均无） |
> | 搜索 | grep-searcher（待加） | **已加**：`grep = "0.3"`，`text_store.rs:174-183` 在用 `grep::regex::RegexMatcher` / `grep::searcher::Searcher` |
> | .reg 解析 | regashii（待加） | **已加**：`regashii = "0.4.0"`，`reg_operator.rs` / `domain/reg.rs` 在用 |
> | E2E | Playwright | 见 L3：**依赖未声明、未安装**，`perf:e2e` 跑不起来 |
> | 记忆目录 | `C:\Users\kitsch\.claude\projects\…\memory\` | `.workbuddy-ai/memory/`（已在 `.git/info/exclude` 排除） |
>
> **渲染器状态表：直接删除**（采纳"删表"而非"派生"）——理由是该表的 `status` 列现在
> **零信息量**：10 个渲染器全部已实现，规模 129 行（folder-view）→ 2075 行（reg-view），
> 无占位、无 TODO stub（grep 仅命中 UI 的 `placeholder=` 属性）。取而代之的是一段
> "唯一事实源是 `RENDERER_DEFS`" 的说明 + 指向 `renderers/index.tsx`，并写清旧表错在哪
> （4 个已实现渲染器被标成占位/待实现；`sqlite-table` 这个 render 值不存在，实际是 `sqlite-view`）。
>
> **`check:ddd`**：补了根 `package.json` 转发脚本（`jj diff` 确认 `bun.lock` 零变动——
> `scripts` 不参与 lockfile 解析），并把 cwd 依赖与 MSVC 前置写进 CLAUDE.md（见 L4）。
> 另在 CLAUDE.md 顶部加了"**最后核对：2026-09-14**"字段（§五 #3 的建议）。
>
> **CONTEXT.md**：改了 3 处术语表 + 1 条设计原则（详见 M2）。
>
> **顺带发现**：L3（化石依赖 + e2e 断链）、L4（`check:ddd` cwd 依赖）。

---

### M2 · `packages/` 两个包均无有效消费者

- `packages/analyzer/package.json` 声明 `"main": "index.ts"`，但目录下**只有 package.json**，`index.ts` 不存在。`apps/cli` 却以 `"analyzer": "workspace:*"` 依赖它。
- `packages/hotech-ui` 只有 3 个文件（`api/plugin-api.ts`、`hooks/use-plugin-api.ts`、`index.ts`），**零消费者**。而 `CONTEXT.md` 宣称"共享组件库：`packages/hotech-ui` 提供 VirtualTable、TreeShell、generated types"——实际 VirtualTable 在 `apps/gui/src/components/VirtualTable`，TreeShell 在 `apps/gui/src/components/TreeShell.tsx`。

  > **更正（2026-09-14）**：并非"零消费者"。`apps/gui/src/plugins-contract.test.ts` 确实 import 了
  > `api/plugin-api.ts`（`OPERATOR_COMMANDS`）与 `hooks/use-plugin-api.ts`（`createPluginAPI`）——
  > 该包被**测试**消费（生产代码仍无消费者），因此它必须能通过 `tsc`。
  > 此前 3 处 TS2307 把整个 `use-plugin-api.ts` 的类型检查**静默关闭**了（模块解析失败 → 全部退化为 `any`），
  > 修好解析后立刻暴露 2 处真实类型错误：`open`/`save` 缓存变量被宽写成 `(options?: unknown) => …`
  > （`unknown` 不可逆变赋给 `OpenDialogOptions`）、`showDialog` 声明 `Promise<string | null>`
  > 但 Tauri 在 `multiple: true` 时返回 `string[]`。已按声明契约收窄（多选取首个）。
  > **遗留**：`DialogOptions.multiple` 字段与"单选"契约本身不自洽（字段存在但永不生效），
  > 且 `showDialog`/`showSaveDialog` 目前**零调用方**——建议随 M2 的删/补决策一并处理。

**机理**：插件体系（ADR-0004）设计时预留的共享包，插件落地路径改走 `plugins/csv-table/frontend/` 独立 bundle 后，共享包被架空但未清理。

**建议**：二选一——删（若近期不重启共享包路线），或补齐（把 `plugin-api.ts` 接进 `plugins/csv-table/frontend`，让插件真的从共享包取 API）。**不要保留"文档说它存在、代码说它空"的第三态**。

> **文档侧已对齐（2026-09-14）**：`CONTEXT.md` 第 5 条设计原则由
> "共享组件库：`packages/hotech-ui` 提供 VirtualTable、TreeShell、generated types 等共享组件"
> 改为如实描述——该包**只提供 `PluginAPI` 契约**（`api/plugin-api.ts` + `hooks/use-plugin-api.ts`），
> **不含任何组件**；并点名三处实际位置（VirtualTable / TreeShell / `lib/generated`）与
> 当前唯一消费者（`plugins-contract.test.ts`，测试；生产代码零消费者）。
>
> 同批一并订正 `CONTEXT.md` 术语表 3 处失真（均为实测）：
> - **系统模块**：`csv, json, text, evtx, reg` → 实际 **6 个**（补 `hrlog`）
> - **外部模块**：原文"独立编译的算子，通过子进程加载（hrlog-decoder）" → **该机制不存在**：
>   `src-tauri/src/` 全仓零 `Command::new` / `std::process::Command`，`hotech-operator-sdk` 也无
>   subprocess 概念；`hrlog` 已是内置算子（`application/operators/hrlog_operator.rs`）
> - **管线**：举例 `loadCsvTable, loadEvtxMeta` → 两个名字**全仓 0 命中**；
>   实际是 `loadCsvOperator` / `loadJsonOperator` / `loadEvtxOperator` / `loadRegOperator`，
>   外加共享适配器 `loadOperatorSource`
>
> **删/补决策仍待拍板**（见 §四 悬置项表），故本发现保持开放状态。

---

### M3 · `plugins/csv-table` 是第二份 CsvOperator，无同步检查、未接入构建

`plugins/csv-table/backend/csv_operator.rs`（231 行）与 `application/operators/csv_operator.rs`（726 行）是同一 trait 的两份实现。插件自己写着：

> `Reference implementation kept in sync with the host CsvOperator contract`

但 `vite.config.ts` / `build.rs` / `justfile` **均未引用 `plugins/`**，即它不参与任何构建与门禁——"kept in sync"是纯口头约定。两份实现已经漂移（插件版用 `HashMap` 排序缓存，宿主版保留 sort cache 语义）。

**建议**：若插件路线继续，把它纳入 CI（至少编译 + 跑同一份 contract 测试）；若暂停，移入 `docs/` 作为示例并删除可编译副本。当前形态的风险是：未来有人改契约时改了一份，另一份静默失效。

---

### M4 · EVTX 逻辑分布在 4 处（含 1 处死代码）

```
crates/hotech_evtx/src/lib.rs          1155 行  —— 仅被 hotech_log_summary 间接使用（src-tauri 零直接引用）
crates/evtx-tools-core/src/*.rs        ~400 行  —— evtx_analysis.rs 在用
apps/gui/src-tauri/src/evtx_format.rs  1775 行  —— 死代码（见 H2）
apps/gui/src-tauri/src/application/
  ├── evtx_analysis.rs                 2083 行  —— 遗留，前端仍在用
  └── operators/evtx_operator.rs        491 行  —— 新，load 侧未接入
```

**建议**：随 H1b 一并收口——`evtx_format.rs` 删除，`evtx_analysis` 的查询侧并入 `evtx_operator`，`hotech_evtx` 明确"仅供 CLI 汇总使用"或并入 `evtx-tools-core`。

---

### L1 · 测试模块按流程阶段命名

`application/mod.rs` 里 6 个对拍探针按 `stage-01`…`stage-09` 命名（`parity_probe_csv` / `sdk_contract_e2e` / `integration_adversarial`）。阶段是**过程概念**，不是领域概念；新读者无法从名字判断各探针的职责差异。

**建议**：随 H1 收口一并改名（如 `parity_probe_*` → 保留，`sdk_contract_e2e` → `operator_contract_e2e`），或收敛为一个 `parity` 子模块。

---

### L2 · `components/TreeShell.tsx` 190 行零消费者（本轮修 lint 时发现）

**现象**：全仓 grep `TreeShell` 只命中它自己（`apps/gui/src` 内无任何 import）。
文件头自述"Encapsulates the common patterns across file-tree, reg-view, and file-tree-view"，
但这三处实际都直接用 `react-arborist`，没有一处经过 TreeShell。

**机理**：与 H2（`evtx_format.rs`）、M2（`packages/hotech-ui`）同一模式——**先建抽象、后改实现，
抽象留在原地**。区别是它在模块树内，所以 `tsc` / `eslint` 都会检查它（也因此本轮 2 处 lint error 里
有 1 处出在这里），而 rustc 对 H2 那种模块树外的文件完全不看。

**建议**：删除，或明确它是要复用的基座并在下一轮把 `file-tree-view` / `reg-view` 接上去。
**不要保留"有实现、有类型、无人用"的第三态**——它现在唯一的实际作用是给门禁贡献噪声。

---

### L3 · 前端依赖：装了没人用 + 用了没装（做 M1 文档对齐时实测发现）

`apps/gui/node_modules` 顶层 35 个包，与 `apps/gui/package.json` 的声明**双向都对不上**：

**方向一：装了，但无人声明、`src/` 零 import（化石依赖）**

| 包 | 状态 |
|---|---|
| `ag-grid-community` / `ag-grid-react` | 早期表格选型（当时文档写"AG Grid Community 32"）。现表格底座是 `@tanstack/react-table` + `react-virtual`；全仓 `--include=*.ts,*.tsx` grep `ag-grid` → **0 命中**，且无任何 package.json 声明它们 |
| `@base-ui` | 文档曾写"shadcn/ui v4（base-nova）+ @base-ui/react"。实测 `components/ui/*.tsx` 的 import 来源是 `radix-ui`（9 处），`@base-ui` **0 命中** |
| `@melloware` | 早期日志查看器残留，**0 命中** |

**方向二：文档/用例在，但依赖没装（断链）**

`CLAUDE.md` 技术栈写着 "E2E | Playwright"，`apps/gui/e2e/` 下有 `playwright.config.ts` +
5 个 spec + `tauri-mock.ts`，`apps/gui/package.json` 有 `perf:e2e` 脚本——
但 `playwright` **未在任何 package.json 声明**，`node_modules/.bin/` 与
`apps/gui/node_modules/.bin/` 下**都没有 playwright**。即 `bun run perf:e2e` 必然 `command not found`。

**机理**：与 M1 同源——文档描述的是**曾经**的技术栈。旧选型被替换后，新包装上了、旧包没卸，
文档也没改。而"没卸"之所以一直没被察觉，是因为**没有任何检查在比对 node_modules 与 package.json**。

**建议**：本次**只改文档、不动依赖**（`bun install` 崩溃，见 §五 #6，任何依赖字段变更都会让
package.json 与 bun.lock 失配）。待 `bun install` 修复后：① 清掉 4 个化石包；
② 二选一——给 e2e 补 `@playwright/test` 依赖，或承认 e2e 已废弃并归档 `apps/gui/e2e/`。

---

### L4 · `check:ddd` 的 `cd` 是相对路径，根目录调用必然失败

`apps/gui/package.json` 的 `"check:ddd": "bun run lint && bun vitest run && cd ../render-verify && cargo test"`
——`cd ../render-verify` 相对**当前工作目录**，所以只有在 `apps/gui` 下调用才成立；
而文档又说"根目录 `bun check:ddd`"，根 `package.json` 此前**根本没有 `scripts` 字段**。

**已处理（2026-09-14）**：按 M1 建议补了根转发脚本 `"check:ddd": "cd apps/gui && bun run check:ddd"`，
并把"必须从 apps/gui 调用 / 末环需要 MSVC 环境"写进 `CLAUDE.md`。
更彻底的做法是改成 `bun --cwd apps/gui run check:ddd` 之类不依赖 cwd 的形式——留待下轮。

---

## 四、建议执行顺序

按"收益/成本"与依赖关系排序，每步独立可验证：

| # | 动作 | 对应发现 | 成本 | 验收 | 状态 |
|---|---|---|---|---|---|
| 1 | 删 `evtx_format.rs` 孤儿文件 | H2 | 极低 | `cargo test` 全绿；Rust LOC −1775 | ✅ 已落地（`6d8696a4`） |
| 2 | text 迁移收口：摘 4 条零引用命令 | H1 | 低 | 前端无引用；对拍测试改快照 | ✅ 已落地（`891827cc`） |
| 3 | 补 C6 类型导出完备性断言 | H4 | 低 | 故意删一行清单 → 测试红 | ✅ 已落地（+109 行；反证已做，见 H4） |
| 4 | 文档对齐：CLAUDE.md 状态表 + `check:ddd` 入口 + CONTEXT.md 共享包表述 | M1 / M2 / L3 / L4 | 低 | 文档与代码一一对应 | ✅ 已落地（范围扩至整张技术栈表，见 M1） |
| 5 | ~~抽 `useOperatorSource` 四态 hook~~ → 改用已有的 `useAsyncData`，同时改写 C4/C8 措辞 | H3 | 中 | 8 渲染器测试全绿；删重复 ~150 行 | ⚠️ **部分落地**：① C4/C8 措辞**已订正**（CLAUDE.md + CONTEXT.md）；② 取数侧实测只有 `file-tree-view` 可安全换（+1 渲染器测试 18 例）；③ 其余 3 个手写 `cancelled` 的渲染器**有意保留**。原文"抽新 hook"与"删 ~150 行"两个前提均不成立，理由见 H3 实测表 |
| 6 | render 清单外移为共享 JSON | H5 | 低–中 | check.rs 改解析，刮取代码删除 | ⬜ 未开始 |
| 7 | evtx 收口（operator load 侧接入） | H1b / M4 | 中–高 | evtx-view 不再调 `parse_evtx_file` | ⬜ 未开始 |
| 8 | `packages/` 与 `plugins/csv-table` 定性：删或补 | M2 / M3 | 低（删） | 无空壳包；插件进 CI 或被归档 | ⬜ 未开始 |
| 9 | C2 措辞收窄 + 补 eslint 规则 | H6 | 低 | 规则对现有 3 处不误报 | ⬜ 未开始 |

**第 1–4 步可在一个批次内完成**（都是低风险、可独立验证），预计显著降低"文档说 A、代码是 B"的认知税。

**需拍板的悬置项**（阻塞第 2 步的彻底收口与第 8 步）：

| 项 | 选项 | 阻塞谁 |
|---|---|---|
| **H1c** text 搜索进度事件通道 | A 补通道（扩 `Operator::search()` 进度回调 + 前端改听 `operator-progress`）／B 删死管道（`subscribeSearchProgress` + 进度条 + `SearchProgressEvent`） | 第 2 步判据 #1（事件名） |
| **L2** `TreeShell.tsx` 190 行零消费者 | 删／接入（它是 `CONTEXT.md` 第 5 条点名要共享的组件） | 第 8 步 |
| **M2** `packages/` 两包 | 删（近期不重启共享包路线）／补齐（`plugin-api.ts` 接进 `plugins/csv-table/frontend`） | 第 8 步 |
| **L3** e2e 断链 | 补 `@playwright/test` 依赖／承认废弃并归档 `apps/gui/e2e/` | 第 8 步（需先修 `bun install`） |
| **H3a** text-view 编码切换重载 | 与挂载路径合并为一个 `reload(encoding)`（现两条路径各写一遍装载序列，且命令式那条不设 loading、无过期守卫 → 连点编码会竞态） | 无（可随时修） |

---

## 五、门禁强化：把不变量从文档搬进 CI

本轮 9 项发现里有 5 项（H1/H2/H4/H5/H6）根因相同：**约束的可执行部分被窄化或缺失**。补三条检查即可覆盖：

1. **死代码检查** — `cargo build` 加 `-W unused`，或 CI 断言"每个 `.rs` 文件都被某个 `mod` 声明引用"。直接堵住 H2 这一类。
2. **约束覆盖检查** — 每条 C1–C8 必须在 `check:ddd` 里对应至少一条可失败的命令；无对应者的约束降级为"设计说明"，不再写进"不可违反"章节。
3. **文档-代码一致性检查** — 渲染器状态表等易漂移表格，改为派生或删除；保留的表格加"最后核对 commit"字段。
4. **门禁自身可用性** — `check:ddd` 首环 `bun run lint` 在 2026-09-14 实测为**红**（2 处既有 error，
   与当轮改动无关）：`components/TreeShell.tsx:21`（`props: any`）、
   `components/file-tree-view/index.test.tsx:20`（描述字符串里的 `\根` 触发 `no-useless-escape`）。
   门禁是红的，后面两环（vitest / render-verify）跑了也等于没跑——补一条"门禁必须能跑绿"的元检查。

   > **已修复（2026-09-14）**：`TreeShell.children` 改为 `(props: NodeRendererProps<T>) => ReactNode`
   > （取 react-arborist 的真实渲染 props 类型，而非 `any`）；测试描述字符串改 `\\根`。
   > 同批一并修绿了 `bun run build` 的 `tsc --noEmit`（3 处 `@tauri-apps/*` 解析失败，见下）。
   > 现在 `bun run lint`（0 error / 10 warning）、`bun run test`（42 files / 371 tests）、
   > `bun run build`（tsc + vite build）、`render-verify cargo test`（22 passed）四环全绿。

5. **依赖解析可达性** — `packages/hotech-ui` 的源码 import `@tauri-apps/api` 与
   `@tauri-apps/plugin-dialog`，但 package.json **未声明**这两个依赖；而本仓 node_modules 布局只把
   `@tauri-apps/*` 装在 `apps/gui/node_modules`（root `node_modules/@tauri-apps` 不存在）。
   于是从 `packages/` 出发解析不到，`tsc --noEmit` 报 3 处 TS2307。
   已用 `apps/gui/tsconfig.json` 的 `paths` 兜底（与 `vitest.config.ts` 的 `resolve.alias` 同源，两处必须同改）。
   **根因仍在**：`@hotech/ui` 应显式声明这两个（standalone 模式下才用到的）依赖。
   之所以没顺手补 package.json —— 见下条。

6. **`bun install` 在本机崩溃（环境级阻塞）** — 2026-09-14 实测 `bun install` 直接 panic：
   `panic(main thread): invalid enum value`（bun 1.3.5 / Windows 11，日志标注
   `isolated_bun_install` 特性），退出码 3，**bun.lock 未被写入**。
   在**还原全部改动后**复现同样崩溃，与当轮改动无关。
   影响：本仓当前无法新增/变更依赖（否则 package.json 与 bun.lock 不一致，
   `--frozen-lockfile` 场景会直接失败）——这解释了为什么第 5 条只能先走 tsconfig 兜底。
   修复前不要改任何 package.json 的依赖字段。

---

## 附：证据索引

```
apps/gui/src-tauri/src/lib.rs:65-94           26 条 command 注册清单（10 算子 + 16 遗留；text 收口前为 30）
apps/gui/src-tauri/src/lib.rs:104-275         mod export_ts_types：ts-rs 手工清单（33 个类型）+ C6 完备性断言（H4）
apps/gui/src-tauri/src/lib.rs:124             write_ts：顺带把 type_name 末段写入 EXPORTED_TYPES 注册表
apps/gui/src-tauri/src/lib.rs:144-209         mentions_ts / struct_or_enum_name / scan_ts_types（跨行 derive 状态机）
apps/gui/src-tauri/src/lib.rs:212-230         assert_export_list_is_complete：差集非空即 panic 并点名
apps/gui/src-tauri/src/lib.rs:233-274         export_types 测试：清单末尾调用断言
apps/gui/src-tauri/src/evtx_format.rs         1775 行孤儿（未在模块树内）— 已于 2026-09-14 删除
apps/gui/src-tauri/src/application/mod.rs     6 个 stage-NN 测试模块
apps/gui/src-tauri/src/application/text_store.rs:1-13   遗留命令 + 被新算子复用的 helper
apps/gui/src-tauri/src/application/operators/text_operator.rs:4   "via the text_store helpers"
apps/render-verify/src/check.rs:8             KNOWN_RENDERERS 硬编码
apps/render-verify/src/check.rs:787-810       读 TSX 源文本做同步校验
apps/gui/src/renderers/index.tsx:34-52        RendererProps = { source, reportRoot }（标识符）
apps/gui/src/renderers/csv-table/index.tsx:4  "C4 compliant" 自述注释
apps/gui/eslint.config.mjs:30-46              仅禁 @tauri-apps/*（C4 的最弱可检查形式）
apps/gui/src/components/sidebar/file-tree.tsx:19 / renderers/reg-view/index.tsx:105 / components/ui/sidebar.tsx:42  createContext 三处
packages/analyzer/package.json                main → 不存在的 index.ts
packages/hotech-ui/                           3 文件，零消费者
plugins/csv-table/backend/csv_operator.rs     第二份 CsvOperator，未接入构建
apps/gui/src/lib/table-adapter.ts             表格胶水共享适配器（headersToColumns + useOperatorTableSource 四态）
apps/gui/src/pipelines/operator-source.ts     算子会话共享取数适配器（装载 + limit-0 表头探测 + 查询引擎）
apps/gui/src/lib/table-adapter.test.ts        胶水层门禁（列映射 + hook 四态 + 空页兜底）
apps/gui/src/pipelines/operator-source.test.ts 取数层门禁（invoke 序列 + 列类型口径 + 行形状转换）
apps/gui/tsconfig.json:paths                  @tauri-apps/* 兜底映射（与 vitest.config.ts:resolve.alias 同源，须同改）
apps/gui/src/components/TreeShell.tsx:21      190 行零消费者（L2）；原 `props: any` 即 lint error 之一
apps/gui/src/renderers/index.tsx:59-70        RENDERER_DEFS 唯一事实源（10 个渲染器，全部已实现）
apps/gui/src/renderers/*/                     实现规模 129 行(folder-view) → 2075 行(reg-view)，无 stub
apps/gui/package.json:14                      check:ddd 实际定义（cd ../render-verify 为相对路径，L4）
package.json:6-8                              根转发脚本 check:ddd（2026-09-14 补，bun.lock 零变动）
apps/gui/node_modules/{ag-grid-community,ag-grid-react,@base-ui,@melloware}  化石依赖：无声明、src 零 import（L3）
apps/gui/e2e/playwright.config.ts             e2e 用例在，但 playwright 未声明未安装（L3）
apps/gui/src/components/ui/*.tsx              radix-ui 9 处 import（真实 UI 底座，非 @base-ui）
CLAUDE.md                                     技术栈表 / 渲染器清单 / check:ddd 于 2026-09-14 对齐
CONTEXT.md:31-35,43                           算子清单 / 外部模块 / 管线举例于 2026-09-14 对齐
apps/gui/src/hooks/use-async-data.ts          三态 + cancel 的既有共享 hook（"7-8 个渲染器"自述）
apps/gui/src/renderers/file-tree-view/index.tsx  38 行手写 effect → 1 次 useAsyncData（第 5 步唯一落地处）
apps/gui/src/renderers/file-tree-view/parse.ts   parseFileTree：JSON 树优先/文本树兜底 + 形状守卫
apps/gui/src/renderers/file-tree-view/index.test.tsx  新增渲染器测试（此前该目录只有 parse.test.ts）
apps/gui/src/renderers/text-view/index.tsx:108-137 / :511-527  两条重复的装载序列（H3a 竞态）
apps/gui/src/renderers/reg-view/index.tsx:330-360  取数 + 派生混在一个 effect（故不换 hook）
apps/gui/src/components/file-tree-view/index.test.tsx:20    `\根` 触发 no-useless-escape（另一处 lint error）
packages/hotech-ui/src/hooks/use-plugin-api.ts:53,60,68     未声明的 @tauri-apps/* 动态 import（曾令 tsc 静默失明）
```
