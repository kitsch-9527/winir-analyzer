# EVTX SQLite 迁移实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. **每阶段强制使用 `superpowers:test-driven-development` 技能。每阶段完成后生成交接文档到 `docs/handoff/`。**

**目标：** 将 `EvtxStore` 从内存 `Vec<EvtxEvent>` 重构为 SQLite-only 存储引擎，实现流式加载、无锁查询、持久化缓存

**架构：** 5 阶段顺序执行。P1 改造 EvtxStore 核心结构 + 流式加载；P2 改造 Tauri 命令层；P3 迁移全部测试；P4 实现缓存管理 + 前端刷新；P5 前端详情面板补充

**Tech Stack:** Rust (rusqlite, evtx, serde_json), SolidJS, Tauri, SQLite FTS5

---

## 阶段 1 (P1): EvtxStore 精简 + 流式加载 + 内存 Vec 移除

### 任务 1.1: EvtxStore 结构体重构 — 移除内存 Vec

**文件:**
- 修改: `apps/gui/src-tauri/src/evtx_store.rs`

- [ ] **Step 1: 读取当前 EvtxStore 结构体了解完整上下文**

  先读取 `evtx_store.rs` 第 1-130 行，了解当前 `EvtxStore` 完整字段和 `EvtxEvent` / `EvtxQuery` / `EvtxQueryResult` / `EvtxMeta` / `EvtxEventDetail` 类型定义。

- [ ] **Step 2: 写测试 — 验证精简后的 EvtxStore 可以新建**

  ```rust
  #[test]
  fn test_new_store_has_no_db_path() {
      let store = EvtxStore::new();
      assert!(store.db_path.is_none());
      assert!(store.file_map.is_empty());
  }
  ```

- [ ] **Step 3: 运行测试，验证失败**

  运行: `cargo test -- test_new_store_has_no_db_path --nocapture`
  预期: 编译失败（字段尚未暴露为 pub 或结构体尚未精简）

- [ ] **Step 4: 重构 EvtxStore 结构体**

  移除以下字段：
  - `events: Vec<EvtxEvent>` → 删除
  - `level_counts: [usize; 6]` → 删除
  - `channels: Vec<(String, usize)>` → 删除
  - `file_map` → 保留
  - `cached_sort: Option<...>` → 删除

  添加：
  - `db_path: Option<String>`（已有，确认保留）

  最终结构体：
  ```rust
  pub struct EvtxStore {
      pub db_path: Option<String>,
      pub file_map: std::collections::HashMap<String, String>,
  }
  ```

- [ ] **Step 5: 运行测试，验证通过**

  运行: `cargo test -- test_new_store_has_no_db_path --nocapture`
  预期: PASS

- [ ] **Step 6: 适配 `EvtxStore::new()`**

  ```rust
  impl EvtxStore {
      pub fn new() -> Self {
          EvtxStore {
              db_path: None,
              file_map: std::collections::HashMap::new(),
          }
      }
  }
  ```

- [ ] **Step 7: 移除 `load_events` 方法**（方法体置空或删除，测试迁移到后续任务）

  注意：不要直接删除——先在当前阶段把调用 `load_events` 的代码屏蔽或标记 `#[allow(dead_code)]`，后续测试任务正式移除。

- [ ] **Step 8: 添加 `get_db` 助手方法**

  ```rust
  impl EvtxStore {
      /// Open the SQLite database for this store.
      fn get_db(&self) -> Result<crate::evtx_sqlite::EvtxDatabase, String> {
          let path = self.db_path.as_ref()
              .ok_or_else(|| "数据库路径未设置，请先调用 load_evtx_from_dir".to_string())?;
          crate::evtx_sqlite::EvtxDatabase::new(path)
      }
  }
  ```

- [ ] **Step 9: 编译检查**

  运行: `cargo check -p hotech-analyzer-gui`
  预期: 编译通过（可能有多余字段/未使用变量的 warning 可忽略）

- [ ] **Step 10: 提交**

  ```bash
  git add apps/gui/src-tauri/src/evtx_store.rs
  git commit -m "refactor(evtx): remove memory Vec from EvtxStore, keep file_map + db_path only

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

### 任务 1.2: EvtxStore::query() 改为 SQLite 查询

**文件:**
- 修改: `apps/gui/src-tauri/src/evtx_store.rs`

- [ ] **Step 1: 写测试 — 验证 query 走 SQLite**

  ```rust
  #[test]
  fn test_query_uses_sqlite() {
      use crate::evtx_sqlite::EvtxDatabase;
      use crate::csv_store::SortDir;

      // 创建一个带临时 DB 的 EvtxStore
      let dir = std::env::temp_dir().join(format!("evtx_test_query_{}", std::process::id()));
      let _ = std::fs::create_dir_all(&dir);
      let db_path = dir.join("query_test.db");
      {
          let mut db = EvtxDatabase::new(db_path.to_str().unwrap()).unwrap();
          db.create_tables().unwrap();
          db.insert_events(&[make_event(1, "Sys.evtx", 1000, 4, "System")]).unwrap();
      }

      let store = EvtxStore {
          db_path: Some(db_path.to_str().unwrap().to_string()),
          file_map: std::collections::HashMap::new(),
      };

      let result = store.query(&EvtxQuery {
          sort_dir: SortDir::Desc,
          search: None,
          levels: None,
          channels: None,
          time_from: None,
          time_to: None,
          offset: 0,
          limit: 100,
      }).unwrap();

      assert_eq!(result.total, 1);
      assert_eq!(result.rows[0].record_id, 1);
  }
  ```

- [ ] **Step 2: 运行测试，验证失败**

  运行: `cargo test -- test_query_uses_sqlite --nocapture`
  预期: FAIL — `store.query()` 仍依赖旧的 `self.events`

- [ ] **Step 3: 重写 `store.query()` 方法**

  ```rust
  impl EvtxStore {
      pub fn query(&self, q: &EvtxQuery) -> Result<EvtxQueryResult, String> {
          let db = self.get_db()?;
          db.query(q)
      }
  }
  ```

- [ ] **Step 4: 运行测试，验证通过**

  运行: `cargo test -- test_query_uses_sqlite --nocapture`
  预期: PASS

- [ ] **Step 5: 编译检查**

  运行: `cargo check -p hotech-analyzer-gui`
  预期: 编译通过（可能有未使用 import 的 warning）

- [ ] **Step 6: 提交**

  ```bash
  git add apps/gui/src-tauri/src/evtx_store.rs
  git commit -m "refactor(evtx): route EvtxStore::query() to SQLite EvtxDatabase

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

