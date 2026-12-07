# EVTX SQLite 迁移实施设计

> 生成日期: 2026-06-01
> 基于: `docs/sqlite-migration-plan.md`（原始设计）+ 2026-06-01 grill-me 决策会议
> 状态: 设计已审批，待实施

---

## 1. 设计决策摘要

2026-06-01 grill-me 会议做出的 13 项关键决策：

| # | 问题 | 决策 |
|---|------|------|
| 1 | 查询路径 | `query_evtx` 走 SQLite，最终移除内存 `Vec<EvtxEvent>` |
| 2 | 加载策略 | 流式加载：5000 条 batch insert，不积累全量内存 |
| 3a | 文件路径映射 | 保留 `file_map: HashMap<String, String>` in `EvtxStore`（~KB 级） |
| 3b | 元数据返回 | 全量加载完成后一次性返回 `EvtxMeta` |
| 4a | DB 文件位置 | `{root}/hotech-cache/events.db`（EVTX 目录旁缓存子目录） |
| 4b | 重新加载 | 有缓存时直接返回，跳过解析 |
| 5 | 缓存失效 | 简单跳过 + 手动刷新按钮全量 DROP 重建 |
| 6 | raw_xml 存储 | 全量存储（~4GB/百万事件，换 <1ms 详情响应） |
| 7 | 加载期可查询 | 非阻塞：`query_evtx` 直接读 db_path 开 SQLite，无需 Mutex |
| 8 | 前端列布局 | 已实现（11 列，Keywords/OpCode/PID/用户 已在渲染中） |
| 9 | 并发模型 | `EvtxStore` 精简为只存 `db_path` + `file_map`，`query_evtx` 持有 Mutex 时间极短 |
| 10 | file_map 保活 | 保留，前端 `fetch_evtx_detail(path, record_id)` 接口不变 |
| 11 | 失败处理 | 加载前 `reset()` 清空，单大事务，失败全量回滚到空状态 |
| 12a | DB 路径确认 | `{root}/hotech-cache/events.db`（隐藏子目录） |
| 12b | Schema 版本 | `_meta` 表跟踪版本，不匹配自动 DROP 重建 |
| 13 | 测试策略 | 全部迁移到 SQLite 临时 DB 测试 |

---

## 2. 目标架构

### 2.1 `EvtxStore` 最终形态

```rust
pub struct EvtxStore {
    /// SQLite 数据库路径: {root}/hotech-cache/events.db
    db_path: Option<String>,
    /// 文件名 → 完整路径（用于 fetch_evtx_detail 路径解析）
    file_map: HashMap<String, String>,
}

impl EvtxStore {
    /// 流式加载：解析 5000 条 → batch insert → 重复
    fn load_evtx_from_dir(&mut self, root: &str) -> Result<EvtxMeta, String>;

    /// 直接开 SQLite 查询（不依赖 self 内部状态）
    fn query(&self, q: &EvtxQuery) -> Result<EvtxQueryResult, String>;

    /// 从 SQLite 缓存查详情
    fn fetch_detail_from_db(&self, file_name: &str, record_id: u64) -> Result<EvtxEventDetail, String>;
}
```

### 2.2 启动流程

```
load_evtx(root)
  │
  ├── 计算 DB 路径: {root}/hotech-cache/events.db
  │
  ├── DB 文件已存在?
  │     ├── 是 → 打开 SQLite，检查 _meta.schema_version
  │     │     ├── 匹配 → SELECT COUNT(*) FROM events
  │     │     │     ├── > 0 → 聚合查询返回 EvtxMeta（跳过解析）
  │     │     │     └── = 0 → 进入流式加载
  │     │     └── 不匹配 → DROP 所有表 → 重建 → 进入流式加载
  │     └── 否 → 进入流式加载
  │
  └── 流式加载:
        1. 创建目录 + 建表 + 索引 + FTS5
        2. 开始事务
        3. 遍历 .evtx 文件:
            解析记录 → 提取字段 → 格式化(FormatMessageW)
            → 积累到 5000 条 → batch INSERT
        4. 提交事务
        5. 重建 FTS 索引
        6. 聚合查询返回 EvtxMeta
```

