# toolBoxCli 重构计划与新设计

> 2026-06-09（v2 — 经 grill-me 定稿）
> 2026-06-09（v3 — 全部 5 Sprint 实施完成）
> 配套设计：`docs/output-schema-interface.md`（接口细节）、`docs/architecture-overview.md`（模块总表）

---

## 一、当前状态分析

### 1.1 两个二进制

| 二进制 | 构建标签 | 包含功能 |
|--------|---------|---------|
| `toolbox.exe` | 无 | 全部 CLI 命令（ps, net, drv, event, fs, svc, os, autorun...）+ 采集引擎（collect） |
| `toolbox-ls.exe` | `toolbox_ls` | compile + schema + LSP + preset + 采集引擎（collect） |

### 1.2 两套命令体系

**Collector 体系**（采集引擎用）—— `core/collectors/` 目录

| 现有 collector | module | 状态 |
|---------------|--------|------|
| system.info | system-info | ✅ 需加 OutputSchema |
| process.list | process-tree | ✅ 需加 OutputSchema |
| process.detail | process-detail | ✅ 需加 OutputSchema |
| process.find | process-tree（复用） | ✅ 需加 OutputSchema |
| network.ports | net-ports | ✅ 需加 OutputSchema |
| network.wfp | net-wfp | ✅ 需加 OutputSchema |
| network.if | net-if | ✅ 需加 OutputSchema |
| network.route | net-route | ✅ 需加 OutputSchema |
| driver.list | driver-list | ✅ 需加 OutputSchema |
| eventlog.export | evtx | ✅ 需加 OutputSchema |
| autorun.list | （需拆分 13 个） | ⛔ 需重构 |
| filesystem.tree | file-tree | ✅ 需加 OutputSchema |
| filesystem.list | file-list | ✅ 需加 OutputSchema |
| filesystem.find | file-list（复用） | ✅ 需加 OutputSchema |
| registry.export | registry-browser | ✅ 需加 OutputSchema |
| command.run | text-output | ✅ 需加 OutputSchema |
| file.read | text-output | ✅ 需加 OutputSchema |

**不产生可视化数据的 collector**（无 module，manifest 不出现）：

| collector | 用途 |
|-----------|------|
| zip.pack | 打包操作 |
| filesystem.copy | 文件复制操作 |
| sec.elevation | 权限检测 |
| json.read | JSON 提取工具 |

**纯 CLI 命令**（`cmd/syscmd/`，不带 `toolbox_ls` 标签，不走 collector 体系）：

| 命令 | 当前形态 | 新设计需求 |
|------|---------|-----------|
| svc list | CLI 表 | **需新建 collector**: `svc.list` → module `service-list` |
| 无 | — | **需新建 collector**: `task.list` → module `scheduled-task` |

### 1.3 当前 compile 命令

`cmd/compile.go`（仅 `toolbox_ls` 标签）：

```
读取 TOML → 解析 extends 链 → 扁平 TOML → 输出到 stdout / 加密文件
                        ↓
              当前不生成 manifest.json
```

### 1.4 当前 pipeline

```
读 TOML → 展开变量 → 逐 step 执行 → 写 output 文件
                         ↓
              一个 step 只产出一个文件
```

---

## 二、重构范围：按顺序

### Phase A：接口层（`core/common/collector/`）

**A1 — 新增 OutputSchemaProvider**

`collector.go` 同级新增：

```go
type OutputFile struct {
    Module string // GUI 模块名，如 "autorun-logon"
    Ext    string // 文件扩展名（不含点），如 "csv" / "json" / "evtx"
    Desc   string // 人类可读描述
}

type OutputSchema struct {
    Outputs []OutputFile
}

type OutputSchemaProvider interface {
    OutputSchema() OutputSchema
}
```

```go
// 注册表追加
var outputSchemaRegistry map[string]OutputSchemaProvider

func RegisterOutputSchemaProvider(p OutputSchemaProvider)
func GetOutputSchema(name string) (OutputSchema, bool)
```

**A2 — 新增 StepExpander**

