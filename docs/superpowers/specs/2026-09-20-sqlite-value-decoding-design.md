# SQLite 值解码与显示 — 设计

> **状态：设计定稿（2026-09-20），尚未实现。** 实现前先读本文；格式事实源是
> `docs/HipsConfig-format-reference.md`（§2 类型体系 / §5 形态 / §6 时间戳 / §8 清单），
> 判定链顺序的决定与理由见 `docs/adr/0005`，术语见 `CONTEXT.md` 的「SQLite 值解码相关」。
> 本文取代 `docs/superpowers/specs/2026-07-14-sqlite-viewer-design.md` 中与解码/显示有关的契约部分。

## 1. 要解决的问题

`apps/gui/src-tauri/src/application/sqlite_store.rs:50` 的 BLOB 分支：

```rust
rusqlite::types::Value::Blob(b) => String::from_utf8(b).unwrap_or_else(|e| { /* 前 48 字节 hex */ })
```

**同一个功能两种结果，只取决于字节恰好是否合法 UTF-8**：

| 字节 | 是否合法 UTF-8 | 现状 |
|---|---|---|
| `01 00 00 00`（u32 = 1） | **是**（NUL 是合法 ASCII） | 解成 `"\u{1}\0\0\0"` → 界面上一片空白 |
| `da 9f ac 6a 00 00 00 00`（u64 Unix 秒） | 否 | 落到 hex |

`HipsConfig-format-reference.md` §10.3 的 274 行里，**238 个 u32 全部是这种隐形乱码**。
前端的「解码 / 显示」下拉是在这串已被毁掉的文本上做二次变换，救不回来。

## 2. 决策表（全部已定）

| # | 决策 | 理由 |
|---|---|---|
| D1 | 解码放在 **Rust 域层纯函数** `domain/sqlite_value.rs` | 只有这侧拿得到未损失的 `rusqlite::types::Value`；复用既有 `application/text_decoder.rs` 的路线；cargo test 可测 |
| D2 | **值形态（确定）+ 推测语义（低置信）分离**；推测**不得覆盖**主显示值 | 判定链是全函数，从不回答「未知」——诚实性只能靠标注与可回看承担 |
| D3 | BLOB 原始字节 **随分页下发**，上限 256 字节，超出标截断 | 用一个常数上限买到「原始字节永远可回看」；避免引入 rowid / `WITHOUT ROWID` 体系 |
| D4 | 判定链顺序 **长度优先**，照搬 §8 | 样本反证：文本优先会破坏 `ScanSpeed` / `un_change_days` / `RDPPort` 三行真实数据。见 `docs/adr/0005` |
| D5 | 时间戳：**自动 hints + 列开关（两个入口、一套状态）**，一律 **本机时区 + 显式偏移后缀** | **（2026-09-20 订正，原写「一律 UTC」）** 本仓原约定就是本机：`process-tree-view/PROCESS-TREE-DESIGN.md:638` 用 `toLocaleString()`、`sqlite-view` 改前用 `getHours()`。原反对本机的唯一理由（同一证据在两台机器显示不同时间）**只在无时区标识时成立**，带 `+08:00` 后缀即消解。自动 hints 覆盖不全（毫秒级 / 值域外 / 自定义编码），列开关是逃生舱 |
| D6 | 单元格 **不露值形态、露推测语义**（`⏱` + hover；**`bool` 不占位**——`0/1` 没有竞争解释，`unix-seconds`/`filetime` 才有） | form 对 BLOB 列是常量（噪声）；hint 稀疏且危险（`1789612681` 与 `3389` 长得一样） |
| D7 | 元数据做 **O(1) 库信息（`load_sqlite_db_info`，随表列表一并调用）+ 列级存储类别直方图（`load_sqlite_column_stats`，按需）**；**不做 `integrity_check`** | `freelist_count>0` 直接对应 §9「已删除痕迹」；列级直方图是唯一能把「动态类型」讲清楚的地方；`integrity_check` 是全库扫描且回答的是另一个问题 |
| D8 | 夹具 = **形态清单文本** `tests/fixtures/sqlite/forms.json`，三端共用；真实 `config.db` **不入库** | `tests/fixtures/README.md:3` 禁止真实采集数据入库；hexdump 分支在真实样本上 **0 覆盖**，必须自造 |
| D9 | 单元格长值 **按 `form` 分流**；hexdump 单元格只给 `二进制 (N 字节)`；tooltip 设上限 | 256 字节 hexdump 折叠成单行是纯噪声；930 字节 JSON 折叠成单行反而有用 |

