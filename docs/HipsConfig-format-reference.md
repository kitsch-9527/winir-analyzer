> **本文档是格式调研记录**（2026-09-20；同日已产出对应设计 `docs/superpowers/specs/2026-09-20-sqlite-value-decoding-design.md`，**尚未实现**）—— 调研对象为火绒 Sysdiag 的配置库 `config.db`（与已下线的 `log.db`/HrLogV3 同产品、同目录）。
> 本仓没有 SQLite 算子（`.db` 靠**入口**而非扩展名路由，见 `docs/constraints.md` 的 R1）；本文档沉淀**库结构、SQLite 类型体系、BLOB 列解码规则**。
> 样本来源: `F:\tmp\config.db`，SHA-256 `57008e15e720b900c6fede3d7f1a17cf9f30fcd93d29246275ce28dc8bc017db`。

# 火绒 config.db (UserConfig) 格式调研文档

> 火绒安全 Sysdiag 配置库格式逆向分析
> 产品: 火绒终端安全管理系统 (Huorong Endpoint Security Management System)
> 数据库: SQLite format 3（与 log.db 同为 `HipsDB.dll` 封装访问）
> 物理位置: `%ProgramData%\Huorong\Sysdiag\db\config.db`（与 log.db 同目录，路径按 log.db 位置推定）

---

## 目录

