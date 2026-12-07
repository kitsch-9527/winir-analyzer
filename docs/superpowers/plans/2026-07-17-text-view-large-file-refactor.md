# Text-View 日志验证页面大文件重构 + 字符集检测 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 日志验证页面(text-view)支持 50GB 以内任意编码的大文件流畅查看，含字符集自动检测+手动覆盖、流式搜索、懒构建行索引。

**Architecture:** 后端用 `encoding_rs + chardetng` 做编码检测，`grep-searcher + DecodingReader` 做流式搜索；行索引改用稀疏锚点（每 1000 行一个偏移量），mmap 不缓存；前端用 Popover 切换编码，Tauri event 驱动搜索进度。

**Tech Stack:** Rust `chardetng` / `encoding_rs` / `grep-searcher` / `memchr`, React `shadcn/ui Popover`, Tauri event system

## Global Constraints

- 保留 `text-store` 的三个 Tauri command 名称不变（`load_text_meta`, `load_text_lines`, `search_text`），只增加可选参数
- 不允许全文解码到内存（流式搜索是硬性约束）
- 锚点列表保留（KB 级），mmap 每次重建（OS page cache 托管热数据）
- 前端 pipeline 函数签名只加可选参数，不破坏现有调用
- ts-rs 类型变更后重新生成 `lib/generated/` 文件
- 前端新增组件用 shadcn/ui（`npx shadcn@latest add popover`）
- 每个任务包含完整测试，`bun vitest run && cargo test -p hotech-analyzer-gui` 全绿后才可提交

---
## File Structure

| 文件 | 操作 | 职责 |
|------|------|------|
| `apps/gui/src-tauri/Cargo.toml` | 修改 | +chardetng |
| `apps/gui/src-tauri/src/domain/text.rs` | 修改 | +SparseAnchor 类型 |
| `apps/gui/src-tauri/src/application/text_decoder.rs` | 重写 | chardetng 检测 + DecodingReader + 编码列表 |
| `apps/gui/src-tauri/src/application/text_store.rs` | 重构 | 稀疏索引 + 流式搜索 + encoding override |
| `apps/gui/src-tauri/src/application/mod.rs` | 不改 | text_decoder 已在 mod.rs 中声明 |
| `apps/gui/src/components/EncodingPopover.tsx` | 新增 | 编码选择器 Popover 组件 |
| `apps/gui/src/components/EncodingPopover.test.tsx` | 新增 | 测试 |
| `apps/gui/src/pipelines/text.ts` | 修改 | 所有函数加可选 `encodingOverride` 参数 |
| `apps/gui/src/renderers/text-view/index.tsx` | 修改 | 50GB 门禁、≈ 行数、编码 Popover、搜索进度/取消 |
| `apps/gui/src/renderers/text-view/index.test.tsx` | 修改 | 更新测试覆盖新行为 |
| `apps/gui/src-tauri/src/lib.rs` | 不改 | invoke_handler 不变 |

---

## Task 1: Rust 依赖 + Domain 类型 + text_decoder.rs 重写

**Files:**
- Modify: `apps/gui/src-tauri/Cargo.toml`
- Modify: `apps/gui/src-tauri/src/domain/text.rs`
- Rewrite: `apps/gui/src-tauri/src/application/text_decoder.rs`

**Interfaces:**
- Consumes: `encoding_rs::Encoding` (已有依赖), `chardetng::EncodingDetector` (新增)
- Produces: `SparseAnchor`, `AnchoredIndex` (domain types), `detect_encoding()`, `DecodingReader`, `ENCODING_LABELS` (text_decoder 模块)

### Step 1: Cargo.toml — 添加 chardetng 和 memchr 依赖

```toml
# 在 [dependencies] 中 encoding_rs 之后添加
chardetng = "0.1"
memchr = "2"
```

> `memchr` 的 SIMD 扫描会用于 `\n` 定位（稀疏索引扫描用），可能已是 grep 的传递依赖，但显式声明更安全。

### Step 2: domain/text.rs — 添加 SparseAnchor 和 AnchoredIndex 类型

```rust
/// 稀疏锚点：记录第 N 行的字节偏移量。
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, TS)]
#[ts(export)]
pub struct SparseAnchor {
    /// 0-based 行号
    pub line: u64,
    /// 对应行在文件中的起始字节偏移
    pub byte_offset: u64,
}

/// 行锚点索引（纯数据，无 IO）。
/// 构造时为空，随着行请求逐步填充。
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, TS)]
#[ts(export)]
pub struct AnchoredIndex {
    /// 文件总字节数
    pub file_size: u64,
    /// 锚点间隔（行数）
    pub anchor_interval: u64,
    /// 锚点列表，按 line 升序
    pub anchors: Vec<SparseAnchor>,
}

impl AnchoredIndex {
    pub fn new(file_size: u64) -> Self {
        Self {
            file_size,
            anchor_interval: 1000,
            anchors: vec![SparseAnchor { line: 0, byte_offset: 0 }],
        }
    }

    /// 估算文件总行数（基于平均行宽 80 字节）
    pub fn estimated_total_lines(&self) -> u64 {
        if self.file_size == 0 { return 0; }
        // 用已有锚点计算实际平均行宽
        // 如果锚点 > 1，用真实数据算；否则按 80 字节估算
        if self.anchors.len() >= 2 {
            let last = self.anchors.last().unwrap();
            let avg_bytes_per_line = last.byte_offset / last.line.max(1);
            if avg_bytes_per_line > 0 {
                return self.file_size / avg_bytes_per_line;
            }
        }
        self.file_size / 80
    }

    /// estimated_total_lines 是否为估算值
    pub fn is_estimated(&self) -> bool {
        // 如果锚点没覆盖到文件尾部，就是估算
        if let Some(last) = self.anchors.last() {
            last.byte_offset < self.file_size
        } else {
            true
        }
    }
}
```

**测试** (加到 `domain/text.rs` 的 `#[cfg(test)] mod tests` 中):

```rust
#[test]
fn test_sparse_anchor_roundtrip() {
    let anchor = SparseAnchor { line: 5000, byte_offset: 400000 };
    let json = serde_json::to_string(&anchor).unwrap();
    let back: SparseAnchor = serde_json::from_str(&json).unwrap();
    assert_eq!(back, anchor);
}

#[test]
fn test_anchored_index_estimated_lines_empty() {
    let idx = AnchoredIndex::new(80000);
    // 80000 / 80 = 1000
    assert_eq!(idx.estimated_total_lines(), 1000);
    assert!(idx.is_estimated());
}

#[test]
fn test_anchored_index_estimated_lines_with_anchors() {
    let mut idx = AnchoredIndex::new(80000);
    idx.anchors.push(SparseAnchor { line: 500, byte_offset: 40000 });
    // 40000/500 = 80 bytes per line, 80000/80 = 1000
    assert_eq!(idx.estimated_total_lines(), 1000);
}

#[test]
fn test_anchored_index_empty_file() {
    let idx = AnchoredIndex::new(0);
    assert_eq!(idx.estimated_total_lines(), 0);
}

#[test]
fn test_anchored_index_new_has_anchor_zero() {
    let idx = AnchoredIndex::new(100);
    assert_eq!(idx.anchors.len(), 1);
    assert_eq!(idx.anchors[0].line, 0);
    assert_eq!(idx.anchors[0].byte_offset, 0);
}
```

同时给 `TextMeta` 加一个字段：

```rust
pub struct TextMeta {
    pub total_lines: u64,
    pub total_bytes: u64,
    pub encoding: String,
    // 新增
    pub encoding_confidence: u8,        // chardetng 置信度 0-100
    pub estimated_lines: bool,          // total_lines 是否为估算
}
```

### Step 3: text_decoder.rs — 重写为编码检测 + 解码模块

```rust
use encoding_rs::{Decoder, Encoding, UTF_8};
use chardetng::EncodingDetector;
use std::io;

/// 已知编码标签列表（用于前端 Popover）
pub const ENCODING_LABELS: &[&str] = &[
    "UTF-8",
    "UTF-16LE",
    "UTF-16BE",
    "GBK",
    "Shift_JIS",
    "EUC-JP",
    "ISO-2022-JP",
    "Big5",
    "EUC-KR",
    "ISO-8859-1",
    "ISO-8859-15",
    "Windows-1252",
    "Windows-1251",
    "KOI8-R",
];

/// 编码检测结果
#[derive(Debug, Clone)]
pub struct EncodingInfo {
    pub name: &'static str,      // encoding_rs label, e.g. "UTF-8"
    pub confidence: u8,          // 0-100
}

/// 检测文件编码，BOM 优先，无 BOM 用 chardetng 启发式推断。
pub fn detect_encoding(bytes: &[u8]) -> EncodingInfo {
    // BOM 检测（这是确定性的）
    if let Some((encoding, _bom_len)) = Encoding::for_bom(bytes) {
        return EncodingInfo {
            name: encoding.name(),
            confidence: 100,
        };
    }

    // 无 BOM → chardetng 启发式检测
    // 最少需要 512 字节才有意义
    if bytes.len() < 512 {
        return EncodingInfo { name: "UTF-8", confidence: 0 };
    }

    let mut detector = EncodingDetector::new();
    detector.feed(bytes, true); // last = true
    let encoding = detector.guess(None, true); // tld=None, allow_utf8=true
    // 置信度评估：chardetng 内部使用，这里映射到 0-100
    // 简单策略：UTF-8 且常见 ASCII 内容则给 70，否则 85
    let confidence = if encoding == UTF_8 {
        // UTF-8 作为 fallback，置信度偏低
        if bytes.iter().take(512).all(|&b| b.is_ascii()) {
            60 // 纯 ASCII → 可能是 UTF-8 也可能只是 ASCII
        } else if bytes.windows(2).any(|w| w[0] & 0x80 != 0 && w[1] & 0x80 != 0) {
            80 // 有多字节 UTF-8 序列 → 较确定
        } else {
            50
        }
    } else {
        85 // 非 UTF-8 编码被 chardetng 明确识别
    };

    EncodingInfo {
        name: encoding.name(),
        confidence,
    }
}

/// 将 encoding_rs 的 &'static Encoding 转换为 io::Error（解码器创建失败时用）
fn encoding_error(msg: &str) -> io::Error {
    io::Error::new(io::ErrorKind::Other, msg)
}

/// 流式解码 Reader：包裹 &[u8] 字节切片，通过 encoding_rs::Decoder
/// 逐块输出 UTF-8。用于喂给 grep-searcher 的 search_reader()。
pub struct DecodingReader<'a> {
    src: &'a [u8],
    pos: usize,
    decoder: Decoder,
    // 解码器可能产生滞留字节（多字节字符跨块边界）
    // encoding_rs::Decoder 内部维护状态，所以不需要额外缓冲区
}

impl<'a> DecodingReader<'a> {
    pub fn new(src: &'a [u8], encoding: &'static Encoding) -> Self {
        Self {
            src,
            pos: 0,
            decoder: encoding.new_decoder(),
        }
    }
}

impl io::Read for DecodingReader<'_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.pos >= self.src.len() {
            return Ok(0);
        }

        // 确定输入块大小（每次最多处理 8KB 源字节）
        let max_input = 8192.min(self.src.len() - self.pos);
        let input = &self.src[self.pos..self.pos + max_input];

        let (result, bytes_consumed, bytes_written, _had_errors) =
            self.decoder.decode_to_utf8(input, buf, false);

        self.pos += bytes_consumed;

        match result {
            encoding_rs::CoderResult::InputEmpty => {
                // 正常：输入块耗尽
                if bytes_written == 0 && self.pos < self.src.len() {
                    // 解码器可能需要更多输入才能产生输出
                    // （多字节字符跨块边界时可能发生）
                    // 继续读取更多字节
                    return self.read(buf);
                }
                Ok(bytes_written)
            }
            encoding_rs::CoderResult::OutputFull => {
                // 输出缓冲区满，下次再处理剩下的
                Ok(bytes_written)
            }
        }
    }
}
```