## 3. 模块与类型

### 3.1 新模块 `domain/sqlite_value.rs`

**C7 要求 `domain/` 不出现 `rusqlite`**（实测四类 IO 符号命中 0），所以转换边界在 application 层。

```rust
use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// 域内值。由 application/sqlite_store.rs 从 rusqlite::types::Value 逐值转换。
#[derive(Debug, Clone, PartialEq)]
pub enum RawValue { Null, Integer(i64), Real(f64), Text(String), Blob(Vec<u8>) }

/// 单元格解码结果（过线类型）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SqliteCell {
    /// 存储类别（值级 typeof）：null|integer|real|text|blob —— 不是列声明类型
    pub storage: String,
    /// 值形态（结构判据，确定）：null|integer|real|text|empty|u32|u64|nul-text|json|hexdump
    pub form: String,
    /// 主显示文本，**单元格友好**（见 §6）
    pub display: String,
    /// 推测语义（低置信，UI 必须标注）：unix-seconds|filetime|bool
    pub hints: Vec<String>,
    /// BLOB 字节数（非 BLOB 为 0）
    pub byte_len: i64,
    /// BLOB 原始字节 hex（≤ RAW_CAP）
    pub raw_hex: Option<String>,
    pub raw_truncated: bool,
}

pub const RAW_CAP: usize = 256;

/// 纯函数：字节 → 单元格。无 IO、无 SQLite 依赖。
pub fn decode_cell(v: &RawValue) -> SqliteCell;
```

> `domain/table_types.rs` 已有的 `CellValue` **不能复用**——它是 `#[serde(untagged)]` 的
> `string|number|null` 联合，一旦序列化就丢形态信息，正是本设计要避免的。

### 3.2 过线（C6）

```rust
pub struct SqliteQueryResult {
    pub columns: Vec<String>,
    pub column_types: Vec<String>,   // 列**声明类型**（PRAGMA table_info），与 storage 不同
    pub rows: Vec<Vec<SqliteCell>>,  // ← 从 Vec<Vec<String>> 改
    pub total: i64,
}
```

- `lib.rs::export_types` 补 `write_ts::<SqliteCell>("SqliteCell", cfg)`（C6 门禁 `assert_export_list_is_complete` 会红，直到补上）
- 新增 `SqliteDbInfo`（D7 的 O(1) 库信息）同样要补一行
- `VirtualTable` 的 `PageResult.rows` 是 `Record<string,string>[]`（`useVirtualTable.ts:57`），故 `loadPage` 里做一次映射：`obj[h] = cell.display`

## 4. 判定链（顺序即正确性）

```
Null        → storage=null,    form=null,     display=""
Integer(i)  → storage=integer, form=integer,  display=i
Real(f)     → storage=real,    form=real,     display=f
Text(s)     → storage=text,    form=text,     display=s        // 无需转码，见 §8 订正 1
Blob(b)     → storage=blob:
    b.is_empty()   → form=empty,   display=""
    b == [0x00]    → form=empty,   display="(空)"     // 火绒约定：单 NUL 占位
    b.len()==4     → form=u32,     display=u32_le(b)  // + hints
    b.len()==8     → form=u64,     display=u64_le(b)  // + hints
    b.ends_with(0) → 去全部尾部 NUL → UTF-8 失败则落 hexdump
                     JSON 可解析 ? form=json : form=nul-text
    其余           → form=hexdump, display=…（见 §6）
```

```
hints（不改 display）:
    u32/u64 值域 ∈ [1.5e9, 2e9)     → "unix-seconds"
    u64     值域 ∈ [1.3e17, 1.4e17) → "filetime"
    u32 ∈ {0,1}                     → "bool"
```