软件信息等 1:N collector 使用。autorun 不需要（叶子 collector 直接注册）。

```go
type StepExpander interface {
    Expand(step pipeline.Step, vars map[string]any) ([]pipeline.Step, error)
}

func RegisterStepExpander(e StepExpander)
func GetStepExpander(name string) (StepExpander, bool)
```

**涉及文件：**
- `core/common/collector/collector.go` — 注册表扩充

**测试：** `collector_test.go` 增加注册/查找测试

**状态：** ✅ 已实现（2026-06-09）

---

### Phase B：现有 collector 加 OutputSchema（`core/collectors/`）

每个 collector 加一个方法，不涉及逻辑改动：

| 文件 | 新方法 | Module | Ext |
|------|--------|--------|-----|
| `system/info.go` | `OutputSchema()` | system-info | json |
| `process/list.go`（ListCollector） | `OutputSchema()` | process-tree | csv |
| `process/list.go`（DetailCollector） | `OutputSchema()` | process-detail | json |
| `process/list.go`（FindCollector） | `OutputSchema()` | process-tree | csv |
| `network/ports.go`（PortsCollector） | `OutputSchema()` | net-ports | csv |
| `network/ports.go`（WfpCollector） | `OutputSchema()` | net-wfp | csv |
| `network/ports.go`（IfCollector） | `OutputSchema()` | net-if | csv |
| `network/ports.go`（RouteCollector） | `OutputSchema()` | net-route | csv |
| `driver/list.go` | `OutputSchema()` | driver-list | csv |
| `event/export.go` | `OutputSchema()` | evtx | evtx |
| `filesystem/tree.go` | `OutputSchema()` | file-tree | json |
| `filesystem/list.go` | `OutputSchema()` | file-list | csv |
| `filesystem/find.go` | `OutputSchema()` | file-list | csv |
| `registry/export.go` | `OutputSchema()` | registry-browser | json |
| `command/run.go` | `OutputSchema()` | text-output | txt |
| `file/read.go` | `OutputSchema()` | text-output | txt |

**测试：** 每个 collector 的测试文件加 `TestOutputSchema`，验证 Module 和 Ext 不为空。

**状态：** ✅ 已实现（2026-06-09）

---

### Phase C：autorun 重构（`core/collectors/autorun/`）

**C1 — 拆为 13 个叶子 collector（无聚合 collector）**

```
当前：
  AutorunListCollector (autorun.list) → 扫描全部 13 类 → 单个 JSON 文件

拆为 13 个叶子（无 autorun.all，无 StepExpander）：
  AutorunLogonCollector     (autorun.logon)      → logon.csv (module: autorun-logon)
  AutorunServiceCollector   (autorun.service)     → service.csv (module: autorun-service)
  AutorunTaskCollector      (autorun.task)        → task.csv (module: autorun-task)
  AutorunExplorerCollector  (autorun.explorer)    → explorer.csv (module: autorun-explorer)
  AutorunSidebarCollector   (autorun.sidebar)     → sidebar.csv (module: autorun-sidebar)
  AutorunBootExecuteCollector (autorun.bootexecute) → bootexecute.csv (module: autorun-bootexecute)
  AutorunImageHijackCollector  (autorun.imagehijack) → imagehijack.csv (module: autorun-imagehijack)
  AutorunAppInitCollector   (autorun.appinit)     → appinit.csv (module: autorun-appinit)
  AutorunLSACollector       (autorun.lsa)         → lsa.csv (module: autorun-lsa)
  AutorunWMICollector       (autorun.wmi)         → wmi.csv (module: autorun-wmi)
  AutorunOfficeCollector    (autorun.office)      → office.csv (module: autorun-office)
  AutorunCodecCollector     (autorun.codec)       → codec.csv (module: autorun-codec)
  AutorunProtocolCollector  (autorun.protocol)    → protocol.csv (module: autorun-protocol)
```

