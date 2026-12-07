//! SQLite 单元格值解码（判定链）。纯函数：零 IO、零数据库驱动依赖（C7，
//! 由 tests/arch_purity.rs 门禁固化）。
//!
//! 判定链顺序是**长度优先**——不是随意选的，三个反证行见 `docs/adr/0005`。
//! 形态（确定）与推测语义（低置信）的分界见 `CONTEXT.md`「SQLite 值解码相关」。
//! 设计契约见 `docs/superpowers/specs/2026-09-20-sqlite-value-decoding-design.md`。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// BLOB 原始字节随分页下发的上限。超出则 `raw_truncated = true`（设计稿 D3）。
pub const RAW_CAP: usize = 256;

/// 域内值。数据库驱动的值类型 → 本类型的转换在 application 层，
/// 因为 domain 不持有任何驱动类型（C7，tests/arch_purity.rs 有门禁）。
#[derive(Debug, Clone, PartialEq)]
pub enum RawValue {
    Null,
    Integer(i64),
    Real(f64),
    Text(String),
    Blob(Vec<u8>),
}

/// 单元格解码结果（过线类型）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export)]
pub struct SqliteCell {
    /// 存储类别（**值级** `typeof()`）：null | integer | real | text | blob。
    /// 注意与列的**声明类型**（`SqliteQueryResult::column_types`）不是一回事。
    pub storage: String,
    /// 值形态（**结构判据，确定**）：null | integer | real | text | empty | u32 | u64 | nul-text | json | hexdump
    pub form: String,
    /// 主显示文本，**单元格友好**：json 已压成单行；hexdump 只给「二进制 (N 字节)」
    pub display: String,
    /// 推测语义（**低置信**，UI 必须标注为推测）：unix-seconds | filetime | bool
    pub hints: Vec<String>,
    /// BLOB 字节数（非 BLOB 为 0）
    pub byte_len: i64,
    /// BLOB 原始字节 hex（小写、空格分隔、≤ RAW_CAP 字节）；非 BLOB 为 None
    pub raw_hex: Option<String>,
    pub raw_truncated: bool,
}

/// 纯函数：把一个值解成单元格。全函数——末尾必有兜底，**从不回答「未知」**。
pub fn decode_cell(v: &RawValue) -> SqliteCell {
    match v {
        RawValue::Null => plain("null", "null", String::new()),
        RawValue::Integer(i) => plain("integer", "integer", i.to_string()),
        RawValue::Real(f) => plain("real", "real", f.to_string()),
        RawValue::Text(s) => plain("text", "text", escape_controls(s)),
        RawValue::Blob(b) => decode_blob(b),
    }
}

fn plain(storage: &str, form: &str, display: String) -> SqliteCell {
    SqliteCell {
        storage: storage.to_string(),
        form: form.to_string(),
        display,
        hints: Vec::new(),
        byte_len: 0,
        raw_hex: None,
        raw_truncated: false,
    }
}

