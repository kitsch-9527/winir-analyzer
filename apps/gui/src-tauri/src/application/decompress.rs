use std::fs::File;
use std::io;
use std::path::Path;

/// 解压归档到目标目录（当前仅支持 ZIP；Rust 侧直接用 std::fs，不依赖前端 fs 插件权限）。
/// **内部函数**：由 archive_service::load_archive 调用（2026-10-02 起不再注册为命令，前端零调用）。
pub fn decompress_file(file_path: String, target_dir: String) -> Result<(), String> {
    let src = Path::new(&file_path);
    let ext = src
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    if ext != "zip" {
        return Err(format!(
            "当前仅支持 .zip 归档，请选择 zip 文件（收到扩展名: \"{}\"）",
            if ext.is_empty() { "无" } else { ext.as_str() }
        ));
    }

    let base = Path::new(&target_dir);
    std::fs::create_dir_all(base).map_err(|e| format!("无法创建解压目录: {}", e))?;

    let file = File::open(src).map_err(|e| format!("无法打开归档文件: {}", e))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("不是有效的 ZIP 文件: {}", e))?;

    for i in 0..archive.len() {
        let mut file = match archive.by_index(i) {
            Ok(f) => f,
            Err(e) => {
                eprintln!("Warning: failed to access file at index {}: {}", i, e);
                continue;
            }
        };

        let output = base.join(file.mangled_name());

        if file.is_dir() {
            if let Err(e) = std::fs::create_dir_all(&output) {
                eprintln!("Warning: failed to create directory {:?}: {}", output, e);
            }
        } else {
            if let Some(parent) = output.parent() {
                if !parent.exists() {
                    if let Err(e) = std::fs::create_dir_all(parent) {
                        eprintln!(
                            "Warning: failed to create parent directory {:?}: {}",
                            parent, e
                        );
                        continue;
                    }
                }
            }
            match std::fs::File::create(&output) {
                Ok(mut outfile) => {
                    if let Err(e) = io::copy(&mut file, &mut outfile) {
                        eprintln!(
                            "Warning: failed to copy file contents to {:?}: {}",
                            output, e
                        );
                    }
                }
                Err(e) => {
                    eprintln!("Warning: failed to create output file {:?}: {}", output, e);
                }
            }
        }
    }

    Ok(())
}