每个叶子 collector：
- 注册 `OutputSchemaProvider` → Module `autorun-{name}`, Ext `csv`
- `Collect()` 调用现有 Scanner 的对应扫描器
- 无 `StepExpander`（无需聚合展开）

**C2 — 叶子 collector 的 Collect 实现模式**

```go
type AutorunLogonCollector struct{}

func (c *AutorunLogonCollector) Name() string { return "autorun.logon" }

func (c *AutorunLogonCollector) Collect(ctx *collector.Context, params map[string]any) (collector.CollectResult, error) {
    opts := buildOpts(params)
    scanner := &LogonScanner{}
    entries, err := scanner.Scan(context.Background(), opts)
    if err != nil {
        return collector.CollectResult{}, err
    }
    return collector.CollectResult{
        Data:    entries,
        Summary: fmt.Sprintf("%d logon entries", len(entries)),
    }, nil
}

func (c *AutorunLogonCollector) CommandSpec() collector.CommandSpec { ... }
func (c *AutorunLogonCollector) OutputSchema() OutputSchema { ... }
```

**C3 — CLI 命令注册**

`toolbox autorun` 无参数 → 显示子命令列表/帮助。
13 个子命令走通用 `BuildCommandFromSpec` 流程，`cmd_register.go` 中无 autorun 特殊处理。

**涉及文件：**
- `autorun.go` — 移除 `AutorunListCollector`，改为每个叶子单独文件（或保留在 autorun.go）
- `cmd/cmd_register.go` — 移除第 60 行的 `autorun.list` 特殊处理

**测试：** 为每个叶子 collector 加 `Collect` + `OutputSchema` 测试。

**状态：** ✅ 已实现（2026-06-09）

---

### Phase D：新 collector 创建

**D1 — svc.list（service-list 模块）** ✅ 已实现

从 `cmd/syscmd/svc.go` 提取逻辑到 collector 模式：

```go
// core/collectors/service/list.go
type ListCollector struct{}
func (c *ListCollector) Name() string { return "svc.list" }
func (c *ListCollector) OutputSchema() OutputSchema { ... }  // Module: service-list, Ext: csv
```

**D2 — task.list（scheduled-task 模块）** ✅ 已实现

纯新增，使用 Win32 COM（ITaskScheduler）枚举计划任务。
底层实现在 `wcorefx`（COM 调用），上层 collector 在 toolbox 包装。

```go
// core/collectors/task/list.go
type ListCollector struct{}
func (c *ListCollector) Name() string { return "task.list" }
func (c *ListCollector) OutputSchema() OutputSchema { ... }  // Module: scheduled-task, Ext: csv
```

**D3 — software.info（软件信息模块）** ✅ 已实现

1:N 复合 collector，使用 **StepExpander** 通用展开机制。

在 compile 阶段，`software.info` 的 `Expand()` 方法读取 TOML params 中声明的 install_checks + sub_steps，resolve 出安装路径后展开为 N 个叶子步骤。

```toml
[[collect]]
name = "collect-hrcenter"
collector = "software.info"

[collect.params]
display_name = "火绒中心"

[[collect.params.install_checks]]
type = "registry"
key = "HKLM\\SOFTWARE\\Huorong\\ESCenter"
value = "installpath"
save_as = "installpath"

[[collect.params.sub_steps]]
collector = "filesystem.tree"
params.path = "$installpath"
params.recursive = true
output = "software/hrcenter/file-tree.json"
module = "software-file-tree"
group = "hrcenter"
```

展开逻辑在 `software.info.Expand()` 中完成，compile 时执行（轻量 I/O 读注册表/文件路径）。

**涉及文件：**
- `core/collectors/software/info.go` — 含 Expand

---

### Phase E：compile 命令修改（`cmd/compile.go`）✅ 已实现

**E1 — manifest 生成逻辑**