fn decode_blob(b: &[u8]) -> SqliteCell {
    let mut c = plain("blob", "", String::new());
    c.byte_len = b.len() as i64;
    c.raw_hex = Some(hex_spaced(&b[..b.len().min(RAW_CAP)]));
    c.raw_truncated = b.len() > RAW_CAP;

    if b.is_empty() {
        c.form = "empty".into();
        return c;
    }

    // 火绒约定：全 NUL（非 4/8 字节）表示「未设置」。
    // 4/8 字节的全 NUL 会先被下面的长度分支吃掉，读成整数 0——见 ADR-0005 的已知限制。
    if b.len() != 4 && b.len() != 8 && b.iter().all(|&x| x == 0) {
        c.form = "empty".into();
        c.display = "(空)".into();
        return c;
    }

    // ── 长度优先：这一步的顺序是样本逼出来的，不要改成「文本优先」──
    if b.len() == 4 {
        let v = u32::from_le_bytes([b[0], b[1], b[2], b[3]]) as u64;
        c.form = "u32".into();
        c.display = v.to_string();
        push_int_hints(&mut c.hints, v, 4);
        return c;
    }
    if b.len() == 8 {
        let mut arr = [0u8; 8];
        arr.copy_from_slice(b);
        let v = u64::from_le_bytes(arr);
        c.form = "u64".into();
        c.display = v.to_string();
        push_int_hints(&mut c.hints, v, 8);
        return c;
    }

    // ── NUL 结尾：这是产品的字符串约定，因此**不要求可打印**（控制字符转义显示即可）──
    if b.ends_with(&[0]) {
        let mut n = b.len();
        while n > 0 && b[n - 1] == 0 {
            n -= 1;
        }
        let body = &b[..n];
        if body.is_empty() {
            c.form = "empty".into();
            c.display = "(空)".into();
            return c;
        }
        if let Ok(s) = std::str::from_utf8(body) {
            if let Ok(j) = serde_json::from_str::<serde_json::Value>(s) {
                c.form = "json".into();
                c.display = j.to_string(); // 压成单行（设计稿 D9）
                return c;
            }
            c.form = "nul-text".into();
            c.display = escape_controls(s);
            return c;
        }
        c.form = "hexdump".into();
        c.display = format!("二进制 ({} 字节)", b.len());
        return c;
    }

    // ── 无 NUL 结尾：缺少「产品约定」这层证据，所以**要求全部可打印**才认作文本。
    // 这条是旧行为的兼容（旧实现把合法 UTF-8 的 BLOB 直接当字符串，例如 b"hello world"），
    // 且不会动摇 ADR-0005 的三行反证——那些字节里都含 NUL 或控制字符。
    if let Ok(s) = std::str::from_utf8(b) {
        if !s.is_empty() && s.chars().all(is_plain_text_char) {
            if let Ok(j) = serde_json::from_str::<serde_json::Value>(s) {
                c.form = "json".into();
                c.display = j.to_string();
                return c;
            }
            c.form = "text".into();
            c.display = s.to_string();
            return c;
        }
    }

    c.form = "hexdump".into();
    c.display = format!("二进制 ({} 字节)", b.len());
    c
}

/// 可打印判据：C0 与 DEL 之外都算；允许 \t \n \r（合法空白）。
fn is_plain_text_char(ch: char) -> bool {
    match ch {
        '\t' | '\n' | '\r' => true,
        c => (c as u32) >= 0x20 && (c as u32) != 0x7f,
    }
}

/// 值域判据。**只产出推测，不改 display**（设计稿 D4 / §4）。
fn push_int_hints(hints: &mut Vec<String>, v: u64, width: usize) {
    if width == 4 && v <= 1 {
        hints.push("bool".into());
    }
    if (1_500_000_000..2_000_000_000).contains(&v) {
        hints.push("unix-seconds".into());
    }
    if width == 8 && (130_000_000_000_000_000..140_000_000_000_000_000).contains(&v) {
        hints.push("filetime".into());
    }
}

/// 控制字符转义显示（`HipsConfig-format-reference.md` §8 第 4 条的**后半句**）。
/// 保留 \t \n \r——它们是合法空白；其余 C0 与 DEL 转成 \xNN，避免「隐形值」：
/// 那正是本次要修的原缺陷。
fn escape_controls(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\t' | '\n' | '\r' => out.push(ch),
            c if (c as u32) < 0x20 || c as u32 == 0x7f => {
                out.push_str(&format!("\\x{:02x}", c as u32));
            }
            c => out.push(c),
        }
    }
    out
}

