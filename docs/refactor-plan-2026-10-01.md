# 经典解法改造计划（2026-10-01 落盘）

> 计划生成于 2026-09-29 会话（按经典解法：IR / 微内核 / 声明路由 / 分层置信），2026-10-01 落盘并启动过夜执行。
> 审阅依据：`E:\Code\项目管理和设计\PHILOSOPHY.md`（另一后端项目的五本书实例，原理层同源）
> 与本仓 `PHILOSOPHY.md`（机制层权威，"本仓无此面"挡照搬）。
> **任务表（§8）是过夜执行的任务事实源**；执行守则见 §9。报告目录：`docs/execution/reports/`
> （编号自 task-3 起，task-1/2 属上一计划，勿动）。

## 0. 背景一句话

本仓碰到的是「异构数据通用可视化」经典问题的变体，拆成四件经典事，各有成熟解法：

| 经典问题 | 通用解法 | 本仓落点 |
|---|---|---|
| N×M 组合爆炸 | 中间表示 IR | SQLite 数据通道 + `Operator` trait |
| 不改核心扩展格式 | 微内核/插件架构 | trait + `renderers.json` + 插件目录（加载器待补） |
| 格式识别与路由 | 声明优先、嗅探兜底、嗅探不覆盖声明 | `report.json` 路由 + 约束 R1 门禁 |
| 字节猜语义 | 分层置信 + 猜测可解释 + 人可覆盖 | 值形态/hint/显式断言三层（sqlite-view） |

## 1. P0 撕掉两套真相（止血收口）

| 项 | 内容 | 现状（2026-10-01 实测） |
|---|---|---|
| 0.1 插件体系裁决 | A=最小曳光弹只做 csv-table / B=删 `plugins/` supersede ADR-0004 | **过夜默认 A**（理由见 §7）；裁决文档 = task-11 |
| 0.2 command 双轨收口 | 旧 store 命令清理 | **已消失**：注册表无 `load_csv/load_evtx/load_hrlog`。残余=2 处管线外遗留 invoke（routes/data.tsx、components/TauriOverlay.tsx）→ task-3 |
| 0.3 死资产 | e2e 断链 / 化石 node_modules / target 出 git 跟踪 | target **3367 文件已解除跟踪**（.gitignore 早已覆盖）；e2e → task-4；化石 → task-5 |
| 0.4 `@hotech/ui` 裁决 | 与 0.1 联动：A→保留（获真实消费者）；B→整包删 | 随 task-11 |

## 2. P1 门禁升级（仅约定 → 有门禁）

| 项 | 约束 | 动作 | 任务 |
|---|---|---|---|
| 1.1 | C1/C7 | cargo 集成测试扫 `src-tauri/src/domain/` 禁止符号（`std::fs`/`rusqlite`/`tauri::`/`std::path`），非零命中即 panic | task-6 |
| 1.2 | C2 | eslint `no-restricted-syntax` 禁 `createContext`，白名单放行现有 3 处局部 Provider | task-7 |
| 1.3 | C8 | `routes/data.test.tsx` 扩展断言：DataPage 只取 manifest、不触达数据源命令 | task-8 |
| 1.4 | 棘轮 | 前端覆盖率基线 30.51%（2026-09-09 对拍轮实测）写进 coverage 阈值；Rust 84.48% 待 llvm-cov 可用性确认 | task-10 |
| 1.5 | C5 | render-verify 增断言：report 夹具不得含 `presentation`/`pipeline`/`transform` 扩展字段 | task-9 |

## 3. P2 微内核曳光弹（0.1=A 时执行；其余 8 渲染器迁移显式冻结）

1. 打包：`plugins/csv-table/frontend/vite.config.ts`（ADR-0004 §5，external react/react-dom/@hotech/ui）→ task-14
2. 加载器：启动时静态扫 `plugins/*/plugin.json`，fail-closed 校验，并入 `RENDERER_DEFS` 单一事实源（不许出现第二张注册表）→ task-14
3. 后端单真相：删不参与编译的 `plugins/csv-table/backend/csv_operator.rs` 副本（7.6KB），权威实现在 `src-tauri/src/application/operators/csv_operator.rs`（23KB，有测试）→ task-12
4. 契约冻结：PluginAPI 只消费不扩展；`plugins/**` eslint 禁直调 invoke → task-14
5. 双模式对拍升级（声明一致 → 运行时零 diff）：记入 task-14 遗留，不强制过夜完成

**Kill criterion**：选 A 后 2 个迭代打样未闭环 → 转 B（交用户拍板）。

## 4. P3 IR 政策显性化

ADR-0007：SQLite（大文件/分页/随机查询，如 EVTX）vs 直接 JSON（有界结构，如 csv/json）的选取判据；**不做**全渲染器 SQLite 化 → task-13。

## 5. P4 分层置信模型推广（Rule of Three，记候选不转正）

值形态/hint/显式断言三层仅 sqlite-view 一例。出现第三个具体案例（如 CSV 列时间提示）才提取通用机制。本轮只记候选，无独立任务。

