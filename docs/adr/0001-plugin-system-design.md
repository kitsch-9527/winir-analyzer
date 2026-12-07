# ADR-0001: 插件体系设计

> 状态：已接受
> 日期：2026-08-24
> 决策者：kitsch
> 参考：DSH Cordis、Tauri Plugin、Obsidian Plugin、Sigma Correlation

---

## 背景

当前 hotech-analyzer-gui 的数据源处理逻辑分散在 6 个文件中：
- `lib.rs`：30+ 个 Tauri command 平铺注册
- `application/mod.rs`：13 个模块声明
- `renderers/index.tsx`：10 个渲染器硬编码
- `pipelines/`：8 个管线文件
- `routes/tools/tool-definitions.ts`：工具区声明

每新增一个数据源，需要修改这 6 个文件，容易遗漏且不可维护。

此外，后续需要：
1. 让 `hrlog-decoder` 等独立工具既能独立运行，也能被主程序加载
2. 引入 Sigma 规则引擎
3. 实现跨源关联分析

---

## 决策

### 0. 渲染器插件化

现有 10 个渲染器全部迁移为插件：

```
plugins/
├── csv-table/
│   ├── plugin.json              ← 插件声明
│   ├── backend/                 ← Rust Operator 实现
│   └── frontend/                ← React 组件（独立 JS bundle）
├── evtx-view/
│   └── ...
└── hrlog-decoder/
    └── ...
```

**plugin.json 声明**：
```jsonc
{
  "id": "csv-table",
  "name": "CSV 表格",
  "render": "csv-table",
  "module": "csv",
  "extensions": ["csv"],
  "memberDirect": true,
  "backend": { "type": "operator" },
  "frontend": { "type": "bundle" }
}
```

**前端组件共享**：
- 共享组件库 packages/hotech-ui（VirtualTable, TreeShell, shadcn/ui, generated types）
- 插件通过 workspace 引用 hotech-ui
- 插件独立打包 JS bundle，外部化 hotech-ui

### 1. 统一 Operator trait

所有数据源实现相同的 Rust trait：

```rust
pub trait Operator: Send + Sync {
    fn id(&self) -> &str;
    fn name(&self) -> &str;
    fn extensions(&self) -> &[&str];
    fn render_type(&self) -> &str;
    fn load(&self, input: &OperatorInput, progress: &dyn Fn(ProgressEvent))
        -> Result<LoadResult, OperatorError>;
    fn query(&self, session: &str, params: QueryParams)
        -> Result<QueryResult, OperatorError>;
}
```

### 2. 编译时注册（现阶段）

```rust
let registry = OperatorRegistry::new()
    .register(CsvOperator::new())
    .register(EvtxOperator::new())
    .register(HrlogOperator::new())
    // ...
```

不引入运行时动态加载，降低复杂度。

### 3. 数据返回方式（与原始设计一致）

Operator.load() 直接返回数据结构（内存中），不写 SQLite 文件。
与原始 load_csv / load_json_table 等 Tauri command 的行为一致。

```rust
// 原始设计
fn load_csv(report_root: &str, path: &str) -> Result<TableData, String>

// 新设计
fn load(&self, input: &OperatorInput, progress: &dyn Fn(ProgressEvent)) -> Result<LoadResult, OperatorError>
```

LoadResult 包含 session_id 用于后续查询（如果需要）。
对于不需要后续查询的数据源（如 CSV），数据直接从 load() 返回。

### 4. 子进程模式（阶段 2）

外部模块通过子进程加载，通信协议为 JSON-RPC over stdio。数据通道仍为 SQLite。

### 5. Sigma 嵌套关联（阶段 3-4）

- 第一层 Sigma 规则：数据源 → 标准化事件（固定 schema，专属 Sigma 消费）
- 第二层 Sigma Correlation：标准化事件 → 关联结果

---

## 备选方案

### A. 运行时动态加载（.dll/.so）

**优势**：最灵活，支持第三方插件
**劣势**：Rust ABI 不稳定，复杂度高
**结论**：现阶段不需要，阶段 2 用子进程替代

### B. Cordis IoC 容器

**优势**：运行时热替换，依赖注入
**劣势**：过度设计，你的场景是编译时已知的有限数据源
**结论**：不适合

### C. 前端渲染器也插件化（iframe 嵌入）

**优势**：插件完全自包含
**劣势**：每个插件都要写前端，重复劳动
**结论**：阶段 2 可选，现阶段渲染器固定

---

## 影响

### 正面影响

1. **新增数据源只需**：实现 Operator trait + 一行注册
2. **lib.rs 简化**：从 30+ invoke_handler 变成 3-5 个平台级 command
3. **为 Sigma 预留**：Operator trait 的输出可以被第一层 Sigma 规则消费
4. **为独立工具预留**：hrlog-decoder 可以通过 --operator 模式被主程序加载

### 负面影响

1. **需要重构现有代码**：7 个 application 模块需要迁移为 Operator 实现
2. **引入新 crate**：hotech-operator-sdk
3. **学习成本**：团队需要理解 Operator trait 设计

---

## 实施计划

| 阶段 | 内容 | 触发条件 | 状态 |
|---|---|---|---|
| 阶段 1 | 统一 Operator trait + 编译时注册 + 渲染器插件化 | 现在 | ✅ 骨架完成 |
| 阶段 2 | 子进程 + 插件加载 | 需要独立运行时 | 待实施 |
| 阶段 3 | Sigma 规则引擎 | 插件体系稳定后 | 待实施 |
| 阶段 4 | Sigma Correlation 跨源关联 | 规则引擎之后 | 待实施 |

### 阶段 1 实施状态

**已完成**：
- hotech-operator-sdk crate（Operator trait + 类型定义）
- OperatorManager（Tauri command + session 管理）
- PluginAPI 接口定义（TypeScript）
- PluginAPI 实现（宿主注入 + standalone fallback）
- packages/hotech-ui（共享组件库骨架）
- CsvOperator 实现
- csv-table 插件示例
- lib.rs 集成（OperatorRegistry + 新 commands）

**待完成**：
- 完善 CsvOperator（SQLite 存储 + 查询）
- 迁移其他 Operator（Json, Text, Evtx, Hrlog, Reg, SQLite）
- 迁移其他渲染器插件
- 编译验证和测试

---

## 参考

- Sigma Correlation: https://github.com/SigmaHQ/sigma/blob/master/specification/sigma-correlation-spec.md
- Hayabusa: https://github.com/Yamato-Security/hayabusa
- Tauri Plugin: https://tauri.app/develop/plugins/
- Obsidian Plugin: https://docs.obsidian.md/Plugins/Getting+started
- Cordis: https://github.com/cordiverse/cordis