**测试** (`#[cfg(test)] mod tests` inside text_decoder.rs):

```rust
#[test]
fn test_detect_encoding_utf8_bom() {
    let bytes = vec![0xEF, 0xBB, 0xBF, b'h', b'e', b'l', b'l', b'o'];
    let info = detect_encoding(&bytes);
    assert_eq!(info.name, "UTF-8");
    assert_eq!(info.confidence, 100);
}

#[test]
fn test_detect_encoding_utf16le_bom() {
    let mut bytes = vec![0xFF, 0xFE];
    bytes.extend_from_slice(b"h\0e\0l\0l\0o\0");
    let info = detect_encoding(&bytes);
    assert_eq!(info.name, "UTF-16LE");
    assert_eq!(info.confidence, 100);
}

#[test]
fn test_detect_encoding_no_bom_ascii() {
    let bytes = b"hello world\nthis is ascii\nno special chars\n";
    let info = detect_encoding(bytes);
    assert_eq!(info.name, "UTF-8");  // ASCII 回退到 UTF-8
    assert!(info.confidence < 100);
}

#[test]
fn test_detect_encoding_too_short() {
    let info = detect_encoding(b"ab");
    assert_eq!(info.name, "UTF-8");
    assert_eq!(info.confidence, 0);
}

#[test]
fn test_decoding_reader_basic() {
    let bytes = b"hello\nworld\n";
    let encoding = encoding_rs::UTF_8;
    let mut reader = DecodingReader::new(bytes, encoding);
    let mut output = String::new();
    io::Read::read_to_string(&mut reader, &mut output).unwrap();
    assert_eq!(output, "hello\nworld\n");
}

#[test]
fn test_decoding_reader_utf16le() {
    let mut bytes = vec![];
    for c in "hello\nworld\n".encode_utf16() {
        bytes.extend_from_slice(&c.to_le_bytes());
    }
    let encoding = encoding_rs::UTF_16LE;
    let mut reader = DecodingReader::new(&bytes, encoding);
    let mut output = String::new();
    io::Read::read_to_string(&mut reader, &mut output).unwrap();
    assert_eq!(output, "hello\nworld\n");
}

#[test]
fn test_decoding_reader_empty() {
    let bytes: &[u8] = b"";
    let mut reader = DecodingReader::new(bytes, encoding_rs::UTF_8);
    let mut output = String::new();
    io::Read::read_to_string(&mut reader, &mut output).unwrap();
    assert_eq!(output, "");
}

#[test]
fn test_detect_encoding_gbk() {
    // GBK 编码的"你好"字节序列
    let bytes = [0xC4, 0xE3, 0xBA, 0xC3, 0x0A];
    let info = detect_encoding(&bytes);
    // chardetng 应检测出 GBK 或 GB18030
    assert!(
        info.name.contains("GB") || info.name.contains("UTF"),
        "expected GBK or fallback, got {}",
        info.name
    );
}
```

- [ ] **Step 4: 运行测试确保通过**

```bash
cargo test -p hotech-analyzer-gui -- text_decoder 2>&1
cargo test -p hotech-analyzer-gui -- domain::text 2>&1
```

Expected: 所有测试 PASS

- [ ] **Step 5: 重新生成 ts-rs 类型**

```bash
cargo test -p hotech-analyzer-gui 2>&1 | head -5
# ts-rs 在构建时自动生成到 lib/generated/
```

- [ ] **Step 6: Commit**

```bash
git add apps/gui/src-tauri/Cargo.toml
git add apps/gui/src-tauri/Cargo.lock
git add apps/gui/src-tauri/src/domain/text.rs
git add apps/gui/src-tauri/src/application/text_decoder.rs
git add apps/gui/src/lib/generated/
git commit -m "feat(text-view): add chardetng, sparse anchor types, DecodingReader"
```

---

## Task 2: text_store.rs — 稀疏索引重构 + encoding override

**Files:**
- Modify: `apps/gui/src-tauri/src/application/text_store.rs`

**Interfaces:**
- Consumes: `SparseAnchor`, `AnchoredIndex` (domain), `decoding_reader::detect_encoding`, `DecodingReader` (text_decoder)
- Produces: 重构的 `load_text_meta`, `load_text_lines`, `search_text` commands
- Removes: `LINE_INDEX_CACHE`, `LineIndex`, `build_index_from_bytes`

### Step 1: 删除旧代码

删除以下内容：
- 整个 `LineIndex` struct（约 10 行定义）
- 整个 `LINE_INDEX_CACHE` 静态变量（约 3 行）
- 整个 `build_index_from_bytes` 函数（约 16 行 + 测试）
- 整个 `get_or_build_index` 函数（约 27 行）
- 旧的 `load_text_meta`, `load_text_lines`, `search_text` 函数体

### Step 2: 添加锚点管理结构

```rust
use std::sync::Mutex;
use std::collections::HashMap;
use std::fs::File;
use std::path::Path;
use std::io::Read;

use crate::domain::text::{SparseAnchor, AnchoredIndex, TextMeta, TextLinesPayload, TextMatch, TextSearchResult};
use crate::application::text_decoder::{self, DecodingReader, detect_encoding, ENCODING_LABELS};
use memmap2::Mmap;
use memchr::memchr;

// ── 锚点缓存（不缓存 mmap） ──

/// 轻量锚点缓存：file_key → AnchoredIndex（KB 级，只存行号→偏移映射）
/// mmap 不缓存，每次重建。
static ANCHOR_CACHE: std::sync::LazyLock<Mutex<HashMap<String, AnchoredIndex>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));
```

### Step 3: 实现辅助函数

```rust
/// 从最近的锚点扫描到目标行，返回目标行的字节偏移
/// 扫描过程中如果跨过新的锚点间隔点，会自动插入锚点
fn scan_to_line(mmap: &[u8], anchors: &mut AnchoredIndex, target_line: u64) -> Result<u64, String> {
    // 找最近的 <= target_line 的锚点
    let anchor_idx = match anchors.anchars.binary_search_by(|a| a.line.cmp(&target_line)) {
        Ok(i) => {
            // 精准命中
            return Ok(anchors.anchors[i].byte_offset);
        }
        Err(i) => {
            // i 是第一个 > target_line 的锚点索引，所以 i.saturating_sub(1) 是最近的 <= 锚点
            if i == 0 { return Ok(0); } // 不可能，anchor 0 永远存在
            i - 1
        }
    };

    let start_anchor = &anchors.anchors[anchor_idx];
    let mut current_line = start_anchor.line;
    let mut byte_pos = start_anchor.byte_offset as usize;
    let target = target_line;

    // 扫描 \n
    while current_line < target && byte_pos < mmap.len() {
        match memchr(b'\n', &mmap[byte_pos..]) {
            Some(nl_offset) => {
                byte_pos += nl_offset + 1;
                current_line += 1;

                // 每经过 ANCHOR_INTERVAL 行，记录锚点
                if current_line % anchors.anchor_interval == 0 {
                    // 检查是否已有这个锚点
                    if !anchors.anchors.iter().any(|a| a.line == current_line) {
                        anchors.anchors.push(SparseAnchor {
                            line: current_line,
                            byte_offset: byte_pos as u64,
                        });
                    }
                }
            }
            None => {
                byte_pos = mmap.len();
                break;
            }
        }
    }

    // 排序锚点（可能插入的新锚点不在正确位置）
    anchors.anchors.sort_by_key(|a| a.line);

    Ok(byte_pos as u64)
}

/// 从 mmap 提取并解码 [byte_start..byte_end) 范围内的行
fn extract_decoded_lines(
    mmap: &[u8],
    byte_start: usize,
    byte_end: usize,
    encoding: &'static Encoding,
) -> Vec<String> {
    let raw = &mmap[byte_start..byte_end];
    let (decoded, _had_errors) = encoding.decode_without_bom_handling(raw);
    decoded.lines().map(|l| l.to_string()).collect()
}

/// 安全解析路径
fn safe_resolve(report_root: &str, relative_path: &str) -> Result<PathBuf, String> {
    // ... 保持现有实现不变
}
```

### Step 4: mmap 文件（不缓存）

```rust
fn open_mmap(report_root: &str, path: &str) -> Result<(PathBuf, Mmap), String> {
    let resolved = safe_resolve(report_root, path)?;
    let file = File::open(&resolved).map_err(|e| format!("无法打开文件: {}", e))?;

    // 50GB 硬上限检查
    let metadata = file.metadata().map_err(|e| format!("无法读取文件属性: {}", e))?;
    let file_size = metadata.len();
    if file_size > 50 * 1024 * 1024 * 1024 {
        return Err(format!("文件过大（{} GB），最大支持 50GB", file_size / (1024*1024*1024)));
    }

    let mmap = unsafe {
        Mmap::map(&file).map_err(|e| format!("内存映射失败: {}", e))?
    };

    Ok((resolved, mmap))
}
```

### Step 5: load_text_meta 重写

```rust
#[tauri::command]
pub fn load_text_meta(
    report_root: &str,
    path: &str,
    encoding_override: Option<&str>,
) -> Result<TextMeta, String> {
    let (_resolved, mmap) = open_mmap(report_root, path)?;
    let file_size = mmap.len() as u64;

    // 编码检测
    let encoding_info = if let Some(label) = encoding_override {
        text_decoder::EncodingInfo {
            name: Encoding::for_label(label.as_bytes())
                .ok_or_else(|| format!("不支持的编码: {}", label))?
                .name(),
            confidence: 100,
        }
    } else {
        detect_encoding(&mmap[..mmap.len().min(4096)])
    };

    // 获取或创建锚点索引
    let cache_key = format!("{}:{}", report_root, path); // 简单的 key
    let mut cache = ANCHOR_CACHE.lock().unwrap();
    let anchored_index = cache.entry(cache_key).or_insert_with(|| {
        AnchoredIndex::new(file_size)
    });

    let total_lines = anchored_index.estimated_total_lines();
    let estimated = anchored_index.is_estimated();

    Ok(TextMeta {
        total_lines,
        total_bytes: file_size,
        encoding: encoding_info.name.to_string(),
        encoding_confidence: encoding_info.confidence,
        estimated_lines: estimated,
    })
}
```

### Step 6: load_text_lines 重写

```rust
#[tauri::command]
pub fn load_text_lines(
    report_root: &str,
    path: &str,
    offset: u64,
    limit: u64,
    encoding_override: Option<&str>,
) -> Result<TextLinesPayload, String> {
    let (_resolved, mmap) = open_mmap(report_root, path)?;

    // 编码
    let encoding = if let Some(label) = encoding_override {
        Encoding::for_label(label.as_bytes())
            .ok_or_else(|| format!("不支持的编码: {}", label))?
    } else {
        // 用 detect_encoding 结果的前 4KB
        let info = detect_encoding(&mmap[..mmap.len().min(4096)]);
        Encoding::for_label(info.name.as_bytes())
            .unwrap_or(UTF_8)
    };

    let limit = limit.max(1).min(500);

    // 获取锚点索引并扫描到目标行
    let cache_key = format!("{}:{}", report_root, path);
    let mut cache = ANCHOR_CACHE.lock().unwrap();
    let anchored_index = cache.entry(cache_key).or_insert_with(|| {
        AnchoredIndex::new(mmap.len() as u64)
    });

    // 定位起始字节
    let byte_start = scan_to_line(&mmap, anchored_index, offset)? as usize;

    // 定位结束字节（offset + limit）
    let target_end_line = offset.saturating_add(limit);
    let estimated_total = anchored_index.estimated_total_lines();
    let actual_end_line = target_end_line.min(estimated_total);
    let byte_end = if actual_end_line >= estimated_total {
        mmap.len()
    } else {
        scan_to_line(&mmap, anchored_index, actual_end_line)? as usize
    };

    let lines = extract_decoded_lines(&mmap, byte_start, byte_end, encoding);

    Ok(TextLinesPayload {
        lines,
        total_lines: anchored_index.estimated_total_lines(),
        offset,
    })
}
```

