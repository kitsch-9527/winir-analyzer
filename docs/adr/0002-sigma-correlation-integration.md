# ADR-0002: Sigma Correlation 集成方案

> 状态：已接受
> 日期：2026-08-24
> 决策者：kitsch
> 参考：Sigma Correlation Spec、Hayabusa、sigma-rs

---

## 背景

后续需要实现：
1. 规则引擎：基于 Sigma 规则的检测能力
2. 跨源关联：多个数据源之间的关联分析

Sigma 是行业标准的日志检测规则格式，有成熟的 Rust 实现（sigma-rs）和社区规则库（1000+ 规则）。

Sigma Correlation 是 Sigma 的跨事件关联扩展，支持：
- 事件计数关联（event_count）
- 值关联（value_count）
- 时间差关联（temporal）

---

## 决策

### 0. 向后兼容设计

Operator trait 为 Sigma 预留扩展点，现阶段不实现，但接口签名兼容：

```rust
pub trait Operator: Send + Sync {
    // 现阶段必须实现
    fn id(&self) -> &str;
    fn name(&self) -> &str;
    fn extensions(&self) -> &[&str];
    fn render_type(&self) -> &str;
    fn load(&self, input: &OperatorInput, progress: &dyn Fn(ProgressEvent))
        -> Result<LoadResult, OperatorError>;
    fn query(&self, session: &str, params: QueryParams)
        -> Result<QueryResult, OperatorError>;

    // 阶段 3 预留：Sigma 规则相关（默认空实现）
    fn field_schema(&self) -> Vec<FieldDef> { vec![] }
    fn sigma_rules(&self) -> Vec<SigmaRule> { vec![] }
    fn normalize_event(&self, event: &Value) -> Option<NormalizedEvent> { None }
}
```

**LoadResult 预留字段**：
```rust
pub struct LoadResult {
    pub db_path: String,
    pub total_records: usize,
    pub render: String,
    pub session_id: String,
    // 阶段 3 预留：标准化事件 db 路径
    pub normalized_db_path: Option<String>,
}
```

**SQLite schema 命名约定**（为 Sigma 消费预留）：
- 时间戳字段：timestamp 或 ts
- 进程标识：process_name 或 process_id
- 文件路径：file_path
- 注册表路径：reg_path
- 用户标识：user_name 或 user_sid

### 1. 采用 Sigma 作为规则 DSL

不自研规则格式，直接兼容 Sigma 标准。

**理由**：
- 行业标准，社区规则丰富
- sigma-rs 已有 Rust 实现
- Hayabusa 已验证可行性

### 2. Sigma 嵌套关联

```
第一层 Sigma 规则：数据源 → 标准化事件
  EVTX 原始事件 → Sigma 规则 → 标准化事件
  HRLog 原始日志 → Sigma 规则 → 标准化事件
  CSV 原始数据 → Sigma 规则 → 标准化事件

第二层 Sigma Correlation：标准化事件 → 关联结果
  标准化事件 → Sigma Correlation → 告警/报告
```

### 3. 标准化事件 schema（固定，专属 Sigma 消费）

```sql
CREATE TABLE unified_events (
    id INTEGER PRIMARY KEY,
    timestamp TEXT NOT NULL,           -- ISO 8601
    source TEXT NOT NULL,              -- 数据来源（evtx, hrlog, csv, reg）
    entity_type TEXT NOT NULL,         -- 实体类型（Process, File, Registry, Network）
    entity_id TEXT NOT NULL,           -- 实体标识（进程名、文件路径、注册表路径）
    event_type TEXT NOT NULL,          -- 事件类型（Create, Delete, Modify, Access）
    fields TEXT NOT NULL,              -- 原始字段（JSON）
    raw_event TEXT                     -- 原始事件（可选）
);
```

**这个 schema 是固定的，专门为 Sigma Correlation 设计，不随插件变化。**

### 4. 每个插件负责第一层 Sigma 规则

```yaml
# EVTX 进程创建 → 标准化事件
title: Process Creation - Normalized
id: evtx-process-creation
type: normalize
logsource:
  product: windows
  service: security
detection:
  selection:
    EventID: 4688
  condition: selection
output:
  schema: unified_event
  fields:
    timestamp: "{{SystemTime}}"
    source: "evtx"
    entity_type: "Process"
    entity_id: "{{NewProcessName}}"
    event_type: "Create"
    fields: "{{_original}}"
```

### 5. SQLite schema 无统一标准

每个插件自定义 SQLite schema，不需要与其他项目对齐。

**理由**：
- 取证领域没有统一的 SQLite schema 事实标准
- 每个数据源结构差异大（EVTX 23 字段 vs HRLog 4 字段）
- Sigma 不关心原始 schema，只关心字段名和字段值

---

## 备选方案

### A. 自研规则 DSL

**优势**：完全控制
**劣势**：不能使用社区规则，孤立发展
**结论**：不采用

### B. 直接使用 Splunk SPL / Elastic EQL

**优势**：功能强大
**劣势**：需要引入重量级引擎
**结论**：不适合桌面应用

### C. 只做单源检测，不做跨源关联

**优势**：简单
**劣势**：无法满足取证分析需求
**结论**：不采用

---

## 影响

### 正面影响

1. **复用 Sigma 生态**：1000+ 社区规则直接可用
2. **标准化**：与行业标准对齐
3. **可扩展**：新数据源只需添加第一层 Sigma 规则
4. **可维护**：规则外置，修改不需要改代码

### 负面影响

1. **引入 sigma-rs 依赖**
2. **需要实现 Sigma 规则解析器和检测引擎**
3. **需要定义标准化事件 schema**

---

## 实施计划

| 阶段 | 内容 | 触发条件 |
|---|---|---|
| 阶段 3 | 引入 sigma-rs + 第一层 Sigma 规则 | 插件体系稳定后 |
| 阶段 4 | Sigma Correlation 跨源关联 | 规则引擎之后 |

---

## 参考

- Sigma Correlation Spec: https://github.com/SigmaHQ/sigma/blob/master/specification/sigma-correlation-spec.md
- sigma-rs: https://github.com/SigmaHQ/sigma-rs
- Hayabusa: https://github.com/Yamato-Security/hayabusa
- Sigma Rules: https://github.com/SigmaHQ/sigma
