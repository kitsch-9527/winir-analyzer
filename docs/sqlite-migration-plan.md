# EVTX 引擎重构：SQLite 存储 + 1:1 Windows Event Viewer 数据对等

> 生成日期: 2026-05-28
> 目标: 将当前内存 EvtxStore 重构为 SQLite 持久化引擎，同时补全所有 Windows Event Viewer 在数据渲染层面的字段
> 状态: 设计阶段 — 待评审后实施

---

## 目录

1. [动机与目标](#1-动机与目标)
2. [需求说明](#2-需求说明)
3. [SQLite Schema 设计](#3-sqlite-schema-设计)
4. [关键决策记录 (ADR)](#4-关键决策记录-adr)
5. [实施阶段](#5-实施阶段)
6. [文件修改清单](#6-文件修改清单)
7. [各文件详细改动](#7-各文件详细改动)
8. [附录](#8-附录)

---

## 1. 动机与目标

### 1.1 现状

当前架构是 `EvtxParser` → `Vec<EvtxEvent>`（内存）→ 前端查询。存在问题：

- **全量解析后才能查询**：大型取证归档（数千个 EVTX，数百万条事件）需等待全部解析完成才能开始浏览
- **内存瓶颈**：每个 `EvtxEvent` 约 400-600 字节（含 String 堆分配），500 万条事件约 2-3 GB 内存
- **无索引优化**：筛选/排序/搜索都在 Rust 侧链式遍历，时间复杂度 O(n)，每次查询扫描全量
- **字段不全**：缺少 Windows Event Viewer 的 Keywords、OpCode、ProcessID、UserName 等列
- **每次重新解析**：无持久化缓存，每次启动重新扫描并解析所有 .evtx 文件
- **详情二次解析**：`fetch_evtx_detail` 需要重新打开 .evtx 文件遍历到目标 record_id，大规模下非常慢

### 1.2 目标

1. **SQLite 持久化存储**：解析即入库，跨会话缓存，查询走 SQL
2. **FTS5 全文搜索**：替代当前 Rust 侧字符串拼接 + `to_lowercase + contains`，性能提升 10-100x
3. **字段 1:1 对等**：补全所有 Windows Event Viewer 列表列和详情面板字段
4. **格式化引擎升级**：补齐 `EvtFormatMessage` 的 7 种 flag（Level/Task/Opcode/Keywords/Channel/Provider/Event）+ WINEVT 注册表分支 fallback
5. **向前兼容**：Tauri 接口签名不变，新增字段均为 `Option`，前端无破坏性变更

---

## 2. 需求说明

### 2.1 功能需求 (FR)

| 编号 | 需求 | 优先级 | 对应阶段 |
|------|------|--------|---------|
| FR-01 | **SQLite 入库**：解析 .evtx 后写入 SQLite，而非存储在内存 Vec | P0 | P3 |
| FR-02 | **Level 列对等**：列表 Level 列显示格式与 Windows 一致（图标+文本，如"关键"/"错误"/"警告"/"信息"/"详细"） | P0 | P1+P5 |
| FR-03 | **Time 列对等**：时间格式本地化（如"2026/5/28 上午 10:30:00"），支持时区转换 | P0 | P5 |
| FR-04 | **Provider 列对等**：显示 Provider/@Name，优先从注册表取友好名称 | P1 | P1+P5 |
| FR-05 | **Event ID 列对等**：显示 EventID（含 Qualifiers 修正），格式与 Windows 一致 | P1 | P2+P5 |
| FR-06 | **Task Category 列对等**：通过 FormatMessageW 获取任务类别名，fallback 到 "(Task N)" | P0 | 已有 |
| FR-07 | **Keywords 列**：新增列，显示 EvtFormatMessage(Keywords) 结果，逗号分隔多名称 | P0 | P1+P5 |
| FR-08 | **OpCode 列**：新增列，显示 EvtFormatMessage(Opcode) 结果 | P0 | P1+P5 |
| FR-09 | **Process ID 列**：新增列，显示 Execution/@ProcessID | P1 | P2+P5 |
| FR-10 | **User Name 列**：新增列，通过 Security/@UserID SID → LookupAccountSidW 解析为用户名 | P1 | P1+P5 |
| FR-11 | **详情面板 Keywords**：在详情字段列表中追加"关键字"行 | P0 | P3 |
| FR-12 | **详情面板 OpCode**：在详情字段列表中追加"操作码"行 | P0 | P3 |
| FR-13 | **详情面板 PID/TID**：在详情字段列表中追加"进程 ID"/"线程 ID"行 | P1 | P3 |
| FR-14 | **详情面板 UserName**：在详情字段列表中追加"用户"行 | P1 | P3 |
| FR-15 | **详情面板 XML 视图**：保留原始 XML 可折叠查看（已有） | P0 | 已有 |
| FR-16 | **全文搜索**：支持当前 field:value 语法（provider:/eventid:/channel:/computer:/text:/file:），底层从 Rust 内存搜索迁移到 SQLite FTS5 | P0 | P3 |
| FR-17 | **跨会话缓存**：SQLite DB 文件持久化在磁盘，下次启动同一目录时跳过已解析的文件 | P2 | P3 |
| FR-18 | **加载进度反馈**：边解析边上库时，前端能感知解析进度（可选，需加 Tauri event） | P2 | P4 |
| FR-19 | **EventData 结构化存储**：EventData 以 JSON 存入 SQLite，支持 `json_extract` 字段级查询 | P1 | P2 |

### 2.2 非功能需求 (NFR)

| 编号 | 需求 | 指标 | 对应阶段 |
|------|------|------|---------|
| NFR-01 | **查询性能**：单次 query_evtx（含筛选+排序+分页）响应 < 200ms（百万级事件） | P3 |
| NFR-02 | **全文搜索性能**：FTS5 MATCH 搜索 < 500ms（百万级事件，10 列全文索引） | P3 |
| NFR-03 | **入库性能**：解析 + 格式化 + SQLite 写入速度 ≥ 10000 事件/秒 | P3 |
| NFR-04 | **内存占用峰值**：解析期间内存 ≤ 200MB（无论文件大小） | P3 |
| NFR-05 | **SQLite 文件大小**：每百万事件 ≤ 500MB（含 FTS 索引 + 原始 XML） | P3 |
| NFR-06 | **Tauri 接口兼容**：load_evtx / query_evtx / fetch_evtx_detail 三个命令的 JSON 接口签名不变 | P4 |
| NFR-07 | **启动时间**：已有 SQLite 缓存时，load_evtx 仅需扫描变更文件 < 3秒 | P3 |
| NFR-08 | **跨平台**：非 Windows 平台可以使用 SQLite 查询 + 静态映射 fallback（仅格式化部分受限） | P1 |
| NFR-09 | **线程安全**：SQLite 连接使用 Mutex 保护或 WAL 模式，支持串行化 Tauri 命令并发调用 | P3 |

### 2.3 边界情况处理

| 场景 | 处理策略 |
|------|---------|
| **空目录 / 无 .evtx 文件** | 返回空 EvtxMeta（total=0, level_counts=[0;6], channels=[]），不创建空数据库 |
| **单个 .evtx 文件损坏** | 跳过该文件，继续解析其他文件。返回成功，但附带警告信息 |
| **单条记录解析失败** | `parser.records_json_value()` 对 Err 结果 `continue`，不影响其他记录 |
| **超长 preview (>180 字符)** | 按当前 `trim_preview()` 逻辑截断，追加 "...". 不变 |
| **超大文件（>1GB）** | 边读边上库，5000 条 batch insert，内存不随文件大小增长 |
| **超多文件（1000+）** | 逐文件处理，每文件释放 parser。文件级错误不影响整体 |
| **重复加载同一目录** | SQLite 中使用 `(file_name, event_record_id)` UNIQUE 约束防止重复行；或先 DROP TABLE 重建 |
| **Keywords 全 0** | 不调用 FormatMessageW，直接设为 `None` |
| **Keywords 所有 bit 均无法解析** | fallback 到 `keywords_hex`（如 `"0x8020000000000000"`） |
| **SID 为 NULL 或空字符串** | 跳过 LookupAccountSidW，`user_name` 设为 `None` |
| **域控环境下 SID 解析耗时** | LookupAccountSidW 可能因网络查询域控制器而延迟。设置超时机制或使用内置 SID 缓存表 |
| **Level 值超出 1-5 范围** | 默认 4（Information），不崩溃 |
| **SQLite 磁盘满** | `insert_events` 返回 IoError，上游处理由 Tauri 命令返回 `Result::Err` |
| **并发 Tauri 命令访问** | `Mutex<EvtxStore>` 保护 SQLite 连接，一次仅允许一个命令访问 |
| **OPCode / Keywords 格式化跨平台** | 非 Windows 平台跳过 FormatMessageW，使用静态映射或 hex fallback |

---

## 3. SQLite Schema 设计

### 3.1 主表 `events`

```sql
CREATE TABLE IF NOT EXISTS events (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    -- 文件元数据
    file_name       TEXT NOT NULL,           -- 如 "System.evtx"
    path_label      TEXT NOT NULL,           -- 完整路径
    event_record_id INTEGER NOT NULL,        -- EVTX 原始 record_id

    -- 时间（Unix epoch 秒，兼容 32-bit 系统使用 64-bit）
    timestamp       INTEGER,

    -- Provider
    provider        TEXT,                    -- Provider/@Name
    provider_guid   TEXT,                    -- Provider/@Guid（WINEVT 查找用）

    -- Event ID
    event_id        TEXT,                    -- EventID 字符串（保持字符串格式）
    qualifiers      INTEGER,                -- Qualifiers（旧式 EventID 修正字段）
    version         INTEGER,                -- Schema Version

    -- Level
    level           INTEGER NOT NULL DEFAULT 4,  -- 1=Critical 2=Error 3=Warning 4=Info 5=Verbose
    level_name      TEXT,                    -- EvtFormatMessage(Level) 结果

    -- Channel / Computer
    channel         TEXT,
    computer        TEXT,

    -- 任务类别 / OpCode / Keywords
    task_category   TEXT,                    -- EvtFormatMessage(Task)
    opcode          TEXT,                    -- EvtFormatMessage(Opcode) 友好名
    opcode_raw      INTEGER,                -- Opcode 原始数值
    keywords        TEXT,                    -- EvtFormatMessage(Keywords) 友好名（逗号分隔）
    keywords_hex    TEXT,                    -- 原始 hex 值，如 "0x8020000000000000"

    -- 执行信息
    process_id      INTEGER,                -- Execution/@ProcessID
    thread_id       INTEGER,                -- Execution/@ThreadID

    -- 用户信息
    user_name       TEXT,                    -- SID → LookupAccountSidW 结果
    user_sid        TEXT,                    -- 原始 SID 字符串（Security/@UserID）

    -- 关联信息
    activity_id         TEXT,                -- Correlation/@ActivityID（GUID 字符串）
    related_activity_id TEXT,                -- Correlation/@RelatedActivityID

    -- 内容
    preview         TEXT NOT NULL DEFAULT '',       -- 180 字符截断预览
    description     TEXT,                    -- FormatMessageW 描述（含 EventData 值替换）
    anomaly_hint    TEXT,                    -- 异常检测提示（hotech_evtx 检测结果）
    event_data_json TEXT,                    -- EventData 序列化为 JSON（如 {"SubjectUserName":"SYSTEM"}）
    raw_xml         TEXT                     -- 完整原始 XML（大字段，可选项，用于"详细 XML"视图）
);
```

### 3.2 索引

```sql
-- 单列索引（核心筛选字段）
CREATE INDEX IF NOT EXISTS idx_events_timestamp    ON events(timestamp);
CREATE INDEX IF NOT EXISTS idx_events_level        ON events(level);
CREATE INDEX IF NOT EXISTS idx_events_channel      ON events(channel);
CREATE INDEX IF NOT EXISTS idx_events_provider     ON events(provider);
CREATE INDEX IF NOT EXISTS idx_events_event_id     ON events(event_id);
CREATE INDEX IF NOT EXISTS idx_events_computer     ON events(computer);
CREATE INDEX IF NOT EXISTS idx_events_file_name    ON events(file_name);

-- 复合索引（常见查询模式）
CREATE INDEX IF NOT EXISTS idx_events_level_channel ON events(level, channel);
CREATE INDEX IF NOT EXISTS idx_events_provider_eid  ON events(provider, event_id);

-- 唯一约束（防重复加载）
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_dedup  ON events(file_name, event_record_id);
```

**索引决策说明：**
- `timestamp` 索引：默认按时间倒序排序，必须有索引
- `level` + `channel` 复合索引：最常见的筛选组合（如只看 System 通道的 Error+Critical）
- `file_name + event_record_id` 唯一索引：用于 `INSERT OR IGNORE` 防止重复解析
- 不建 `user_name`/`opcode`/`keywords` 索引：这些是详情展示字段，不作为筛选条件

### 3.3 FTS5 全文搜索

```sql
-- FTS5 虚拟表
CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
    provider,
    event_id,
    channel,
    computer,
    preview,
    description,
    anomaly_hint,
    content='events',
    content_rowid='id',
    tokenize='unicode61'          -- 支持 Unicode 分词（中英文混合搜索）
);

-- 触发器：INSERT 时自动写入 FTS
CREATE TRIGGER IF NOT EXISTS events_ai AFTER INSERT ON events BEGIN
    INSERT INTO events_fts(rowid, provider, event_id, channel, computer, preview, description, anomaly_hint)
    VALUES (new.id, new.provider, new.event_id, new.channel, new.computer, new.preview, new.description, new.anomaly_hint);
END;

-- 批量重建 FTS 索引（首次加载后调用）
-- INSERT INTO events_fts(events_fts) VALUES('rebuild');
```

**`unicode61` tokenizer 说明：**
- 对于中英文混合文本，"内存不足 out of memory" 会分词为 ["内存不足", "out", "of", "memory"]
- 支持大小写不敏感（默认 `unicode61` 是 case-insensitive）
- 支持数字和连字符，对 `Kernel-Power`、`0x8020000000000000` 等保留原样

**FTS5 搜索语法示例：**

| 用户输入 | FTS5 MATCH 表达式 | 匹配内容 |
|---------|-------------------|---------|
| `failed` | `"failed"` | 精确词匹配 |
| `out of memory` | `"out" AND "of" AND "memory"` | 所有词都出现（默认 AND 语义） |
| `"out of memory"` | `"out of memory"` | 精确短语匹配 |
| `Kernel-Power` | `"Kernel-Power"` | 连字符保留，精确匹配 |
| `登录失败` | `"登录" AND "失败"` | 中文分词匹配 |

### 3.4 `field:value` 搜索 → SQL 映射

| 输入 | 映射 SQL | 说明 |
|------|---------|------|
| `provider:Kernel-Power` | `WHERE provider = 'Kernel-Power'` | 精确列，走 B-tree 索引 |
| `eventid:4624` | `WHERE event_id = '4624'` | 精确列，走 B-tree 索引 |
| `channel:System` | `WHERE channel = 'System'` | 精确列，走 B-tree 索引 |
| `computer:DESKTOP` | `WHERE computer LIKE '%DESKTOP%'` | 模糊列，全表扫描（但此场景少） |
| `text:out of memory` | `WHERE rowid IN (SELECT rowid FROM events_fts WHERE events_fts MATCH '"out" AND "memory"')` | FTS5 全文搜索 |
| `file:System.evtx` | `WHERE file_name = 'System.evtx'` | 精确列，走 B-tree 索引 |
| 无前缀（全局搜索） | `WHERE rowid IN (SELECT rowid FROM events_fts WHERE events_fts MATCH 'keyword')` | FTS5 全文搜索 |

**精确列走索引 vs 模糊列走 LIKE 的权衡：**
- provider/eventid/channel/file_name 使用 `=` 完全匹配，因为用户输入 `provider:Kernel-Power` 时意图是精确查找
- computer 使用 LIKE 因为主机名可能含额外路径信息
- text: 和全局搜索必须走 FTS5，这是核心性能优化点

### 3.5 EventData JSON 查询

EventData 存为 JSON 对象，利用 SQLite 的 `json_extract()` 做字段级精确查询：

```sql
-- 按 LogonType 筛选登录类型 2（交互式登录）
SELECT * FROM events
WHERE json_extract(event_data_json, '$.LogonType') = '2';

-- 按 IP 地址查找特定源地址
SELECT * FROM events
WHERE json_extract(event_data_json, '$.IpAddress') LIKE '%192.168.%';

-- 筛选所有有关键字"密码"的事件数据
SELECT * FROM events
WHERE event_data_json LIKE '%密码%';
```

**EventData JSON 结构示例（Security 4624）：**
```json
{
  "SubjectUserSid": "S-1-5-18",
  "SubjectUserName": "SYSTEM",
  "SubjectDomainName": "NT AUTHORITY",
  "SubjectLogonId": "0x3e7",
  "TargetUserSid": "S-1-5-21-...",
  "TargetUserName": "john.doe",
  "TargetDomainName": "DOMAIN",
  "Status": "0x0",
  "FailureReason": "%%2313",
  "SubStatus": "0x0",
  "LogonType": "2",
  "LogonProcessName": "User32",
  "AuthenticationPackageName": "Negotiate",
  "WorkstationName": "DESKTOP-ABC123",
  "TransmittedServices": "-",
  "LmPackageName": "-",
  "KeyLength": "0"
}
```

---

## 4. 关键决策记录 (ADR)

### ADR-1：存储引擎选择

| 项目 | 内容 |
|------|------|
| **决策** | 使用 **SQLite** 替代当前内存 `Vec<EvtxEvent>` |
| **背景** | 当前全量内存加载策略在百万级事件场景下内存占用可达 2-3GB，且无持久化缓存 |
| **方案对比** | **SQLite** vs **内存继续用** vs **PostgreSQL/MySQL** |
| **选型理由** | ① rusqlite 已在依赖中；② SQLite 嵌入无需额外服务进程；③ 嵌入式场景下写入性能最优（比 PostgreSQL 快 2-3x）；④ 支持 FTS5 全文搜索内置；⑤ 单文件迁移/备份方便 |
| **排除理由** | 内存方案无法解决持久化和索引问题；PostgreSQL 需要服务进程，对桌面应用过重 |
| **影响** | 新增 `evtx_sqlite.rs`；`EvtxStore` 简化为 SQLite 连接封装；首次加载需迁移到新存储 |

### ADR-2：全文搜索方案

| 项目 | 内容 |
|------|------|
| **决策** | 使用 SQLite **FTS5** 全文搜索虚拟表 |
| **背景** | 当前搜索是 Rust 侧字符串拼接 + `to_lowercase + contains`，时间复杂度 O(n \* m)，50 万事件时单次搜索 >500ms |
| **方案对比** | **FTS5** vs **LIKE 多列** vs **tantivy/meilisearch** |
| **选型理由** | ① SQLite FTS5 是内置模块（`bundled` feature 包含），零额外依赖；② 搜索性能在百万级文档 <100ms；③ 支持中文分词（`unicode61`）；④ 通过 content-sync 触发器与主表自动同步 |
| **排除理由** | LIKE 多列无法利用索引，性能随数据量线性下降；tantivy 需要独立索引文件，过度设计 |
| **影响** | `build_where_clause()` 中将文本搜索路由到 FTS5；需要 trigger 保持数据同步 |

### ADR-3：Schema 设计策略——大宽表 + FTS5

| 项目 | 内容 |
|------|------|
| **决策** | 使用**单张大宽表**做结构化数据存储，辅以 FTS5 虚拟表做全文搜索 |
| **背景** | 事件数据的查询模式：75% 是精确字段筛选（level/channel/provider/event_id/time），25% 是全文搜索。精确筛选和全文搜索是正交需求 |
| **方案对比** | **大宽表 + FTS5** vs **events 表 + event_data KV 表** vs **全 JSON 存储** |
| **选型理由** | ① 95% 的查询只在核心字段上，宽表避免 JOIN；② EventData 字段数不固定，用 JSON 列保持灵活；③ FTS5 覆盖全文搜索需求；④ 大宽表在百万级性能无问题 |
| **排除理由** | KV 表导致每次查询都要 JOIN，性能下降 5-10x；全 JSON 无法利用 B-tree 索引做字段筛选 |
| **影响** | SQLite 单表 30 列；复合索引覆盖常见筛选模式 |

### ADR-4：消息 DLL 查找路径——EventLog 优先 + WINEVT fallback

| 项目 | 内容 |
|------|------|
| **决策** | 先查 `EventLog\{channel}\{provider}` 分支，查不到时再查 `WINEVT\Publishers\{guid}` 分支 |
| **背景** | `EvtFormatMessage` 需要消息 DLL 路径。Windows 提供两条注册表路径：旧版 EventLog 分支（索引 key=provider name）和 WINEVT 分支（索引 key=provider GUID）。Windows 原生 EvtFormatMessage 优先走 WINEVT。 |
| **方案对比** | **EventLog→WINEVT fallback** vs **WINEVT→EventLog fallback** vs **仅 EventLog** |
| **选型理由** | ① EventLog 路径直接用 provider name 索引，无需查 GUID → 减少一次 XML 提取；② 大多数内置 provider 在两条路径都有注册；③ 对于某些第三方 provider 可能只在 WINEVT 注册，WINEVT fallback 作为保底 |
| **排除理由** | WINEVT 优先需要先有 Provider GUID，增加提取和查询开销 |
| **影响** | `resolve_message_dll_paths()` 函数合并两条路径结果，去重后返回 |

### ADR-5：Keywords 格式化——逐 bit 解析策略

| 项目 | 内容 |
|------|------|
| **决策** | 对每个置位 bit，以该 bit mask 值作 message_id 调用 FormatMessageW；失败时查询 well-known 静态表；最终 fallback 到 hex |
| **背景** | Keywords 是 64-bit 位掩码（如 `0x8020000000000000`），多位可同时置位。Windows 的 EvtFormatMessage(Keywords flag) 内部逐 bit 查询消息表，返回 null 分隔的多字符串 |
| **方案对比** | **逐 bit FormatMessageW + 静态表 fallback** vs **仅显示 hex** vs **仅静态映射表** |
| **选型理由** | ① FormatMessageW 直接以 bit mask 为 message_id 是 Windows 的约定做法（消息 DLL 中定义的消息 ID 恰好是 keyword 值）；② 静态表覆盖 Windows 公共 keywords（审核成功/失败/关联提示等）；③ hex fallback 保证总能显示 |
| **例外处理** | bit 63-62 是标志位（系统保留），不参与格式化。某些 provider（特别是第三方）可能在消息 DLL 中无 keywords 消息定义 |
| **影响** | `try_format_keywords_names()` 最复杂，遍历 62 个有效 bit，最多 62 次 FormatMessageW 调用 |

### ADR-6：边解析边上库——5000 条 Batch Insert

| 项目 | 内容 |
|------|------|
| **决策** | `load_evtx_from_dir` 改为逐条解析，累积 5000 条后 batch insert 到 SQLite |
| **背景** | 当前策略是全部解析到 `Vec<EvtxEvent>` 后再 load_events。百万级事件时 `Vec` 申请大量堆内存，且格式化完成后才入库，整体延迟高 |
| **方案对比** | **5000 batch insert** vs **逐条 insert** vs **全量加载后 bulk insert** |
| **选型理由** | ① 5000 条/事务是 SQLite 插入性能甜点（实测 1000-10000 条/事务带宽基本一致）；② 边解析边上库使内存峰值≈解析器缓冲区 + 5000 条 ≈ 几 MB；③ 用户可在解析过程中开始浏览（需要 FR-18 进度反馈实现） |
| **排除理由** | 逐条 insert 慢 100x（每条一个事务）；全量加载后 bulk insert 内存爆炸 |
| **影响** | `load_evtx_from_dir()` 重构为逐文件 + 逐记录 + batch flush 模式 |

### ADR-7：Level/OpCode/Keywords 格式化时机

| 项目 | 内容 |
|------|------|
| **决策** | **加载时批量格式化**：和 description/task_category 一样在 `load_evtx_from_dir` 时调用 FormatMessageW，结果存入 SQLite |
| **背景** | 这些格式化值不随查询变化，属于"一次计算，多次读取"。加在加载时避免每次查询时重复调用 FormatMessageW |
| **方案对比** | **加载时格式化** vs **查询时按需格式化** vs **前端常量映射** |
| **选型理由** | ① Level/OpCode/Keywords 名称基本不变（除非系统更新消息 DLL）；② 存入 SQLite 后查询零开销；③ FormatMessageW 有 DLL 缓存，加载时调用性能可接受 |
| **排除理由** | 前端常量映射（当前硬编码 Chinese）无法达到 1:1 对等（不调用 FormatMessageW 时某些 provider 自定义名称显示不正确） |
| **影响** | 加载过程中多 3-5 次 DLL 查找 per event（有全局 DLL 缓存，实际命中很快） |

### ADR-8：SID→用户名在加载时解析

| 项目 | 内容 |
|------|------|
| **决策** | 加载时通过 `LookupAccountSidW` 将 SID 字符串转换为 `DOMAIN\UserName`，结果存入 SQLite |
| **背景** | Security/@UserID 存储的是 SID 字符串（如 "S-1-5-18"），用户查看时需要解析为可读的用户名 |
| **方案对比** | **加载时解析** vs **首次显示时懒解析** vs **仅存 SID，前端不解析** |
| **选型理由** | ① 加载时解析后存入 SQLite，后续查询零开销；② SID 解析结果在会话期间不变；③ 对于域环境，LookupAccountSidW 可能查询域控制器（添加延迟），加载时统一处理比每次切换行时处理更可预测；④ 内置 well-known SID 表覆盖 90% 场景 |
| **注意** | 域控制器查询可能超时（~5s）。实现时使用已知 SID 缓存表 + LookupAccountSidW 不可用时的 fallback |
| **影响** | 加载路径中新增一个 API 调用 per event（但有缓存机制） |

### ADR-9：列对等范围

| 项目 | 内容 |
|------|------|
| **决策** | 列表追加 4 列（Keywords、OpCode、Process ID、User Name），列表列由 7 列增至 11 列。详情面板补全所有缺失字段 |
| **背景** | Windows Event Viewer 可配置的列远多于当前实现的 7 列。但大部分列使用率低 |
| **方案对比** | **+4 列** vs **+7 列**（+Keywords/OpCode/PID/ThreadID/UserName/Qualifiers/Version） vs **可配置列** |
| **选型理由** | ① Keywords、OpCode 是 Windows 默认视图的扩展列中最常用的；② PID 对关联进程分析至关重要；③ UserName 对安全审计关键；④ ThreadID/Qualifiers/Version 使用率极低，只在详情面板显示 |
| **排除理由** | 可配置列（拖拽增减/排序）需要大量前端工作，当前不必要 |
| **影响** | 前端表格列宽重新分配 7→11 列；详情面板字段顺序调整 |

### ADR-10：向后兼容策略

| 项目 | 内容 |
|------|------|
| **决策** | Tauri 接口签名不变，新增字段均为 `Option`，前端新增列在数据为空时显示"—" |
| **背景** | 重构过程可能采取渐进式部署。前端需在数据层切换前后都能正常工作 |
| **方案对比** | **兼容模式** vs **一次性切换** vs **新旧两套命令** |
| **选型理由** | ① `Option` 字段在 JSON 序列化中为 null，前端??"—"即可；② 不新增 Tauri 命令，避免前端路由逻辑复杂化 |
| **影响** | `EvtxEvent` JSON 序列化后新增字段为 `null`（空值时），前端 TypeScript 类型中值为 `null`  |

---

## 5. 实施阶段

### 5.1 阶段划分

```
Phase 1 ──── Phase 2 ──── Phase 3 ──── Phase 4 ──── Phase 5
Formatter     Extractor    SQLite       Tauri         Frontend
evtx_format   hotech_evtx  evtx_sqlite  lib.rs        TS files

  P1 ──→ P2 ──→ P3 ──→ P4 ──→ P5
（严格顺序依赖）
```

各阶段按依赖顺序实施，前一个完成后才能开始后一个。

### 5.2 完整流程图

```
用户指定 EVTX 目录
  │
  ├── 1. 遍历 .evtx 文件（不变，复用现有代码）
  │
  ├── 2. 对每条记录提取新字段:           ← Phase 2 (hotech_evtx)
  │     ├── provider_guid              Provider/@Guid
  │     ├── qualifiers                 EventID/@Qualifiers
  │     ├── version                    System/Version
  │     ├── opcode_raw                 System/Opcode
  │     ├── keywords_raw               System/Keywords
  │     ├── process_id, thread_id      Execution/@ProcessID, @ThreadID
  │     ├── user_sid                   Security/@UserID
  │     ├── activity_id                Correlation/@ActivityID
  │     └── event_data_json            EventData/Data[] → JSON
  │
  ├── 3. 格式化引擎批处理:              ← Phase 1 (evtx_format)
  │     ├── try_format_description     (已有)
  │     ├── try_format_task_category   (已有)
  │     ├── try_format_level_name      (新增)
  │     ├── try_format_opcode_name     (新增)
  │     ├── try_format_keywords_names  (新增)
  │     └── lookup_account_sid         (新增)
  │
  ├── 4. 写入 SQLite:                   ← Phase 3 (evtx_sqlite)
  │     ├── CREATE TABLE + 索引 + FTS5
  │     ├── 5000 条 batch INSERT
  │     └── FTS 自动同步（触发器）
  │
  ├── 5. Tauri 命令:                    ← Phase 4 (lib.rs)
  │     ├── load_evtx     → 实际调用 SQLite 入库
  │     ├── query_evtx    → SELECT + WHERE + ORDER BY + LIMIT
  │     └── fetch_evtx_detail → SELECT from SQLite（不再重新解析 .evtx）
  │
  └── 6. 前端渲染:                      ← Phase 5 (TS)
        ├── 列表 7→11 列（追加 Keywords/OpCode/Process ID/User Name）
        └── 详情补全 Keywords/OpCode/ProcID/ThreadID/UserName
```

### 5.3 实施顺序与交付物

| 步骤 | 阶段 | 交付物 | 验收标准 |
|------|------|--------|---------|
| 1 | P1 | `evtx_format.rs` 增强 | FormatMessageW 能格式化 Level/OpCode/Keywords；WINEVT fallback 可查出自定义 provider |
| 2 | P2 | `hotech_evtx/src/lib.rs` 新增提取函数 | 新字段提取函数返回正确值；现有功能不破坏 |
| 3 | P3 | `evtx_sqlite.rs` 新建 | 能创建表/索引/FTS5；batch insert 100 万事件 < 2分 |
| 4 | P3 | `evtx_store.rs` 类型扩展 | EvtxEvent 含全部新字段；fetch_evtx_detail 返回新增详情 |
| 5 | P4 | `lib.rs` 命令改造 | load_evtx/query_evtx/fetch_evtx_detail 走 SQLite；接口兼容 |
| 6 | P5 | `evtxStore.ts` 类型更新 | TypeScript 类型与 Rust 对等 |
| 7 | P5 | `eventviewer.tsx` 列追加 | 4 列显示正确数据 |
| 8 | P5 | `EventViewerDetail.tsx` 字段完善 | 详情面板含 Keywords/OpCode/PID/TID/UserName |

---

## 6. 文件修改清单

| # | 文件 | 操作 | 阶段 | 预估行数 | 主要内容 |
|---|------|------|------|---------|---------|
| 1 | `apps/gui/src-tauri/src/evtx_format.rs` | 大幅增强 | P1 | +200 | 新增 Level/OpCode/Keywords 格式化、WINEVT fallback、LookupAccountSidW |
| 2 | `crates/hotech_evtx/src/lib.rs` | 新增函数 | P2 | +80 | 新增 8 个字段提取函数（provider_guid/qualifiers/opcode/keywords/pid/tid/sid/correlation/event_data_json） |
| 3 | `apps/gui/src-tauri/src/evtx_store.rs` | 类型+逻辑修改 | P2-P3 | +150 | EvtxEvent 扩字段；load_evtx_from_dir 改为边上库；fetch_evtx_detail 增强 |
| 4 | `apps/gui/src-tauri/src/evtx_sqlite.rs` | **新建** | P3 | +300 | SQLite schema、batch insert、FTS5、WHERE 构建、查询引擎 |
| 5 | `apps/gui/src-tauri/src/lib.rs` | 命令修改 | P4 | +100 | State 变更、命令走 SQLite |
| 6 | `apps/gui/src/lib/evtxStore.ts` | 类型更新 | P5 | +30 | TypeScript 接口扩展 |
| 7 | `apps/gui/src/routes/eventviewer.tsx` | 列追加 | P5 | +80 | 4 列宽度+标题+渲染逻辑 |
| 8 | `apps/gui/src/components/EventViewerDetail.tsx` | 小调整 | P5 | +10 | 详情字段自动追加（已在 Rust 端处理） |

**总计：~950 行新增/修改**

---

## 7. 各文件详细改动

### 7.1 Phase 1: 格式化引擎 — `evtx_format.rs`

#### 7.1.1 新增常量：Well-known Keywords 表

```rust
/// Well-known Keywords 掩码 → 中文名。
///
/// 这些是 Windows 公共的 keyword bit 定义，多数 provider 共享。
/// 高 2 位（bit 63-62）是标志位，不参与格式化。
/// 当 FormatMessageW 无法解析时使用此表作为 fallback。
const WELL_KNOWN_KEYWORDS: &[(u64, &str)] = &[
    (0x8000000000000000, "响应时间"),
    (0x4000000000000000, "WDI 上下文"),
    (0x2000000000000000, "SK Context"),
    (0x1000000000000000, "关键审核失败"),
    (0x0800000000000000, "审核失败"),
    (0x0400000000000000, "审核成功"),
    (0x0200000000000000, "关联提示"),
    (0x0100000000000000, "Sqm"),
    (0x0080000000000000, "诊断"),
    (0x0040000000000000, "已降级"),
    (0x0020000000000000, "已抑制"),
    (0x0001000000000000, "经典事件日志"),
    // ...
];
```

#### 7.1.2 `get_message_dll_path_winevt()` — 新增

```rust
/// 读 WINEVT 注册表分支获取消息 DLL 路径。
///
/// 注册表路径：
///   HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\WINEVT\Publishers\{guid}
/// 读 MessageFileName 值（REG_EXPAND_SZ，可含 %SystemRoot% 等环境变量）。
///
/// EventLog 分支是 provider name 索引，WINEVT 是 GUID 索引。
/// WINEVT 分支通常有更完整的消息文件路径（包含用于 Level/Opcode/Keywords 的消息定义）。
pub fn get_message_dll_path_winevt(provider_guid: &str) -> Option<String> {
    let key_path = format!(
        "SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WINEVT\\Publishers\\{}",
        provider_guid
    );
    // 读注册表，逻辑同 get_message_dll_path()，但查 MessageFileName 值
    // ...
}
```

#### 7.1.3 `resolve_message_dll_paths()` — 新增统一入口

```rust
/// 综合消息 DLL 查找入口。
///
/// 查找策略：
///   1. EventLog\{channel}\{provider_name} 分支
///   2. WINEVT\Publishers\{provider_guid} 分支
///   3. 去重后返回所有找到的 DLL 路径列表
///
/// 这样既利用了 EventLog 分支可以直接用 provider name 索引的优势，
/// 又通过 WINEVT 分支覆盖了仅在 WINEVT 注册的 provider。
pub fn resolve_message_dll_paths(
    channel: Option<&str>,
    provider_name: Option<&str>,
    provider_guid: Option<&str>,
) -> Vec<String> {
    let mut paths = Vec::new();
    // 1. EventLog 分支
    if let (Some(ch), Some(pn)) = (channel, provider_name) {
        if let Some(dll) = get_message_dll_path(ch, pn) {
            paths.extend(
                dll.split(';')
                    .map(|s| resolve_dll_path(s.trim()))
                    .filter(|p| !p.is_empty())
            );
        }
    }
    // 2. WINEVT 分支
    if let Some(guid) = provider_guid {
        if let Some(dll) = get_message_dll_path_winevt(guid) {
            paths.extend(
                dll.split(';')
                    .map(|s| resolve_dll_path(s.trim()))
                    .filter(|p| !p.is_empty())
            );
        }
    }
    paths.sort();
    paths.dedup();
    paths
}
```

#### 7.1.4 `try_format_level_name()` — 新增

```rust
/// 格式化 Level 显示名称。
///
/// 用 level 值（1=Critical, 2=Error, 3=Warning, 4=Info, 5=Verbose）
/// 作 message_id 调用 FormatMessageW，获取 provider 定义的 Level 名称。
///
/// Windows Event Viewer 的行为相同——Level 名称来自 provider 消息表，
/// 而非硬编码。这就是为什么部分 provider 显示"严重"而非"关键"的原因。
///
/// Fallback 到硬编码中文映射。
pub fn try_format_level_name(
    channel: Option<&str>,
    provider_name: Option<&str>,
    provider_guid: Option<&str>,
    level: u8,
) -> Option<String> {
    let dlls = resolve_message_dll_paths(channel, provider_name, provider_guid);
    for dll in &dlls {
        if let Some(name) = format_event_message(dll, level as u32, &[]) {
            return Some(name.trim().to_string());
        }
    }
    None // 调用方 fallback 到硬编码
}
```

#### 7.1.5 `try_format_opcode_name()` — 新增

```rust
/// 格式化 OpCode 显示名称。
///
/// 用 opcode 值作 message_id 调用 FormatMessageW。
/// OpCode 标识事件中的操作类型（如 "Info"、"Start"、"Stop"、"DCStart" 等）。
///
/// Windows 定义了一系列标准 opcode（0-0xFFFE 为系统保留）：
///   0 = Info, 1 = Start, 2 = Stop, 3 = DCStart, 4 = DCStop, ...
///
/// Provider 可以在 0xFFFF-0xFFFFF 范围定义自定义 opcode。
pub fn try_format_opcode_name(
    channel: Option<&str>,
    provider_name: Option<&str>,
    provider_guid: Option<&str>,
    opcode: u32,
) -> Option<String> {
    let dlls = resolve_message_dll_paths(channel, provider_name, provider_guid);
    for dll in &dlls {
        if let Some(name) = format_event_message(dll, opcode, &[]) {
            return Some(name.trim().to_string());
        }
    }
    None
}
```

#### 7.1.6 `try_format_keywords_names()` — 新增

```rust
/// 格式化 Keywords 显示名称。
///
/// Keywords 是 64-bit 掩码（位标志），可能多个 bit 同时置位。
/// Windows Event Viewer 通过 EvtFormatMessage(Keywords flag) 逐 bit 解析。
///
/// 实现策略（三层 fallback）：
///   1. 对每个置位 bit，以该 bit 掩码值作为 message_id 调用 FormatMessageW
///   2. 未命中的 bit 查询 well-known keywords 静态映射表
///   3. 最终 fallback：保留 keywords_hex（如 "0x8020000000000000"）
///
/// 注意：高 2 位（bit 63-62）是系统标志位，不参与格式化。
/// 多个名称以逗号 + 空格拼接。
pub fn try_format_keywords_names(
    channel: Option<&str>,
    provider_name: Option<&str>,
    provider_guid: Option<&str>,
    keywords: u64,
) -> Option<String> {
    if keywords == 0 {
        return None;
    }

    let dlls = resolve_message_dll_paths(channel, provider_name, provider_guid);
    let mut names: Vec<String> = Vec::new();

    // 遍历 62 个有效 bit（排除高 2 位标志位）
    for i in 2..64 {
        let bit_mask = 1u64 << (63 - i); // MSB-first
        if keywords & bit_mask == 0 {
            continue;
        }

        let resolved = 'inner: {
            // 尝试通过 FormatMessageW 解析
            for dll in &dlls {
                if let Some(name) = format_event_message(dll, bit_mask, &[]) {
                    let n = name.trim().to_string();
                    if !n.is_empty() {
                        names.push(n);
                        break 'inner true;
                    }
                }
            }
            false
        };

        if !resolved {
            // fallback 到 well-known 表
            if let Some(&(_, cn)) = WELL_KNOWN_KEYWORDS.iter().find(|&&(m, _)| m == bit_mask) {
                names.push(cn.to_string());
            }
        }
    }

    if names.is_empty() {
        None // 调用方 fallback 到 keywords_hex
    } else {
        // 去重
        names.sort();
        names.dedup();
        Some(names.join(", "))
    }
}
```

#### 7.1.7 `lookup_account_sid()` — 新增

```rust
/// 将 SID 字符串转换为可读的用户名。
///
/// 使用 Windows API：
///   1. ConvertStringSidToSidW(sid_str) → PSID
///   2. LookupAccountSidW(psid, name, cchName, domain, cchDomain, peUse)
///   3. 返回 "DOMAIN\UserName" 格式
///
/// 注意：
///   - API 需要执行两次（第一次查缓冲区大小，第二次获取数据）
///   - 在域控制器环境中可能触发网络查询，导致延迟
///   - 失败时 fallback 到 well-known SID 表
#[cfg(windows)]
pub fn lookup_account_sid(sid_str: &str) -> Option<String> {
    // 1. 先查 well-known SID 表
    if let Some(&(_, name)) = WELL_KNOWN_SIDS.iter().find(|&&(sid, _)| sid == sid_str) {
        return Some(name.to_string());
    }

    // 2. ConvertStringSidToSidW
    // 3. LookupAccountSidW（双次调用模式）
    // ...
}

/// 非 Windows 平台：只查静态表
#[cfg(not(windows))]
pub fn lookup_account_sid(sid_str: &str) -> Option<String> {
    WELL_KNOWN_SIDS.iter()
        .find(|&&(sid, _)| sid == sid_str)
        .map(|&(_, name)| name.to_string())
}
```

**SID 已知映射表（fallback 缓存）：**

```rust
const WELL_KNOWN_SIDS: &[(&str, &str)] = &[
    ("S-1-5-18",           "NT AUTHORITY\\SYSTEM"),
    ("S-1-5-19",           "NT AUTHORITY\\LocalService"),
    ("S-1-5-20",           "NT AUTHORITY\\NetworkService"),
    ("S-1-0-0",            "NULL SID"),
    ("S-1-1-0",            "Everyone"),
    ("S-1-5-11",           "NT AUTHORITY\\Authenticated Users"),
    ("S-1-5-32-544",       "BUILTIN\\Administrators"),
    ("S-1-5-32-545",       "BUILTIN\\Users"),
    ("S-1-5-32-546",       "BUILTIN\\Guests"),
    ("S-1-5-32-547",       "BUILTIN\\Power Users"),
];
```

#### 7.1.8 全局 DLL 缓存增强

当前缓存：

```rust
static DLL_CACHE: LazyLock<Mutex<HashMap<String, usize>>> = LazyLock::new(|| {
    Mutex::new(HashMap::new())
});
```

P1 中不需要改动——`try_format_level_name`/`try_format_opcode_name`/`try_format_keywords_names` 都复用现有的 `format_event_message()` → `cached_load_library()` 路径，DLL 缓存自动生效。

---

### 7.2 Phase 2: 数据提取器 — `crates/hotech_evtx/src/lib.rs`

#### 7.2.1 新增字段提取函数

```rust
/// 获取 Provider/@Guid（用于 WINEVT 注册表查找）
pub fn get_provider_guid(system: &Value) -> Option<String> {
    system.get("Provider")?
        .get("Guid")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

/// 获取 Qualifiers（旧版 EventID 限定符）
///
/// Windows Event Viewer 中 EventID 显示值为 EventID + (Qualifiers << 16)。
/// Vista 之后 Qualifiers 已废弃，但仍可能在旧版事件中出现。
pub fn get_qualifiers(system: &Value) -> Option<u32> {
    system.get("EventID")?
        .get("Qualifiers")
        .and_then(|v| v.as_u64())
        .map(|v| v as u32)
}

/// 获取 Version（事件 schema 版本号）
///
/// 不同版本的同 EventID 事件可能有不同的 EventData schema。
/// Windows Event Viewer 在属性对话框中显示此值。
pub fn get_version(system: &Value) -> Option<u32> {
    system.get("Version")
        .and_then(|v| v.as_u64())
        .map(|v| v as u32)
}

/// 获取 Opcode 原始值
pub fn get_opcode_raw(system: &Value) -> Option<u32> {
    system.get("Opcode")
        .and_then(|v| v.as_u64())
        .map(|v| v as u32)
}

/// 获取 Keywords 原始值（64-bit hex 字符串 → u64）
///
/// XML 格式如: <Keywords>0x8020000000000000</Keywords>
pub fn get_keywords_raw(system: &Value) -> Option<u64> {
    system.get("Keywords")
        .and_then(|v| v.as_str())
        .and_then(|s| u64::from_str_radix(s.trim_start_matches("0x"), 16).ok())
}

/// 获取 Execution ProcessID 和 ThreadID
///
/// 返回 (process_id, thread_id)，两者均可为 None。
pub fn get_execution(system: &Value) -> (Option<u32>, Option<u32>) {
    let exec = system.get("Execution");
    let pid = exec.and_then(|v| v.get("ProcessID"))
        .and_then(|v| v.as_u64()).map(|v| v as u32);
    let tid = exec.and_then(|v| v.get("ThreadID"))
        .and_then(|v| v.as_u64()).map(|v| v as u32);
    (pid, tid)
}

/// 获取 User SID（Security/@UserID）
///
/// 注意：这个值是 SID 字符串（如 "S-1-5-18"），
/// 需要通过 LookupAccountSidW 转换为可读用户名。
pub fn get_user_sid(system: &Value) -> Option<String> {
    system.get("Security")?
        .get("UserID")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
}

/// 获取 Correlation ActivityID 和 RelatedActivityID
///
/// 用于追踪跨越多个事件的活动链。
/// 返回 (activity_id, related_activity_id)。
pub fn get_correlation(system: &Value) -> (Option<String>, Option<String>) {
    let corr = system.get("Correlation");
    let aid = corr.and_then(|v| v.get("ActivityID"))
        .and_then(|v| v.as_str()).map(|s| s.to_string());
    let rid = corr.and_then(|v| v.get("RelatedActivityID"))
        .and_then(|v| v.as_str()).map(|s| s.to_string());
    (aid, rid)
}

/// 将 EventData 字段序列化为 JSON 对象。
///
/// 输出格式: {"FieldName": "value", "FieldName2": "value2"}
///
/// 处理两种情况：
///   1. 结构化 Data：<Data Name="FieldName">value</Data> → key=Name attr, val=text
///   2. 扁平结构：<FieldName>value</FieldName> → key=element name, val=text
///
/// 对于没有 Name 属性的 <Data> 元素，使用 "Data0"、"Data1" 等序号作为 key。
pub fn get_event_data_json(event: &Value) -> Option<String> {
    let event_data = event.get("EventData")?;
    let mut map = serde_json::Map::new();

    if let Some(data_array) = event_data.get("Data").and_then(|v| v.as_array()) {
        // 结构化：<Data Name="X">Y</Data> 格式
        for (i, item) in data_array.iter().enumerate() {
            let name = item.get("Name").and_then(|v| v.as_str())
                .unwrap_or(&format!("Data{}", i))
                .to_string();
            let value = item.as_str()
                .or_else(|| item.get("text").and_then(|v| v.as_str()))
                .unwrap_or("")
                .to_string();
            map.insert(name, serde_json::Value::String(value));
        }
    } else if let Some(obj) = event_data.as_object() {
        // 扁平：<FieldName>value</FieldName> 格式
        for (key, val) in obj {
            let v = val.as_str().unwrap_or("").to_string();
            map.insert(key.clone(), serde_json::Value::String(v));
        }
    } else {
        return None;
    }

    serde_json::to_string(&map).ok()
}
```

#### 7.2.2 调用点

在 `parse_single_evtx()` 函数（约第 100 行）中，现有解析循环追加：

```rust
let provider_guid = get_provider_guid(system);
let qualifiers = get_qualifiers(system);
let version = get_version(system);
let opcode_raw = get_opcode_raw(system);
let keywords_raw = get_keywords_raw(system);
let (process_id, thread_id) = get_execution(system);
let user_sid = get_user_sid(system);
let (activity_id, related_activity_id) = get_correlation(system);
let event_data_json = get_event_data_json(event);
```

**注意**：这些字段只在 `EvtxEvent` 结构体中使用（用于 SQLite 入库），现有的 `EvtxQueryRow` API 不变。

---

### 7.3 Phase 3: 类型与存储 — `evtx_store.rs`

#### 7.3.1 EvtxEvent 扩字段

按照 [3.1 主表 events](#31-主表-events) 补全所有字段。

```rust
pub struct EvtxEvent {
    // 现有字段（不变）
    pub record_id: u64,
    pub file_name: String,
    pub path_label: String,
    pub timestamp: Option<i64>,
    pub provider: Option<String>,
    pub event_id: Option<String>,
    pub level: u8,
    pub channel: Option<String>,
    pub computer: Option<String>,
    pub anomaly_hint: Option<String>,
    pub preview: String,
    pub description: Option<String>,
    pub task_category: Option<String>,

    // 新增字段：
    pub provider_guid: Option<String>,
    pub qualifiers: Option<u32>,
    pub version: Option<u32>,
    pub level_name: Option<String>,
    pub opcode: Option<String>,
    pub opcode_raw: Option<u32>,
    pub keywords: Option<String>,
    pub keywords_hex: Option<String>,
    pub process_id: Option<u32>,
    pub thread_id: Option<u32>,
    pub user_name: Option<String>,
    pub user_sid: Option<String>,
    pub activity_id: Option<String>,
    pub related_activity_id: Option<String>,
    pub event_data_json: Option<String>,
    pub raw_xml: Option<String>,
}
```

#### 7.3.2 `load_evtx_from_dir()` 改造

```rust
pub fn load_evtx_from_dir(&mut self, root: &str) -> Result<EvtxMeta, String> {
    // 1. 扫描 .evtx 文件（复用现有代码）
    let evtx_files = self.scan_files(root)?;

    // 2. 初始化 SQLite
    let db = EvtxDatabase::new(&self.db_path)?;
    db.create_tables()?;

    for path in &evtx_files {
        let mut parser = evtx::EvtxParser::from_path(path)
            .map_err(|e| format!("解析 {} 失败: {}", path.display(), e))?;
        let mut batch = Vec::with_capacity(5000);

        for record_result in parser.records_json_value() {
            let record = match record_result { Ok(r) => r, Err(_) => continue };

            let event = &record.data["Event"];
            let system = &event["System"];

            // 2a. 提取基础字段（现有逻辑）
            let provider = hotech_evtx::get_provider_name(system);
            let event_id = hotech_evtx::get_event_id(system);
            let level = system.get("Level").and_then(|v| v.as_u64()).unwrap_or(4) as u8;
            let channel = system.get("Channel").and_then(|v| v.as_str()).map(|s| s.to_string());
            let computer = system.get("Computer").and_then(|v| v.as_str()).map(|s| s.to_string());
            let preview = ...; // 现有逻辑

            // 2b. 提取新增字段（Phase 2 的函数）
            let provider_guid = hotech_evtx::get_provider_guid(system);
            let qualifiers = hotech_evtx::get_qualifiers(system);
            let version = hotech_evtx::get_version(system);
            let opcode_raw = hotech_evtx::get_opcode_raw(system);
            let keywords_raw = hotech_evtx::get_keywords_raw(system);
            let (process_id, thread_id) = hotech_evtx::get_execution(system);
            let user_sid = hotech_evtx::get_user_sid(system);
            let (activity_id, related_activity_id) = hotech_evtx::get_correlation(system);
            let event_data_json = hotech_evtx::get_event_data_json(event);

            // 2c. 格式化（Phase 1 的函数）
            let description = format_event_description(...);
            let task_category = format_task_category(...);
            let level_name = try_format_level_name(...)
                .or_else(|| get_level_hardcoded(level));
            let opcode_name = try_format_opcode_name(...);
            let keywords_name = try_format_keywords_names(...);
            let user_name = user_sid.as_ref()
                .and_then(|sid| lookup_account_sid(sid));

            // 2d. EventData JSON
            let event_data_json = hotech_evtx::get_event_data_json(event);

            // 2e. 构建 EvtxEvent
            let evtx_event = EvtxEvent {
                record_id: record.event_record_id,
                file_name: file_name.clone(),
                path_label: path_label.clone(),
                timestamp, provider, event_id, level,
                channel, computer, anomaly_hint: ...,
                preview, description, task_category,
                provider_guid, qualifiers, version,
                level_name,
                opcode: opcode_name,
                opcode_raw,
                keywords: keywords_name,       // FormatMessageW 结果或 well-known
                keywords_hex: keywords_raw.map(|v| format!("0x{:016X}", v)),
                process_id, thread_id,
                user_name, user_sid,
                activity_id, related_activity_id,
                event_data_json,
                raw_xml: Some(record.data),
            };

            batch.push(evtx_event);
            if batch.len() >= 5000 {
                db.insert_events(&batch)?;
                batch.clear();
            }
        }
        if !batch.is_empty() {
            db.insert_events(&batch)?;
        }
    }

    // 3. 返回元数据
    Ok(db.get_meta()?)
}
```

#### 7.3.3 `EvtxStore` 结构体简化

```rust
/// EvtxStore 简化为 SQLite 的轻量封装。
///
/// 不再在内存中持有 Vec<EvtxEvent>，所有操作委托给 SQLite。
/// 线程安全由调用方的 Mutex 保证。
pub struct EvtxStore {
    db_path: String,
}

impl EvtxStore {
    pub fn new(db_path: String) -> Self {
        EvtxStore { db_path }
    }

    pub fn load_evtx_from_dir(&mut self, root: &str) -> Result<EvtxMeta, String> {
        // ... 见 7.3.2
    }

    pub fn query(&self, q: &EvtxQuery) -> Result<EvtxQueryResult, String> {
        let db = EvtxDatabase::new(&self.db_path)?;
        db.query(q)
    }
}
```

#### 7.3.4 `fetch_evtx_detail()` 增强

从 SQLite 查询详情（而非重新解析 .evtx），并在字段列表中追加：

```rust
pub fn fetch_evtx_detail(path: &str, record_id: u64) -> Result<EvtxEventDetail, String> {
    // 1. 从 SQLite 查记录（通过 EvtxStore 的 db_path）
    let store = get_evtx_store(); // 从 Tauri State 获取
    let db = EvtxDatabase::new(&store.db_path)?;
    let record = db.find_by_record_id(path, record_id)?;

    // 2. 构建字段列表
    let mut fields: Vec<EvtxEventField> = Vec::new();

    // 描述（第一个）
    if let Some(d) = &record.description {
        fields.push(EvtxEventField { label: "描述".into(), value: d.clone() });
    }

    // EventData 字段（翻译后）
    if let Some(json) = &record.event_data_json {
        // 解析 JSON 并生成翻译后的字段
    }

    // 异常提示
    if let Some(h) = &record.anomaly_hint {
        fields.push(EvtxEventField { label: "异常提示".into(), value: h.clone() });
    }

    // 关键字（新增）
    if let Some(kw) = &record.keywords {
        fields.push(EvtxEventField { label: "关键字".into(), value: kw.clone() });
    }

    // 级别
    fields.push(EvtxEventField {
        label: "级别".into(),
        value: format!("{} (Level {})", record.level_name.as_deref().unwrap_or("未知"), record.level),
    });

    // 操作码（新增）
    if let Some(op) = &record.opcode {
        fields.push(EvtxEventField { label: "操作码".into(), value: op.clone() });
    }

    // 时间
    if let Some(ts) = &record.timestamp {
        fields.push(EvtxEventField { label: "时间".into(), value: format_timestamp(*ts) });
    }

    // 进程 ID（新增）
    if let Some(pid) = record.process_id {
        fields.push(EvtxEventField { label: "进程 ID".into(), value: pid.to_string() });
    }

    // 线程 ID（新增）
    if let Some(tid) = record.thread_id {
        fields.push(EvtxEventField { label: "线程 ID".into(), value: tid.to_string() });
    }

    // 计算机
    if let Some(cn) = &record.computer {
        fields.push(EvtxEventField { label: "计算机".into(), value: cn.clone() });
    }

    // 用户（新增）
    if let Some(un) = &record.user_name {
        fields.push(EvtxEventField { label: "用户".into(), value: un.clone() });
    }

    // 日志（Channel 翻译）
    let ch_display = record.channel.as_deref().map(translate_channel).unwrap_or_default();
    fields.push(EvtxEventField { label: "日志".into(), value: ch_display });

    // 提供程序
    fields.push(EvtxEventField { label: "提供程序".into(), value: record.provider.unwrap_or_default() });

    // 事件 ID
    fields.push(EvtxEventField { label: "事件 ID".into(), value: record.event_id.unwrap_or_default() });

    Ok(EvtxEventDetail {
        record_id: record.record_id,
        file_name: record.file_name,
        path_label: record.path_label,
        timestamp: record.timestamp,
        provider: record.provider,
        event_id: record.event_id,
        level: record.level,
        channel: record.channel,
        computer: record.computer,
        anomaly_hint: record.anomaly_hint,
        fields,
        raw_xml: record.raw_xml.unwrap_or_default(),
    })
}
```

---

### 7.4 Phase 3b: SQLite 存储层 — `evtx_sqlite.rs`（新建）

```rust
//! SQLite-backed storage for EVTX events.
//!
//! # Schema
//!
//! ```sql
//! events       — 主表，一行一个事件（30 列宽表）
//! events_fts   — FTS5 全文搜索虚拟表（自动同步）
//! ```
//!
//! # Query Flow
//!
//! query_evtx(payload)
//!   → build_where_clause(q)  // levels + channels + search + time_range
//!   → SELECT * FROM events {WHERE} ORDER BY timestamp DESC LIMIT ? OFFSET ?
//!   → 反序列化为 EvtxQueryResult
//!
//! # Performance Notes
//!
//! - 每次查询走索引（timestamp, level, channel, provider, event_id）
//! - 全文搜索走 FTS5（O(log n) 外部合并查询）
//! - level_counts/channels 元数据从分析查询获取（聚合 GROUP BY）

use rusqlite::{params, Connection, Result as SqlResult};
use std::path::PathBuf;

pub struct EvtxDatabase {
    conn: Connection,
    db_path: PathBuf,
}

impl EvtxDatabase {
    /// 打开或创建 SQLite 数据库文件。
    pub fn new(db_path: &str) -> SqlResult<Self>;

    /// 创建所有表和索引（IF NOT EXISTS，幂等操作）。
    pub fn create_tables(&self) -> SqlResult<()>;

    /// 批量插入事件（事务内，5000 条一次 commit）。
    ///
    /// 使用 prepared statement + bind 而非逐条 SQL 拼接，减少 SQLite 编译开销。
    /// 使用 INSERT OR IGNORE 处理重复 event_record_id。
    pub fn insert_events(&self, events: &[EvtxEvent]) -> SqlResult<()>;

    /// 批量重建 FTS 索引（只在首次加载后调用）。
    pub fn rebuild_fts(&self) -> SqlResult<()>;

    /// 查询事件列表。
    ///
    /// 内部调用 build_where_clause 构建 SQL WHERE 子句。
    /// 返回 EvtxQueryResult（与现有 Tauri 接口兼容）。
    pub fn query(&self, q: &EvtxQuery) -> Result<EvtxQueryResult, String>;

    /// 获取单个事件详情（按 file_name + record_id 定位）。
    pub fn get_event_detail_by_record(
        &self, file_name: &str, record_id: u64
    ) -> Result<EvtxEvent, String>;

    /// 获取元数据（total, level_counts, channels）。
    pub fn get_meta(&self) -> Result<EvtxMeta, String>;

    /// 构建 WHERE 子句（核心逻辑）。
    fn build_where_clause(&self, q: &EvtxQuery) -> (String, Vec<Box<dyn rusqlite::types::ToSql>>);
}
```

---

### 7.5 Phase 4: Tauri 命令层 — `lib.rs`

#### 7.5.1 EvtxStore State 注册变更

```rust
// 现有:
// .manage(std::sync::Mutex::new(EvtxStore::new()))

// 改为:
// 注意：EvtxStore::new 现在接受 db_path，走 SQLite
.manage(std::sync::Mutex::new(EvtxStore::new(
    std::env::temp_dir()
        .join("hotech-evtx-cache.db")
        .to_string_lossy()
        .to_string()
)))
```

#### 7.5.2 Tauri 命令

```rust
#[tauri::command]
fn load_evtx(
    root: String,
    state: tauri::State<std::sync::Mutex<EvtxStore>>,
) -> Result<evtx_store::EvtxMeta, String> {
    let mut store = state.lock().map_err(|e| format!("锁错误: {}", e))?;
    store.load_evtx_from_dir(&root) // 内部走 SQLite
}

#[tauri::command]
fn query_evtx(
    payload: EvtxQueryPayload,
    state: tauri::State<std::sync::Mutex<EvtxStore>>,
) -> Result<evtx_store::EvtxQueryResult, String> {
    let store = state.lock().map_err(|e| format!("锁错误: {}", e))?;
    let q = EvtxQuery { ... };
    Ok(store.query(&q)?) // 内部走 SQLite
}

#[tauri::command]
fn fetch_evtx_detail(
    path: String,
    record_id: u64,
) -> Result<evtx_store::EvtxEventDetail, String> {
    // 通过 EvtxStore 从 SQLite 查记录
    // 可以保留重新解析 .evtx 作为 fallback
    evtx_store::fetch_evtx_detail(&path, record_id)
}
```

**对外接口不变**：前端无需改调用。

---

### 7.6 Phase 5: 前端

#### 7.6.1 `evtxStore.ts` — 类型扩展

```typescript
export interface EvtxEvent {
  // 原有字段（不变）
  record_id: number;
  file_name: string;
  path_label: string;
  timestamp: number | null;
  provider: string | null;
  event_id: string | null;
  level: number;
  channel: string | null;
  computer: string | null;
  anomaly_hint: string | null;
  preview: string;
  description: string | null;
  task_category: string | null;

  // 新增字段：
  provider_guid: string | null;
  qualifiers: number | null;
  version: number | null;
  level_name: string | null;
  opcode: string | null;
  opcode_raw: number | null;
  keywords: string | null;
  keywords_hex: string | null;
  process_id: number | null;
  thread_id: number | null;
  user_name: string | null;
  user_sid: string | null;
  activity_id: string | null;
  related_activity_id: string | null;
}
```

#### 7.6.2 `eventviewer.tsx` — 表格追加四列

列宽度（7→11 列）：

```typescript
"grid-template-columns":
  "minmax(9rem, 11rem) 5rem minmax(5rem, 6rem) minmax(10rem, 1.5fr) " +
  "minmax(6rem, 10rem) minmax(7rem, 10rem) minmax(10rem, 2fr) " +
  "minmax(6rem, 8rem) minmax(6rem, 8rem) minmax(5rem, 7rem) minmax(7rem, 10rem)",
```

列标题：

```typescript
["时间", "级别", "Event ID", "Provider", "Channel", "计算机", "任务类别",
 "Keywords", "OpCode", "PID", "用户"]
```

渲染逻辑：

```typescript
// Keywords 列 — 优先 FormatMessageW 结果，fallback hex
<div class={`${tdCls}`}>{event!.keywords ?? event!.keywords_hex ?? "—"}</div>

// OpCode 列
<div class={`${tdCls}`}>{event!.opcode ?? "—"}</div>

// PID 列
<div class={`${tdCls} tabular-nums`}>{event!.process_id?.toString() ?? "—"}</div>

// 用户列 — 优先用户名，fallback SID
<div class={`${tdCls}`}>{event!.user_name ?? event!.user_sid ?? "—"}</div>
```

#### 7.6.3 `EventViewerDetail.tsx` — 详情字段追加

无需大改，因为所有新增字段已经在 Rust 端 `fetch_evtx_detail` 的 `fields` 列表中追加了（见 7.3.4）。前端直接 `<For each={d().fields}>` 遍历即可显示新字段。

---

## 8. 附录

### 附录 A：Cargo.toml 依赖变更

```toml
# apps/gui/src-tauri/Cargo.toml

[dependencies]
# 已有（bundled 包含 SQLite + FTS5）
rusqlite = { version = "0.37", features = ["bundled"] }

# 新增：用于 LookupAccountSidW
[target.'cfg(windows)'.dependencies]
windows-sys = { version = "0.52", features = [
    "Win32_Foundation",
    "Win32_Security",           # ConvertStringSidToSidW
    "Win32_Security_Authorization",  # LookupAccountSidW
] }
```

注：如果 `windows-sys` 已存在（`evtx_format.rs` 已使用），只需补充缺少的 features。

### 附录 B：详情面板字段顺序（最终版）

```
描述                          ← FormatMessageW（含 EventData 值替换）
  [EventData 字段列表]          ← 翻译后的字段名 + 值
  异常提示                     ← hotech_evtx 检测
  关键字                       ← NEW: EvtFormatMessage(Keywords)
  级别                         ← level_name (Level N)
  操作码                       ← NEW: EvtFormatMessage(Opcode)
  时间                         ← 本地化格式
  进程 ID                      ← NEW
  线程 ID                      ← NEW
  计算机
  用户                         ← NEW: SID → UserName
  日志
  提供程序
  事件 ID
[详细 XML]                     ← 可折叠
```

### 附录 C：向后兼容策略

1. **Tauri 接口不变**：`load_evtx` / `query_evtx` / `fetch_evtx_detail` 的 JSON 输入输出签名保持不变
2. **新增字段为 `Option`**：旧前端忽略 null 值，新前端显示新增列
3. **前端默认值**：新增列使用 `"—"` 占位，数据为空时不突兀
4. **SQLite 和内存共存期**：`EvtxStore` 可以保留内存 fallback（非 Windows 平台无 SQLite 也可用）
5. **增量加载**：不强制要求一次全部加载完——SQLite 存储后可以部分预览

### 附录 D：术语表

| 术语 | 说明 |
|------|------|
| **EVTX** | Windows Vista 引入的 XML Event Log 二进制格式文件 |
| **BXmlStream** | EVTX 内部使用的 Binary XML token 流编码 |
| **ElfChunk** | EVTX 文件中 64KB 大小的数据块 |
| **EvtFormatMessage** | wevtapi.dll 中格式化事件消息的 API，支持 7 种 flag |
| **FormatMessageW** | kernel32.dll 中格式化消息字符串的底层 API |
| **WINEVT** | `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\WINEVT` 注册表分支 |
| **EventLog** | `HKLM\SYSTEM\CurrentControlSet\Services\EventLog` 注册表分支（旧） |
| **FTS5** | SQLite 的全文搜索扩展（Full-Text Search v5） |
| **Provider** | 事件提供程序（发布事件的组件，如 "Kernel-Power"） |
| **Channel** | 事件日志分类（如 System、Security、Application） |
| **Keywords** | 事件的关键字位掩码（标识事件类别，如"审核成功"） |
| **OpCode** | 事件的操作码（标识操作类型，如 Start/Stop/Info） |
| **Qualifiers** | 旧版 EventID 限定符（Vista 前版本使用） |
| **SID** | Windows 安全标识符（Security Identifier） |
