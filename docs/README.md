# system-forensics-analyzer

> ⚠️ **设计阶段存档（2026-06 批次）—— 本文档不是本仓的文档索引。** 它描述的是"toolBoxCli(Go) + GUI"两项目
> 的**当时**设计，与现仓库不符：前端早已不是 **SolidJS**（现为 React 18 + Vite）、路由键早已不是 `module`
> （现为 `render`）、"33 个显示模块"现为 `apps/gui/src/renderers/renderers.json` 里的 10 个 render 值、
> `manifest.json` 现为 `report.json` 且**含运行统计**。
>
> **本仓权威入口**：`CLAUDE.md`（开发规范与仓库结构）、`CONTEXT.md`（术语）、`docs/constraints.md`（C1-C8）、
> `PHILOSOPHY.md`（工程理念）、`docs/project-status.md`（当前主线）、`docs/adr/`（决策）。
> 设计文档的**当前**版本请从 `docs/report-json.md`（report.json 消费规范）与 `docs/architecture-overview.md` 起读。
>
> 保留本文档是为了留存两项目契约的推演过程，**不要照它改代码**。

> Windows 系统取证采集与分析平台
>
> 参与项目：[toolBoxCli](E:\Code\go\toolBoxCli)（Go 采集器） + [hotech-analyzer-gui](.)（SolidJS 取证分析工作台）

---

## 一句话

**在机器上跑一个命令，产出一个 ZIP，拖进 GUI 就看。**

---

## 架构

```
 ┌──────────────┐     ┌─────────────┐     ┌──────────────────┐
 │   TOML 配置   │ ──→ │ toolBoxCli  │ ──→ │    output.zip    │
 │  (采集意图)    │     │ compile +   │     │  ├─ manifest.json│
 │              │     │ collect     │     │  ├─ sysinfo.json  │
 │              │     │             │     │  ├─ ports.csv     │
 │              │     │             │     │  ├─ System.evtx   │
 │              │     │             │     │  └─ ...           │
 └──────────────┘     └─────────────┘     └────────┬─────────┘
                                                   │ 拖入
                                                   ▼
                                          ┌──────────────────┐
                                          │ hotech-analyzer-  │
                                          │ gui              │
                                          │ 读 manifest →    │
                                          │ 按 module 渲染    │
                                          └──────────────────┘
```

**核心契约——manifest.json：**

```json
{ "path": "net/ports.csv", "step": "check-network", "collector": "network.ports", "module": "net-ports" }
```

- `path` → 数据在哪
- `module` → 谁来渲染
- GUI 只认这两行，不碰 TOML，不猜路径

---

## 两个项目

### toolBoxCli（Go）

Windows 系统取证采集工具。两种工作模式：

| 模式 | 用法 | 用途 |
|------|------|------|
| CLI | `toolbox ps list`、`toolbox net ports` | 交互式查看 |
| 配置驱动 | `toolbox collect config.toml` | 自动化采集，产出证据包 |

**命令设计：最小粒度**——每个子命令产出一个文件、对应一个 GUI 模块。

```bash
toolbox autorun logon      → autorun/logon.csv   → module: autorun-logon
toolbox autorun service    → autorun/service.csv → module: autorun-service
toolbox net ports          → net/ports.csv       → module: net-ports
```

聚合命令（如 `toolbox autorun`）在 compile 阶段展开为子步骤，pipeline 保持单文件输出。

### hotech-analyzer-gui（SolidJS + Tauri）

拖入 ZIP 包即可查看。架构：**manifest 驱动路由**，不硬编码任何文件路径。

```
GUI 启动 → 读 manifest.json → 遍历 sources
  ├── 无 group → 单条导航
  └── 有 group → 聚合为多 tab 详情页
```

---

## 33 个显示模块（P0 + P1）

| 分类 | 模块 | 形态 |
|------|------|------|
| 系统 | system-info | KV 卡片 |
| 进程 | process-tree, process-detail | 树 + 详情页 |
| 启动项 | autorun-logon/service/task/explorer/sidebar/bootexecute/imagehijack/appinit/lsa/wmi/office/codec/protocol | 表格 × 13 |
| 计划任务 | scheduled-task | 表格 |
| 事件日志 | evtx | 专用查看器 |
| 网络 | net-ports, net-wfp, net-if, net-route | 表格 × 4 |
| 服务 & 驱动 | service-list, driver-list | 表格 × 2 |
| 文件系统 | file-tree, file-list | 树 + 表格 |
| 注册表 | registry-browser | 树 + 值查看 |
| 文本输出 | text-output | 文本查看器 |
| 软件信息 | software-overview, software-file-tree, software-config, software-logs, software-registry | 聚合详情页 |

---

## 核心设计决策

| 决策 | 结论 |
|------|------|
| manifest 定位 | TOML 配置的解释，compile 阶段生成 |
| 文件→模块 | 一个文件只对应一个 module，不共享 |
| 模块名 | 扁平，无层级 |
| 聚合页 | `group` 字段实现多 source 聚合 |
| 聚合命令 | compile 层展开为 N 个子步骤 |
| 格式推断 | 扩展名：`.csv` → CSV，`.json` → JSON，`.evtx` → EVTX，`.txt`/`.log`/`.reg` → 文本 |
| 软件信息 | 声明式配置，group 聚合为一个详情页 |

---

## 文件格式约定

| 扩展名 | 解析方式 | 适用模块 |
|--------|---------|---------|
| `.csv` | UTF-8 BOM + RFC 4180 | 表格类 |
| `.json` | JSON.parse | 树、KV 卡片、详情页 |
| `.evtx` | EVTX API | 事件日志 |
| `.txt` `.log` | 文本查看器 | text-output |
| `.reg` | 文本查看器 | software-registry |

---

## 设计文档索引

| 文档 | 内容 |
|------|------|
| [架构总览](architecture-overview.md) | 完整架构、理念、模块表、数据格式 |
| [Manifest 规范](manifest-driven-architecture.md) | manifest.json 结构与规则 |
| [OutputSchema 接口](output-schema-interface.md) | 采集器输出声明 + 聚合命令展开 |

---

## 涉及项目

- [toolBoxCli](E:\Code\go\toolBoxCli) — Go 采集器（需重构以适配本设计）
- [hotech-analyzer-gui](.) — SolidJS + Tauri GUI（需重构以适配本设计）