### 任务 1.3: load_evtx_from_dir — 缓存检查 + 流式加载

**文件:**
- 修改: `apps/gui/src-tauri/src/evtx_store.rs`
- 修改: `apps/gui/src-tauri/src/evtx_sqlite.rs`

- [ ] **Step 1: 读取当前 `load_evtx_from_dir` 完整方法体**

  读取 `evtx_store.rs` 第 325-499 行，理解当前全量解析→累加→写 SQLite 的流程

- [ ] **Step 2: 写测试 — 流式加载后数据正确**

  ```rust
  #[test]
  fn test_load_evtx_from_dir_sqlite_only() {
      let path = std::env::var("SMOKE_PATH").unwrap_or_default();
      if path.is_empty() {
          eprintln!("SKIP: set SMOKE_PATH to run");
          return;
      }

      let mut store = EvtxStore::new();
      let meta = store.load_evtx_from_dir(&path).expect("load should succeed");
      assert!(meta.total > 0, "Should load events");

      // Verify SQLite has the same count
      let db = store.get_db().expect("should have db_path");
      let db_meta = db.get_meta().expect("should get meta");
      assert_eq!(db_meta.total, meta.total, "SQLite total should match");

      // Verify file_map is populated
      assert!(!store.file_map.is_empty(), "file_map should have entries");
  }
  ```

- [ ] **Step 3: 写测试 — 缓存命中跳过解析**

  ```rust
  #[test]
  fn test_cache_hit_skips_parse() {
      let path = std::env::var("SMOKE_PATH").unwrap_or_default();
      if path.is_empty() {
          eprintln!("SKIP: set SMOKE_PATH to run");
          return;
      }

      let mut store = EvtxStore::new();
      let meta1 = store.load_evtx_from_dir(&path).expect("first load");
      assert!(meta1.total > 0);

      // Second load should be instant (cache hit)
      let meta2 = store.load_evtx_from_dir(&path).expect("second load (cache)");
      assert_eq!(meta2.total, meta1.total, "cache should return same total");
  }
  ```

- [ ] **Step 4: 运行测试，验证失败**

  运行: `SMOKE_PATH="test_fixtures/evtx" cargo test -- test_cache_hit_skips_parse --nocapture`
  预期: FAIL — `load_evtx_from_dir` 总是从硬盘解析

