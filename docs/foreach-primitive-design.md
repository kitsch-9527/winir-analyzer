# foreach 原语设计 — 声明式与过程式的统一桥

> 设计目标：一个原语解决"对每个结果做不同的事"，同时让声明式语法（类 .tkape）保持简单。

---

## 0. 核心认知：本质复杂度

系统只需要处理一件事：**数据在管道节点间流动，每个节点做一次变换。**

```
数据 = 表（有模式的行的集合）

变换 = collect | enrich | filter | foreach | output | merge

foreach = "对每一行，运行一个子管道"
```

声明式是 foreach 为零时的特例，过程式是 foreach 为任意时的通解。
**两者编译到同一个引擎，不是两套系统。**

---

## 1. 数据模型（一切的基础）

### 1.1 核心类型：Table

```
Table = 有结构的行集（类似 SQL 查询结果）

{
  schema: [
    { name: "pid",       type: "uint32"  },
    { name: "name",      type: "string"  },
    { name: "path",      type: "string"  },
    { name: "sha1",      type: "string"  },
  ],
  rows: [
    { pid: 100,  name: "System",        path: null,           sha1: null },
    { pid: 1234, name: "explorer.exe",   path: "C:\...",      sha1: "abc" },
    { pid: 5678, name: "chrome.exe",     path: "C:\...",      sha1: "def" },
  ]
}
```

管道中的所有操作都接受 Table，输出 Table。

### 1.2 Singlet（单行特化）

foreach 体内部，每次迭代处理一行。该行自动包装为 Singlet（单行 Table）：

```
Singlet = 只有一行的 Table

在 foreach 体内，${.field} 访问当前行的 field 字段
```

### 1.3 变量引用

| 语法 | 含义 | 作用域 |
|------|------|--------|
| `$varname` | 命名 Table 变量 | 全局/阶段级 |
| `$prev` | 上一个节点的输出 | 隐式数据流 |
| `${.field}` | 当前 foreach 行的 field | foreach 体内 |
| `${as_name.field}` | 别名化的当前行 field | foreach 体内 |
| `${^parent.field}` | 父 foreach 的当前行 field | 嵌套 foreach |
| `${global.var}` | 配置级全局变量 | 全管道 |

---

## 2. foreach 原语（完全定义）

### 2.1 语义

```
foreach($input_table, as="item") {
    // 对 input_table 的每一行：
    //   1. 将当前行绑定到 ${.} / ${item.}
    //   2. 执行子管道（可以包含 collect/enrich/filter/foreach/output）
    //   3. 收集子管道的输出行
    //   4. 合并所有行的输出为最终 Table
}
```

### 2.2 形式定义

```
foreach :: Table → (Item → Pipeline) → Table

输入：Table（多行）
参数：
  on:  输入 Table 的变量名
  as:  当前行的别名（可选，默认用 ${.}）
  filter: 进入 foreach 前的行级筛选（可选）
  sort:   进入 foreach 前的行排序（可选）
  limit:  最大处理行数（可选）
  parallel: 是否并行执行（可选，默认 true）
子管道：collect / enrich / filter / foreach / output / merge
输出：Table（所有迭代行的输出被纵向拼接）
```

### 2.3 嵌套规则

```
// 合法嵌套
foreach on $procs as p:
    foreach on process.modules(pid=${p.pid}) as m:
        // 内层 foreach
        // ${^.pid} 访问外层当前行的 pid
        // ${.name} 访问内层当前行的 name

// 嵌套深度不限，但实践中超过 2 层极少
```

### 2.4 并行语义

```
foreach 默认并行执行各行的子管道（线程池控制并发度）
顺序执行：显式指定 parallel = false

设计理由：
  采集是 IO 密集型（调系统 API、读文件、算哈希）
  顺序执行让采集时间 = 单行时间 × 行数
  并行执行让采集时间 ≈ 单行时间（IO 等待被重叠）
```

### 2.5 错误处理

```
某行失败 → 该行输出为空，不影响其他行
          错误记入该行的 _error 字段
          最终 Table 中该行位置保留但字段为空

可配置：on_error = "abort" | "skip" | "mark"
```

### 2.6 聚合（scope of results）

```
foreach 的输出默认是"纵向拼接"：

输入 $procs 有 3 行 chrome.exe
每行 foreach 输出一个 detail 对象（3 个字段）
→ 最终输出 3 行 × 3 列的表

想聚合统计？用显式的 merge/reduce 节点：
  foreach on $chrome:
    collect process.detail(pid=${.pid})
  → $details
  reduce on $details: count, groupby=channel
```

