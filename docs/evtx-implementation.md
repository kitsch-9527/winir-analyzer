# Hotech Analyzer GUI — 实现文档

> 生成日期: 2026-07-06
> 基于实际代码逆向梳理

---

## 1. 技术栈

| 层 | 技术 | 版本 |
|---|---|---|
| 桌面壳 | Tauri 2 | 2.x |
| 前端框架 | React 18 + TypeScript | 18 |
| 构建 | Vite 5 | 5.x |
| 路由 | react-router-dom | — |
| UI 组件 | shadcn/ui v4 (base-nova) + @base-ui/react | 4 |
| 样式 | Tailwind CSS 4 | 4 |
| 图标 | lucide-react | — |
| 表格 | AG Grid Community 32 | 32 |
| 虚拟列表 | react-virtuoso | — |
| 测试 (前端) | Vitest 2 + happy-dom + @testing-library/react | 2 |
| E2E | Playwright | — |
| **Rust** | | |
| 框架 | Tauri 2 | 2.x |
| 数据库 | rusqlite (bundled) | 0.37 |
| EVTX 解析 | evtx crate (multithreading) | 0.11.2 |
| 字段提取 | hotech_evtx（内部 crate） | — |
| PE 解析 | pelite | 0.10 |
| 消息表解析 | evtx-msg | 1.0.1 |
| 序列化 | serde + serde_json | 1.x |
| 时间处理 | chrono | 0.4 |
| Windows API | windows-sys 0.59 | 0.59 |
| 类型同步 | ts-rs 12（Rust → TS 类型生成） | 12 |
| 注册表解析 | regashii | 0.4.0 |
| CSV 解析 | csv crate | 1.3 |
| 包管理器 | bun（唯一） | — |

---

## 2. 架构总览：DDD 三层

```
┌─────────────────────────────────────────────────────────────┐
│  Presentation 层 (TypeScript/React)                          │
│  渲染器 + 路由 + 组件                                        │
│  规则: 不调 Tauri API（只消费 props）                          │
├─────────────────────────────────────────────────────────────┤
│  Application 层 (Rust Store + Tauri Command)                 │
│  有 IO + 有状态                                              │
│  Loader(IO) → Parser(纯) → Transform(纯) → Renderer(Props)  │
├─────────────────────────────────────────────────────────────┤
│  Domain 层 (Rust 纯函数)                                      │
│  零外部依赖，纯 struct + 纯函数                                │
│  hotech_evtx, evtx_format, evtx-msg                          │
└─────────────────────────────────────────────────────────────┘
```

### 不可违反约束

| # | 约束 | 检测手段 |
|---|---|---|
| C1 | 依赖方向: Presentation → Application → Domain | 编译期模块可见性 |
| C2 | 无全局状态 | Tauri State 管理 |
| C3 | 每渲染器独立管道，互不感知 | — |
| C4 | Renderer 不调 `@tauri-apps/*` | eslint no-restricted-imports |
| C5 | Manifest 轻量化 | — |
| C6 | 类型同步: ts-rs 自动生成 | Rust `#[derive(TS)]` |
| C7 | IO 隔离: Loader 是唯一有 IO 的层 | — |
| C8 | DataPage 编排 | — |

---

## 3. 目录结构

```
apps/gui/
├── src/                              # 前端
│   ├── renderers/                    # 渲染器（每数据格式一个子目录）
│   │   ├── evtx-view/                # EVTX 事件查看器
│   │   ├── csv-table/                # CSV 表格
│   │   ├── json-table/               # JSON 表格
│   │   ├── text-view/                # 文本查看器
│   │   ├── hrlog-view/               # HRLog 日志
│   │   └── reg-view/                 # 注册表查看器
│   ├── pipelines/                    # Tauri invoke 包装层
│   ├── components/                   # 共享 UI 组件
│   ├── lib/                          # 工具库 + 类型定义
│   └── routes/                       # 路由页面
│
├── src-tauri/src/                    # Rust 后端
│   ├── lib.rs                        # 库入口 + Tauri 命令注册
│   ├── main.rs                       # Tauri 入口
│   ├── application/                  # Application 层
│   │   ├── evtx_store.rs             # EVTX 存储引擎
│   │   ├── evtx_sqlite.rs            # SQLite 封装
│   │   ├── csv_store.rs              # CSV 存储
│   │   ├── hrlog_store.rs            # HRLog 存储
│   │   └── reg_store.rs              # 注册表存储
│   ├── domain/                       # Domain 层（纯数据模型）
│   ├── evtx_format.rs                # EVTX 消息格式化（Windows DLL + pelite）
│   └── bin/                          # CLI 工具
│       ├── evtx_resolve_cli.rs       # EVTX 消息解析测试
│       ├── evtx_gendb_cli.rs         # 消息数据库生成
│       └── evtx_bench_cli.rs         # 验证 + 性能基准测试

crates/
├── hotech_evtx/                      # EVTX 字段提取库
│   └── src/lib.rs                    # 纯函数: get_provider_name, get_event_id 等
└── hotech_log_summary/               # 日志摘要库
```

