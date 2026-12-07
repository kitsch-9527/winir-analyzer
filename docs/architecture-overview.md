# system-forensics-analyzer 系统取证分析平台

> ⚠️ **设计阶段存档（2026-06 批次）** —— 顶层设计，**跨 toolBoxCli(Go) 与本仓两个项目**，多处与现仓库不符：
> 前端写 **SolidJS**（现为 React 18 + Vite）、"33 个显示模块"（现为 10 个 render 值）、`module` 路由
> （现为 `render` 路由）、`manifest.json` 是 compile 期静态解释（现为 collect 期 `report.json`，含运行统计）。
> 其「一、理念」与 `docs/philosophy.md` 同源——**本仓工程理念见 `PHILOSOPHY.md`**（两者层次不同：
> 那份讲系统层产品取舍，这份讲本仓工程）。
>
> **本仓权威入口**：`CLAUDE.md` / `CONTEXT.md` / `docs/constraints.md` / `docs/project-status.md` / `docs/adr/`。
> 保留本文档是为了留存两项目契约的推演过程，**不要照它改代码**。

> 顶层架构设计 · 2026-06-04
> 参与项目：[toolBoxCli](E:\Code\go\toolBoxCli)（Go 采集器） + [hotech-analyzer-gui](E:\code\rust\hotech-analyzer-gui)（SolidJS 取证分析工作台）

## 一、理念

### 要解决什么问题

安全事件响应中，分析员需要在多台机器上快速采集系统证据并集中分析。传统做法是手写 BAT/PowerShell 脚本，每次结果格式不统一，每个脚本逻辑重复，分析工具各自为战。

### 解决思路

两个工具，一个合同。

**工具 A（toolBoxCli）** — 定义采集意图，在机器上执行，产出标准化证据包。
**工具 B（hotech-analyzer-gui）** — 读取证据包，按模块渲染，供分析员浏览。

**合同（manifest.json）** — 采集端在 compile 阶段生成，描述"证据包里每个文件用什么 GUI 模块查看"。

关键设计选择：
- **GUI 不碰采集逻辑**——不读 TOML、不猜文件名、不关心 collector 是什么
- **采集端不管展示形态**——不写 CSS、不定义列宽、不说"这是表格还是树"
- **manifest 是静态的**——在 compile 时生成，不含运行时信息（文件大小、行数等）
- **一个文件只给一个模块**——没有"同一个 json 被两个模块过滤"的共享逻辑

### 数据流

```
运维/分析员编写 TOML 配置（描述要采集什么）
    │
    ▼
toolbox compile ───→ flat.toml         执行器用的扁平配置
                    └── manifest.json   GUI 用的文件→模块映射表
    │
    ▼
toolbox collect flat.toml ───→ output.zip
                                ├── manifest.json
                                ├── system/sysinfo.json
                                ├── process/list.csv
                                ├── autorun/logon.csv
                                ├── autorun/service.csv
                                ├── net/ports.csv
                                ├── event/System.evtx
                                ├── software/hrcenter/overview.json
                                └── ...
    │
    ▼
GUI 解压 output.zip → 读 manifest.json → 按 module 路由到组件 → 渲染
```

---

## 二、toolBoxCli — 采集器

### 2.1 角色定位

Windows 系统取证采集工具，两种工作模式：

| 模式 | 用途 | 使用者 |
|------|------|--------|
| CLI 命令行 | 交互式查看（ps list、net ports、autorun logon） | 直接操作系统的工程师 |
| 配置驱动（collect） | 自动化采集，产出标准化证据包 | 运维/安全团队 |

### 2.2 命令设计原则

**最小粒度**——一个 CLI 子命令产出一个文件，对应一个 module。

