# toolBoxCli OutputSchema 接口设计

> 2026-06-05
> 配套设计：`manifest-driven-architecture.md`（manifest 结构）、`architecture-overview.md`（总体架构）

## 一、设计目标

每个 collector 声明：
1. **产出什么文件**（扩展名、模块名）
2. **聚合命令如何展开**（多子步骤 → 单文件→单模块模式）

compile 阶段无需执行 collector，仅靠接口声明即可生成完整的 manifest.json。

## 二、接口定义

### OutputSchemaProvider

```go
// OutputFile 描述一个产出文件的元信息
type OutputFile struct {
    Module string // GUI 模块名，如 "autorun-logon"
    Ext    string // 文件扩展名（不含点），如 "csv" / "json" / "evtx"
    Desc   string // 人类可读描述，用于 manifest 的 debug 信息
}

// OutputSchema 描述 collector 的所有产出文件
type OutputSchema struct {
    Outputs []OutputFile
}

// OutputSchemaProvider 声明产出文件 schema。
// 与 CommandSpecProvider 平级，collector 按需实现。
type OutputSchemaProvider interface {
    OutputSchema() OutputSchema
}
```

### StepExpander

```go
// StepExpander 将聚合步骤展开为多个叶子步骤。
// 仅聚合命令（如 autorun.all）需要实现，普通 leaf collector 不需要。
type StepExpander interface {
    Expand(step pipeline.Step, vars map[string]any) ([]pipeline.Step, error)
}
```

## 三、两种 collector 类型

### 3.1 1:1 collector（绝大多数）

一个步骤产出一个文件，对应一个 module。

```go
// process.list — 进程列表
func (c *ListCollector) OutputSchema() OutputSchema {
    return OutputSchema{
        Outputs: []OutputFile{
            {Module: "process-tree", Ext: "csv", Desc: "进程列表"},
        },
    }
}

// system.info — 系统信息
func (c *InfoCollector) OutputSchema() OutputSchema {
    return OutputSchema{
        Outputs: []OutputFile{
            {Module: "system-info", Ext: "json", Desc: "系统信息"},
        },
    }
}

// network.ports — 端口占用
func (c *PortsCollector) OutputSchema() OutputSchema {
    return OutputSchema{
        Outputs: []OutputFile{
            {Module: "net-ports", Ext: "csv", Desc: "端口占用"},
        },
    }
}

// eventlog.export — 事件日志导出
func (c *ExportCollector) OutputSchema() OutputSchema {
    return OutputSchema{
        Outputs: []OutputFile{
            {Module: "evtx", Ext: "evtx", Desc: "事件日志"},
        },
    }
}

// autorun.logon — 启动项登录类（叶子子命令）
func (c *AutorunLogonCollector) OutputSchema() OutputSchema {
    return OutputSchema{
        Outputs: []OutputFile{
            {Module: "autorun-logon", Ext: "csv", Desc: "登录启动项"},
        },
    }
}
```

### 3.2 1:N collector（如 software.info）

一个步骤产 N 个文件，各对应不同 module。

```go
func (c *SoftwareInfoCollector) OutputSchema() OutputSchema {
    return OutputSchema{
        Outputs: []OutputFile{
            {Module: "software-overview",    Ext: "json", Desc: "软件概览"},
            {Module: "software-file-tree",   Ext: "json", Desc: "安装目录文件树"},
            {Module: "software-config",      Ext: "json", Desc: "配置文件内容"},
            {Module: "software-logs",        Ext: "json", Desc: "日志汇总"},
            {Module: "process-tree",         Ext: "csv",  Desc: "相关进程"},
            {Module: "software-registry",    Ext: "reg",  Desc: "注册表导出"},
        },
    }
}
```

## 四、聚合命令展开

### 4.1 叶子子命令 vs 聚合命令

| 类型 | 实现接口 | 示例 |
|------|---------|------|
| 叶子子命令 | OutputSchemaProvider | `autorun.logon`, `autorun.service`, ... |
| 聚合命令 | OutputSchemaProvider + StepExpander | `autorun.all`, `software.info` |

### 4.2 StepExpander 实现示例