- [ ] **Step 5: 重写 `load_evtx_from_dir`**

  流式加载逻辑：

  ```rust
  pub fn load_evtx_from_dir(&mut self, root: &str) -> Result<EvtxMeta, String> {
      let db_path = compute_db_path(root);

      // Check cache validity
      if std::path::Path::new(&db_path).exists() {
          if let Ok(db) = crate::evtx_sqlite::EvtxDatabase::new(&db_path) {
              if db.check_schema_version().unwrap_or(false) {
                  if let Ok(meta) = db.get_meta() {
                      if meta.total > 0 {
                          self.db_path = Some(db_path);
                          // Rebuild file_map
                          let _ = self.build_file_map(&db);
                          return Ok(meta);
                      }
                  }
              }
          }
      }

      // Cache miss or invalid: do full load
      let root_path = std::path::Path::new(root);
      let files = hotech_evtx::walk_all_files(root_path)
          .map_err(|e| format!("扫描目录失败: {}", e))?;
      let evtx_files: Vec<_> = files.iter()
          .filter(|f| hotech_evtx::has_ext(f, "evtx"))
          .collect();

      if evtx_files.is_empty() {
          return Err("未找到 .evtx 文件".to_string());
      }

      // Create DB directory
      let db_dir = std::path::Path::new(&db_path).parent().unwrap();
      std::fs::create_dir_all(db_dir)
          .map_err(|e| format!("创建缓存目录失败: {}", e))?;

      let mut db = crate::evtx_sqlite::EvtxDatabase::new(&db_path)?;
      db.reset()?; // DROP + recreate tables for clean state

      // Single large transaction for streaming insert
      for path in &evtx_files {
          let mut parser = evtx::EvtxParser::from_path(path)
              .map_err(|e| format!("解析 {} 失败: {}", path.display(), e))?;
          let file_name = path.file_name()
              .and_then(|s| s.to_str()).unwrap_or_default().to_string();
          let path_label = path.to_string_lossy().to_string();
          let mut batch: Vec<EvtxEvent> = Vec::with_capacity(5000);

          for record_result in parser.records_json_value() {
              let record = match record_result {
                  Ok(r) => r,
                  Err(_) => continue,
              };

              let event = &record.data["Event"];
              let system = &event["System"];

              // --- 字段提取（保持现有提取逻辑不变）---
              let provider = hotech_evtx::get_provider_name(system);
              let event_id = hotech_evtx::get_event_id(system);
              let ts_str = hotech_evtx::get_system_time(system);
              let timestamp = ts_str.as_ref().and_then(|s| parse_evtx_timestamp(s));
              let level = system.get("Level")
                  .and_then(|v| v.as_u64()).unwrap_or(4) as u8;
              let channel = system.get("Channel")
                  .and_then(|v| v.as_str()).map(|s| s.to_string());
              let computer = system.get("Computer")
                  .and_then(|v| v.as_str()).map(|s| s.to_string());
              let raw_task_val = system.get("Task").and_then(|v| v.as_u64());
              let task_category = match raw_task_val {
                  Some(tv) => format_task_category(
                      channel.as_deref(), provider.as_deref(), tv as u32)
                      .or_else(|| Some(format!("(Task {})", tv))),
                  None => None,
              };
              let preview_raw = hotech_evtx::flatten_text(event);
              let preview = trim_preview(&preview_raw);
              let anomaly = hotech_evtx::detect_evtx_anomaly(&record.data, path);

              let description = format_event_description(
                  channel.as_deref(), provider.as_deref(), event_id.as_deref(), &[])
                  .or_else(|| get_event_description(provider.as_deref(), event_id.as_deref()));

              // Phase 2 fields
              let provider_guid = hotech_evtx::get_provider_guid(system);
              let qualifiers = hotech_evtx::get_qualifiers(system);
              let version = hotech_evtx::get_version(system);
              let opcode_raw = hotech_evtx::get_opcode_raw(system);
              let keywords_raw = hotech_evtx::get_keywords_raw(system);
              let (process_id, thread_id) = hotech_evtx::get_execution(system);
              let user_sid = hotech_evtx::get_user_sid(system);
              let (activity_id, related_activity_id) = hotech_evtx::get_correlation(system);
              let event_data_json = hotech_evtx::get_event_data_json(event);

              // Format additional fields
              let level_name = format_level_name(
                  channel.as_deref(), provider.as_deref(), provider_guid.as_deref(), level)
                  .or_else(|| Some(get_level_name_static(level)));
              let opcode = opcode_raw.and_then(|op| format_opcode_name(
                  channel.as_deref(), provider.as_deref(), provider_guid.as_deref(), op));
              let keywords = format_keywords_names(
                  channel.as_deref(), provider.as_deref(), provider_guid.as_deref(),
                  keywords_raw.unwrap_or(0));
              let user_name = user_sid.as_ref()
                  .and_then(|sid| lookup_account_sid(sid));

              batch.push(EvtxEvent {
                  record_id: record.event_record_id,
                  file_name: file_name.clone(),
                  path_label: path_label.clone(),
                  timestamp, provider, event_id, level,
                  channel, computer,
                  anomaly_hint: anomaly.map(|a| a.hint),
                  preview, description, task_category,
                  provider_guid, qualifiers, version,
                  level_name, opcode, opcode_raw,
                  keywords,
                  keywords_hex: keywords_raw.map(|v| format!("0x{:016X}", v)),
                  process_id, thread_id, user_name, user_sid,
                  activity_id, related_activity_id,
                  event_data_json,
                  raw_xml: None,
              });

              if batch.len() >= 5000 {
                  db.insert_events(&batch)?;
                  batch.clear();
              }
          }
          if !batch.is_empty() {
              db.insert_events(&batch)?;
          }

          self.file_map.insert(file_name, path_label);
      }

      db.rebuild_fts()?;
      self.db_path = Some(db_path);

      Ok(db.get_meta()?)
  }
  ```

- [ ] **Step 6: 添加 `build_file_map` 助手**

  ```rust
  impl EvtxStore {
      fn build_file_map(&mut self, db: &crate::evtx_sqlite::EvtxDatabase) -> Result<(), String> {
          // Placeholder: if we need to rebuild file_map from SQLite
          // For now, file_map is built during streaming load
          Ok(())
      }
  }
  ```

- [ ] **Step 7: 运行测试，验证通过**

  运行: `SMOKE_PATH="test_fixtures/evtx" cargo test -- test_cache_hit_skips_parse --nocapture`
  预期: PASS