| 功能域 | 子命令 | 产出文件 | 对应 module |
|--------|--------|---------|-------------|
| 系统 | `system info` | `system/sysinfo.json` | `system-info` |
| 进程 | `process list` | `process/list.csv` | `process-tree` |
| 进程 | `process pid <pid>` | `process/detail_<pid>.json` | `process-detail` |
| 网络 | `net ports` | `net/ports.csv` | `net-ports` |
| 网络 | `net wfp` | `net/wfp.csv` | `net-wfp` |
| 网络 | `net if` | `net/interfaces.csv` | `net-if` |
| 网络 | `net route` | `net/routes.csv` | `net-route` |
| 驱动 | `drv list` | `drv/list.csv` | `driver-list` |
| 服务 | `svc list` | `svc/list.csv` | `service-list` |
| 计划任务 | `task list` | `task/list.csv` | `scheduled-task` |
| 文件 | `fs tree <path>` | `fs/tree.json` | `file-tree` |
| 文件 | `fs list <path>` | `fs/list.csv` | `file-list` |
| 注册表 | `registry export <key>` | `registry/<name>.reg` | `registry-browser` |
| 启动项 | `autorun logon` | `autorun/logon.csv` | `autorun-logon` |
| 启动项 | `autorun service` | `autorun/service.csv` | `autorun-service` |
| 启动项 | `autorun task` | `autorun/task.csv` | `autorun-task` |
| ... | `autorun <类别>`（共 13 个） | `autorun/<类别>.csv` | `autorun-<类别>` |
| 事件日志 | `event export <type>` | `event/<type>.evtx` | `evtx` |
| 文本 | `command run` | `<output_path>` | `text-output` |
| 文本 | `file read <path>` | `<output_path>` | `text-output` |
| 软件信息 | `software info <name>` | `software/<name>/*` | `software-*` |

### 2.3 聚合命令

聚合命令是配置层的语法糖——在 `compile` 阶段展开为多个独立子步骤，`collect` 阶段通过 pipeline 逐一执行。

```
TOML:
  [[collect]]
  name = "scan-autorun"
  collector = "autorun.all"
  output_dir = "autorun/"

compile 展开为 13 个 step:
  - scan-autorun.logon      → autorun/logon.csv     (module: autorun-logon)
  - scan-autorun.service    → autorun/service.csv   (module: autorun-service)
  - scan-autorun.task       → autorun/task.csv      (module: autorun-task)
  - ...
```

pipeline 无需支持多文件输出，`CollectResult` 保持单文件模式。

### 2.4 软件信息采集器（software.info）

#### 设计意图

不是"列出所有已安装软件"，而是**针对指定软件采集其全貌**——安装信息、目录结构、配置、日志、相关进程、注册表。所有围绕一个软件的多维数据在 GUI 聚合为一个详情页。

#### TOML 配置声明

```toml
[[collect]]
name = "collect-hrcenter"
collector = "software.info"

[collect.params]
display_name = "火绒中心"

# 安装路径检测（支持多个检测方式）
[[collect.params.install_checks]]
type = "registry"
key = "HKLM\\SOFTWARE\\Huorong\\ESCenter"
value = "installpath"

# 目录采集（文件树 + 配置 + 日志）
[[collect.params.directories]]
path = "$installpath"
recursive = true          # 安装目录全量文件树
label = "安装目录"
type = "tree"

[[collect.params.directories]]
path = "$installpath/conf"
include = ["*.json", "*.ini", "*.xml"]
label = "配置"
type = "config"

[[collect.params.directories]]
path = "$installpath/Log"
include = ["*.log"]
label = "日志"
type = "text"

[[collect.params.directories]]
path = "$installpath"
include = ["VERSION"]
label = "版本信息"
type = "text"

# 相关进程
[[collect.params.processes]]
name = "DaemonCenter.exe"

[[collect.params.processes]]
name = "HipsCenter.exe"

# 注册表导出
[[collect.params.registry]]
key = "HKLM\\SOFTWARE\\Huorong"
label = "火绒注册表配置"
```

#### 产出文件

