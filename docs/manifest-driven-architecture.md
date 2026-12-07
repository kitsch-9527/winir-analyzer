# Manifest 驱动的通用可视化架构

> ⚠️ **设计阶段存档（2026-06-04 批次）** —— 跨 toolBoxCli(Go) 与本仓的**系统层**顶层设计，多处与现仓库
> 不符：前端**不再是 SolidJS**（现为 React 18 + Vite）；`manifest.json` 现为 `report.json`（collect 期产物，
> **含运行统计**）；路由键已明确为 `render`（`module` 是分类而非路由键）。
> 现行规范见 `docs/report-json.md`；本仓权威入口见 `CLAUDE.md` / `CONTEXT.md` / `docs/constraints.md`。
> 保留它是为了留存"两工具一个合同"的推演，**不要照它改代码**。

> 2026-06-04 · 顶层设计 v2（grill-me 后定稿）
> 参与项目：toolBoxCli（Go 采集器） + hotech-analyzer-gui（SolidJS 取证分析工作台）

## 概述

`toolBoxCli` 采集器根据 TOML 配置采集系统数据 → `hotech-analyzer-gui` 可视化的桥梁是 **manifest.json**。

manifest 是 **TOML 配置的解释**，在 `toolbox compile` 阶段同步生成，描述"这个配置模板产出的每个文件应该由哪个 GUI 模块渲染"。

GUI **只读 manifest.json**，不碰 TOML，不猜路径规则。

## 流程

```text
TOML 配置（运维编写，描述采集意图）
  │
  ├─→ toolbox compile ──→ single.toml        ← 给执行器用
  │                      └─ manifest.json     ← 给 GUI 用（唯一入口）
  │
  ├─→ toolbox collect single.toml ──→ output.zip
  │                                    （manifest.json + 数据文件）
  │
  └─→ GUI 解压 output.zip
        │
        ├── 读 manifest.json
        ├── 按 path 找数据文件
        └── 按 module 路由到对应组件渲染
```

## 核心原则

1. **一个 step 产出 N 个文件**，每个文件对应一个 module
2. **一个文件只属于一个 module**，不跨 module 共享
3. **manifest 只描述映射关系**（path → module），不描述样式
4. **manifest 在 compile 阶段生成**，是 TOML 配置的解释而非运行结果
5. **GUI 只看 manifest.json**，不碰 TOML、不猜文件名规则
6. 路径是 ZIP 内相对路径，GUI 解压后拼接 root 即可
7. 变量解析在 compile 阶段完成，GUI 不承担
8. **格式由扩展名推断**：`.csv` → 表格（CSV 解析）、`.json` → JSON 解析（含对象/数组/树/文本）、`.evtx` → EVTX 解析。manifest 不含 format 字段

## manifest.json 结构

```json
{
  "manifest_version": 1,
  "config_name": "incident-response",
  "sources": [
    { "path": "system/sysinfo.json", "step": "check-sysinfo", "collector": "system.info", "module": "system-info" },
    { "path": "process/list.json", "step": "list-process", "collector": "process.list", "module": "process-tree" },
    { "path": "process/detail.json", "step": "collect-process-detail", "collector": "process.detail", "module": "process-detail" },

    { "path": "autorun/logon.json", "step": "scan-autorun", "collector": "autorun.list", "module": "autorun-logon" },
    { "path": "autorun/service.json", "step": "scan-autorun", "collector": "autorun.list", "module": "autorun-service" },
    { "path": "autorun/task.json", "step": "scan-autorun", "collector": "autorun.list", "module": "autorun-task" },

    { "path": "net/ports.json", "step": "check-network", "collector": "network.ports", "module": "net-ports" },
    { "path": "net/wfp.json", "step": "check-network", "collector": "network.wfp", "module": "net-wfp" },
    { "path": "net/interfaces.json", "step": "check-network", "collector": "network.if", "module": "net-if" },
    { "path": "net/routes.json", "step": "check-network", "collector": "network.route", "module": "net-route" },

    { "path": "svc/list.json", "step": "list-services", "collector": "svc.list", "module": "service-list" },
    { "path": "drv/list.json", "step": "list-drivers", "collector": "driver.list", "module": "driver-list" },
    { "path": "task/list.json", "step": "list-tasks", "collector": "task.list", "module": "scheduled-task" },

    { "path": "event/System.evtx", "step": "export-eventlog", "collector": "eventlog.export", "module": "evtx" },
    { "path": "event/Application.evtx", "step": "export-eventlog", "collector": "eventlog.export", "module": "evtx" },
    { "path": "event/Security.evtx", "step": "export-eventlog", "collector": "eventlog.export", "module": "evtx" },

    { "path": "fs/tree.json", "step": "scan-filesystem", "collector": "filesystem.tree", "module": "file-tree" },
    { "path": "fs/list.json", "step": "scan-filesystem", "collector": "filesystem.list", "module": "file-list" },

    { "path": "registry/hklm.json", "step": "dump-registry", "collector": "registry.export", "module": "registry-browser" },

    { "path": "software/hrcenter/overview.json", "step": "collect-hrcenter", "collector": "software.info", "module": "software-overview", "group": "hrcenter" },
    { "path": "software/hrcenter/file-tree.json", "step": "collect-hrcenter", "collector": "software.info", "module": "software-file-tree", "group": "hrcenter" },
    { "path": "software/hrcenter/config.json", "step": "collect-hrcenter", "collector": "software.info", "module": "software-config", "group": "hrcenter" },
    { "path": "software/hrcenter/logs.json", "step": "collect-hrcenter", "collector": "software.info", "module": "software-logs", "group": "hrcenter" },
    { "path": "software/hrcenter/processes.json", "step": "collect-hrcenter", "collector": "software.info", "module": "process-tree", "group": "hrcenter" },
    { "path": "software/hrcenter/registry.reg", "step": "collect-hrcenter", "collector": "software.info", "module": "software-registry", "group": "hrcenter" }
  ]
}
```

