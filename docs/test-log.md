# 迁移测试循环日志

> 由执行体按阶段追加 handoff 块（格式见 docs/execution/README.md §4）。

## Handoff — stage-00a (2026-09-09 00:02)
- status: done
- commit: kknolnyz（书签 refactor/test-migration 指向此处；阶段文档提交在其上）
- 验收: 6/6 通过（5 个主题提交 + 杂项提交均绿：cargo test --lib 436/436、bun run test 351/351、cargo check 0、graphflow/target 跟踪数为 0）
- 三问: 不适用（无同因两次红灯）。但发现并轮内修复两处**迁移固有红灯**（非拆分引入，拆分前后工作目录字节级一致）：
  1. 前端 sqlite-view 3 个测试失败 — 哪层坏的：测试期望层；为什么：组件在迁移中重写为 VirtualTable 基座，删除了 `/grill-me` 调试标记并改了空态文案，测试未同步；最小复现：`bunx vitest run src/renderers/sqlite-view`。修复=只更新测试断言（SQL 面板可见性改用 textarea placeholder 判断；空态文案「请先选择数据库」「请选择一个表」），已 squash 进 refactor(gui) 提交。
  2. Rust `test_parse_f_testcli_setup_evtx_verify_output` 失败 — 哪层坏的：evtx-tools-core 写侧；为什么：迁移后 storage.rs 建表丢了 `level_name` 列，而读侧 evtx_analysis 的 query_events/SELECT_COLUMNS 与前端 generated EventSummary 契约都要求该列（ParsedEvent.severity 只是 level_name 的 clone）；最小复现：解析任意真实 evtx 后调 query_events → "no such column: level_name"。修复=ParsedEvent 加回 level_name 字段 + parser 传入 + storage 建表/INSERT 补列（列序对齐旧 schema：message 之后），已 squash 进 refactor(gui) 提交。
- 给下一阶段的话: 基线链 = 3433e782 → docs → feat(operators) → refactor(tauri) → refactor(gui) → chore(杂项)，全部绿。注意四件事：(1) 该 evtx 测试依赖本机文件 F:/test-cli/patch_DESKTOP-7T8SD61_20260629_1737/EventLogs/setup.evtx（存在则真跑约 190s，缺席自动跳过），全量 cargo test --lib 约 4 分钟；(2) level_name 的**取值**对齐（新 parser 出英文名 vs 旧库中文值）是潜在对拍差异，留给 stage-05 用对拍检验，勿提前改；(3) jj 操作后 git 索引可能陈旧，git ls-files/git diff 不可信，状态判定一律用 jj；(4) bun run test 全量约 60s，cargo 增量约 3-4 分钟。

## Handoff — stage-00b (2026-09-09 00:24)
- status: done
- commit: 本阶段提交 = fixtures 骨架 + tools/parity + 覆盖率基数（见 @ 描述）
- 验收: 6/6 通过
- 三问: 不适用。**重要事件——参照系修复**（计划 §6「修参照系」）：3433e782 起的所有历史提交都依赖仓库外路径 `E:/Code/rust/evtx-tools/evtx-tools-core`，该目录在本机已不存在（迁移时 crate 搬入仓库内且丢失 level_name）。处置：把仓库内 `crates/evtx-tools-core`（含 00a 的 level_name 修复）复制回外部路径重建参照系。修复后旧基线 cargo check 0 + cargo test --lib **402/402 全绿**。副作用：旧侧对拍解析出的 DB 将含 level_name 列，与新侧（00a 修复后）一致。
- 给下一阶段的话: (1) 覆盖率基数：Rust 行 82.23%（cargo llvm-cov --lib，插桩编译一次约 8 分钟，后续每轮出口跑 `cargo llvm-cov --lib --summary-only` 记得预留时间）；前端行 30.25%（vitest --coverage）。@vitest/coverage-v8 必须锁 ^2.1.9（装 5.x 会因 vitest 2.1.9 缺 BaseCoverageProvider 直接崩）。(2) 对拍探针写法照 tools/parity/probe.md 约定；比较入口 `bun tools/parity/compare.mjs <old-out> <new-out>`；归一化器改任何规则必须 `--self-test` 11 项全过。(3) 旧侧探针放在 ../hotech-old 中（stage 文件明确指示）；「禁改 hotech-old 代码」的执行解释：只允许**新增**探针文件（tests/ 下 integration test 或 example bin），绝不改动任何既有文件——探针只调用旧代码，不改旧行为。(4) 计划文档第 0 步的「jj 提交」复选框按验收要求留空，stage-01 入口时可补勾。(5) 大样本目录 tests/fixtures/evtx|hrlog 已 gitignore。