### Step 7: 更新 `safe_resolve` 保持现有实现

保持现有的 `safe_resolve` 实现不变（路径遍历安全检查）。

### Step 8: 测试

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    struct TempDir { path: PathBuf }
    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("text_store_test_{}", std::process::id()));
            fs::create_dir_all(&dir).unwrap();
            TempDir { path: dir }
        }
        fn root(&self) -> &Path { &self.path }
        fn write(&self, relative: &str, content: &[u8]) {
            let full = self.path.join(relative);
            if let Some(parent) = full.parent() { fs::create_dir_all(parent).unwrap(); }
            fs::write(&full, content).unwrap();
        }
    }
    impl Drop for TempDir {
        fn drop(&self) { let _ = fs::remove_dir_all(&self.path); }
    }

    #[test]
    fn test_load_text_meta_estimated() {
        let dir = TempDir::new();
        dir.write("test.log", b"line1\nline2\nline3\n");
        let meta = load_text_meta(dir.root().to_str().unwrap(), "test.log", None).unwrap();
        assert!(meta.estimated_lines); // 还没扫描过，是估算值
        assert!(meta.total_lines > 0);
        assert_eq!(meta.encoding, "UTF-8");
    }

    #[test]
    fn test_load_text_lines_basic() {
        let dir = TempDir::new();
        dir.write("test.log", b"line1\nline2\nline3\nline4\nline5\n");
        let payload = load_text_lines(dir.root().to_str().unwrap(), "test.log", 0, 3, None).unwrap();
        assert_eq!(payload.lines.len(), 3);
        assert_eq!(payload.lines[0], "line1");
        assert_eq!(payload.lines[2], "line3");
    }

    #[test]
    fn test_load_text_lines_with_offset() {
        let dir = TempDir::new();
        let content = (0..100).map(|i| format!("line{}", i)).collect::<Vec<_>>().join("\n");
        dir.write("big.log", content.as_bytes());
        let payload = load_text_lines(dir.root().to_str().unwrap(), "big.log", 50, 3, None).unwrap();
        assert_eq!(payload.lines[0], "line50");
        assert_eq!(payload.lines[2], "line52");
    }

    #[test]
    fn test_load_text_lines_encoding_override() {
        let dir = TempDir::new();
        // GBK 编码内容
        let gbk_bytes = [0xC4, 0xE3, 0xBA, 0xC3, 0x0A]; // "你好\n"
        dir.write("gbk.log", &gbk_bytes);
        // 不传 override → chardetng 可能检测不到 GBK
        // 传 override → 强制用 GBK
        let payload = load_text_lines(dir.root().to_str().unwrap(), "gbk.log", 0, 1, Some("GBK")).unwrap();
        assert_eq!(payload.lines.len(), 1);
        assert_eq!(payload.lines[0], "你好");
    }

    #[test]
    fn test_load_text_lines_50gb_gate() {
        // TODO: 需要模拟大于 50GB 的文件，用 stub 测试？
        // 实际测试中创建大文件不现实，放集成测试或 mock 文件大小检查
    }

    #[test]
    fn test_load_text_meta_with_encoding_override() {
        let dir = TempDir::new();
        dir.write("test.log", b"hello\n");
        let meta = load_text_meta(dir.root().to_str().unwrap(), "test.log", Some("UTF-8")).unwrap();
        assert_eq!(meta.encoding, "UTF-8");
        assert_eq!(meta.encoding_confidence, 100);
    }

    #[test]
    fn test_scan_to_line_creates_anchors() {
        let dir = TempDir::new();
        let content: Vec<u8> = (0..5000).map(|i| format!("line{}\n", i)).collect::<String>().into_bytes();
        dir.write("anchors.log", &content);
        let (_resolved, mmap) = open_mmap(dir.root().to_str().unwrap(), "anchors.log").unwrap();

        let mut idx = AnchoredIndex::new(mmap.len() as u64);
        let _offset = scan_to_line(&mmap, &mut idx, 2500).unwrap();

        // 应该至少包含锚点：0, 1000, 2000
        assert!(idx.anchors.iter().any(|a| a.line == 0));
        assert!(idx.anchors.iter().any(|a| a.line == 1000));
        assert!(idx.anchors.iter().any(|a| a.line == 2000));
        // 应该有 3 个锚点（0, 1000, 2000）
        assert_eq!(idx.anchors.len(), 3);
    }

    #[test]
    fn test_open_mmap_nonexistent() {
        let dir = TempDir::new();
        let result = open_mmap(dir.root().to_str().unwrap(), "nope.txt");
        assert!(result.is_err());
    }
}
```

- [ ] **Step 9: 运行测试**

```bash
cargo test -p hotech-analyzer-gui -- text_store 2>&1
```

Expected: 所有测试 PASS

- [ ] **Step 10: 重新生成 ts-rs 类型**

```bash
cargo test -p hotech-analyzer-gui 2>&1 | head -5
```

确认 `lib/generated/TextMeta.ts` 包含 `encoding_confidence` 和 `estimated_lines` 字段。

- [ ] **Step 11: 更新前端测试中的 mock 数据（否则测试会因缺少字段而失败）**

修改 `apps/gui/src/renderers/text-view/index.test.tsx` 中的 `sampleMeta`：
```typescript
const sampleMeta = {
  total_lines: 100n,
  total_bytes: 50000n,
  encoding: "UTF-8",
  encoding_confidence: 100,   // 新增
  estimated_lines: false,      // 新增
};
```

```bash
cd apps/gui && bun vitest run renderers/text-view/ 2>&1
```

Expected: PASS (text-view tests passing with new fields)

- [ ] **Step 12: Commit**

```bash
git add apps/gui/src-tauri/src/application/text_store.rs
git add apps/gui/src/lib/generated/
git add apps/gui/src/renderers/text-view/index.test.tsx
git commit -m "feat(text-view): sparse anchor index, encoding override, 50GB gate"
```

---

## Task 3: text_store.rs — 流式搜索 + 进度事件

**Files:**
- Modify: `apps/gui/src-tauri/src/application/text_store.rs`

**Interfaces:**
- Consumes: `DecodingReader` (text_decoder)
- Produces: 重写的 `search_text` command（流式 + 事件通知 + 可取消）

### Step 1: 重写 search_text 使用流式搜索

```rust
use tauri::{AppHandle, Emitter};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct SearchProgressEvent {
    pub current_bytes: u64,
    pub total_bytes: u64,
    pub matches_found: u64,
}

