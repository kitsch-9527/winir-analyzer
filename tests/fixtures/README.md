# 测试 fixtures（迁移测试循环样本库）

分级约定见 `docs/test-migration-plan.md` §3。本目录只放**合成小样本**（全部可由 `gen/build.mjs` 重建），
禁止放入任何真实采集数据。

## 目录结构

| 目录 | 内容 | 重建方式 |
|---|---|---|
| `csv/` | normal / empty / broken(第10行列数错) / gbk(GBK编码3行) | `bun tests/fixtures/gen/build.mjs` |
| `text/` | normal / empty / binary-ish(含 NUL 字节) | 同上 |
| `json/` | normal(嵌套对象+数组) / broken(截断) | 同上 |
| `reg/` | normal(HKCU 两键三值) / broken(截断) | 同上 |
| `sqlite/` | forms.json：SQLite 值解码**判定链**的形态清单（Rust 与前端共用同一份） | 手写；改期望值前先读 `docs/adr/0005` |
| `evtx/` | 大样本，stage-05 接入公开样本（gitignore） | stage-05 生成脚本 |
| `report/minimal-report/` | 目录形态证据包：`report.json` + 1 个 csv 成员 | 同上 |
| `gen/` | 生成脚本（幂等，可删除后重建全部合成样本） | — |

已有素材直接引用，不复制：`apps/gui/public/test-data/`（100k 行 csv/txt、backup-tree.json）。

## 校验和（sha256，不含 gen/）

```
085c7f66829650459b479f39d486024a1ec18cf3c1aa4d2f351e55187b2a8c31 *csv/broken.csv
739577b20d07713b01611ba11a6a6df696a1281056a4c5be9fc9c4da6d669748 *csv/empty.csv
6045885b5e51031bbeb4fd6ac42fd17457f93339a79a092639acbe68889580b8 *csv/gbk.csv
f4b6272f4daf8de54f03f105b3533537706c5127988f30a022df55718cf38304 *csv/normal.csv
c61ebe3f9c76e1921c64c164eca0b66c504d792907435707d36e0210271590e5 *json/broken.json
410eefd547b8b72ff6b71b9d6d0c8c8c4fb72edbe95727a8a55792eee51749af *json/normal.json
63f67c3d8b5938feaba8910d2457b91c4fe0f7bc846d744e6d34d4e0004e63f4 *reg/broken.reg
337fd176c0ddec277b019d29d7cb41dac279711f76d2f5ce5adbb7b61f57231f *reg/normal.reg
c127fff1e210085b30b03bc2e892f6319f760f3f3b8dc5e214c39a20a070483f *report/minimal-report/data/members.csv
5859c6d206937858336ec274a40df161dc3e68a343f6086c2f297b86e6cf1846 *report/minimal-report/report.json
616e2949615b8ed859ad9e8a8924691cd1140b7acb9af17703e9a831466e1899 *text/binary-ish.txt
e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855 *text/empty.txt
caf4a79765e63d3eea5f1d8b36c51f8a6afcc1e01667b65405275373e8dab05f *text/normal.txt
5102a0222d6ffbb956d3b72a60c46add6ac83862afc3a9ab64b57ec171ea2d94 *sqlite/forms.json
```

## 证据包约定（report/minimal-report）

- 证据包 = 目录（或 zip）内含 `report.json`；成员路径相对报告根。
- `ReportSource` 字段：`path` / `module`（算子提示）/ `label` / `render` / `badge` / `duration` / `summary` / `error`，可选 `group`、`files`。
- 路由按扩展名，`module` 仅对歧义扩展（.db/.sqlite/.sqlite3）做消歧。

## 大样本（tests/fixtures/large/，gitignore，不入库）

| 文件 | sha256 | 来源 |
|---|---|---|
| system-public.evtx | 60e5fd8f10a3deecd58bd7bee2e03b1308d190fd13b52908be9d576c7f5d6623 | **官方公开样本** https://raw.githubusercontent.com/omerbenamram/evtx/master/samples/system.evtx（1.1MB，1881 事件，双侧重对拍 PASS） |
| System.evtx | a55cd4545b24dc07b6b0bfe1012f1412df704d5028859a532c1b73847f743a24 | 本机 Sysdiag 事件导出（真实数据，仅本地对拍备用） |
| bad-truncated.evtx | 9267894e5e5bb4adee8cc402884ae428eb5a551d22157ccfd0235a0d2d2e2b4b | 本机导出前 512 字节截断（坏样本，脚本可重建） |

**另有（不在本目录，也不入库）**：火绒 `config.db`（采样时在 `F:\tmp\config.db`，sha256
`57008e15e720b900c6fede3d7f1a17cf9f30fcd93d29246275ce28dc8bc017db`）——本机 Sysdiag 真实配置库，
用于 SQLite 值解码的**本机手动验收**。格式与 274 行全量解码清单见 `docs/HipsConfig-format-reference.md`，
设计见 `docs/superpowers/specs/2026-09-20-sqlite-value-decoding-design.md`（§6 说明为何不入库）。
验收跑法：`$env:SQLITE_ACCEPTANCE_DB = "F:\tmp\config.db"` 后
`cargo test --lib manual_acceptance_huorong_config_db -- --ignored --nocapture`（`#[ignore]`，CI 不跑）。