```go
func runCompile(cmd *cobra.Command, args []string) error {
    // ... 现有 TOML compile 逻辑不变 ...

    // 新增：生成 manifest.json
    manifest := generateManifest(result, cfg)
    manifestPath := filepath.Join(filepath.Dir(absPath), "manifest.json")
    writeJSON(manifestPath, manifest)
}

func generateManifest(cfg *pipeline.Config) Manifest {
    // Phase 1: 展开聚合步骤（software.info 等）
    flatSteps := expandSteps(cfg.Steps, cfg.Variables)

    // Phase 2: 遍历叶子步骤生成 sources
    var sources []Source
    for _, step := range flatSteps {
        schema, ok := collector.GetOutputSchema(step.Collector)
        if !ok { continue }

        for _, out := range schema.Outputs {
            path := resolveOutputPath(step, out, cfg.Variables)
            sources = append(sources, Source{
                Path:      path,
                Step:      step.Name,
                Collector: step.Collector,
                Module:    out.Module,
            })
        }
    }

    return Manifest{
        ManifestVersion: 1,
        ConfigName:      cfg.Name,
        Sources:         sources,
    }
}
```

**E2 — expandSteps 辅助函数**

```go
func expandSteps(steps []pipeline.Step, vars map[string]any) []pipeline.Step {
    var flat []pipeline.Step
    for _, step := range steps {
        expander, ok := collector.GetStepExpander(step.Collector)
        if ok {
            expanded, err := expander.Expand(step, vars)
            flat = append(flat, expanded...)
        } else {
            flat = append(flat, step)
        }
    }
    return flat
}
```

**E3 — manifest 输出位置**

manifest.json 跟随 flat.toml 输出，存放于：
- 普通模式 → `{config_dir}/manifest.json`
- 加密模式 → `{config_dir}/manifest.json`（即使 .toml.enc 加密，manifest 不加密）

**涉及文件：**
- `cmd/compile.go` — 核心改动
- `cmd/manifest.go` — 新增：manifest 生成逻辑

**测试：** 集成测试验证 compile 后 manifest.json 内容正确。

---

### Phase F：pipeline 调整（`core/pipeline/run.go`）✅ 无需改动

**F1 — 当前 Files 字段使用**

`CollectResult.Files` 已存在，pipeline 的 `Run()` 函数已有注册逻辑。无需修改。

**F2 — 其他调整**

pipeline 核心逻辑无需改动——仍为单 step → 单 CollectResult → 单 output 文件。聚合展开已经在 compile 阶段完成。

---

### Phase G：CLI 命令调整 ✅ 已实现

**G1 — syscmd 命令的可选 collector 化**

`cmd/syscmd/svc.go`、`os.go`、`dns.go`、`wmi.go` 带 `!toolbox_ls` 标签。保持 CLI 命令不变（交互使用），额外添加同名 collector 供采集引擎使用。二者不冲突。

```
toolbox svc list       → syscmd 纯 CLI（终端输出）
toolbox collect ...    → 走 collector 框架（文件输出）
```

**G2 — autorun CLI 注册**

`toolbox autorun` 无子命令 → 显示帮助/子命令列表。
13 个子命令通过 `CommandSpecProvider` 自动注册，`cmd_register.go` 无 autorun 特殊处理。

---

## 三、实施顺序（依赖关系图）

```
Phase A: 接口层（OutputSchemaProvider + StepExpander）
    │
    ├──→ Phase B: 现有 collector 加 OutputSchema（无依赖）
    │
    ├──→ Phase C: autorun 13 叶子（依赖 A）
    │
    ├──→ Phase D1: svc.list（依赖 A）
    ├──→ Phase D2: task.list（依赖 A，需先完成 wcorefx COM）
    ├──→ Phase D3: software.info（依赖 A，StepExpander）
    │
    └──→ Phase E: compile manifest（依赖 B + C + D3）
    │
    └──→ Phase F: pipeline 调整（依赖 C 验证后）
    │
    └──→ Phase G: CLI 命令调整（可并行）
```

**实施状态：全部完成（2026-06-09）**

```
Sprint 1: A → B（接口 + 现有 collector 加 OutputSchema）                   ✅
Sprint 2: C（autorun 13 叶子——最大改动）                                    ✅
Sprint 3: E → D1（compile manifest + svc.list）                            ✅
Sprint 4: D2 → D3（task.list + software.info StepExpander）                ✅
Sprint 5: F + G（pipeline 调优 + CLI 调整，验证收尾）                      ✅
```