### 4.1 为什么是长度优先（不是我们选的，是样本逼的）

我（AI）在设计期提议改成「文本优先」并加了可打印前缀判据，**拿 §10.3 复核后被打回**：

| 行 | 字节 | 长度优先（§8） | 文本优先（我的提议） |
|---|---|---|---|
| `misc/ScanSpeed` | `32 00 00 00 00 00 00 00` | `50` ✅ | `"2"` ❌ |
| `baseline/un_change_days` | `5a 00 00 00` | `90` ✅ | `"Z"` ❌ |
| `bruteforce/RDPPort` | `3d 0d 00 00` | `3389` ✅ | `"=\r"` ❌ |

**已知限制**：恰好 4/8 字节的 NUL 填充短字符串**或短 JSON**（如 `41 00 00 00` → `65`、`{"a":1}\0` → u64）
会被读成整数。本样本 274 行的字符串/JSON 全 ≥11 字节，无此形态。
**这是接受的代价，不是遗漏**——详见 `docs/adr/0005`。

## 5. 前端契约

### 5.1 表格单元格

| `form` | 单元格显示 |
|---|---|
| `empty` | `(空)` |
| `u32` / `u64` / `integer` / `real` | 数值本身；**有 hint 时值后加可点的 `⏱`**，hover 出本机时间（带偏移后缀，见 §10）。列开关打开后该列整体改显时间、`⏱` 消失 |
| `nul-text` / `text` | 完整值（CSS 截断） |
| `json` | **紧凑单行** JSON |
| `hexdump` | `二进制 (N 字节)`——hex 只在详情面板 |

- `form` **不在单元格出现**（对 BLOB 列是常量，纯噪声）
- `VirtualTable` 是定高虚拟滚动（`rowHeight=28`，`top = idx*rowHeight`，无 `measureElement`），
  单元格走 `truncate`（`white-space:nowrap`）→ **换行符会被折叠成空格，行高恒定**。多行不是风险。
- `TruncatedWithTooltip` 目前**无条件弹全文**，需要加值长上限（建议 >1 KB 不弹），
  否则 hover 930 字节 JSON 会糊住整屏。

### 5.2 详情面板

吃整个 `SqliteCell`，展示：

- `存储类别: blob · 值形态: u32 · 字节数: 4`
- 对齐多行 hexdump、pretty JSON（从 `raw_hex` / `display` 现场生成）
- `raw_hex` 折叠区（`raw_truncated` 时显式标注）
- **保留现有 `解码/显示` 下拉**，作为叠在自动结果上的手动覆盖

### 5.3 时间戳

- **一律本机时区，且必须带显式偏移后缀**（`2026-09-15 15:45:43 +08:00`）。
  不带后缀是不允许的：同一份证据在 UTC+8 与 UTC-5 的机器上会显示成同一天的不同时刻，两张截图放在一起无法判断谁对。
- **自动 hints 与列开关是同一套状态、两个入口**（表头时钟按钮 + 单元格里的 `⏱`）。
  开关打开后该列不再显示 `⏱`——**人的显式断言取代了推测**（见 `CONTEXT.md` 的「显式断言」）。
- **顺手修 bug**：现行 `formatTimestamp`（`renderers/sqlite-view/index.tsx`）原有
  `num > 1e5 && num < 1e9 → 按秒` 这一支，会把 `netflow/startpos = 27133398` 渲染成 **1970-11-12**
  ——一个凭空捏造的「证据」。值域外一律不转换。
- 代码里留注释说明**为什么带后缀**，防止后人「顺手去掉后缀」。
- 列开关的完整设计（形态 / 入口 / 状态粒度 / 归属层）见 §10（本轮补写）。

### 5.4 库级元数据（D7）

- **O(1) 组**（独立命令 `load_sqlite_db_info`，与 `load_sqlite_db` 并发调用；失败静默降级，不拖垮整页）：
  `encoding` / `page_size` / `page_count` /
  `freelist_count` / `journal_mode` / `user_version` / `application_id`
