# 理念符合性审阅 — hotech-analyzer-gui

> 日期：**2026-09-18** · 尺子：[`PHILOSOPHY.md`](../PHILOSOPHY.md)（五本书 + 本仓自有机制）
> 方法：对 `PHILOSOPHY.md` 的每一条「落地」，去代码里找**可核验的证据或反例**，不采信文档自述。
> 相关：[`docs/constraints.md`](./constraints.md)（C1-C8）· [`docs/architecture-review-2026-09-18.md`](./architecture-review-2026-09-18.md)（文档/门禁体检）

---

## 结论

**分层主干是健康的（C1 实测成立、算子契约收口得干净）；问题不在"某处写错了"，而在三条系统性缺口：**

1. **门禁与资产不匹配** —— 本仓最贵的资产全都不在任何自动门禁里。`check:ddd` 跑的是 lint + vitest +
   **render-verify 的 22 个测试**，而主程序的 **451 个 `#[test]`**（含 C6 完备性门禁、6 组双检对拍、
   苛性证据包）根本不在其中；CI 也不跑 Rust，且 CI 自身的 3 个 job 里 2 个是坏的。
2. **「元数据真相」没有单一来源** —— 类型有 C6 门禁守着，**元数据没有**。渲染器的 `render` 值存在
   3 份（`renderers.json` / `RENDERER_BINDINGS` 的 key / `check.rs::KNOWN_RENDERERS`），算子的
   id/name/extensions/render_type 是**第 4 份且已与第 1 份不一致**。
3. **层的位置纪律没被执行** —— C1 只管"谁 import 谁"，管不了"纯函数住哪儿"。`domain/` 本身干净，
   但**域逻辑住在 application 层**：`hrlog_store.rs`（3655 行，全仓最大文件）里有 12 个纯域函数。

---

## 一、逐条核验

### 1. 程序员修炼之道

| 理念条目 | 状态 | 证据 / 反例 |
|---|---|---|
| DRY 单一真相 | ⚠️ **半落地** | ✅ 渲染器元数据唯一源 `renderers/renderers.json` + `buildRendererDefs` 缺绑定即抛错；✅ 类型唯一源 = Rust struct + `lib.rs::assert_export_list_is_complete`。❌ **算子元数据是第四份拷贝且已不一致**（见下） |
| 正交性 | ✅ | `domain/` 内 `std::fs`/`rusqlite`/`tauri::`/`use std::path` **命中 0**；cargo 模块可见性 + eslint 各自封边 |
| 曳光弹开发 | ✅ | 6 组 `application/parity_probe_{csv,json,reg,hrlog,evtx,text}.rs` 各带 `#[test]` |
| 契约式设计 | ⚠️ | ✅ `hotech-operator-sdk::Operator` 把 6 种数据源收在一个 trait 后。❌ 但**契约的元数据部分**（`id`/`name`/`extensions`/`render_type`）没有单一来源，也没有跨语言一致性门禁 |
| 高内聚自动化（归零验收进 CI） | ❌ **最重** | 见 §二 |

**算子元数据的四处不一致（实测）**

| 项 | `renderers.json` | 算子实现 | 后果 |
|---|---|---|---|
| hrlog 显示名 | `label: "HR 日志"` | `HrLogOperator::name() = "安全日志"` | **同一个渲染器两个名字**，取决于走工具区（读 json）还是 `operator_list`（读算子） |
| hrlog 扩展名 | `["hrlog","log"]` | `["db","sqlite","sqlite3"]` | 与 `sqlite-view` 的扩展名**逐字相同**（疑为复制粘贴）；而 `.db` 的分派靠 `operator_load_file` 的 `module` 参数消歧 |
| `id` vs `render_type` | — | 6 个算子**两者返回同一字符串**（如 csv 两个都是 `"csv-table"`） | trait 有两个等价方法；调用方无从知道该用哪个 |
| 命令名 | — | `OPERATOR_COMMANDS` 常量（`packages/hotech-ui`）与 `pipelines/*.ts` 的字符串字面量**两处** | 有 `plugins-contract.test.ts` 守着，但仍是两处真相 |