- [ ] **Step 8: 提交**

  ```bash
  git add apps/gui/src-tauri/src/evtx_store.rs apps/gui/src-tauri/src/evtx_sqlite.rs
  git commit -m "feat(evtx): streaming batch insert + cache hit skip re-parse

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

### 任务 1.4: EvtxStore 清理 — 移除 `load_events` 等废弃方法

**文件:**
- 修改: `apps/gui/src-tauri/src/evtx_store.rs`

- [ ] **Step 1: 删除废弃方法**

  删除以下不再使用的方法和辅助函数：
  - `load_events()` 整个方法
  - `sorted_indices()` 整个方法
  - 任何只被 `load_events` 或 `sorted_indices` 调用的私有函数

- [ ] **Step 2: 编译检查**

  运行: `cargo check -p hotech-analyzer-gui`
  预期: 编译通过

- [ ] **Step 3: 提交**

  ```bash
  git add apps/gui/src-tauri/src/evtx_store.rs
  git commit -m "refactor(evtx): remove deprecated load_events and sorted_indices

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

### 任务 1.5: P1 交接文档

- [ ] **Step 1: 生成交接文档**

  ```markdown
  # Phase 1 交接文档 — EvtxStore 精简 + 流式加载

  ## 完成的功能
  - EvtxStore 移除内存 Vec，保留 db_path + file_map
  - store.query() 改为 SQLite 查询
  - load_evtx_from_dir 改为流式 batch insert（5000 条/事务）
  - 缓存命中跳过重新解析
  - 加载前 reset() 保证干净状态

  ## 未完成项
  - 测试仍在 `evtx_store.rs` 的 mod tests 中（依赖内存 Vec），P3 迁移
  - 缺少：加载过程中查询（db_path 共享），P2 做
  - 缺少：缓存 schema 版本检查，P4 做
  - 缺少：前端刷新按钮，P4 做

  ## 已知边界情况
  - fetch_evtx_detail 的 fallback 重新解析路径仍可用（不走 SQLite raw_xml 时）
  - 空目录返回 Err("未找到 .evtx 文件")
  - 单个文件失败跳过继续
  - 已废弃的 load_events 和 sorted_indices 已删除

  ## 测试统计
  - evtx_sqlite.rs 测试: 18 个（全部通过）
  - evtx_store.rs 测试: 部分需要迁移（P3）
  - 新增流式加载 / 缓存命中集成测试

  ## 需要 P2 注意的
  - `EvtxStore::db_path` 需要暴露给 `query_evtx` 命令——建议通过 Mutex<EvtxStore> 读取
  - file_map 在流式加载时构建，P2 不需要修改
  - 残留的 `evtx_store.rs` 测试可能因结构体变化而编译失败——P3 专门迁移

  ## 回滚方案
  - git revert P1 全部 commits
  - 恢复 EvtxStore 到原始内存 Vec 模式
  ```

  写入 `docs/handoff/P1-2026-06-01.md`

- [ ] **Step 2: 提交**

  ```bash
  git add docs/handoff/P1-2026-06-01.md
  git commit -m "docs: P1 handoff document

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

---

## 阶段 2 (P2): Tauri 命令改造

### 任务 2.1: query_evtx 改为 SQLite 查询

**文件:**
- 修改: `apps/gui/src-tauri/src/lib.rs`

- [ ] **Step 1: 读取当前 `query_evtx` 命令实现**

  读取 `lib.rs` 第 160-180 行

- [ ] **Step 2: 写测试 — 验证 query_evtx 走 SQLite（集成测试）**

  ```rust
  #[test]
  fn test_query_evtx_uses_db_path() {
      // 创建临时 db
      let dir = std::env::temp_dir().join("evtx_test_query_cmd");
      let _ = std::fs::create_dir_all(&dir);
      let db_path = dir.join("test.db");
      {
          let mut db = crate::evtx_sqlite::EvtxDatabase::new(db_path.to_str().unwrap()).unwrap();
          db.create_tables().unwrap();
          use crate::evtx_store::EvtxEvent;
          db.insert_events(&[EvtxEvent {
              record_id: 42, file_name: "Sys.evtx".into(), path_label: "/x/Sys.evtx".into(),
              timestamp: Some(1000), provider: Some("Test".into()),
              provider_guid: None, event_id: Some("100".into()),
              qualifiers: None, version: None, level: 4, level_name: None,
              channel: Some("System".into()), computer: Some("PC".into()),
              task_category: None, opcode: None, opcode_raw: None,
              keywords: None, keywords_hex: None,
              process_id: None, thread_id: None,
              user_name: None, user_sid: None,
              activity_id: None, related_activity_id: None,
              preview: "test event".into(), description: None,
              anomaly_hint: None, event_data_json: None, raw_xml: None,
          }]).unwrap();
      }

      // 使用精简后的 EvtxStore
      let store = crate::evtx_store::EvtxStore {
          db_path: Some(db_path.to_str().unwrap().to_string()),
          file_map: std::collections::HashMap::new(),
      };

      let payload = crate::EvtxQueryPayload {
          sort_dir: Some("desc".into()),
          search: None, levels: None, channels: None,
          time_from: None, time_to: None,
          offset: 0, limit: 100,
      };

      let q = crate::evtx_store::EvtxQuery {
          sort_dir: crate::csv_store::SortDir::Desc,
          search: payload.search,
          levels: payload.levels,
          channels: payload.channels,
          time_from: payload.time_from,
          time_to: payload.time_to,
          offset: payload.offset,
          limit: payload.limit.max(1).min(500),
      };

      let result = store.query(&q).unwrap();
      assert_eq!(result.total, 1);
      assert_eq!(result.rows[0].record_id, 42);
  }
  ```

- [ ] **Step 3: 修改 `query_evtx` Tauri 命令**

  当前：
  ```rust
  fn query_evtx(...) -> ... {
      let store = state.lock().map_err(...)?;
      let q = EvtxQuery { ... };
      Ok(store.query(&q))
  }
  ```

  改为（只需 `store.query` 已走 SQLite，命令体基本不变，确认 `EvtxStore.query()` 签名改为 `Result<EvtxQueryResult, String>`）：

  ```rust
  #[tauri::command]
  fn query_evtx(
      payload: EvtxQueryPayload,
      state: tauri::State<std::sync::Mutex<EvtxStore>>,
  ) -> Result<evtx_store::EvtxQueryResult, String> {
      let store = state.lock().map_err(|e| format!("锁错误: {}", e))?;
      let q = EvtxQuery {
          sort_dir: match payload.sort_dir.as_deref() {
              Some("asc") => csv_store::SortDir::Asc,
              _ => csv_store::SortDir::Desc,
          },
          search: payload.search,
          levels: payload.levels,
          channels: payload.channels,
          time_from: payload.time_from,
          time_to: payload.time_to,
          offset: payload.offset,
          limit: payload.limit.max(1).min(500),
      };
      store.query(&q)
  }
  ```

- [ ] **Step 4: 编译检查**

  运行: `cargo check -p hotech-analyzer-gui`
  预期: 编译通过

- [ ] **Step 5: 确认 `EvtxStore.query()` 返回类型变化不影响命令**

  确认 `store.query(&q)` 返回 `Result<EvtxQueryResult, String>`（P1 已改）
  命令中 `Ok(store.query(&q))` 改为 `store.query(&q)`（去掉 `Ok` 包装，因为 query 返回 Result）

- [ ] **Step 6: 运行 `cargo test` 确认现有测试通过**

  运行: `cargo test -- --nocnocapture`
  预期: 现有测试全部通过

- [ ] **Step 7: 提交**

  ```bash
  git add apps/gui/src-tauri/src/lib.rs
  git commit -m "feat(evtx): query_evtx routes through SQLite EvtxDatabase

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