---

## 4. EVTX 数据加载流程

### 整体管线

```
load_evtx (Tauri command)
    │
    ▼
EvtxStore::load_evtx_from_dir(root)
    │
    ├── 1. 缓存检查
    │      db_path = hash(root) → %TEMP%/hotech-evtx-{hash16}/events.db
    │      检查: DB 存在 + schema_version 匹配 + 有数据
    │      ✓ 命中 → 返回 EvtxMeta（~0.12s）
    │
    └── 2. 缓存未命中 → 全量加载
           │
           ├── 2a. reset(): DROP + CREATE TABLE（FTS5 + 索引 + 触发器 + _meta）
           ├── 2b. configure_for_bulk_insert()
           │       ├── PRAGMA synchronous=OFF
           │       ├── PRAGMA journal_mode=MEMORY
           │       ├── PRAGMA cache_size=-800000  (800MB)
           │       └── DROP TRIGGER events_ai/ad/au
           │
           ├── 2c. 逐文件逐事件解析
           │       对每条 record:
           │         1. get_provider_name / get_event_id / get_system_time / level / channel / computer
           │         2. get_provider_guid / get_qualifiers / get_version / get_opcode_raw
           │         3. get_keywords_raw / get_execution / get_user_sid / get_correlation
           │         4. get_event_data_json → EventData 序列化 JSON
           │         5. extract_preview() → 轻量文本摘要
           │         6. get_event_description() → 静态中文描述
           │         7. 静态 level_name / opcode=None / keywords=None / user_name=None
           │         8. push → batch, 满 20000 → insert_events()
           │
           ├── 2d. finalize_bulk_insert()
           │       ├── INSERT INTO events_fts SELECT ... FROM events  ← 批量填充 FTS
           │       ├── INSERT INTO events_fts(events_fts) VALUES('rebuild')
           │       ├── CREATE TRIGGER IF NOT EXISTS events_ai/ad/au   ← 恢复触发器
           │       ├── ANALYZE                                       ← 查询计划优化
           │       └── PRAGMA synchronous=FULL + journal_mode=WAL
           │
           └── 2e. 缓存 level_counts + channels → EvtxStore
                   返回 EvtxMeta { total, level_counts, channels }
```

### 查询管线

```
query_evtx (Tauri command)
    │
    ▼
EvtxStore::query(EvtxQuery)
    │
    ├── EvtxDatabase::query(q)
    │      ├── build_where_clause(q)
    │      │     levels → channels → time_from/time_to → search
    │      │     search 语法: "error" → FTS5 / "provider:xxx" → 字段精准
    │      ├── COUNT(*) WHERE ...（命中行数）
    │      ├── SELECT ... ORDER BY timestamp DESC LIMIT ? OFFSET ?
    │      ├── GROUP BY level → level_counts（全局）
    │      └── GROUP BY channel → channels（全局）
    │
    └── 覆盖为缓存值（避免重复 GROUP BY 全表扫描）
```

### 事件详情管线

```
fetch_evtx_detail (Tauri command)
    │
    ├── 1. SQLite 查询: (file_name, record_id)
    │      → 拼接字段列表
    │      → 字段名中文翻译（translate_field_label）
    │      → LogonType 数字→中文描述
    │      → EventData JSON → 有序字段列表
    │
    └── 2. 回退: 重新解析 .evtx → 定位 record_id
           → FormatMessageW 格式化描述（含 EventData %1 %2 替换）
           → fetch_evtx_xml() → 原始 XML 字符串
```