- **列级存储类别直方图**：**按需**（展开表时才查），压成单条多聚合查询（每表一次全表扫描）；
  它回答的是「这列是混合类型吗」——混合列才是最该被注意的信号
- 显示位置：左侧表列表上方或顶部信息条（实现时定）

## 6. 测试与门禁

| 层 | 手段 | 覆盖 |
|---|---|---|
| 判定链 | `tests/fixtures/sqlite/forms.json` 驱动 Rust 单测 | 全部 6 形态 + 边界 |
| 取数 | `rusqlite` 临时库（`std::env::temp_dir()`，测完删） | `SqliteQueryResult` 形状、`raw_hex` 截断 |
| 渲染 | vitest，吃**同一份** `forms.json` | 单元格分流 + `⏱` + 详情面板分支 |
| 门禁 | `bun run check:ddd`（lint + vitest + render-verify + cargo test） | 必须全绿 |

`forms.json` 每条形如 `{ "hex": "01000000", "form": "u32", "display": "1", "hints": [] }`，
**必须显式包含真实样本给不出的用例**：

- `纯二进制 → form:"hexdump"`（真实样本 0 次，§5 形态 6）
- `>256 字节 → raw_truncated:true`
- `41 00 00 00`（记录「长度优先」的已知限制行为，防止后人误改）
- `3d 0d 00 00` / `32 00 00 00 00 00 00 00`（ADR-0005 的两个反证行）

**真实 `config.db` 不入库**：按 `System.evtx` 先例记进 `tests/fixtures/README.md` 的「另有」段
（sha256 `57008e15e720b900c6fede3d7f1a17cf9f30fcd93d29246275ce28dc8bc017db`），仅供本机手动验收。
对应一个 `#[ignore]` 测试 `manual_acceptance_huorong_config_db`（CI 不跑）。**已跑通，复算 §10.3 完全吻合**：

```powershell
$env:SQLITE_ACCEPTANCE_DB = "F:\tmp\config.db"
cargo test --lib manual_acceptance_huorong_config_db -- --ignored --nocapture
# form 分布  = {"empty": 12, "json": 9, "nul-text": 6, "u32": 239, "u64": 8}
# hints 分布 = {"bool": 215, "filetime": 1, "unix-seconds": 4}
```

（`u32` = §10.3 的 238 + 1 个 u32 Unix 秒；`u64` = 4 + 3 个 Unix 秒 + 1 个 FILETIME；`hexdump` = 0，与 §5 形态 6 一致；
`bool` = §7 的 `0 ×121` + `1 ×94` = 215。）

## 7. 明确不做（以及为什么）

| 不做 | 理由 |
|---|---|
| `PRAGMA integrity_check` | 全库扫描，GB 级库上分钟起；它回答「库坏没坏」，与「解码显示」是两个问题 |
| 按需单取 cell（新命令） | 要用原始字节就得引入 rowid，而 `WITHOUT ROWID` 表没有 rowid，要退化到主键或加隐藏列；CAP 上限更便宜 |
| 产品语义 profile（如 `Treatment=2` 枚举含义） | 判定链对任意 `.db` 生效，产品语义属于另一层；**但本设计的类型留了扩展位** |
| `WITHOUT ROWID` 表的特化 | 与「不做按需单取 cell」同源 |
| 递归解析 JSON 里的 JSON 字符串（`PreOnlineData.cids_info`） | 折叠/展开是详情面板的独立问题 |
| UTF-16 **库编码** | SQLite C API 一律返回 UTF-8（见 §8 订正 1）；未出现 |

## 8. `HipsConfig-format-reference.md` 的订正

1. **§8 第 4 条作废**：「TEXT 按 PRAGMA encoding 解码」**不需要**——SQLite C API 的
   `sqlite3_column_text` **一律**返回 UTF-8，rusqlite `Value::Text` 拿到的已是 UTF-8。
   留着会引导实现者做多余转码。
2. **§8 判定顺序已被样本反证为必须**：见 `docs/adr/0005`。
3. **§8 第 7 条的 `integrity_check` 已评估为排除**（见 §7）。