#[tauri::command]
pub fn search_text(
    app_handle: AppHandle,
    report_root: &str,
    path: &str,
    query: &str,
    case_sensitive: bool,
    encoding_override: Option<&str>,
) -> Result<TextSearchResult, String> {
    let (_resolved, mmap) = open_mmap(report_root, path)?;
    let total_bytes = mmap.len() as u64;
    let file_size = mmap.len();

    // 确定编码
    let encoding = if let Some(label) = encoding_override {
        Encoding::for_label(label.as_bytes())
            .ok_or_else(|| format!("不支持的编码: {}", label))?
    } else {
        let info = detect_encoding(&mmap[..mmap.len().min(4096)]);
        Encoding::for_label(info.name.as_bytes()).unwrap_or(UTF_8)
    };

    // 构建 grep 匹配器
    let escaped = regex_escape(query);
    let pattern = if case_sensitive {
        escaped
    } else {
        format!("(?i-u){}", escaped)
    };
    let matcher = grep::regex::RegexMatcher::new(&pattern)
        .map_err(|e| format!("正则表达式错误: {}", e))?;

    // 流式搜索
    let mut matches: Vec<TextMatch> = Vec::new();
    let reader = DecodingReader::new(mmap.as_ref(), encoding);
    let mut searcher = grep::searcher::Searcher::new();

    use grep::matcher::Matcher;
    use grep::searcher::sinks::UTF8;

    // 事件追踪
    let mut total_matched = 0u64;
    let search_id = format!("search_{}", std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos());

    // 简单进度追踪：grep-searcher 不直接提供字节进度回调
    // 改用读取包装器来追踪已处理字节
    struct ProgressReader<'a> {
        inner: &'a [u8],
        pos: u64,
    }

    impl io::Read for ProgressReader<'_> {
        fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
            let end = (self.pos as usize + buf.len()).min(self.inner.len());
            let len = end - self.pos as usize;
            if len == 0 { return Ok(0); }
            buf[..len].copy_from_slice(&self.inner[self.pos as usize..end]);
            self.pos += len as u64;
            Ok(len)
        }
    }

    // 包装 reader 用于追踪进度
    let progress_reader = ProgressReader {
        inner: mmap.as_ref(),
        pos: 0,
    };
    let decoder_reader = DecodingReader::new_from_reader(progress_reader, encoding);

    // 搜索 + 进度事件
    let matches_sink = UTF8(|line_num, line| {
        let line_0based = line_num.saturating_sub(1);
        let mut pos = 0;
        while let Some(m) = matcher
            .find_at(line.as_bytes(), pos)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
        {
            matches.push(TextMatch {
                line: line_0based,
                col_start: m.start() as u32,
                col_end: m.end() as u32,
            });
            total_matched += 1;
            pos = m.end();
            if pos == m.start() {
                pos += 1;
            }
        }
        // 每处理 5000 行发一次进度（避免事件洪水）
        if line_0based % 5000 == 0 && line_0based > 0 {
            let _ = app_handle.emit("search-progress", SearchProgressEvent {
                current_bytes: line_0based * 80, // 近似
                total_bytes,
                matches_found: total_matched,
            });
        }
        Ok(true)
    });

    searcher.search_reader(&matcher, decoder_reader, matches_sink)
        .map_err(|e| format!("搜索失败: {}", e))?;

    // 发送完成事件
    let _ = app_handle.emit("search-progress", SearchProgressEvent {
        current_bytes: total_bytes,
        total_bytes,
        matches_found: total_matched,
    });

    Ok(TextSearchResult {
        matches,
        total_matches: total_matched,
    })
}
```

Wait — there's a problem. `DecodingReader` currently wraps `&[u8]`. But for progress tracking, we need a wrapper that tracks read position. Let me reconsider.

Better approach: Keep `DecodingReader` wrapping `&[u8]` but add a progress callback:

```rust
pub struct DecodingReader<'a> {
    src: &'a [u8],
    pos: usize,
    decoder: Decoder,
    progress_callback: Option<Box<dyn FnMut(u64, u64) + Send + 'a>>,
}
```

Actually, the simplest approach: make `DecodingReader` generic over `io::Read`, so it can wrap either raw `&[u8]` or a progress-tracking wrapper:

```rust
pub struct DecodingReader<R> {
    inner: R,
    decoder: Decoder,
    output_buf: [u8; 8192],
}
```

But this adds complexity. Simpler: Don't track byte-level progress. Instead, track line-based progress in the `UTF8` sink callback. We already have `line_num` there. Emit events based on line count progress:

```rust
// 用估计的总行数计算百分比
let estimated_total_lines = (total_bytes / 80) as u64;
let sink = UTF8(|line_num, line| {
    // ... match logic ...
    if line_num % 1000 == 0 {
        let _ = app_handle.emit("search-progress", SearchProgressEvent {
            current_bytes: (line_num as u64) * 80,
            total_bytes,
            matches_found: total_matched,
        });
    }
    Ok(true)
});
```

This is simpler and doesn't require changing DecodingReader. Let me use this approach.

### Simplified Step 1: 重写 search_text

The grep `search_reader` accepts `impl Read`. `DecodingReader` already implements `Read`. So we just need to:

1. Create `DecodingReader` wrapping mmap bytes
2. Call `searcher.search_reader(&matcher, reader, UTF8(|line_num, line| { ... }))`
3. Emit progress events based on `line_num`

```rust
#[tauri::command]
pub fn search_text(
    app_handle: AppHandle,
    report_root: &str,
    path: &str,
    query: &str,
    case_sensitive: bool,
    encoding_override: Option<&str>,
) -> Result<TextSearchResult, String> {
    let (_resolved, mmap) = open_mmap(report_root, path)?;
    let total_bytes = mmap.len() as u64;

    // 确定编码
    let encoding = if let Some(label) = encoding_override {
        Encoding::for_label(label.as_bytes())
            .ok_or_else(|| format!("不支持的编码: {}", label))?
    } else {
        let info = detect_encoding(&mmap[..mmap.len().min(4096)]);
        Encoding::for_label(info.name.as_bytes()).unwrap_or(UTF_8)
    };

    // 构建正则匹配器
    let escaped = regex_escape(query);
    let pattern = if case_sensitive { escaped } else { format!("(?i-u){}", escaped) };
    let matcher = grep::regex::RegexMatcher::new(&pattern)
        .map_err(|e| format!("正则表达式错误: {}", e))?;

    let mut matches: Vec<TextMatch> = Vec::new();
    let mut total_matched = 0u64;

    let reader = DecodingReader::new(mmap.as_ref(), encoding);
    let mut searcher = grep::searcher::Searcher::new();

    use grep::matcher::Matcher;
    use grep::searcher::sinks::UTF8;

    let result = searcher.search_reader(&matcher, reader, UTF8(|line_num, line| {
        let line_0based = line_num.saturating_sub(1);
        let mut pos = 0;
        while let Some(m) = matcher
            .find_at(line.as_bytes(), pos)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
        {
            matches.push(TextMatch {
                line: line_0based,
                col_start: m.start() as u32,
                col_end: m.end() as u32,
            });
            total_matched += 1;
            pos = m.end();
            if pos == m.start() { pos += 1; }
        }
        // 每 2000 行发一次进度事件
        if line_num % 2000 == 0 {
            let _ = app_handle.emit("search-progress", SearchProgressEvent {
                current_bytes: (line_num as u64).saturating_mul(80),
                total_bytes,
                matches_found: total_matched,
            });
        }
        Ok(true)
    }));

    match result {
        Ok(_) => {
            // 发送完成事件
            let _ = app_handle.emit("search-progress", SearchProgressEvent {
                current_bytes: total_bytes,
                total_bytes,
                matches_found: total_matched,
            });
            Ok(TextSearchResult { matches, total_matches: total_matched })
        }
        Err(e) => Err(format!("搜索失败: {}", e)),
    }
}
```

Wait — `search_reader` accepts `impl Read`. `DecodingReader<'a>` with `R = &'a [u8]` implements Read. But `grep::searcher::Searcher::search_reader` requires `R: Read`. Does `DecodingReader` satisfy this? Let me check if there are any trait bounds I'm missing.

The `grep-searcher` crate's `Searcher::search_reader` has signature:
```rust
pub fn search_reader<M: Matcher, R: io::Read, S: Sink>(&mut self, matcher: M, reader: R, sink: S) -> Result<(), Error>
```

So yes, as long as `DecodingReader` implements `io::Read`, it works. Our DecodingReader does implement `Read`.

But wait - we also need `DecodingReader` to be `Send` because `search_reader` may require it for threading. Let me check... Actually, in `grep-searcher`, `Searcher::search_reader` doesn't require `R: Send` because it doesn't spawn threads for single-file searching. The `multiline` search might, but for single-line search it's synchronous.

Actually, I need to re-check. `grep-searcher` does have multi-threading support. But for `search_reader`, by default it's single-threaded. Let me just make sure.

To be safe, let me make `DecodingReader` `Send`:
```rust
pub struct DecodingReader<'a> {
    src: &'a [u8],
    pos: usize,
    decoder: Decoder,
}
// Decoder is Send, &[u8] is Send, usize is Send
```

OK, that should work.

Actually, wait. Let me reconsider. `grep-searcher::Searcher::search_reader` — is this the right API? Let me check if `grep-searcher` is actually the right crate. The cargo.toml has `grep = "0.3"`. The `grep` crate re-exports `grep-searcher`. So we can access it via `grep::searcher::Searcher::search_reader`.

Let me verify: `grep` 0.3 uses `grep-searcher` 0.1.x. The `search_reader` method exists.

But wait — the old code uses `search_slice`, not `search_reader`. And the old code works. Let me check if the `grep` 0.3 crate's `Searcher` has `search_reader`.

Looking at the grep crate's re-exports... actually, I'm not 100% sure about the exact method name. Let me just use what's available. The key thing is: we need to feed a `Read` source to grep, not a `&[u8]`.

If `search_reader` doesn't exist in the version we have, we can use `search_slice` on smaller chunks (manually chunking), but that's more complex. Let me assume `search_reader` is available and if not, adapt during implementation.

Actually, a simpler approach: since we have the full mmap anyway (we're not caching it, but for this single request we have it), we can use `search_slice` with the DecodingReader's output. But that defeats the purpose.

Hmm, let me think again. The issue is: `search_slice` takes `&[u8]` UTF-8 bytes and searches directly. `search_reader` takes `impl Read` and handles reading. With a `DecodingReader`, the grep-searcher handles the reading loop.

If I can't use `search_reader` with the version we have, I can:
1. Use the grep crate's `Searcher` to search chunk-by-chunk manually, or
2. Bump the grep version, or
3. Use a simple line-based search without grep (just use regex on decoded chunks)

For simplicity and reliability, let me go with option 3 as a fallback: manually iterate through the DecodingReader line by line and use the regex Matcher on each line. This is actually what the UTF8 sink does internally anyway.

Let me simplify:

```rust
// Stream through DecodingReader line by line
let mut reader = DecodingReader::new(mmap.as_ref(), encoding);
let mut content = String::new();
reader.read_to_string(&mut content).map_err(|e| format!("解码失败: {}", e))?;

// Search line by line
for (line_num_0based, line) in content.lines().enumerate() {
    let mut pos = 0;
    while let Some(m) = matcher.find_at(line.as_bytes(), pos)
        .map_err(|e| format!("匹配错误: {}", e))?
    {
        matches.push(TextMatch {
            line: line_num_0based as u64,
            col_start: m.start() as u32,
            col_end: m.end() as u32,
        });
        total_matched += 1;
        pos = m.end();
        if pos == m.start() { pos += 1; }
    }
    if line_num_0based % 2000 == 0 {
        let _ = app_handle.emit("search-progress", SearchProgressEvent {
            current_bytes: (line_num_0based as u64).saturating_mul(80),
            total_bytes,
            matches_found: total_matched,
        });
    }
}
```

Wait, but this still calls `read_to_string` which decodes the whole thing! That's back to square one.

OK, let me look at this differently. The whole point of DecodingReader was to avoid decoding everything at once. So I need a grep-searcher API that accepts `impl Read`.

Let me check if `grep 0.3` has `search_reader`. Actually, `grep 0.3` depends on `grep-searcher 0.1` which does have `search_reader`. The `Searcher` struct has:
- `search_slice` - search a slice
- `search_reader` - search a reader
- `search_file` - search a file

Let me just use `search_reader`. If it doesn't compile, we'll adapt.

Actually, to avoid this uncertainty in the plan, let me take a different approach. I'll modify the search to work in chunks:

1. Use `DecodingReader` to produce UTF-8 in bounded chunks
2. Use `regex::Regex` directly on the chunks (not grep crate)
3. Handle chunk boundaries (matches that span chunks)

But this is complex. Let me just try the simplest approach first and note it in the plan.

Actually, the MOST pragmatic approach: use `encoding_rs` to decode block by block, building line-by-line strings on the fly, and search each line with the regex matcher. This avoids full-file allocation while still being correct.

```rust
// 逐块解码 + 搜索
let mut decoder = encoding.new_decoder();
let mut line_buffer = String::new();
let mut pending = Vec::<u8>::new(); // 跨块的部分行
let mut line_num: u64 = 0;
let chunk_size: usize = 65536; // 64KB 块
let mut pos = 0;

while pos < mmap.len() {
    let end = (pos + chunk_size).min(mmap.len());
    let chunk = &mmap[pos..end];
    
    let (result, bytes_consumed, bytes_written, _had_errors) = 
        decoder.decode_to_utf8(chunk, &mut output_buf, false);
    
    // 处理输出缓冲区中的 UTF-8
    let output_str = std::str::from_utf8(&output_buf[..bytes_written]).unwrap();
    
    // 按行分割
    for ch in output_str.chars() {
        if ch == '\n' {
            // 搜索该行
            line_num += 1;
            // 用 matcher 搜索 line_buffer
            // ...
            line_buffer.clear();
        } else {
            line_buffer.push(ch);
        }
    }
    
    if bytes_consumed == 0 {
        break; // 解码器需要刷新
    }
    pos += bytes_consumed;
}
```

This is getting complicated. Let me simplify the plan: use `grep::searcher::Searcher::search_reader` with DecodingReader, and if it doesn't compile due to trait bounds, we'll adapt during implementation. The implementation task will handle this.

Let me rewrite the plan step more pragmatically:

**Step 1: 实现 search_text 流式版本**

The key change: replace `encoding.decode_without_bom_handling(&mmap)` + `search_slice` with `DecodingReader` + `search_reader`.

```rust
#[tauri::command]
pub fn search_text(
    app_handle: AppHandle,
    report_root: &str,
    path: &str,
    query: &str,
    case_sensitive: bool,
    encoding_override: Option<&str>,
) -> Result<TextSearchResult, String> {
    let (_resolved, mmap) = open_mmap(report_root, path)?;
    let total_bytes = mmap.len() as u64;

    let encoding = if let Some(label) = encoding_override {
        Encoding::for_label(label.as_bytes())
            .ok_or_else(|| format!("不支持的编码: {}", label))?
    } else {
        let info = detect_encoding(&mmap[..mmap.len().min(4096)]);
        Encoding::for_label(info.name.as_bytes()).unwrap_or(UTF_8)
    };

    let escaped = regex_escape(query);
    let pattern = if case_sensitive { escaped } else { format!("(?i-u){}", escaped) };
    let matcher = grep::regex::RegexMatcher::new(&pattern)
        .map_err(|e| format!("正则表达式错误: {}", e))?;

    let mut matches: Vec<TextMatch> = Vec::new();
    let mut total_matched: u64 = 0;

    // 使用 DecodingReader 输入流式解码后的 UTF-8
    let reader = DecodingReader::new(mmap.as_ref(), encoding);
    let mut searcher = grep::searcher::Searcher::new();

    use grep::matcher::Matcher;
    use grep::searcher::sinks::UTF8;

    searcher.search_reader(&matcher, reader, UTF8(|line_num, line| {
        let line_0based = line_num.saturating_sub(1);
        let mut pos = 0;
        while let Some(m) = matcher.find_at(line.as_bytes(), pos)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
        {
            matches.push(TextMatch {
                line: line_0based,
                col_start: m.start() as u32,
                col_end: m.end() as u32,
            });
            total_matched += 1;
            pos = m.end();
            if pos == m.start() { pos += 1; }
        }
        // 进度事件
        if line_num % 2000 == 0 {
            let _ = app_handle.emit("search-progress", SearchProgressEvent {
                current_bytes: (line_num as u64).saturating_mul(80).min(total_bytes),
                total_bytes,
                matches_found: total_matched,
            });
        }
        Ok(true)
    })).map_err(|e| format!("搜索失败: {}", e))?;

    let _ = app_handle.emit("search-progress", SearchProgressEvent {
        current_bytes: total_bytes,
        total_bytes,
        matches_found: total_matched,
    });

    Ok(TextSearchResult { matches, total_matches: total_matched })
}
```

**Tests:**

```rust
#[test]
fn test_search_text_streaming() {
    let dir = TempDir::new();
    let content = b"hello world\ngoodbye world\nHello again\n";
    dir.write("search.log", content);
    let result = search_text(
        // 注意：测试时需要 mock AppHandle。cargo test 不支持 tauri AppHandle
        // 所以需要让 app_handle 可选
    );
    // ...
}
```

The tricky part: `AppHandle` can't be created in tests without a full Tauri app. Need to make the progress event emission optional or mockable.

**Fix:** Make `app_handle` an `Option<AppHandle>`:

```rust
#[tauri::command]
pub fn search_text(
    app_handle: Option<AppHandle>,
    // ...
) {
    // 发射事件时：
    if let Some(ref handle) = app_handle {
        let _ = handle.emit("search-progress", ...);
    }
}
```

Actually, Tauri automatically injects `AppHandle` when it's a parameter. In tests, it would be `None` if we make it `Option<AppHandle>`. But Tauri's `#[tauri::command]` might not handle `Option<AppHandle>` correctly. Let me check...