## 6. 审阅结论（按外部 PHILOSOPHY.md，2026-09-29）

- **3 处修正**：裁决不挂起（本阶段内关闭）；清理与防复发门禁**成对出现**（不等 P1 统一补）；扩容（P2）最后且限一个打样、ADR-0004 步骤 4（迁移其余渲染器）冻结。
- **8 项拒绝移植**（依据本仓"本仓无此面"）：zod 运行时契约 / drizzle DDL / orpc 单挂载 / 领域事件-Outbox / SLA 物化冻结 / 七码错误表 / 外科手术团队 / 类生产对账（近似物=双检对拍+苛性证据包，不混称）。
- **通过**：DRY、正交性、曳光弹、CQRS、时间不可压缩（每阶段带出入口/出口门禁）、深模块。
- **文档漂移警告**：`docs/pending-tasks.md`（2026-06-30）的 #5 ts-rs 已完成、#9 的 `load_hrlog` 已随 hrlog 下线消失；`docs/project-status.md`（2026-09-07）早于 hrlog 下线。以 `docs/constraints.md`（2026-09-18 核对）与代码为准。

## 7. 裁决记录：过夜默认 A

ADR-0004 状态是**已接受**。继续推进它（A）不是新决策；废除它（B）才需要用户拍板。故过夜执行按 A 走：P2 范围冻结为 csv-table 一个打样，kill criterion 生效，B 作为用户晨间可推翻的备选记入 ADR-0006（task-11）。`@hotech/ui`（0.4）随 A 保留。

## 8. 任务表（过夜执行事实源）

每任务报告：`docs/execution/reports/task-<N>-report.md`（status: done / PARTIAL / DEFERRED + 改动摘要 + 门禁输出 + 遗留项）。

| # | 计划项 | 内容 | 出口门禁 |
|---|---|---|---|
| task-3 | P0.2 | `routes/data.tsx` 与 `components/TauriOverlay.tsx` 的遗留懒加载 invoke 包装迁入 `pipelines/`（如 `pipelines/report.ts`、`pipelines/startup.ts`）；`docs/constraints.md` C4 落点表同步订正 | scoped eslint + vitest 绿后提交 |
| task-4 | P0.3 | 删 `apps/gui/package.json` 的 `perf:e2e` 死脚本；`apps/gui/e2e/README.md` 写明归档态+复活步骤（装 `@playwright/test` 才可复活，当前 bun install 崩不可装）；CLAUDE.md E2E 行订正 | `bun run lint` 绿（scripts 变更不触 lockfile） |
| task-5 | P0.3 | 复测 `bun install` 是否仍崩；崩→只写报告（化石清单：ag-grid×2/@base-ui/@melloware）不动 node_modules；通→清理后 vitest 仍绿 | 报告（+ 若动过则 vitest 绿） |
| task-6 | P1.1 | `src-tauri/tests/` 新增架构纯度测试：扫 `src/domain/` 四类禁止符号 | cargo test 绿（MSVC 注入，见 §9） |
| task-7 | P1.2 | eslint 全局禁 `createContext` + 白名单 3 处（reg-view / file-tree / ui/sidebar） | `bun run lint` 绿 |
| task-8 | P1.3 | `routes/data.test.tsx` 扩展：断言 DataPage 的 invoke 调用面仅 report 类命令 | vitest 绿 |
| task-9 | P1.5 | `apps/render-verify` 增测试：夹具 report 无禁令扩展字段 | cargo test 绿 |
| task-10 | P1.4 | 前端覆盖率棘轮（`@vitest/coverage-v8` 已在 devDeps，阈值 30%）；Rust 侧查 llvm-cov 可用性，不可用则报告搁置 | `vitest run --coverage` 绿 |
| task-11 | P0.1+0.4 | 写 `docs/adr/0006`：ADR-0004 维持已接受态、P2 冻结 csv-table、kill criterion、B 备选待用户 | 文档自查，无代码 |
| task-12 | P2.3 | 删 `plugins/csv-table/backend/csv_operator.rs` 副本；`plugin.json` 或 ADR 注明权威实现位置 | `plugins-contract.test.ts` + lint 绿 |
| task-13 | P3 | 写 `docs/adr/0007`：SQLite vs 直接 JSON 选取判据 | 文档自查 |
| task-14 | P2.1/2.2/2.4（**拉伸**） | csv-table 前端 vite 打包配置 + 宿主静态发现 loader（fail-closed 并入 RENDERER_DEFS）+ `plugins/**` eslint 禁 invoke；任一步不绿即 PARTIAL 留遗留 | `check:ddd` 全绿才提交 |
| task-16 | 检查发现 1（破窗/棘轮） | 10 条 `react-hooks/exhaustive-deps` 警告逐条修复或显式豁免写明理由；`lint` 脚本加 `--max-warnings 0`（质量棘轮） | `bun run lint` 0 warning 0 error |
| task-17 | 检查发现 2（YAGNI/命令面单一真相） | 全仓核实 8 个零调用命令（`operator_close_session`/`operator_list`/`decompress_file`/`summarize_logs`/`take_startup_archive_path`/`peek_report`/`get_report`/`read_source_file`，含 Rust 测试侧引用）→ 删除零调用者；新增**命令面契约测试**：注册命令集 ≡ 前端字面调用集（保留项白名单+理由） | cargo test + vitest 绿 |
| task-18 | 检查发现 3（静态分析债/死通道 H1c） | clippy 18 条机械警告清零（**H1c 除外**）；死通道处置：删 `text-view` 对 `search-progress` 的死监听 + `SearchProgressEvent` 死类型与导出（可逆，无用户可见变化；补发送方留用户拍板）；`check:ddd` 加 `cargo clippy -- -D warnings` 环节（scripts 变更安全） | cargo test + vitest 绿；clippy 0 warning |
| task-19 | 检查发现 4（崩溃面/crash-only） | `unwrap()/expect()` 570 处分账（排除 `#[cfg(test)]`）；生产侧审计：命令边界一律 `Result`，非边界 `expect` 补"为何不可能"说明；按分账结果修高危点，量大则 PARTIAL 留清单 | cargo test 绿 |
| task-20 | 检查发现 5（文档漂移/DRY） | README 重写为薄指针（不复制结构表）；删文档中会漂的实测数字（251/22 等）改指门禁；`pending-tasks.md`/`project-status.md` 顶部落款标注过期 | 文档自查，无代码 |
| task-15 | 晨间收口（**固定最后**，≥08:00 才认领） | 全量门禁复核（`bun run check:ddd` 含 MSVC 末环）+ 过夜总结 `docs/execution/reports/overnight-2026-10-02-summary.md` + 把「bun install 已自愈」订正进记忆/文档 | 全绿 + 报告落盘 |