---

## 3. 完整操作原语表

### 3.1 所有节点类型

```
collect     → 采集                                     输出：Table
enrich      → 对输入 Table 每行追加计算字段              输入/输出：Table
filter      → 筛选行（保留匹配行）                      输入/输出：Table
reject      → 筛选行（移除匹配行）                      输入/输出：Table
sort        → 排序                                     输入/输出：Table
limit       → 截取前 N 行                              输入/输出：Table
foreach     → 每行执行子管道                            输入：Table，输出：Table
merge       → 合并多个 Table（横向 JOIN 或纵向 UNION）   输入：[Table]，输出：Table
output      → 写入文件                                  输入：Table，副作用：写文件
branch      → 分叉：同一输入送多个下游                    输入：Table，输出：[Table]
```

### 3.2 foreach 与 filter 的关系

```
设计决策：filter 在 foreach 之前还是之内？

场景："对进程列表中所有 chrome.exe 进程做详情采集"
```

```
方案 A（filter 在 foreach 内）：
  foreach on $procs:
    filter name = "chrome.exe"
    collect detail(pid=${.pid})

方案 B（filter 说在 foreach 前）：
  filter name = "chrome.exe" on $procs → $chrome
  foreach on $chrome:
    collect detail(pid=${.pid})
```

**选择方案 B。理由：**

```
1. 语义清晰：filter 缩减行集，foreach 对每行操作，两件事分开
2. 可测试：filter 的输出可独立检查
3. 可复用：$chrome 可用于其他 foreach（如同时查模块和权限）
4. 可阅读：一眼看出"先筛选什么，再对每个做什么"

方案 A 用于"foreach 内部的局部 filter"场景：
  例如：对每个进程，过滤出它的 TCP 连接
```

---

## 4. TOML 过程式语法（完整表达）

### 4.1 基础节点

```toml
# profile: chrome_deep_analysis.toml
[profile]
name = "chrome-deep"
description = "Chrome 进程深度分析"

  # ── 节点 1：采集进程列表 ──
  [[profile.node]]
  id = "procs"
  op = "collect"
  using = "process.list"

  # ── 节点 2：后处理（哈希 + 签名） ──
  [[profile.node]]
  id = "procs_enriched"
  op = "enrich"
  on = "$procs"
  hash = true
  signature = true

  # ── 节点 3：筛选 chrome ──
  [[profile.node]]
  id = "chrome"
  op = "filter"
  on = "$procs_enriched"
  where = { name = "chrome.exe" }

  # ── 节点 4：逐进程采集详情 ──
  [[profile.node]]
  id = "chrome_details"
  op = "foreach"
  on = "$chrome"
  as = "p"

    # foreach 子管道
    [[profile.node.foreach]]
    op = "collect"
    using = "process.detail"
    params = { pid = "${p.pid}" }

    [[profile.node.foreach]]
    op = "collect"
    using = "process.privileges"
    params = { pid = "${p.pid}" }

  # ── 节点 5：写入输出 ──
  [[profile.node]]
  id = "output"
  op = "output"
  on = "$chrome_details"
  path = "analysis/chrome_deep.json"
```

### 4.2 简单 foreach 简写

```toml
# 单步骤 foreach 的简写
[[profile.node]]
op = "foreach"
on = "$chrome"
as = "p"
step = { op = "collect", using = "process.detail", params = { pid = "${p.pid}" } }
save_as = "$details"
```

### 4.3 嵌套 foreach

```toml
# 每个 chrome 进程 → 枚举其模块 → 对未签名模块算哈希
[[profile.node]]
id = "chrome_module_analysis"
op = "foreach"
on = "$chrome"
as = "p"
parallel = true

  # 子步骤 1：枚举模块
  [[profile.node.foreach]]
  op = "collect"
  using = "process.modules"
  params = { pid = "${p.pid}" }
  save_as = "$modules"

  # 子步骤 2：筛选未签名模块
  [[profile.node.foreach]]
  op = "filter"
  on = "$modules"
  where = { is_signed = false }

  # 子步骤 3：逐个未签名模块算哈希（嵌套 foreach）
  [[profile.node.foreach]]
  op = "foreach"
  on = "$prev"          # 上一步的输出（未签名模块列表）
  as = "m"
    [[profile.node.foreach.foreach]]
    op = "enrich"
    on = "$m"
    hash = { field = "path" }  # 对 path 字段指向的文件算 hash
```

### 4.4 filter 组合 foreach（最常用模式）