```go
// autorun.all — 聚合所有启动项扫描
type AutorunAllCollector struct{}

func (c *AutorunAllCollector) Name() string { return "autorun.all" }

func (c *AutorunAllCollector) CommandSpec() collector.CommandSpec {
    return collector.CommandSpec{
        Use:   "autorun",
        Short: "枚举系统所有自动启动项（等价于 Sysinternals Autoruns）",
    }
}

var autorunSubCommands = []struct{
    Name   string // 子命令 collector 名
    Output string // 相对路径
    Module string // GUI 模块
}{
    {Name: "autorun.logon",      Output: "logon.csv",      Module: "autorun-logon"},
    {Name: "autorun.service",    Output: "service.csv",    Module: "autorun-service"},
    {Name: "autorun.task",       Output: "task.csv",       Module: "autorun-task"},
    {Name: "autorun.explorer",   Output: "explorer.csv",   Module: "autorun-explorer"},
    {Name: "autorun.sidebar",    Output: "sidebar.csv",    Module: "autorun-sidebar"},
    {Name: "autorun.bootexecute",Output: "bootexecute.csv",Module: "autorun-bootexecute"},
    {Name: "autorun.imagehijack",Output: "imagehijack.csv",Module: "autorun-imagehijack"},
    {Name: "autorun.appinit",    Output: "appinit.csv",    Module: "autorun-appinit"},
    {Name: "autorun.lsa",        Output: "lsa.csv",        Module: "autorun-lsa"},
    {Name: "autorun.wmi",        Output: "wmi.csv",        Module: "autorun-wmi"},
    {Name: "autorun.office",     Output: "office.csv",     Module: "autorun-office"},
    {Name: "autorun.codec",      Output: "codec.csv",      Module: "autorun-codec"},
    {Name: "autorun.protocol",   Output: "protocol.csv",   Module: "autorun-protocol"},
}

func (c *AutorunAllCollector) OutputSchema() OutputSchema {
    var outputs []OutputFile
    for _, sub := range autorunSubCommands {
        outputs = append(outputs, OutputFile{
            Module: sub.Module,
            Ext:    "csv",
            Desc:   sub.Module,
        })
    }
    return OutputSchema{Outputs: outputs}
}

func (c *AutorunAllCollector) Expand(step pipeline.Step, vars map[string]any) ([]pipeline.Step, error) {
    // output_dir 来自 TOML 变量，如 "autorun/"
    outputDir := resolveStr(vars, "output_dir", "")
    
    var steps []pipeline.Step
    for _, sub := range autorunSubCommands {
        steps = append(steps, pipeline.Step{
            Name:      step.Name + "." + sub.Name,
            Collector: sub.Name,
            Output:    filepath.Join(outputDir, sub.Output),
        })
    }
    return steps, nil
}
```

### 4.3 compile 阶段的展开逻辑

```go
// Phase 1: 展开聚合步骤
var flatSteps []pipeline.Step
for _, step := range cfg.Steps {
    c, ok := collector.Get(step.Collector)
    if !ok {
        flatSteps = append(flatSteps, step) // 报错但继续
        continue
    }
    if expander, ok := c.(StepExpander); ok {
        expanded, err := expander.Expand(step, cfg.Variables)
        if err != nil {
            return fmt.Errorf("expand %q: %w", step.Name, err)
        }
        flatSteps = append(flatSteps, expanded...)
    } else {
        flatSteps = append(flatSteps, step)
    }
}

// Phase 2: 遍历叶子步骤生成 manifest
var sources []Source
for _, step := range flatSteps {
    c, ok := collector.Get(step.Collector)
    if !ok { continue }

    provider, ok := c.(OutputSchemaProvider)
    if !ok { continue }

    schema := provider.OutputSchema()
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
```

## 五、路径解析规则

```go
// resolveOutputPath 决定产出文件的 ZIP 内相对路径
func resolveOutputPath(step pipeline.Step, out OutputFile, vars map[string]any) string {
    // 1. TOML 中显式声明了 output → 变量替换后直接使用
    if step.Output != "" {
        return resolveVars(step.Output, vars)
    }

    // 2. 派生路径：{output_dir}/{step_name}.{ext}
    outputDir := resolveStr(vars, "output_dir", "")
    return filepath.Join(outputDir, step.Name+"."+out.Ext)
}
```

## 六、注册模式

每个 collector 在 `init()` 中注册全部接口：

```go
// 叶子 collector
func init() {
    c := &AutorunLogonCollector{}
    collector.Register(c)
    collector.RegisterCommandSpecProvider(c)
    collector.RegisterOutputSchemaProvider(c) // ← 新增
}

// 聚合 collector
func init() {
    c := &AutorunAllCollector{}
    collector.Register(c)
    collector.RegisterCommandSpecProvider(c)
    collector.RegisterOutputSchemaProvider(c) // ← 新增
    collector.RegisterStepExpander(c)         // ← 新增
}
```

注册表新增：

