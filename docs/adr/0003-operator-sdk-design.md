# ADR-0003: Operator SDK 设计

> 状态：已接受
> 日期：2026-08-24
> 决策者：kitsch
> 参考：Tauri Plugin、Obsidian Plugin、DSH Agent Loop

---

## 背景

需要一个统一的 SDK 来定义 Operator trait、管理算子生命周期、以及（未来）支持子进程模式。

---

## 决策

### 1. 创建 hotech-operator-sdk crate

```
crates/hotech-operator-sdk/
├── src/
│   ├── lib.rs                ← Operator trait + 类型定义
│   ├── manifest.rs           ← OperatorManifest
│   ├── progress.rs           ← ProgressEvent
│   ├── registry.rs           ← OperatorRegistry
│   ├── rpc.rs                ← 阶段 2：JSON-RPC runtime
│   └── client.rs             ← 阶段 2：子进程客户端
└── Cargo.toml
```

### 2. Operator trait 定义

```rust
/// 所有数据源必须实现的 trait
pub trait Operator: Send + Sync {
    /// 唯一标识
    fn id(&self) -> &str;

    /// 显示名称
    fn name(&self) -> &str;

    /// 能处理的文件扩展名
    fn extensions(&self) -> &[&str];

    /// 建议的渲染器类型
    fn render_type(&self) -> &str;

    /// 加载文件，产出结构化数据
    fn load(&self, input: &OperatorInput, progress: &dyn Fn(ProgressEvent))
        -> Result<LoadResult, OperatorError>;

    /// 查询已加载的数据
    fn query(&self, session: &str, params: QueryParams)
        -> Result<QueryResult, OperatorError>;
}
```

### 3. OperatorManifest 定义

```rust
pub struct OperatorManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub extensions: Vec<String>,
    pub render: String,
    pub runtime: RuntimeSpec,
}

pub enum RuntimeSpec {
    Builtin,
    Process { executable: String },
}
```

### 4. LoadResult 定义

```rust
pub struct LoadResult {
    pub db_path: String,         // SQLite 文件路径
    pub total_records: usize,    // 总记录数
    pub render: String,          // 渲染器类型
    pub session_id: String,      // 会话标识
}
```

### 5. OperatorRegistry 定义

```rust
pub struct OperatorRegistry {
    operators: Vec<Box<dyn Operator>>,
}

impl OperatorRegistry {
    pub fn new() -> Self { ... }
    pub fn register(mut self, op: impl Operator + 'static) -> Self { ... }
    pub fn find_by_extension(&self, ext: &str) -> Option<&dyn Operator> { ... }
    pub fn find_by_id(&self, id: &str) -> Option<&dyn Operator> { ... }
    pub fn list(&self) -> &[Box<dyn Operator>] { ... }
}
```

### 6. 现阶段：编译时注册

```rust
// lib.rs
let registry = OperatorRegistry::new()
    .register(CsvOperator::new())
    .register(EvtxOperator::new())
    .register(HrlogOperator::new())
    // ...

tauri::Builder::default()
    .manage(registry)
    .invoke_handler(tauri::generate_handler![
        operator_manager::load_file,
        operator_manager::query_data,
        operator_manager::list_operators,
    ])
```

### 7. 阶段 2：JSON-RPC stdio runtime

```rust
// 启动算子的 JSON-RPC stdio 服务
pub fn run_operator(op: impl Operator) {
    // 读 stdin → 解析 JSON-RPC → 调 op.handle_rpc() → 写 stdout
}

// 主程序端：启动子进程并返回 RPC 客户端
pub struct OperatorClient { ... }
impl OperatorClient {
    pub fn spawn(exe_path: &str) -> Result<Self, Error> { ... }
    pub fn call(&self, method: &str, params: Value) -> Result<Value, Error> { ... }
    pub fn subscribe_progress(&self, cb: impl Fn(ProgressEvent)) { ... }
}
```

---

## 备选方案

### A. 不创建独立 crate，直接在 application/ 中定义

**优势**：简单
**劣势**：hrlog-decoder 等外部模块无法复用
**结论**：不采用

### B. 使用 Tauri Plugin trait

**优势**：与 Tauri 生态对齐
**劣势**：Tauri Plugin 是平台能力扩展，不适合数据源处理
**结论**：不采用

### C. 使用 Cordis IoC 容器

**优势**：运行时热替换
**劣势**：过度设计
**结论**：不采用

---

## 影响

### 正面影响

1. **统一接口**：所有数据源实现相同的 trait
2. **可复用**：hrlog-decoder 等外部模块可以依赖 SDK
3. **可扩展**：未来添加子进程模式只需要扩展 SDK
4. **可测试**：Operator trait 可以 mock 测试

### 负面影响

1. **引入新 crate**
2. **需要重构现有 7 个 application 模块**

---

## 实施计划

| 步骤 | 内容 | 时间 |
|---|---|---|
| 1 | 创建 hotech-operator-sdk crate | 阶段 1 开始 |
| 2 | 定义 Operator trait + 类型 | 阶段 1 |
| 3 | 实现 OperatorRegistry | 阶段 1 |
| 4 | 迁移现有 7 个数据源 | 阶段 1 |
| 5 | 添加 JSON-RPC runtime | 阶段 2 |
| 6 | 添加子进程客户端 | 阶段 2 |

---

## 参考

- Tauri Plugin: https://tauri.app/develop/plugins/
- Obsidian Plugin: https://docs.obsidian.md/Plugins/Getting+started
- DSH Agent Loop: node_modules/@deepseek-ai/dsh-agent-loop