```
software/hrcenter/
├── overview.json       → module: software-overview    (版本、路径、进程摘要)
├── file-tree.json      → module: software-file-tree    (安装目录文件树)
├── config.json         → module: software-config       (配置文件内容)
├── logs.json           → module: software-logs         (日志汇总)
├── processes.csv       → module: process-tree          (复用全局进程树，group 聚合)
└── registry.reg        → module: software-registry     (注册表导出)
```

---

## 三、manifest.json — 契约

### 3.1 定位

manifest 是 **TOML 配置的解释**，而非运行结果。它在 `compile` 阶段生成，描述"这个配置模板产出的每个文件由哪个 GUI 模块渲染"。

### 3.2 结构

```json
{
  "manifest_version": 1,
  "config_name": "incident-response",
  "sources": [
    {
      "path": "system/sysinfo.json",
      "step": "check-sysinfo",
      "collector": "system.info",
      "module": "system-info"
    },
    {
      "path": "autorun/logon.csv",
      "step": "scan-autorun",
      "collector": "autorun.list",
      "module": "autorun-logon"
    },
    {
      "path": "software/hrcenter/overview.json",
      "step": "collect-hrcenter",
      "collector": "software.info",
      "module": "software-overview",
      "group": "hrcenter"
    }
  ]
}
```

### 3.3 字段说明

| 字段 | 必填 | 类型 | 意义 | 消费者 |
|------|------|------|------|--------|
| `path` | 是 | string | ZIP 内相对路径 | GUI |
| `module` | 是 | string | GUI 渲染模块名 | GUI（路由核心） |
| `step` | 否 | string | TOML 中的步骤名 | 人类 debug |
| `collector` | 否 | string | 采集器名 | 人类 debug |
| `group` | 否 | string | 聚合分组 ID | GUI（多 tab 详情页） |

### 3.4 核心规则

1. 一个文件只对应一个 module
2. paths 是 ZIP 内相对路径，GUI 解压后拼接 root 即可
3. 变量解析在 compile 阶段完成，GUI 不承担
4. manifest 不含运行信息（文件大小、行数），只描述映射
5. 格式由扩展名推断（.csv → 表格，.json → JSON，.evtx → EVTX，.reg → 文本）

### 3.5 group 机制

多条 source 有相同 `group` 值时，GUI 将它们聚合为一个多 tab 页面。没有 group 的 source 各自独立出现在导航中。

示例：group `"hrcenter"` 聚合 6 个 source 为一个"火绒中心"详情页。

---

## 四、hotech-analyzer-gui — 取证分析工作台

### 4.1 角色定位

GUI 是证据包的**浏览分析工具**，不是采集配置的编辑器。

- 输入：toolBoxCli 产出的 ZIP 包（含 manifest.json）
- 输出：浏览、搜索、过滤、详情查看，不修改数据
- 架构：manifest 驱动的路由，不硬编码任何文件路径

### 4.2 模块总表（P0 + P1，共 33 个）

#### 系统
| module | 显示形态 |
|--------|---------|
| `system-info` | KV 卡片 |

#### 进程
| module | 显示形态 |
|--------|---------|
| `process-tree` | 树（父子层级，点击显示详情） |
| `process-detail` | 详情页（KV + 子表：模块/网络/权限） |

#### 启动项（13 个独立表格）
`autorun-logon` | `autorun-service` | `autorun-task` | `autorun-explorer` | `autorun-sidebar` | `autorun-bootexecute` | `autorun-imagehijack` | `autorun-appinit` | `autorun-lsa` | `autorun-wmi` | `autorun-office` | `autorun-codec` | `autorun-protocol`

#### 计划任务
| module | 显示形态 |
|--------|---------|
| `scheduled-task` | 表格 |

#### 事件日志
| module | 显示形态 |
|--------|---------|
| `evtx` | 专用查看器 |

#### 网络
`net-ports` · `net-wfp` · `net-if` · `net-route`（全为表格）

#### 服务 & 驱动
`service-list`（表格）· `driver-list`（表格）