### 2.3 查询路径（无锁）

```
query_evtx(payload)
  │
  ├── lock Mutex<EvtxStore>（仅读取 db_path，纳秒级）
  ├── 打开 SQLite 连接
  ├── build_where_clause(payload)  →  SQL + params
  ├── SELECT + COUNT(*) + level_counts + channels
  │     ├── level_counts: SELECT level, COUNT(*) FROM events GROUP BY level
  │     └── channels: SELECT channel, COUNT(*) ... GROUP BY channel
  ├── 反序列化为 EvtxQueryResult
  └── return
```

### 2.4 详情路径

```
fetch_evtx_detail(path, record_id)
  │
  ├── lock Mutex<EvtxStore>
  ├── file_name = path.file_name()
  ├── db.get_event_detail_by_record(file_name, record_id)
  │     └── SELECT * FROM events WHERE file_name=? AND event_record_id=?
  ├── 构建 fields 列表（描述、EventData、Keywords、OpCode、时间、PID、TID、计算机、用户、日志、Provider、EventID）
  └── return EvtxEventDetail
```

---

## 3. 实施阶段

### 阶段划分与依赖关系

```
P1 ──→ P2 ──→ P3 ──→ P4 ──→ P5
```

每个阶段的输出是一个**交接档**，包含完成的功能、未完成项、边界情况和测试统计。

---

### 阶段 1 (P1): EvtxStore 精简 + 流式加载 + 内存 Vec 移除

**目标：** 改造 `EvtxStore` 从"内存 Vec 存储"为"SQLite 代理"，实现流式加载。

**核心改动：**

1. **`EvtxStore` 结构体重构**
   - 移除 `events: Vec<EvtxEvent>`、`level_counts`、`channels`、`cached_sort`
   - 保留 `db_path: Option<String>`、`file_map: HashMap<String, String>`
   - 新增助手方法 `get_db()` → 打开 SQLite 连接

2. **`load_evtx_from_dir` → 流式加载**
   - 扫描 `.evtx` 文件
   - 计算 DB 路径：`{root}/hotech-cache/events.db`
   - 检查缓存有效性（_meta.schema_version）
   - 有效 → 聚合查询返回 EvtxMeta
   - 无效/空 → `reset()` → 流式加载：
     - 逐文件遍历 `evtx::EvtxParser`
     - 每条记录提取全部 30 个字段（现有 extract + format 逻辑不变）
     - 积累 5000 条 → batch INSERT OR IGNORE（单大事务）
     - 处理完所有文件 → 提交事务 → rebuild FTS
   - 聚合查询 → 返回 EvtxMeta
   - 构建 `file_map`

3. **`load_events` 方法移除**
   - 原 `load_events(Vec<EvtxEvent>)` 不再需要
   - 所有调用点改为直接走 `load_evtx_from_dir`

4. **`query` 方法重写**
   - 改为调用 `EvtxDatabase::query()`
   - 签名不变：`fn query(&self, q: &EvtxQuery) -> Result<EvtxQueryResult, String>`
   - level_counts 和 channels 改为从 SQLite 聚合查询（全局值）

5. **`fetch_detail_from_db` 保留不变**
   - 已有逻辑不变

6. **TDD：** 每个函数改造前先写/迁移测试
   - `evtx_store` 的现有测试全部迁移到 SQLite 临时 DB
   - 测试流式加载、缓存命中跳过、缓存版本不匹配触发重建

**涉及文件：**
- `apps/gui/src-tauri/src/evtx_store.rs`
- `apps/gui/src-tauri/src/evtx_sqlite.rs`（可能需小调整支持单大事务）

**交付标准：**
- `EvtxStore` 内部无 `Vec<EvtxEvent>`（`file_map` 除外）
- `store.query()` 走 SQLite
- 所有现有测试用例通过（temp SQLite DB）
- 加载时内存峰值 < 解析器 + 5000 条缓冲区

---

### 阶段 2 (P2): Tauri 命令改造