### 字段说明

| 字段 | 必填 | 意义 | 消费者 |
|------|------|------|--------|
| `path` | 是 | ZIP 内相对路径 | GUI |
| `module` | 是 | GUI 渲染模块名 | GUI（路由核心） |
| `step` | 否 | TOML 中的步骤名 | 人类 debug |
| `collector` | 否 | 采集器名 | 人类 debug |
| `group` | 否 | 聚合分组 ID | GUI（软件详情页等聚合视图） |

### group 机制

当 GUI 发现多条 source 有相同的 `group` 值，将它们聚合为一个多 tab 详情页。没有 `group` 的 source 各自独立出现在导航中。

示例：group `"hrcenter"` 聚合了 overview、file-tree、config、logs、process-tree、registry 六个 source，GUI 渲染为一个"火绒中心"详情页，内部 tab 切换。

## 显示模块总表（P0 + P1）

### 系统
| module | 显示形态 | 说明 |
|--------|---------|------|
| `system-info` | KV 卡片 | 系统概览（OS、硬件） |

### 进程
| module | 显示形态 | 说明 |
|--------|---------|------|
| `process-tree` | 树 | 进程父子关系，点击节点 → 详情 |
| `process-detail` | 详情页 | 选中进程后展示 KV + 子表（模块/网络/权限） |

### 启动项（13 个子模块）
`autorun-logon` · `autorun-service` · `autorun-task` · `autorun-explorer` · `autorun-sidebar` · `autorun-bootexecute` · `autorun-imagehijack` · `autorun-appinit` · `autorun-lsa` · `autorun-wmi` · `autorun-office` · `autorun-codec` · `autorun-protocol`

全部为表格形态，每个子类独立列定义。

### 计划任务
| module | 显示形态 |
|--------|---------|
| `scheduled-task` | 表格 |

### 事件日志
| module | 显示形态 |
|--------|---------|
| `evtx` | 专用查看器（频道/级别/时间线） |

### 网络
| module | 显示形态 |
|--------|---------|
| `net-ports` | 表格 |
| `net-wfp` | 表格 |
| `net-if` | 表格 |
| `net-route` | 表格 |

### 服务 & 驱动
| module | 显示形态 |
|--------|---------|
| `service-list` | 表格 |
| `driver-list` | 表格 |

### 文件系统
| module | 显示形态 |
|--------|---------|
| `file-tree` | 树 |
| `file-list` | 表格 |

### 注册表
| module | 显示形态 |
|--------|---------|
| `registry-browser` | 树 + 值查看 |

### 软件信息（聚合页，tab 切换）
软件信息采集器（`software.info`）通过声明式配置描述特定软件的采集范围，产出多个文件在 GUI 聚合。

| module | 显示形态 | 说明 |
|--------|---------|------|
| `software-overview` | 摘要卡片 | 版本、路径、组件概览 |
| `software-file-tree` | 树 | 安装目录文件树 |
| `software-config` | 文本 | 配置文件内容 |
| `software-logs` | 文本 | 日志汇总 |
| `software-registry` | 文本 | .reg 注册表导出 |

进程数据复用全局 `process-tree` 模块（通过 `group` 聚合到软件详情页内）。

## 文件格式约定

GUI 根据扩展名推断数据格式：

| 扩展名 | 解析方式 | 适用 module 形态 |
|--------|---------|----------------|
| `.csv` | UTF-8 BOM + CSV（RFC 4180） | 表格类（autorun-*, net-*, service-list, driver-list 等） |
| `.json` | JSON.parse | 树（.json）、KV 卡片（.json）、详情页（.json）、文本（.json） |
| `.evtx` | EVTX API 解析 | 事件日志 |
| `.reg` | 文本查看 | software-registry |

字符串统一 UTF-8。JSON 使用 `json.MarshalIndent(data, "", "  ")` 格式化。

## 命令设计原则

### 最小粒度

一个 CLI 子命令产出一个文件，对应一个 module。例如 autorun 拆为 13 个子命令：

```
autorun logon      → autorun/logon.json      → module: autorun-logon
autorun service    → autorun/service.json    → module: autorun-service
autorun task       → autorun/task.json       → module: autorun-task
...
```

### 聚合命令

聚合命令（如 `autorun` 不带子参数）是配置层的语法糖——compile 阶段展开为 N 个独立子步骤，每个子步骤对应一个子命令调用：

```toml
# TOML 中写
[[collect]]
name = "scan-autorun"
collector = "autorun.all"
output_dir = "autorun/"

# compile 展开为 13 个独立 step:
#   autorun logon   → autorun/logon.json
#   autorun service → autorun/service.json
#   ...
```

pipeline 无需改动，CollectResult 保持单文件输出。

## 项目分工

| 层 | 职责 | 不做什么 |
|----|------|---------|
| **toolBoxCli** | 定义采集器、产出文件、生成 manifest.json | 不关心 GUI 如何渲染 |
| **manifest.json** | 描述 path → module 映射 | 不含样式、列定义、运行统计 |
| **hotech-analyzer-gui** | 读 manifest → 按 module 路由到组件渲染 | 不碰 TOML、不猜路径规则 |

## 后续设计项

- toolBoxCli 侧：`OutputSchema` 接口定义（每个 collector 声明产出文件列表）
- toolBoxCli 侧：`compile` 命令的 manifest 生成逻辑
- GUI 侧：模块注册表（module-id → 组件）的设计
- GUI 侧：`group` 聚合视图的组件架构
