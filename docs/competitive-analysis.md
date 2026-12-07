# 竞品分析与优劣势说明

> 2026-06-05

---

## 一、全景：四类工具

| 类别 | 代表工具 | 与本项目的关系 |
|------|---------|---------------|
| 采集工具（CLI） | KAPE、CyLR | **最直接的竞品**——同属"采集端" |
| 采集+分析一体化 | Velociraptor | **不同架构路线**——服务器-客户端 vs 离线双工具 |
| 分析平台（GUI） | Autopsy、Magnet Axiom、Cyber Triage | **功能互补**——深度分析重叠少 |
| 日志专用工具 | Hayabusa、Chainsaw | **局部重叠**——evtx 模块的能力子集 |

---

## 二、逐类分析

### 2.1 采集工具：KAPE

[KAPE](https://www.kroll.com/en/services/cyber-risk/incident-response-litigation-support/kape)（Kroll Artifact Parser and Extractor）是目前最主流的 Windows 取证采集工具。

| 维度 | KAPE | toolBoxCli |
|------|------|-----------|
| 配置 | `.tkape`（YAML）定义文件路径和 glob 模式 | TOML 定义采集步骤，extends 链继承 |
| 产出 | 原样拷贝文件到输出目录 | 格式化后输出（CSV/JSON/EVTX） |
| manifest | 无 | compile 阶段生成 manifest.json |
| 命令粒度 | 按 target 分组（如 `BasicCollection`、`Execution`） | 最小粒度，每个子命令对应一个 module |
| 数据格式 | 不格式化，只拷贝 | CSV（表格）+ JSON（树/KV/详情页）+ EVTX |
| 聚合 | 无"聚合命令"概念 | compile 展开聚合命令为子步骤 |

**KAPE 的优势：**
- 社区维护的 KapeFiles 仓库（数千个 target 定义）
- 成熟的生态和用户群
- 支持 VSS（卷影副本）文件复制

**KAPE 没有而 toolBoxCli 有的：**
- **compile/collect 分离 + manifest 生成** — 采集端产出的 ZIP 自带"说明书"，GUI 零配置理解包结构
- **输出即消费** — 采集时格式化，GUI 无需二次解析
- **最小粒度子命令** — 每个文件对应一个独立 collector，可单独测试和调用

### 2.2 采集工具：CyLR

[CyLR](https://github.com/HuntsmanSec/CyLR) 是开源的活体响应采集工具。

| 维度 | CyLR | toolBoxCli |
|------|------|-----------|
| 配置 | 无配置，内置固定采集集 | TOML 配置，可定制 extends |
| 输出 | ZIP（原样文件） | ZIP（结构化数据 + manifest） |
| 自定义 | 不支持 | 完全可定制，每步可独立配置 |

**结论：** CyLR 简单但不可定制，适合"采了就跑"的场景。toolBoxCli 在灵活性上全面领先。

### 2.3 采集+分析一体化：Velociraptor

[Velociraptor](https://docs.velociraptor.app/) 是目前技术最先进的取证工具之一。

| 维度 | Velociraptor | 本项目 |
|------|-------------|--------|
| 架构 | 服务器-客户端（长期 Agent） | 离线双工具（CLI 采集 → GUI 分析） |
| 查询语言 | VQL（强大的查询能力） | 无，当前设计仅做浏览 |
| 远程能力 | Agent 管理上千台机器 | 无远程能力（手动移交 ZIP） |
| 学习曲线 | 高（VQL + 服务器部署 + 证书配置） | 低（CLI 跑一个命令） |
| 分析深度 | VQL 可查询任意数据 | 限于预设的 33 个展示模块 |
| 社区生态 | Artifact Exchange（上千个 artifact） | 新项目，从零开始 |

**Velociraptor 的优势：**
- 企业级远程管理能力
- 强大的 VQL 查询引擎
- 活跃的开源社区

**本项目 vs Velociraptor 的差异：**
- **离线场景优势** — Velociraptor 需要服务器 + 客户端网络可达。本项目的 ZIP 移交模式在内网隔离、离线场景天然适配
- **上手成本优势** — "跑一个命令 → 拖入 GUI" 比部署 Velociraptor 简单得多
- **Velociraptor 有的但我们没有的** — 远程 Agent、实时查询、VQL 引擎、大规模并发

### 2.4 分析平台：Autopsy

[Autopsy](https://www.autopsy.com/) 是开源数字取证分析平台。

| 维度 | Autopsy | hotech-analyzer-gui |
|------|---------|-------------------|
| 输入 | 磁盘镜像 / 原始文件目录 | ZIP + manifest.json |
| 分析引擎 | Ingest Module（自定义 Java 插件） | module 注册表（manifest 路由） |
| 数据解析 | 从原始二进制解析（MFT、注册表 hive、EVTX） | 读取已格式化数据（CSV/JSON） |
| 覆盖范围 | 文件系统、注册表、邮件、浏览器、手机 | 系统取证（进程/网络/日志/注册表/启动项） |
| 深度分析 | 文件雕刻、关键字索引、YARA、哈希比对 | 当前仅做展示，无深度分析 |
| 在线协作 | 多用户 | 单机 |

**Autopsy 有而本项目没有的：**
- **深度执行痕迹分析**：Prefetch、UserAssist、ShimCache、AmCache、BAM/DAM、SRUM — Autopsy 能从原始注册表/文件系统解析这些证据源
- **用户行为痕迹**：ShellBags、RecentDocs、Jump Lists、TypedPaths、OpenSaveMRU
- **外部设备痕迹**：USBSTOR、MountedDevices、Wi-Fi 网络历史
- **搜索与检测**：Apach Solr 全文索引、YARA 规则扫描、NSRL 哈希集比对
- **文件级分析**：文件雕刻、EXIF 元数据、文档解析
- **时间线**：跨证据源时间线重建
- **取证工作流**：标签、标记、报告生成

### 2.5 分析平台：Magnet Axiom / Cyber Triage

Magnet Axiom 和 Cyber Triage 是商业取证分析工具。

| 维度 | Magnet Axiom | 本项目 |
|------|-------------|--------|
| 许可证 | 商业（昂贵） | 开源 |
| 覆盖范围 | 手机、云端、计算机、IoT 全品类 | Windows 系统取证 |
| 分析能力 | AI 辅助分析、自动分类、评分（Cyber Triage） | 手动浏览 |
| 报告 | 自动生成法庭证据报告 | 无 |

**差距：** 商业工具在功能深度、用户体验、覆盖范围、合规支持上全面领先，但成本高。开源竞品是 Autopsy。

### 2.6 日志专用工具：Hayabusa / Chainsaw

[Hayabusa](https://github.com/Yamato-Security/hayabusa) 和 [Chainsaw](https://github.com/WithSecureLabs/chainsaw) 是专精 EVTX 分析的工具。

| 维度 | Hayabusa / Chainsaw | 本项目的 evtx 模块 |
|------|---------------------|-------------------|
| 范围 | EVTX 专项分析 | EVTX 是 33 个模块之一 |
| 检测规则 | Sigma 规则匹配 | 无（仅有 anomaly_hint） |
| 输出 | 终端表格/CSV/JSONL | GUI 可视化 |
| 分析方式 | 规则驱动告警 | 手动浏览 + 过滤 |

**Hayabusa 有而本项目没有的：**
- 1000+ Sigma 检测规则
- 规则驱动的告警和评分
- 跨事件关联分析

---

## 三、核心差异化

### ✅ 本项目独有（竞品没有的）

| 特性 | 说明 |
|------|------|
| **compile/collect 分离 + manifest 生成** | 采集端产出附带"说明书"，GUI 零配置理解包结构 |
| **采集时格式化，不重复解析** | 机器上就近格式化，GUI 只渲染——批量场景效率优势 |
| **最小粒度子命令** | 每个子命令 = 一个文件 = 一个 module，粒度精确可测 |
| **扁平 module 名 + group 聚合** | 简单、确定、可组合的模块体系 |
| **ZIP 移交模式** | 离线场景、内网隔离场景天然适配 |
| **两工具一个合同** | 职责严格分离，各自独立演进 |

### ⚠️ 本项目没有（竞品有的）

| 缺失能力 | 竞品 | 影响评估 |
|---------|------|---------|
| **远程 Agent 管理** | Velociraptor | P0 不需要，但长期差距 |
| **VQL 查询引擎** | Velociraptor | 当前设计无查询语言，仅有预设过滤 |
| **深度执行痕迹分析** | Autopsy | 未设计（暂不讨论） |
| **用户行为痕迹** | Autopsy | 未设计（暂不讨论） |
| **Sigma 检测规则** | Hayabusa | P1 考虑 |
| **全文搜索** | Autopsy（Solr） | P2 考虑 |
| **时间线重建** | Autopsy / Plaso | P2 考虑 |
| **文件级分析** | Autopsy | 不在路线图 |
| **报告生成** | Magnet Axiom | 不在路线图 |

---

## 四、项目定位

```
                    Velociraptor  ← 功能最全，复杂度最高
                      │
          Autopsy / Magnet Axiom  ← 深度分析平台
                      │
         KAPE + EZ Tools ← 标准采集管线
                      │
     ★ 本项目           ← 极简：CLI 采 → ZIP 搬 → GUI 看
```

**不是：** Velociraptor 的替代品、Autopsy 的替代品、Hayabusa 的替代品。

**是：** 填补"采集→移交→浏览"全流程空白的轻量级平台。竞品要么只采不看（KAPE），要么只看不采（Autopsy）且需要原始镜像，要么太重（Velociraptor 需要服务器）。

## 五、竞品对比总表

| 特性 | KAPE | Velociraptor | Autopsy | Hayabusa | **本项目** |
|------|------|-------------|---------|----------|-----------|
| 采集 | ✅ | ✅ | ❌ | ❌ | **✅** |
| 分析 GUI | ❌ | ✅ Web | ✅ Desktop | ❌ CLI | **✅** |
| 远程管理 | ❌ | ✅ | ❌ | ❌ | **❌** |
| compile/manifest | ❌ | ❌ | ❌ | ❌ | **✅** |
| 离线 ZIP 移交 | ✅ | ✅ | ✅ 导入 | ❌ | **✅** |
| **采集时格式化\*** | ❌ | ❌ | ❌ | ❌ | **✅** |
| Sigma 规则 | ❌ | ❌ | ❌ | ✅ | **❌** |
| 深度文件分析 | ❌ | ❌ | ✅ | ❌ | **❌** |
| 学习成本 | 中 | 高 | 中 | 中 | **低** |
| 许可 | 免费 | 开源 | 开源 | 开源 | **开源** |

> \* 采集时格式化是指导原则。CSV/JSON 在 toolsBoxCli 端格式化，GUI 直接渲染。EVTX 等二进制格式采集原始文件，GUI 端 Rust 层单次解析（不重复扫文件）。

## 六、项目路线图建议

```
Phase 1（当前设计）
  ├── 完成 33 个模块的全链路原型
  ├── toolBoxCli 重构：OutputSchema + StepExpander 接口
  ├── GUI 重构：manifest 驱动路由 + 模块注册表
  └── EVTX 查询增强（EventID/Provider/用户筛选）

Phase 2
  ├── 搜索增强：跨模块全文搜索
  ├── 检测规则：内置告警规则（登录爆破、服务安装、日志清除）
  ├── 时间线：跨模块时间轴
  └── 深度执行痕迹（Prefetch / AmCache 选一个验证）

Phase 3
  ├── 用户行为痕迹（ShellBags / RecentDocs）
  ├── YARA 规则集成
  ├── 报告生成
  └──（观望）远程采集调度
```