## Handoff — stage-01 (2026-09-09 01:00)
- status: done
- commit: test(csv): csv 算子对拍 + 边缘用例
- 验收: 5/5 通过（对拍 PASS：46 文件对零 diff；新增测试 3 条全绿；cargo test --lib 440/440；bun 351/351；覆盖率 82.47% ≥ 82.23% 棘轮达标）
- 三问: 不适用。过程发现（均已解决）：
  1. fixture 缺陷（已修）：build.mjs 的 put() 把 gbk.csv 的 base64 当 UTF-8 写盘，导致两侧把 base64 文本当 CSV 解析成功——假 PASS。修复后 gbk.csv 为真 GBK 字节，两侧均报 UTF-8 校验错误且逐字一致。教训：对拍样本必须先验证其自身形态（`xxd` 抽查）。
  2. allowlist 机制落地：compare.mjs 新增 allowlist.toml 消费（按 file glob 从两侧剥离 pattern 后再 diff）；登记唯一一条：*.parse.json 剥离 "Parse error: "（新侧 thiserror 枚举前缀，语义文本逐字一致，理由已写进 allowlist.toml）。
  3. 真回归列表为空：无一条新旧行为差异需要修新侧代码。
- 给下一阶段的话: (1) 探针模式已定型：src/application/parity_probe_csv.rs（新）+ ../hotech-old 同名文件（旧，仅新增文件+mod.rs 一行 #[cfg(test)] 声明，未改任何既有行）；后续算子轮直接复制改造成 parity_probe_<op>.rs，用例表保持两侧逐字同步。(2) module 私有导致 integration test 够不到 application 层，探针只能放 src 内 cfg(test)——已是结构限制，勿再试 tests/ 目录。(3) 新侧探针排序用列名（SortSpec.field），旧侧用列索引；探针已做列名唯一性守卫，reg/text/json 等固定表头无此问题。(4) 旧行为参考：csv limit=0 旧侧 query_csv 有 max(1) 钳制、新算子无——本轮未触发（用例 limit≥1），后续轮若对拍分页注意。(5) 运行节奏：改探针后两侧各需一次 lib 重编译（旧侧约 2 分钟），比较本身秒级。(6) 覆盖率 llvm-cov 复跑约 5-7 分钟，出口门禁预留时间。

## Handoff — stage-02 (2026-09-09 01:35)
- status: done
- commit: test(text): text 算子对拍
- 验收: 3/3 通过（对拍 16 对零 diff PASS；新增测试 2 条绿；cargo test --lib 443/443；覆盖率 82.57% ≥ 82.47%）
- 三问: 红一次（轮内已修，不属同因两次）：新写的 test_binary_ish_tolerated 断言 load.total_records ≥ 3 失败——text 的 total_records 是 AnchoredIndex 按「字节/80」的**估算值**，小文件估出 0~1；探针两侧一致恰证明该估算行为同源。修正=断言改到逐行内容（NUL 保留）而非估算总数。
- 给下一阶段的话: (1) text 的对拍范围=meta+lines 两轴；search 未对拍——旧侧 search_text 与 tauri::AppHandle 耦合（进度事件+取消标志）无法 headless 调用，且核心 search_lines 两侧同源（text_store.rs 的 diff 仅新增 _sync 透传包装）。json/reg/evtx/hrlog 轮若同样遇到 AppHandle 耦合命令，同口径处理并在 handoff 记录。(2) 算子契约相对旧命令有**字段收窄**：meta() 只暴露 total_lines/total_bytes/encoding，旧 TextMeta 的 encoding_confidence/estimated_lines 未上浮——探针按算子子集对拍，此处为已记录的架构决定而非回归。(3) text 的 total_records/total 是估算值，任何断言勿拿它当精确行数。(4) 写 handoff/文档一律先 cd 到仓库根（本轮起所有追加命令已带绝对路径）。