```go
var outputSchemaProviders []OutputSchemaProvider
var stepExpanders       []StepExpander

func RegisterOutputSchemaProvider(p OutputSchemaProvider) { ... }
func RegisterStepExpander(e StepExpander)                 { ... }
func GetOutputSchema(name string) (OutputSchema, bool)    { ... }
```

## 七、完整示例：autorun.all 的 compile 输出

```toml
# TOML 配置
[[collect]]
name = "scan-all"
collector = "autorun.all"
params.output_dir = "autorun"
```

compile 展开 + manifest 生成：

```json
// manifest.json
{
  "manifest_version": 1,
  "config_name": "scan-all",
  "sources": [
    {"path": "autorun/logon.csv",      "step": "scan-all.autorun.logon",      "collector": "autorun.logon",      "module": "autorun-logon"},
    {"path": "autorun/service.csv",    "step": "scan-all.autorun.service",    "collector": "autorun.service",    "module": "autorun-service"},
    {"path": "autorun/task.csv",       "step": "scan-all.autorun.task",       "collector": "autorun.task",       "module": "autorun-task"},
    {"path": "autorun/explorer.csv",   "step": "scan-all.autorun.explorer",   "collector": "autorun.explorer",   "module": "autorun-explorer"},
    {"path": "autorun/sidebar.csv",    "step": "scan-all.autorun.sidebar",    "collector": "autorun.sidebar",    "module": "autorun-sidebar"},
    {"path": "autorun/bootexecute.csv","step": "scan-all.autorun.bootexecute","collector": "autorun.bootexecute","module": "autorun-bootexecute"},
    {"path": "autorun/imagehijack.csv","step": "scan-all.autorun.imagehijack","collector": "autorun.imagehijack","module": "autorun-imagehijack"},
    {"path": "autorun/appinit.csv",    "step": "scan-all.autorun.appinit",    "collector": "autorun.appinit",    "module": "autorun-appinit"},
    {"path": "autorun/lsa.csv",        "step": "scan-all.autorun.lsa",        "collector": "autorun.lsa",        "module": "autorun-lsa"},
    {"path": "autorun/wmi.csv",        "step": "scan-all.autorun.wmi",        "collector": "autorun.wmi",        "module": "autorun-wmi"},
    {"path": "autorun/office.csv",     "step": "scan-all.autorun.office",     "collector": "autorun.office",     "module": "autorun-office"},
    {"path": "autorun/codec.csv",      "step": "scan-all.autorun.codec",      "collector": "autorun.codec",      "module": "autorun-codec"},
    {"path": "autorun/protocol.csv",   "step": "scan-all.autorun.protocol",   "collector": "autorun.protocol",   "module": "autorun-protocol"}
  ]
}
```

## 八、需要实现的 collector 列（P0 + P1）

| collector | 类型 | Module | Ext |
|-----------|------|--------|-----|
| system.info | 1:1 | system-info | json |
| process.list | 1:1 | process-tree | csv |
| process.detail | 1:1 | process-detail | json |
| autorun.logon | 1:1 | autorun-logon | csv |
| autorun.service | 1:1 | autorun-service | csv |
| autorun.task | 1:1 | autorun-task | csv |
| autorun.explorer | 1:1 | autorun-explorer | csv |
| autorun.sidebar | 1:1 | autorun-sidebar | csv |
| autorun.bootexecute | 1:1 | autorun-bootexecute | csv |
| autorun.imagehijack | 1:1 | autorun-imagehijack | csv |
| autorun.appinit | 1:1 | autorun-appinit | csv |
| autorun.lsa | 1:1 | autorun-lsa | csv |
| autorun.wmi | 1:1 | autorun-wmi | csv |
| autorun.office | 1:1 | autorun-office | csv |
| autorun.codec | 1:1 | autorun-codec | csv |
| autorun.protocol | 1:1 | autorun-protocol | csv |
| autorun.all | 聚合 → 展开 13 个 | 见上 | csv |
| scheduled-task | 1:1 | scheduled-task | csv |
| net-ports | 1:1 | net-ports | csv |
| net-wfp | 1:1 | net-wfp | csv |
| net-if | 1:1 | net-if | csv |
| net-route | 1:1 | net-route | csv |
| service-list | 1:1 | service-list | csv |
| driver-list | 1:1 | driver-list | csv |
| file-tree | 1:1 | file-tree | json |
| file-list | 1:1 | file-list | csv |
| registry-browser | 1:1 | registry-browser | json |
| eventlog.export | 1:1 | evtx | evtx |
| software.info | 1:N → 6 个 | 见第五节 | json/csv/reg |
| command.run | 1:1 | text-output | txt |
| file.read | 1:1 | text-output | txt |