1. [文件概览与库级元数据](#1-文件概览与库级元数据)
2. [SQLite 数据类型体系](#2-sqlite-数据类型体系)
3. [Schema 与索引](#3-schema-与索引)
4. [数据分布](#4-数据分布)
5. [data 列 BLOB 解码分类](#5-data-列-blob-解码分类)
6. [时间戳格式](#6-时间戳格式)
7. [值语义注记](#7-值语义注记)
8. [列解码支持清单（实现建议）](#8-列解码支持清单实现建议)
9. [取证要点](#9-取证要点)
10. [附录](#10-附录)

---

## 1. 文件概览与库级元数据

| 属性 | 值 |
|------|-----|
| 文件大小 | 40,960 字节（10 页 × 4096 B） |
| 魔数 | `SQLite format 3\0` |
| 页大小 | 4096 |
| 文本编码 | UTF-8（PRAGMA encoding） |
| journal_mode | delete（回滚日志，非 WAL） |
| freelist 页数 | 1（存在空闲页 ⇒ 历史上有过删除/整理，空闲页内可能残留旧数据） |
| auto_vacuum | 0 |
| user_version / application_id | 0 / 0 |
| integrity_check | ok |
| 对象 | 1 表 `UserConfig` + 1 唯一索引 `idx_name` |

---

## 2. SQLite 数据类型体系

SQLite 是**动态类型**：类型属于"值"而不是"列"。要支持 SQLite 列渲染，需要理解三层概念。

### 2.1 存储类别（Storage Classes）—— 每个值的实际存储形态

| 存储类别 | `typeof()` | 物理格式 | 说明 |
|----------|-----------|----------|------|
| NULL | `null` | 无 payload | 空值 |
| INTEGER | `integer` | 1–8 字节大端变长编码（varint），按数值大小取最短 | 有符号 64 位整数 |
| REAL | `real` | 8 字节 IEEE 754 double | 浮点数 |
| TEXT | `text` | 按**库编码**（本库 UTF-8；亦可为 UTF-16LE/BE）存储 | 字符串 |
| BLOB | `blob` | 原始字节，原样存取 | 二进制 |

INTEGER 与 REAL 数值类别可以互相转换存储（如把大整数溢出为 REAL）；本库未出现 REAL。

### 2.2 类型亲和性（Type Affinity）—— 列声明类型的归类规则

建表时声明的类型名按前缀匹配归入 5 种亲和性，决定写入时的**倾向**转换（不是强制）：

| 亲和性 | 触发规则（按序匹配） | 倾向 |
|--------|---------------------|------|
| TEXT | 类型名含 `CHAR` / `CLOB` / `TEXT` | 数值转文本存储 |
| NUMERIC | 其余含 `BLOB` 或为空的除外 | 文本若可无损转数值则转数值 |
| INTEGER | 含 `INT` | 同 NUMERIC，整数优先 |
| REAL | 含 `REAL` / `FLOA` / `DOUB` | 整数转浮点存储 |
| BLOB | 含 `BLOB` 或**无类型名** | 任何输入按 bytes 原样存储（存 TEXT 仍是 blob 类别） |

### 2.3 动态类型的关键推论（对本调研最重要）

- **声明 ≠ 实际**：`data BLOB` 列里可以合法存入 INTEGER/TEXT/REAL/NULL 任意类别的值。读取端不能依赖声明类型，必须用 `typeof(列)` 逐值判定。
- 例外约束：`INTEGER PRIMARY KEY` 列（rowid 别名）只能存 INTEGER；`WITHOUT ROWID` 表另有约束。本库未使用。
- **无原生日期时间类型**：SQLite 生态惯例是 TEXT（ISO8601）/ INTEGER（Unix 秒、毫秒）/ REAL（Julian day）。本库产品自定义了两种（见 §6），且**不走 SQLite 类型系统，全部包在 BLOB 里**。
- 本库的实际用法：三列的 `typeof()` 分布为 `subkey:text ×274`、`name:text ×274`、`data:blob ×274` —— 应用层把**所有**配置值（数字、字符串、JSON）统一序列化进 BLOB，由应用自己负责编码。这就是为什么"列解码"的核心工作在 BLOB 内部格式（§5）。

---

## 3. Schema 与索引

```sql
CREATE TABLE UserConfig(
    subkey TEXT COLLATE NOCASE,   -- 配置组名，42 个不同值，全 ASCII
    name   TEXT COLLATE NOCASE,   -- 组内键名，246 个不同值，全 ASCII
    data   BLOB                   -- 值本体（见 §5 解码分类）
);
CREATE UNIQUE INDEX idx_name ON UserConfig(subkey, name);
```

- 键空间为两级：`(subkey, name)` 唯一对，典型 KV 配置存储。
- `COLLATE NOCASE`：键名大小写不敏感（匹配时），但存入的原样保留大小写混合（如 `Treatment` vs `log_days`，两种命名风格并存）。
- 共 274 行，无 NULL 值。

---

## 4. 数据分布

42 个 subkey 覆盖产品全部功能模块的开关与策略（"行数"为该行每个 subkey 各自的行数）：

| 行数 | subkey | 语义 |
|-----:|--------|------|
| 35 | power | 电源/防护总控 |
| 28 | misc | 杂项（终端信息、水印、外联、ClientID…） |
| 18 | toolbox | 工具箱 |
| 17 | bruteforce | 暴力破解防护（含服务端口表） |
| 11 | admin | 管理员信息 |
| 11 | baseline | 基线核查 |
| 11 | scan | 病毒扫描 |
| 10 | leakrepair | 漏洞修复 |
| 9 | apprunctrl | 应用运行控制 |
| 9 | devmgr / tpprot / udiskmon | 设备管理 / 保护 / U 盘监控 |
| 8 | filemon | 文件监控 |
| 7 | appprot / browserprot / p2p / update | 应用防护 / 浏览器防护 / P2P / 升级 |
| 6 | dlmon | 下载监控 |
| 5 | mail | 邮件监控 |
| 4 | app_center / malsite / sysclean | 应用中心 / 恶意网址 / 系统清理 |
| 3 | appnetctrl / behavior / cameraprot / instmon / memprot / swctrl / sysprot | 网络控制 / 行为 / 摄像头 / 安装 / 内存 / 软件 / 系统防护 |
| 2 | bootscan / netflow / notifymgr | 开机扫描 / 流量 / 通知 |
| 2 | webscan | 网页扫描 |
| 1 | botnet / center_task / intrusion / intrusionwhitelist / ipattack / system_restore / unfiturl / vuldriven / waf | 僵尸网络 / 中央任务 / 入侵防护 / 入侵白名单 / IP 攻击 / 系统还原 / 不良网址 / 勒索驱动 / WAF |

完整 274 行清单见附录 §10.3。

---

## 5. data 列 BLOB 解码分类

274 个 BLOB 全部可归入 **6 种形态**，无未识别残留（无纯二进制、无 UTF-16、无加密迹象）：

| # | 形态 | 识别规则 | 数量 | 示例（原始 → 解码） |
|---|------|----------|-----:|---------------------|
| 1 | uint32-LE | `len == 4` | 238 | `01 00 00 00` → `1`（开关类名称下即 bool） |
| 2 | uint64-LE | `len == 8` | 4 | `32 00…` → `50`（ScanSpeed） |
| 2a | └ Unix 秒 | len=8 且值域 ≈1.5e9~2e9 | 3 | `da 9f ac 6a 00 00 00 00` → 2026-09-18 02:20:10 UTC |
| 2b | └ FILETIME | len=8 且值域 ≈1.3e17~1.4e17 | 1 | `70 58 9b 3c 4e 46 dd 01` → 2026-09-17 02:42:52 UTC |
| 2c | └ Unix 秒 | len=4 且值域 ≈1.5e9~2e9 | 1 | `d8 4b 9e 6a` → 2026-09-07 05:30:00 UTC（app_center/local_last_time） |
| 3 | 空 NUL | `data == b'\x00'` | 12 | 空串/未设置占位（AdminName、ControlPassword…） |
| 4 | NUL 结尾字符串 | 尾部 `\x00` + UTF-8 合法 + 非 JSON | 6 | `42 4a … 00` → `BJ03056968`（ServiceCode） |
| 5 | NUL 结尾 JSON | 同上且 `JSON.parse` 成功 | 9 | `{"terminal_name":"DESKTOP-O7DV3EO",…}\x00` |
| 6 | （未出现） | 纯二进制 / UTF-16 / 加密 | 0 | — |

判定优先级即上表顺序：**先按长度分流（1/4/8 字节 → 整数），再看尾部 NUL（→ 文本/JSON），最后兜底 hexdump**。

### 5.1 NUL 结尾字符串全集（6 条）

| subkey | name | 值 |
|--------|------|-----|
| admin | ServiceCode | `BJ03056968` |
| baseline | weak_hash | `063f0b1eeec350ddb9d9041e35d828418fe9d40d`（SHA-1 形态哈希） |
| filemon | recname_prefix | `ThreatIntelligence/Generic!` |
| leakrepair | StorePath | `C:\LeakHotfix` |
| misc | ClientID | `9BD9B371A9174903FEDDCB0655C9C93B00000000` |
| misc | NetCardsSrvName | `{5AEF43FE-42C0-47A5-B8A9-4F55AFBEBB54}`（GUID，管理中心服务名） |

### 5.2 NUL 结尾 JSON 全集（9 条）

| subkey | name | 字节数 | 内容要点 |
|--------|------|-------:|----------|
| misc | AssetsConf | 100 | 终端名 `DESKTOP-O7DV3EO`、auto_regist=false |
| misc | DomainCtrlData | 86 | 域控提示，enabled=false |
| misc | ClientIDDetail | 269 | 硬件指纹：VMware Virtual NVMe Disk、MAC `00-0C-29-52-EF-F4`、srvname GUID、CID |
| misc | CustomData | 283 | 产品名：zh=火绒 / en=Huorong，中心名"火绒终端安全管理系统"，uptm=1789018895 |
| misc | OutreachData | 290 | 外联配置，服务器 `http://ipip.huorong.cn/remote_add…` |
| misc | PreOnlineData | 483 | last_cid、last_time=1789612681（Unix 秒）、在线 CID 历史 |
| misc | WaterMarkData | 412 | 屏幕水印：字号 14、45°、平铺 |
| browserprot | seaddrs | 299 | 搜索引擎列表（百度/360/搜狗…OpenSearch URL 模板） |
| notifymgr | NotifyConf | 930 | 各模块通知开关（邮件/网页/应用运行…） |

JSON 全文见附录 §10.2。注意：**JSON 与普通字符串一样以 `\x00` 结尾**，剥 NUL 后才是合法 UTF-8/JSON。

---

## 6. 时间戳格式

同一库内并存 **3 种时间戳编码**，且不能按列名统一推断（`update` 表内两种并存）：

| 编码 | 存储 | 实例 | 解码 |
|------|------|------|------|
| Unix 秒（uint32-LE） | 4 字节 | `app_center/local_last_time` | 2026-09-07 05:30:00 UTC |
| Unix 秒（uint64-LE） | 8 字节 | `misc/RebootTime`、`misc/VulScanTime`、`update/RebootTS` | 2026-09-18 02:20:10 UTC 等 |
| Windows FILETIME（uint64-LE，100ns 自 1601-01-01） | 8 字节 | `update/UpdateTS` | 2026-09-17 02:42:52.919 UTC |

另外 JSON 值内部还有 Unix 秒（`PreOnlineData.last_time`、`CustomData.uptm`）。

**值域判据**（解码器可用）：
- Unix 秒：`1_500_000_000 ≈ t < 2_000_000_000`（2017-07 ~ 2033-05）
- FILETIME：`130_000_000_000_000_000 ≈ t < 140_000_000_000_000_000`（约 2013 ~ 2143 年）；换算 `t × 100ns + 1601-01-01`

---

## 7. 值语义注记

uint32 值分布：`0 ×121`、`1 ×94`（绝大多数是**布尔开关**：`0 = false`（关）、`1 = true`（开）；注意这层是按取值习惯反推的，计数/枚举字段取 0/1 时同形）、其余为真实数值：

| 语义 | 实例 |
|------|------|
| 服务端口 | bruteforce：FTP=21、RPC=135、SMB=445、SQL=1433、RDP=3389；p2p：dht 1024~65535 |
| 天数/周期 | ProgramRecordDays=7、un_change_days=90、un_login_days=30、LogOvertime=30、log_days=2 |
| 处置方式 | `Treatment=2`（appnetctrl/behavior/dlmon/filemon/udiskmon 五处同值，枚举语义） |
| 大小阈值 | DecompoLimitSize=20（scan/dlmon/udiskmon，疑 MB）、mail/LimitSize=20 |
| 未知大数 | netflow/startpos=27133398、udiskmon/startpos=44107288（日志位置/序号类，语义待定） |
| 扫描速度 | misc/ScanSpeed=50（uint64） |

---

## 8. 列解码支持清单（实现建议）

未来若实现 SQLite 数据源/算子，列渲染需要支持以下解码器（按 §2/§5 结论）：

1. **NULL** → 显示为空。
2. **INTEGER** → 十进制直接显示（i64）。
3. **REAL** → 浮点显示。
4. **TEXT** → 按库编码（PRAGMA encoding，通常 UTF-8）解码；控制字符转义显示。
5. **BLOB 启发式解码链**（本库核心诉求）：

```
len == 0            → (空)
data == 0x00        → (空)          # 产品用单 NUL 占位"未设置"
len == 4            → u32-LE        # 结合名称可再判 bool/端口/时间戳
len == 8            → u64-LE        # 值域命中 FILETIME 区间则按 FILETIME 渲染
tail == 0x00        → 去 NUL 后 UTF-8 解码
  └ JSON.parse 成功 → 美化/折叠的 JSON 查看
  └ 否则            → 字符串显示
其余                → hexdump 兜底
```

6. **时间戳识别（可选增强）**：u32/u64 值域命中 §6 判据时提示可按时间渲染；注意只能作为"提示"，不能盲转（0/1 等开关值同样在数值域内）。
7. **工具性支持**：`typeof(列)` 每值类别展示；库级 PRAGMA（encoding/journal_mode/integrity_check）用于取证报告。

> **订正（2026-09-20，设计期）**：
> - 第 4 条**不需要**「按 PRAGMA encoding 解码」——SQLite C API 的 `sqlite3_column_text` **一律**返回 UTF-8，
>   rusqlite `Value::Text` 拿到的已是 UTF-8。留着会引导实现者做多余转码。
> - 本节的**判定顺序（长度优先）不是随意选的**：改「文本优先」会破坏 `ScanSpeed` / `un_change_days` /
>   `RDPPort` 三行已核实的真实数据，见 `docs/adr/0005`。
> - 第 7 条的 `integrity_check` **已评估为排除**（全库扫描，且回答的是「库坏没坏」而非解码显示）。

不需要支持：REAL 时间戳（Julian day）、UTF-16 库编码（未出现，但 PRAGMA 可探测）、加密/压缩 BLOB（本样本无）。

---

## 9. 取证要点

- **产品归属**：火绒终端安全管理系统（`misc/CustomData` 明文 zh/en 产品名；外联域名 `ipip.huorong.cn`；服务码 `BJ03056968`）。
- **主机指纹**：`misc/AssetsConf` 终端名 DESKTOP-O7DV3EO；`misc/ClientIDDetail` 硬件信息表明是 VMware 虚拟机（虚拟 NVMe 盘、MAC 前缀 00-0C-29）。
- **管理关系**：`misc/ClientID` + `NetCardsSrvName`（GUID）+ `PreOnlineData`（在线 CID 历史）表明该终端注册/上线过管理中心。
- **时间线**（全 UTC）：最近重启 2026-09-18 02:20:10（`RebootTime`）、漏洞扫描 2026-09-18 02:42:24（`VulScanTime`）、升级 2026-09-17 02:42:52（`UpdateTS`，FILETIME）、应用中心刷新 2026-09-07（`local_last_time`）。与文件修改时间 2026-09-18 15:33（本地时区）吻合。
- **防护现状**：appprot/filemon/memprot/sysprot/browserprot 等防护开关多为 1（启用）；`treatment=2` 处置策略；暴力破解防护覆盖 FTP/RDP/SMB/SQL 常规端口。
- **已删除痕迹**：`admin` 组的 AdminName/AdminPhone/AdminRemark/ControlPassword 均为单 NUL（清空）；库含 1 个 freelist 空闲页，磁盘残留恢复可能有余量。

---

## 10. 附录

### 10.1 调研方法

- 读取方式：Python 3.14 `sqlite3`，URI 只读打开 `file:///F:/tmp/config.db?mode=ro&immutable=1`（避免触碰原文件、不产生 -wal/-shm 副产物）。
- 类型判定：`typeof()` 逐列统计；BLOB 分类脚本按 §5 判定链穷举 274 行，全部落类。
- FILETIME 验证：`134340865729190000 / 10⁷ s + 1601-01-01 = 2026-09-17 02:42:52.919 UTC`，与同表 Unix 秒时间戳相邻，交叉印证。

### 10.2 JSON 值全文（9 条）

**browserprot / seaddrs**（299 字节，含尾部 NUL）

```json
[
  {
    "addr": "https://www.baidu.com/s?wd={searchTerms}&ie=utf-8",
    "name": "百度"
  },
  {
    "addr": "https://www.so.com/s?src=opensearch&q={searchTerms}",
    "name": "360"
  },
  {
    "addr": "http://www.sogou.com/sogou?query={searchTerms}",
    "name": "搜狗"
  },
  {
    "addr": "https://cn.bing.com/search?q={searchTerms}",
    "name": "必应"
  }
]
```

**misc / AssetsConf**（100 字节，含尾部 NUL）

```json
{
  "terminal_name": "DESKTOP-O7DV3EO",
  "auto_regist": false,
  "naming": false,
  "naming_desc": "",
  "list": null
}
```

**misc / ClientIDDetail**（269 字节，含尾部 NUL）

```json
[
  {
    "data": {
      "modelNumber": "VMware Virtual NVMe Disk",
      "serialNumber": "MVaWerN MV_E0000",
      "mac": "00-0C-29-52-EF-F4"
    },
    "srvname": "{5AEF43FE-42C0-47A5-B8A9-4F55AFBEBB54}",
    "cid": "9BD9B371A9174903FEDDCB0655C9C93B00000000",
    "new_srvname": "{5AEF43FE-42C0-47A5-B8A9-4F55AFBEBB54}"
  }
]
```

**misc / CustomData**（283 字节，含尾部 NUL）

```json
{
  "client": {
    "zh": "火绒",
    "en": "Huorong",
    "tw": "火絨"
  },
  "center": {
    "zh": "火绒终端安全管理系统",
    "en": "Huorong Endpoint Security Management System",
    "tw": ""
  },
  "permission": false,
  "enable": false,
  "ext": ".svg",
  "uptm": 1789018895,
  "def_hash": "39fdee42520e7a1ea3fcd095e74792a5d33ca456"
}
```

**misc / DomainCtrlData**（86 字节，含尾部 NUL）

```json
{
  "enabled": false,
  "prompt_message": "",
  "popup": {
    "allow_close": false,
    "delay_minutes": 0
  }
}
```

**misc / OutreachData**（290 字节，含尾部 NUL）

```json
{
  "net_isolation_tips": "",
  "hotspot": 0,
  "clients": {
    "type": 0,
    "interval": 20,
    "domain_list": [],
    "tcp_list": [],
    "ping_list": []
  },
  "internet": {
    "interval": 30,
    "list": [],
    "server_ip": "http://ipip.huorong.cn/remote_addr"
  },
  "mode": "clients",
  "treatment": 0,
  "shutdown_tm": 30,
  "power": true,
  "wifi": 0,
  "wifi_list": []
}
```

**misc / PreOnlineData**（483 字节，含尾部 NUL）

```json
{
  "last_cid": "9BD9B371A9174903FEDDCB0655C9C93B00000000",
  "last_time": 1789612681,
  "cids": [
    "9BD9B371A9174903FEDDCB0655C9C93B00000000",
    "9BD9B371A9174903FEDDCB0655C9C93B00000000"
  ],
  "cids_info": "[{\"data\":{\"modelNumber\":\"VMware Virtual NVMe Disk\",\"serialNumber\":\"MVaWerN MV_E0000\",\"mac\":\"00-0C-29-52-EF-F4\"},\"srvname\":\"{5AEF43FE-42C0-47A5-B8A9-4F55AFBEBB54}\",\"cid\":\"9BD9B371A9174903FEDDCB0655C9C93B00000000\",\"new_srvname\":\"{5AEF43FE-42C0-47A5-B8A9-4F55AFBEBB54}\"}]"
}
```

**misc / WaterMarkData**（412 字节，含尾部 NUL）

```json
{
  "font_size": 14,
  "align": "left",
  "density": {
    "column_spacing": 60,
    "line_spacing": 60,
    "preset": "loose"
  },
  "angle": 45,
  "display_settings": "tile",
  "visibility": {
    "custom_value": 5,
    "option": 2
  },
  "info": {
    "ip_addr": false,
    "custom_content_enable": false,
    "terminal_time": false,
    "computer_name": false,
    "custom_content": "",
    "login_account": false,
    "mac_addr": false,
    "name_option": "endpoint",
    "option": "mac",
    "terminal_name": true
  },
  "power": false
}
```

**notifymgr / NotifyConf**（930 字节，含尾部 NUL）

```json
{
  "mailmon_auto": {
    "disturb": false,
    "routine": true
  },
  "mailmon_record": {
    "disturb": false,
    "routine": true
  },
  "apprunctrl_auto": {
    "disturb": false,
    "routine": true
  },
  "webscan_auto": {
    "disturb": false,
    "routine": true
  },
  "behavior_auto": {
    "disturb": false,
    "routine": true
  },
  "scantask_finish": {
    "disturb": false,
    "routine": true
  },
  "update_reboot": {
    "disturb": false,
    "routine": true
  },
  "filemon_auto": {
    "disturb": false,
    "routine": true
  },
  "instmon_auto": {
    "disturb": false,
    "routine": false
  },
  "udscan_auto": {
    "disturb": false,
    "routine": true
  },
  "memprot_auto": {
    "disturb": false,
    "routine": true
  },
  "appnetctrl_prevent": {
    "disturb": false,
    "routine": true
  },
  "dlscan_auto": {
    "disturb": false,
    "routine": true
  },
  "cameraprot_notify": {
    "disturb": false,
    "routine": true
  },
  "autoruns_find": {
    "disturb": false,
    "routine": true
  },
  "webscan_record": {
    "disturb": false,
    "routine": true
  },
  "devmgr_disabled": {
    "routine": true
  },
  "update_finish": {
    "disturb": false,
    "routine": true
  },
  "leakrepair_finish": {
    "disturb": false,
    "routine": true
  }
}
```


### 10.3 全量解码清单（274 行）

形态复核合计（274）：

- uint32-LE: 238
- empty: 12
- json(NUL结尾): 9
- string(NUL结尾): 6
- uint64-LE: 4
- uint64-LE(unix秒): 3
- uint32-LE(unix秒): 1
- uint64-LE(FILETIME): 1

| subkey | name | 字节 | 形态 | 解码值 |
|--------|------|-----:|------|--------|
| admin | AdminName | 1 | empty | (空) |
| admin | AdminPhone | 1 | empty | (空) |
| admin | AdminRemark | 1 | empty | (空) |
| admin | ControlPassword | 1 | empty | (空) |
| admin | InControlMode | 4 | uint32-LE | 0 |
| admin | LimitRecv | 4 | uint32-LE | 0 |
| admin | OnlineErrFlag | 4 | uint32-LE | 0 |
| admin | ProgramRecordDays | 4 | uint32-LE | 7 |
| admin | ServiceCode | 11 | string(NUL结尾) | BJ03056968 |
| admin | TafficeMarkingEnable | 4 | uint32-LE | 0 |
| admin | UseControlPassword | 4 | uint32-LE | 0 |
| app_center | cloud_download_type | 4 | uint32-LE | 0 |
| app_center | cloud_store_show | 4 | uint32-LE | 1 |
| app_center | local_last_time | 4 | uint32-LE(unix秒) | 2026-09-07 05:30:00 UTC |
| app_center | local_store_show | 4 | uint32-LE | 1 |
| appnetctrl | isCoreTrust | 4 | uint32-LE | 1 |
| appnetctrl | isTrustDigitalSigned | 4 | uint32-LE | 0 |
| appnetctrl | treatment | 4 | uint32-LE | 0 |
| appprot | browser | 4 | uint32-LE | 1 |
| appprot | database | 4 | uint32-LE | 1 |
| appprot | design | 4 | uint32-LE | 1 |
| appprot | document | 4 | uint32-LE | 1 |
| appprot | office | 4 | uint32-LE | 1 |
| appprot | other | 4 | uint32-LE | 1 |
| appprot | webserver | 4 | uint32-LE | 1 |
| apprunctrl | Chat | 4 | uint32-LE | 0 |
| apprunctrl | DL | 4 | uint32-LE | 0 |
| apprunctrl | Game | 4 | uint32-LE | 0 |
| apprunctrl | GP | 4 | uint32-LE | 0 |
| apprunctrl | Media | 4 | uint32-LE | 0 |
| apprunctrl | OL | 4 | uint32-LE | 0 |
| apprunctrl | PG | 4 | uint32-LE | 0 |
| apprunctrl | RAT | 4 | uint32-LE | 0 |
| apprunctrl | RSK | 4 | uint32-LE | 1 |
| baseline | account_risk_data | 1 | empty | (空) |
| baseline | empty_password | 4 | uint32-LE | 1 |
| baseline | hidden_account | 4 | uint32-LE | 1 |
| baseline | un_change | 4 | uint32-LE | 1 |
| baseline | un_change_days | 4 | uint32-LE | 90 |
| baseline | un_login | 4 | uint32-LE | 1 |
| baseline | un_login_days | 4 | uint32-LE | 30 |
| baseline | virus_risk_data | 1 | empty | (空) |
| baseline | virus_risks | 4 | uint32-LE | 1 |
| baseline | weak_hash | 41 | string(NUL结尾) | 063f0b1eeec350ddb9d9041e35d828418fe9d40d |
| baseline | weak_password | 4 | uint32-LE | 1 |
| behavior | isBackup | 4 | uint32-LE | 1 |
| behavior | isBaitOn | 4 | uint32-LE | 0 |
| behavior | Treatment | 4 | uint32-LE | 2 |
| bootscan | isQuickBootScan | 4 | uint32-LE | 1 |
| bootscan | isScanOnBoot | 4 | uint32-LE | 0 |
| botnet | isBlockBotNet | 4 | uint32-LE | 1 |
| browserprot | isSELock | 4 | uint32-LE | 0 |
| browserprot | isSPLock | 4 | uint32-LE | 0 |
| browserprot | isTradeSafe | 4 | uint32-LE | 0 |
| browserprot | locktype | 4 | uint32-LE | 0 |
| browserprot | seaddrs | 299 | json(NUL结尾) | [{"addr":"https://www.baidu.com/s?wd={searchTerms}&ie=utf-8"…（全文见 §10.2） |
| browserprot | selocktype | 4 | uint32-LE | 0 |
| browserprot | url | 1 | empty | (空) |
| bruteforce | block | 4 | uint32-LE | 1 |
| bruteforce | ftp | 4 | uint32-LE | 1 |
| bruteforce | FTPLevel | 4 | uint32-LE | 1 |
| bruteforce | FTPPort | 4 | uint32-LE | 21 |
| bruteforce | MultipleSource | 4 | uint32-LE | 1 |
| bruteforce | rdp | 4 | uint32-LE | 1 |
| bruteforce | RDPLevel | 4 | uint32-LE | 1 |
| bruteforce | RDPPort | 4 | uint32-LE | 3389 |
| bruteforce | rpc | 4 | uint32-LE | 1 |
| bruteforce | RPCLevel | 4 | uint32-LE | 1 |
| bruteforce | RPCPort | 4 | uint32-LE | 135 |
| bruteforce | smb | 4 | uint32-LE | 1 |
| bruteforce | SMBLevel | 4 | uint32-LE | 1 |
| bruteforce | SMBPort | 4 | uint32-LE | 445 |
| bruteforce | sql | 4 | uint32-LE | 1 |
| bruteforce | SQLLevel | 4 | uint32-LE | 1 |
| bruteforce | SQLPort | 4 | uint32-LE | 1433 |
| cameraprot | isCoreTrust | 4 | uint32-LE | 1 |
| cameraprot | isTrustDigitalSigned | 4 | uint32-LE | 0 |
| cameraprot | UnlistedActionType | 4 | uint32-LE | 0 |
| center_task | 18 | 4 | uint32-LE | 1 |
| devmgr | bluetooth | 4 | uint32-LE | 0 |
| devmgr | cdrom | 4 | uint32-LE | 0 |
| devmgr | devmgrTip | 4 | uint32-LE | 0 |
| devmgr | hrudiskWL | 4 | uint32-LE | 1 |
| devmgr | portable | 4 | uint32-LE | 0 |
| devmgr | printer | 4 | uint32-LE | 0 |
| devmgr | udisk | 4 | uint32-LE | 0 |
| devmgr | usb-netcard | 4 | uint32-LE | 0 |
| devmgr | usb-wifi | 4 | uint32-LE | 0 |
| dlmon | DecompoLimitSize | 4 | uint32-LE | 20 |
| dlmon | ExclusionExt | 1 | empty | (空) |
| dlmon | isBackup | 4 | uint32-LE | 1 |
| dlmon | isDecompoLimitSize | 4 | uint32-LE | 1 |
| dlmon | isExclusionExt | 4 | uint32-LE | 0 |
| dlmon | Treatment | 4 | uint32-LE | 2 |
| filemon | antivirus | 8 | uint64-LE | 1 |
| filemon | ExclusionProc | 1 | empty | (空) |
| filemon | isBackup | 4 | uint32-LE | 1 |
| filemon | isExcludeDirs | 4 | uint32-LE | 0 |
| filemon | isExclusionProc | 4 | uint32-LE | 0 |
| filemon | level | 4 | uint32-LE | 0 |
| filemon | recname_prefix | 28 | string(NUL结尾) | ThreatIntelligence/Generic! |
| filemon | Treatment | 4 | uint32-LE | 2 |
| instmon | isAllowUnlisted | 4 | uint32-LE | 0 |
| instmon | isBlackMode | 4 | uint32-LE | 0 |
| instmon | isBlockUnlisted | 4 | uint32-LE | 0 |
| intrusion | isBlockIntrusion | 4 | uint32-LE | 1 |
| intrusionwhitelist | isIntrusionWL | 4 | uint32-LE | 0 |
| ipattack | isBlockAttack | 4 | uint32-LE | 1 |
| leakrepair | AutoMatch | 4 | uint32-LE | 1 |
| leakrepair | AutoRepair | 4 | uint32-LE | 0 |
| leakrepair | DownloadFirst | 4 | uint32-LE | 0 |
| leakrepair | KeepPatch | 4 | uint32-LE | 0 |
| leakrepair | OnlyInnerNet | 4 | uint32-LE | 0 |
| leakrepair | OnlyOutNet | 4 | uint32-LE | 0 |
| leakrepair | PriorityInnerNet | 4 | uint32-LE | 0 |
| leakrepair | PriorityOutNet | 4 | uint32-LE | 1 |
| leakrepair | StorePath | 14 | string(NUL结尾) | C:\LeakHotfix |
| leakrepair | sysupdatedisable | 4 | uint32-LE | 0 |
| mail | isBackup | 4 | uint32-LE | 1 |
| mail | isBlock | 4 | uint32-LE | 1 |
| mail | isScanRecv | 4 | uint32-LE | 1 |
| mail | isScanSend | 4 | uint32-LE | 1 |
| mail | LimitSize | 4 | uint32-LE | 20 |
| malsite | fraud | 4 | uint32-LE | 1 |
| malsite | phising | 4 | uint32-LE | 1 |
| malsite | rogue | 4 | uint32-LE | 1 |
| malsite | spy | 4 | uint32-LE | 1 |
| memprot | isBackup | 4 | uint32-LE | 1 |
| memprot | level | 4 | uint32-LE | 1 |
| memprot | Treatment | 4 | uint32-LE | 0 |
| misc | AssetsConf | 100 | json(NUL结尾) | {"terminal_name":"DESKTOP-O7DV3EO","auto_regist":false,"nami…（全文见 §10.2） |
| misc | AutoRegist | 4 | uint32-LE | 0 |
| misc | ClientID | 41 | string(NUL结尾) | 9BD9B371A9174903FEDDCB0655C9C93B00000000 |
| misc | ClientIDDetail | 269 | json(NUL结尾) | [{"data":{"modelNumber":"VMware Virtual NVMe Disk","serialNu…（全文见 §10.2） |
| misc | CustomData | 283 | json(NUL结尾) | {"client":{"zh":"火绒","en":"Huorong","tw":"火絨"},"center":{"zh…（全文见 §10.2） |
| misc | DevMgrInited | 4 | uint32-LE | 1 |
| misc | DomainCtrlData | 86 | json(NUL结尾) | {"enabled":false,"prompt_message":"","popup":{"allow_close":…（全文见 §10.2） |
| misc | DomainCtrlPower | 4 | uint32-LE | 0 |
| misc | enableErroeReport | 4 | uint32-LE | 1 |
| misc | ForbidCleanLog | 4 | uint32-LE | 0 |
| misc | ForbidIsolation | 4 | uint32-LE | 0 |
| misc | ForbidTrustArea | 4 | uint32-LE | 0 |
| misc | isGPUScan | 4 | uint32-LE | 0 |
| misc | isHighSpeed | 4 | uint32-LE | 0 |
| misc | isScanByGPU | 4 | uint32-LE | 0 |
| misc | isSilenceMode | 4 | uint32-LE | 0 |
| misc | LogOvertime | 4 | uint32-LE | 30 |
| misc | NetCardsSrvName | 39 | string(NUL结尾) | {5AEF43FE-42C0-47A5-B8A9-4F55AFBEBB54} |
| misc | NotBackSync | 4 | uint32-LE | 0 |
| misc | OutreachData | 290 | json(NUL结尾) | {"net_isolation_tips":"","hotspot":0,"clients":{"type":0,"in…（全文见 §10.2） |
| misc | PreOnlineData | 483 | json(NUL结尾) | {"last_cid":"9BD9B371A9174903FEDDCB0655C9C93B00000000","last…（全文见 §10.2） |
| misc | RebootRestoreSyn | 4 | uint32-LE | 1 |
| misc | RebootTime | 8 | uint64-LE(unix秒) | 2026-09-18 02:20:10 UTC |
| misc | RemainTime | 8 | uint64-LE | 0 |
| misc | ScanSpeed | 8 | uint64-LE | 50 |
| misc | UserTmpPassword | 4 | uint32-LE | 0 |
| misc | VulScanTime | 8 | uint64-LE(unix秒) | 2026-09-18 02:42:24 UTC |
| misc | WaterMarkData | 412 | json(NUL结尾) | {"font_size":14,"align":"left","density":{"column_spacing":6…（全文见 §10.2） |
| netflow | dockstatus | 4 | uint32-LE | 0 |
| netflow | startpos | 4 | uint32-LE | 27133398 |
| notifymgr | NotifyConf | 930 | json(NUL结尾) | {"mailmon_auto":{"disturb":false,"routine":true},"mailmon_re…（全文见 §10.2） |
| notifymgr | SyncCtrl | 4 | uint32-LE | 0 |
| p2p | dht_s | 4 | uint32-LE | 0 |
| p2p | dhtEndPort | 4 | uint32-LE | 65535 |
| p2p | dhtStartPort | 4 | uint32-LE | 1024 |
| p2p | down_speed | 4 | uint32-LE | 0 |
| p2p | enable | 4 | uint32-LE | 0 |
| p2p | log_days | 4 | uint32-LE | 2 |
| p2p | up_speed | 4 | uint32-LE | 0 |
| power | app_center | 4 | uint32-LE | 0 |
| power | appnetctrl | 4 | uint32-LE | 0 |
| power | appprot | 4 | uint32-LE | 0 |
| power | apprunctrl | 4 | uint32-LE | 1 |
| power | baseline | 4 | uint32-LE | 0 |
| power | behavior | 4 | uint32-LE | 0 |
| power | botnet | 4 | uint32-LE | 0 |
| power | browserprot | 4 | uint32-LE | 0 |
| power | bruteforce | 4 | uint32-LE | 0 |
| power | cameraprot | 4 | uint32-LE | 0 |
| power | daemon_enable | 4 | uint32-LE | 1 |
| power | deskctrl | 4 | uint32-LE | 0 |
| power | devmgr | 4 | uint32-LE | 0 |
| power | dlmon | 4 | uint32-LE | 1 |
| power | filemon | 4 | uint32-LE | 0 |
| power | instmon | 4 | uint32-LE | 0 |
| power | intrusion | 4 | uint32-LE | 0 |
| power | ipattack | 4 | uint32-LE | 0 |
| power | ipblacklist | 4 | uint32-LE | 0 |
| power | ipproto | 4 | uint32-LE | 0 |
| power | mail | 4 | uint32-LE | 0 |
| power | malsite | 4 | uint32-LE | 0 |
| power | memprot | 4 | uint32-LE | 0 |
| power | netdetect | 4 | uint32-LE | 1 |
| power | PowerOpen | 4 | uint32-LE | 1 |
| power | remoteprot | 4 | uint32-LE | 0 |
| power | swctrl | 4 | uint32-LE | 1 |
| power | sysprot | 4 | uint32-LE | 0 |
| power | tpprot | 4 | uint32-LE | 0 |
| power | udiskmon | 4 | uint32-LE | 0 |
| power | unfiturl | 4 | uint32-LE | 0 |
| power | vuldriven | 4 | uint32-LE | 0 |
| power | waf | 4 | uint32-LE | 0 |
| power | watermark | 4 | uint32-LE | 0 |
| power | webscan | 4 | uint32-LE | 0 |
| scan | DecompoLimitSize | 4 | uint32-LE | 20 |
| scan | EnableExtFilter | 4 | uint32-LE | 0 |
| scan | ExclusionExt | 1 | empty | (空) |
| scan | ExtFilterType | 4 | uint32-LE | 1 |
| scan | InclusionExt | 1 | empty | (空) |
| scan | isBackup | 4 | uint32-LE | 1 |
| scan | isDecompoLimitSize | 4 | uint32-LE | 1 |
| scan | isExcludeDirs | 4 | uint32-LE | 0 |
| scan | isScanNetworkDrive | 4 | uint32-LE | 0 |
| scan | scan | 8 | uint64-LE | 1 |
| scan | Treatment | 4 | uint32-LE | 1 |
| swctrl | ListType | 4 | uint32-LE | 0 |
| swctrl | NetIsolation | 4 | uint32-LE | 0 |
| swctrl | Treatment | 4 | uint32-LE | 1 |
| sysclean | autoclean | 4 | uint32-LE | 0 |
| sysclean | autoscan | 4 | uint32-LE | 0 |
| sysclean | cycle | 4 | uint32-LE | 0 |
| sysclean | warnsize | 4 | uint32-LE | 0 |
| sysprot | isAutoList | 4 | uint32-LE | 1 |
| sysprot | isSysImmune | 4 | uint32-LE | 1 |
| sysprot | isUserAutoList | 4 | uint32-LE | 1 |
| system_restore | Enable | 4 | uint32-LE | 0 |
| toolbox | AutoRuns | 4 | uint32-LE | 1 |
| toolbox | AutoRunsHide | 4 | uint32-LE | 0 |
| toolbox | FileShred | 4 | uint32-LE | 1 |
| toolbox | FileShredHide | 4 | uint32-LE | 0 |
| toolbox | LeakRepair | 4 | uint32-LE | 1 |
| toolbox | LeakRepairHide | 4 | uint32-LE | 0 |
| toolbox | NetDiag | 4 | uint32-LE | 1 |
| toolbox | NetDiagHide | 4 | uint32-LE | 0 |
| toolbox | NetFlow | 4 | uint32-LE | 1 |
| toolbox | NetFlowHide | 4 | uint32-LE | 0 |
| toolbox | PopBlock | 4 | uint32-LE | 1 |
| toolbox | PopBlockHide | 4 | uint32-LE | 0 |
| toolbox | RClickMan | 4 | uint32-LE | 1 |
| toolbox | RClickManHide | 4 | uint32-LE | 0 |
| toolbox | SysClean | 4 | uint32-LE | 1 |
| toolbox | SysCleanHide | 4 | uint32-LE | 0 |
| toolbox | SysRepair | 4 | uint32-LE | 1 |
| toolbox | SysRepairHide | 4 | uint32-LE | 0 |
| tpprot | func_dcom | 4 | uint32-LE | 1 |
| tpprot | func_mmc | 4 | uint32-LE | 0 |
| tpprot | func_printer | 4 | uint32-LE | 1 |
| tpprot | func_reg | 4 | uint32-LE | 1 |
| tpprot | func_service | 4 | uint32-LE | 1 |
| tpprot | func_shared | 4 | uint32-LE | 1 |
| tpprot | func_task | 4 | uint32-LE | 1 |
| tpprot | func_wmi | 4 | uint32-LE | 0 |
| tpprot | isBlockTPProt | 4 | uint32-LE | 1 |
| udiskmon | DecompoLimitSize | 4 | uint32-LE | 20 |
| udiskmon | dockstatus | 4 | uint32-LE | 3 |
| udiskmon | isBackup | 4 | uint32-LE | 1 |
| udiskmon | isCheckRepairable | 4 | uint32-LE | 1 |
| udiskmon | isDecompoLimitSize | 4 | uint32-LE | 1 |
| udiskmon | isShowTrayIcon | 4 | uint32-LE | 1 |
| udiskmon | isShowWindow | 4 | uint32-LE | 1 |
| udiskmon | startpos | 4 | uint32-LE | 44107288 |
| udiskmon | Treatment | 4 | uint32-LE | 2 |
| unfiturl | whitelist | 4 | uint32-LE | 0 |
| update | AutoUpdate | 4 | uint32-LE | 1 |
| update | DBOnly | 4 | uint32-LE | 0 |
| update | PostScan | 4 | uint32-LE | 0 |
| update | RebootTS | 8 | uint64-LE(unix秒) | 2026-09-14 03:27:26 UTC |
| update | ResetSMCK | 4 | uint32-LE | 0 |
| update | TopBoxMessage | 1 | empty | (空) |
| update | UpdateTS | 8 | uint64-LE(FILETIME) | 2026-09-17 02:42:52.919 UTC |
| vuldriven | isBlock | 4 | uint32-LE | 0 |
| waf | isBlockWAF | 4 | uint32-LE | 1 |
| webscan | isBackup | 4 | uint32-LE | 1 |
| webscan | isBlock | 4 | uint32-LE | 1 |