### 2. 领域驱动设计

| 理念条目 | 状态 | 证据 / 反例 |
|---|---|---|
| 统一语言 | ❌ | 代码里 **report / manifest 混用**：`peek_report`、`get_report`、`get_manifest` 三个命令并存，文件叫 `manifest_service.rs`，类型叫 `Report`。术语表（`CONTEXT.md`）已裁决 `report.json` 为正名，**代码未跟随** |
| 聚合与边界 | ❌ | `application/hrlog_store.rs` **3655 行**，内含 12 个**纯域函数**（`fname_to_cn`/`translate_result`/`translate_treatment`/`translate_detail_label`/`translate_detail_value`/`build_attack_chain`/`derive_subtype`/`format_summary`/`sort_detail_fields`/`shorten_path`/`flatten_json_detail`…）。按 `PLAN.md` §2 的 BC 划分，这些属于 **Data Pipeline 的纯函数**，应住 `domain/`。`application/` 另有 `evtx_analysis.rs` 2083 行、`sqlite_store.rs` 1023 行、`text_store.rs` 842 行 |
| 实体与值对象 | ✅ | `Report`/`ReportSource`/`FileMeta` 均 `Clone + PartialEq`、只读消费；`SessionInfo`（`operator_manager.rs:14-18`）是三个字段的诚实值对象 |
| 防腐层 | ✅ | `Operator` trait 把数据源差异收口；`.db` 的歧义用 `module` 参数显式消歧（`operator_manager.rs:81-89`），**且注释写明了理由** |
| CQRS 读写分离 | ⚠️ | ✅ 写 = `Operator::load`（文件 → SQLite）、读 = `Operator::query`（分页查 SQLite）。❌ 但 `.db` 有**两条平行读写路径**：算子路径（HrLog/EVTX）与遗留路径（`sqlite_store.rs` ← `pipelines/sqlite.ts` 的 `load_sqlite_db`/`query_sqlite_table*`），按 UI 入口分叉 |

### 3. 极限编程

| 理念条目 | 状态 | 证据 / 反例 |
|---|---|---|
| TDD 与重构 | ✅ | 451 个 Rust `#[test]`（窄口径）+ 385 个 vitest 用例 |
| 小批量与持续集成 | ❌ | CI 不绿、且不跑 Rust（§二） |
| 简单设计 | ⚠️ | `lib.rs:48-52` 留着**注释掉的算子注册代码**，其中提到**根本不存在的 `SqliteOperator`**；`docs/adr/0004` §3 列了 `hooks/use-async-data.ts`，而 `packages/hotech-ui/src/` 只有 3 个文件、**没有这个 hook** |

### 4. 软件设计的哲学

| 理念条目 | 状态 | 证据 / 反例 |
|---|---|---|
| 深模块（接口小、功能深） | ✅ **已处置（2026-09-18）** | 原先 `VirtualTableApi` 是 **17 个成员的扁平句柄**，而 6 个调用方只是把它透传进来、**一个成员都没用**（唯一直接用成员的是 sqlite-view 的 `api.getRow`/`api.table`，两处各有 3 行内替法：前者改用 `onRowClick(row, idx)` 已经收到的 `row`，后者改走新增的 `onGlobalFilterChange`）。收窄后调用方只传 `columns`/`loadPage`/`pageSize`/`reloadDeps`/`initialState`，hook 由 `<VirtualTable>` 内部调用，`VirtualTableApi` 退为组件内部面。对照：`useAsyncData` / `loadOperatorSource` / `resolveRenderer` 同为好深模块 |
| 信息隐藏 / 注释即设计 | ❌ | 本仓注释**写得极好，但反复出现"注释描述意图、代码是另一回事"**：`renderers/index.tsx` 头注释宣称 check.rs 已改（当时没改，我修了）；`operators/mod.rs:3` 宣称"operators are defined in their respective plugin directories"（实际 `pub mod csv_operator;` 加载本地文件）；`src-tauri/src/lib.rs:141` 说 C6 门禁"与 `apps/render-verify` 的 check.rs 同源"——**而我今天把 check.rs 从"读源文本"改成了"解析 JSON"，这句注释现在也失效了**（待修） |
| 定义错误使其不存在 | ✅ **部分已处置** | ✅ `OperatorError` + `resolve_within_root` 的 fail-closed；✅ **锁中毒已变成显式决定**（新增 `application/lock.rs`，全仓 `.lock().unwrap()` 归零，见 §三 #6）。❌ 命令边界 `Result<T, String>`（57 处）仍把结构丢成字符串——**这条未动** |
| 撕掉复杂度 | ⚠️ | ✅ 本轮删了 3 个死包装、修了刮空的门禁、把 C1-C8 收成一份。❌ 26 条注册命令中 **16 条是遗留**；`load_hrlog` 定义了 `#[tauri::command]` 却没进注册表；`lib.rs` 注释残留 |

