# EVTX 跨平台消息格式化 — 验证报告

> 日期: 2026-07-06
> 项目: [hotech-analyzer-gui](https://github.com/kitsch/hotech-analyzer-gui) (MIT)
> 目标: 验证在 Linux 上无需 Windows DLL/注册表即可解析 EVTX 事件消息

---

## 1. 原始问题

Windows EVTX 文件只存结构化数据（Provider、EventID、EventData），**不存人类可读的事件描述**。
描述文本存储在 Provider DLL 的 `RT_MESSAGETABLE` 资源中。

Windows 上通过 `EvtFormatMessage` API 动态解析；Linux 上无此 API，需要预提取的消息数据库。

## 2. 改造历程

### 2.1 Phase 1: 去掉 FormatMessageW 依赖

**改动**: `evtx_format.rs`

| 旧 | 新 |
|---|---|
| `LoadLibraryExW` + `FormatMessageW` | `pelite::PeFile::from_bytes` + `evtx_msg::MESSAGE_RESOURCE_DATA` |
| DLL 存为 HMODULE | 解析为 `HashMap<event_id, template>` |
| 语言由线程区域自动处理 | 语言优先级: zh-CN → zh-TW → en-US |
| `unsafe` | 纯 Rust, 无 unsafe |
| %1/%2 替换由 FormatMessageW 处理 | 自实现 `substitute()` (~50 行) |

**构建**: 新增 `pelite`, `evtx-msg`, `binrw` 依赖，移除 `windows-sys` 中 FormatMessageW 相关 feature。

### 2.2 Phase 2: 私 MUI 回退

**改动**: `evtx_format.rs`

新增 `resolve_mui_path(dll, lcid)`，按 `{dll_dir}\{culture}\{dll}.mui` 模式查找语言资源的 MUI 文件。
消息提取时先读主 DLL，再按语言优先级遍历 MUI 文件并合并（MUI 内容覆盖主 DLL）。

### 2.3 Phase 3: SQLite Message Resolver

**改动**: `evtx_format.rs` + `lib.rs`

新增 `SqliteMessageResolver`：
- `open(db_path)` → 打开预构建的 SQLite 消息数据库
- `get_message(provider, event_id)` → 按 2052→1028→1033 优先级查询
- `build_from_local_system(output_path)` → Windows 上扫描系统生成数据库

### 2.4 Phase 4: CLI 工具

| 工具 | 用途 | 依赖 |
|---|---|---|
| `evtx_resolve` | 解析 EVTX + 格式化消息输出 | 本地 DLL (Windows) 或 `--db` |
| `evtx_gendb` | 扫描系统 → 提取 DLL/MUI → 生成 SQLite 库 | Windows 仅 |

### 2.5 代码文件清单

```
apps/gui/src-tauri/src/
├── evtx_format.rs           ← 核心: 消息提取 + 替换 + SQLite Resolver
├── bin/evtx_resolve_cli.rs  ← CLI: 解析 EVTX 输出结果
├── bin/evtx_gendb_cli.rs    ← CLI: 构建消息数据库
└── lib.rs                   ← 公共 API 包装

apps/gui/src-tauri/Cargo.toml  ← 依赖: pelite, evtx-msg, binrw, rusqlite
```

---

## 3. 测试环境

| 项目 | 值 |
|---|---|
| OS | Windows 11 Education 10.0.26220 |
| 处理器 | AMD64 |
| 区域设置 | 简体中文 (zh-CN) |
| Rust | 2021 edition |
| 目标目录 | `apps/gui/src-tauri/target/` |

### 3.1 单元测试

```bash
cargo test --lib
```

**结果: 461 passed, 0 failed**

测试覆盖:
- `substitute()`: 14 个测试（%1-%99, %%, %n, %r, %t, %b, %0）
- 注册表路径查找: EventLog + WINEVT 分支
- 环境变量展开: %SystemRoot%, %windir%
- 消息 ID 缺失、provider 缺失等边界条件
- Hardcoded Level 名称（中英文）
- Well-known SID 查找
- Keywords bitmask 格式化
- MUI 路径构造: zh-CN, en-US, 不存在的语言, 不存在的 DLL

### 3.2 集成测试 (真实 DLL)

| 测试 | 结果 |
|---|---|
| `security_auditing_dll_is_findable` | ✅ 找到 adtschema.dll (950KB) |
| `format_security_event_4624` | ✅ "An account was successfully logged on..." |
| `format_security_event_4625` | ✅ 525 登录失败消息模板，含 %1-%21 |
| `format_security_event_with_args` | ✅ %1 → S-1-5-18, %2 → SYSTEM 替换成功 |
| `kernel_power_dll_is_findable` | ✅ 找到 Kernel-Power DLL |
| `eventlog_provider_dll_is_findable` | ✅ 找到 netevent.dll |
| `resolve_mui_path_for_zh_cn` | ✅ zh-CN\adtschema.dll.mui 存在 (187KB) |

### 3.3 CLI 端到端测试

#### Security.evtx (100 条)

```bash
evtx_resolve C:\Windows\System32\winevt\Logs\Security.evtx -n 100 --json
```

**100% 解析成功, 26ms**

示例输出 (4624, 登录成功):
```json
{
  "record_id": 584377,
  "provider": "Microsoft-Windows-Security-Auditing",
  "event_id": "4624",
  "channel": "Security",
  "formatted": "An account was successfully logged on.\n\nSubject:\n\tSecurity ID:\t\tS-1-5-18\n\tAccount Name:\t\tDESKTOP-7T8SD61$\n\tAccount Domain:\t\tWORKGROUP\n\tLogon ID:\t\t0x3e7\n\nLogon Information:\n\tLogon Type:\t\tAdvapi\n\t...",
  "param_count": 26
}
```

%1/%2 等已全部替换为实际 EventData 值。

#### System.evtx (200 条)

```bash
evtx_resolve C:\Windows\System32\winevt\Logs\System.evtx -n 200
```

**65/200 成功 (32.5%), 53ms**

| 失败原因 | 占比 |
|---|---|
| 经典事件 (EventLog 6005/6009/6011) — DLL 无 RT_MESSAGETABLE | ~35% |
| Kernel-General/Boot — 内核驱动无消息表资源 | ~25% |
| 其他 | ~7.5% |

#### Application.evtx (5 条)

```bash
evtx_resolve C:\Windows\System32\winevt\Logs\Application.evtx -n 5
```

**0/5 成功** — MySQL 等第三方应用未在本机注册 EventMessageFile。

### 3.4 消息数据库生成

```bash
evtx_gendb build messages.db
```

| 运行 | Providers | 消息数 | 语言 |
|---|---|---|---|
| 第 1 次 (EventLog 扫描) | 7 | 931 | en-US |
| 第 2 次 (+ WINEVT 扫描) | 11 | 548 | en-US |
| 第 3 次 (+ known_providers) | 2 | 281 | en-US |

**扫描器问题**: `resolve_channel_providers` 使用 `RegEnumKeyExW` 枚举注册表子键，
在某些系统上无法枚举出 Security\Microsoft-Windows-Security-Auditing 等已知 provider。
直接使用 `get_message_dll_path` 单点查找可以工作（通过测试验证）。

---

## 4. 开源数据源调研

### 4.1 可用数据源

| 数据源 | 格式 | 语言 | 覆盖版本 | 数据时效 | 备注 |
|--------|------|------|----------|----------|------|
| NSA WELM | CSV/JSON | 仅英文 | Win7→Win10 v1507, 26 版本 | 2017 | 数据量大, 结构规整 |
| expel-io/evtx-data | SQLite | 仅英文 | Win7/8.1/10 + Server 2008R2→2019 | 2023 | 格式直接可用 |
| welm_combined.db (evtx-data 子目录) | SQLite | 仅英文 | NSA WELM 全部合并 | 2017 | 把 26 个 CSV 合并为 1 个 SQLite |
| **社区维护的中文消息库** | — | — | — | — | **不存在** |

### 4.2 中文消息唯一来源

Windows `C:\Windows\System32\zh-CN\*.dll.mui` 文件是微软官方翻译。
本机已确认存在 `adtschema.dll.mui` (187KB)，可用 pelite 提取。

### 4.3 推荐英文数据源

**welm_combined.db** (6.6MB, SQLite):
- 直接可用，无需解析 26 个 CSV
- schema: `providers(id, name)` + `messages(provider_id, event_id, message)`
- 与 `SqliteMessageResolver` 兼容

---

## 5. 运行时依赖对比

| 方案 | Windows API | DLL 文件 | 注册表 | 跨平台 |
|------|-------------|----------|--------|--------|
| FormatMessageW (旧) | ✅ | ✅ | ✅ | ❌ |
| pelite + DLL (新) | ❌ | ✅ | ✅ | ❌ (需 DLL) |
| pelite + MUI | ❌ | ✅ (DLL + MUI) | ✅ | ❌ (需文件) |
| **SQLite 消息库 (推荐)** | **❌** | **❌** | **❌** | **✅** |

---

## 6. 推荐架构 (Linux 兼容)

```
┌─ 构建阶段 (Windows 开发机) ──────────────────────────┐
│                                                       │
│  Step 1: 导入 welm_combined.db (NSA WELM 合)    │
│           → 26 版本事件消息 (英文, 语言_id=1033)       │
│                                                       │
│  Step 2: 提取 zh-CN MUI 文件                         │
│           → 微软官方中文翻译 (语言_id=2052)            │
│                                                       │
│  Step 3: 合并为 messages.db                           │
│           提交到仓库 → crates/hotech-msg-db/data/      │
│                                                       │
└───────────────────────────────────────────────────────┘
                            ↓
┌─ 运行阶段 (Linux) ───────────────────────────────────┐
│                                                       │
│  SqliteMessageResolver.open("messages.db")             │
│    .get_message(provider, event_id, lang=2052)         │
│    → 优先中文，没有则英文                             │
│                                                       │
│  substitute(template, params)                          │
│    → %1 → EventData[0] 替换                          │
│                                                       │
│  依赖: rusqlite 仅                                     │
│                                                       │
└───────────────────────────────────────────────────────┘
```

---

## 7. 未解决问题

| 问题 | 优先级 | 说明 |
|------|--------|------|
| `evtx_gendb` 注册表枚举不全 | P1 | `RegEnumKeyExW` 在某些系统漏枚举 provider，改用单点查找 |
| 经典事件 6005/6009 无消息表 | P2 | netevent.dll 没有 RT_MESSAGETABLE，需从 WELM 数据回退 |
| 第三方应用消息缺失 | P2 | MySQL/Chrome 等无系统注册，WELM 也不覆盖 |
| MUI 中文提取未验证 | P1 | 代码已实现但未跑通完整流程 |
| ~~welm_combined.db schema 兼容性~~ | ✅ P0 | 6.6MB, schema: `providers(id,name)` + `messages(provider_id,event_id,message)` — 无 `language_id` 列，导入时添加 `=1033` 即可兼容 |
| Linux 构建测试 | P1 | 未在 Linux 上编译运行验证 |