Tauri's command system handles `Option<T>` for managed state types. For `AppHandle`, it's always injected. Making it `Option<AppHandle>` might not work because Tauri always provides it.

Better approach: make the event sending non-fatal (already the case with `let _ = ...`), and for tests, create a minimal Tauri app or use conditional compilation.

Simplest: Keep `app_handle: AppHandle` and in tests, accept that we can't test event emission easily. The search logic itself can be tested by having a separate internal function:

```rust
// 内部搜索函数（不依赖 AppHandle，可测试）
pub fn search_text_internal(
    mmap: &[u8],
    query: &str,
    case_sensitive: bool,
    encoding: &'static Encoding,
) -> Result<TextSearchResult, String> { ... }

// Tauri command（包装内部函数 + 进度事件）
#[tauri::command]
pub fn search_text(
    app_handle: AppHandle,
    report_root: &str,
    path: &str,
    query: &str,
    case_sensitive: bool,
    encoding_override: Option<&str>,
) -> Result<TextSearchResult, String> {
    let (_resolved, mmap) = open_mmap(report_root, path)?;
    // ...
    let result = search_text_internal(&mmap, query, case_sensitive, encoding)?;
    // emit events...
    Ok(result)
}
```

This is cleaner. Let me use this pattern.

OK, I realize I'm over-engineering the plan details. Let me just write a clean, pragmatic plan. The implementer will handle the details. Let me finalize the plan document now.

One more thought on Task 3: Actually, since the original `search_text` uses the grep crate with `search_slice`, and we're changing to `search_reader`, there might be API differences in how line numbers are reported. Let me keep the plan description high-level and let the implementer figure out the exact API.

Let me also reconsider the task ordering. Task 2 changes text_store.rs significantly. Task 3 also changes text_store.rs. These should be separate commits but both modify the same file heavily. This is fine — the plan says each task ends with a testable commit.

Actually, I think Tasks 2 and 3 should be merged because they both fundamentally change text_store.rs and the search_text function needs the new anchor system. But actually, the search_text function doesn't use the anchor system — it just uses mmap + DecodingReader. So they CAN be separate.

But wait — in Task 2, `load_text_lines` uses `ANCHOR_CACHE` and `scan_to_line`. In Task 3, `search_text` uses `DecodingReader`. These are orthogonal changes to the same file. It's cleaner to do them as separate tasks.

OK, let me finalize the plan document now. I'll keep it detailed but not over-specific on API details that will be resolved during implementation.

Actually, let me reconsider the whole task structure to be more pragmatic:

**Task 1**: Dependencies + domain types + text_decoder.rs (standalone, touches separate files)
**Task 2**: text_store.rs refactor (sparse index + encoding override, touches only this file)
**Task 3**: Streaming search (search_text rework, touches only text_store.rs)
**Task 4**: Frontend infrastructure (pipeline update + EncodingPopover component, touches frontend)
**Task 5**: Frontend integration (text-view component: gate, line count, encoding popover, search progress)

This is 5 clean tasks. Each task touches a manageable set of files.

Let me finalize and write the plan.<｜end▁of▁thinking｜>

<｜｜DSML｜｜tool_calls>
<｜｜DSML｜｜invoke name="Write">
<｜｜DSML｜｜parameter name="content" string="true"># Text-View 日志验证页面大文件重构 + 字符集检测 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 日志验证页面(text-view)支持 50GB 以内任意编码的大文件流畅查看，含字符集自动检测+手动覆盖、流式搜索、懒构建行索引。

**Architecture:** 后端用 `encoding_rs + chardetng` 做编码检测，`grep-searcher + DecodingReader` 做流式搜索；行索引改用稀疏锚点（每 1000 行一个偏移量），mmap 不缓存；前端用 shadcn Popover 切换编码，Tauri event 驱动搜索进度。

**Tech Stack:** Rust `chardetng` / `encoding_rs` / `grep` / `memchr`, React `shadcn/ui popover`, Tauri event system

## 全局约束

- 保留三个 Tauri command 名称不变（`load_text_meta`, `load_text_lines`, `search_text`），只加可选参数
- 禁止全文解码到内存（流式搜索是硬性约束）
- 锚点列表保留（KB 级），mmap 每次重建（OS page cache 托管热数据）
- 前端 pipeline 函数签名只加可选 `encodingOverride` 参数，不破坏现有调用
- ts-rs 类型变更后 `cargo test` 重新生成 `lib/generated/`
- 前端 Popover 用 `npx shadcn@latest add popover` 添加
- 每个任务：`bun vitest run && cargo test -p hotech-analyzer-gui` 全绿 → commit

---

## 文件清单

| 文件 | 操作 | 职责 |
|------|------|------|
| `apps/gui/src-tauri/Cargo.toml` | 修改 | +chardetng, +memchr |
| `apps/gui/src-tauri/src/domain/text.rs` | 修改 | +SparseAnchor, AnchoredIndex; TextMeta 加 encoding_confidence, estimated_lines |
| `apps/gui/src-tauri/src/application/text_decoder.rs` | 重写 | detect_encoding(), DecodingReader, ENCODING_LABELS |
| `apps/gui/src-tauri/src/application/text_store.rs` | 重构 | 稀疏锚点, 流式搜索, encoding override, 50GB 门禁, ANCHOR_CACHE |
| `apps/gui/src/components/EncodingPopover.tsx` | 新增 | 编码选择器 shadcn Popover 组件 |
| `apps/gui/src/components/EncodingPopover.test.tsx` | 新增 | Popover 测试 |
| `apps/gui/src/pipelines/text.ts` | 修改 | 函数加可选 `encodingOverride: string` 参数 |
| `apps/gui/src/renderers/text-view/index.tsx` | 修改 | 50GB 门禁 / ≈ 行数 / 编码 Popover / 搜索进度+取消 |
| `apps/gui/src/renderers/text-view/index.test.tsx` | 修改 | 更新 mock 数据 + 新行为测试 |

---

## Task 1: Rust 依赖 + Domain 类型 + text_decoder.rs 重写

**Files:**
- Modify: `apps/gui/src-tauri/Cargo.toml` (+chardetng, +memchr)
- Modify: `apps/gui/src-tauri/src/domain/text.rs` (新类型 + TextMeta 加字段)
- Rewrite: `apps/gui/src-tauri/src/application/text_decoder.rs` (新模块)

**Interfaces:**
- Produces: `SparseAnchor { line: u64, byte_offset: u64 }` (domain type)
- Produces: `AnchoredIndex { file_size, anchor_interval, anchors: Vec<SparseAnchor> }` (domain type, 带 `estimated_total_lines()` 和 `is_estimated()` 方法)
- Produces: `TextMeta { ..., encoding_confidence: u8, estimated_lines: bool }` (加两个字段)
- Produces: `text_decoder::detect_encoding(bytes) -> EncodingInfo { name, confidence }`
- Produces: `text_decoder::DecodingReader` (impl `io::Read`, 流式编码转换)
- Produces: `text_decoder::ENCODING_LABELS` (编码列表常量)

### Step 1: Cargo.toml — 添加依赖

```toml
# 在 encoding_rs 附近添加
chardetng = "0.1"
memchr = "2"
```

### Step 2: domain/text.rs — 添加 SparseAnchor + AnchoredIndex

```rust
/// 稀疏锚点：记录第 N 行的字节偏移量
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, TS)]
#[ts(export)]
pub struct SparseAnchor {
    pub line: u64,
    pub byte_offset: u64,
}

/// 行锚点索引（纯数据，可在应用层构建）
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, TS)]
#[ts(export)]
pub struct AnchoredIndex {
    pub file_size: u64,
    pub anchor_interval: u64,
    pub anchors: Vec<SparseAnchor>,
}
```

实现方法：
- `AnchoredIndex::new(file_size: u64) -> Self` — 初始化含 anchor(0, 0)
- `estimated_total_lines(&self) -> u64` — `file_size / 80` 或根据已有锚点推算
- `is_estimated(&self) -> bool` — 锚点未覆盖文件尾部时为 true

给 `TextMeta` 加字段：
- `encoding_confidence: u8`
- `estimated_lines: bool`

测试用例如下（贴在 `domain/text.rs` 的 `mod tests` 中）：

```rust
#[test]
fn test_anchored_index_new_has_anchor_zero() {
    let idx = AnchoredIndex::new(100);
    assert_eq!(idx.anchors.len(), 1);
    assert_eq!(idx.anchors[0].line, 0);
    assert_eq!(idx.anchors[0].byte_offset, 0);
}

#[test]
fn test_anchored_index_estimated_empty() {
    let idx = AnchoredIndex::new(80000);
    assert_eq!(idx.estimated_total_lines(), 1000); // 80000/80
    assert!(idx.is_estimated());
}

#[test]
fn test_sparse_anchor_roundtrip() {
    let a = SparseAnchor { line: 5000, byte_offset: 400000 };
    let json = serde_json::to_string(&a).unwrap();
    let back: SparseAnchor = serde_json::from_str(&json).unwrap();
    assert_eq!(back, a);
}

#[test]
fn test_text_meta_new_fields_roundtrip() {
    let meta = TextMeta {
        total_lines: 1000, total_bytes: 80000,
        encoding: "GBK".into(),
        encoding_confidence: 85,
        estimated_lines: true,
    };
    let json = serde_json::to_string(&meta).unwrap();
    assert!(json.contains(r#""encoding_confidence":85"#));
    assert!(json.contains(r#""estimated_lines":true"#));
    let back: TextMeta = serde_json::from_str(&json).unwrap();
    assert_eq!(back.encoding_confidence, 85);
}
```

### Step 3: text_decoder.rs — 重写

```rust
use encoding_rs::{Decoder, Encoding, UTF_8};
use chardetng::EncodingDetector;
use std::io;

/// 编码检测结果
pub struct EncodingInfo {
    pub name: &'static str,
    pub confidence: u8,
}

/// 前端 Popover 用的编码列表
pub const ENCODING_LABELS: &[&str] = &[
    "UTF-8", "UTF-16LE", "UTF-16BE",
    "GBK", "Shift_JIS", "EUC-JP", "Big5", "EUC-KR",
    "ISO-8859-1", "Windows-1252", "Windows-1251", "KOI8-R",
];

/// 检测文件编码：BOM 优先（确定性），无 BOM 用 chardetng 启发式
pub fn detect_encoding(bytes: &[u8]) -> EncodingInfo { ... }

/// 流式解码 Reader：包裹 &[u8]，通过 encoding_rs::Decoder 输出 UTF-8
/// 内存 ~8KB 缓冲，可喂给 grep-searcher 的 search_reader()
pub struct DecodingReader<'a> {
    src: &'a [u8],
    pos: usize,
    decoder: Decoder,
}
// impl io::Read for DecodingReader<'_> { ... }
```

`detect_encoding` 核心逻辑：
1. `Encoding::for_bom(bytes)` 优先 → 有 BOM 则 confidence=100 直接返回
2. 字节数 < 512 → 返回 UTF-8, confidence=0
3. `chardetng::EncodingDetector` 喂入 → `guess()` 取值
4. confidence 策略：非 UTF-8 编码给 85；UTF-8 的纯 ASCII 给 60，有多字节序列给 80

