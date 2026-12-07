# 系统取证分析平台 · 设计理念（系统层）

> 2026-06-05 · **事实订正 2026-09-18**
>
> **本文档的层次**：讲的是**系统层产品取舍**（采集端 toolBoxCli + 分析端本仓，跨两个项目），
> 命题是"一次采集处处分析""两工具一个合同""离线优先"。**本仓的工程理念不在这里**——
> 见根目录 `PHILOSOPHY.md`；术语见 `CONTEXT.md`；约束见 `docs/constraints.md`。
>
> **2026-09-18 订正的事实**（命题保留，事实更新）：
> - 前端**不再是 SolidJS**，现为 React 18 + Vite；
> - **`manifest.json` → `report.json`**：不再是 compile 期的静态解释，而是 collect 期产物，
>   **含运行统计**（`total_seconds` / `summary` / `badge` / `duration`）——"不含运行时信息"已废弃；
> - **"扩展名推断"方向反转**：现在是 report.json 的 `render` 字段**显式优先**，扩展名**仅作兜底**；
> - **"GUI 零重复解析"要收窄**：采集端已格式化的 CSV/JSON 仍会被 GUI 端算子**载入 SQLite 一次**
>   （建索引以支撑分页/排序/筛选），细节见 §2.1 的订正。

---

## 一、我们解决什么问题

安全事件响应中，分析员需要在多台机器上快速采集系统证据并集中分析。

**传统做法的问题：**

| 问题 | 表现 |
|------|------|
| 脚本重复 | 每换一个工具、每加一个数据源就写一个新 BAT/PowerShell |
| 格式不统一 | 有的输出 CSV、有的 JSON、有的纯文本，分析员逐个适配 |
| 采集分析耦合 | KAPE 只采不分析，Autopsy 只分析不采，中间靠人肉对路径 |
| 工具链断裂 | 没有一个工具能完成"写配置→批量采→打包移交→拖入 GUI 看"的全流程 |
| 分析重复 | 每开一次 GUI 就重新解析一次原始二进制（MFT、注册表） |

## 二、核心理念

### 2.1 一次采集，处处分析

传统工具在原始二进制（MFT、注册表 hive）上做分析，每个分析员开 GUI 都重新解析一遍。

我们的做法：**采集器在机器上就近完成格式化，产出的已经是结构化数据。** GUI 不必在原始二进制上重复解析。

> **2026-09-18 订正（收窄）**："零重复解析"只对**原始二进制**成立。采集端产出的 CSV/JSON 仍会被
> 本仓算子**载入 SQLite 一次**（`operator_load_file` 返回 `db_path`）——目的不是"重新解析格式"，
> 而是建立索引以支撑分页 / 排序 / 筛选。EVTX / reg / hrlog 同理，见下方例外段。

```
传统（原始二进制）：
  机器 A → 注册表 hive → GUI 解析 1 次 → 看
  机器 B → 注册表 hive → GUI 再解析 1 次 → 看（重复劳动）

我们（结构化数据）：
  机器 A → 采集时格式化 CSV/JSON → GUI 直接渲染
  机器 B → 采集时格式化 CSV/JSON → GUI 直接渲染（零重复解析）
```

对大批量机器采集场景，这是数量级的效率差异。

**例外：EVTX 事件日志**

EVTX 是二进制格式，在采集端做全量解析既不现实也无必要。toolBoxCli 直接拷贝原始 `.evtx` 文件，GUI 端的 Rust 层解析并载入 SQLite。GUI 只需要解析一次，后续查询走 SQL 索引（不要每次都重扫文件）。

```
EVTX 场景：
  采集 → 原始 .evtx → GUI 载入时解析一次 → SQLite 查询
  切换 EVTX 文件 → 重新解析（但同一文件不会重复解析）
```

所以"采集时格式化"是指导原则，EVTX、原样文件拷贝等场景允许例外。

**2026-09-18 补充**：本仓算子（`crates/hotech-operator-sdk::Operator`）共 6 个——csv / json / text /
evtx / reg / hrlog。其中 **csv / json** 走"采集端已格式化 → GUI 端载入 SQLite 建索引"，
**evtx / reg / hrlog** 走"原始文件 → GUI 端解析一次 → SQLite 查询"。两者共同点是：
**同一个文件在 GUI 生命周期内只处理一次，后续查询全走 SQL**。

### 2.2 两工具一个合同

工具职责严格分离：

```
toolBoxCli（Go）
  │ 职责：定义采集意图、执行采集、产出文件
  │ 不关心：GUI 如何渲染
  │
  ├──→ manifest.json（合同）
  │    职责：描述 path → module 映射
  │    不含：样式、列定义、运行统计
  │
  └──→ hotech-analyzer-gui（React 18 + Vite；原文写 SolidJS）
       职责：读 manifest → 按 module 路由到组件 → 渲染
       不碰：TOML 配置、路径规则、数据修改
```

设计原则：
- **采集端不管展示**——不写 CSS、不定列宽、不说"这是表格还是树"
- **GUI 不碰采集逻辑**——不读 TOML、不猜文件名、不关心 collector 是什么
- **两端的唯一契约是 manifest.json**