### 5. 人月神话

| 理念条目 | 状态 | 证据 / 反例 |
|---|---|---|
| 概念完整性 | ⚠️ | 文档侧本轮补齐（`PHILOSOPHY`/`constraints`/`CONTEXT`/`adr` 四件套）；代码侧的"元数据真相"仍分散（§一.1） |
| 第二系统效应 | ❌ **本仓是活教材** | 三套并行的"未来结构"**都没接线**：`plugins/`（`src-tauri` 零引用、前端缺 `vite.config.ts`）、`packages/hotech-ui`（唯一包名消费者恰好是不可构建的插件前端）、`crates/hotech-evtx`（三个 Cargo.toml 引用的都是 snake 版 `hotech_evtx`，kebab 版零引用）。**三件事同时上、都没收口**，正是 Brooks 描述的模式 |
| 时间不可压缩 | ✅ | `docs/test-migration-plan.md` 11 阶段 + 入口/出口门禁 + 每阶段一个绿提交 |

---

> **§一 中与 hrlog 相关的条目已随功能下线失效**（2026-09-18）：算子元数据不一致（hrlog 的"两个名字/两套扩展名"）、
> `hrlog_store.rs` 3655 行与 12 个纯域函数、`.db` 双路中的 HrLog 侧、`load_hrlog` 死命令——**全部随
> hrlog 整条下线消失**（决策与执行见 §五）。**其余条目（`operator_list` 无消费者、`id` ≡ `render_type` 冗余、
> 第二系统效应）仍然有效；`VirtualTableApi` 的接口宽度**已处置**（§三 #4），`lock().unwrap()` **也已处置**（§三 #6）。**

---

## 二、根因一：门禁与资产不匹配（最高优先级）

**`bun run check:ddd` 实际执行**（`apps/gui/package.json`）：
```
bun run lint && bun vitest run && cd ../render-verify && cargo test
```

| 资产 | 数量 | 是否在 `check:ddd` 内 | 是否在 CI 内 |
|---|---|---|---|
> **下表已是"处置后"状态**（2026-09-18 当日修复，原始状态见各行括注）。

| 资产 | 数量 | 是否在 `check:ddd` 内 | 是否在 CI 内 |
|---|---|---|---|
| 前端 lint | — | ✅ | ❌（CI 未跑 lint） |
| vitest 用例 | 380 | ✅ | ✅ `frontend` job |
| render-verify 测试 | 22 | ✅ | ✅ `rust-render-verify` job |
| **主程序用例** | **298**（修复前 483；#8 清死代码 −17，⑤ 加 2 条路由门禁 +2） | ✅ **251（`--skip evtx`）**（修复前：**不在**） | ✅ `rust-app` job 跑**全量**（修复前：**无 Rust job**） |
| **C6 类型完备性门禁** | 1 | ✅（修复前：不在） | ✅ |
| **双检对拍** | 5 组（hrlog 下线前 6 组） | ⚠️ 除 evtx 外的组（`parity_probe_evtx` 被 `--skip evtx` 跳过） | ✅ 全量 |
| **苛性证据包** | — | ✅（修复前：不在） | ✅ |

**CI 原始状态**（`.github/workflows/test.yml`，3 个 job，均只在 `main` 触发）与**处置**：

