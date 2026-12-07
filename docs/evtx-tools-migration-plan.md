# EVTX 解析管线迁移计划 — evtx 0.11.2 自研快照 → E:\Code\evet\evtx-tools

> **生成日期：2026-10-02**。~~调研 + 计划文档，**未实施**~~ →
> **✅ 2026-10-02 当日已执行完毕(Phase 0–3 + 5;Phase 4 新能力 UI 未做)**。执行结果摘要：
> - 上游:`ef3d61af`(R42 编排下沉 core::pipeline,**parity 45375/45375 diff=0**)→
>   `9f204b46`(R43 消息库可选化/降级模式);264 测试绿。
> - GUI:vendor 基准 `9f204b46`(rusqlite 升 0.37,252+3 测试绿);`parse_evtx_to_db` 重写为
>   计数遍 + v9 中文校验 + `pipeline::run`;删除直依 evtx/evtx-msg/pelite/binrw;
>   前端适配(时间格式本地化、timestamp→event_time 排序映射、进度超时收到进度即解除)。
> - 验证:src-tauri 全量 300 绿;前端 lint+vitest 439 绿;GUI 对拍基线刷新 PASS
>   (tools/parity/probe.md 迁移节);同夹具性能 106.17s → 0.22s(release,见 §2.2 注)。
> - 未做:~~Phase 4(stat 表/场景表 UI、--with-xml 开关)~~ →
>   **Phase 4 已补齐(2026-10-02 同日)**:T4.1 统计视图(EventToolbar 切换 + StatsPanel,
>   消费 7 张 stat_* 表)、T4.2 场景表视图(动态列浏览,标识符白名单防注入)、
>   T4.3 --with-xml 选择器开关;新增命令 operator_event_stats / operator_scenario_tables /
>   operator_scenario_data + 6 个 TS 类型 + 测试(后端 +7、前端 +5),check:ddd 全绿。
>   T4.4 hotech_evtx 迁移评估:结论=**不迁移**,理由见下节。
> 配套现状文档：`docs/evtx-parsing-display.md`（EVTX 链路当前事实，本文的"现状"部分以它为准）。
> 上游项目：`E:\Code\evet\evtx-tools`（同作者 jj monorepo，R1–R41 修复纪律，264 测试绿，
> 对拍 parity 45166/45166 = 100%）。

---

## 1. 目标与动机

把 GUI 的 EVTX 解析管线从「evtx crate 0.11.2 + 缩水快照 `crates/evtx-tools-core`（536 行）」
替换为上游完整项目 `evtx-tools`（core 11,631 行），解析产物仍落 SQLite，显示层经既有
算子会话/分页查询链路消费。

**动机 = 一次性消除当前链路的四个已知短板**（均见 `docs/evtx-parsing-display.md` §7）：

| 短板 | 现状 | 上游能力 |
|---|---|---|
| 消息回填是桩 | `warmup`/`load_param_refs` no-op；样本库 v4 根本没有 `messages` 表，`resolve()` 恒 None（**消息能力实际为零**） | v9 单文件消息库 + VariantKey 择优 + `%1 %2` 两遍代入 + VMAP/BMAP/%%N + 双语回退，**对拍 100%** |
| `raw_xml` 恒 None → 详情「原始 JSON」Tab 恒空 | parser.rs:161 硬编码 | `--with-xml` 输出真 XML 存 `raw_xml` 列 |
| 规则只是元数据 | `rules_paths` 仅写进 report，**解析时不路由** | `SceneRouter` 真路由 → 8 个内置 profile 场景表 |
| 无统计 | 前端仅有分页列表 | 7 张 `stat_*` 表（含时间跳变检测用的 min/max_sequence_number） |

附帶收益：多线程并行管线（Security.evtx 实测 58.9s/12 核，R39/R40 已 −36%）、全局
`sequence_number`（跨文件时间线连续性）、`user_name`/SID 分离修复机会、2000 行批量插入。

---

## 2. 调研结论（两仓对照）

### 2.1 关键事实

1. **GUI 的 `crates/evtx-tools-core` 本身就是上游的旧快照**——同名包（`evtx-tools-core` 0.1.0），
   上游同源。因此"引入上游"不是新增依赖，而是**把快照原地升级**，天然规避 Cargo 同名包冲突。
