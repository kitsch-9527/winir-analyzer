# EVTX Schema 迁移对照

> 当前 GUI 的 30 列 schema → 新 hotech-evtx-core 的 18 列 schema

## 列对照表

| # | 当前 GUI (evtx_sqlite.rs) | 新 schema (events.db) | 状态 | 说明 |
|---|---------------------------|----------------------|------|------|
| 1 | `id` INTEGER PK AUTOINCREMENT | — | ❌ **删** | SQLite 内部自增，用户用 `event_record_id` |
| 2 | `file_name` TEXT NOT NULL | `file_name` TEXT | ✅ 保留 | |
| 3 | `path_label` TEXT NOT NULL | — | ❌ **删** | GUI 路径展示专用 |
| 4 | `event_record_id` INTEGER NOT NULL | `event_record_id` INTEGER NOT NULL | ✅ 保留 | |
| 5 | `timestamp` INTEGER | `timestamp` TEXT (ISO8601) | 🔄 **改格式** | 从 Unix 时间戳 → ISO8601 字符串，更直观 |
| 6 | `provider` TEXT | `provider_name` TEXT | 🔄 **改名** | 更清晰 |
| 7 | `provider_guid` TEXT | `provider_guid` TEXT | ✅ 保留 | |
| 8 | `event_id` TEXT | `event_id` INTEGER | 🔄 **改类型** | 从 TEXT → INTEGER。event_id 本质是数字 |
| 9 | `qualifiers` INTEGER | — | ❌ **删** | Vista 后废弃的旧字段 |
| 10 | `version` INTEGER | — | ❌ **删** | 极少用到 |
| 11 | `level` INTEGER NOT NULL DEFAULT 4 | `level` INTEGER | ✅ 保留 | |
| 12 | `level_name` TEXT | — | ❌ **删** | GUI 缓存，查询端可以算（hardcoded 表） |
| 13 | `channel` TEXT | `channel` TEXT | ✅ 保留 | |
| 14 | `computer` TEXT | `computer` TEXT | ✅ 保留 | |
| 15 | `task_category` TEXT | `task_category` TEXT | ✅ 保留 | 值来自 messages.task |
| 16 | `opcode` TEXT | `opcode` TEXT | ✅ 保留 | 值来自 messages.opcode |
| 17 | `opcode_raw` INTEGER | — | ❌ **删** | 已用 opcode 文本 |
| 18 | `keywords` TEXT | `keywords` TEXT | ✅ 保留 | 值来自 messages.keywords |
| 19 | `keywords_hex` TEXT | — | ❌ **删** | 已用 keywords 文本 |
| 20 | `process_id` INTEGER | `process_id` INTEGER | ✅ 保留 | |
| 21 | `thread_id` INTEGER | `thread_id` INTEGER | ✅ 保留 | |
| 22 | `user_name` TEXT | `user_name` TEXT | ✅ 保留 | |
| 23 | `user_sid` TEXT | `user_sid` TEXT | ✅ 保留 | |
| 24 | `activity_id` TEXT | `activity_id` TEXT | ✅ 保留 | |
| 25 | `related_activity_id` TEXT | `related_activity_id` TEXT | ✅ 保留 | |
| 26 | `preview` TEXT NOT NULL DEFAULT '' | — | ❌ **删** | GUI 摘要展示字段，由 message 替代 |
| 27 | `description` TEXT | `message` TEXT | 🔄 **改名** | substitute 后完整文本 |
| 28 | `anomaly_hint` TEXT | — | ❌ **删** | GUI 异常检测模块专有 |
| 29 | `event_data_json` TEXT | `event_data` TEXT | 🔄 **改名** | key 来自 messages.parameters 而非 raw |
| 30 | `raw_xml` TEXT | — | ❌ **删** | 可选，不作为核心列 |

## 统计

| 指标 | 当前 GUI | 新 schema |
|------|----------|-----------|
| 总列数 | 30 | 20 |
| 保留 | — | 14 |
| 改名/改格式 | — | 4 |
| 删除 | — | 8 |
| 新增 | — | 2 |

### 新增列

| 列 | 类型 | 来源 | 说明 |
|----|------|------|------|
| `severity` | TEXT | level 派生 | 可读等级名（关键/错误/警告/信息/详细），CSV 用户直接看 |
| `raw_xml` | TEXT | evtx | 原始 EVTX XML，可选默认 NULL，`--with-xml` 开启 |

### 删除列明细

砍掉的 8 列全为 GUI 专用缓存或废弃字段：
`id`、`path_label`、`qualifiers`、`version`、`level_name`、`opcode_raw`、`keywords_hex`、`preview`、`anomaly_hint`

### 改名/改格式

`provider → provider_name`、`description → message`、`event_data_json → event_data`
`timestamp: INTEGER(Unix) → TEXT(ISO8601)`

## 迁移计划（GUI 接入）

### Phase 1: hotech-evtx-core crate 输出新旧兼容的 events.db

新 sqlite 模块在写入 events 表时，同时输出一份**兼容视图**需要的列。

```rust
// hotech-evtx-core/src/storage/sqlite.rs
pub fn parse_to_sqlite(
    evtx_path: &Path,
    msg_db: Option<&MessageDb>,
    output_path: &Path,
) -> Result<()> {
    // 写入新 18 列 schema
}
```

### Phase 2: evtx_store.rs 重写为纯胶水层

```rust
// apps/gui/src-tauri/src/application/evtx_store.rs
// 重写后 ~200 行，职责仅限于:
//
// 1. compute_db_path(root) → 缓存路径管理
// 2. load_evtx_from_dir(root) → 调 hotech-evtx-core 的 parse_to_sqlite
// 3. query(query) → 对 events.db 构建 WHERE + ORDER BY + LIMIT
// 4. level_counts + channels 缓存
// 5. FTS5 全文搜索（GUI 特有，封装在查询层）

use hotech_evtx_core::parse_to_sqlite;
use hotech_evtx_core::query_events;  // 新 API
```

### Phase 3: FTS5 全文搜索保留

FTS5 是 GUI 特有需求，hotech-evtx-core 不提供。evtx_store.rs 的查询层在 events.db 基础上附加 FTS5 虚拟表。

```rust
// 在 events.db 上附加 FTS5（不是每个 events.db 都有）
// 在 GUI 第一次打开时创建
CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
    provider_name, event_id, channel, computer, message, task_category,
    content='events', content_rowid='rowid',
    tokenize='unicode61'
);
```

注意：新的 events 表没有 `id` 列，FTS5 的 `content_rowid` 使用 SQLite 内部 `rowid`。

### 数据迁移脚本

对于已有 cache 的用户的 `.hotech-evtx-{hash}/events.db`，提供一个 migrate 命令：

```sql
-- 从旧 30 列 schema 迁移到新 18 列
INSERT INTO events_new SELECT
    event_record_id,
    -- timestamp 转换 INTEGER → TEXT
    CASE WHEN timestamp IS NOT NULL
         THEN datetime(timestamp, 'unixepoch')
         ELSE NULL END,
    provider              AS provider_name,
    provider_guid,
    CAST(event_id AS INTEGER),
    level,
    task_category,
    opcode,
    keywords,
    channel,
    computer,
    process_id,
    thread_id,
    user_name,
    user_sid,
    activity_id,
    related_activity_id,
    description           AS message,
    event_data_json       AS event_data,
    file_name
FROM events_old;
```