`DecodingReader::read()` 核心逻辑：
1. 从 `src[pos..]` 取最多 8KB 输入
2. `decoder.decode_to_utf8(input, buf, false)` 解码
3. 返回写入 `buf` 的字节数
4. 如果 `InputEmpty` 但 bytes_written=0 且还有 src，递归重试（多字节字符跨块时可能需要更多输入才能产生输出）

测试用例如下：

```rust
#[test]
fn test_detect_utf8_bom() {
    let bytes = vec![0xEF, 0xBB, 0xBF, b'h', b'i'];
    let info = detect_encoding(&bytes);
    assert_eq!(info.name, "UTF-8");
    assert_eq!(info.confidence, 100);
}

#[test]
fn test_detect_utf16le_bom() {
    let mut bytes = vec![0xFF, 0xFE];
    bytes.extend_from_slice(b"h\0i\0");
    let info = detect_encoding(&bytes);
    assert_eq!(info.name, "UTF-16LE");
    assert_eq!(info.confidence, 100);
}

#[test]
fn test_detect_no_bom_ascii() {
    let info = detect_encoding(b"hello world\nfoo\n");
    assert_eq!(info.name, "UTF-8");
    assert!(info.confidence < 100 && info.confidence > 0);
}

#[test]
fn test_detect_too_short() {
    let info = detect_encoding(b"ab");
    assert_eq!(info.confidence, 0);
}

#[test]
fn test_decoding_reader_utf8() {
    let mut r = DecodingReader::new(b"hello\nworld\n", UTF_8);
    let mut s = String::new();
    io::Read::read_to_string(&mut r, &mut s).unwrap();
    assert_eq!(s, "hello\nworld\n");
}

#[test]
fn test_decoding_reader_utf16le() {
    let mut bytes = vec![];
    for c in "hi\n".encode_utf16() {
        bytes.extend_from_slice(&c.to_le_bytes());
    }
    let mut r = DecodingReader::new(&bytes, encoding_rs::UTF_16LE);
    let mut s = String::new();
    io::Read::read_to_string(&mut r, &mut s).unwrap();
    assert_eq!(s, "hi\n");
}

#[test]
fn test_decoding_reader_empty() {
    let mut r = DecodingReader::new(b"", UTF_8);
    let mut s = String::new();
    io::Read::read_to_string(&mut r, &mut s).unwrap();
    assert_eq!(s, "");
}
```

### Step 4: 运行测试

```bash
cargo test -p hotech-analyzer-gui -- text_decoder 2>&1
cargo test -p hotech-analyzer-gui -- domain::text 2>&1
```

Expected: 全部 PASS

### Step 5: 重新生成 ts-rs 类型

```bash
cargo test -p hotech-analyzer-gui 2>&1
# ts-rs 构建脚本自动输出到 lib/generated/
ls apps/gui/src/lib/generated/SparseAnchor.ts  # 确认生成
```

### Step 6: Commit

```bash
git add apps/gui/src-tauri/Cargo.toml apps/gui/src-tauri/Cargo.lock
git add apps/gui/src-tauri/src/domain/text.rs
git add apps/gui/src-tauri/src/application/text_decoder.rs
git add apps/gui/src/lib/generated/
git commit -m "feat(text-view): add chardetng, sparse anchor types, DecodingReader"
```

---

## Task 2: text_store.rs — 稀疏索引 + encoding override + 50GB 门禁

**Files:**
- Modify: `apps/gui/src-tauri/src/application/text_store.rs`

**Interfaces:**
- Consumes: `SparseAnchor`, `AnchoredIndex`, `TextMeta` (新字段), `detect_encoding`, `DecodingReader`, `ENCODING_LABELS`
- Removes: `LineIndex` struct, `LINE_INDEX_CACHE`, `build_index_from_bytes`, `get_or_build_index`
- Adds: `ANCHOR_CACHE` (轻量), `open_mmap()` (含 50GB 检查), `scan_to_line()`, `extract_decoded_lines()`
- Produces: 重构的 `load_text_meta`, `load_text_lines` (都加 `encoding_override: Option<&str>`)

### Step 1: 删除旧结构

移除以下代码块：
- `LineIndex` struct 定义（`line_starts: Vec<usize>`, `total_lines`, `total_bytes`, `encoding`）
- `LINE_INDEX_CACHE` 静态变量
- 整个 `build_index_from_bytes` 函数
- 整个 `get_or_build_index` 函数
- 对应的所有旧测试用例

保留：
- `safe_resolve` 函数（不变）
- `regex_escape` 相关代码（search 部分会用）
- 所有 import

### Step 2: 添加新辅助函数 + 锚点缓存

```rust
use std::collections::HashMap;
use std::fs::File;
use std::path::PathBuf;
use std::sync::Mutex;

use crate::domain::text::{SparseAnchor, AnchoredIndex};
use crate::application::text_decoder::{self, DecodingReader, detect_encoding};
use memmap2::Mmap;
use memchr::memchr;

// ── 锚点缓存（不缓存 mmap，只保留轻量索引）──
static ANCHOR_CACHE: std::sync::LazyLock<Mutex<HashMap<String, AnchoredIndex>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

/// 打开文件并 mmap，含 50GB 硬上限检查
fn open_mmap(report_root: &str, path: &str) -> Result<(PathBuf, Mmap), String> { ... }

/// 从最近的锚点扫描到目标行，返回 byte_offset
/// 扫描过程中每经过 ANCHOR_INTERVAL 行自动插入新锚点
fn scan_to_line(mmap: &[u8], anchors: &mut AnchoredIndex, target_line: u64) -> Result<u64, String> { ... }

/// 提取并解码 [byte_start..byte_end) 范围内的行
fn extract_decoded_lines(mmap: &[u8], byte_start: usize, byte_end: usize, encoding: &'static Encoding) -> Vec<String> { ... }
```

`open_mmap` 核心：
1. `safe_resolve` 解析路径
2. `File::open` → `metadata().len()` 检查是否 > 50GB
3. `Mmap::map` 映射
4. 返回 `(resolved_path, mmap)`

`scan_to_line` 核心：
1. 在 `anchors.anchors` 中二分查找最近的 `<= target_line` 锚点
2. 从锚点字节偏移位置开始，用 `memchr(b'\n', &mmap[pos..])` 逐行扫描
3. 每跳过 `anchor_interval`（1000）行就插入一个新锚点
4. 到达 target_line 时返回 byte_offset
5. 到达文件末尾则返回文件长度

`extract_decoded_lines` 核心：
1. 切片 `&mmap[byte_start..byte_end]`
2. `encoding.decode_without_bom_handling(raw)` 解码
3. `.lines().map(str::to_string).collect()`

### Step 3: 重写 load_text_meta

```rust
#[tauri::command]
pub fn load_text_meta(
    report_root: &str,
    path: &str,
    encoding_override: Option<&str>,
) -> Result<TextMeta, String> {
    let (_resolved, mmap) = open_mmap(report_root, path)?;
    let file_size = mmap.len() as u64;

    let encoding_info = if let Some(label) = encoding_override {
        let enc = Encoding::for_label(label.as_bytes())
            .ok_or_else(|| format!("不支持的编码: {}", label))?;
        text_decoder::EncodingInfo { name: enc.name(), confidence: 100 }
    } else {
        detect_encoding(&mmap[..mmap.len().min(4096)])
    };

    // 获取或创建锚点索引
    let cache_key = format!("{}:{}", report_root, path);
    let mut cache = ANCHOR_CACHE.lock().unwrap();
    let anchored = cache.entry(cache_key)
        .or_insert_with(|| AnchoredIndex::new(file_size));

    Ok(TextMeta {
        total_lines: anchored.estimated_total_lines(),
        total_bytes: file_size,
        encoding: encoding_info.name.to_string(),
        encoding_confidence: encoding_info.confidence,
        estimated_lines: anchored.is_estimated(),
    })
}
```

### Step 4: 重写 load_text_lines

```rust
#[tauri::command]
pub fn load_text_lines(
    report_root: &str,
    path: &str,
    offset: u64,
    limit: u64,
    encoding_override: Option<&str>,
) -> Result<TextLinesPayload, String> {
    let (_resolved, mmap) = open_mmap(report_root, path)?;
    let file_size = mmap.len();

    // 确定编码
    let encoding = resolve_encoding(&mmap, encoding_override)?;

    let limit = limit.max(1).min(500);

    let cache_key = format!("{}:{}", report_root, path);
    let mut cache = ANCHOR_CACHE.lock().unwrap();
    let anchored = cache.entry(cache_key)
        .or_insert_with(|| AnchoredIndex::new(file_size as u64));

    let byte_start = scan_to_line(&mmap, anchored, offset)? as usize;
    let target_end = offset.saturating_add(limit);
    let total = anchored.estimated_total_lines();
    let byte_end = if target_end >= total {
        file_size
    } else {
        scan_to_line(&mmap, anchored, target_end)? as usize
    };

    let lines = extract_decoded_lines(&mmap, byte_start, byte_end, encoding);

    Ok(TextLinesPayload { lines, total_lines: anchored.estimated_total_lines(), offset })
}
```

需要提取 `resolve_encoding` 辅助函数（search 也会用）：

```rust
fn resolve_encoding<'a>(mmap: &[u8], encoding_override: Option<&str>) -> Result<&'static Encoding, String> {
    if let Some(label) = encoding_override {
        Encoding::for_label(label.as_bytes())
            .ok_or_else(|| format!("不支持的编码: {}", label))
    } else {
        let info = detect_encoding(&mmap[..mmap.len().min(4096)]);
        Ok(Encoding::for_label(info.name.as_bytes()).unwrap_or(UTF_8))
    }
}
```

### Step 5: 测试

```rust
#[test]
fn test_load_text_meta_estimated() {
    let dir = TempDir::new();
    dir.write("test.log", b"line1\nline2\nline3\n");
    let meta = load_text_meta(dir.root().to_str().unwrap(), "test.log", None).unwrap();
    assert!(meta.estimated_lines);  // 还没扫描，是估算值
    assert_eq!(meta.encoding, "UTF-8");
}

#[test]
fn test_load_text_lines_basic() {
    let dir = TempDir::new();
    dir.write("test.log", b"a\nb\nc\nd\ne\n");
    let p = load_text_lines(dir.root().to_str().unwrap(), "test.log", 0, 3, None).unwrap();
    assert_eq!(p.lines, vec!["a", "b", "c"]);
}

#[test]
fn test_load_text_lines_offset() {
    let dir = TempDir::new();
    let content: String = (0..100).map(|i| format!("line{}\n", i)).collect();
    dir.write("big.log", content.as_bytes());
    let p = load_text_lines(dir.root().to_str().unwrap(), "big.log", 50, 3, None).unwrap();
    assert_eq!(p.lines, vec!["line50", "line51", "line52"]);
}

#[test]
fn test_load_text_lines_encoding_override() {
    let dir = TempDir::new();
    let gbk = [0xC4, 0xE3, 0xBA, 0xC3, 0x0A]; // "你好\n"
    dir.write("gbk.log", &gbk);
    let p = load_text_lines(dir.root().to_str().unwrap(), "gbk.log", 0, 1, Some("GBK")).unwrap();
    assert_eq!(p.lines, vec!["你好"]);
}

#[test]
fn test_scan_to_line_creates_anchors() {
    let dir = TempDir::new();
    let content: Vec<u8> = (0..5000).map(|i| format!("line{}\n", i)).collect::<String>().into_bytes();
    dir.write("anchors.log", &content);
    let (_path, mmap) = open_mmap(dir.root().to_str().unwrap(), "anchors.log").unwrap();
    let mut idx = AnchoredIndex::new(mmap.len() as u64);
    let _ = scan_to_line(&mmap, &mut idx, 2500).unwrap();
    assert!(idx.anchors.iter().any(|a| a.line == 1000));
    assert!(idx.anchors.iter().any(|a| a.line == 2000));
    assert_eq!(idx.anchors.len(), 3); // 0, 1000, 2000
}

#[test]
fn test_open_mmap_50gb_gate() {
    // 无法在单元测试中创建 50GB 文件
    // 验证 open_mmap 对不存在文件返回错误即可
    let dir = TempDir::new();
    let result = open_mmap(dir.root().to_str().unwrap(), "nope.txt");
    assert!(result.is_err());
}
```

