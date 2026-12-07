> ⚠️ **本文档是格式逆向记录，已无对应实现（2026-09-18）** —— hrlog（HIPS/HIPSLog）功能整条下线：
> 渲染器 `hrlog-view`、管线、算子 `HrLogOperator`、`application/hrlog_store.rs`、对拍探针与夹具均已删除。
> 本文件作为**格式知识**保留（HrLogV3 表结构、字段语义、翻译表），供未来若要重做时参考；
> 引用它的代码路径已不存在。决策记录见 `docs/philosophy-review-2026-09-18.md`。

# HipsLog.exe 日志格式完整参考文档

> 火绒安全 Sysdiag (火绒剑) HIPS 日志格式逆向分析
> 程序: HipsLog.exe (hr_sysdiag-app-60)
> 数据库: SQLite via HipsDB.dll

---

## 目录

1. [数据库架构](#1-数据库架构)
2. [日志分类总表](#2-日志分类总表)
3. [通用字段定义](#3-通用字段定义)
4. [日志类型详解](#4-日志类型详解)
5. [枚举字典全集](#5-枚举字典全集)
6. [Schema 格式参考](#6-schema-格式参考)
7. [附录](#7-附录)

---

## 1. 数据库架构

### 1.1 日志数据库 (log.db)

**数据库:** SQLite (通过 `HipsDB.dll` 封装访问)  
**物理位置:** `%ProgramData%\Huorong\Sysdiag\db\log.db`  
**自动发现:** 扫描候选路径中的 `db/log.db` 或 `log.db`，递归子目录最多 3 层

**数据表结构:**

```sql
CREATE TABLE HrLogV3 (
    id      INTEGER PRIMARY KEY AUTOINCREMENT,
    fid     INTEGER,      -- Feature ID (功能模块 ID)
    fname   TEXT,         -- Feature name (功能英文名称)
    ts      INTEGER,      -- Timestamp (Unix 时间戳)
    detail  TEXT          -- JSON 详情体
);
```

表名可能带版本后缀: `HrLogV3`, `HrLogV3_60` 等。

### 1.2 通用日志结构

每条日志 JSON 序列化后具有如下顶层结构：

```json
{
  "guid": <int64>,           // 全局唯一 ID (二进制字符串/整数)
  "fid": <int>,              // 功能模块 ID (Feature ID)
  "detail": { <object> },    // 日志详情体 (结构因 fname 而异)
  "version": {               // 版本信息 (写入时附带)
    "product": "<string>",   // 火绒版本号
    "dbtime": <int64>        // 数据库时间戳 (Unix)
  },
  "id": <int>                // 数据库自增 ID
}
```

**FID (Feature ID) 与 fname 的对应：**

| fid | fname 分组 | 说明 |
|---|---|---|
| 1 | 恶意软件/风险软件 | 实时监控、病毒扫描检出 |
| 2 | 文件保护类 | `hips_fileprot` → 旧版 |
| 3 | 注册表保护类 | `hips_regprot` → 旧版 |
| 4 | 进程保护类 | `hips_procprot` → 旧版 |
| 5 | 启动项保护类 | `hips_runprot` → 旧版 |
| 6 | PUA 防护类 | `pua` / `hips_pua` |
| 7 | 网络防护类 | `intrusion`, `ipattack`, `botnet`, `rlogin`, `waf`, `tpp`, `tls`, `ipproto`, `ipblacklist`, `malsite` |
| 8 | 系统防护类 | `sysprot` |
| 9 | 应用控制类 | `appprot`, `appnetctrl`, `apprunctrl`, `cameraprot`, `privacy`, `customprot` |
| 10 | 升级更新 | `update` |
| 11 | 扫描任务 | `scan` |
| 12 | 系统修复 | `sysrepair` |
| 13 | 系统清理 | `sysclean` |
| 14 | 漏洞修复 | `leakrepair` |
| 15+ | 其他模块 | 不固定 |

> **重要:** 新版 log.db 使用 `fname` 字段替代旧版 HipsLog.exe 中的 `log_category`。在分析时需要同时支持两种格式。

### 1.3 日志数据流

```
HipsDaemon.exe (实时监控/检测)
    │  写入
    ▼
log.db → HrLogV3 表
    │  HipsDB.dll 封装
    ▼
HipsLog.exe (日志查看器 GUI)
    │  读取并展示
    ▼
用户界面 (DuiLib)
```

### 1.4 关联数据库文件

| 文件 | 路径 | 用途 |
|---|---|---|
| **applog.db** | `%ProgramData%\Huorong\Sysdiag\applog.db` | 应用程序日志 |
| **hips.db** | `db\hips.db` | HIPS 规则/配置 |
| **behav.db** | `db\behav.db` | 行为分析规则 |
| **malurl.db** | `db\malurl.db` | 恶意网址库 |
| **appprot.db** | `db\appprot.db` | 应用防护规则 |
| **sysclean.db** | `db\sysclean.db` | 系统清理规则 |
| **sysrepair.db** | `db\sysrepair.db` | 系统修复规则 |
| **leakrepair.db** | `db\leakrepair.db` | 漏洞修复规则 |
| **hrfw.db** | `db\hrfw.db` | 防火墙规则 |
| **popblk.db** | `db\popblk.db` | 弹窗拦截规则 |
| **ipflt.db** | `db\ipflt.db` | IP 过滤规则 |
| **ipproto.db** | `db\ipproto.db` | IP 协议规则 |

---

## 2. 日志分类总表

### 2.1 六组功能分类

火绒日志按功能分为 **6 大组**，共 **38 种** 日志类型：

#### 病毒防护 (6种)
| fname | 中文名 | 说明 |
|---|---|---|
| `scan` | 病毒查杀 | 全盘/快速/自定义扫描结果 |
| `filemon` | 文件实时监控 | 文件操作实时扫描 |
| `behavior` | 恶意行为监控 | 程序行为分析 |
| `udiskmon` | U盘保护 | USB 设备接入扫描 |
| `dlmon` | 下载保护 | 浏览器下载文件扫描 |
| `mailmon` | 邮件监控 | 邮件客户端附件扫描 |
| `webscan` | WEB扫描 | HTTP/HTTPS 流量扫描 |
| `memprot` | 内存防护 | 进程内存扫描 |
| `idlescan` | 空闲扫描 | 系统空闲时扫描 |

#### 系统防护 (4种)
| fname | 中文名 | 说明 |
|---|---|---|
| `sysprot` | 系统加固 | 系统关键功能保护 |
| `appprot` | 应用加固 | 应用自我保护 |
| `cameraprot` | 摄像头保护 | 摄像头调用防护 |
| `privacy` | 隐私设备保护 | 隐私信息防护 |

#### 网络防护 (7种)
| fname | 中文名 | 说明 |
|---|---|---|
| `intrusion` | 网络入侵拦截 | 漏洞攻击检测 |
| `ipattack` | 对外攻击拦截 | 本机对外攻击 |
| `botnet` | 僵尸网络防护 | 僵尸网络通信检测 |
| `rlogin` | 暴破攻击防护 | RDP/SSH 爆破防护 |
| `waf` | Web服务保护 | Web 服务器防护 |
| `tpp` | 横向渗透防护 | 横向移动攻击 |
| `tls` | TLS扫描 | TLS/SSL 证书检查 |

#### 高级防护 (8种)
| fname | 中文名 | 说明 |
|---|---|---|
| `customprot` | 自定义防护 | 用户自定义规则 |
| `ipproto` | IP协议控制 | IP 协议过滤规则 |
| `ipblacklist` | IP黑名单 | IP 黑白名单 |
| `unfiturl` | 网站内容控制 | 网址/内容管控 |
| `apprunctrl` | 程序执行控制 | 程序运行限制 |
| `udiskctrl` | U盘使用控制 | USB 存储设备控制 |
| `devmgr` | USB设备控制 | USB 外设控制 |
| `kmodblock` | 漏洞驱动拦截 | 恶意驱动加载拦截 |

#### 访问控制 (5种)
| fname | 中文名 | 说明 |
|---|---|---|
| `risksoft` | 风险软件监控 | 风险软件检测 |
| `instmon` | 软件安装拦截 | 软件安装监控 |
| `malsite` | 恶意网址拦截 | 恶意 URL 过滤 |
| `appnetctrl` | 联网控制 | 应用联网策略 |
| `pua` | 风险软件 | PUA 应用 | (新版也映射为 `risksw`/`risksoft`)

#### 安全工具 (6种)
| fname | 中文名 | 说明 |
|---|---|---|
| `update` | 升级日志 | 火绒升级记录 |
| `cominstall` | 组件安装 | 组件注册/安装 |
| `quaran` | 隔离区 | 隔离区操作记录 |
| `leakrepair` | 漏洞修复 | 系统漏洞补丁 |
| `sysrepair` | 系统修复 | 系统文件修复 |
| `sysclean` | 垃圾清理 | 系统清理记录 |

### 2.2 fname ↔ 分组对应

```javascript
// TypeScript 常量
GROUP_HIERARCHY = {
  病毒防护: ["scan", "filemon", "behavior", "udiskmon", "dlmon", "mailmon", "webscan", "memprot", "idlescan"],
  系统防护: ["sysprot", "appprot", "cameraprot", "privacy"],
  网络防护: ["intrusion", "ipattack", "botnet", "rlogin", "waf", "tpp", "tls"],
  高级防护: ["customprot", "ipproto", "ipblacklist", "unfiturl", "apprunctrl", "udiskctrl", "devmgr", "kmodblock"],
  访问控制: ["risksoft", "instmon", "malsite", "appnetctrl", "pua"],
  安全工具: ["update", "cominstall", "quaran", "leakrepair", "sysrepair", "sysclean"],
}
```

### 2.3 二进制中的 log_category 映射

旧版二进制（HipsLog.exe）使用不同的类别标识符，这些是 HrLogV3 之前的格式：

```
hips_fileprot   hips_procprot   hips_regprot    hips_runprot
hips_riskprot   hips_immune     hips_pua
intrusion       ipattack        ipblacklist     ipproto
malsite         rlogin          webscan
privacy         behavior        cominstall      customprot
devmgr          filemon         instmon         memprot
udiskctrl       udiskmon
sysprot         sysrepair       sysclean        leakrepair
risksw          update          scan            tls
tpp             unfiturl
appnetctrl      apprunctrl      appprot
```

---

## 3. 通用字段定义

### 3.1 两种 JSON 格式

新版 log.db 和旧版二进制分别使用不同的 JSON Key 命名：

**对比示例：**
```json
// 新版格式 (log.db HrLogV3)
{"procname":"notepad.exe", "cmdline":"notepad.exe test.txt", "xpid":1234, "recname":"Trojan.Generic"}

// 旧版格式 (HipsLog.exe)
{"detail_proc":"notepad.exe", "detail_cmdline":"notepad.exe test.txt", "detail_pid":1234, "detail_virname":"Trojan.Generic"}
```

### 3.2 完整字段表（新版短 Key + 旧版 detail_*）

#### 进程相关
| 新版 Key | 旧版 Key | 类型 | 中文标签 |
|---|---|---|---|
| `procname` | `detail_proc` | string | 操作进程 |
| `cmdline` | `detail_cmdline` | string | 操作进程命令行 |
| `xpid` | `detail_pid` | int | 进程ID |
| `p_procname` | `detail_p_proc` | string | 父进程 |
| `p_cmdline` | `detail_p_cmdline` | string | 父进程命令行 |
| `p_xpid` | `detail_p_pid` | int | 父进程ID |
| `proc_sha1` | `detail_proc_hash` | string | 进程SHA1 |
| `proc_atrstr` | — | string | 进程属性标记 |
| `token` | — | int | 令牌级别 |
| — | `detail_free_proc` | string | 释放进程 |
| — | `detail_free_pid` | int | 释放进程ID |
| — | `detail_start_proc` | string | 发起程序 |
| — | `detail_exec_file` | string | 执行文件 |
| — | `detail_exec_cmdline` | string | 执行命令行 |
| — | `detail_proc_ori` | string | 原始进程 |

#### 文件/病毒相关
| 新版 Key | 旧版 Key | 类型 | 中文标签 |
|---|---|---|---|
| `recname` | `detail_virname` | string | 检测名/病毒名称 |
| `pathname` | `detail_virpath` | string | 文件路径/病毒路径 |
| `sha1` | — | string | SHA1 |
| `sha256` | — | string | SHA256 |
| `md5` | — | string | MD5 |
| `hashsig` | — | string | 哈希特征 |
| `rid` | — | string | 规则ID |
| `solid` | — | int(0/1) | 是否可信 |
| `scan_mask` | — | int | 扫描掩码 |
| `mcs` | — | int | MCS 置信度 |
| — | `detail_virid` | int | 病毒ID |
| — | `detail_virurl` | string | 病毒URL |
| — | `detail_risk_cls` | int | 风险分类 |
| — | `detail_risk_file` | string | 可疑文件 |
| — | `detail_target_file` | string | 目标文件 |
| — | `detail_file_path` | string | 文件路径 |
| — | `detail_stream_hash` | string | 数据流哈希 |
| — | `detail_image_size` | int | 映像大小 |
| — | `detail_image_is_full` | int(0/1) | 是否完整映像 |

#### 注册表相关
| 新版 Key | 旧版 Key | 类型 | 中文标签 |
|---|---|---|---|
| — | `detail_target_reg` | string | 目标注册表 |

#### 网络相关
| 新版 Key | 旧版 Key | 类型 | 中文标签 |
|---|---|---|---|
| — | `detail_raddr` | string | 远程地址 |
| — | `detail_laddr` | string | 本地地址 |
| — | `detail_rport` | int | 远程端口 |
| — | `detail_lport` | int | 本地端口 |
| — | `detail_protocol` | string | 协议 |
| — | `detail_netopt` | string | 网络操作 |
| — | `detail_access_addr` | string | 访问地址 |
| — | `detail_access_url` | string | 访问网址 |
| — | `detail_part_raddr` | string | 部分可疑远程地址 |
| — | `detail_remote_addr` | string | 远程地址(别名) |
| — | `detail_local_addr` | string | 本地地址(别名) |
| — | `detail_data_direct` | string | 连接方向 |
| — | `detail_src` | string | 源地址 |
| — | `detail_dst` | string | 目标地址 |

#### 操作/防护相关
| 新版 Key | 旧版 Key | 类型 | 中文标签 |
|---|---|---|---|
| `result` | `detail_opt_res` | int/string | 处理结果 |
| `treatment` | — | int | 处理方式 |
| `task` | — | int | 任务ID |
| — | `detail_opt_type` | int | 操作类型 |
| — | `detail_opt_target` | string | 操作目标 |
| — | `detail_opt_target_cmdline` | string | 操作目标参数 |
| — | `detail_prot_type` | int/string | 防护项目 |
| — | `detail_prot_cmdline` | string | 保护进程命令行 |
| — | `detail_prot_procpath` | string | 保护进程路径 |
| — | `detail_attack_type` | int | 攻击方式 |
| — | `detail_defense_res` | int | 防御结果 |
| — | `detail_touch_policy` | string | 触犯规则 |
| — | `detail_touch_action` | string | 触犯动作 |
| — | `detail_policy_name` | string | 规则名称 |
| — | `detail_status` | int | 状态 |

#### 应用/设备/其他
| 新版 Key | 旧版 Key | 类型 | 中文标签 |
|---|---|---|---|
| — | `detail_apptype` | string | 类型(应用分类) |
| — | `detail_rid` | string | 拦截ID |
| — | `detail_devname` | string | 设备名称 |
| — | `detail_devtype` | string | 设备类型 |
| — | `detail_devpath` | string | 实例路径 |
| — | `detail_serial_number` | string | 序列号 |
| — | `detail_inst_sw` | string | 安装软件 |
| — | `detail_file` | string | 文件 |
| — | `detail_path` | string | 路径 |
| — | `detail_user` | string | 用户 |
| — | `detail_res` | string | 结果 |
| — | `detail_url` | string | 网址 |
| — | `detail_mode` | string | 模式 |
| — | `detail_update_mode` | string | 更新模式 |
| — | `detail_component_name` | string | 组件名称 |
| — | `detail_repaired` | int | 已修复数量 |
| — | `detail_cleaned` | int | 已清理数量 |
| — | `detail_data_val` | string | 数据内容 |
| — | `detail_virtual_addr` | string | 虚拟地址 |
| — | `detail_mailfrom` | string | 发件人 |
| — | `detail_mailto` | string | 收件人 |

#### 扫描统计字段（新版 scan/update 专用）
| Key | 类型 | 中文标签 | 说明 |
|---|---|---|---|
| `type` | string | 操作类型 | QUARAN_remove, QUARAN_restore 等 |
| `auto` | int(0/1) | 自动更新 | 是否自动升级 |
| `success` | string | 成功列表 | 升级成功项 |
| `fail` | string | 失败列表 | 升级失败项 |
| `taskname` | string | 扫描类型 | SCANTYPE_custom 等 |
| `tm_start` | int | 开始时间 | Unix时间戳 |
| `duration` | int | 用时(秒) | 扫描耗时 |
| `threats` | int | 发现威胁 | 威胁数量 |
| `threat_killed` | int | 已处理威胁 | 已处理数量 |
| `files` | int | 扫描文件数 | 文件数量 |
| `objects` | int | 扫描对象数 | 对象数量 |
| `db_version` | string | 病毒库版本 | 版本号 |
| `fetched` | int | 下载文件 | 已下载数 |
| `merged` | int | 更新文件 | 已合并数 |
| `res_cmd` | string | 执行命令 | 执行结果 |

### 3.3 字段显示优先级

详情页中字段的排序优先级（高→低）：

```
detail_proc (procname)
detail_cmdline (cmdline)
detail_pid (xpid)
detail_opt_res (result)
detail_p_proc (p_procname)
detail_p_cmdline (p_cmdline)
detail_p_pid (p_xpid)
detail_prot_type
detail_virname (recname)
detail_virid
detail_virpath (pathname)
detail_raddr
detail_laddr
detail_protocol
detail_netopt
detail_target_file
detail_target_reg
detail_data_val
detail_file_path
detail_exec_file
detail_exec_cmdline
detail_attack_type
detail_access_addr
detail_access_url
```

---

## 4. 日志类型详解

每种日志类型包含以下维度：
- **fname** / **中文名** — 数据库中存储的分类标识
- **所属分组** — 6 大功能分组
- **子类型推导** — 如何从字段中提取子类型文本
- **概要格式化** — 列表页一行概要怎么生成
- **详情字段** — 该类型可能出现的 detail 字段
- **示例 JSON** — 典型数据示例
- **枚举字典** — 专用枚举值

### 4.1 病毒查杀 (scan)

- **分组:** 病毒防护
- **子类型:** 从 `taskname` 或 `detail_file` 推导
- **概要格式:**
  - 新版: `"自定义扫描发现 {threats} 个威胁，{result}"`
  - 旧版: `"扫描 {文件名}，{result}"`
- **详情字段:** `taskname`, `tm_start`, `duration`, `threats`, `threat_killed`, `files`, `objects`, `db_version`, `detail_file`, `detail_virname`

```json
// 新版扫描结果
{"taskname":"SCANTYPE_custom","threats":3,"threat_killed":2,"tm_start":1700000000,"duration":325,"files":245000,"objects":245000,"db_version":"2026-05-27 12:00"}

// 旧版扫描
{"detail_file":"C:\\test.exe","detail_virname":"Trojan.Generic","detail_opt_res":"blocked","detail_pid":1234}
```

**scan_mask 字典（扫描触发来源）：**

| 值 | 含义 |
|---|---|
| 1 | 文件实时监控 |
| 2 | 快速扫描 |
| 4 | 全盘扫描 |
| 8 | 自定义扫描 |
| 16 | 文件监控触发 |
| **32** | **行为分析监控触发 (实时监控)** |
| 64 | 恶意网址监控 |
| 128 | U盘监控 |

### 4.2 文件实时监控 (filemon)

- **分组:** 病毒防护
- **子类型:** `recname` (检出名) → 否则 `detail_virname` → 否则 `detail_opt_type`
- **概要格式:**
  - 检出病毒: `"发现 {virname}，{result}"`
  - 无病毒: `"文件监控，{result}"`
- **详情字段:** `procname`, `cmdline`, `xpid`, `recname`, `pathname`, `sha1`, `sha256`, `md5`, `detail_opt_file`, `detail_opt_type`, `detail_opt_res`

```json
{"procname":"C:\\Windows\\System32\\svchost.exe","cmdline":"svchost.exe -k localservice","xpid":1024,"recname":"Trojan/Generic","pathname":"C:\\temp\\malware.exe","sha1":"24EC2DC511D0EBE71B5D0336935226FFD89931E1","result":"3"}
```

### 4.3 恶意行为监控 (behavior)

- **分组:** 病毒防护
- **子类型:** `recname` → 否则 `detail_virname` → 否则 `detail_opt_type`
- **概要格式:** `"发现未知病毒 {virname}，{result}"`
- **详情字段:** `procname`, `cmdline`, `xpid`, `recname`, `pathname`, `sha1`, `sha256`, `md5`, `detail_opt_type`, `detail_opt_file`, `detail_status`, `detail_proc_hash`

```json
{"procname":"D:\\unknown\\packer.exe","recname":"Heur/Unknown","sha1":"AABBCCDD...","result":"2","detail_proc_hash":"55e80d84a372c17d18be717d49a2598b9aaa72cf"}
```

**behavior 是火绒"未知病毒检测"功能 — 基于行为的启发式分析。**

### 4.4 U盘保护 (udiskmon)

- **分组:** 病毒防护
- **子类型:** `detail_file` → 否则 `detail_opt_file`
- **概要格式:** `"U盘 {文件名}，{result}"`
- **详情字段:** `detail_file`, `detail_opt_file`, `detail_virname`, `detail_opt_res`, `detail_proc`

```json
{"detail_file":"F:\\autorun.inf","detail_virname":"Trojan/Autorun","detail_opt_res":"blocked","detail_proc":"C:\\Windows\\explorer.exe"}
```

### 4.5 下载保护 (dlmon)

- **分组:** 病毒防护
- **子类型:** `recname` → 否则 `detail_virname` → 否则 `detail_opt_type`
- **概要格式:** `"下载 {文件名}，{result}"`
- **详情字段:** `procname`, `recname`, `pathname`, `sha1`, `detail_file`, `detail_opt_file`, `detail_opt_res`

```json
{"procname":"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe","recname":"Trojan/FakeApp","pathname":"C:\\Users\\xxx\\Downloads\\setup.exe","sha1":"24EC2DC511D0EBE71B5D0336935226FFD89931E1","result":"3"}
```

### 4.6 邮件监控 (mailmon)

- **分组:** 病毒防护
- **子类型:** `recname` → 否则 `detail_virname` → 否则 `detail_opt_type`
- **概要格式:** `"邮件 {文件名}，{result}"`
- **详情字段:** `recname`, `pathname`, `sha1`, `detail_file`, `detail_mailfrom`, `detail_mailto`, `detail_opt_res`

```json
{"recname":"Trojan/Agent","pathname":"attachment.exe","sha1":"24EC2DC5...","detail_mailfrom":"attacker@spam.com","detail_mailto":"victim@company.com","result":"3"}
```

### 4.7 WEB扫描 (webscan)

- **分组:** 病毒防护
- **子类型:** `recname` → 否则 `detail_virname` → 否则 `detail_opt_type`
- **概要格式:** 同 filemon
- **详情字段:** `procname`, `recname`, `detail_access_url`, `detail_virname`

```json
{"procname":"C:\\Program Files\\Mozilla Firefox\\firefox.exe","recname":"JS/Exploit","detail_access_url":"http://malicious.site/exploit.js","result":"3"}
```

### 4.8 内存防护 (memprot)

- **分组:** 病毒防护
- **详情字段:** `detail_proc`, `detail_pid`, `detail_target_pro`, `detail_virtual_addr`, `detail_virname`, `detail_opt_res`

```json
{"detail_proc":"C:\\malware.exe","detail_pid":3456,"detail_target_pro":"explorer.exe","detail_virtual_addr":"0x7ffa0000","detail_virname":"Trojan/Inject","detail_opt_res":"blocked"}
```

### 4.9 空闲扫描 (idlescan)

- **分组:** 病毒防护
- **详情字段:** 同 `scan`

### 4.10 系统加固 (sysprot)

- **分组:** 系统防护
- **子类型:** `recname` → 否则 `detail_prot_type`
- **概要格式:**
  - 有进程+规则: `"{proc} 触犯 {recname}，{result}"`
  - 仅进程: `"{proc} 触犯系统加固规则，{result}"`
  - 无信息: `"系统加固，{result}"`
- **详情字段:** `procname`, `xpid`, `recname`, `detail_prot_type`, `detail_target_reg`, `detail_target_file`, `detail_opt_res`

```json
{"procname":"C:\\setup.exe","xpid":4567,"recname":"注册表防护","detail_target_reg":"HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Run\\Malware","detail_opt_res":"blocked"}
```

### 4.11 应用加固 (appprot)

- **分组:** 系统防护
- **概要格式:** `"{proc} 触犯应用加固规则，{result}"`
- **详情字段:** `procname`, `xpid`, `detail_prot_type`, `detail_opt_res`

### 4.12 摄像头保护 (cameraprot)

- **分组:** 系统防护
- **概要格式:** `"{proc} 触犯摄像头保护规则，{result}"`
- **详情字段:** `procname`, `detail_proc`, `detail_opt_type`, `detail_opt_res`

```json
{"detail_proc":"C:\\Program Files\\Zoom\\bin\\Zoom.exe","detail_opt_res":"blocked"}
```

### 4.13 隐私设备保护 (privacy)

- **分组:** 系统防护
- **子类型:** `recname` → 否则 `detail_prot_type`
- **概要格式:** 同 sysprot
- **详情字段:** `procname`, `detail_prot_type`, `detail_file`, `detail_opt_res`

```json
{"procname":"C:\\Program Files\\Recording\\recorder.exe","xpid":5678,"detail_opt_res":"blocked"}
```

### 4.14 自定义防护 (customprot)

- **分组:** 高级防护
- **子类型:** `recname` → 否则 `detail_prot_type`
- **概要格式:** `"{proc} 触犯自定义防护规则，{result}"`
- **详情字段:** `procname`, `xpid`, `recname`, `detail_target_file`, `detail_target_reg`, `detail_opt_res`

```json
{"procname":"D:\\unknown\\tool.exe","recname":"自定义规则-禁止执行","detail_target_file":"C:\\Windows\\System32\\cmd.exe","result":"3"}
```

### 4.15 IP协议控制 (ipproto)

- **分组:** 高级防护
- **子类型:** `detail_raddr`
- **概要格式:** `"尝试联接 {远程地址}，{result}"` 或 `"IP协议控制，{result}"`
- **详情字段:** `detail_proc`, `detail_raddr`, `detail_laddr`, `detail_protocol`, `detail_opt_res`

```json
{"detail_proc":"C:\\MyApp\\client.exe","detail_raddr":"10.0.0.1:443","detail_laddr":"192.168.1.2:54321","detail_protocol":"TCP","detail_opt_res":"blocked"}
```

### 4.16 IP黑名单 (ipblacklist)

- **分组:** 高级防护
- **子类型:** `detail_raddr`
- **概要格式:** `"尝试连接 {远程地址}，{result}"` 或 `"IP黑名单，{result}"`
- **详情字段:** `detail_proc`, `detail_raddr`, `detail_laddr`, `detail_protocol`, `detail_opt_res`, `detail_policy_name`

### 4.17 网站内容控制 (unfiturl)

- **分组:** 高级防护
- **子类型:** `detail_access_url` 或 `detail_url`
- **概要格式:**
  - 有进程+URL: `"{proc} 尝试访问【{url}】，已阻止"`
  - 仅进程: `"{proc} 尝试访问不良网站，已阻止"`
  - 无信息: `"网站内容控制，已阻止"`
- **详情字段:** `detail_proc`, `detail_access_url`, `detail_url`, `detail_policy_name`, `detail_opt_res`

```json
{"detail_proc":"C:\\Program Files\\Internet Explorer\\iexplore.exe","detail_access_url":"http://example.com/gambling","detail_opt_res":"blocked"}
```

**网站分类 (sitetype) 字典：**

| sitetype | key | 含义 |
|---|---|---|
| 1 | `sitetype_porn` | 色情 |
| 2 | `sitetype_game` | 游戏 |
| 3 | `sitetype_fraud` | 欺诈 |
| 4 | `sitetype_risk` | 风险 |
| 5 | `sitetype_rogue` | 流氓/恶意 |
| 6 | `sitetype_weapon` | 武器/暴力 |
| 7 | `sitetype_unhealthy` | 不良信息 |
| 8 | `sitetype_shop` | 购物 |
| 9 | `sitetype_news` | 新闻 |
| 10 | `sitetype_religion` | 宗教 |
| 11 | `sitetype_spy` | 间谍 |
| 12 | `sitetype_custom` | 自定义 |
| 13 | `gsitetype_phising` | 钓鱼网站 |

### 4.18 程序执行控制 (apprunctrl)

- **分组:** 高级防护
- **子类型:** `detail_apptype`
- **概要格式:** `"尝试运行 {proc}，已阻止"`
- **详情字段:** `detail_proc`, `detail_apptype`, `detail_rid`

```json
{"detail_proc":"D:\\Games\\game.exe","detail_apptype":"apptype_game","detail_rid":"RULE_001"}
```

**应用类型 (apptype) 字典:**

| key | 含义 |
|---|---|
| `apptype_chat` | 聊天通讯 |
| `apptype_game` | 游戏 |
| `apptype_media` | 影音媒体 |
| `apptype_downloader` | 下载工具 |
| `apptype_remote_access_tools` | 远程控制 |
| `apptype_risk_tools` | 风险工具 |
| `apptype_gp` | 组策略工具 |
| `apptype_NPT` | 网络性能工具 |
| `apptype_ol` | Office 办公 |
| `apptype_pg` | 编程开发 |
| `apptype_custom` | 自定义 |

### 4.19 U盘使用控制 (udiskctrl)

- **分组:** 高级防护
- **子类型:** `detail_devname`
- **概要格式:** `"尝试打开【{设备名}】，已阻止"`
- **详情字段:** `detail_devname`, `detail_devtype`, `detail_devpath`, `detail_serial_number`, `detail_opt_res`

```json
{"detail_devname":"Kingston USB","detail_devtype":"USB_Storage","detail_serial_number":"ABC123DEF","detail_opt_res":"blocked"}
```

### 4.20 USB设备控制 (devmgr)

- **分组:** 高级防护
- **子类型:** `detail_devname`
- **概要格式:** `"尝试连入【{设备名}】，已阻止"`
- **详情字段:** `detail_devname`, `detail_devtype`, `detail_opt_res`

### 4.21 漏洞驱动拦截 (kmodblock)

- **分组:** 高级防护
- **概要格式:** `"{proc} 尝试加载漏洞驱动，{result}"`
- **详情字段:** `detail_proc`, `detail_file`, `detail_opt_res`

```json
{"detail_proc":"D:\\driver\\install.exe","detail_file":"C:\\Windows\\System32\\drivers\\malicious.sys","detail_opt_res":"blocked"}
```

### 4.22 风险软件监控 (risksoft / pua / risksw)

- **分组:** 访问控制
- **子类型:** 自动选择
- **概要格式:** `"发现风险软件 {risk_file}，{result}"`
- **详情字段:** `detail_risk_file`, `detail_proc`, `detail_risk_cls`, `detail_virname`

**通用处理:**

```rust
// risksoft 和 pua 共享相同逻辑
let name = fields.get("detail_risk_file")
    .or_else(|| fields.get("detail_proc"));
// 格式化: "发现风险软件 {name}，{result}"
```

**风险分类 (risk_cls) 字典：**

| risk_cls | 含义 | 示例 |
|---|---|---|
| 1 | 黑客工具 | HackTool/CheatEngine |
| 2 | 远程控制工具 | RemoteAdmin/AnyDesk |
| 3 | 下载器 | Downloader/* |
| 4 | 广告软件 | Adware/* |
| 5 | 破解工具 | Crack/Keygen |
| 6 | 流量劫持 | RiskTool/Hijack |
| 7 | 代理/VPN | Proxy/VPN |

### 4.23 软件安装拦截 (instmon)

- **分组:** 访问控制
- **子类型:** `detail_inst_sw`
- **概要格式:** `"{proc} 尝试安装软件，{result}"`
- **详情字段:** `detail_inst_sw`, `detail_proc`, `detail_opt_res`

```json
{"detail_proc":"D:\\Download\\setup.exe","detail_inst_sw":"2345安全卫士","detail_opt_res":"blocked"}
```

### 4.24 恶意网址拦截 (malsite)

- **分组:** 访问控制
- **子类型:** `detail_access_url` → 否则 `detail_url`
- **概要格式:**
  - 有进程+URL: `"{proc} 尝试访问【{url}】，已阻止"`
  - 仅进程: `"{proc} 尝试访问恶意网址，已阻止"`
  - 无信息: `"恶意网址拦截，已阻止"`
- **详情字段:** `detail_proc`, `detail_access_url`, `detail_url`, `detail_opt_res`

### 4.25 联网控制 (appnetctrl)

- **分组:** 访问控制
- **概要格式:** `"{proc} 触犯网络防护规则，{result}"`
- **详情字段:** `detail_proc`, `detail_raddr`, `detail_laddr`, `detail_protocol`, `detail_opt_res`

### 4.26 网络入侵拦截 (intrusion)

- **分组:** 网络防护
- **子类型:** `detail_attack_type`
- **概要格式:** `"受到 {远程地址} 的网络攻击，{result}"`
- **详情字段:** `detail_attack_type`, `detail_raddr`, `detail_laddr`, `detail_protocol`, `detail_opt_res`

```json
{"detail_attack_type":"1","detail_raddr":"192.168.1.100:445","detail_laddr":"10.0.0.5:49152","detail_protocol":"TCP","detail_opt_res":"blocked"}
```

**攻击类型 (attack_type) 字典：**

| attack_type | 含义 |
|---|---|
| 1 | 漏洞攻击 |
| 2 | 暴力破解 |
| 3 | DOS/DDOS |
| 4 | 扫描探测 |
| 5 | Web 攻击 |
| 6 | 协议异常 |

### 4.27 对外攻击拦截 (ipattack)

- **分组:** 网络防护
- **子类型:** `detail_attack_type` → 否则 `detail_prot_type`
- **概要格式:** `"{proc} 尝试对外攻击，{result}"`
- **详情字段:** `detail_proc`, `detail_attack_type`, `detail_raddr`, `detail_opt_res`

### 4.28 僵尸网络防护 (botnet)

- **分组:** 网络防护
- **子类型:** `detail_attack_type` → 否则 `detail_prot_type`
- **概要格式:** `"僵尸网络防护，{result}"`
- **详情字段:** `detail_proc`, `detail_raddr`, `detail_laddr`, `detail_opt_res`

### 4.29 暴破攻击防护 (rlogin)

- **分组:** 网络防护
- **子类型:** `detail_attack_type` → 否则 `detail_prot_type`
- **概要格式:** `"受到多源暴破攻击，{result}"`
- **详情字段:** `detail_raddr`, `detail_laddr`, `detail_protocol`, `detail_opt_res`

```json
{"detail_raddr":"61.177.172.50:3389","detail_laddr":"0.0.0.0:3389","detail_protocol":"TCP","detail_attack_type":"2","detail_opt_res":"blocked"}
```

### 4.30 Web服务保护 (waf)

- **分组:** 网络防护
- **子类型:** `detail_attack_type` → 否则 `detail_prot_type`
- **概要格式:** `"Web服务保护，{result}"`

### 4.31 横向渗透防护 (tpp)

- **分组:** 网络防护
- **子类型:** `detail_attack_type` → 否则 `detail_prot_type`
- **概要格式:** `"受到 {远程地址} 的横向渗透攻击，{result}"` 或 `"横向渗透防护，{result}"`
- **详情字段:** `detail_raddr`, `detail_laddr`, `detail_protocol`, `detail_opt_res`

**TPP 攻击面子类型：**

| 子类型 | 说明 |
|---|---|
| `tpp_dcom` | DCOM 远程调用 |
| `tpp_mmc` | MMC 管理控制台 |
| `tpp_printer` | 打印机漏洞 |
| `tpp_reg` | 远程注册表 |
| `tpp_service` | 服务管理 |
| `tpp_shared` | 共享资源 |
| `tpp_task` | 计划任务 |
| `tpp_wmi` | WMI 远程调用 |

### 4.32 TLS扫描 (tls)

- **分组:** 网络防护
- **详情字段:** `detail_proc`, `detail_raddr`, `detail_laddr`, `detail_hashsig`

```json
{"detail_proc":"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe","detail_raddr":"203.0.113.1:443","detail_hashsig":"0xabcd1234,0xef567890"}
```

### 4.33 升级日志 (update)

- **分组:** 安全工具
- **子类型:** `auto=1` → `"自动更新"`，否则 `detail_update_mode`
- **概要格式:**
  - 自动更新: `"自动更新完成"`
  - 手动更新: `"{更新模式}，{result}"`
- **详情字段:** `auto`, `detail_update_mode`, `fetched`, `merged`, `success`, `fail`, `db_version`, `detail_err_code`, `detail_err_httpcode`

```json
// 自动更新成功
{"auto":"1","fetched":15,"merged":15,"success":"virus.db,malurl.db","db_version":"2026-05-29 12:00"}

// 手动更新失败
{"auto":"0","detail_update_mode":"manual","fail":"virus.db","detail_err_code":"-1","detail_err_httpcode":"404"}
```

### 4.34 升级相关错误码字段

| 字段 | 含义 |
|---|---|
| `update_err_code` | 错误码 |
| `update_err_dspeed` | 下载速度(byte/s) |
| `update_err_httpcode` | HTTP 状态码 |
| `update_err_ip` | 升级服务器 IP |
| `update_err_url` | 升级服务器 URL |
| `update_errinfo` | 错误信息 |

### 4.35 组件安装 (cominstall)

- **分组:** 安全工具
- **子类型:** `detail_component_name`
- **概要格式:** `"{组件名} 安装，{result}"`
- **详情字段:** `detail_component_name`, `detail_opt_res`

### 4.36 隔离区 (quaran)

- **分组:** 安全工具
- **子类型:** `type` 或 `detail_file`
- **概要格式:**
  - 新版 `type=QUARAN_remove`: `"隔离区操作：删除"`
  - 新版 `type=QUARAN_restore`: `"隔离区操作：恢复"`
  - 旧版: `"文件 {文件名} 被隔离"`
- **详情字段:** `type`, `detail_file`, `detail_opt_file`

**隔离操作类型：**

| type key | 含义 |
|---|---|
| `QUARAN_remove` | 从隔离区删除 |
| `QUARAN_restore` | 从隔离区恢复 |
| `quaran_remove` | 隔离并删除 |
| `quaran_restore` | 恢复隔离文件 |
| `quaran_extract` | 提取隔离区文件 |
| `quaran_re_fail` | 恢复失败 |
| `quaran_re_suc` | 恢复成功 |
| `quaran_ex_fail` | 提取失败 |
| `quaran_ex_suc` | 提取成功 |
| `quaran_rm_fail` | 删除失败 |
| `quaran_rm_suc` | 删除成功 |

### 4.37 漏洞修复 (leakrepair)

- **分组:** 安全工具
- **子类型:** 固定为 `"漏洞修复"`
- **概要格式:** `"已安装 {repaired} 个漏洞补丁"` 或 `"漏洞修复"`
- **详情字段:** `detail_repaired`, `detail`

### 4.38 系统修复 (sysrepair)

- **分组:** 安全工具
- **子类型:** 固定为 `"系统修复"`
- **概要格式:** `"已修复 {repaired} 项系统问题"` 或 `"系统修复"`
- **详情字段:** `detail_repaired`, `detail`, `item`

**修复项目 (item) 字典：**

| key | 含义 |
|---|---|
| `item_reg_dll` | DLL 注册 |
| `item_reg_software` | 软件注册表 |
| `item_reg_system` | 系统注册表 |
| `item_sc_shortcut` | 快捷方式 |
| `item_sys_cache` | 缓存 |
| `item_sys_log` | 日志 |
| `item_sys_recycle` | 回收站 |
| `item_sys_sample` | 样本 |
| `item_sys_temp` | 临时文件 |
| `item_common_log` | 通用日志 |

### 4.39 系统清理 (sysclean)

- **分组:** 安全工具
- **子类型:** 固定为 `"垃圾清理"`
- **概要格式:** `"已清理 {cleaned} 垃圾"` 或 `"垃圾清理"`
- **详情字段:** `detail_cleaned`, `detail`, `item`

---

## 5. 枚举字典全集

### 5.1 处理结果 (result / detail_opt_res)

**数值格式：**

| 值 | 含义 |
|---|---|
| 1 | 已结束进程 |
| 2 | 已处理 |
| **3** | **已阻止** |
| 4 | 已允许 |

**字符串格式：**

| key | 含义 |
|---|---|
| `blocked` / `block` | 已阻止 |
| `permitted` / `allow` | 已允许 |
| `trusted` | 已信任 |
| `disposed` | 已处理 |
| `undisposed` / `ignore` / `ignored` | 已忽略 |
| `limited` / `restricted` | 已限制 |
| `onlylog` | 仅记录 |
| `pass` / `pua_pass` | 已允许执行 |
| `pua_block` | 已阻止执行 |
| `pua_limit` | 已限制风险行为 |
| `block_failed` | 阻止失败 |
| `dispose_failed` | 处理失败 |
| `blocked_blacklist` | 黑名单阻止 |
| `blocked_closeport` | 端口关闭阻止 |
| `end_process` | 结束进程 |
| `end_process_failed` | 结束进程失败 |

### 5.2 处理方式 (treatment)

**数值格式：**

| 值 | 含义 |
|---|---|
| 1 | 结束进程 |
| **2** | **隔离处理** |
| 3 | 已允许 |
| 4 | 已信任 |

### 5.3 操作类型 (opt_type 数值)

| 值 | key | 含义 |
|---|---|---|
| 1 | `abt_create` | 创建 |
| 2 | `abt_delete` | 删除 |
| 3 | `abt_write` | 写入/修改 |
| 4 | `abt_read` | 读取 |
| 5 | `abt_execute` | 执行 |

### 5.4 网络方向

| 值 | key | 含义 |
|---|---|---|
| 1 | `inbound` | 入站 |
| 2 | `outbound` | 出站 |
| 3 | `listen` | 监听 |
| 4 | `connect` | 连接 |
| 5 | `accept` | 接受 |

### 5.5 PUA 动作

| 值 | key | 含义 |
|---|---|---|
| 0 | — | 不处理 |
| 1 | `pua_pass` | 放过/允许 |
| 2 | `pua_block` | 阻止运行 |
| 3 | `pua_limit` | 限制运行 |

### 5.6 进程属性标记串 (proc_atrstr) 格式

单条 14 字符定长格式:

```
E{arch}---{running}-{trust}{prot}------
```

| 位置 | 属性 | 取值 |
|---|---|---|
| 0 | 进程存在 | `E`, `-` |
| 1 | 架构 | `6`=x64, `3`=x86 |
| 2-4 | 保留 | `---` |
| 5 | 运行状态 | `R`, `-` |
| 6 | 保留 | `-` |
| 7 | 签名信任 | `D`=已签名, `0`=无签名 |
| 8 | 保护标记 | `P`=受保护, `0`=普通 |
| 9-13 | 保留 | `-----` |

多进程由 `:` 分隔: `:E6---R-0P------:E3---RD0-------:`

---

## 6. Schema 格式参考

二进制中的序列化格式描述串。类型标记: `s`=string, `i`=int32, `I`=int64, `b`=bool, `o`=object, `f`=float, `?`=optional

**全部 42 条 Schema：**

| Schema | 推测用途 |
|---|---|
| `{s:i}` | 单数值映射 |
| `{s:I}` | 大整数 |
| `{s:s}` | 纯字符串 |
| `{s:i,s:i}` | 时间+类型 |
| `{s:i,s:I}` | 索引+大整数 |
| `{s:I,s:i}` | 大整数+索引 |
| `{s:I,s:I}` | 双大整数 |
| `{s:s,s:i}` | 名称+值 |
| `{s:s,s:I}` | 名称+大整数 |
| `{s:s,s:b}` | 名称+布尔 |
| `{s:i,s:s}` | ID+名称 |
| `{s:i,s:s,s:i}` | ID+名称+值 |
| `{s:I,s:s,s:i}` | 大ID+名称+值 |
| `{s:i,s:i,s:s}` | 双索引+名称 |
| `{s:i,s:i,s:o}` | 索引+索引+对象 |
| `{s:I,s:I,s:o}` | 大索引+大索引+对象 |
| `{s:s,s:i,s:i}` | 名称+类型+结果 |
| `{s:s,s:i,s:o,s?o,s?o}` | 日志+可选详情 |
| `{s:s,s:i,s?o,s?o}` | 名称+值+可选对象 |
| `{s:s,s:i,s?s,s?s}` | 名称+值+可选文本 |
| `{s:s,s:s,s:i}` | 名称+文本+值 |
| `{s:s,s:s,s:o}` | 名称+文本+对象 |
| `{s:s,s:s,s:I}` | 名称+文本+大整数 |
| `{s:s,s:i,s:i,s:i}` | 名称+三元组 |
| `{s:s,s:s,s:i,s:i}` | 名称对+双值 |
| `{s:s,s:s,s:I,s:i}` | 名称对+大整数+值 |
| `{s:s,s:s,s:I,s:I}` | 名称对+双大整数 |
| `{s:s,s:s,s:o,s?o}` | 日志+可选详情 |
| `{s:i,s:i,s:o,s?o,s?o,s?o}` | 复杂多对象 |
| `{s:I,s:i,s:b,s:i}` | 大整数+布尔+值 |
| `{s:s,s:i,s:i,s:s,s:s,s?i}` | 标准日志(带可选值) |
| `{s:s,s:i,s:i,s:s,s:s,s:f}` | 日志+浮点(评分) |
| `{s:s,s:i,s:i,s:i,s:s,s?i}` | 扫描/统计格式 |
| `{s:s,s:i,s:s,s:i,s:i}` | 名称+值+名称+双值 |
| `{s:s,s:i,s:s,s:i,s:i,s:i}` | 扩展混合格式 |
| `{s:s,s:i,s:s,s:i,s:i,s:i,s:i}` | 完整混合格式 |
| `{s:s,s:s,s:i,s:i,s:i,s:i,s:i,s?o}` | 多值+可选对象 |
| `{s:s,s:s,s:s,s:s}` | 四元字符串 |
| `{s:s,s:s,s:s,s:i,s:i}` | 三段文本+双值 |
| `{s:s,s:s,s:s,s:s,s:s,s:s,s:i}` | 7段文本+值 |
| `{s:s,s?i,s:s,s?i,s:s,s:i,s?s,s?s}` | 多可选字段 |
| `{s:s,s:I,s:I,s:I,s?I,s:I,s:I,s:I,s?o}` | 最长日志(含对象) |
| `{s:i,s:i,s:o,s?o,s?o,s?o}` | 复杂多对象 |

---

## 7. 附录

### A. 完整中文标签映射 (translate_detail_label)

```rust
// 从 Rust 源码提取，详见 hrlog_store.rs:533-651

// ── detail_* 格式 (旧版) ──
detail_virname       → 病毒名称
detail_virid         → 病毒ID
detail_virpath       → 病毒路径
detail_virurl        → 病毒URL
detail_opt_type      → 操作类型
detail_opt_file      → 操作文件
detail_opt_target    → 操作目标
detail_opt_target_cmdline → 操作目标参数
detail_opt_res       → 操作结果
detail_pid           → 进程ID
detail_proc          → 操作进程
detail_cmdline       → 操作进程命令行
detail_p_pid         → 父进程ID
detail_p_proc        → 父进程
detail_p_cmdline     → 父进程命令行
detail_risk_cls      → 风险分类
detail_mailfrom      → 发件人
detail_mailto        → 收件人
detail_status        → 状态
detail_prot_type     → 防护项目
detail_target_file   → 目标文件
detail_data_val      → 数据内容
detail_target_reg    → 目标注册表
detail_exec_file     → 执行文件
detail_exec_cmdline  → 执行命令行
detail_risk_file     → 可疑文件
detail_target_pro    → 目标进程
detail_target_pro_cmd → 目标进程命令行
detail_prot_procpath → 保护进程路径
detail_prot_cmdline  → 保护进程命令行
detail_file_path     → 文件路径
detail_inst_sw       → 安装软件
detail_protocol      → 协议
detail_raddr         → 远程地址
detail_laddr         → 本地地址
detail_rport         → 远程端口
detail_lport         → 本地端口
detail_netopt        → 网络操作
detail_start_proc    → 发起程序
detail_attack_type   → 攻击方式
detail_access_addr   → 访问地址
detail_access_url    → 访问网址
detail_defense_res   → 防御结果
detail_touch_policy  → 触犯规则
detail_touch_action  → 触犯动作
detail_policy_name   → 规则名称
detail_part_raddr    → 部分可疑远程地址
detail_free_pid      → 释放进程ID
detail_free_proc     → 释放进程
detail_virtual_addr  → 虚拟地址
detail_image_size    → 映像大小
detail_image_is_full → 是否完整映像
detail_stream_hash   → 数据流哈希
detail_proc_hash     → 操作进程校验和
detail_remote_addr   → 远程地址
detail_local_addr    → 本地地址
detail_data_direct   → 连接方向
detail_apptype       → 类型
detail_rid           → 拦截ID
detail_devname       → 设备名称
detail_devtype       → 设备类型
detail_devpath       → 实例路径
detail_serial_number → 序列号
detail_file          → 文件
detail_path          → 路径
detail_src           → 源地址
detail_dst           → 目标地址
detail_user          → 用户
detail_res           → 结果
detail_url           → 网址
detail_mode          → 模式
detail_proc_ori      → 原始进程
detail_update_mode   → 更新模式
detail_component_name → 组件名称
detail_repaired      → 已修复数量
detail_cleaned       → 已清理数量

// ── 短 Key 格式 (新版 log.db) ──
procname             → 操作进程
cmdline              → 操作进程命令行
p_procname           → 父进程
p_cmdline            → 父进程命令行
xpid                 → 进程ID
p_xpid               → 父进程ID
recname              → 检测名
pathname             → 文件路径
rid                  → 规则ID
sha1                 → SHA1
sha256               → SHA256
md5                  → MD5
proc_sha1            → 进程SHA1
hashsig              → 哈希特征
result               → 处理结果
treatment            → 处理方式
task                 → 任务ID
token                → 令牌
solid                → 是否可信
scan_mask            → 扫描掩码
mcs                  → MCS
auto                 → 自动更新
type                 → 操作类型
success              → 成功列表
fail                 → 失败列表
taskname             → 扫描类型
tm_start             → 开始时间
duration             → 用时(秒)
threats              → 发现威胁
threat_killed        → 已处理威胁
files                → 扫描文件数
objects              → 扫描对象数
db_version           → 病毒库版本
fetched              → 下载文件
merged               → 更新文件
res_cmd              → 执行命令
```

### B. 隔离区操作枚举

```rust
// Rust 源码中的隔离区类型映射
match qtype {
    "QUARAN_remove"  → "删除"
    "QUARAN_restore" → "恢复"
    _                → qtype (原样显示)
}
```

### C. 更新模式

```rust
// Rust 源码
if fields.get("auto") == Some("1") {
    "自动更新"
} else {
    fields.get("detail_update_mode")  // 如 "manual"
}
```

### D. 操作系统版本 (OS_win_*)

| key | 含义 |
|---|---|
| `OS_win_11` | Windows 11 |
| `OS_win_10` | Windows 10 |
| `OS_win_8_1` | Windows 8.1 |
| `OS_win_8` | Windows 8 |
| `OS_win_7` | Windows 7 |
| `OS_win_vista` | Windows Vista |
| `OS_win_xp` | Windows XP |
| `OS_win_2000` | Windows 2000 |
| `OS_win_me` | Windows ME |
| `OS_win_98` | Windows 98 |
| `OS_win_95` | Windows 95 |
| `OS_win_nt` | Windows NT |
| `OS_win_server2003` | Server 2003 |
| `OS_win_server2003_r2` | Server 2003 R2 |
| `OS_win_server2008` | Server 2008 |
| `OS_win_server2008_r2` | Server 2008 R2 |
| `OS_win_server2012` | Server 2012 |
| `OS_win_server2012_r2` | Server 2012 R2 |
| `OS_win_server2016` | Server 2016 |
| `OS_unknow` | 未知 |

### E. 系统信息

```
log_system_arch     — 系统架构
log_system_name     — 系统名称
log_system_version  — 系统版本
```

---

*本文档基于 HipsLog.exe 静态分析 + hrlog_store.rs 源码分析生成。*
*枚举数值映射可能因版本而异。*
*最后更新: 2026-05-29*