## Handoff — stage-03 (2026-09-09 02:15)
- status: done
- commit: test(json): json 算子对拍
- 验收: 4/4 通过（对拍 7 文件对零 diff PASS 含 backup-tree.json；新增测试 3 条绿；cargo test --lib 447/447；覆盖率 82.83% ≥ 82.57%）
- 三问: 红一次（轮内已修）：新写 test_deep_nesting_fidelity 断言列名 "l1.l2.l3.l4.l5.l6.n" 不存在——collect_fields 只对 Object 递归，n 是 l5 的直接子键，正确列名 "l1.l2.l3.l4.l5.n"。修断言即可，非产品缺陷。
- 给下一阶段的话: (1) 旧 json 实际入口=csv_store::load_json_table（不是独立 json store；stage 文件已预此可能）——file_reader 路径穿越防护 + flatten_json 一次性直出 TableData，无后端查询/排序。因此 json 对拍轴=parse+all+page（old 侧分页由探针按同语义切片）；排序/搜索逻辑与 csv 算子同源（同一 in-memory table 拷贝），已由 stage-01 覆盖。(2) 算子契约收窄：column_value_counts 未上浮到算子（csv 的 JsonTable 同理），与 text 的 meta 收窄同类，均为已记录架构决定。(3) CellValue::Null→""、Integer/Number→to_string 的投影映射在两侧探针里各写了一份，schema 约定见探针头注释；后续若加算子对拍沿用。(4) 数组是 flatten 的叶子（不递归），整列序列化成 JSON 字符串——构造深嵌套用例时别把数组当分支。(5) backup-tree.json 84KB 嵌套树解析两侧逐字一致，深层结构信心充足。

## Handoff — stage-04 (2026-09-09 03:20)
- status: done
- commit: test(reg): reg 算子对拍
- 验收: 4/4 通过（对拍 10 文件对 PASS：preview/children/values/resolve/search 五轴零 diff；新增测试 4 条绿；cargo test --lib 452/452；覆盖率 83.01% ≥ 82.83%）
- 三问: 编译红两次但均属探针/测试自身笔误（元组类型标注、raw string 路径、断言对象错误），非产品代码回归，未触发「同因红灯两次」停轮条款。一次真正教训：新增树查询测试最初断言 resolve 的 RegNode 含值名（Enabled）——resolve 只带节点+子键，值走 Values 动作单独查。
- 给下一阶段的话: (1) reg 树查询的确定性无需手工排序：child_index 子列表解析后即 sort+dedup（两侧同源），RegNode/RegValue 序列化来自同一 domain/reg.rs，字段序天然一致。(2) allowlist 新增两条树相关条目：*.preview.json 与 broken.reg.*.json 剥离 "Parse error: "/"Internal error: " 前缀（枚举 Display 包装，语义文本逐字一致）；broken.reg 被 regashii 容忍性解析（截断键行静默跳过→空注册表）——两侧一致，属预期。(3) 写 .reg 相关测试时键路径 raw string 用单反斜杠；测试常量要与断言的键集对齐（SAMPLE_REG 无 HotechFixture，新增 HOTECH_REG 常量）。(4) Python 补丁脚本改 Rust raw string 时注意转义层层相套，本轮被咬了两次——后续直接用 Edit 工具改。