```toml
# 语法糖：filter + foreach 可以写在一起
# 展开为 filter 节点接 foreach 节点

[[profile.node]]
op = "foreach"
on = "$procs"
filter = { name = "chrome.exe" }    # 先筛选，再 foreach
as = "p"
step = { op = "collect", using = "process.detail", params = { pid = "${p.pid}" } }
```

### 4.5 多路分支（branch + merge）

```toml
# 同一个输入 -> 三个不同的 foreach 并行处理
[[profile.node]]
id = "branch"
op = "branch"
on = "$procs_enriched"
outputs = ["$svchost", "$chrome", "$others"]

  [[profile.node.branch]]
  op = "filter"
  where = { name = "svchost.exe" }

  [[profile.node.branch]]
  op = "filter"
  where = { name = "chrome.exe" }

  [[profile.node.branch]]
  op = "reject"
  where = { name = ["svchost.exe", "chrome.exe"] }

# 分别处理
[[profile.node]]
op = "foreach"
on = "$svchost"
# ... svchost 专属分析

[[profile.node]]
op = "foreach"
on = "$chrome"
# ... chrome 专属分析
```

---

## 5. 类 .tkape 声明式语法（糖衣）

### 5.1 设计原则

```
1. 最简场景：一行声明一个采集目标
2. 默认推导：路径、后处理由系统自动决定
3. 易贡献：社区成员写 .toml 不需要了解管道概念
4. 编译到过程式：糖衣只是上层语法，底层引擎不变
```

### 5.2 纯采集（对标 .tkape）

```toml
# targets/event_security.toml
[target]
name = "event-security"
category = "EventLogs"
collector = "eventlog.export"
log_type = "Security"
days = 30

# 展开为：
#   1. collect:eventlog.export(log_type=Security, days=30)
#   2. output → event/Security.evtx
#   3. 默认后处理：.evtx 类型不哈希、不签名
```

```toml
# targets/process_list.toml
[target]
name = "process-list"
category = "SystemRuntime"
collector = "process.list"

# 展开为：
#   1. collect:process.list
#   2. output → runtime/process_list.json
#   3. 默认后处理：可执行文件自动检测，但显式 hash=true 才计算
```

```toml
# targets/process_list_with_hash.toml    ← 加后处理参数
[target]
name = "process-list-hashed"
category = "SystemRuntime"
collector = "process.list"
hash = true
signature = true

# 展开为：
#   1. collect:process.list
#   2. enrich(hash=true, signature=true)
#   3. output → runtime/process_list_hashed.json
```

### 5.3 隐式 foreach（最关键的糖衣设计）

最简单的 foreach 场景——**"采集后对每个结果做点事"**——可以用声明式表达：

```toml
# targets/chrome_detail.toml
# 采集进程 → 筛选 chrome → 对每个 chrome 进程查详情
[target]
name = "chrome-detail"
category = "ProcessAnalysis"
collector = "process.list"

  [[target.action]]
  enrich = { hash = true, signature = true }

  [[target.action]]
  filter = { name = "chrome.exe" }

  [[target.action]]
  foreach = "process.detail"
  params = { pid = "${.pid}" }

# 展开为：
#   1. collect:process.list
#   2. enrich(hash, signature)
#   3. filter(name=chrome.exe)
#   4. foreach on $step3: collect:process.detail(pid=${.pid})
#   5. output → analysis/chrome_detail.json
```

这是"类 .tkape"的扩展——.tkape 只有 Targets 列表，这里有 actions 列表。
actions 是有限的可选步骤（enrich / filter / foreach），每个 action 只声明"要什么"。

### 5.4 更简洁的 inline 写法

```toml
# 常用 pattern 的 inline 简化
# collect → filter → foreach

[target]
name = "chrome-detail"
collector = "process.list"
hash = true
filter = { name = "chrome.exe" }
foreach = "process.detail"
foreach_params = { pid = "${.pid}" }
```

### 5.5 .tkape 完整对标表

```toml
# KAPE .tkape                           # toolBoxCli target.toml
# ─────────────────                     ──────────────────────────
Description: AVG Antivirus              [target]
Category: Antivirus                     name = "avg-antivirus"
Author: Andrew Rathbun                  category = "Antivirus"
Version: 1.0                            # version = "1.0"
Id: 5d0a7ff5-...                        # id = "avg-001"
ExportFormat: html                      # 无（统一 JSON/CSV）
Targets:                                # collector = "filesystem.copy"
  - Name: AVG FileInfo DB               params.path = "C:\ProgramData\AVG\"
    Path: C:\ProgramData\AVG\           params.file_mask = "*.db"
    FileMask: FileInfo2.db              params.recursive = true
    Recursive: true
```

