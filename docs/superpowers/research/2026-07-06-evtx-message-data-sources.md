# EVTX 事件消息数据源调研

> 日期: 2026-07-06
> 项目许可: MIT

## 目标

为跨平台（Linux/macOS/Windows）EVTX 渲染器提供消息格式化能力。
运行时 0 DLL 依赖，使用预构建的消息数据库。

## 可用的开源消息数据源

### 1. NSA WELM (CC0)

| 字段 | 值 |
|------|-----|
| 地址 | https://github.com/nsacyber/Windows-Event-Log-Messages |
| 格式 | CSV / JSON |
| 核心文件 | `events.csv`: Provider, ID, Value, Level, Version, Task, Opcode, Keywords, LoggedTo, **Message**, Parameters |
| 覆盖 | Win7 → Win10 v1507，26 版本，~45K 事件/版本 |
| 时效 | 2017 年（陈旧） |
| 语言 | 仅英文 |

### 2. expel-io/evtx-data (无 license, fork from Velocidex)

| 字段 | 值 |
|------|-----|
| 地址 | https://github.com/expel-io/evtx-data |
| 格式 | SQLite `.db`，直接可用 |
| Schema | `providers(id, name)` + `messages(provider_id, event_id, message)` |
| 覆盖 | Win7/8.1/10 + Server 2008R2→2019 |
| 时效 | 2023 归档 |
| 语言 | 仅英文 |

### 3. welm_combined.db (evtx-data 的 welm 子目录)

`welm/welm_combined.db` 是把 NSA WELM 的多个版本 events.csv 合并成一个 SQLite 数据库，
覆盖所有 26 个 Windows 版本。schema 兼容。

### 4. 中文消息

**社区没有现成的中文消息库。** 中文只能从 Windows MUI 文件提取。

## 推荐方案

### English 来源: welm_combined.db

evtx-data 里的 `welm/welm_combined.db` 是 NSA WELM 全部 26 版本的合并，
格式为 SQLite，可直接用。无需处理 26 个 CSV 文件。

### 中文来源: MUI 提取

使用 `pelite` 解析 `zh-CN/*.dll.mui` 文件提取中文翻译，存入同数据库。

### 运行时架构

```
┌─ 构建阶段 (Windows) ─────────────────────────────┐
│                                                   │
│  merge_welm + extract_mui → messages.db           │
│  简体中文 + 繁体中文 + English                     │
│                                                   │
│  输出: crates/hotech-msg-db/data/messages.db      │
│        提交到仓库，随版本发布                      │
│                                                   │
└───────────────────────────────────────────────────┘
                         ↓
┌─ 运行阶段 (Linux / macOS / Windows) ─────────────┐
│                                                   │
│  hotech-msg-db crate                              │
│    SqliteMessageResolver                          │
│      .get_message("Microsoft-Windows-Security-     │
│                   Auditing", 4624, lang=2052)      │
│      → "帐户已成功登录..."                         │
│                                                   │
│    substitute(template, params)                   │
│      → "%1 → SYSTEM" 替换                        │
│                                                   │
│  依赖: rusqlite 仅                                 │
│  全平台编译                                        │
└───────────────────────────────────────────────────┘
```

### 待验证项

- [ ] welm_combined.db 的 schema 是否与我们的 SqliteMessageResolver 兼容
- [ ] adtschema.dll.mui 能否完整提取中文消息（544 条都有 zh-CN 吗）
- [ ] 中英双语合并后查性能（SQLite 索引）
- [ ] 离线 fallback 处理（未覆盖的 provider）