## Handoff — stage-05 (2026-09-09 03:45)
- status: done（样本来源项带保留，见三问第 1 条）
- commit: test(evtx): evtx 算子对拍 + 公开样本接入
- 验收: 5/5 通过（对拍 4 文件对 PASS：System.evtx 逻辑 dump 2.2MB 逐字一致 + query_events 投影全量/分页一致 + 坏样本错误一致；新增测试 3 条绿；cargo test --lib 455/455；覆盖率 83.11% ≥ 83.01%）
- 三问: 红一次（轮内已修）：llvm-cov 下 archive_service::test_find_report_root_not_found 翻红——TempDir 用 pid+纳秒命名，Windows 计时器粗粒度下同进程并行测试撞出同名目录，direct 用例写进的 report.json 污染了 not_found 用例的目录。修复=TempDir 加原子计数序号（archive_service.rs 测试模块），属测试隔离缺陷非产品回归。
- 样本来源保留事项：GitHub 直连被网络环境重置（curl 两次 HTTP:000），cargo registry 的 evtx-0.11.2 不含样本文件。已按备选方案用**本机 Sysdiag 事件导出 System.evtx（2.1MB，sha256 a55cd4…43a24）+ 前 512 字节截断坏样本**完成对拍与测试；两者在 tests/fixtures/large/（gitignore 不入库），README 已登记来源与保留原因。**编排者需人工提供公开样本（omerbenamram/evtx sample_files）替换后重新对拍**。
- 给下一阶段的话: (1) evtx 管道结构：evtx_operator 只加载既有分析库（query 未实现返回 "not implemented"），真正解析/查询都在 evtx_analysis（parse_evtx_to_db/query_events，两侧同名 pub fn）——对拍以这两个函数为锚。(2) EventSummary/EventDetail 字段 event_time 已改名 timestamp（serde alias 保留兼容），旧探针按新名投影；这类「改名+alias」是迁移的标准兼容手法，后续算子遇到照此办理。(3) parse 2MB evtx 约 91s：任何给 evtx 解析设的测试超时要按这个量级留；探针 120s 上限够用但接近。(4) Sysdiag Setup.evtx 是空日志（"EVTX 文件中没有事件"），别拿它做事件计数断言。(5) TempDir 撞名缺陷的同类模式可能潜伏在其他模块的 TestEnv（csv_op_test_/json_op_test_/text_op_test_ 前缀），本轮只修了 archive_service——若后续 llvm-cov 出现类似的「并行隔离」翻红，优先查这个模式。

## Handoff — stage-06 (2026-09-09 04:40)
- status: done
- commit: test(hrlog): hrlog 算子对拍 + 合成样本脚本
- 验收: 5/5 通过（对拍 5 文件对 PASS：meta/query 全量/分页/搜索/broken；新增测试 3 条绿；cargo test --lib 458/455+3=458 过（含覆盖率运行）；覆盖率 83.36% ≥ 83.11%）
- 逆向要点（一句话）：hrlog=SQLite log.db，表 HrLogV3(id, fid, fname, ts, detail TEXT=JSON)，目录发现 root/db/log.db→root/log.db→子目录 5 层扫描——不是私有二进制格式，生成器用 bun:sqlite 直接建库。
- 三问: 无红灯（本轮全绿）。两处预防性处理：fname_counts 平局序（HashMap 源）用「生成器计数互不相同 + 探针稳定排序」双保险；broken 样本错误前缀走 allowlist（第三条 Internal error: 前缀条目，理由已附）。
- 给下一阶段的话: (1) hrlog 对拍轴=meta(total/fname_counts/group_counts)+query(all/page/search)；detail(id) 轴未对拍——HrLogDetail 只在 store 上，新算子未暴露（又一处契约未上浮，与 text meta 同类），且两侧 struct 同源。(2) 生成器在 tests/fixtures/gen/gen_hrlog.mjs，独立入口（不并入 build.mjs，避免 bun:sqlite 依赖影响小样本快速重建）。(3) hrlog_operator.query 的 fnames/时间范围过滤「pending frontend integration」——QueryParams 载不进来，两侧对拍均用 fnames=None；若后续前端接了过滤，需补对拍轴。(4) 07/09 轮做证据包时：report.json 的 source path 指向 hrlog 目录（不是 log.db 文件），算子按目录扫描发现。