KAPE 的 .tkape 只做文件复制。我们的 target.toml 在文件复制之外，还可以做 API 采集。

两者最关键的区别：

```toml
# KAPE 做不到的事（我们的 sugar 可以）：
[target]
name = "chrome-detail"
category = "ProcessAnalysis"
collector = "process.list"        # ← API 采集，不是文件复制
hash = true                        # ← 后处理，不是复制能做的
filter = { name = "chrome.exe" }   # ← 采集后处理，不是文件筛选
```

### 5.6 编译规则：sugar → 过程式

| Sugar 写法 | 展开为过程式 |
|-----------|-------------|
| `collector = "x"` | `{ op: "collect", using: "x" }` |
| `hash = true` | `{ op: "enrich", hash: true }` 追加到采集后 |
| `signature = true` | `{ op: "enrich", signature: true }` 追加到采集后 |
| `filter = { name = "x" }` | `{ op: "filter", where: { name: "x" } }` 追加 |
| `foreach = "x"` | `{ op: "foreach", step: { op: "collect", using: "x" } }` 追加 |
| `foreach_params = { ... }` | 合并到 foreach 内 collect 的 params |
| `output = "path"` | `{ op: "output", path: "path" }` 追加到最后 |

sugar → 过程式的编译是纯声明式转换（无歧义、可逆校验）。

---

## 6. 完整场景示例

### 6.1 场景：应急响应快速采集

```toml
# profiles/ir_quick.toml
# 快速应急响应场景 —— 全用声明式 sugar

[profile]
name = "ir-quick"
description = "应急响应快速采集（系统+进程+网络+事件日志）"

  [[profile.include]]
  target = "system-info"          # 预定义的 target

  [[profile.include]]
  target = "process-list"
  params = { hash = true }        # 覆写 target 的默认参数

  [[profile.include]]
  target = "network-ports"

  [[profile.include]]
  target = "event-security"
  params = { days = 7 }

  [[profile.include]]
  target = "event-system"
  params = { days = 7 }

# 等同于执行：
#   1. collect:system.info
#   2. collect:process.list → enrich(hash)
#   3. collect:network.ports
#   4. collect:eventlog.export(log_type=Security, days=7)
#   5. collect:eventlog.export(log_type=System, days=7)
#   6. 全部自动写入 output/，report.json 自动生成
```

### 6.2 场景：Chrome 深度分析

```toml
# profiles/chrome_deep.toml
# 过程式管道 —— 完整表达力

[profile]
name = "chrome-deep"
description = "Chrome 进程深度分析（模块 + 权限 + 网络）"

  # ── Phase 1：采集 + 基础后处理 ──
  [[profile.phase]]
  name = "collection"
  
    [[profile.phase.node]]
    op = "collect"
    using = "process.list"
    save_as = "$procs"
    
    [[profile.phase.node]]
    op = "enrich"
    on = "$procs"
    hash = true
    signature = true
    save_as = "$procs_enriched"

  # ── Phase 2：Chrome 分析 ──
  [[profile.phase]]
  name = "chrome-analysis"
  
    [[profile.phase.node]]
    op = "filter"
    on = "$procs_enriched"
    where = { name = "chrome.exe" }
    save_as = "$chrome"
    
    [[profile.phase.node]]
    op = "foreach"
    on = "$chrome"
    as = "p"
      [[profile.phase.node.foreach]]
      op = "collect"
      using = "process.detail"
      params = { pid = "${p.pid}" }
      
      [[profile.phase.node.foreach]]
      op = "collect"
      using = "process.modules"
      params = { pid = "${p.pid}" }
      
      [[profile.phase.node.foreach]]
      op = "collect"
      using = "process.privileges"
      params = { pid = "${p.pid}" }
      
      [[profile.phase.node.foreach]]
      op = "collect"
      using = "network.ports"
      params = { pid = "${p.pid}" }
    save_as = "$chrome_deep"

  # ── Phase 3：Svchost 分析（并行分支） ──
  [[profile.phase]]
  name = "svchost-analysis"
  
    [[profile.phase.node]]
    op = "filter"
    on = "$procs_enriched"
    where = { name = "svchost.exe" }
    save_as = "$svchost"
    
    [[profile.phase.node]]
    op = "foreach"
    on = "$svchost"
    as = "s"
      [[profile.phase.node.foreach]]
      op = "collect"
      using = "process.services"
      params = { pid = "${s.pid}" }
    save_as = "$svchost_services"

  # ── Phase 4：输出 ──
  [[profile.phase]]
  name = "output"
  
    [[profile.phase.node]]
    op = "output"
    on = "$chrome_deep"
    path = "analysis/chrome_deep.json"
    
    [[profile.phase.node]]
    op = "output"
    on = "$svchost_services"
    path = "analysis/svchost_services.json"
```