#### 文件系统
`file-tree`（树）· `file-list`（表格）

#### 注册表
`registry-browser`（树 + 值查看）

#### 文本输出
| module | 显示形态 |
|--------|---------|
| `text-output` | 文本查看器 |

#### 软件信息（聚合页）
`software-overview`（摘要卡片）· `software-file-tree`（树）· `software-config`（文本）· `software-logs`（文本）· `software-registry`（文本）

进程数据复用全局 `process-tree`。

### 4.3 架构设计原则

1. **manifest 是唯一入口** — 启动时读取 manifest，遍历 sources 构建导航
2. **模块注册表** — `moduleId → React/Solid 组件` 的映射，新增 module 只需注册组件，不动路由
3. **group 聚合** — 按 group 字段将多个 source 聚合同一个页面视图
4. **格式适配器** — 按扩展名选择解析器（CSV 解析器 / JSON 解析器 / EVTX 适配器 / 文本查看器）
5. **只读** — 任何数据不会被修改，分析员的操作（排序、过滤、搜索）只影响本地视图

---

## 五、文件格式约定

### 5.1 格式推断

| 扩展名 | 解析方式 | 适用模块 |
|--------|---------|---------|
| `.csv` | UTF-8 BOM + RFC 4180 | 表格类 |
| `.json` | JSON.parse | 树、KV 卡片、详情页 |
| `.evtx` | EVTX API | 事件日志 |
| `.txt` `.log` | 文本查看器 | text-output |
| `.reg` | 文本查看器 | software-registry |

### 5.2 JSON 结构约定

**表格类（当使用 JSON 而非 CSV 时）：**
```json
[
  { "Name": "svchost.exe", "Pid": 1234, "CpuUsage": 0.5 },
  { "Name": "explorer.exe", "Pid": 5678, "CpuUsage": 1.2 }
]
```

**树结构：**
```json
{
  "name": "root",
  "size": 0,
  "children": [
    { "name": "file.txt", "size": 1024 },
    {
      "name": "subdir",
      "size": 0,
      "children": [ ... ]
    }
  ]
}
```

**KV 卡片：**
```json
{
  "OSName": "Windows 10 Pro",
  "OSVersion": "10.0.19044",
  "ProcessorCount": 8,
  "TotalPhysicalMemMB": 16384
}
```

**详情页（对象 + 子表）：**
```json
{
  "basic": {
    "Name": "svchost.exe",
    "Pid": 1234,
    "Path": "C:\\Windows\\System32\\svchost.exe"
  },
  "sections": [
    { "label": "模块", "data": [] },
    { "label": "网络", "data": [] },
    { "label": "权限", "data": [] }
  ]
}
```

---

## 六、项目分工

| 层 | 职责 | 不做什么 |
|----|------|---------|
| **toolBoxCli** | 定义采集器、执行采集、产出文件、生成 manifest.json | 不关心 GUI 如何渲染、不定义界面布局 |
| **manifest.json** | 描述 path → module 映射 | 不含样式信息、列定义、运行统计数据 |
| **hotech-analyzer-gui** | 读 manifest → 按 module 路由到组件 → 渲染数据 | 不碰 TOML 配置、不硬编码路径规则、不修改数据 |

## 七、后续设计项

### ✅ 已完成
1. toolBoxCli 侧：`OutputSchema` 接口（每个 collector 声明产出文件列表 + 扩展名）→ `docs/output-schema-interface.md`
2. toolBoxCli 侧：`compile` 命令的 manifest 生成逻辑 → `docs/output-schema-interface.md`
3. toolBoxCli 侧：聚合命令在 compile 层的展开规则（`StepExpander` 接口）→ `docs/output-schema-interface.md`

### ⬜ 待推进
4. GUI 侧：模块注册表（module-id → 组件）
5. GUI 侧：group 聚合视图的组件架构
6. GUI 侧：格式适配器（CSV/JSON/EVTX/文本）的统一接口