2. **爆炸半径小**：全仓只有 `apps/gui/src-tauri` 消费 `evtx-tools-core`（Cargo.toml:23）；
   src-tauri 源码**不直接 `use evtx::`**（evtx_analysis.rs 的 5 个 import 全是 `evtx_tools_core::*`）。
   `hotech_evtx`/`hotech_log_summary`/`render-verify` 各自独立用 evtx 0.11.2，不受影响。
3. **依赖三角**：
   - evtx：上游 core 用 **0.12.2**（官方 crates.io，非 fork），GUI 其余 crate 用 0.11.2。
     0.11/0.12 语义化不兼容 → Cargo 允许**双版本并存**，无需强制升级 `hotech_evtx`。
   - rusqlite：上游 core **0.32 bundled** vs GUI **0.37 bundled**。不升级则双份静态 SQLite
     （二进制膨胀 + `Connection` 类型互斥）；GUI 快照已是 0.37 → **集成时把上游代码升到 0.37**。
   - 消息库：上游 `MessageDb::open` **硬校验 `schema_version == 9`**（resolver.rs:111-114），
     由 Go 工具 [msgdb-dump](https://github.com/kitsch-9527/msgdb-dump) 在目标 Windows 机生成
     （~300MB）。**GUI 仓库现有样本库是 v4，不兼容**。
4. **上游结构缺口**：完整渲染编排（`process_parallel_batch`，cmd_parse.rs L568-956 约 950 行，
   含 miss 回退链）**在 CLI 不在 core**；core **零进度回调、零取消机制**，错误全是 `Result<T, String>`。
5. **输出 schema 高度兼容**：上游 events 主表 = GUI 现有 24 列 **+ `sequence_number`**（25 列），
   列名几乎 1:1（`event_time`/`provider_name`/…/`raw_xml`/`file_name`）→ GUI 查询层
   （query_events/build_where_clause/EventDetail）**大部分原样保留**。
   ⚠️ 差异：无主键、索引在 `finalize()` 后建、`create_events_table` 先 DROP（快照语义）、
   `journal_mode=OFF`、`event_time` 是**本地时间**字符串（`convert_timestamp_local`）非 UTC。
6. **上游成熟度高**：0 处 TODO/unimplemented，R1–R41 每条修复带回归测试，jj monorepo 提交
   纪律极强；但 version 0.1.0、无 semver/CHANGELOG/API 稳定性承诺。

### 2.2 能力差距一览（上游 → GUI 得到什么）

| 模块 | 上游 | GUI 集成动作 |
|---|---|---|
| `parser.rs`（1095 行） | `open_evtx(num_threads)`、`iter_events(_with_xml)`、`extract_batch_parallel`(rayon)、`scan_evtx_channels`、`detect_evtx_build` | 直接复用；GUI 现有两个 pass 换成上游原语 |
| `substitute.rs`（1964 行） | FormatMessageW 两遍代入、`!S!`、枚举/VMAP/BMAP/LUID 全层 | 随 core 白得 |
| `resolver.rs`+`variant_resolver.rs`（1952 行） | v9 库、cohort 批量预热、Fallback Ladder、N/A parity | **替换 GUI 的 58 行桩** |
| `stats.rs`（855 行） | 内存聚合 + merge（多线程）+ 7 张 stat 表 | Phase 4 UI 消费 |
| `routing.rs`（945 行） | Rule/RuleFilter（event_ids/channels/levels/provider_like/message_like/正则/columns） | `list_rules` 换用上游 `rule_from_yaml` 解析 |
| `storage/sqlite.rs`（793 行） | EventsDb（25 列 + 6 索引 + 场景表） | 替换 GUI 的 113 行 storage.rs |
| `cmd_parse.rs` 编排（950 行） | 单遍 + 逐批惰性 warmup + 两阶段渲染 + miss 回退链 | **下沉进 core（Phase 1），GUI 与 CLI 共用** |

---

## 3. 集成策略（选型）

| 方案 | 描述 | 判定 |
|---|---|---|
| A. CLI 外包 | GUI `std::process::Command` 调 evtx-tools.exe，解析 stderr 拿进度 | ❌ 进度/错误/取消全靠文本协议；打包多一个 exe；违背 C7 IO 隔离的精神 |
| B. GUI 自写编排 | GUI 直接用 core 积木，在 `evtx_analysis.rs` 复刻 `process_parallel_batch` | ❌ 复刻 ~950 行渲染语义，必然与上游漂移，parity 双份维护 |
| **C. 编排下沉 core + vendor 替换（推荐）** | ① 上游：把 `process_parallel_batch` 语义下沉为 `core::pipeline`（带 progress_cb + cancel 钩子），CLI 改调它，parity 重证 100%；② GUI：vendor 上游 core 原地替换 `crates/evtx-tools-core` | ✅ 单一事实源；GUI 拿到与 CLI 完全同级的渲染质量；上游对拍台继续有效 |

**vendor 方式**：把上游 `evtx-tools-core/src`（含 pipeline）拷入 GUI `crates/evtx-tools-core`
（保包名，Cargo.toml 记录上游 revision），**不用跨仓 path 依赖**（否则 GUI 脱离 `E:\Code\evet`
无法构建）。上游仍在 `E:\Code\evet` 独立演进，GUI 侧记录同步基准；下沉 core 的改动应回流上游
（同作者，直接推上游）。

---

## 4. 分阶段实施计划

> 每阶段独立可验证、可回滚；估时按"专注 Agent 日"粗估。门禁基线：`bun check:ddd`
> （本地 `cargo test -- --skip evtx`，CI 全量）+ evtx-tools 的 264 测试 + parity 闭环。

### Phase 0 — 基线与前置（0.5 天）

- [ ] T0.1 锁定上游 revision：记录 `E:\Code\evet` 当前 jj commit（如 `4922f33` 之后的工作树态）
      到本文件与 vendor 时的 `crates/evtx-tools-core/VENDORED.md`。
- [ ] T0.2 基线性能：用现 GUI 管线解析 `crates/hotech-evtx/data/test-dataset` 与一份真实
      Security.evtx，记录耗时/产物大小（进 Phase 5 对比表）。
- [ ] T0.3 消息库前置：确认能在一台目标 Windows 机用 msgdb-dump 生成 **v9** 库
      （`msgdb-dump dump --out-dir ./msg_dbs/ --lang 1033,2052`）；GUI 仓库的 v4 样本
      （`crates/hotech-evtx/hotech-msg-*.db`）标记为"仅旧桩历史夹具"。
- [ ] T0.4 开分支 `refactor/evtx-tools-migration`。

### Phase 1 — 上游：编排下沉 core（1–2 天，在 E:\Code\evet\evtx-tools）

- [ ] T1.1 新增 `evtx-tools-core/src/pipeline.rs`：把 cmd_parse.rs 的
      `extract_and_prepare_batch` + `process_parallel_batch` 语义迁入，签名带
      `progress_cb: &mut dyn FnMut(usize /*processed*/, Option<usize> /*total_estimated*/)`
      与 `cancel: &AtomicBool`；批间检查取消。total 分母：上游无总事件数原语 → 提供
      `count_events_cheap(path)`（廉价抽取遍）或 chunk 数粗估，**GUI 保持现有
      `parse-progress {current, total, percent}` 语义不变**。
- [ ] T1.2 CLI `cmd_parse.rs` 改调 `core::pipeline`（删私有编排，`EVTX_TRACE_PHASES` 保留）。
- [ ] T1.3 验证：264 测试绿；**parity 重跑必须 45166/45166 = 100%**（这是"GUI 渲染质量 ≡ CLI"
      的唯一证据）；`--with-xml` 与取消语义加测试。
- [ ] T1.4 上游提交（jj），GUI 侧同步 VENDORED 基准。

### Phase 2 — GUI：库替换与管线改造（2–3 天）

- [ ] T2.1 **vendor**：上游 core（含 pipeline）→ `crates/evtx-tools-core`（删旧 parser/resolver/
      storage/lib，写 VENDORED.md：来源 revision、差异清单）。
- [ ] T2.2 **rusqlite 0.32 → 0.37**（vendored 副本内，API 差异集中在 PRAGMA/backup 等边缘，
      内联 SQL 插入不受影响）；evtx 升 0.12.2；跑上游 264 测试确认绿。
- [ ] T2.3 **重写 `parse_evtx_to_db`**（evtx_analysis.rs）：
      `count_events_cheap`（第一遍，进度分母 + 可选 VariantKey 预收）→ `pipeline::run`（第二遍，
      progress_cb 转 `parse-progress` emit + parse_debug.log + cancel 检查）→
      `write_evtx_report`/`write_analysis_json` 保留（AnalysisMeta 增 `pipeline_revision`/
      `msgdb_schema_version` 字段，ts-rs 同步）。
- [ ] T2.4 **删除死代码**：GUI 旧 `resolver.rs` 桩（58 行）、旧 `storage.rs`；src-tauri 的
      `evtx = "0.11.2"` 直依赖（T2.3 后验证零引用再删）与 `evtx-msg = "1.0.1"`（本就零引用）。
- [ ] T2.5 **消息库对接**：`MessageDb::open` 的 v9 硬校验错误转成中文用户引导
      （"请用 msgdb-dump 重新生成 v9 消息库"）；`EvtxRuleSelector` 的文件过滤文案更新。
- [ ] T2.6 **对拍探针更新**：`parity_probe_evtx.rs` 改为 dump 新管线产物，与 CLI 生成的参考 DB
      做行级 SQL diff（`tools/parity/compare.mjs` + allowlist）；时间列口径（本地时间）在
      allowlist 里显式声明。
- [ ] T2.7 验证：`cargo test`（先 `--skip evtx` 本地、CI 全量）+ 对拍 diff=0。

### Phase 3 — 显示层适配（1–2 天）

- [ ] T3.1 排序：`ALLOWED_SORT_COLUMNS` 增 `sequence_number`；默认排序维持 `event_record_id DESC`
      （语义等价，单文件场景）；**顺手修 §7.1 已知 bug**——时间列 `sort_field` 前端映射回
      `event_time`（EventTable.tsx:100）。
- [ ] T3.2 时间口径：上游 `event_time` 为本地时间字符串——核对格式与 FilterSidebar 的 ISO 预设
      /SQL 字符串比较是否一致（`convert_timestamp_local` 输出格式对齐或在 GUI 侧归一）。
- [ ] T3.3 详情面板：「原始 JSON」Tab 恢复意义（raw_xml 有值）；`user_name` 实为 SID 的
      §7.6 问题验证上游是否已正确分离，未分离则记 issue。
- [ ] T3.4 `list_rules` 切上游 `rule_from_yaml`：`RuleInfo` 增 `columns`/`levels`/`provider_like`/
      `message_like`（ts-rs 同步 + selector 展示可选做）；规则真正参与解析（场景表落库）。
- [ ] T3.5 错误态与进度实测：30s 超时守护在新管线下的表现（大文件分母到位后超时误报应消失，
      §7.10 的"不重置"怪点复验）。
- [ ] T3.6 验证：evtx-view 全部 vitest 用例绿 + 手工冒烟（selector → 解析进度 → grid → 详情）。

### Phase 4 — 新能力展示（可选，1–2 天，可与 Phase 3 并行裁剪）

- [ ] T4.1 统计 Tab：消费 7 张 `stat_*` 表（EventID 分布/严重级/每小时/通道/机器 + 时间跳变表），
      建议作为 EventToolbar 侧新 Tab 或 FilterSidebar 顶部摘要卡。
- [ ] T4.2 场景表视图：内置 profile 命中事件（security_events 等）作为虚拟列/快捷过滤入口。
- [ ] T4.3 `--with-xml` 选项化：selector 加开关（默认关，解析成本翻倍）。
- [ ] T4.4（远期）`hotech_evtx` 摘要旁路是否迁上游 stats：单独评估，不阻塞本期。

### Phase 5 — 收尾（0.5 天）

- [ ] T5.1 文档：`docs/evtx-parsing-display.md` 全面订正（桩/§7 各条按实际消失或保留改写）、
      `CLAUDE.md` 技术栈表（evtx 0.12 + evtx-tools-core 描述）、`CONTEXT.md` 术语（v9 消息库/
      VariantKey/sequence_number）。
- [ ] T5.2 全量门禁：`bun check:ddd` + CI 全量 `cargo test` + parity diff=0 + 上游 264 测试。
- [ ] T5.3 性能对比表落档（Phase 0 基线 vs 新管线）。

---

## 5. 风险与对策

| # | 风险 | 对策 |
|---|---|---|
| R1 | **v9 消息库分发**：~300MB/机，须现场 msgdb-dump 生成 | Phase 2.5 中文引导 + 决策点 D4（无库降级模式）；长期可在 GUI 内置下载/生成指引 |
| R2 | **上游演进无 semver**：vendor 后漂移 | VENDORED.md 记 revision；下沉编排后 GUI 依赖面收敛为 `pipeline::run` 单一入口，同步成本小 |
| R3 | **rusqlite 0.32→0.37** 升级回归 | 上游 264 测试 + GUI 门禁双保险；插入路径是内联 SQL，API 面窄 |
| R4 | **journal_mode=OFF 崩溃安全** | 分析目录本就是快照语义（DROP+CREATE），损坏即重解析；GUI 不做"边解析边查"（查询在 finalize 后） |
| R5 | **event_time 本地时间**：时间过滤/对拍口径变化 | T3.2 显式核对；parity allowlist 声明 |
| R6 | **evtx 0.11/0.12 双版本共存**：编译时间与体积 | 短期接受（`hotech_evtx` 不受影响）；远期 T4.4 一并评估 |
| R7 | **进度语义回归**：无 total 分母导致百分比失真 | T1.1 的 `count_events_cheap` 保住现有 `{current,total,percent}` 契约；前端零改动 |
| R8 | **parity 破坏**：下沉过程引入渲染差异 | T1.3 硬门禁 45166=100%；GUI 侧 T2.6 再验一次 |

## 6. 回滚

- Phase 1 只动上游仓，GUI 不受影响；Phase 2 起在独立分支，vendor 替换是单 commit，
  revert 即回 0.11.2 快照（产物 DB 由 `<stem>.evtx-analysis` 目录隔离，新旧库文件名可共存对比）。
- 数据无迁移负担：分析库本来就是按次重生成的一次性产物。

## 7. 待拍板决策点

| # | 决策 | 推荐 |
|---|---|---|
| D1 | 集成策略 | **C：编排下沉 core + vendor 替换**（§3） |
| D2 | 允许为集成修改上游仓 E:\Code\evet\evtx-tools | **是**（同作者；改动回流上游） |
| D3 | `--with-xml` 默认值 | **默认关**，selector 提供开关（成本翻倍换 raw_xml Tab） |
| D4 | 无 v9 消息库时的行为 | **硬错误 + 中文引导**起步；"无库降级模式"（跳过渲染写 fallback 文案）列为上游可选增强 |
| D5 | evtx 双版本 | **暂共存**，`hotech_evtx` 迁移另立议题 |
| D6 | Phase 4 范围 | 先做 T4.1 统计 Tab，其余按需裁剪 |

---

## 附：本计划引用的锚点速查

- GUI 现状：`docs/evtx-parsing-display.md` §2（代码地图）、§3.3（两遍解析）、§7（已知问题）
- 上游 core：`E:\Code\evet\evtx-tools\evtx-tools-core\src\lib.rs:57`（ParsedEvent 27 字段）、
  `resolver.rs:111-114`（v9 硬校验）、`storage/sqlite.rs:9-37`（25 列）、`stats.rs:218`（7 表）
- 上游编排：`evtx-tools-cli\src\cmd_parse.rs:568-956`（process_parallel_batch，待下沉）
- 上游验证：`E:\Code\evet\evtx-parity-test`（45166/45166=100%，2026-09-30 终态）
- GUI 消费点：`apps/gui/src-tauri/src/application/evtx_analysis.rs:1-5`（仅经 evtx_tools_core）
- GUI 依赖：`apps/gui/src-tauri/Cargo.toml:23,26,48`（core path 依赖 / evtx 0.11.2 / evtx-msg 死依赖）

---

## 附:T4.4 评估——hotech_evtx 摘要旁路是否迁移到上游 stats(2026-10-02)

**结论:不迁移,维持双轨。** 理由:

1. **职责不同**:hotech_evtx 是「采集包 forensic 摘要」——目录级 Top-N、语义异常规则
   (Kernel-Power 41 / EventLog 6008 / 时间跳变等标签)、250k 截断,消费者是
   hotech_log_summary + `summarize_logs` CLI(供 Flutter 宿主);上游 stats 是「单文件
   分析聚合表」,消费者现在是 GUI 统计视图。输出形态与调用方都不同,合并是伪抽象。
2. **能力重叠已被覆盖**:GUI 侧的时间跳变检测由 stat_event_id_hourly 的
   min/max_sequence_number 承担(上游原生),不再依赖 hotech_evtx 的 W32Time 规则;
   语义异常标签若要在 GUI 呈现,正确做法是 GUI 侧薄层(读 events 表匹配 EventID 清单),
   而不是把 0.11.2 库塞进渲染链路。
3. **代价/收益**:迁移需 hotech_log_summary + CLI + Flutter 宿主契约全链回归,收益仅是
   消除双 evtx 版本(0.11.2 现只被 hotech_evtx / hotech_log_summary / render-verify 编译,
   共存无冲突)。不值得。
4. **重估触发条件**:Flutter 宿主摘要功能并入 GUI,或 hotech_evtx 需要消息渲染能力时。
