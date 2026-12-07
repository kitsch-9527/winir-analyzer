use std::collections::HashMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

use crate::application::lock::lock_recover;
use crate::application::text_decoder::{detect_encoding, DecodingReader};
use crate::domain::text::{AnchoredIndex, SparseAnchor, TextLinesPayload, TextMatch, TextMeta, TextSearchResult};
use encoding_rs::{Encoding, UTF_8};
use memmap2::Mmap;
use memchr::memchr;
use regex::escape as regex_escape;

// ── Anchor cache (lightweight, does NOT cache mmap) ──

/// 轻量锚点缓存：file_key → AnchoredIndex（KB 级，只存行号→偏移映射）
/// mmap 不缓存，每次重建。
static ANCHOR_CACHE: LazyLock<Mutex<HashMap<String, AnchoredIndex>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

// ── Internal helpers ──

/// Resolve a relative path within the report root and validate it does not
/// escape via path traversal.  Returns the canonical absolute path.
fn safe_resolve(report_root: &str, relative_path: &str) -> Result<PathBuf, String> {
    let root = Path::new(report_root)
        .canonicalize()
        .map_err(|e| format!("无法解析报告根目录: {}", e))?;
    let target = root.join(relative_path);
    let canonical = target
        .canonicalize()
        .map_err(|e| format!("无法解析路径 '{}': {}", relative_path, e))?;
    if !canonical.starts_with(&root) {
        return Err(format!("路径越界: {}", relative_path));
    }
    Ok(canonical)
}

/// 打开文件并 mmap，含 50GB 硬上限检查。
/// 返回 (resolved_path, mmap)。
fn open_mmap(report_root: &str, path: &str) -> Result<(PathBuf, Mmap), String> {
    let resolved = safe_resolve(report_root, path)?;
    let file = File::open(&resolved).map_err(|e| format!("无法打开文件: {}", e))?;

    // 50GB 硬上限检查
    let metadata = file.metadata().map_err(|e| format!("无法读取文件属性: {}", e))?;
    let file_size = metadata.len();
    if file_size > 50 * 1024 * 1024 * 1024 {
        return Err(format!("文件过大（{} GB），最大支持 50GB", file_size / (1024 * 1024 * 1024)));
    }

    let mmap = unsafe {
        Mmap::map(&file).map_err(|e| format!("内存映射失败: {}", e))?
    };

    Ok((resolved, mmap))
}

/// 确定编码：有 override 则用 override，否则从文件开头 4KB 检测。
fn resolve_encoding(mmap: &[u8], encoding_override: Option<&str>) -> Result<&'static Encoding, String> {
    if let Some(label) = encoding_override {
        Encoding::for_label(label.as_bytes())
            .ok_or_else(|| format!("不支持的编码: {}", label))
    } else {
        let info = detect_encoding(&mmap[..mmap.len().min(4096)]);
        Ok(Encoding::for_label(info.name.as_bytes()).unwrap_or(UTF_8))
    }
}