### 2.3 manifest 是配置的解释，不是运行的结果

manifest 在 `compile` 阶段生成，描述"这个配置模板长什么样"。

```
TOML 配置（运维编写）
  │
  toolbox compile
  │
  ├── flat.toml        ← 给执行器（去掉了 extends 链）
  └── manifest.json    ← 给 GUI（解释了文件→模块关系）
```

> ❌ **2026-09-18 订正：这条命题已被代码推翻。** 现在的 `report.json` 由 `toolbox collect` 产出，
> **含运行统计**：报告级 `total_seconds` / `summary{passed,failed,skipped}`，源级 `badge` / `duration` /
> `summary` / `error`（见 `apps/gui/src-tauri/src/domain/report.rs` 与 `docs/report-json.md`）。
> 它不再是"compile 期的静态解释"，而是 **collect 期结果 + 配置解释**的合体。
> 原文（保留作历史）：

manifest 不含任何运行时信息——不记录文件大小、行数、执行时间。它是静态的配置解释，不是动态的运行日志。

### 2.4 最小粒度，单一职责

一个 CLI 子命令产出一个文件，对应一个 GUI 模块。

```
autorun logon      → autorun/logon.csv      → module: autorun-logon
autorun service    → autorun/service.csv    → module: autorun-service
net ports          → net/ports.csv          → module: net-ports
```

聚合命令（`autorun`）是 compile 层的语法糖，展开为 N 个独立子步骤。pipeline 始终处理单文件输出。

### 2.5 文件格式由扩展名推断，不需额外元数据

> ❌ **2026-09-18 订正：方向反了。** 现在是 report.json 的 **`render` 字段显式优先**（它就是路由键），
> **扩展名仅作兜底**——只有 `copy-view`/`folder-view` 的成员文件（`ReportSource.files[]`）在
> `FileMeta.render` 缺失时才按扩展名派生，默认 `text-view`（见 `domain/report.rs` 与
> `renderers/index.tsx::memberRender`）。"GUI 不该被要求声明格式"这个**取舍**仍有解释力，
> 但"格式只由扩展名推断"已不是现状。原文（保留作历史）：
>
> ```
> .csv  → CSV 解析器
.json → JSON.parse  
.evtx → EVTX API
.txt/.log/.reg → 文本查看器
```

manifest 不含 `format` 字段。GUI 看到 `ports.csv` 就知道用 CSV 解析，看到 `sysinfo.json` 就知道用 JSON 解析。

> 2026-09-18：字段名是 `render`（不是 `format`），且它是**显式声明**的；扩展名兜底见本节订正。

### 2.6 离线优先，零运行时依赖

- 不需要部署服务器
- 不需要网络连接
- 不需要 Agent 长期驻留
- 一个 ZIP 包 + 一个 GUI 程序 = 全部

采集器在机器上跑一次\*，产出 ZIP，通过 U 盘/SFTP/邮件 移交。分析员在离线环境拖入 GUI 就能看。

\* toolBoxCli 也支持交互式 CLI 模式供直接操作。

## 三、设计取舍

| 倾向 | 不倾向 | 理由 |
|------|--------|------|
| 离线采集 | 实时 Agent | 简化工具体系，降低部署成本 |
| 结构化为主，原始文件补充 | 全部解析 / 全部不解析 | CSV/JSON 采集时格式化，EVTX 等原始文件 GUI 端单次解析 |
| 双工具分离 | 一体化平台 | 职责清晰，可独立演进 |
| 静态 manifest | 动态查询 | compile 时确定映射，运行时零配置 |
| 扁平 module | 层级 module | 简单、确定的命名 |
| 扩展名推断 | 显式 format | 去掉冗余字段 |

## 四、适用场景

**最佳场景：** 多台机器批量采集 → 离线移交 → 分析员集中查看

```
应急响应：10 台机器，每台跑一次 toolbox collect → ZIP → 分析员一台台看
定期巡检：100 台机器，每周跑一次 → 存档 → 审计时调出查看
远程协助：下载采集包 → 发送 → 分析员拖入 GUI
```

**不适用的场景：** 实时端点监控、大规模持续狩猎、文件级深度取证分析

## 五、项目目标

**P0（已设计）：** 完成系统取证核心模块（进程/网络/日志/启动项/服务/驱动/文件系统/注册表/软件信息），实现一条龙采集→查看的闭环。

**P1（已设计）：** 查询增强（EventID/Provider/用户筛选）、Scheduled Task 模块。

**后续方向：** 深度执行痕迹分析（Prefetch/UserAssist/ShimCache/AmCache）、检测规则、时间线、全文搜索。

> **2026-09-18：本仓的当前主线已不是上面的 P0/P1**，而是**插件化 / 算子架构重构**
> （算子化 + Operator SDK + monorepo 插件化），进展见 `docs/project-status.md`；
> Sigma 关联设计见 `docs/adr/0002-sigma-correlation-integration.md`。
