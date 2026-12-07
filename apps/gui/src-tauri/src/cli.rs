//! 启动时从命令行读取待打开的归档路径（与拖入 zip 相同流程）。

/// 支持：
/// - `--path <路径>` / `-p <路径>`
/// - `--path=<路径>`
/// - 首个非 `-` 开头的参数作为路径（例如 `winir-analyzer /path/to/pkg.zip`）
pub fn parse_launch_archive_from_args() -> Option<String> {
    parse_launch_archive(std::env::args().collect())
}

fn parse_launch_archive(args: Vec<String>) -> Option<String> {
    let mut i = 1usize;
    while i < args.len() {
        let a = &args[i];
        if a == "--" {
            i += 1;
            continue;
        }
        if a == "-p" || a == "--path" {
            return args.get(i + 1).filter(|s| !s.is_empty()).cloned();
        }
        if let Some(rest) = a.strip_prefix("--path=") {
            if !rest.is_empty() {
                return Some(rest.to_string());
            }
            i += 1;
            continue;
        }
        if !a.starts_with('-') {
            return Some(a.clone());
        }
        i += 1;
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn argv(prog: &str, rest: &[&str]) -> Vec<String> {
        std::iter::once(prog.to_string())
            .chain(rest.iter().copied().map(String::from))
            .collect()
    }

    #[test]
    fn positional_path() {
        assert_eq!(
            parse_launch_archive(argv("app", &["/tmp/a.zip"])),
            Some("/tmp/a.zip".into())
        );
    }

    #[test]
    fn dash_p() {
        assert_eq!(
            parse_launch_archive(argv("app", &["-p", "/x.zip"])),
            Some("/x.zip".into())
        );
    }

    #[test]
    fn long_equals_form() {
        assert_eq!(
            parse_launch_archive(argv("app", &["--path=/y.zip"])),
            Some("/y.zip".into())
        );
    }

    #[test]
    fn only_flags_yields_none() {
        assert_eq!(parse_launch_archive(argv("app", &["-x", "-y"])), None);
    }
}