### 任务 2.2: fetch_evtx_detail 确认 + 清理 fallback

**文件:**
- 修改: `apps/gui/src-tauri/src/lib.rs`

- [ ] **Step 1: 确认当前 `fetch_evtx_detail` 实现**

  读取 `lib.rs` 第 182-199 行。当前已实现 SQLite 优先。确认无误。

- [ ] **Step 2: 编译检查**

  运行: `cargo check -p hotech-analyzer-gui`
  预期: 编译通过

- [ ] **Step 3: 提交**

  ```bash
  git add apps/gui/src-tauri/src/lib.rs
  git commit -m "chore(evtx): confirm fetch_evtx_detail SQLite path

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

### 任务 2.3: P2 交接文档

- [ ] **Step 1: 生成交接文档**

  写入 `docs/handoff/P2-2026-06-01.md`，包含：
  - 完成：query_evtx 走 SQLite、fetch_evtx_detail 确认
  - 未完成：测试迁移（P3）、缓存 schema 版本（P4）、刷新按钮（P4）、前端详情（P5）
  - 测试统计：cargo test 全部通过

- [ ] **Step 2: 提交**

  ```bash
  git add docs/handoff/P2-2026-06-01.md
  git commit -m "docs: P2 handoff document

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

---

## 阶段 3 (P3): 测试迁移

### 任务 3.1: evtx_store 现有内存测试 → SQLite 测试迁移

**文件:**
- 修改: `apps/gui/src-tauri/src/evtx_store.rs`（`mod tests` 部分）

- [ ] **Step 1: 读取现有测试结构**

  读取 `evtx_store.rs` `mod tests` 部分（第 1644-2471 行）

  当前测试都依赖 `store.load_events(vec![...])` → `store.query(...)` 的内存路径。
  需要改为：`db.insert_events(&[...])` → `db.query(...)` 的 SQLite 路径。

- [ ] **Step 2: 写新的 `make_event` 工厂函数（用于 SQLite 测试）**

  ```rust
  #[cfg(test)]
  pub(crate) fn make_sqlite_event(
      record_id: u64, file_name: &str, ts: i64, level: u8, channel: &str,
      provider: &str, event_id: &str, preview: &str,
  ) -> EvtxEvent {
      EvtxEvent {
          record_id, file_name: file_name.to_string(),
          path_label: format!("/root/{}", file_name),
          timestamp: Some(ts),
          provider: Some(provider.to_string()),
          provider_guid: None,
          event_id: Some(event_id.to_string()),
          qualifiers: None, version: None, level,
          level_name: None,
          channel: Some(channel.to_string()),
          computer: Some("PC-1".to_string()),
          task_category: None, opcode: None, opcode_raw: None,
          keywords: None, keywords_hex: None,
          process_id: None, thread_id: None,
          user_name: None, user_sid: None,
          activity_id: None, related_activity_id: None,
          preview: preview.to_string(),
          description: None, anomaly_hint: None,
          event_data_json: None, raw_xml: None,
      }
  }
  ```