执行顺序 = 表序（task-16..20 来自 2026-10-01 深夜完整检查，见
`docs/execution/reports/inspection-2026-10-01.md`）。**task-15（晨间收口）固定最后**：
其余任务全 done 或 ≥08:00 才认领。每任务一个报告文件，缺失或 ≠done 即为待办。

## 9. 过夜执行守则（适配 v2：`docs/execution/overnight-watchdog.md`）

- **心跳**：每 30 分钟一拍（cron `0,30 23,0-8 * * *`），窗口 2026-10-01 23:00 → 2026-10-02 08:30；
  最后一拍 08:30 只做收尾。自动化为有限次（20 拍），跑完自然结束，无需删除。
- **预检一条命令**：时间窗（<23:00 空转；≥08:30 只收尾）→ 锁（`out/.orchestrator-lock`，
  新鲜度 110 分钟，收尾必删）→ 模型额度（429 立即退出不重试）→ 工作副本残留接管
  （属当前任务：先跑门禁，绿则并入提交，红则 `git restore`；不属：原样保留并提醒）。
- **版本控制**：**git**，分支 `refactor/classic-plan-2026-09-29`（本节与 v2 的 jj 约定不同，以本节为准；
  仓库 .jj colocated，git 提交对 jj 可见）。门禁未绿**不许**提交。提交信息 `<type>(<scope>): …`。
- **每轮恰好一个任务**；时间盒 ≤90 分钟，到点提交已绿部分，报告如实 PARTIAL。
- **先落盘再动手**：报告骨架（PARTIAL）先写，每完成一步更新——崩溃也留进度。
- **前端门禁**：`cd apps/gui && bun run lint && bun vitest run`。
- **MSVC 注入（Rust 门禁必配，否则链接误报红灯）**：
  ```bash
  WVC='C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\VC\Tools\MSVC\14.50.35717'
  WSDK='C:\Program Files (x86)\Windows Kits\10'
  export PATH="/c/Program Files (x86)/Microsoft Visual Studio/18/BuildTools/VC/Tools/MSVC/14.50.35717/bin/Hostx64/x64:$PATH"
  export INCLUDE="$WVC\\include;$WSDK\\Include\\10.0.26100.0\\ucrt;$WSDK\\Include\\10.0.26100.0\\shared;$WSDK\\Include\\10.0.26100.0\\um;$WSDK\\Include\\10.0.26100.0\\winrt"
  export LIB="$WVC\\lib\\x64;$WSDK\\Lib\\10.0.26100.0\\ucrt\\x64;$WSDK\\Lib\\10.0.26100.0\\um\\x64"
  ```
  （INCLUDE/LIB 必须 Windows 风格路径；VS 2022 BuildTools 缺 x64 宿主工具，别在那上面浪费时间；
  `cmd.exe` 被本机安全策略禁止，不能走 vcvars64.bat。）
- **红线**：禁改任何 package.json **依赖字段**（bun install 本机崩溃，lockfile 会失一致；
  改 scripts 安全）；禁删测试/夹具让门禁变绿；不做任务表外的事，发现别的问题写进报告不顺手修；
  全程禁改 `../hotech-old`。
- **文档当即写盘**：任务涉及行为/约束变化的，同步订正 `docs/constraints.md` / `CLAUDE.md` / `CONTEXT.md` 再提交。