### 6.3 场景：嵌套 foreach — 未签名模块分析

```toml
# 对每个 chrome 进程 → 枚举模块 → 对每个未签名模块算哈希

[[profile.phase.node]]
op = "foreach"
on = "$chrome"
as = "p"

  # 子步骤 1：枚举进程模块
  [[profile.phase.node.foreach]]
  op = "collect"
  using = "process.modules"
  params = { pid = "${p.pid}" }
  save_as = "$modules"

  # 子步骤 2：筛选未签名模块
  [[profile.phase.node.foreach]]
  op = "filter"
  on = "$modules"
  where = { is_signed = false }

  # 子步骤 3：嵌套 foreach — 对每个未签名模块
  [[profile.phase.node.foreach]]
  op = "foreach"
  on = "$prev"
  as = "m"
    [[profile.phase.node.foreach.foreach]]
    op = "enrich"
    hash_path = "${m.path}"      # 对模块文件算哈希
    save_as = "$unsig_details"
```

---

## 7. 关键设计决策汇总

| # | 决策 | 选项 | 选择 | 理由 |
|---|------|------|------|------|
| 1 | foreach 的迭代是行级还是变量级 | 行级 / 变量级 | **行级** | 与 Table 模型一致，每行一个独立执行上下文 |
| 2 | foreach 体内引用当前行 | ${.field} / ${as.field} | **两者都支持** | 简写 ${.field} 够用，别名 ${as.field} 用于嵌套 |
| 3 | foreach 默认并行还是串行 | 并行 / 串行 | **并行** | 采集 IO 密集型，并行可重叠等待时间 |
| 4 | filter 和 foreach 的关系 | 独立节点 / foreach 内嵌 | **独立节点** | 语义清晰，可复用中间结果 |
| 5 | 嵌套 foreach 怎么引用父行 | ${^.field} / ${parent.field} | **${^.field}** | 简洁，与 shell ${^} 语义一致 |
| 6 | sugar 是否支持 foreach | 支持 / 不支持 | **有限支持** | 简单 foreach（单步骤）可 sugar 化，复杂管道用过程式 |
| 7 | sugar 和过程式的关系 | 两套引擎 / 统一引擎 | **统一引擎** | sugar 编译到过程式 IR，无运行时差异 |
| 8 | 变量作用域 | 全局 / 阶段隔离 / 混合 | **阶段隔离** | 阶段内变量可见，跨阶段需要显式传递 |

---

## 8. 这个设计与现有 toolBoxCli 的关系

### 8.1 兼容性

```toml
# 现有的 TOML 配置 —— 最少改动即可迁移
# 当前：
[[collect]]
name = "process-list"
collector = "process.list"
output = "output/process_list.json"

# 未来等价（编译到同一个引擎）：
[[profile.phase.node]]
op = "collect"
using = "process.list"
output = { path = "output/process_list.json" }
```

### 8.2 迁移路径

```
阶段 1：引擎兼容
  现有 TOML 语法保持不变
  内部编译到新的 dataflow IR
  新增 foreach 和 filter 节点

阶段 2：新增 sugar 语法
  引入 [target] 声明式写法
  社区开始贡献 target 定义

阶段 3：profiles
  引入 [profile] 组合 targets
  引入 phase 概念（阶段化执行）

阶段 4：社区生态
  社区贡献的 targets/ 和 profiles/
  类似 KapeFiles 的仓库结构
```

---

## 9. 仓库结构建议

```
targets/                    # 社区贡献的采集目标定义（类 .tkape）
  system-info.toml
  process-list.toml
  process-detailed.toml
  network-ports.toml
  driver-list.toml
  event-security.toml
  event-system.toml
  autorun-all.toml
  chrome-deep.toml          # 含 foreach 的复杂 target

profiles/                   # 场景组合（采集策略）
  ir-quick.toml
  ir-full.toml
  malware-analysis.toml
  persistence-check.toml
  
modes/                      # GUI 侧渲染模式定义
  evtx.toml
  table.toml
  reg.toml
  timeline.toml
```

**targets/ 不需要改动引擎**，社区只需写 .toml 文件。
**profiles/ 组合 targets**，不需要了解 collector 实现。
**modes/ 决定 GUI 怎么渲染**，与采集侧完全解耦。