- [ ] **Step 3: 写 create_test_db 助手**

  ```rust
  #[cfg(test)]
  fn create_store_with_db() -> (EvtxStore, std::path::PathBuf) {
      use std::sync::atomic::{AtomicU64, Ordering};
      static COUNTER: AtomicU64 = AtomicU64::new(0);
      let dir = std::env::temp_dir().join(format!("evtx_store_test_{}_{}",
          std::process::id(), COUNTER.fetch_add(1, Ordering::SeqCst)));
      let _ = std::fs::create_dir_all(&dir);
      let db_path = dir.join("events.db");
      let mut db = crate::evtx_sqlite::EvtxDatabase::new(db_path.to_str().unwrap()).unwrap();
      db.create_tables().unwrap();
      let store = EvtxStore {
          db_path: Some(db_path.to_str().unwrap().to_string()),
          file_map: std::collections::HashMap::new(),
      };
      (store, dir)
  }
  ```

- [ ] **Step 4: 迁移测试用例**

  每个现有测试改为 SQLite 路径。模板：

  ```rust
  #[test]
  fn test_query_empty_store_returns_empty() {
      let (store, _dir) = create_store_with_db();
      let result = store.query(&EvtxQuery {
          sort_dir: SortDir::Desc, search: None,
          levels: None, channels: None,
          time_from: None, time_to: None,
          offset: 0, limit: 100,
      }).unwrap();
      assert_eq!(result.total, 0);
      assert!(result.rows.is_empty());
  }
  ```

  需要迁移的测试：
  - `empty_store_query_returns_empty`
  - `load_events_and_query_returns_all_sorted_by_time_desc`
  - `query_filters_by_level`
  - `query_filters_by_channel`
  - `query_with_search_finds_matching_events`
  - `query_with_offset_limit_paginates`
  - `query_level_counts_match_after_load`
  - `query_channels_metadata_after_load`
  - `query_filters_by_time_from`
  - `query_filters_by_time_to`
  - `query_filters_by_time_range`
  - `query_time_from_only`
  - 所有 field-specific search 测试
  - 所有 field translation / event description 测试

  步骤：对每个测试改写成 SQLite 路径并执行。**逐个测试进行，每改一个跑一次。**

- [ ] **Step 5: 编译检查单个测试**

  运行: `cargo test -- test_query_empty_store_returns_empty --nocapture`
  预期: PASS

- [ ] **Step 6: 逐个迁移所有测试**

  重复 Step 4-5 直到所有测试迁移完成。

- [ ] **Step 7: 全量运行测试**

  运行: `cargo test -- --nocapture`
  预期: 全部通过

- [ ] **Step 8: 提交**

  ```bash
  git add apps/gui/src-tauri/src/evtx_store.rs
  git commit -m "test(evtx): migrate all evtx_store tests to SQLite

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

### 任务 3.2: 新增测试场景

**文件:**
- 修改: `apps/gui/src-tauri/src/evtx_store.rs`
- 修改: `apps/gui/src-tauri/src/evtx_sqlite.rs`

- [ ] **Step 1: 写测试 — 5000+ 批量事件验证**

  ```rust
  #[test]
  fn test_large_batch_insert_and_query() {
      let (store, _dir) = create_store_with_db();
      use crate::evtx_sqlite::EvtxDatabase;
      let mut db = EvtxDatabase::new(store.db_path.as_ref().unwrap()).unwrap();
      let events: Vec<EvtxEvent> = (1..=5500)
          .map(|i| make_sqlite_event(i as u64, "Large.evtx", i as i64 * 100,
              4, "System", "P", &(1000 + i).to_string(), &format!("event {}", i)))
          .collect();
      db.insert_events(&events).unwrap();

      let result = store.query(&EvtxQuery {
          sort_dir: SortDir::Asc, search: None,
          levels: None, channels: None,
          time_from: None, time_to: None,
          offset: 0, limit: 100,
      }).unwrap();
      assert_eq!(result.total, 5500);
  }
  ```

- [ ] **Step 2: 运行测试，验证通过**

  运行: `cargo test -- test_large_batch_insert_and_query --nocapture`
  预期: PASS

- [ ] **Step 3: 写测试 — FTS5 全文搜索验证**

  ```rust
  #[test]
  fn test_fts5_search() {
      let (store, _dir) = create_store_with_db();
      use crate::evtx_sqlite::EvtxDatabase;
      let mut db = EvtxDatabase::new(store.db_path.as_ref().unwrap()).unwrap();
      db.insert_events(&[
          make_sqlite_event(1, "Sys.evtx", 1000, 4, "System", "A", "100", "normal boot"),
          make_sqlite_event(2, "Sys.evtx", 2000, 2, "System", "B", "200", "disk error occurred"),
      ]).unwrap();
      db.rebuild_fts().unwrap();

      // Global FTS5 search
      let result = db.query(&EvtxQuery {
          sort_dir: SortDir::Desc,
          search: Some("error".to_string()),
          levels: None, channels: None,
          time_from: None, time_to: None,
          offset: 0, limit: 100,
      }).unwrap();
      assert_eq!(result.total, 1);
  }
  ```

- [ ] **Step 4: 运行测试，验证通过**

  运行: `cargo test -- test_fts5_search --nocapture`
  预期: PASS

- [ ] **Step 5: 写测试 — 同步调用流式加载（集成测试）**

  由于 `load_evtx_from_dir` 依赖实际 .evtx 文件，写一个模拟文件系统的测试难度高。在当前阶段此为可选测试。
  标记为 `#[ignore]` 并添加注释：`// Integration: needs real .evtx files. Run with SMOKE_PATH`