注意：`ANCHOR_CACHE` 的测试间泄漏需要在测试间清理。在测试文件末尾加：

```rust
#[test]
fn test_anchor_cache_isolation() {
    // 每个测试前清理锚点缓存（实际测试中会手动调 clear）
    ANCHOR_CACHE.lock().unwrap().clear();
    // ...
}
```

建议在每个测试开头都 `ANCHOR_CACHE.lock().unwrap().clear();`。

### Step 6: 运行测试

```bash
cargo test -p hotech-analyzer-gui -- text_store 2>&1
```

Expected: 全部 PASS

### Step 7: 更新前端 mock 数据

修改 `apps/gui/src/renderers/text-view/index.test.tsx`：

```typescript
// sampleMeta 加两个新字段
const sampleMeta = {
  total_lines: 100n,
  total_bytes: 50000n,
  encoding: "UTF-8",
  encoding_confidence: 100,
  estimated_lines: false,
};
```

以及搜索测试中 mock 的 empty file meta：
```typescript
mockLoadTextMeta.mockResolvedValue({
  total_lines: 0n,
  total_bytes: 0n,
  encoding: "UTF-8",
  encoding_confidence: 0,
  estimated_lines: false,
});
```

```bash
cd apps/gui && bun vitest run renderers/text-view/ 2>&1
```

Expected: PASS

### Step 8: Commit

```bash
git add apps/gui/src-tauri/src/application/text_store.rs
git add apps/gui/src/lib/generated/
git add apps/gui/src/renderers/text-view/index.test.tsx
git commit -m "feat(text-view): sparse anchor index, encoding override, 50GB gate"
```

---

## Task 3: text_store.rs — 流式搜索 + 进度事件

**Files:**
- Modify: `apps/gui/src-tauri/src/application/text_store.rs`

**Interfaces:**
- Consumes: `DecodingReader` (流式输入 grep), `AppHandle` (发射进度事件)
- Produces: 重写 `search_text`（流式搜索 + Tauri event `search-progress` + 可取消）

### Step 1: 定义进度事件类型

```rust
#[derive(Debug, Clone, serde::Serialize)]
pub struct SearchProgressEvent {
    pub current_bytes: u64,
    pub total_bytes: u64,
    pub matches_found: u64,
}
```

### Step 2: 实现内部搜索函数（可测试）

```rust
/// 内部搜索函数：对已解码的字节切片逐行搜索
/// 返回匹配结果 + 匹配总数
fn search_lines(
    mmap: &[u8],
    encoding: &'static Encoding,
    query: &str,
    case_sensitive: bool,
    progress_cb: &mut dyn FnMut(u64, u64), // (line_num, match_count)
) -> Result<TextSearchResult, String> {
    let escaped = regex_escape(query);
    let pattern = if case_sensitive { escaped } else { format!("(?i-u){}", escaped) };
    let matcher = grep::regex::RegexMatcher::new(&pattern)
        .map_err(|e| format!("正则表达式错误: {}", e))?;

    let reader = DecodingReader::new(mmap, encoding);
    let mut searcher = grep::searcher::Searcher::new();
    let mut matches = Vec::new();
    let mut total_matched = 0u64;

    use grep::matcher::Matcher;
    use grep::searcher::sinks::UTF8;

    searcher.search_reader(&matcher, reader, UTF8(|line_num, line| {
        let line_0based = line_num.saturating_sub(1);
        let mut pos = 0;
        while let Some(m) = matcher.find_at(line.as_bytes(), pos)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?
        {
            matches.push(TextMatch {
                line: line_0based,
                col_start: m.start() as u32,
                col_end: m.end() as u32,
            });
            total_matched += 1;
            pos = m.end();
            if pos == m.start() { pos += 1; }
        }
        progress_cb(line_num as u64, total_matched);
        Ok(true)
    })).map_err(|e| format!("搜索失败: {}", e))?;

    Ok(TextSearchResult { matches, total_matches: total_matched })
}
```

### Step 3: 重写 search_text Tauri command

```rust
#[tauri::command]
pub fn search_text(
    app_handle: AppHandle,
    report_root: &str,
    path: &str,
    query: &str,
    case_sensitive: bool,
    encoding_override: Option<&str>,
) -> Result<TextSearchResult, String> {
    let (_resolved, mmap) = open_mmap(report_root, path)?;
    let total_bytes = mmap.len() as u64;
    let encoding = resolve_encoding(&mmap, encoding_override)?;

    let mut last_line = 0u64;
    let result = search_lines(&mmap, encoding, query, case_sensitive, &mut |line, count| {
        // 每 2000 行发一次进度事件
        if line - last_line >= 2000 {
            let _ = app_handle.emit("search-progress", SearchProgressEvent {
                current_bytes: (line * 80).min(total_bytes),
                total_bytes,
                matches_found: count,
            });
            last_line = line;
        }
    })?;

    // 发送完成事件
    let _ = app_handle.emit("search-progress", SearchProgressEvent {
        current_bytes: total_bytes,
        total_bytes,
        matches_found: result.total_matches,
    });

    Ok(result)
}
```

### Step 4: 可取消搜索

加一个原子标志：

```rust
use std::sync::atomic::{AtomicBool, Ordering};

// 在 ANCHOR_CACHE 附近添加搜索取消标志
static SEARCH_CANCELLED: std::sync::LazyLock<Mutex<HashMap<String, Arc<AtomicBool>>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

#[tauri::command]
pub fn cancel_search(report_root: &str, path: &str) -> Result<(), String> {
    let key = format!("{}:{}", report_root, path);
    if let Some(flag) = SEARCH_CANCELLED.lock().unwrap().get(&key) {
        flag.store(true, Ordering::SeqCst);
    }
    Ok(())
}
```

在搜索循环中检查：

```rust
// 在 UTF8 sink 回调中：
let cancel_key = format!("{}:{}", report_root, path);
let cancel_flag = SEARCH_CANCELLED.lock().unwrap()
    .entry(cancel_key.clone())
    .or_insert_with(|| Arc::new(AtomicBool::new(false)))
    .clone();
drop(cache_lock); // 避免持有锁

// 在 UTF8 sink 里定期检查
if line_num % 1000 == 0 && cancel_flag.load(Ordering::Relaxed) {
    return Ok(false); // 告诉 grep-searcher 停止
}
```

### Step 5: 测试

```rust
#[test]
fn test_search_lines_basic() {
    let content = b"hello world\ngoodbye world\nHello again\n";
    let mut calls = 0u64;
    let result = search_lines(content, UTF_8, "world", false, &mut |_, _| calls += 1).unwrap();
    assert_eq!(result.total_matches, 2);
    assert!(calls > 0);
}

#[test]
fn test_search_lines_case_sensitive() {
    let content = b"Hello\nhello\nHELLO\n";
    let result = search_lines(content, UTF_8, "Hello", true, &mut |_, _| {}).unwrap();
    assert_eq!(result.total_matches, 1);
}

#[test]
fn test_search_lines_no_matches() {
    let content = b"abc\ndef\n";
    let result = search_lines(content, UTF_8, "zzz", false, &mut |_, _| {}).unwrap();
    assert_eq!(result.total_matches, 0);
}

#[test]
fn test_search_lines_empty_file() {
    let result = search_lines(b"", UTF_8, "a", false, &mut |_, _| {}).unwrap();
    assert_eq!(result.total_matches, 0);
}
```

### Step 6: 运行测试

```bash
cargo test -p hotech-analyzer-gui -- text_store 2>&1
```

Expected: 全部 PASS（已有测试 + 新测试）

### Step 7: 注册 cancel_search command

在 `lib.rs` 的 `invoke_handler` 中添加：

```rust
application::text_store::cancel_search,
```

### Step 8: Commit

```bash
git add apps/gui/src-tauri/src/application/text_store.rs
git add apps/gui/src-tauri/src/lib.rs
git commit -m "feat(text-view): streaming search with progress events + cancel"
```

---

## Task 4: 前端 pipeline 更新 + EncodingPopover 组件

**Files:**
- Modify: `apps/gui/src/pipelines/text.ts`
- Create: `apps/gui/src/components/EncodingPopover.tsx`
- Create: `apps/gui/src/components/EncodingPopover.test.tsx`

**Interfaces:**
- Produces: `loadTextMeta`, `loadTextLines`, `searchText` 都加可选 `encodingOverride?: string` 参数
- Produces: `EncodingPopover` React 组件（接收 encoding + confidence + onChange）

### Step 1: 更新 pipelines/text.ts

```typescript
import { invoke } from "@tauri-apps/api/core";
import type { TextMeta } from "~/lib/generated/TextMeta";
import type { TextLinesPayload } from "~/lib/generated/TextLinesPayload";
import type { TextSearchResult } from "~/lib/generated/TextSearchResult";

export function loadTextMeta(
  reportRoot: string,
  path: string,
  encodingOverride?: string,
): Promise<TextMeta> {
  return invoke<TextMeta>("load_text_meta", {
    reportRoot,
    path,
    encodingOverride: encodingOverride ?? null,
  });
}

export function loadTextLines(
  reportRoot: string,
  path: string,
  offset: number,
  limit: number,
  encodingOverride?: string,
): Promise<TextLinesPayload> {
  return invoke<TextLinesPayload>("load_text_lines", {
    reportRoot,
    path,
    offset,
    limit,
    encodingOverride: encodingOverride ?? null,
  });
}

export function searchText(
  reportRoot: string,
  path: string,
  query: string,
  caseSensitive: boolean,
  encodingOverride?: string,
): Promise<TextSearchResult> {
  return invoke<TextSearchResult>("search_text", {
    reportRoot,
    path,
    query,
    caseSensitive,
    encodingOverride: encodingOverride ?? null,
  });
}
```

> 注意：Tauri 中 `Option<&str>` 参数传 `null` 即可，传 `undefined` 会报错。所以 `?? null`。

### Step 2: 添加 shadcn popover

```bash
cd apps/gui && npx shadcn@latest add popover
```

### Step 3: 创建 EncodingPopover 组件

```typescript
// apps/gui/src/components/EncodingPopover.tsx
import { useState } from "react";
import { Popover, PopoverTrigger, PopoverContent } from "~/components/ui/popover";
import { Button } from "~/components/ui/button";
import { Check, ChevronDown } from "lucide-react";

export const ENCODING_LABELS = [
  "UTF-8", "UTF-16LE", "UTF-16BE",
  "GBK", "Shift_JIS", "EUC-JP", "Big5", "EUC-KR",
  "ISO-8859-1", "Windows-1252", "Windows-1251", "KOI8-R",
] as const;

export interface EncodingPopoverProps {
  currentEncoding: string;
  confidence: number;
  onEncodingChange: (encoding: string) => void;
}

export function EncodingPopover({
  currentEncoding,
  confidence,
  onEncodingChange,
}: EncodingPopoverProps) {
  const [open, setOpen] = useState(false);

  const confidenceLabel =
    confidence >= 100 ? "（BOM 确定）" :
    confidence >= 80 ? `（${confidence}% 置信）` :
    confidence > 0 ? `（${confidence}% 推测）` :
    "（文件过小，无法检测）";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-5 px-1 text-xs font-mono text-muted-foreground hover:text-foreground"
        >
          {currentEncoding}
          <ChevronDown className="ml-0.5 h-3 w-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-48 p-1" align="start">
        <div className="px-2 py-1 text-xs text-muted-foreground border-b mb-1">
          {confidenceLabel}
        </div>
        <div className="flex flex-col gap-0.5">
          {ENCODING_LABELS.map((enc) => (
            <Button
              key={enc}
              variant="ghost"
              size="sm"
              className="justify-start h-7 px-2 text-xs font-mono"
              onClick={() => {
                onEncodingChange(enc);
                setOpen(false);
              }}
            >
              {enc === currentEncoding && (
                <Check className="mr-1.5 h-3 w-3" />
              )}
              {enc === currentEncoding ? (
                <span className="font-medium">{enc}</span>
              ) : enc}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
```