/// 从最近的锚点扫描到目标行，返回目标行的字节偏移。
/// 扫描过程中如果跨过新的锚点间隔点，会自动插入锚点。
fn scan_to_line(mmap: &[u8], anchors: &mut AnchoredIndex, target_line: u64) -> Result<u64, String> {
    // 找最近的 <= target_line 的锚点
    let anchor_idx = match anchors.anchors.binary_search_by(|a| a.line.cmp(&target_line)) {
        Ok(i) => {
            // 精准命中
            return Ok(anchors.anchors[i].byte_offset);
        }
        Err(i) => {
            // i 是第一个 > target_line 的锚点索引，所以 i.saturating_sub(1) 是最近的 <= 锚点
            if i == 0 {
                return Ok(0);
            }
            i - 1
        }
    };

    let start_anchor = &anchors.anchors[anchor_idx];
    let mut current_line = start_anchor.line;
    let mut byte_pos = start_anchor.byte_offset as usize;

    // 扫描 \n
    while current_line < target_line && byte_pos < mmap.len() {
        match memchr(b'\n', &mmap[byte_pos..]) {
            Some(nl_offset) => {
                byte_pos += nl_offset + 1;
                current_line += 1;

                // 每经过 ANCHOR_INTERVAL 行，记录锚点
                if current_line.is_multiple_of(anchors.anchor_interval) {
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

/// 提取并解码 [byte_start..byte_end) 范围内的行。
fn extract_decoded_lines(
    mmap: &[u8],
    byte_start: usize,
    byte_end: usize,
    encoding: &'static Encoding,
) -> Vec<String> {
    if byte_start >= byte_end || byte_start >= mmap.len() {
        return vec![];
    }
    let end = byte_end.min(mmap.len());
    let raw = &mmap[byte_start..end];
    let (decoded, _had_errors) = encoding.decode_without_bom_handling(raw);
    decoded.lines().map(|l| l.to_string()).collect()
}

/// 流式搜索：使用 DecodingReader + grep search_reader 逐行搜索。
/// 不依赖 AppHandle，可直接在单元测试中调用。
///
/// `cancel_flag` — 可选的取消标志，设 true 时搜索提前终止。
/// `progress_cb` — 每行回调，参数 (1-based_line_num, total_matches_so_far)。
fn search_lines(
    mmap: &[u8],
    encoding: &'static Encoding,
    query: &str,
    case_sensitive: bool,
    cancel_flag: Option<Arc<AtomicBool>>,
    progress_cb: &mut dyn FnMut(u64, u64),
) -> Result<TextSearchResult, String> {
    let escaped = regex_escape(query);
    let pattern = if case_sensitive {
        escaped
    } else {
        format!("(?i-u){}", escaped)
    };
    let matcher = grep::regex::RegexMatcher::new(&pattern)
        .map_err(|e| format!("正则表达式错误: {}", e))?;

    let reader = DecodingReader::new(mmap, encoding);
    let mut searcher = grep::searcher::Searcher::new();
    let mut matches: Vec<TextMatch> = Vec::new();
    let mut total_matched: u64 = 0;

    use grep::matcher::Matcher;
    use grep::searcher::sinks::UTF8;

    searcher
        .search_reader(&matcher, reader, UTF8(|line_num, line| {
            // 检查取消标志
            if let Some(ref flag) = cancel_flag {
                if flag.load(Ordering::Relaxed) {
                    return Ok(false);
                }
            }

            let line_0based = line_num.saturating_sub(1);
            let mut pos = 0;
            while let Some(m) = matcher
                .find_at(line.as_bytes(), pos)
                .map_err(std::io::Error::other)?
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
            progress_cb(line_num, total_matched);
            Ok(true)
        }))
        .map_err(|e| format!("搜索失败: {}", e))?;

    Ok(TextSearchResult {
        matches,
        total_matches: total_matched,
    })
}

// ── Core implementations ──
// 注：text 算子迁移已收口（2026-09-14）——本模块不再注册任何 Tauri 命令。
// 下面两个函数是 TextOperator 的实现底座（经 *_sync 包装调用），不是命令外壳。

/// Return metadata (line count, byte count, encoding) for a text file.
pub fn load_text_meta(
    report_root: &str,
    path: &str,
    encoding_override: Option<&str>,
) -> Result<TextMeta, String> {
    let (_resolved, mmap) = open_mmap(report_root, path)?;
    let file_size = mmap.len() as u64;

    // 编码检测
    let encoding_info = if let Some(label) = encoding_override {
        let enc = Encoding::for_label(label.as_bytes())
            .ok_or_else(|| format!("不支持的编码: {}", label))?;
        crate::application::text_decoder::EncodingInfo {
            name: enc.name(),
            confidence: 100,
        }
    } else {
        detect_encoding(&mmap[..mmap.len().min(4096)])
    };

    // 获取或创建锚点索引
    let cache_key = format!("{}:{}", report_root, path);
    let mut cache = lock_recover(&ANCHOR_CACHE);
    let anchored = cache.entry(cache_key).or_insert_with(|| AnchoredIndex::new(file_size));

    Ok(TextMeta {
        total_lines: anchored.estimated_total_lines(),
        total_bytes: file_size,
        encoding: encoding_info.name.to_string(),
        encoding_confidence: encoding_info.confidence,
        estimated_lines: anchored.is_estimated(),
    })
}

/// Return a page of decoded text lines.
///
/// `offset` — 0-based starting line.  `limit` — max lines (clamped 1..500).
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
    let encoding = resolve_encoding(mmap.as_ref(), encoding_override)?;

    let limit = limit.clamp(1, 500);

    // 获取锚点索引并扫描到目标行
    let cache_key = format!("{}:{}", report_root, path);
    let mut cache = lock_recover(&ANCHOR_CACHE);
    let anchored = cache.entry(cache_key).or_insert_with(|| AnchoredIndex::new(file_size as u64));

    // 定位起始字节
    let byte_start = scan_to_line(&mmap, anchored, offset)? as usize;

    // 定位结束字节（offset + limit）。
    // scan_to_line 在 target_end_line 超出文件末尾时会返回 file_size。
    let target_end_line = offset.saturating_add(limit);
    let byte_end = scan_to_line(&mmap, anchored, target_end_line)? as usize;

    let lines = extract_decoded_lines(&mmap, byte_start, byte_end, encoding);

    Ok(TextLinesPayload {
        lines,
        total_lines: anchored.estimated_total_lines(),
        offset,
    })
}

// ── Sync wrappers for Operator system ──

/// Sync version of load_text_meta for use by TextOperator.
pub fn load_text_meta_sync(
    report_root: &str,
    path: &str,
    encoding_override: Option<&str>,
) -> Result<TextMeta, String> {
    load_text_meta(report_root, path, encoding_override)
}

/// Sync version of load_text_lines for use by TextOperator.
pub fn load_text_lines_sync(
    report_root: &str,
    path: &str,
    offset: u64,
    limit: u64,
    encoding_override: Option<&str>,
) -> Result<TextLinesPayload, String> {
    load_text_lines(report_root, path, offset, limit, encoding_override)
}

/// Sync version of search_text for use by TextOperator (no Tauri events).
pub fn search_text_sync(
    report_root: &str,
    path: &str,
    query: &str,
    case_sensitive: bool,
    encoding_override: Option<&str>,
) -> Result<TextSearchResult, String> {
    let (_resolved, mmap) = open_mmap(report_root, path)?;
    let encoding = resolve_encoding(&mmap, encoding_override)?;

    search_lines(
        &mmap,
        encoding,
        query,
        case_sensitive,
        None, // no cancel flag
        &mut |_line, _count| {}, // no progress callback
    )
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    // ── Helpers ──

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!(
                "text_store_test_{}_{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos()
            ));
            fs::create_dir_all(&dir).unwrap();
            TempDir { path: dir }
        }

        fn root(&self) -> &Path {
            &self.path
        }

        fn write(&self, relative: &str, content: &[u8]) {
            let full = self.path.join(relative);
            if let Some(parent) = full.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(&full, content).unwrap();
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    fn clear_anchor_cache() {
        lock_recover(&ANCHOR_CACHE).clear();
    }

    fn sample_lines() -> Vec<&'static str> {
        vec![
            "first line of the file",
            "second line with data",
            "third line with Data again",
            "fourth line nothing",
            "fifth line data Data DATA",
            "sixth line",
        ]
    }

    fn sample_content() -> Vec<u8> {
        sample_lines().join("\n").into_bytes()
    }

    fn sample_content_with_trailing_newline() -> Vec<u8> {
        let mut v = sample_lines().join("\n");
        v.push('\n');
        v.into_bytes()
    }

    // ── regex_escape tests (delegates to regex::escape) ──

    #[test]
    fn test_regex_escape_plain_text() {
        assert_eq!(regex_escape("hello world"), "hello world");
    }

    #[test]
    fn test_regex_escape_special_chars() {
        assert_eq!(regex_escape("foo.bar[baz]"), r"foo\.bar\[baz\]");
    }

    #[test]
    fn test_regex_escape_dot_star() {
        assert_eq!(regex_escape("test.*"), r"test\.\*");
    }

    #[test]
    fn test_regex_escape_empty_string() {
        assert_eq!(regex_escape(""), "");
    }

    // ── safe_resolve tests ──

    #[test]
    fn test_safe_resolve_reads_existing_file() {
        let dir = TempDir::new();
        dir.write("test.txt", b"hello");
        let result = safe_resolve(dir.root().to_str().unwrap(), "test.txt");
        assert!(result.is_ok());
    }

    #[test]
    fn test_safe_resolve_nonexistent_file() {
        let dir = TempDir::new();
        let result = safe_resolve(dir.root().to_str().unwrap(), "missing.txt");
        assert!(result.is_err());
    }

    #[test]
    fn test_safe_resolve_path_traversal() {
        let dir = TempDir::new();
        let result = safe_resolve(dir.root().to_str().unwrap(), "../outside.txt");
        assert!(result.is_err());
    }

    // ── open_mmap tests ──

    #[test]
    fn test_open_mmap_reads_existing_file() {
        let dir = TempDir::new();
        dir.write("test.txt", b"hello\n");
        let result = open_mmap(dir.root().to_str().unwrap(), "test.txt");
        assert!(result.is_ok());
        let (_path, mmap) = result.unwrap();
        assert_eq!(&mmap[..], b"hello\n");
    }

    #[test]
    fn test_open_mmap_nonexistent() {
        let dir = TempDir::new();
        let result = open_mmap(dir.root().to_str().unwrap(), "nope.txt");
        assert!(result.is_err());
    }

    // ── scan_to_line tests ──

    #[test]
    fn test_scan_to_line_zero_returns_zero() {
        let content = b"line1\nline2\nline3\n";
        let mut idx = AnchoredIndex::new(content.len() as u64);
        let offset = scan_to_line(content, &mut idx, 0).unwrap();
        assert_eq!(offset, 0);
        // Only anchor (0, 0) exists
        assert_eq!(idx.anchors.len(), 1);
    }

    #[test]
    fn test_scan_to_line_exact_line() {
        let content = b"line1\nline2\nline3\n";
        let mut idx = AnchoredIndex::new(content.len() as u64);
        let offset = scan_to_line(content, &mut idx, 2).unwrap();
        // line2 starts at byte 12 (0-indexed: "line1\n" = 6, "line2\n" begins at 6, target line 2 = "line3" at 12)
        // Actually let me count: "line1\n" (6 bytes), "line2\n" (6 bytes, starts at offset 6), "line3\n" (6 bytes, starts at offset 12)
        assert_eq!(offset, 12);
    }

    #[test]
    fn test_scan_to_line_creates_anchors() {
        let dir = TempDir::new();
        let content: Vec<u8> = (0..5000).map(|i| format!("line{}\n", i)).collect::<String>().into_bytes();
        dir.write("anchors.log", &content);
        let (_path, mmap) = open_mmap(dir.root().to_str().unwrap(), "anchors.log").unwrap();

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
    fn test_scan_to_line_past_end_returns_file_size() {
        let content = b"line1\nline2\nline3\n";
        let mut idx = AnchoredIndex::new(content.len() as u64);
        let offset = scan_to_line(content, &mut idx, 9999).unwrap();
        assert_eq!(offset, content.len() as u64);
    }

    // ── resolve_encoding tests ──

    #[test]
    fn test_resolve_encoding_no_override_detects_utf8() {
        let content = b"hello\nworld\n";
        let encoding = resolve_encoding(content, None).unwrap();
        assert_eq!(encoding.name(), "UTF-8");
    }

    #[test]
    fn test_resolve_encoding_with_override() {
        let content = b"hello\nworld\n";
        let encoding = resolve_encoding(content, Some("UTF-16LE")).unwrap();
        assert_eq!(encoding.name(), "UTF-16LE");
    }

    #[test]
    fn test_resolve_encoding_invalid_override() {
        let content = b"hello\n";
        let result = resolve_encoding(content, Some("invalid-encoding"));
        assert!(result.is_err());
    }

    #[test]
    fn test_resolve_encoding_auto_detects_gbk() {
        // Actual GBK content (first 550 bytes of sysinfo.log, >512 for chardetng to work)
        let content: &[u8] = &[13,10,214,247,187,250,195,251,58,32,32,32,32,32,32,32,32,32,32,32,32,32,87,73,78,45,80,50,68,85,68,82,69,50,81,65,79,13,10,79,83,32,195,251,179,198,58,32,32,32,32,32,32,32,32,32,32,32,32,77,105,99,114,111,115,111,102,116,32,87,105,110,100,111,119,115,32,83,101,114,118,101,114,32,50,48,50,53,32,68,97,116,97,99,101,110,116,101,114,13,10,79,83,32,176,230,177,190,58,32,32,32,32,32,32,32,32,32,32,32,32,49,48,46,48,46,50,54,49,48,48,32,212,221,200,177,32,66,117,105,108,100,32,50,54,49,48,48,13,10,79,83,32,214,198,212,236,201,204,58,32,32,32,32,32,32,32,32,32,32,77,105,99,114,111,115,111,102,116,32,67,111,114,112,111,114,97,116,105,111,110,13,10,79,83,32,197,228,214,195,58,32,32,32,32,32,32,32,32,32,32,32,32,182,192,193,162,183,254,206,241,198,247,13,10,79,83,32,185,185,189,168,192,224,208,205,58,32,32,32,32,32,32,32,32,77,117,108,116,105,112,114,111,99,101,115,115,111,114,32,70,114,101,101,13,10,215,162,178,225,181,196,203,249,211,208,200,203,58,32,32,32,32,32,32,32,212,221,200,177,13,10,215,162,178,225,181,196,215,233,214,175,58,32,32,32,32,32,32,32,32,32,212,221,200,177,13,10,178,250,198,183,32,73,68,58,32,32,32,32,32,32,32,32,32,32,32,32,48,48,52,57,49,45,52,48,48,49,48,45,48,48,48,48,48,45,65,65,48,52,48,13,10,179,245,202,188,176,178,215,176,200,213,198,218,58,32,32,32,32,32,32,32,50,48,50,53,47,49,47,55,44,32,55,58,52,55,58,53,50,13,10,207,181,205,179,198,244,182,175,202,177,188,228,58,32,32,32,32,32,32,32,50,48,50,54,47,55,47,55,44,32,49,52,58,53,57,58,53,53,13,10,207,181,205,179,214,198,212,236,201,204,58,32,32,32,32,32,32,32,32,32,86,77,119,97,114,101,44,32,73,110,99,46,13,10,207,181,205,179,208,205,186,197,58,32,32,32,32,32,32,32,32,32,32,32,86,77,119,97,114,101,55,44,49,13,10,207,181,205,179,192,224,208,205,58,32,32,32,32,32,32,32,32,32,32,32,120,54,52,45,98,97,115,101,100,32,80,67,13,10,180,166,192,237,198,247,58,32,32];
        let encoding = resolve_encoding(content, None).unwrap();
        assert_eq!(encoding.name(), "GBK", "should auto-detect GBK, got {}", encoding.name());

        // Now use this encoding to decode
        let (decoded, _errors) = encoding.decode_without_bom_handling(content);
        let lines: Vec<&str> = decoded.lines().collect();
        assert!(lines[1].contains("WIN-P2DUDRE2QAO"), "Should decode GBK hostname correctly");
        assert!(lines[1].contains("主机名"), "Should decode Chinese correctly");
    }

    // ── extract_decoded_lines tests ──

    #[test]
    fn test_extract_decoded_lines_basic() {
        let content = b"hello\nworld\nthird\n";
        // content[6..17] = "world\nthird" (11 bytes: w=6..d=16)
        let lines = extract_decoded_lines(content, 6, 17, UTF_8);
        assert_eq!(lines, vec!["world", "third"]);
    }

    #[test]
    fn test_extract_decoded_lines_empty_range() {
        let content = b"hello\n";
        let lines = extract_decoded_lines(content, 0, 0, UTF_8);
        assert!(lines.is_empty());
    }

    #[test]
    fn test_extract_decoded_lines_past_end() {
        let content = b"hello\n";
        let lines = extract_decoded_lines(content, 100, 200, UTF_8);
        assert!(lines.is_empty());
    }

    // ── load_text_meta command tests ──

    #[test]
    fn test_load_text_meta_estimated() {
        let dir = TempDir::new();
        clear_anchor_cache();
        // Create content > 512 bytes so detect_encoding gets meaningful input
        let content: Vec<u8> = (0..40).map(|i| format!("line number {:02} is here with text\n", i)).collect::<String>().into_bytes();
        assert!(content.len() > 80, "content must be >80 bytes for estimate to be non-zero");
        dir.write("test.log", &content);
        let meta = load_text_meta(dir.root().to_str().unwrap(), "test.log", None).unwrap();
        assert!(meta.estimated_lines); // 还没扫描过，是估算值
        assert!(meta.total_lines > 0);
        assert_eq!(meta.encoding, "UTF-8");
        assert!(meta.encoding_confidence > 0, "confidence should be >0 for ASCII content >512 bytes");
    }

    #[test]
    fn test_load_text_meta_empty_file() {
        let dir = TempDir::new();
        clear_anchor_cache();
        dir.write("empty.txt", b"");
        let meta = load_text_meta(dir.root().to_str().unwrap(), "empty.txt", None).unwrap();
        assert_eq!(meta.total_lines, 0);
        assert_eq!(meta.total_bytes, 0);
        assert_eq!(meta.encoding, "UTF-8");
    }

    #[test]
    fn test_load_text_meta_missing_file() {
        let dir = TempDir::new();
        clear_anchor_cache();
        let result = load_text_meta(dir.root().to_str().unwrap(), "none.txt", None);
        assert!(result.is_err());
    }

    #[test]
    fn test_load_text_meta_with_encoding_override() {
        let dir = TempDir::new();
        clear_anchor_cache();
        dir.write("test.log", b"hello\n");
        let meta = load_text_meta(dir.root().to_str().unwrap(), "test.log", Some("UTF-8")).unwrap();
        assert_eq!(meta.encoding, "UTF-8");
        assert_eq!(meta.encoding_confidence, 100);
    }

    #[test]
    fn test_load_text_meta_with_invalid_encoding_override() {
        let dir = TempDir::new();
        clear_anchor_cache();
        dir.write("test.log", b"hello\n");
        let result = load_text_meta(dir.root().to_str().unwrap(), "test.log", Some("BOGUS"));
        assert!(result.is_err());
    }

    // ── load_text_lines command tests ──

    #[test]
    fn test_load_text_lines_reads_first_page() {
        let dir = TempDir::new();
        clear_anchor_cache();
        dir.write("lines.txt", &sample_content());
        let payload = load_text_lines(dir.root().to_str().unwrap(), "lines.txt", 0, 3, None).unwrap();
        assert_eq!(payload.lines.len(), 3);
        assert_eq!(payload.lines[0], "first line of the file");
        assert_eq!(payload.lines[2], "third line with Data again");
        assert_eq!(payload.offset, 0);
    }

    #[test]
    fn test_load_text_lines_with_offset() {
        let dir = TempDir::new();
        clear_anchor_cache();
        dir.write("lines.txt", &sample_content());
        let payload = load_text_lines(dir.root().to_str().unwrap(), "lines.txt", 3, 2, None).unwrap();
        assert_eq!(payload.lines.len(), 2);
        assert_eq!(payload.lines[0], "fourth line nothing");
        assert_eq!(payload.lines[1], "fifth line data Data DATA");
        assert_eq!(payload.offset, 3);
    }

    #[test]
    fn test_load_text_lines_clamps_limit_min() {
        let dir = TempDir::new();
        clear_anchor_cache();
        dir.write("lines.txt", &sample_content());
        let payload = load_text_lines(dir.root().to_str().unwrap(), "lines.txt", 0, 0, None).unwrap();
        assert_eq!(payload.lines.len(), 1);
    }

    #[test]
    fn test_load_text_lines_clamps_limit_max() {
        let dir = TempDir::new();
        clear_anchor_cache();
        dir.write("lines.txt", &sample_content());
        let payload = load_text_lines(dir.root().to_str().unwrap(), "lines.txt", 0, 9999, None).unwrap();
        // All 6 lines, since we only have 6
        assert_eq!(payload.lines.len(), 6);
    }

    #[test]
    fn test_load_text_lines_offset_past_end_returns_empty() {
        let dir = TempDir::new();
        clear_anchor_cache();
        dir.write("lines.txt", &sample_content());
        let payload = load_text_lines(dir.root().to_str().unwrap(), "lines.txt", 9999, 5, None).unwrap();
        assert!(payload.lines.is_empty());
    }

    #[test]
    fn test_load_text_lines_missing_file() {
        let dir = TempDir::new();
        clear_anchor_cache();
        let result = load_text_lines(dir.root().to_str().unwrap(), "missing.txt", 0, 10, None);
        assert!(result.is_err());
    }

    #[test]
    fn test_load_text_lines_encoding_override_gbk() {
        let dir = TempDir::new();
        clear_anchor_cache();
        // GBK 编码的"你好\n"
        let gbk_bytes = [0xC4, 0xE3, 0xBA, 0xC3, 0x0A];
        dir.write("gbk.log", &gbk_bytes);
        let payload = load_text_lines(dir.root().to_str().unwrap(), "gbk.log", 0, 1, Some("GBK")).unwrap();
        assert_eq!(payload.lines.len(), 1);
        assert_eq!(payload.lines[0], "你好");
    }

    // 注意：UTF-16LE/UTF-16BE 等多字节编码在 anchor scanning 下不完全兼容
    // （memchr(b'\n') 扫描原始字节，而 UTF-16 中 0x0A 可能出现在字符中间）
    // 单字节编码（UTF-8, GBK 等）不受影响。UTF-16 文件应通过 BOM 自动检测。

    #[test]
    fn test_load_text_lines_empty_file() {
        let dir = TempDir::new();
        clear_anchor_cache();
        dir.write("empty.log", b"");
        let payload = load_text_lines(dir.root().to_str().unwrap(), "empty.log", 0, 10, None).unwrap();
        assert!(payload.lines.is_empty());
        assert_eq!(payload.total_lines, 0);
    }

    // ── search_text command tests ──

    #[test]
    fn test_search_lines_found() {
        let content = sample_content_with_trailing_newline();
        let result = search_lines(&content, UTF_8, "data", false, None, &mut |_, _| {}).unwrap();
        assert!(result.total_matches > 0, "should match 'data'");
    }

    #[test]
    fn test_search_lines_not_found() {
        let content = sample_content_with_trailing_newline();
        let result = search_lines(&content, UTF_8, "zzzzz", false, None, &mut |_, _| {}).unwrap();
        assert_eq!(result.total_matches, 0);
        assert!(result.matches.is_empty());
    }

    #[test]
    fn test_search_lines_case_sensitive() {
        let content = sample_content_with_trailing_newline();
        // "Data" (capital D) appears on line 2 and 4 (0-based)
        let result = search_lines(&content, UTF_8, "Data", true, None, &mut |_, _| {}).unwrap();
        assert_eq!(result.total_matches, 2, "Data matches line 2 and 4");
        for m in &result.matches {
            assert!(
                m.line == 2 || m.line == 4,
                "matches on lines 2 or 4, got {}",
                m.line
            );
        }
    }

    #[test]
    fn test_search_lines_case_insensitive() {
        let content = sample_content();
        // case_sensitive=false: "dAtA" matches: line1 "data", line2 "Data",
        // line4 "data"+"Data"+"DATA" = 5 (0-based)
        let result = search_lines(&content, UTF_8, "dAtA", false, None, &mut |_, _| {}).unwrap();
        assert_eq!(
            result.total_matches, 5,
            "case-insensitive matches 5 occurrences"
        );
    }

    #[test]
    fn test_search_lines_multiple_matches_per_line() {
        let content = b"in the beginning\nmiddle inline ending\n";
        let result = search_lines(content, UTF_8, "in", false, None, &mut |_, _| {}).unwrap();
        assert!(
            result.total_matches >= 4,
            "should find >=4 'in' matches, got {}",
            result.total_matches
        );
    }

    #[test]
    fn test_search_lines_escaped_dot() {
        let content = b"foo.bar\nfooxbar\n";
        // Escaped dot should only match literal dot
        let result = search_lines(content, UTF_8, "foo.bar", false, None, &mut |_, _| {}).unwrap();
        // regex::escape produces "foo\\.bar" which matches "foo.bar" but not "fooxbar"
        assert_eq!(
            result.total_matches, 1,
            "escaped dot should match literal dot only: {:?}",
            result.matches
        );
    }

    #[test]
    fn test_search_lines_empty_file() {
        let result = search_lines(b"", UTF_8, "test", false, None, &mut |_, _| {}).unwrap();
        assert_eq!(result.total_matches, 0);
    }

    #[test]
    fn test_search_lines_no_matches() {
        let content = b"abc\ndef\n";
        let result = search_lines(content, UTF_8, "zzz", false, None, &mut |_, _| {}).unwrap();
        assert_eq!(result.total_matches, 0);
    }

    #[test]
    fn test_search_lines_progress_callback_called() {
        // Content where every line contains "a" -> every line triggers the callback
        let content = b"a1\na2\na3\na4\na5\na6\na7\na8\na9\na10\n";
        let mut call_count = 0u64;
        let mut last_line = 0u64;
        let result = search_lines(content, UTF_8, "a", false, None, &mut |line, _| {
            call_count += 1;
            assert!(line >= 1, "line number should be >= 1, got {}", line);
            last_line = line;
        }).unwrap();
        assert_eq!(result.total_matches, 10, "every line matches 'a'");
        assert!(call_count > 0, "progress callback should be called at least once");
        assert_eq!(call_count, 10, "callback should be called for each of the 10 matching lines");
        assert_eq!(last_line, 10, "last line should be 10");
    }

    #[test]
    fn test_search_lines_cancellation() {
        let content: Vec<u8> = (0..100).map(|i| format!("line{}\n", i)).collect::<String>().into_bytes();
        let cancel = Arc::new(AtomicBool::new(true)); // immediately cancel
        let result = search_lines(&content, UTF_8, "line", false, Some(cancel), &mut |_, _| {}).unwrap();
        // After cancellation may find 0 or partial matches, should not crash
        assert!(result.total_matches <= 100);
    }

    #[test]
    fn test_search_lines_with_encoding() {
        let mut utf16_bytes = vec![0xFF, 0xFE]; // BOM
        for c in "hello\nworld\ndata\n".encode_utf16() {
            utf16_bytes.extend_from_slice(&c.to_le_bytes());
        }
        let result = search_lines(&utf16_bytes, encoding_rs::UTF_16LE, "data", false, None, &mut |_, _| {}).unwrap();
        assert_eq!(result.total_matches, 1, "should find 'data' in UTF-16LE content");
        if let Some(m) = result.matches.first() {
            assert_eq!(m.line, 2, "'data' is on line 2 (0-based)");
        }
    }

    // ── Integration: anchor cache reused across load calls ──

    #[test]
    fn test_text_store_cache_is_reused_across_commands() {
        let dir = TempDir::new();
        clear_anchor_cache();
        dir.write("shared.txt", b"a\nb\nc\n");

        let _meta = load_text_meta(dir.root().to_str().unwrap(), "shared.txt", None).unwrap();
        let _lines = load_text_lines(dir.root().to_str().unwrap(), "shared.txt", 0, 3, None).unwrap();
        // 搜索逻辑（search_lines）单独测；进度事件已随旧 search_text 命令移除（H1c）
        assert!(lock_recover(&ANCHOR_CACHE).contains_key(&format!("{}:{}", dir.root().to_str().unwrap(), "shared.txt")));
    }

    #[test]
    fn test_anchor_cache_isolation() {
        clear_anchor_cache();
        assert!(lock_recover(&ANCHOR_CACHE).is_empty());
    }
}
