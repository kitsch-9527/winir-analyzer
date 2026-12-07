# evtx-msg-db 项目设计文档

> 日期: 2026-07-06
> 状态: 设计阶段，待实现
> 许可: MIT

---

## 1. 概述

### 1.1 项目目标

为跨平台 EVTX 解析工具提供**预构建的双语消息数据库**，使 Linux/macOS 无需依赖 Windows
DLL 即可获取人类可读的事件描述。

### 1.2 解决的问题

Windows EVTX 文件不存储消息文本，只存储 EventID。
消息模板存储在 Provider DLL 的 `RT_MESSAGETABLE` 资源中，通过 `EvtFormatMessage` API 解析。
Linux 上没有此 API，也无法加载 Windows DLL。

解决方式：在 Windows 开发机上将 DLL/MUI 消息表提取为 SQLite 数据库，随项目分发，全平台读取。

### 1.3 现有验证

已完成端到端验证：

```
adtschema.dll           → pelite 解析 → 544 条英文消息 ✅
zh-CN/adtschema.dll.mui → pelite 解析 → 544 条中文消息 ✅
→ SQLite 中英双语存储 + 查询 ✅
→ substitute(%1, %2) 替换 ✅
```

---

## 2. 仓库结构

```
evtx-msg-db/
│
├── README.md                   ← 项目简介、用法徽章、快速开始
├── LICENSE                     ← MIT
│
├── crates/
│   ├── msg-db-core/            ← 运行时库，全平台编译
│   │   ├── Cargo.toml
│   │   └── src/lib.rs
│   │
│   └── msg-db-extract/         ← 构建工具，Windows 仅
│       ├── Cargo.toml
│       └── src/
│           ├── main.rs
│           ├── scanner.rs      ← 注册表枚举
│           ├── extractor.rs    ← PE/MUI 解析
│           └── merger.rs       ← 多源合并
│
├── cli/
│   ├── msg-resolve/            ← 查询 CLI (全平台)
│   │   ├── Cargo.toml
│   │   └── src/main.rs
│   │
│   └── msg-extract-cli/        ← 提取 CLI (Windows 仅)
│       ├── Cargo.toml
│       └── src/main.rs
│
├── data/
│   └── releases/               ← 预构建的 SQLite DB 发布文件
│       ├── win10-22h2.db
│       ├── win11-24h2.db
│       └── all.db
│
├── .github/workflows/
│   ├── build-db.yml            ← CI: Windows runner 构建 DB
│   └── release.yml             ← 发布 workflow
│
└── docs/
    ├── schema.md               ← 数据库 Schema
    ├── contributing.md         ← 贡献指南
    └── releases.md             ← 发布策略
```

---

## 3. 数据库 Schema

### 3.1 核心表

```sql
-- Provider 表
CREATE TABLE providers (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL UNIQUE,       -- 如 "Microsoft-Windows-Security-Auditing"
    channel     TEXT,                       -- 如 "Security", "System"
    dll_path    TEXT,                       -- 来源 DLL 路径 (提取时记录)
    windows_build TEXT                     -- Windows 版本/构建号
);

-- 消息表 (中英双语共存)
CREATE TABLE messages (
    provider_id INTEGER NOT NULL REFERENCES providers(id),
    event_id    INTEGER NOT NULL,           -- 事件 ID, 如 4624
    message     TEXT NOT NULL,              -- 消息模板, 含 %1 %2 占位符
    language_id INTEGER NOT NULL DEFAULT 1033,  -- LCID 语言代码
    PRIMARY KEY (provider_id, event_id, language_id)
);

-- 语言代码索引
CREATE INDEX idx_messages_lang ON messages(language_id);
CREATE INDEX idx_messages_provider ON messages(provider_id);
```

### 3.2 元数据表

```sql
-- 系统元数据
CREATE TABLE _meta (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
-- 预设键值:
--   schema_version  = "1"
--   os_version      = "Windows 11 Enterprise 24H2"
--   build_number    = "26220"
--   scan_date       = "2026-07-06T10:30:00Z"
--   language_codes  = "1033,2052,1028"
--   provider_count  = "152"
--   message_count   = "20680"

-- 语言代码参照
CREATE TABLE _languages (
    id    INTEGER PRIMARY KEY,  -- LCID, 如 2052
    code  TEXT NOT NULL,        -- 如 "zh-CN"
    name  TEXT NOT NULL,        -- 如 "中文(简体)"
);
```

### 3.3 数据示例