| job | 命令 | 实测 | 处置 |
|---|---|---|---|
| `unit` | `bun test src/lib/` | ❌ **实跑 `BUNTEST_EXIT=1`：35 pass / 4 fail**（`bun test` 不读 `vitest.config.ts` 的 happy-dom/setup → 4 个 React 用例假红；且范围是 `component` 的严格子集） | **删除**（冗余且用错 runner） |
| `component` | `bunx vitest run --config vitest.config.ts` | 可能绿（`vitest.config.ts` 存在） | 保留为 `frontend` job |
| `e2e` | `bun run test:e2e` | ❌ **脚本不存在**（`package.json` 只有 `perf:e2e`），playwright 也未安装 → 必然失败 | **删除**（要恢复得先补依赖与脚本，属独立任务） |
| （无） | Rust | — | **新增** `rust-render-verify` + `rust-app`（后者需装 Tauri Linux 系统依赖，且因 `frontendDist: ../dist` 未入库而须先 `bun run build`） |

**关键事实（2026-09-18 实跑）**：`apps/gui/src-tauri` 的测试套**一直是健康的**——
`cargo test` 当时得 **483 passed / 0 failed**（exit 0），但耗时 **282 秒**（EVTX 解析类占 ~277 秒）；
hrlog 下线后为 **313 passed / 0 failed / 274 秒**（**当时值**；随后 #8 清死代码再降至 296，见下表）——**耗时几乎没变，说明时间全在 EVTX**。
所以缺口不在"测试坏了"，而在"**没有任何东西触发它**"；282 秒正是它当初被排除在 `check:ddd`
之外的合理原因。

**已采取的取舍：分层纳入**（实测数据支持）——

- `check:ddd` 增加 `cargo test -- --skip evtx`：**259 passed / 0 failed / 54 filtered out（~10–17 秒）**（**当时值**；#8 之后为 249 / 47）；
- 被跳过的 EVTX 类由 `.github/workflows/test.yml` 的 `rust-app` job 跑**全量**；
- 分层的数据依据：全量 313 用例里，`--skip evtx` 已覆盖 259 个（83%），而耗时从 ~5 分钟降到 ~十几秒。

**一句话**：门禁的第一属性是**会被执行**，不是覆盖全；把"慢但贵重"的部分交给无人等待的 CI，
比让整个门禁慢到没人跑更安全。

### 附 · 门禁纳入当天就抓到的两个真实问题

把主程序测试接进 `check:ddd` 的第一次运行**立刻报红**，两条都不是"测试写错了"：

1. **hrlog 下线漏了入库的二进制夹具**：`tests/fixtures/report/adversarial-report.zip` 是**入库的产物**，
   生成器与期望表改了，但 zip 本身仍声明 `hrlog/log.db` 成员 → `outcome mismatches: ["hrlog/log.db:
   actual=member-error want=<missing-expectation>"]`。已重新生成 zip，并把"声明条数写死 8"改成
   **与期望表对齐**（写死的那个 8 正是被抓出来的东西）。
2. **`archive_service::create_temp_dir()` 的并行竞态（真实缺陷，非测试问题）**：
   它只用 `pid + 纳秒` 命名临时解压目录，**缺原子序号**；Windows 计时器粗粒度下两个并行
   `load_archive` 会拿到**同一个目录**，于是"没有 report.json 的 zip 应当报错"的测试会看到
   并发测试写进去的 `report.json`，偶发失败（单独跑必过，全量跑 ~1/3 概率红）。
   同进程内的真实影响：用户**近乎同时打开两个归档**时可能互相串目录。测试侧的 `TempDir` 早已用
   原子序号修过同一问题（注释里写着同一诊断），**修复当初只加在测试侧**——本轮把同一修复补到生产侧。

> 这条附记本身就是对 §一「高内聚自动化」那格的注解：**门禁不是文档，是探测器**——它一接入就
> 找到了两个靠读代码很难发现的问题（一个是产物与源码不同步，一个是只在竞态下现形的缺陷）。

### 附二 · 第三个问题：全局缓存被测试互相踩（已结案）