---

## 5. SQLite Schema

```sql
-- 主表: 30 列宽表（非 EAV，KISS 原则）
CREATE TABLE events (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    file_name         TEXT NOT NULL,
    path_label        TEXT NOT NULL,
    event_record_id   INTEGER NOT NULL,
    timestamp         INTEGER,
    provider          TEXT,
    provider_guid     TEXT,
    event_id          TEXT,
    qualifiers        INTEGER,
    version           INTEGER,
    level             INTEGER NOT NULL DEFAULT 4,
    level_name        TEXT,
    channel           TEXT,
    computer          TEXT,
    task_category     TEXT,
    opcode            TEXT,
    opcode_raw        INTEGER,
    keywords          TEXT,
    keywords_hex      TEXT,
    process_id        INTEGER,
    thread_id         INTEGER,
    user_name         TEXT,
    user_sid          TEXT,
    activity_id       TEXT,
    related_activity_id TEXT,
    preview           TEXT NOT NULL DEFAULT '',
    description       TEXT,
    anomaly_hint      TEXT,
    event_data_json   TEXT,
    raw_xml           TEXT
);

-- 8 个 B-tree 索引 + 1 唯一索引
CREATE INDEX idx_events_timestamp ON events(timestamp);
CREATE INDEX idx_events_level ON events(level);
CREATE INDEX idx_events_channel ON events(channel);
CREATE INDEX idx_events_provider ON events(provider);
CREATE INDEX idx_events_event_id ON events(event_id);
CREATE INDEX idx_events_file_name ON events(file_name);
CREATE INDEX idx_events_level_channel ON events(level, channel);
CREATE INDEX idx_events_provider_ts ON events(provider, timestamp);    -- v2
CREATE INDEX idx_events_channel_ts ON events(channel, timestamp);      -- v2
CREATE UNIQUE INDEX idx_events_dedup ON events(file_name, event_record_id);

-- FTS5 全文搜索（7 个字段自动索引）
CREATE VIRTUAL TABLE events_fts USING fts5(
    provider, event_id, channel, computer,
    preview, description, anomaly_hint, task_category,
    content='events',
    content_rowid='id',
    tokenize='unicode61'
);

-- 3 个自动同步触发器（批量加载时暂时删除 → 结束后批量重建）
-- events_ai / events_ad / events_au

-- Schema 版本（缓存重建检测）
CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT);
INSERT INTO _meta VALUES ('schema_version', '2');
```

---

## 6. EVTX 消息格式化系统

### 架构

Windows EVTX 事件描述不存储在 .evtx 文件中，而是存在 Provider DLL 的 `RT_MESSAGETABLE` 资源中。

```
查询: provider + channel + event_id + EventData values
    │
    ├── 加载时: 仅静态中文描述表（get_event_description）
    │     match (provider, event_id):
    │       ("Security-Auditing", "4624") → "登录成功：..."
    │       ("Kernel-Power", "41")       → "系统未正常关机：..."
    │       ("Sysmon", "1")              → "进程创建（Sysmon）：..."
    │       ... 覆盖 ~80 个常见事件 ID
    │
    └── 详情面板: FormatMessageW（通过 pelite + evtx-msg）
           ├── 注册表查找 DLL 路径
           ├── PE 解析 → MESSAGE_RESOURCE_DATA → HashMap<event_id, template>
           └── substitute(template, event_data_values)
                 %1 → EventData[0], %2 → EventData[1], ...
```

### 格式化字段策略

| 字段 | 加载时 | 详情面板 |
|---|---|---|
| description | 静态中文描述表（O(1) match） | FormatMessageW + %1 %2 替换 |
| level_name | 硬编码（关键/错误/警告/信息/详细） | 硬编码 |
| opcode | None | FormatMessageW 查找 |
| keywords | None | FormatMessageW + 已知 bitmask 表 |
| user_name | None | LookupAccountSidW / 已知 SID 表 |
| task_category | 静态 Chinese 表 + Task 数值回退 | FormatMessageW 查找 |
| anomaly_hint | None | query 时再检测 |

### MUI 多语言

```
DLL:  C:\Windows\System32\adtschema.dll          (英文/默认)
MUI:  C:\Windows\System32\zh-CN\adtschema.dll.mui  (中文)

提取优先级: zh-CN(2052) → zh-TW(1028) → en-US(1033) → 其他
```