---

## 9. 附：为什么这段逻辑在 `domain/` 而不是 `plugins/`（或 `plugins/sqlite-view/backend/`）

这是被问过的质疑，答案是三层，逐层加强：

### 9.1 `plugins/` 目前不是一个能放代码的位置

- `src-tauri/` 对 `plugins/` **零引用**（grep 只命中 Tauri 自己的 `.plugin(tauri_plugin_*)` 注册）
  → 放进 `plugins/*/backend/` 的 `.rs` **不参与编译**，是死代码。
- 前车之鉴就在眼前：`plugins/csv-table/backend/csv_operator.rs` 与真正参与编译的
  `application/operators/csv_operator.rs` **内容不同**（7.6 KB vs 23 KB），
  `docs/architecture-review-2026-09-18.md` 已记为 M 级问题。再放第二份只会把这个问题的规模乘二。
- ADR-0004 §5 要求插件有 `frontend/vite.config.ts`——**实际不存在**（`plugins/` 全部 7 个文件里没有）。
  即：插件体系处于**目标态**，不是现状。

### 9.2 `sqlite-view` 连"算子"都不是，"插件 backend（算子）"这个槽位对它不成立

路由不变量 **R1**（`docs/constraints.md`，有门禁）：**没有任何系统算子按扩展名认领
`db`/`sqlite`/`sqlite3`**。`.db` 靠**入口**路由（工具区卡片 / `render: "sqlite-view"`），
走 `sqlite_store` 的命令，**不经过 OperatorRegistry**。所以即便明天有了插件加载器，
`sqlite-view` 也不是一个 Operator，而是"渲染器 + store 命令"的组合。

### 9.3 最关键：这段逻辑根本不是 SQLite 的

- 判定链的实际签名是 `fn decode_cell(&RawValue) -> SqliteCell`，BLOB 分支的输入就是 `&[u8]`。
  它**不知道 SQLite 存在**：不碰 `Connection`、不碰表名、不碰路径、不碰 `PRAGMA`。
- 按本仓管道条文（`CLAUDE.md` 架构节）：**`Loader(IO) → Parser(纯) → Transform(纯) → Renderer`**，
  其中 **Parser + Transform 是 Domain 层纯函数**。判定链正是 Parser/Transform。
- 仓内已有同类先例：`domain/parsers/json.rs`——JSON 的纯解析在 domain，**不在** `plugins/`。
- C7：domain 必须无 `Path`/`File`/`Connection`。判定链天然满足；
  `rusqlite::types::Value` 只在 application 层被转成 `RawValue` 后才喂进来。

### 9.4 你的直觉在哪一半是对的

如果将来要加**火绒语义 profile**（`Treatment=2` 是什么、`FTPPort` 是端口），那才是产品专有知识，
才真的属于"插件/扩展位"——本文 §7 明确列为**不做**。而这个切分恰好就是本文 **D2** 的分界：

| 层 | 内容 | 归属 |
|---|---|---|
| 值形态 | 这段字节是 u32 还是 NUL 结尾文本 | 通用纯形状 → **domain** |
| 推测语义 | 这个数**大概**是 Unix 秒 | 已经是低置信猜测；产品 profile 将来扩展的**正是这一层** |

**反面警告**：如果哪天判定链开始"认出 `UserConfig(subkey,name,data)` 并按 name 查表解码"，
它就**不再**属于通用 domain——那时应在 application 层加 profile 分发（仍不是 `plugins/`，因为没有加载器）。
把产品知识顺手写进这个通用纯函数，会把它变成"只对一种产品正确"的东西。

> **重新评估触发条件**：插件加载器真正落地 **且** 出现产品语义 profile 时，本节需要重审。

---

## 10. 列时间戳开关与时间区呈现（2026-09-20 第二轮）

### 10.1 动机（为什么不靠自动 hints 就够）

自动 hints 只在 BLOB 的 **4/8 字节**分支产生（§4），因为火绒把时间戳包在 BLOB 里。
但**通用 `.db` 把时间戳存成 INTEGER/TEXT 列**（实测样本 `task.db` 的 `retry_ts` / `create_ts` = `1789458343`），
此时 `storage=integer`、`hints=[]` —— **自动路径完全不覆盖**，界面上就是一个光秃秃的数字。