fn hex_spaced(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|b| format!("{:02x}", b))
        .collect::<Vec<_>>()
        .join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn empty_forms() {
        assert_eq!(decode_cell(&RawValue::Blob(vec![])).form, "empty");
        let one_nul = decode_cell(&RawValue::Blob(vec![0]));
        assert_eq!(one_nul.form, "empty");
        assert_eq!(one_nul.display, "(空)");
    }

    /// ADR-0005 的已知限制：4 字节的 NUL 填充短字符串会被读成整数。
    /// 本测试存在的意义是**防止后人「好心」改成文本优先**。
    #[test]
    fn length_first_is_deliberate() {
        let a = decode_cell(&RawValue::Blob(vec![0x41, 0, 0, 0]));
        assert_eq!(a.form, "u32");
        assert_eq!(a.display, "65");
    }

    /// ADR-0005 的两个反证行：文本优先会把它们读成 "Z" 与 "=\r"。
    #[test]
    fn text_first_would_break_real_rows() {
        assert_eq!(decode_cell(&RawValue::Blob(vec![0x5a, 0, 0, 0])).display, "90");
        assert_eq!(
            decode_cell(&RawValue::Blob(vec![0x3d, 0x0d, 0, 0])).display,
            "3389"
        );
    }

    #[test]
    fn hints_do_not_overwrite_display() {
        let c = decode_cell(&RawValue::Blob(1_789_612_698u64.to_le_bytes().to_vec()));
        assert_eq!(c.form, "u64");
        assert_eq!(c.display, "1789612698");
        assert_eq!(c.hints, vec!["unix-seconds"]);

        let ft = decode_cell(&RawValue::Blob(134_340_865_729_190_000u64.to_le_bytes().to_vec()));
        assert_eq!(ft.display, "134340865729190000");
        assert_eq!(ft.hints, vec!["filetime"]);
    }

    #[test]
    fn raw_hex_is_capped() {
        let small = decode_cell(&RawValue::Blob(vec![1, 2, 3]));
        assert_eq!(small.raw_hex.as_deref(), Some("01 02 03"));
        assert!(!small.raw_truncated);

        let big = decode_cell(&RawValue::Blob(vec![0xff; RAW_CAP + 1]));
        assert_eq!(big.raw_hex.as_deref().unwrap().split(' ').count(), RAW_CAP);
        assert!(big.raw_truncated);
    }

    #[test]
    fn json_is_compacted_to_one_line() {
        // 注意：样例必须 **长于 8 字节**——恰好 4/8 字节会被「长度优先」读成整数
        // （ADR-0005 的已知限制，另一面见 short_json_is_read_as_integer）。
        let simple = vec![b'{', b'"', b'a', b'b', b'"', b':', b'1', b'}', 0]; // 9 字节
        let compacted = decode_cell(&RawValue::Blob(simple));
        assert_eq!(compacted.form, "json");
        assert_eq!(compacted.display, r#"{"ab":1}"#);

        let pretty = vec![b'{', 10, b' ', b' ', b'"', b'a', b'"', b':', b' ', b'1', 10, b'}', 0];
        let c = decode_cell(&RawValue::Blob(pretty));
        assert_eq!(c.form, "json");
        assert_eq!(c.display, r#"{"a":1}"#);
        assert!(!c.display.contains('\n'));
    }

    #[test]
    fn control_chars_are_escaped_not_invisible() {
        let c = decode_cell(&RawValue::Blob(vec![0x01, 0, 0, 0, 0]));
        assert_eq!(c.form, "nul-text");
        assert_eq!(c.display, r"\x01");
        assert_eq!(
            decode_cell(&RawValue::Text("a\u{1}b".into())).display,
            r"a\x01b"
        );
        assert_eq!(
            decode_cell(&RawValue::Text("a\tb\nc".into())).display,
            "a\tb\nc"
        );
    }

    /// 已知限制的另一面：**恰好 8 字节**的短 JSON 会被读成整数。
    /// config.db 的字符串/JSON 全 ≥11 字节，所以样本无此形态；这条防后人误改。
    #[test]
    fn short_json_is_read_as_integer() {
        let c = decode_cell(&RawValue::Blob(vec![b'{', b'"', b'a', b'"', b':', b'1', b'}', 0]));
        assert_eq!(c.form, "u64");
    }

    /// 兼容旧行为：无 NUL 结尾的纯文本 BLOB 仍是文本，不是 hexdump。
    /// （config.db 的字符串都是 NUL 结尾；这条覆盖的是通用 .db。）
    #[test]
    fn plain_utf8_blob_without_nul_is_text() {
        let c = decode_cell(&RawValue::Blob(b"hello world".to_vec()));
        assert_eq!(c.storage, "blob");
        assert_eq!(c.form, "text");
        assert_eq!(c.display, "hello world");
    }

    #[test]
    fn binary_without_nul_still_hexdumps() {
        let c = decode_cell(&RawValue::Blob(vec![0, 1, 2, 0xff, 0xfe]));
        assert_eq!(c.form, "hexdump");
        assert_eq!(c.display, "二进制 (5 字节)");
    }

    #[test]
    fn storage_classes_are_value_level() {
        assert_eq!(decode_cell(&RawValue::Integer(7)).storage, "integer");
        assert_eq!(decode_cell(&RawValue::Real(1.5)).storage, "real");
        assert_eq!(decode_cell(&RawValue::Text("x".into())).storage, "text");
        assert_eq!(decode_cell(&RawValue::Null).storage, "null");
    }
}