```sql
-- providers
INSERT INTO providers (id, name, channel, dll_path, windows_build)
VALUES (1, 'Microsoft-Windows-Security-Auditing', 'Security',
        '%SystemRoot%\system32\adtschema.dll', '10.0.26220');

-- messages: 4624 中英双语
INSERT INTO messages (provider_id, event_id, message, language_id)
VALUES (1, 4624,
        'An account was successfully logged on.%n%nSubject:%n%tSecurity ID:%t%t%1...',
        1033);   -- English

INSERT INTO messages (provider_id, event_id, message, language_id)
VALUES (1, 4624,
        '已成功登录帐户。%n%n使用者:%n%t安全 ID:%t%t%1...',
        2052);   -- 中文(简体)
```

---

## 4. 模块设计

### 4.1 msg-db-core (运行时库)

**用途**: 被下游项目引入，提供数据库查询和参数替换。

**依赖**: `rusqlite` (bundled 特性，不需要系统安装 SQLite)

**公共 API**:

```rust
// === 打开 ===
pub fn open(path: &str) -> Result<MessageDb, DbError>
pub fn open_default() -> Result<MessageDb, DbError>
    // 查找优先级: $MSGD_DB_PATH > ./messages.db
    //            > ~/.hotech/evtx_messages.db

// === 查询 ===
impl MessageDb {
    // 按语言优先级查询 (2052 → 1028 → 1033 → 0)
    pub fn get_message(&self, provider: &str, event_id: u32)
        -> Option<String>;

    // 指定语言查询
    pub fn get_message_lang(&self, provider: &str, event_id: u32, lang: u32)
        -> Option<String>;

    // 元数据查询
    pub fn get_meta(&self, key: &str) -> Option<String>;
    pub fn provider_count(&self) -> usize;
    pub fn message_count(&self) -> usize;
    pub fn available_languages(&self) -> Vec<(u32, String, String)>;
}

// === 参数替换 ===
pub fn substitute(template: &str, params: &[&str]) -> String;
    // %1-%99: 替换为 params[N-1]
    // %%: 字面 %
    // %n: \r\n, %r: \r, %t: \t, %b: 空格, %0: 截断

// === 错误类型 ===
pub enum DbError {
    OpenFailed(String),
    QueryFailed(String),
    InvalidPath,
    NoDefaultDb,
}
```

**不依赖**: 任何 Windows API，`pelite`，系统库。`rusqlite(bundled)` = 全平台编译。

### 4.2 msg-db-extract (构建工具)

**用途**：在 Windows 机器上扫描系统，提取消息表输出 SQLite。

**依赖**：`pelite` + `binrw` + `windows-sys`（仅在 Windows 编译）

**核心流程**：

```
1. Scanner: 注册表枚举
   ├── EventLog\{channel}\{provider} → EventMessageFile
   │   含 channel: Security, System, Application, Setup ...
   └── WINEVT\Publishers\{GUID} → MessageFileName
       读取 Provider 显示名 + GUID

2. Extractor: PE 消息表解析
   ├── 主 DLL → parse_message_table_from_pe → 英文 (1033)
   ├── zh-CN\{dll}.mui → parse_message_table_from_pe → 中文 (2052)
   └── zh-TW\{dll}.mui → parse_message_table_from_pe → 繁体 (1028)

3. Merger: 多源合并
   ├── 同 provider 跨版本去重 (事件 ID 冲突以更新者为准)
   ├── 同 provider 跨语言补充 (英 + 中 + 繁)
   └── 写入 _meta、_languages
```

**关于 `parse_message_table_from_pe`**：

```
已在本项目验证通过:
  adtschema.dll (950KB)  → 544 条英文 ✅
  zh-CN/adtschema.dll.mui (187KB) → 544 条中文 ✅
  提取逻辑: pelite 定位 RT_MESSAGETABLE 资源
            → binrw 解析 MESSAGE_RESOURCE_DATA
            → 按语言 ID 分类输出 HashMap<lang, HashMap<event_id, String>>
```

### 4.3 CLI 工具

#### msg-resolve (全平台)

```
Usage:
  msg-resolve <db> <provider> <event_id>         查询单条消息
  msg-resolve <db> --evtx <file.evtx> [--lang N]   解析 EVTX 文件
  msg-resolve <db> --info                         显示数据库统计
  msg-resolve <db> --providers                    列出所有 Provider

Options:
  --lang <lcid>     语言代码 (默认: 2052→1033)
  --params <json>   替换参数 JSON 数组
  --table           表格输出
  --json            JSON Lines 输出
```

#### msg-extract (Windows 仅)