---

## 四、改动文件清单

### 新增文件

| 文件 | 内容 | Phase |
|------|------|-------|
| `core/collectors/collectors_import.go` | 新增 collector 的 import | B/D |
| `core/collectors/service/list.go` | svc.list collector | D1 |
| `core/collectors/task/list.go` | task.list collector | D2 |
| `core/collectors/software/info.go` | software.info collector（含 Expand） | D3 |
| `core/collectors/autorun/logon.go`（×13） | autorun 13 个叶子 collector | C |
| `cmd/manifest.go` | manifest 生成逻辑 | E |

### 修改文件

| 文件 | 改动 | Phase |
|------|------|-------|
| `core/common/collector/collector.go` | 注册表扩充（OutputSchemaProvider + StepExpander） | A |
| `common/collector/collector_test.go` | 新增注册/查找测试 | A |
| `core/collectors/system/info.go` | 加 OutputSchema | B |
| `core/collectors/process/list.go` | 加 OutputSchema | B |
| `core/collectors/network/ports.go` | 加 OutputSchema（4 个） | B |
| `core/collectors/driver/list.go` | 加 OutputSchema | B |
| `core/collectors/event/export.go` | 加 OutputSchema | B |
| `core/collectors/filesystem/tree.go` | 加 OutputSchema | B |
| `core/collectors/filesystem/list.go` | 加 OutputSchema | B |
| `core/collectors/filesystem/find.go` | 加 OutputSchema | B |
| `core/collectors/registry/export.go` | 加 OutputSchema | B |
| `core/collectors/command/run.go` | 加 OutputSchema | B |
| `core/collectors/file/read.go` | 加 OutputSchema | B |
| `core/collectors/autorun/autorun.go` | 重构为 13 个叶子 collector，移除 AutorunListCollector | C |
| `core/collectors/autorun/scanner.go` | 复用现有扫描器逻辑 | C |
| `core/collectors/autorun/entry.go` | 不变 | — |
| `cmd/compile.go` | manifest 生成 | E |
| `cmd/cmd_register.go` | 移除 autorun.list 特殊处理 | G2 |

---

## 五、测试计划

### 单元测试

| 测试范围 | 内容 | 数量 |
|---------|------|------|
| OutputSchema 注册/查找 | `collector_test.go` | 1 file |
| StepExpander 注册/查找 | `collector_test.go` | 1 file |
| 每个 collector 的 OutputSchema | 各 collector `_test.go` | ~20 files |
| autorun 叶子 Collector | 每个叶子 Collect + OutputSchema | 13 files |
| compile manifest 生成 | manifest 内容正确性 | 1 file |

### 集成测试

| 测试 | 内容 |
|------|------|
| compile → manifest 一致性 | 编译已知 TOML → 验证 manifest sources 完整 |
| collect 输出文件存在 | 执行采集 → 验证产出文件路径匹配 manifest |
| 空 manifest（无 OutputSchemaProvider） | collector 未注册时 compile 不崩溃 |

---

## 六、grill-me 定稿决策（2026-06-09）

| # | 决策 | 结论 |
|---|------|------|
| 1 | `autorun.list` 兼容 | **废弃**，不留别名 |
| 2 | `autorun.all` 聚合 collector | **不创建** |
| 3 | CLI `toolbox autorun` 无子命令 | **显示帮助/子命令列表** |
| 4 | autorun 叶子 CLI 渲染 | **通用 `BuildCommandFromSpec`**，无特殊处理 |
| 5 | `task.list` API | **Win32 COM**，实现在 `wcorefx` |
| 6 | `software.info` 实现 | **StepExpander + 通用展开器**，不自写文件 |
| 7 | Expand 时机 | **compile 时** resolve + expand |
| 8 | `StepExpander` 接口 | **保留**（software.info 及未来 1:N collector 用） |