**目标：** `load_evtx` / `query_evtx` / `fetch_evtx_detail` 三个命令精简、兼容接口

**核心改动：**

1. **`load_evtx` 命令**
   - 基本无变化：`store.load_evtx_from_dir(&root)` 已在 P1 改造完毕
   - 提取 `db_path` 到全局/可共享变量（用于 P2 的 query_evtx 无锁查询）

2. **`query_evtx` 命令**
   - 当前：`store.query(&q)`（走 Mutex，内部走内存 Vec）
   - 改为：获取 `db_path` → 打开 EvtxDatabase → `db.query(&q)`
   - 仍然通过 `Mutex<EvtxStore>` 获取 db_path（锁持有时间 < 1μs）
   - 接口兼容：`EvtxQueryPayload` 输入、`EvtxQueryResult` 输出不变

3. **`fetch_evtx_detail` 命令**
   - 当前已实现：SQLite 优先 + 重新解析 fallback
   - 确认：当 SQLite 没有 raw_xml 时 fallback 到重新解析
   - 前端 `path` 参数兼容（内部 file_name 提取已有）

4. **State 注册不变**
   - `.manage(std::sync::Mutex::new(EvtxStore::new()))`
   - `EvtxStore` 已在 P1 精简

**涉及文件：**
- `apps/gui/src-tauri/src/lib.rs`

**交付标准：**
- `query_evtx` 从 SQLite 查询
- 三个命令的 JSON 接口签名与改造前完全一致
- 加载过程中 `query_evtx` 可正常调用（无锁等待）

---

### 阶段 3 (P3): 测试迁移

**目标：** `evtx_store.rs` 的 `mod tests` 全部迁移到 SQLite 临时 DB

**核心改动：**

1. **内存测试 → SQLite 测试**
   - 每个测试创建一个临时 SQLite 文件（tmp dir）
   - 使用 `EvtxDatabase::new()` + `create_tables()` + `insert_events()`
   - 直接调用 `db.query()` 进行断言
   - 保留类型解析、翻译函数的纯单元测试

2. **新增测试场景**
   - 流式加载 + 批量验证（5000+ 条）
   - 缓存命中：第二次调用 `load_evtx_from_dir` 跳过解析
   - 缓存版本不匹配：自动重建
   - 加载过程中查询
   - 单事件详情（SQLite 路径）
   - 大文件分批检验

3. **`evtx_sqlite.rs` 测试扩展**
   - 现有 18 个测试保持
   - 新增：单事务写入大量数据的性能测试
   - 新增：FTS5 搜索验证

**涉及文件：**
- `apps/gui/src-tauri/src/evtx_store.rs`（`mod tests` 部分）
- `apps/gui/src-tauri/src/evtx_sqlite.rs`（`mod tests` 扩展）

**交付标准：**
- `evtx_store` tests 全部迁移到 SQLite，无内存 Vec 测试
- 测试覆盖率不降低
- `cargo test` 全部通过

---

### 阶段 4 (P4): 缓存管理 + 刷新按钮

**目标：** 实现刷新按钮、Schema 版本管理、缓存清理

**核心改动：**

1. **`_meta` 表管理**
   - SQLite schema 版本号常量 `SCHEMA_VERSION = 1`
   - `create_tables()` 时写入 `_meta` 表
   - `load_evtx_from_dir` 检查版本 → 不匹配则 DROP 重建

2. **刷新按钮（前端）**
   - `eventviewer.tsx` 头部的分析模板栏旁边增加刷新按钮
   - 调用 Tauri 命令 `load_evtx(root, force: true)`
   - 后端：`force=true` 时跳过缓存检查，DROP + 重新加载

3. **缓存命中流程**
   - `load_evtx_from_dir` 第一步：尝试打开 `{root}/hotech-cache/events.db`
   - 失败（不存在）→ 创建并流式加载
   - 成功 → 检查 schema_version
   - 匹配 → `SELECT COUNT(*)` > 0 → 聚合查询返回 EvtxMeta
   - 匹配 → `COUNT(*)` = 0 → 流式加载
   - 不匹配 → DROP 重建 → 流式加载