门禁接入后快子集仍偶发红（**~4%**，17 绿 / 1 红），但默认并发下 12 次连续运行**抓不到用例名**。
改用 `--test-threads=32` **放大并发**后第 8 轮稳定复现，拿到 4 个失败：

```
test application::archive_service::tests::test_load_archive_from_directory_caches_manifest ... FAILED
test application::archive_service::tests::test_load_archive_from_zip_caches_manifest ... FAILED
test application::manifest_service::tests::test_get_manifest_returns_cached_on_second_call ... FAILED
test application::manifest_service::tests::test_peek_report_populates_cache ... FAILED
test result: FAILED. 255 passed; 4 failed
```

**根因**：4 个失败全是 `cached.is_some()` 为假——它们刚写进 `MANIFEST_CACHE` 的条目被别人抹了。
元凶是 `manifest_service.rs` 的 `test_manifest_cache_cleared_on_full_test`：它执行
`MANIFEST_CACHE` **当时**的 `.lock().unwrap().clear()`（现已随 §三 #6 的取锁约定改造），而 `MANIFEST_CACHE` 是**进程级全局**。该 clear **本身多余**——
每个测试用自己的 `TempDir` → 独立 canonical key，缓存里有没有别的键都不影响读取。

**处置**：删掉那次 `clear()`（测试改名 `test_get_manifest_ignores_unrelated_cache_entries` 并写明为何不能清）。
**验证**：同一 `--test-threads=32` 下 **20/20 全绿**，且每轮都打印 `259 passed`（修复前同命令第 8 轮红）。

> **两个教训**：① 全局可变状态 + 并行测试 = 偶发红；**"偶发"不是"玄学"，是并发没被放大到能稳定复现**。
> ② 报"跑了 N 轮全绿"之前先确认那一轮**真跑了用例**——我一度把 `running 0 tests`（因为多写了一个 `--`）
> 的 20 轮"全绿"当成证据，见 §四 方法说明。

---

## 三、建议（按性价比排序）