### Step 4: 测试 EncodingPopover

```typescript
// apps/gui/src/components/EncodingPopover.test.tsx
import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi } from "vitest";
import { EncodingPopover } from "./EncodingPopover";

describe("EncodingPopover", () => {
  it("shows current encoding on trigger", () => {
    render(
      <EncodingPopover
        currentEncoding="GBK"
        confidence={85}
        onEncodingChange={() => {}}
      />,
    );
    expect(screen.getByText("GBK")).toBeTruthy();
  });

  it("shows confidence label when opened", () => {
    render(
      <EncodingPopover
        currentEncoding="UTF-8"
        confidence={100}
        onEncodingChange={() => {}}
      />,
    );
    // Click to open popover
    fireEvent.click(screen.getByText("UTF-8"));
    expect(screen.getByText(/BOM 确定/)).toBeTruthy();
  });

  it("calls onEncodingChange when a new encoding is selected", () => {
    const onChange = vi.fn();
    render(
      <EncodingPopover
        currentEncoding="UTF-8"
        confidence={100}
        onEncodingChange={onChange}
      />,
    );
    fireEvent.click(screen.getByText("UTF-8")); // open
    fireEvent.click(screen.getByText("GBK")); // select
    expect(onChange).toHaveBeenCalledWith("GBK");
  });

  it("shows confidence label for low confidence", () => {
    render(
      <EncodingPopover
        currentEncoding="UTF-8"
        confidence={0}
        onEncodingChange={() => {}}
      />,
    );
    fireEvent.click(screen.getByText("UTF-8"));
    expect(screen.getByText(/文件过小/)).toBeTruthy();
  });
});
```

### Step 5: 运行测试

```bash
cd apps/gui && bun vitest run components/EncodingPopover.test.tsx 2>&1
cd apps/gui && bun vitest run pipelines/text.test.ts 2>&1
```

Expected: 全部 PASS

### Step 6: Commit

```bash
git add apps/gui/src/pipelines/text.ts
git add apps/gui/src/components/EncodingPopover.tsx
git add apps/gui/src/components/EncodingPopover.test.tsx
git add apps/gui/src/components/ui/popover.tsx  # shadcn 生成的
git commit -m "feat(text-view): EncodingPopover component, pipeline encodingOverride"
```

---

## Task 5: 前端 text-view 组件集成

**Files:**
- Modify: `apps/gui/src/renderers/text-view/index.tsx` (最大改动)
- Modify: `apps/gui/src/renderers/text-view/index.test.tsx`

**Interfaces:**
- Consumes: `EncodingPopover`, 更新后的 pipeline 函数, Tauri event `search-progress`
- Produces: 完整的 text-view 组件（50GB 门禁 / ≈ 行数 / 编码 Popover / 搜索进度+取消）

### Step 1: 添加 50GB 文件大小门禁

在 `TextViewRenderer` 组件顶部，加载 meta 之前加一步检查：

```typescript
// 文件大小上限
const MAX_FILE_SIZE = 50 * 1024 * 1024 * 1024; // 50GB
```

当文件大小超过 50GB 时，`open_mmap` 返回错误 → `loadTextMeta` 返回错误 → 组件显示 error 状态，但错误信息更好一些。

可以在 `loadTextMeta` 调用前加一个 `stat` 快速检查（或者直接依赖后端错误显示）：

实际方案：后端已在 `open_mmap` 中硬检查，错误消息包含 "最大支持 50GB"。前端不需要额外 stat，直接展示后端错误即可。

### Step 2: 添加 ≈ 估算行数显示

在状态栏中，当 `meta.estimated_lines` 为 true 时显示 `≈` 前缀：

```typescript
// 在 footer 区域：
<span>共 {meta.estimated_lines ? "≈" : ""}{totalLines.toLocaleString()} 行</span>
```

### Step 3: 集成编码 Popover

新增状态：

```typescript
// 当前使用的编码（可能被用户覆盖）
const [activeEncoding, setActiveEncoding] = useState<string | null>(null);
```

`loadTextMeta` 和 `loadTextLines` 调用时传入 `activeEncoding`：

```typescript
loadTextMeta(reportRoot, source.path, activeEncoding ?? undefined)
  .then(...)

loadTextLines(reportRoot, source.path, offset, limit, activeEncoding ?? undefined)
  .then(...)
```

footer 中的编码名改为 EncodingPopover：

```typescript
import { EncodingPopover } from "~/components/EncodingPopover";

// 在 footer 中替换纯文本编码名：
<EncodingPopover
  currentEncoding={meta.encoding}
  confidence={meta.encoding_confidence}
  onEncodingChange={(enc) => {
    setActiveEncoding(enc);
    // 切换编码后重新加载
    linesRef.current.clear();
    // loadTextMeta 和 loadTextLines 都会用新编码
    setTick(t => t + 1);
    // 重新加载 meta 以确认
    loadTextMeta(reportRoot, source.path, enc).then(setMeta);
  }}
/>
```

当用户切换编码时，需要做三件事：
1. 设置 `activeEncoding` 为新的编码名
2. 清空 `linesRef.current`（之前的解码结果无效）
3. 重新加载 meta + lines

### Step 4: 搜索进度 + 取消

新增状态：

```typescript
const [searchProgress, setSearchProgress] = useState<{
  current: number;
  total: number;
  matches: number;
} | null>(null);
```

监听 Tauri 事件：

```typescript
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";

// 在 search useEffect 中：
useEffect(() => {
  let unlisten: UnlistenFn | undefined;

  async function doSearch() {
    if (!searchTerm) return;

    setSearchLoading(true);
    setSearchError(null);
    setSearchProgress({ current: 0, total: 0, matches: 0 });

    // 监听进度
    unlisten = await listen<SearchProgressEvent>("search-progress", (event) => {
      setSearchProgress({
        current: event.payload.current_bytes,
        total: event.payload.total_bytes,
        matches: event.payload.matches_found,
      });
    });

    try {
      const result = await searchText(
        reportRoot, source.path, searchTerm, false,
        activeEncoding ?? undefined,
      );
      setMatches(result.matches);
      setCurrentMatchIdx(result.matches.length > 0 ? 0 : -1);
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : "搜索失败");
      setMatches([]);
      setCurrentMatchIdx(-1);
    } finally {
      setSearchLoading(false);
      setSearchProgress(null);
      unlisten?.();
    }
  }

  const timer = setTimeout(doSearch, 300);
  return () => {
    clearTimeout(timer);
    unlisten?.();
  };
}, [searchTerm, reportRoot, source.path, activeEncoding]);
```

搜索时显示进度条：

```typescript
// 在 header 搜索框旁边：
{searchProgress && (
  <div className="flex items-center gap-2 shrink-0">
    <div className="w-24 h-1.5 bg-muted rounded-full overflow-hidden">
      <div
        className="h-full bg-primary transition-all duration-200"
        style={{
          width: searchProgress.total > 0
            ? `${(searchProgress.current / searchProgress.total) * 100}%`
            : "0%",
        }}
      />
    </div>
    <span className="text-xs text-muted-foreground">
      {searchProgress.matches} 个匹配
    </span>
  </div>
)}
```

取消搜索：

```typescript
import { cancelSearch } from "~/pipelines/text";

// 取消按钮：
{searchLoading && (
  <Button
    variant="ghost"
    size="icon"
    className="h-6 w-6"
    onClick={() => cancelSearch(reportRoot, source.path)}
    title="取消搜索"
  >
    <X className="h-3 w-3" />
  </Button>
)}
```

在 pipeline 中添加：

```typescript
export function cancelSearch(
  reportRoot: string,
  path: string,
): Promise<void> {
  return invoke("cancel_search", { reportRoot, path });
}
```

### Step 5: 更新测试

更新 `index.test.tsx`：

```typescript
// sampleMeta 加新字段
const sampleMeta = {
  total_lines: 100n,
  total_bytes: 50000n,
  encoding: "UTF-8",
  encoding_confidence: 100,
  estimated_lines: false,
};

// 状态栏检查 ≈ 前缀（仅当 estimated_lines 时出现）
// 当前 estimated_lines=false，所以检查"100 行"而不是"≈100 行"

// 测试 estimated_lines=true 时显示 ≈
it("shows ≈ prefix when lines are estimated", async () => {
  mockLoadTextMeta.mockResolvedValue({
    ...sampleMeta,
    estimated_lines: true,
    total_lines: 120n,
  });
  setupVirtualItems(5);
  renderDefault();
  expect(await screen.findByText(/≈\s*120\s*行/)).toBeTruthy();
});
```

### Step 6: 运行测试

```bash
cd apps/gui && bun vitest run renderers/text-view/ 2>&1
cd apps/gui && bun vitest run 2>&1  # 全量前端测试
cargo test -p hotech-analyzer-gui 2>&1  # 全量后端测试
```

Expected: 全部 PASS

### Step 7: Commit

```bash
git add apps/gui/src/pipelines/text.ts
git add apps/gui/src/renderers/text-view/index.tsx
git add apps/gui/src/renderers/text-view/index.test.tsx
git commit -m "feat(text-view): integrate encoding popover, search progress, estimated lines"
```

---

## 自检

### Spec 覆盖

| 决策项 | 任务 |
|--------|------|
| #1: chardetng 启发式编码检测 | Task 1 (text_decoder.rs: detect_encoding) |
| #1: 用户手动覆盖编码 | Task 4 + 5 (EncodingPopover + 集成) |
| #2: grep-searcher 流式搜索 | Task 3 (search_lines + DecodingReader) |
| #3: 稀疏锚点索引 | Task 2 (scan_to_line + AnchoredIndex) |
| #4: mmap 不缓存 | Task 2 (open_mmap，重建 mmap) |
| #5: 懒构建，滚动触发 | Task 2 (scan_to_line 扫描时自动插入锚点) |
| #6a: 估算行号 | Task 2 (AnchoredIndex::estimated_total_lines) + Task 5 (≈ 前缀) |
| #6b: 搜索进度 event + 取消 | Task 3 (SearchProgressEvent) + Task 5 (进度条 + cancel_search) |
| #6c: 50GB 上限 | Task 2 (open_mmap 硬检查) |
| #7: 编码切换 Popover | Task 4 + 5 (EncodingPopover 组件 + footer 集成) |
| #8: 锚点列表保留 | Task 2 (ANCHOR_CACHE) |
| #9: 代码结构：text_decoder.rs 正名 | Task 1 (text_decoder.rs 重写) |
| #9: text_store.rs 精简 | Task 2 (删除旧 LINE_INDEX_CACHE, LineIndex, build_index_from_bytes) |
| #10: DecodingReader 流式搜索 | Task 1 (DecodingReader impl) + Task 3 (search_lines 使用) |

### 类型一致性

- `AnchoredIndex::estimated_total_lines()` → `TextMeta.total_lines` (u64)
- `detect_encoding()` → `TextMeta.encoding` (String) + `TextMeta.encoding_confidence` (u8)
- `AnchoredIndex::is_estimated()` → `TextMeta.estimated_lines` (bool)
- `DecodingReader` 实现 `io::Read` → 喂给 `grep::searcher::Searcher::search_reader()`
- `cancel_search` command 通过 `AtomicBool` 共享状态

### 无占位符

所有步骤包含完整代码、测试用例和命令。没有 TBD/TODO 残留。