---

## 7. 性能特征

### 基准（release 模式, Security.evtx, 1,000,000 事件, 1.5GB）

| 操作 | 耗时 | 吞吐量 |
|---|---|---|
| 全量加载（解析 + 提取 + SQLite + FTS） | ~16s | ~62,000 evt/s |
| 缓存命中 | ~0.12s | — |
| SQLite 批量写入 | ~2s | ~74,000 rows/s |
| FTS 批量重建 | ~0.3s | — |
| 查询（任意模式, 索引命中） | < 25ms | — |
| provider 精准搜索 | ~24ms | — |

### 瓶颈分布

```
每事件开销（release 模式）:
  evtx::EvtxParser（二进制 → JSON DOM）     ~16μs   ← 主瓶颈 (85%)
  extract_preview（System + 3 EventData）    ~0.5μs
  静态字段提取 + JSON 访问                    ~0.5μs
  SQLite 写入（摊分）                          ~0.2μs
                                          ───────
  Total:                                   ~19μs/evt
```

### 优化历史

| # | 优化 | 效果 |
|---|---|---|
| 1 | `configure_for_bulk_insert()`: synchronous=OFF + journal=MEMORY | 写入 12x |
| 2 | 删除 FTS 触发器 → 批量 INSERT...SELECT → REBUILD | 写入 +50% |
| 3 | `extract_preview()` 替代 `flatten_text()`（全树递归） | 预览构建 ~80% 节省 |
| 4 | 跳过 FormatMessageW（仅静态描述） | 每事件 ~150μs 节省 |
| 5 | 跳过 anomaly detection / SID lookup | 每事件 ~45μs 节省 |
| 6 | 复合索引 `(provider, timestamp)` | provider 搜索 13x |
| 7 | 缓存 level_counts/channels → EvtxStore | 每查询 ~10ms 节省 |

---

## 8. CLI 工具

### evtx_bench（本迭代新增）

```bash
evtx_bench validate <path>        数据完整性验证
evtx_bench bench parse <path>     解析吞吐量基准
evtx_bench bench insert <path>     SQLite 写入基准（batch_size 调优）
evtx_bench bench query <path>    查询性能基准（6 种模式）
evtx_bench inspect <path>        深度检查 EVTX 文件
evtx_bench full <path>           完整验证 + 基准套件

选项: --json, --limit N, --batch-sizes S
```

### evtx_resolve / evtx_gendb（已有）

```bash
evtx_resolve <path.evtx> [-n <limit>] [--json]    消息解析测试
evtx_gendb build <output.db>                       扫描系统生成消息 DB
evtx_gendb query <db> <provider> <event_id>        查询消息模板
```

---

## 9. 渲染器状态

| 渲染器 | 状态 | 前端方案 | Rust 后端 |
|---|---|---|---|
| csv-table | ✅ 已实现 | AG Grid | csv_store.rs |
| json-table | ✅ 已实现 | AG Grid | csv_store.rs（load_json） |
| text-view | ⚠️ 待优化 | react-virtuoso | text_store.rs |
| evtx-view | ⏳ 占位 | AG Grid（待集成） | evtx_store.rs + evtx_sqlite.rs |
| hrlog-view | ⏳ 占位 | 自定义虚拟滚动 | hrlog_store.rs |
| reg-view | ⏳ 待实现 | shadcn-tree-view | reg_store.rs |

---

## 10. 关键设计决策

| 决策 | 理由 |
|---|---|
| SQLite 宽表（30 列）而非 EAV | 查询简单，索引直接，不需要 JOIN |
| FTS5 content=events | 不需要额外同步表，批量重建快 |
| 缓存 level_counts + channels | 避免每次查询扫描全表 GROUP BY |
| FormatMessageW 延后到详情查询 | 加载时只存原始数据，格式化在详情面板实时解析 |
| 批量加载覆盖缓存 | Schema 版本变化时自动重建 |
| batch_size=20000 | 写入事务数减少 4x（相比原 5000） |
| compute_db_path 基于路径 hash | 缓存路径确定且可重复，不同目录自动隔离 |
| 预览 extraction 而非 flatten | 截断到 180 字符，99% 的 flatten 工作浪费 |