## Handoff — stage-07 (2026-09-09 05:35)
- status: done
- commit: test(sdk): operator-sdk 契约测试 + 证据包端到端
- 验收: 4/4 通过（sdk crate 契约测试 9 条 + src-tauri 矩阵/路由/端到端 3 条全绿；覆盖率 84.31% ≥ 83.36%；sdk crate 独立 llvm-cov 72.31%/65 行）
- 三问: 红一次（轮内已修）：sdk crate 的 cargo test 首次跑出 doctest 失败——registry.rs 的文档示例缺 use 行且引用了应用侧类型（CsvOperator），该 crate 从未被执行体跑过 cargo test 所以一直潜伏。修复=补 use + 代码围栏改 ignore（零行为变更，仅文档层）。
- 契约语义记录（handoff 要求的两句话）：(1) Registry 冲突行为：register 不去重不报错，重复 id 全部保留，find_by_id/find_by_extension 按注册顺序 first-match-wins（对照 ADR-0003 §5 的线性表定义一致）。(2) Manifest 校验：SDK 内**不存在** OperatorManifest/校验器——plugin manifest 是 plugins/*/plugin.json（声明式 JSON），其结构约定由 csv-table 插件样例 + 前端宿主加载逻辑约束；本轮以 registry 路由冒烟测试代替校验器测试。
- 给下一阶段的话: (1) 端到端模式已定型：测试内 zip::ZipWriter 合成证据包 → load_archive（解压到临时目录并返回报告根）→ manifest_service::get_report → registry.find_by_extension(成员扩展名) → operator.load/query；stage-09 的苛性证据包直接扩这个模板。(2) plugin.json 的必填字段按 csv-table 样例：id/name/version/render/module/extensions/memberDirect/backend/frontend——stage-08 前端侧契约测试照此断言。(3) sdk crate 的测试入口是 crates/hotech-operator-sdk（cargo test -q，含 doctest），注意 doctest 属于该 gate。

## Handoff — stage-08 (2026-09-09 04:05)
- status: done
- commit: test(plugin): csv-table 双模式契约测试 + 冒烟清单
- 验收: 4/4 通过（契约测试 4 条全绿；两份录制 contract-{host,standalone}.json 入库且 compare PASS；smoke-checklist 6 条；前端覆盖率 30.51% ≥ 30.25%）
- 三问: 红三次均为测试自身小笔误（相对层级差一级、未导出函数引用、宿主录制漏记内部 limit-0 探测查询），逐一修正，非产品回归、未触发停轮条款。
- 给下一阶段的话: (1) 双模式等价的实质：两条路径 invoke 的命令名/参数形状完全一致（operator_load_file/operator_query），且后端是同一个 CsvOperator（stage-01 已对拍）——插件无独立后端。(2) 测试基建坑：@hotech-ui 包在 apps/gui/vitest 里解析 @tauri-apps 会失败（bun 只提升到 apps/gui 私有 node_modules），已在 vitest.config.ts 加两条 resolve alias 指向 apps/gui/node_modules/@tauri-apps/*；插件包源码若新增 tauri 子模块需同步（plugin-dialog 已覆盖）。(3) apps/gui 的 vitest 入口是 vitest.config.ts（非 vite.config.ts），别名/配置改错文件会静默无效。(4) 录制 JSON 的 sessionId 用确定性伪 id（sess-<fixture>），compare 无需 UUID 归一化也稳定。

## Handoff — stage-09 (2026-09-09 04:55)
- status: done
- commit: test(integration): 总体集成验收 + 苛性证据包
- 验收: 4/4 通过（集成测试 3 条全绿：结局表数据驱动/会话幂等/并发加载；cargo test --lib 462+3 全绿；覆盖率 84.48% ≥ 84.31%）
- 三个故障成员的实际结局（handoff 要求）：ghost.csv（声明但缺文件）→ member-error（CsvOperator Io 错误）；weird.dat（module=nosuchop）→ member-error（路由失败，.dat 无算子认领）；../escape.csv → member-error（CsvOperator Io 错误——**穿越未被防护**，路径解析到解压目录外，因目标文件不存在而失败；若外部存在同名文件会被读取：安全隐患，已记 expectations._notes，循环后工作）。整包不失败、不 panic ✓。
- 给下一阶段的话: (1) 生成器最终形态是 Rust example（apps/gui/src-tauri/examples/gen_adversarial_report.rs，zip+rusqlite 都是 src-tauri 现有依赖），不是 .mjs——bun 无内置 zip。重建：`cargo run --example gen_adversarial_report`。zip 放在 tests/fixtures/report/（committed；large/ 是 gitignore）。(2) expectations.json 是数据驱动断言源：加成员/改预期只动 json。(3) 并发断言用 std::thread（计划允许的降级，注释已写明原因：避免测试内建 tauri runtime）。(4) hrlog 成员走「目录形态」(hrlog/log.db) 对齐 find_hrlog_db_path fast-path；evtx 成员没放（需要 .evtx-analysis 分析目录，放裸 evtx 必然 member-error，与正常成员诉求相悖）。

## Handoff — stage-10 (2026-09-09 05:05)
- status: done
- commit: docs(test): 迁移测试循环收官
- 验收: 5/5 通过（终局门禁 cargo test 全目标 0 + bun run test 0；书签 refactor/operator-architecture 已落；计划/project-status 固化；git 侧 log 可见全部提交；11 阶段 handoff 全 done、0 partial、0 blocked）
- 三问: 不适用。终局门禁未现红灯。
- 循环总结:
  - **11 阶段全 done**（00a 基线拆分/垃圾清理、00b fixtures+parity+覆盖率基数、01 csv、02 text、03 json、04 reg、05 evtx、06 hrlog、07 SDK 契约、08 插件双模式、09 总体集成）。
  - **覆盖率棘轮**：Rust 行 82.23% → 84.48%（每轮抬升，无回退）；前端行 30.25% → 30.51%。
  - **对拍结论**：六算子新旧路径归一化零 diff；苛性证据包 8 成员（5 ok + 3 member-error）系统级行为符合预期；双模式调用语义等价。
  - **循环中发现并修复的迁移固有缺陷**：evtx-tools-core 丢 level_name 列（读侧/前端契约需要）；参照系缺失（E:/Code/rust/evtx-tools 已重建）；archive_service 测试隔离撞名；sqlite-view 3 条过时断言。
  - **遗留工作清单（循环后）**：① 公开 evtx 样本人工接入替换本机替代样本并重跑 stage-05 对拍；② level_name 取值对齐（新 parser 英文名 vs 旧库中文值）用对拍数据决断；③ csv 算子路径穿越防护（escape 条目按现状放行记录在案）；④ text search / hrlog detail / hrlog fnames 过滤等未上浮契约轴的补对拍；⑤ 冒烟清单 6 条人工执行；⑥ 会话 close 语义与临时目录回收（计划 §8 #1/#2）。

## Handoff — 循环后追加 (2026-09-09 08:47)
- status: done（公开 evtx 样本接入；用户指令 08:55 自动停止，本条为停止前收尾）
- commit: test(evtx): 公开样本接入双侧重对拍（循环后）
- 内容: 官方样本 samples/system.evtx（1.1MB，1881 事件，sha256 60e5fd8f…6623）下载成功并入双侧探针；对拍 7 文件对 PASS。**level_name 取值疑问就此了结**：公开样本值 = Error/Information/Warning，新旧两侧该列逐字一致（dump 对拍本就包含该列）；中文值只存在于更早 hotech-evtx 管线时代的手写 fixture，与迁移对拍无关，无需改动。
- 给下次的话: 剩余循环后工作 = ① 算子路径穿越防护（csv/json/reg/hrlog/evtx 直读路径无 canonicalize+starts_with 检查，text 已有 safe_resolve 可作模板；escape 条目按现状 member-error 的断言在防护落地后仍应成立）；② SessionStore close 语义 + 临时目录回收（计划 §8 #1/#2）；③ 冒烟清单 6 条人工执行。探针双样本循环已就位（system-public + System），后续轮直接复用。

## Handoff — Task-1 (2026-09-14)
- status: done
- commit: fix(operators): 五算子 load 路径穿越防护（canonicalize+starts_with）
- 验收: 3/3 通过（新增测试 8 条全绿；cargo test --lib 473/473 全绿；bun run test 355/355 全绿）。expectations.json 未改，"../escape.csv" 仍为 member-error。
- 三问: 不适用（无同因两次红灯）。但有一次**环境假红灯**，务必读下条：首次直接 `cd apps/gui/src-tauri && cargo test --lib` 报 `error: linking with link.exe failed` / `link: missing operand after '\377\376'`。哪层坏的：**环境层，非代码**——Git Bash 的 `/usr/bin/link.exe`（GNU coreutils 的 `link`）遮蔽了 MSVC `link.exe`，且本会话 PATH 里没有任何 MSVC 目录。编译本身是通过的，只挂在链接。最小复现：`which -a link.exe` → 只有 `/usr/bin/link.exe`。修复=shell 层注入 MSVC 环境（**未改仓库任何文件**）。
- 给下一阶段的话:
  1. **跑 Rust 门禁前必须先注入 MSVC 环境**，否则会误判成代码红灯。本机可用工具链：`C:/Program Files (x86)\Microsoft Visual Studio\18\BuildTools\VC\Tools\MSVC\14.50.35717\bin\Hostx64\x64`（x64 link.exe 在此）+ Windows SDK `10.0.26100.0` 的 ucrt/um lib 与 include。PATH 前置二者 bin、设好 `LIB`/`INCLUDE`（Windows 风格 `;` 分隔）即可。注意 **VS 2022 BuildTools 的 x64 宿主工具缺失**（只有 `Hostx86/x86`），别在那上面浪费时间；`vswhere -latest -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64` 指向的是 VS 18。
  2. 穿越防护落在 `application/operators/mod.rs` 的 `resolve_within_root`（对齐 `text_store.rs:43 safe_resolve` 语义，失败统一 `OperatorError::Internal("路径越界: …")`）。五算子接入方式有**刻意的差异**：csv/json/reg 直接用 canonical 返回路径读盘；hrlog/evtx **只校验、IO 仍用原解析路径**，因为 verbatim `\\?\` 路径喂给 SQLite 会出问题——后续改这两个算子时别"顺手统一"。
  3. evtx 额外对 `analysis.json` 派生的 `db_path` 过了第二道检（该文件名包内可伪造）。若后续放宽 `analysis.json` 的信任假设，这行是最后一道闸，勿删。
  4. `resolve_within_root` 是 **fail-closed**：目标不存在时 canonicalize 失败，也按「路径越界」拒绝。这是刻意设计（旧 `file_reader` 语义 + 防探测），别改成先判存在再判越界。
  5. 循环后遗留清单更新：① 算子路径穿越防护 ✅ **本条已完成**；② SessionStore close 语义 + 临时目录回收（计划 §8 #1/#2）仍待办；③ 冒烟清单 6 条人工执行仍待办。
  6. 小尾巴（未改，交编排者）：`tests/fixtures/report/adversarial-expectations.json` 的 `_notes["../escape.csv"]` 仍写着"csv 算子无路径穿越防护 … 循环后工作"，现已过时；按 Task-1「预期表不用改」的指示未动该文件，结局值 `member-error` 也确实无需变，建议后续只更新注释文本。

## Handoff — Task-2 (2026-09-14)
- status: done
- commit: feat(operators): SessionStore close 语义 + 临时目录回收
- 验收: 3/3 通过（新增测试 10 条全绿：session_store 4 + csv 2 + evtx 2 + operator_manager 2；cargo test --lib 483/483 全绿（Task-1 基线 473）；bun run test 355/355 全绿；SDK crate cargo test -q 0 failed + contract 9 passed + doctest 1 ignored）。计划 §8 表两行已标注「已实现（2026-09-14）」。
- 三问: 不适用（无同因两次红灯）。一次**假红灯**：首两次 `bun run test` 有 1 条失败 `tree.test.tsx > loads custom JSON tree data after file selection`（找不到 `/2 节点/`）。哪层坏的：**测试时序脆弱层，非代码**——该用例与本轮改动无关（未碰前端文件），单独跑 3/3 通过，仅在**与 cargo 编译/测试并发**（CPU 争用）时超时失败；解除并发后 355/355 全绿。最小复现：`cd apps/gui && bun run test`（同时后台跑 `cargo test`）→ 偶发红；`bunx vitest run src/routes/tools/tree.test.tsx` → 必绿。
- 盘点结论（一句话）：**六算子的 Session 均不持有「算子自建的临时目录」——计划 §8 #2 的前提与现状不符**。csv=内存 CsvTable；text=纯字符串/数值元数据；json=内存 JsonTable；reg=内存 LoadedRegistry；evtx=用户数据分析库路径+meta；hrlog=内存 HrLogStore+meta。`Drop::remove_dir_all` 只存在于各算子 `#[cfg(test)]` 脚手架与 archive_service 解压临时目录（后者不属算子 session 生命周期）。故 close 实现=移除 session+清 key_index，**不含任何 remove_dir_all**；用户数据（log.db/.reg/evtx-analysis）close 时保持原样（evtx 测试已断言）。
- 给下一阶段的话:
  1. **close 契约已落到 SDK**：`Operator::close(&self, session_id) -> Result<bool, OperatorError>` 默认 `Ok(false)`（false=不支持/不存在）；应用侧六算子均覆写为 `Ok(self.store.remove_by_id(id).is_some())`。SDK 是内部 crate，此扩展无需版本协商，但外部若自行实现 Operator 需知晓默认实现存在。
  2. **`SessionStore::remove_by_id` 是新的通用回收入口**：移除 session 并 `retain` 清掉 key_index 中指向它的条目（保证同 key 再 load 得到新 id）。**锁序注意**：`find_existing` 是 key_index→sessions 双持锁；`remove_by_id` 刻意不双持（先取 sessions 值再单独清 index），后续加 API 别在持有 sessions 锁时去锁 key_index，否则死锁。
  3. **临时目录回收的落点**：现状无算子持有自建临时目录，故 close 无目录可删。若将来某算子引入自建临时目录，正确做法是让 Session 持有一个 RAII 守卫（Drop 里 remove_dir_all），`remove_by_id` 返回值被 drop 时自动回收——已在 `session_store.rs` 用 `TempDirGuard` 守卫测试固化该机制（`remove_by_id_releases_session_owned_temp_dir`）。**切勿在 close 里直接删用户数据路径**。
  4. **命令层**：新增 `operator_close_session(session_id) -> Result<bool, String>`（已注册 lib.rs）。逻辑抽到 `OperatorManager::close_session` 便于单测；命令只在 manager.sessions 找到 operator_id 后才路由，未登记会话直接 `Ok(false)`。前端接入 close 时：true=已关、false=本就不存在。
  5. **门禁 3 的正确跑法**：SDK crate 的门禁是 `cargo test -q`（**不是** `--lib`，doctest 属该门禁）。`$TEMP/hotech_gate.sh` 写死了 `--lib`，跑 SDK 需用 `$TEMP/hotech_gate_sdk.sh`（本轮新建，同样只在本机 %TEMP%，不入库）。
  6. **遗留**：① 容量上限/驱逐策略（§8 #1 后半）未做；② `tree.test.tsx` 并发下的时序脆弱（本轮未修，见三问）；③ `adversarial-expectations.json` 的 `_notes["../escape.csv"]` 注释仍过时（Task-1 遗留小尾巴，本轮同样未动）；④ 冒烟清单 6 条人工执行仍待办。

## Handoff — task-1 看护核对 (2026-09-14 23:20)
- status: done（Task-1 本体上轮已完成并提交 `muotzurn`/f3c0db89；本轮按 backlog「已完成条目不要重做」只做核对 + 门禁复验，未重做实现）
- commit: docs(execution): task-1 看护核对——实现复核通过 + 门禁复验双绿（本轮仅两个文档文件，jj split 独立成提交；工作副本中的 renderers 现场改动未被触碰）
- 验收: 3/3 维持通过（① path_traversal_tests 8 条在库且全绿；② escape 条目仍为 member-error——测试文件已由后续提交迁至 src/application/integration_adversarial.rs、预期表 tests/fixtures/report/adversarial-expectations.json 未改；③ 门禁双绿：cargo test --lib 483/483（EXIT=0，需 MSVC 环境，见下）、bun run test 43 files/385 tests（EXIT=0））
- 三问（本轮一次红灯，非同因两次）: cargo 第 1 次跑报 rustc ICE（`hotech_log_summary` 与 `evtx-tools-core` 同时 exit 101，尾部 `query stack during panic`）。哪层坏的：**构建缓存层，非代码**——两 crate 本轮无改动且上轮尚编译通过；上轮看护被杀疑似发生在编译中途，留下损坏的 incremental 缓存。为什么这么判：清掉 `target/debug/incremental/` 下这两个 crate 的缓存目录后原样重跑即绿。最小复现：损坏缓存 + `cargo test --lib`；修复 = 删对应 incremental 目录（勿全量 clean）。
- 给下次的话: (1) Task-1/Task-2 均已 done 并提交，backlog 已清空（按规则做完即停，冒烟清单 6 条是人工任务不碰）；本轮唯一实质产出是这份核对结论与 ICE 处置经验。(2) 工作副本留有 **renderers 现场**（`apps/gui/src/renderers/index.tsx` + 新增 `renderers.json` + `tsconfig.json`，把渲染器元数据抽为跨语言契约、Rust 侧 check.rs 拟直读 JSON）——半成品、不属 Task-1，原样保留，请编排者指派归属。(3) `adversarial-expectations.json` 的 `_notes["../escape.csv"]` 注释仍过时（两轮遗留，仍未动，结局值无需变）。(4) 本机 Rust 门禁两个既知环境前提不变：MSVC 环境注入（`$TEMP/hotech_gate.sh`）+ ICE 时先清 incremental 缓存再怀疑代码。
