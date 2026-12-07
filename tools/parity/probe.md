# 对拍探针调用约定

> 探针本体**各轮随用随写**（stage-01~06），本文件只冻结两侧的调用约定与输出目录布局，
> 保证 `compare.mjs` 可以无差别消费两侧产出。

## 输入

- fixture 路径（`tests/fixtures/` 下的固定样本）
- command 名（旧侧 = 旧 store/commands 入口名；新侧 = operator command 名）
- 参数（JSON，两侧语义对齐）

## 调用方式

- **旧侧探针**：加在 `../hotech-old` workspace 内（integration test 或 example bin），
  只调用旧路径代码，把结果写到指定输出目录。
- **新侧探针**：`apps/gui/src-tauri` 的 integration test 或 example bin，调用算子化新路径，写同一布局的输出目录。

## 输出目录布局（两侧必须一致）

```
<out-dir>/
  <fixture-name>.json      # command 层 JSON 输出（Tauri command 返回值原样序列化）
  <fixture-name>.dump      # 若产出 SQLite：`.dump` 逻辑导出文本（不比文件字节）
```

- 输出目录由探针的第一个 CLI 参数指定（如 `target/parity-old/`、`target/parity-new/`）。
- 文件名必须两侧一致（以 fixture 名为键），`compare.mjs` 按同名文件配对。

## 比较

```
bun tools/parity/compare.mjs target/parity-old target/parity-new
```

- 退出码 0 = PASS（归一化后零 diff）；1 = FAIL；归一化豁免登记在 `allowlist.toml`（必须附理由）。
- 归一化规则实现唯一入口：`compare.mjs` 的 `normalize()`；回归保障 = `--self-test`。

## EVTX 管线迁移基线刷新（2026-10-02）

evtx 解析管线迁移到 vendored evtx-tools-core（上游 R43，见 `docs/evtx-tools-migration-plan.md`
与 `crates/evtx-tools-core/VENDORED.md`）后，dump 语义发生**有意变更**，旧基线（旧 0.11.2
快照管线）已作废，new 侧产物刷新为 old 侧新基线。有意差异清单（结构性核对，record_id
逐行一致）：

1. `events` 表 24 → 25 列：新增 `sequence_number`（全局解析序号，上游能力）。
2. `event_time` 格式：ISO+Z（UTC）→ 本地时间 `YYYY-MM-DD HH:MM:SS.ffffff`
   （前端过滤器已同步改本地格式，FilterSidebar `formatLocalSqlite`）。
3. `event_id` 修复：旧解析器对 JSON 数值形态（`{"#text": 7036}`）返回 None
   （`as_str()` 不处理 Number），上游正确提取。
4. `user_name` 修复：旧解析器把 SID 填进 user_name（parser.rs 旧 264 行），
   上游从 EventData/UserData 提取真实帐户名，System 通道无 EventData 时为 None。
5. `keywords_name`：旧侧误填 keywords 原始掩码；新侧无消息库时为 None（正常 GUI
   流程带 v9 消息库时由 CRIM 填充）。
6. `severity`：Information → 信息（上游 `severity_from_level` 中文语义；前端未消费）。
7. `task_category`：None → "0"（上游原始 task 值；带消息库时被 MessageRow.task 覆盖）。
8. `event_data`：旧侧拍平为 `{param1:…}`；新侧保留上游原始结构
   （`{"Data":{"#text":[…]}}`，与 CLI/对拍真值同构）。