| 序 | 动作 | 成本 | 收益 |
|---|---|---|---|
| 1 | ~~让主程序测试套**被触发**：`check:ddd` 分层纳入（快子集进门禁、全量进 CI）；CI 加 Rust job、修掉/删掉坏的 `unit` 与 `e2e` job~~ | 低（决策成本 > 编码成本） | ✅ **已处置（2026-09-18）**：见 §二 的处置表与 `CLAUDE.md` 的覆盖面段 |
| 2 | ~~算子元数据与 `renderers.json` 建立单向真相 + 门禁~~ | 低 | ✅ **已处置（2026-09-18）**：① `hotech-operator-sdk` 的 `render_type()` 降为 **trait 默认方法** `{ self.id() }`（5 个算子的实现逐字相同，等于两处真相），删掉 5 处实现；② 新增门禁 `operators/mod.rs::metadata_sync_tests::operator_metadata_matches_renderers_json`——每个算子的 `name`/`extensions` 必须与 `renderers.json` 对应行一致（单向：反向不要求，`folder-view`/`copy-view`/`sqlite-view`/`file-tree-view` 无算子）。**已用"故意漂移"验证它会红**（把 `RegOperator::name` 改成 `注册表（故意漂移）` → `算子 reg-view 的 name 与 renderers.json 的 label 不一致` FAILED；改回即绿）。顺带修掉一个源文件卫生问题：`evtx_operator.rs` 含**原始 NUL 字节**（测试夹具模拟 EVTX 魔数 `ElfFile\0`），使该文件被各类工具判定为二进制、无法编辑——已改写为 Rust 转义 `\0`，**运行期字节完全相同**，源码回到纯 UTF-8 |
| 3 | ~~把 `hrlog_store.rs` 的 12 个纯域函数迁到 `domain/hrlog.rs`~~ | 中 | ⛔ **随 hrlog 功能整条下线消失**（2026-09-18）：3655 行文件、12 个纯域函数、其对拍探针一并删除。⇒ **本项无需再做**；但"域逻辑住在 application 层"的**类别**问题仍在（`evtx_analysis.rs` 2083 / `sqlite_store.rs` 1023 / `text_store.rs` 842 行） |
| 4 | ~~收窄 `VirtualTableApi`（把 `scrollTop`/`viewportHeight`/选中态等改由内部持有或分组为子对象）~~ | 中高 | ✅ **已处置（2026-09-18）**：采用「改由内部持有」而非「分组子对象」——`<VirtualTable>` 改为接收 `columns`/`loadPage`/`pageSize`/`rowHeight`/`reloadDeps`/`initialState` 并在**内部**调用 hook；6 个调用方的 `const api = useVirtualTable(…)` 与其透传全部删除，`VirtualTableApi` 退为组件内部面。唯一新增公开面是 `onGlobalFilterChange?: (v: string) => void`（供 sqlite-view 的命中高亮）。验证：`tsc` 0 error、`bun check:ddd` 全绿 |
| 5 | ~~清掉 `.db` 的第二条路（`sqlite_store.rs` 的遗留命令）或明确它由谁拥有~~ | 高 | ✅ **已处置（2026-09-18）**，但**原诊断已不成立**：hrlog 下线后，5 个算子只认 `csv/json/text/reg/evtx`，**没有任何算子认领 `db/sqlite/sqlite3`**，`operator_manager` 的 `.db` 分支里 `find_by_extension` **必然 None**——即**扩展名冲突已消失**。复查还发现 `.db` 在本仓其实有**三种语义**（通用多表库 / EVTX 分析库 / EVTX 消息库），靠**入口**区分。因此采纳「明确归属 + 门禁」而非「写 `SqliteOperator`」：① `CONTEXT.md` 加 `.db` 三种语义术语行；② `docs/constraints.md` 增「路由不变量 R1」；③ `.db` 分支的错误信息从笼统的「不支持的文件类型」改为「需要 `module="evtx-analysis"`；通用 SQLite 请走 sqlite-view」（并把 `find_by_extension` 换成显式 `None`，不再掩盖原因）；④ 两条门禁：`no_operator_claims_sqlite_extensions` + `sqlite_extensions_are_not_resolvable_by_extension_only`，**已用「给 RegOperator 临时加 `db`」验证会红**。**为什么不做 B（统一走算子）**：Operator trait 的模型是「一个文件 → 一个数据集」，而 sqlite-view 是「一个文件 → N 张表」、消息库更是「一个查表参数、根本不渲染」——统一要动 SDK 契约且仍表达不了后两者。 |
| 6 | ~~24 处 `lock().unwrap()` 改为 `expect("不变量：…")` 或 poison 恢复策略~~ | 低 | ✅ **已处置（2026-09-18）**：全仓 `.lock().unwrap()` **归零**（实测 **30 处**，非 24——先前口径漏扫）。做法是「**按状态性质分两类**」：新增 `apps/gui/src-tauri/src/application/lock.rs` 两个辅助函数——**纯缓存**用 `lock_recover`（中毒则 `into_inner()` 恢复：缓存内容可重算，**不该因无关的 panic 让用户拿不到数据**；与 `MANIFEST_CACHE` 既有的 `if let Ok(..)` 口径一致），**应用状态**用 `lock_expect(m, "不变量：…")`（`SessionStore` 6 处 + `OperatorManager.sessions` 9 处：中毒意味着状态可能半更新，**宁可在调用点显式失败**）。测试点位 12 处同法。验证：`bun check:ddd` 全绿、`cargo check --all-targets` **无新增 warning** |
| 7 | ~~**【本轮新发现】`domain/parsers/` 整块是死代码**~~ | 低 | ✅ **已处置（2026-09-18）**，但**范围比原来记的小**：复查发现 `domain/parsers/json.rs::flatten_json` **有生产引用**（`operators/json_operator.rs:12`），死的**只有 `csv.rs`**。已删 `domain/parsers/csv.rs` + `mod.rs` 的 `pub mod csv;`，另清 2 处未用 import（`evtx_analysis.rs` 的 `iter_events`、`lib.rs` 的 `EvtxQueryResult`）与 1 处 unreachable pattern（`reg_operator.rs:192` 的 `_` 臂——删掉更好：将来 `TreeAction` 加变体会变成编译错误而非静默兜底）。验证：`bun check:ddd` 全绿，主程序用例 259 → **252**（csv.rs 自带 7 个测试随之删除），相关 warning 归零 |
| 8 | **【清掉 #7 后浮现】一层「只有自己的测试在用」的生产代码** | 中 | ✅ **安全子集已处置（2026-09-18）**，共 7 项：删除 `application/file_reader.rs` **整份**（`ReadError` + `read_file` + 其 4 个测试，137 行；功能早被 `operators/mod.rs::resolve_within_root` 取代）、`text_decoder.rs` 的 `ENCODING_LABELS`、`parity_probe_reg.rs` 的 `sanitize`、`operator_manager.rs` 的 `SessionInfo.total_records`（字段从未被读）、以及 `evtx_analysis.rs` 的**旧 EVTX 分析查询 API** 整块（`TableInfo`/`QueryResult`/`validate_table_name`/`get_evtx_analysis_tables`/`query_evtx_analysis` + 其 6 个测试，共 **336 行**），连带清掉 ts-rs 导出清单一行、`lib/generated/TableInfo.ts` 与孤儿 `EvtxQueryResult.ts`、前端 `pipelines/evtx-analysis.ts` 的 re-export。**结果：dead_code warning 从 11 条降到 1 条；主程序用例 313 → 296。** |
| 9 | **【#8 的遗留】`SearchProgressEvent` 是一条从未接通的 IPC 通道** | 待定 | 它仍是唯一剩下的 dead_code warning（`never constructed`）。**证据：全仓没有任何 `emit(「search-progress」, …)`**（只 emit `parse-progress` 与 `operator-progress`），而前端 `pipelines/text.ts:149` 有 `listen<SearchProgressEvent>(「search-progress」, …)`——**后端从不发包、前端在空等**。所以先前判断「前端在用，故保留」不准确：前端只是**引用了一个永远不会到来的事件**。两条路：**(a) 删掉整条通道**（Rust 类型 + 导出清单行 + `lib/generated/SearchProgressEvent.ts` + 前端监听器）——符合「不预构」；**(b) 保留并补后端 emit**——如果文本搜索进度是既定功能。**需产品判断，故未动。** |

