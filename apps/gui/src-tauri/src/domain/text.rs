use ts_rs::TS;

/// 稀疏锚点：记录第 N 行的字节偏移量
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
        if self.file_size == 0 {
            return 0;
        }
        // 用已有锚点计算实际平均行宽
        // 如果锚点 > 1，用真实数据算；否则按 80 字节估算
        if self.anchors.len() >= 2 {
            // 安全性：上方已断言 anchors.len() >= 2，last() 必命中。
            let last = self.anchors.last().expect("anchors.len() >= 2 已在上一步断言");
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

/// Metadata about a text file.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, TS)]
#[ts(export)]
pub struct TextMeta {
    pub total_lines: u64,
    pub total_bytes: u64,
    pub encoding: String,
    /// chardetng 置信度 0-100
    pub encoding_confidence: u8,
    /// total_lines 是否为估算
    pub estimated_lines: bool,
}

/// A single match range within a line.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, TS)]
#[ts(export)]
pub struct TextMatch {
    pub line: u64,
    pub col_start: u32,
    pub col_end: u32,
}

/// Result of a search query across a text file.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, TS)]
#[ts(export)]
pub struct TextSearchResult {
    pub matches: Vec<TextMatch>,
    pub total_matches: u64,
}

/// A page of text lines, loaded lazily.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, TS)]
#[ts(export)]
pub struct TextLinesPayload {
    pub lines: Vec<String>,
    pub total_lines: u64,
    pub offset: u64,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// TB1: TextMeta roundtrip serialization.
    #[test]
    fn test_text_meta_roundtrip() {
        let meta = TextMeta {
            total_lines: 1024,
            total_bytes: 65536,
            encoding: "UTF-8".into(),
            encoding_confidence: 100,
            estimated_lines: false,
        };
        // 安全性：TextMeta 字段全为数值/字符串，serde 序列化不可能失败。
        let json =
            serde_json::to_string(&meta).expect("TextMeta 序列化不可能失败：字段均为基础类型");
        assert!(json.contains(r#""total_lines":1024"#));
        assert!(json.contains(r#""total_bytes":65536"#));
        assert!(json.contains(r#""encoding":"UTF-8""#));

        let deserialized: TextMeta = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(deserialized, meta);
    }

    /// TB1: TextMeta with zero values roundtrips correctly.
    #[test]
    fn test_text_meta_zero_values() {
        let meta = TextMeta {
            total_lines: 0,
            total_bytes: 0,
            encoding: "ASCII".into(),
            encoding_confidence: 0,
            estimated_lines: false,
        };
        let json = serde_json::to_string(&meta).expect("serialize");
        let deserialized: TextMeta = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(deserialized, meta);
    }

    /// TB1: TextMatch roundtrip serialization.
    #[test]
    fn test_text_match_roundtrip() {
        let m = TextMatch {
            line: 42,
            col_start: 10,
            col_end: 25,
        };
        let json = serde_json::to_string(&m).expect("serialize");
        assert!(json.contains(r#""line":42"#));
        assert!(json.contains(r#""col_start":10"#));
        assert!(json.contains(r#""col_end":25"#));

        let deserialized: TextMatch = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(deserialized, m);
    }

    /// TB1: TextSearchResult with no matches.
    #[test]
    fn test_text_search_result_empty() {
        let result = TextSearchResult {
            matches: vec![],
            total_matches: 0,
        };
        let json = serde_json::to_string(&result).expect("serialize");
        assert!(json.contains(r#""total_matches":0"#));
        assert!(json.contains(r#""matches":[]"#));

        let deserialized: TextSearchResult = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(deserialized, result);
    }

    /// TB1: TextSearchResult with multiple matches.
    #[test]
    fn test_text_search_result_multiple_matches() {
        let result = TextSearchResult {
            matches: vec![
                TextMatch { line: 1, col_start: 0, col_end: 5 },
                TextMatch { line: 3, col_start: 10, col_end: 15 },
                TextMatch { line: 7, col_start: 100, col_end: 120 },
            ],
            total_matches: 3,
        };
        let json = serde_json::to_string(&result).expect("serialize");
        let deserialized: TextSearchResult = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(deserialized, result);
    }

    /// TB1: TextLinesPayload roundtrip serialization.
    #[test]
    fn test_text_lines_payload_roundtrip() {
        let payload = TextLinesPayload {
            lines: vec![
                "first line".into(),
                "second line".into(),
                "third line".into(),
            ],
            total_lines: 100,
            offset: 0,
        };
        let json = serde_json::to_string(&payload).expect("serialize");
        assert!(json.contains(r#""total_lines":100"#));
        assert!(json.contains(r#""offset":0"#));
        assert!(json.contains(r#""first line""#));

        let deserialized: TextLinesPayload = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(deserialized, payload);
    }

    /// TB1: TextLinesPayload with empty lines array.
    #[test]
    fn test_text_lines_payload_empty() {
        let payload = TextLinesPayload {
            lines: vec![],
            total_lines: 0,
            offset: 0,
        };
        let json = serde_json::to_string(&payload).expect("serialize");
        let deserialized: TextLinesPayload = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(deserialized, payload);
    }

    /// TB1: TextLinesPayload with non-zero offset.
    #[test]
    fn test_text_lines_payload_with_offset() {
        let payload = TextLinesPayload {
            lines: vec!["line at offset".into()],
            total_lines: 100,
            offset: 50,
        };
        let json = serde_json::to_string(&payload).expect("serialize");
        assert!(json.contains(r#""offset":50"#));
        let deserialized: TextLinesPayload = serde_json::from_str(&json).expect("deserialize");
        assert_eq!(deserialized, payload);
    }

    /// TB1: Full roundtrip: serialize then deserialize maintains all field types.
    #[test]
    fn test_full_types_roundtrip() {
        let meta = TextMeta {
            total_lines: u64::MAX,
            total_bytes: 0,
            encoding: "UTF-16LE".into(),
            encoding_confidence: 100,
            estimated_lines: true,
        };
        let meta_json = serde_json::to_string(&meta).expect("serialize");
        let meta_back: TextMeta = serde_json::from_str(&meta_json).expect("deserialize");
        assert_eq!(meta, meta_back);

        let tm = TextMatch {
            line: u64::MAX,
            col_start: u32::MAX,
            col_end: 0,
        };
        let tm_json = serde_json::to_string(&tm).expect("serialize");
        let tm_back: TextMatch = serde_json::from_str(&tm_json).expect("deserialize");
        assert_eq!(tm, tm_back);
    }

    /// AnchoredIndex: new() creates anchor at line 0.
    #[test]
    fn test_anchored_index_new_has_anchor_zero() {
        let idx = AnchoredIndex::new(100);
        assert_eq!(idx.anchors.len(), 1);
        assert_eq!(idx.anchors[0].line, 0);
        assert_eq!(idx.anchors[0].byte_offset, 0);
        assert_eq!(idx.anchor_interval, 1000);
    }

    /// AnchoredIndex: estimated_total_lines for empty file.
    #[test]
    fn test_anchored_index_estimated_lines_empty() {
        let idx = AnchoredIndex::new(80000);
        // 80000 / 80 = 1000
        assert_eq!(idx.estimated_total_lines(), 1000);
        assert!(idx.is_estimated());
    }

    /// AnchoredIndex: estimated_total_lines with real anchors.
    #[test]
    fn test_anchored_index_estimated_lines_with_anchors() {
        let mut idx = AnchoredIndex::new(80000);
        idx.anchors.push(SparseAnchor { line: 500, byte_offset: 40000 });
        // 40000/500 = 80 bytes per line, 80000/80 = 1000
        assert_eq!(idx.estimated_total_lines(), 1000);
    }

    /// AnchoredIndex: empty file returns 0 lines.
    #[test]
    fn test_anchored_index_empty_file() {
        let idx = AnchoredIndex::new(0);
        assert_eq!(idx.estimated_total_lines(), 0);
    }

    /// SparseAnchor: roundtrip serialization.
    #[test]
    fn test_sparse_anchor_roundtrip() {
        let anchor = SparseAnchor { line: 5000, byte_offset: 400000 };
        let json = serde_json::to_string(&anchor).unwrap();
        let back: SparseAnchor = serde_json::from_str(&json).unwrap();
        assert_eq!(back, anchor);
    }

    /// TextMeta: new fields roundtrip correctly.
    #[test]
    fn test_text_meta_new_fields_roundtrip() {
        let meta = TextMeta {
            total_lines: 1000,
            total_bytes: 80000,
            encoding: "GBK".into(),
            encoding_confidence: 85,
            estimated_lines: true,
        };
        let json = serde_json::to_string(&meta).unwrap();
        assert!(json.contains(r#""encoding_confidence":85"#));
        assert!(json.contains(r#""estimated_lines":true"#));
        let back: TextMeta = serde_json::from_str(&json).unwrap();
        assert_eq!(back.encoding_confidence, 85);
        assert_eq!(back.estimated_lines, true);
    }
}
