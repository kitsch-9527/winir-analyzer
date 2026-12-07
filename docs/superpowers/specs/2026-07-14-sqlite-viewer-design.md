# SQLite 数据库浏览器

> ⚠️ **历史设计稿（2026-07-14），实现以代码为准**：其中"独立路由 `/sqlite`"与"工具栏 `[选择 DB 文件]`"
> **均已不成立**——2026-09-20 起 `sqlite-view` 是标准渲染器
> （`renderers/sqlite-view/index.tsx::SqlitePageRenderer`），只吃宿主传入的 `{ source, reportRoot }`；
> 选文件/返回归工具区脚手架与数据页工具栏（见 `docs/constraints.md` 的 C4）。保留作背景知识。
> **值解码与显示契约见 `docs/superpowers/specs/2026-09-20-sqlite-value-decoding-design.md`**（本文不描述解码）。

## 概述

在 Tauri 桌面应用中提供一个 SQLite 数据库浏览页面，让用户选择 `.db` 文件后查看表结构、浏览表数据、执行自定义 SQL 查询。

## 路由

`/sqlite` — 独立路由，`lazy import`

## 页面布局

```
┌──────────────────────────────────────────────────┐
│  工具栏: [选择 DB 文件]  db_信息                  │
├──────────────┬───────────────────────────────────┤
│  左面板       │  右面板                           │
│              │                                   │
│  表列表       │  SQL 查询输入框  [▶ 执行]          │
│  ☐ table1    │  统计: N 行 | M 列 | Xms          │
│  ☐ table2    │  ┌── TanStack Table ──────────┐  │
│  ☐ table3    │  │ # │ col1 │ col2 │ col3    │  │
│              │  │   │      │      │         │  │
│              │  │   (虚拟滚动)               │  │
│              │  └───────────────────────────┘  │
└──────────────┴──────────────────────────────────┘
```

## Rust 后端

### 新建文件

- `application/sqlite_store.rs` — store 模块
- 注册到 `lib.rs` 的 `mod` + `invoke_handler`

### 数据结构（ts-rs 自动生成 TS 类型）

```rust
SqliteTableInfo  — 表名 + 列信息 + 行数
SqliteColumnInfo — 列名 + 类型 + not_null + pk
SqliteQueryResult — 列名数组 + 数据类型 + 行数据数组 + total/offset/limit
```

### Tauri 命令

| 命令 | 参数 | 返回 |
|---|---|---|
| `load_sqlite_db` | `db_path: String` | `Vec<SqliteTableInfo>` |
| `query_sqlite_table` | `db_path, table_name, offset, limit` | `SqliteQueryResult` |
| `execute_sqlite_query` | `db_path, sql` | `SqliteQueryResult` |

所有命令用 `spawn_blocking` 避免阻塞主线程。

## 前端

### 文件结构

```
pipelines/sqlite.ts          — invoke 包装层
renderers/sqlite-view/
  index.tsx                  — 主页面组件（左右分栏）
  index.test.tsx             — 测试
```

### 组件树

```
SqlitePage (default export, wrapped in data provider or standalone)
└── SqlitePageInner
    ├── UploadBar (file input)
    ├── ResizablePanelGroup (horizontal)
    │   ├── LeftPanel
    │   │   ├── TableList (tables with schema info)
    │   │   └── ...
    │   └── RightPanel
    │       ├── SqlInput (query editor + execute button)
    │       ├── StatsBar (row count, columns, time)
    │       └── TanStackSqlTable (TanStack Table + virtual scroll)
```

### 文件选择

- `<input type="file" accept=".db,.sqlite,.sqlite3">`
- 浏览器原生方案，兼容非 Tauri 环境（dev 模式）
- 选择文件后自动调用 `load_sqlite_db`

### 表格渲染

- TanStack Table + `@tanstack/react-virtual`
- 与 `verify-tanstack-table.tsx` 相同的 28px 行高、列宽拖拽、列头排序
- 无编辑功能（纯查看）
- 分页加载：每次最多查 500 行，底部滚动触发下一页

### 表列表交互

- 点击表名 → 自动执行 `SELECT * FROM table LIMIT 500`
- 表名旁显示行数和列数
- 选中状态高亮

### SQL 查询

- 输入框 + 执行按钮
- `Ctrl+Enter` / `Cmd+Enter` 快捷执行
- 执行结果显示在下方表格中

## 架构约束

- **C4** Renderer 不调 Tauri API：通过 `pipelines/sqlite.ts` 中转
- **C6** 类型同步：Rust struct 加 `#[derive(TS)]`，前端 `lib/generated/` 自动生成
- **不预构空架子**：只实现当前需求，不提前抽象

## 测试

- Rust: `sqlite_store` 的单元测试（打开内存数据库 → 建表 → 查表）
- 前端: SqlitePage 渲染测试 + query button 交互测试

## 不被支持的范围

- 数据编辑 / 写入
- 表结构修改（ALTER TABLE / DROP / CREATE）
- 多标签页（同时打开多个数据库）
- 导出功能