另外原实现有个死状态：`timestampCols` 只能在**已开启**时关闭，**没有任何入口能开启**。

### 10.2 决策（D10–D14）

| # | 决策 | 理由 |
|---|---|---|
| D10 | 表头加**时钟开关**，**只出现在数值列**（复用基座已算好的 `columnTypes[id] === "number"`）；**单位靠值域自动判**，不给菜单 | 三档值域已能分开秒/毫秒/FILETIME；把单位选择交给分析师等于把「我该选哪个」转嫁出去，选错就得到假时间。加菜单还得挤 28px 表头 |
| D11 | **一律本机时区 + 显式偏移后缀**（`2026-09-15 15:45:43 +08:00`）；详情面板给**本机与 UTC 两行** | **订正 D5**。本仓原约定就是本机（`process-tree-view` 用 `toLocaleString`、`sqlite-view` 改前用 `getHours`）；原反对本机的理由只在「无时区标识」时成立。UTC 第二行供跨工具对比 |
| D12 | 状态键 = **列名**；**切表保留、切库清空**；不落盘 | 逐值判单位 ⇒「同名列在另一张表里是毫秒」不会误渲染；`task.db` 的 4 张表共享 `*_ts` 命名，键含表名会逼人反复点。切库清空因为不同来源的库同名不同义 |
| D13 | 开关打开后该列**不再显示 `⏱`**（显式断言取代推测）；**值域外显示原值 + `?`** | 同一格不能同时说「这是时间」和「这是猜的」。`?` 是必须的：否则打开后遇到值域外的值会**静默无效果**，用户以为按钮坏了 |
| D14 | 详情面板显示模式加**「自动」**（默认）= 跟随该列开关；手动选择仍可覆盖 | 列开关表达「这一列的语义」，语义决定默认视图；但单格必须仍能看回原值 |

### 10.3 归属层：`ColumnMeta.headerExtras`

表头附加控件走**基座已有的 additive 扩展模式**（对称于 `meta.cellRenderer`，见 `useVirtualTable.ts`）：

```ts
export type HeaderExtras = (ctx: { columnId: string; isNumeric: boolean }) => ReactNode;
// declare module "@tanstack/react-table" { interface ColumnMeta { headerExtras?: HeaderExtras } }
```

VirtualTable 只负责让位（渲染在「列名 + 排序」与「筛选漏斗」之间），**不认识它的语义**——
SQLite 的时间戳知识留在渲染器里（C4 的精神：基座不知道领域）。

### 10.4 列宽：打开时 200px，关闭时回 130px

`2026-09-15 15:45:43 +08:00` 有 26 字符，130px 会截掉秒与偏移后缀 —— 而**偏移后缀正是 D11 的承重件**，
被截掉等于悄悄退回「不带时区标识」。实现就是列定义里的 `size: 打开 ? 200 : 130`（`columns` 的 `useMemo` 已依赖开关状态）。

### 10.5 明确不做

| 不做 | 理由 |
|---|---|
| 把自动 hints 扩展到 **INTEGER 列** | 那样 `create_ts` 零操作就显示时间，但整数列的误判**没有下限**：任何落在 `1.5e9~2e9` 的计数器都会被化妆成日期——正是 ADR-0005 要防的假证据 |
| 菜单式单位选择（秒/毫秒/FILETIME） | 见 D10；逃生舱是详情面板的单值视图 |
| 状态落盘 | 「本次阅读的视图偏好」不是结论；落盘会让下次打开出现自己不记得做过的时间格式 |
| 「全部关闭」全局入口 | 逐个关由表头按钮负责，收益不抵新增控件 |

### 10.6 门禁

新增 5 条前端测试（`表头时间戳开关`）：只对数值列出现 / 开启后显示本机时间 / 按钮切「取消」态与 `aria-pressed` /
值域外显示 `?` / `timestampLines` 两行。`bun run check:ddd` 全绿。