---

## 四、方法说明（含我自己的两次失误）

本审阅对每条理念都要求"能点开核对的证据"，过程中**我犯了两次同类错误，一并记录**：

1. **"零调用者"**：先用 `Select-String -Path 'apps/gui/src/**/*.ts'` 得出结论——PowerShell 的 `**` **不做递归**。
   改用真递归 grep 复核后才成立（结论侥幸正确，方法错误）。
2. **一次"空跑即绿"**：用 `cargo test -- --skip evtx -- --test-threads=32` 跑了 20 轮"全绿"——但
   **第二个 `--` 让 libtest 把 `--test-threads=32` 当成过滤字符串**，实际是 `running 0 tests`、
   `313 filtered out`。**与开头那个"刮空门禁"同族**：门禁跑的东西与你以为跑的东西不一致——
   只不过一个假红、一个假绿。
   → 教训：报"跑了 N 轮全绿"之前，先确认那一轮**真跑了用例**（看 `running N tests` 或 passed 数）。
3. **"invoke 只在 pipelines/"**：检索模式只覆盖 `invoke(` 与 `from "@tauri-apps/…"`，**漏了动态
   `import("@tauri-apps/api/core")` 与 `typeof import(...)`**，于是漏判 `routes/data.tsx` 与
   `components/TauriOverlay.tsx`。此错误已写入 `CLAUDE.md`/`CONTEXT.md`/`docs/constraints.md`/
   `docs/architecture-review-2026-09-18.md` 四份文档，**同日全部改正**（`docs/constraints.md` C4 现给出
   按 `@tauri-apps` 全形态检索的完整清单）。

**教训（对"注释即设计"的注解）**：两次都是**检索面决定结论面**——与 `renderers/index.tsx` 那句
"check.rs 已直接解析 JSON"、`operators/mod.rs` 那句"operators 定义在各自插件目录"是同一种失败：
**断言的是意图，不是事实**。本仓注释质量很高，因此这种失败尤其危险——读者会信。