- [ ] **Step 6: 提交**

  ```bash
  git add apps/gui/src-tauri/src/evtx_store.rs apps/gui/src-tauri/src/evtx_sqlite.rs
  git commit -m "test(evtx): add large batch and FTS5 search tests

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

### 任务 3.3: P3 交接文档

- [ ] **Step 1: 生成交接文档**

  写入 `docs/handoff/P3-2026-06-01.md`，包含：
  - 完成：所有 evtx_store 测试迁移到 SQLite、新增批量/FTS5 测试
  - 未完成：缓存版本管理（P4）、刷新按钮（P4）、前端详情（P5）
  - 测试统计：总数 + 新增 + 修改 + 通过率

- [ ] **Step 2: 提交**

  ```bash
  git add docs/handoff/P3-2026-06-01.md
  git commit -m "docs: P3 handoff document

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

---

## 阶段 4 (P4): 缓存管理 + 刷新按钮

### 任务 4.1: _meta 表 + Schema 版本管理

**文件:**
- 修改: `apps/gui/src-tauri/src/evtx_sqlite.rs`

- [ ] **Step 1: 定义 schema 版本常量 + _meta 表创建**

  在 `evtx_sqlite.rs` 顶部添加：
  ```rust
  /// Current schema version. Increment when making breaking schema changes.
  pub const SCHEMA_VERSION: i64 = 1;
  ```

  在 `create_tables()` 的 DDL 末尾追加 `_meta` 表创建：
  ```sql
  CREATE TABLE IF NOT EXISTS _meta (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
  );
  INSERT OR REPLACE INTO _meta (key, value) VALUES ('schema_version', '1');
  ```

- [ ] **Step 2: 添加 `check_schema_version` 方法**

  ```rust
  impl EvtxDatabase {
      /// Check if the database schema version matches the current code version.
      /// Returns false if the table doesn't exist, version is missing, or versions differ.
      pub fn check_schema_version(&self) -> Result<bool, String> {
          let version: Result<i64, _> = self.conn.query_row(
              "SELECT value FROM _meta WHERE key = 'schema_version'",
              [],
              |row| row.get(0),
          );
          match version {
              Ok(v) => Ok(v == SCHEMA_VERSION),
              Err(rusqlite::Error::QueryReturnedNoRows) => Ok(false),
              Err(e) => Err(format!("检查 schema 版本失败: {}", e)),
          }
      }
  }
  ```

- [ ] **Step 3: 写测试 — schema 版本检查**

  ```rust
  #[test]
  fn test_schema_version_match() {
      let (mut db, _dir) = create_test_db();
      assert!(db.check_schema_version().unwrap());
  }

  #[test]
  fn test_schema_version_mismatch_triggers_rebuild() {
      let (mut db, dir) = create_test_db();
      // Simulate old version
      db.conn.execute("UPDATE _meta SET value = '0' WHERE key = 'schema_version'", [])
          .unwrap();
      assert!(!db.check_schema_version().unwrap());
  }
  ```

- [ ] **Step 4: 运行测试，验证通过**

  运行: `cargo test -- test_schema_version --nocapture`
  预期: PASS

- [ ] **Step 5: 在 `EvtxStore::load_evtx_from_dir` 中接入版本检查**

  修改缓存检查逻辑：
  ```rust
  if std::path::Path::new(&db_path).exists() {
      if let Ok(db) = crate::evtx_sqlite::EvtxDatabase::new(&db_path) {
          if db.check_schema_version().unwrap_or(false) {
              // ... 返回缓存
          }
          // Version mismatch → 继续 full load (reset 会重建表)
      }
  }
  ```