**涉及文件：**
- `apps/gui/src-tauri/src/evtx_store.rs`
- `apps/gui/src-tauri/src/evtx_sqlite.rs`
- `apps/gui/src/routes/eventviewer.tsx`（刷新按钮）

**交付标准：**
- 首次加载创建 DB 文件
- 二次加载命中缓存，< 3 秒返回
- 刷新按钮触发全量重建
- Schema 版本升级自动重建

---

### 阶段 5 (P5): 前端详情面板补充

**目标：** 详情面板使用 SQLite 返回的新字段。  
**注意：** 大部分字段已由 Rust 端 `fetch_detail_from_db` 的 `fields` 列表包含。前端只需确认渲染无误。

**核心改动：**

1. **`EventViewerDetail.tsx`**
   - 确认 `detail().keywords`、`detail().opcode`、`detail().level_name`、`detail().process_id`、`detail().thread_id`、`detail().user_name` 的渲染
   - 如果有缺失，补充对应的 UI 行

2. **详情面板字段顺序验证**
   - 确认与设计文档 Appendix B 一致：
     `描述 → EventData → 异常提示 → 关键字 → 级别 → 操作码 → 时间 → 进程 ID → 线程 ID → 计算机 → 用户 → 日志 → 提供程序 → 事件 ID`

**涉及文件：**
- `apps/gui/src/components/EventViewerDetail.tsx`

**交付标准：**
- 详情面板显示 Keywords/OpCode/PID/TID/UserName
- 无渲染错误

---

## 4. 文件改动清单

| # | 文件 | P | 操作 | 估算 |
|---|------|---|------|------|
| 1 | `apps/gui/src-tauri/src/evtx_store.rs` | P1 | 重构 EvtxStore、重写 query、流式加载、测试迁移 | -300 + 大量改写 |
| 2 | `apps/gui/src-tauri/src/evtx_sqlite.rs` | P1 | 小调整：单大事务支持、_meta 表 | +50 |
| 3 | `apps/gui/src-tauri/src/lib.rs` | P2 | query_evtx 改 SQLite 路径 | +30 |
| 4 | `apps/gui/src-tauri/src/evtx_store.rs` (tests) | P3 | 全部测试迁移到 SQLite 临时 DB | ~200 行改动 |
| 5 | `apps/gui/src-tauri/src/evtx_sqlite.rs` (tests) | P3 | 新增测试：FTS5、大事务、缓存 | +100 |
| 6 | `apps/gui/src-tauri/src/evtx_sqlite.rs` | P4 | _meta 表创建 + 版本检查 | +40 |
| 7 | `apps/gui/src-tauri/src/evtx_store.rs` | P4 | 缓存命中逻辑、force 参数 | +80 |
| 8 | `apps/gui/src/routes/eventviewer.tsx` | P4 | 刷新按钮 | +20 |
| 9 | `apps/gui/src/components/EventViewerDetail.tsx` | P5 | 详情面板验证/补充 | +10 |

---

## 5. 交接文档模板

每阶段完成后生成 `docs/handoff/P{N}-YYYY-MM-DD.md`，包含：

```markdown
# Phase N 交接文档

## 完成的功能
- 功能 1
- 功能 2

## 未完成项
- 项 1（原因、影响）
- 项 2

## 已知边界情况
- 情况 1
- 情况 2

## 测试统计
- 测试总数: N
- 新增: N
- 修改: N
- 通过: N / N

## 需要 P{N+1} 注意的
- 事项 1
- 事项 2

## 回滚方案
- 如出现问题，回滚此阶段改动的步骤
```

---

## 6. 实施顺序

```
P1 (EvtxStore 改造 + 流式加载)
  │
  ▼
P2 (Tauri 命令改造)
  │
  ▼
P3 (测试迁移与扩展)
  │
  ▼
P4 (缓存管理 + 刷新按钮)
  │
  ▼
P5 (前端详情面板补充)
```

每阶段由一个独立 agent 执行。每阶段执行前阅读本设计文档和上一阶段的交接档。