```
Usage:
  msg-extract scan                   扫描并列出可提取的 Provider
  msg-extract build --db out.db      提取 + 输出数据库
  msg-extract update --db out.db     增量更新已有数据库
  msg-extract merge --db out.db --src other.db  合并两个数据库

Options:
  --lang <lcids>    提取的语言代码 (默认: 1033,2052,1028)
  --meta-only       只导出元数据（不做完整提取）
  --verbose         详细输出
```

---

## 5. 发布策略

### 5.1 数据库版本

```
命名: {os_family}-{release}-{build}.db
  例: win11-24h2-26220.db
       win10-22h2-19045.db
       winserver-2025-26100.db

合并版: all.db (包含所有版本数据，按 provider 合并)
```

### 5.2 发布周期

| 触发 | 频率 | 操作 |
|------|------|------|
| 定时 | 每周 | GitHub Actions Windows runner 构建最新 DB |
| 新 Windows 版本 | 按需 | 手动触发，指定 OS 版本参数 |
| 修复数据 | 按需 | 重建特定版本的 DB |

### 5.3 分发渠道

```
1. GitHub Releases (主渠道)
   → GitHub Release 页面下载 .db 文件

2. crates.io
   msg-db-core = "0.1"

3. 直接仓库引用
   msg-db-core = { git = "https://github.com/<org>/evtx-msg-db" }

4. 编译时自动下载 (feature = "bundled-db")
   // 自动下载匹配当前 OS 的最新 DB
```

---

## 6. 覆盖范围

### 6.1 本机已验证提取

| Provider | DLL | 英文 | 中文 (MUI) |
|----------|-----|------|------------|
| Microsoft-Windows-Security-Auditing | adtschema.dll | 544 | 544 |
| Microsoft-Windows-Kernel-Power | 待提取 | — | — |
| Microsoft-Windows-Eventlog | netevent.dll | ❌ 无 RT_MESSAGETABLE | ❌ |
| 其他系统 Provider | 多个 DLL | 待扫描 | 待扫描 |

### 6.2 有消息表的系统 DLL

已发现的提供消息表的 DLL 示例：

| DLL | Provider 覆盖 | 消息数 |
|-----|--------------|--------|
| adtschema.dll | Security-Auditing | 544 |
| Authz.dll | Authorization | — |
| KernelBase.dll | 内核事件 | — |
| wmicook.dll | WMI | — |
| vmswitch.sys | Hyper-V 虚拟交换机 | — |

### 6.3 无消息表的已知情况

| DLL | Provider | 原因 |
|-----|----------|------|
| netevent.dll | EventLog (6005/9/11) | 经典事件系统，无 RT_MESSAGETABLE |
| ntoskrnl.exe | Kernel-General/Boot | 内核模式驱动，消息表使用不同机制 |
| 第三方应用 DLL | MySQL, Chrome, etc. | 未注册 EventMessageFile |

---

## 7. 依赖关系

```
msg-resolve (CLI)
    └── msg-db-core
         └── rusqlite (bundled)    ← 全平台，零系统依赖

msg-extract (CLI)
    └── msg-db-extract
         ├── pelite                ← PE 解析，全平台
         ├── binrw                 ← 二进制读取
         ├── rusqlite              ← SQLite 输出
         └── windows-sys           ← 注册表读取 (仅 Windows)
```

---

## 8. 与主项目的集成

```toml
# hotech-analyzer-gui/Cargo.toml
[dependencies]
msg-db-core = { git = "https://github.com/<org>/evtx-msg-db" }
```

```rust
// 运行时查询
let db = msg_db_core::MessageDb::open("data/win11-24h2.db")?;
let msg = db.get_message("Microsoft-Windows-Security-Auditing", 4624)?;
// → "已成功登录帐户。..."
let rendered = msg_db_core::substitute(&msg, &["S-1-5-18", "SYSTEM"]);
// → "已成功登录帐户。使用者: 安全 ID: S-1-5-18..."
```

---

## 9. 未解决问题

| 问题 | 优先级 | 说明 |
|------|--------|------|
| 经典事件 (6005/9) 消息来源 | P2 | netevent.dll 无消息表，需从 WEVTUTIL 或硬编码覆盖 |
| 第三方 provider 覆盖 | P3 | MySQL/Chrome 等不注册消息 DLL |
| 增量更新的冲突策略 | P2 | 同 provider 同 event_id 不同版本用哪个？ |
| DB 大小优化 | P3 | ~20MB 对于全部 Windows 版本合并版 |
| CI 构建时间 | P2 | Windows runner 扫描注册表 + 解析 DLL 耗时 |