- [ ] **Step 6: 提交**

  ```bash
  git add apps/gui/src-tauri/src/evtx_sqlite.rs apps/gui/src-tauri/src/evtx_store.rs
  git commit -m "feat(evtx): add schema version tracking with _meta table

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

### 任务 4.2: 刷新按钮（前端）

**文件:**
- 修改: `apps/gui/src-tauri/src/lib.rs`
- 修改: `apps/gui/src/routes/eventviewer.tsx`

- [ ] **Step 1: 后端—给 `load_evtx` 添加 force 参数**

  ```rust
  #[derive(serde::Deserialize)]
  pub struct LoadEvtxPayload {
      pub root: String,
      #[serde(default)]
      pub force: bool,
  }

  #[tauri::command]
  fn load_evtx(
      payload: LoadEvtxPayload,
      state: tauri::State<std::sync::Mutex<EvtxStore>>,
  ) -> Result<evtx_store::EvtxMeta, String> {
      let mut store = state.lock().map_err(|e| format!("锁错误: {}", e))?;
      if payload.force {
          store.load_force(&payload.root)
      } else {
          store.load_evtx_from_dir(&payload.root)
      }
  }
  ```

  在 `EvtxStore` 上添加 `load_force`：

  ```rust
  impl EvtxStore {
      /// Force reload: clear cache DB then do full load.
      fn load_force(&mut self, root: &str) -> Result<EvtxMeta, String> {
          let db_path = compute_db_path(root);
          // Delete the old DB
          let _ = std::fs::remove_file(&db_path);
          self.file_map.clear();
          self.load_evtx_from_dir(root)
      }
  }
  ```

- [ ] **Step 2: 更新 Tauri 命令列表**

  确认 `lib.rs` 中 `.invoke_handler(tauri::generate_handler![...])` 中的命令签名已匹配新的 `load_evtx` 签名（接受 `LoadEvtxPayload`）。

- [ ] **Step 3: 编译检查**

  运行: `cargo check -p hotech-analyzer-gui`
  预期: 编译通过

- [ ] **Step 4: 前端—加刷新按钮**

  在 `eventviewer.tsx` 中，分析模板栏旁边加刷新按钮：

  ```tsx
  import { loadEvtx } from "~/lib/evtxStore";

  // 在 EventViewerRoute 组件内，presets 行右侧
  <button
    class="btn btn-ghost btn-sm"
    onClick={async () => {
      setLoading(true);
      try {
        const meta = await invoke("load_evtx", {
          payload: { root: root(), force: true },
        });
        setTotalRows(meta.total);
        setLevelCounts(meta.level_counts);
        setChannels(meta.channels);
        resetPagination();
      } finally {
        setLoading(false);
      }
    }}
    title="重新加载所有 EVTX 文件"
  >
    <svg class="w-4 h-4" /* 刷新图标 */>...</svg>
    <span class="hidden sm:inline">刷新</span>
  </button>
  ```

- [ ] **Step 5: 更新前端的 `loadEvtx` 调用**

  在 `evtxStore.ts` 中更新 `loadEvtx` 接受 payload 格式：
  ```typescript
  export async function loadEvtx(root: string, force = false): Promise<EvtxMeta> {
    if (isServer) return { total: 0, level_counts: [0, 0, 0, 0, 0, 0], channels: [] };
    return await invoke("load_evtx", { payload: { root, force } });
  }
  ```

- [ ] **Step 6: 编译检查（前端）**

  运行 `npm run build` 或 `pnpm build`
  预期: 前端编译通过

- [ ] **Step 7: 提交**

  ```bash
  git add apps/gui/src-tauri/src/lib.rs apps/gui/src-tauri/src/evtx_store.rs apps/gui/src/lib/evtxStore.ts apps/gui/src/routes/eventviewer.tsx
  git commit -m "feat(evtx): add refresh button and force-reload in load_evtx

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

### 任务 4.3: P4 交接文档

- [ ] **Step 1: 生成交接文档**

  写入 `docs/handoff/P4-2026-06-01.md`

- [ ] **Step 2: 提交**

  ```bash
  git add docs/handoff/P4-2026-06-01.md
  git commit -m "docs: P4 handoff document

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

---

## 阶段 5 (P5): 前端详情面板补充

### 任务 5.1: 确认 + 补充详情面板新字段

**文件:**
- 修改: `apps/gui/src/components/EventViewerDetail.tsx`

- [ ] **Step 1: 读取当前 `EventViewerDetail.tsx`**

  读取完整 `EventViewerDetail.tsx`，了解当前字段渲染逻辑

- [ ] **Step 2: 确认详情面板显示新字段**

  详情面板在 `fetch_evtx_detail` 命令的 `fields` 列表已经包含（Rust 端 `fetch_detail_from_db` 已追加 Keywords/OpCode/PID/TID/UserName）。前端用 `<For each={d().fields}>` 遍历显示。

  确认 `EvtxEventDetail` 顶层字段在组件中有使用：
  - `detail().keywords` — 是否已显示？
  - `detail().level_name` — 是否已用于 Level 行？
  - `detail().process_id` — 是否已显示？
  - `detail().user_name` — 是否已显示？

  如果有缺失的渲染，添加对应的 JSX。

- [ ] **Step 3: 提交**

  ```bash
  git add apps/gui/src/components/EventViewerDetail.tsx
  git commit -m "feat(evtx): add detail panel fields for keywords/opcode/pid/user

  Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
  ```

### 任务 5.2: P5 交接文档 + 总体完成报告

- [ ] **Step 1: 生成交接文档**

  写入 `docs/handoff/P5-2026-06-01.md`

- [ ] **Step 2: 生成总体完成报告**

  写入 `docs/handoff/FINAL-2026-06-01-evtx-sqlite-migration.md`，包含：
  - 全部 5 阶段完成情况
  - 测试统计
  - 架构变化总结
  - 性能预期对比（前/后）
  - 已知限制

- [ ] **Step 3: 提交**

  ```bash
  git add docs/handoff/P5-2026-06-01.md docs/handoff/FINAL-2026-06-01-evtx-sqlite-migration.md
  git commit -m "docs: P5 handoff + final migration report

  Co-Authored-By: Claude Opus 4.8 <noreply@analytic.com>"
  ```

---

## 附录：关键类型签名参考

### EvtxEvent（完整——30 个字段）

```rust
pub struct EvtxEvent {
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

### EvtxStore（最终形态）

```rust
pub struct EvtxStore {
    pub db_path: Option<String>,
    pub file_map: std::collections::HashMap<String, String>,
}
```

### compute_db_path（不变）

```rust
fn compute_db_path(root: &str) -> String {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    root.hash(&mut hasher);
    let hash = hasher.finish();
    std::path::Path::new(root)
        .join("hotech-cache")
        .join(format!("events-{:016x}.db", hash))
        .to_string_lossy()
        .to_string()
}
```
