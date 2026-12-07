use crate::domain::report::Report;
use std::path::{Path, PathBuf};

/// Load an archive (ZIP) or directory, cache its manifest, and return the report root path.
///
/// - If the path is a directory containing `report.json`, it reads the manifest directly.
/// - If the path is a ZIP file, it extracts the archive to a temp directory and reads the manifest.
///
/// The manifest is cached in `MANIFEST_CACHE` so subsequent `get_manifest` calls are instant.
#[tauri::command]
pub fn load_archive(path: &str) -> Result<String, String> {
    let p = Path::new(path);
    if !p.exists() {
        return Err(format!("路径不存在: {}", path));
    }

    if p.is_dir() {
        load_archive_from_dir(p)
    } else if p.is_file() {
        load_archive_from_zip(p)
    } else {
        Err(format!("不支持的路径类型: {}", path))
    }
}

/// Load from an already-extracted directory containing report.json.
fn load_archive_from_dir(dir: &Path) -> Result<String, String> {
    let report_path = dir.join("report.json");
    if !report_path.exists() {
        return Err(format!("目录中未找到 report.json: {}", dir.display()));
    }

    let content = std::fs::read_to_string(&report_path)
        .map_err(|e| format!("无法读取 report.json: {}", e))?;
    let report: Report = serde_json::from_str(&content)
        .map_err(|e| format!("解析 report.json 失败: {}", e))?;

    // Cache manifest
    if let Ok(canonical) = dir.canonicalize() {
        if let Ok(mut cache) = super::manifest_service::MANIFEST_CACHE.lock() {
            cache.insert(canonical.to_string_lossy().to_string(), report);
        }
    }

    Ok(dir.to_string_lossy().to_string())
}

/// Extract a ZIP archive to a temp directory and load the report.
fn load_archive_from_zip(zip_path: &Path) -> Result<String, String> {
    // Create a temp directory for extraction
    let temp_dir = create_temp_dir()?;

    // Extract using the existing decompress module
    super::decompress::decompress_file(
        zip_path.to_string_lossy().to_string(),
        temp_dir.to_string_lossy().to_string(),
    )?;

    // Find the report root: could be directly in temp_dir or in a subdirectory
    let report_root = find_report_root(&temp_dir)?;

    // Read and cache the manifest
    let report_path = report_root.join("report.json");
    let content = std::fs::read_to_string(&report_path)
        .map_err(|e| format!("无法读取 report.json: {}", e))?;
    let report: Report = serde_json::from_str(&content)
        .map_err(|e| format!("解析 report.json 失败: {}", e))?;

    if let Ok(canonical) = report_root.canonicalize() {
        if let Ok(mut cache) = super::manifest_service::MANIFEST_CACHE.lock() {
            cache.insert(canonical.to_string_lossy().to_string(), report);
        }
    }

    Ok(report_root.to_string_lossy().to_string())
}

/// Create a unique temp directory for archive extraction.
fn create_temp_dir() -> Result<PathBuf, String> {
    // 原子序号保证同进程内唯一：Windows 计时器粗粒度下纳秒可能撞号，两个并行的
    // load_archive 会因此共用同一个解压目录，互相看到对方写下的 report.json
    //（表现为 test_load_archive_from_zip_no_report_json_returns_error 偶发失败）。
    // 测试侧的 TempDir 早已用同一手法修过，这里是把同一修复补到生产侧。
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let base = std::env::temp_dir().join(format!(
        "hotech_archive_{}_{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|e| format!("时间错误: {}", e))?
            .as_nanos(),
        seq
    ));
    std::fs::create_dir_all(&base)
        .map_err(|e| format!("无法创建临时目录: {}", e))?;
    Ok(base)
}

/// Find the directory containing report.json within the extraction target.
/// Searches at most one level deep (direct children of root).
fn find_report_root(root: &Path) -> Result<PathBuf, String> {
    // Check if report.json is directly in root
    if root.join("report.json").exists() {
        return Ok(root.to_path_buf());
    }

    // Search immediate subdirectories
    let entries = std::fs::read_dir(root)
        .map_err(|e| format!("无法读取目录: {}", e))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("无法读取目录项: {}", e))?;
        let path = entry.path();
        if path.is_dir() && path.join("report.json").exists() {
            return Ok(path);
        }
    }

    Err("ZIP 中未找到包含 report.json 的目录".to_string())
}

// ── Tests ──

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    struct TempDir {
        path: PathBuf,
    }

    impl TempDir {
        fn new() -> Self {
            // 原子计数保证同进程内唯一：Windows 计时器粗粒度下纳秒可能撞号，
            // 并行测试曾因同名目录互相写 report.json 导致隔离破坏。
            static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
            let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "archive_test_{}_{}_{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap()
                    .as_nanos(),
                seq
            ));
            std::fs::create_dir_all(&dir).unwrap();
            TempDir { path: dir }
        }

        fn path(&self) -> &Path {
            &self.path
        }

        fn write_json(&self, relative: &str, content: &str) {
            let full = self.path.join(relative);
            if let Some(parent) = full.parent() {
                std::fs::create_dir_all(parent).unwrap();
            }
            std::fs::write(&full, content).unwrap();
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    fn sample_report_json() -> String {
        r#"{
            "config_name": "base-windows",
            "time": "2026-06-23T11:21:50+08:00",
            "total_seconds": 5.4561116,
            "summary": { "total": 8, "passed": 8, "failed": 0, "skipped": 0 },
            "sources": [
                {
                    "path": "system/sysinfo.json",
                    "module": "system-info",
                    "label": "系统信息",
                    "render": "json-table",
                    "badge": 0,
                    "duration": 0.0027258,
                    "summary": "OS: Windows 10 Enterprise"
                }
            ],
            "variables": {}
        }"#.to_string()
    }

    // ── Cycle 1: load_archive from directory ──

    #[test]
    fn test_load_archive_from_directory() {
        let dir = TempDir::new();
        dir.write_json("report.json", &sample_report_json());

        let result = load_archive(dir.path().to_str().unwrap()).unwrap();
        // Should return the directory path
        assert!(result.contains(dir.path().to_str().unwrap()));
    }

    #[test]
    fn test_load_archive_from_directory_caches_manifest() {
        let dir = TempDir::new();
        dir.write_json("report.json", &sample_report_json());

        load_archive(dir.path().to_str().unwrap()).unwrap();

        // Verify manifest is cached
        let canonical = std::path::Path::new(dir.path()).canonicalize().unwrap();
        let key = canonical.to_string_lossy().to_string();
        let cache = crate::application::lock::lock_recover(&crate::application::manifest_service::MANIFEST_CACHE);
        let cached = cache.get(&key);
        assert!(cached.is_some(), "load_archive should cache manifest");
        assert_eq!(cached.unwrap().config_name, "base-windows");
    }

    #[test]
    fn test_load_archive_from_directory_no_report_json_returns_error() {
        let dir = TempDir::new();
        let result = load_archive(dir.path().to_str().unwrap());
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("report.json"));
    }

    #[test]
    fn test_load_archive_nonexistent_path_returns_error() {
        let result = load_archive("Z:\\nonexistent_path_xyzzy");
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("不存在"));
    }

    // ── Cycle 2: load_archive from ZIP ──

    #[test]
    fn test_load_archive_from_zip_direct_report_json() {
        let dir = TempDir::new();
        let zip_path = dir.path().join("test.zip");
        let zip_file = std::fs::File::create(&zip_path).unwrap();
        let mut zip_writer = zip::ZipWriter::new(zip_file);
        zip_writer.start_file::<&str, ()>("report.json", Default::default()).unwrap();
        zip_writer.write_all(sample_report_json().as_bytes()).unwrap();
        zip_writer.finish().unwrap();

        let result = load_archive(zip_path.to_str().unwrap()).unwrap();
        // Should return a path to an extracted directory containing report.json
        let result_path = Path::new(&result);
        assert!(result_path.join("report.json").exists(), "extracted directory should contain report.json");
    }

    #[test]
    fn test_load_archive_from_zip_with_subdir() {
        let dir = TempDir::new();
        let zip_path = dir.path().join("test.zip");
        let zip_file = std::fs::File::create(&zip_path).unwrap();
        let mut zip_writer = zip::ZipWriter::new(zip_file);
        zip_writer.start_file::<&str, ()>("output/report.json", Default::default()).unwrap();
        zip_writer.write_all(sample_report_json().as_bytes()).unwrap();
        zip_writer.finish().unwrap();

        let result = load_archive(zip_path.to_str().unwrap()).unwrap();
        let result_path = Path::new(&result);
        assert!(result_path.join("report.json").exists(), "extracted subdirectory should contain report.json");
    }

    #[test]
    fn test_load_archive_from_zip_caches_manifest() {
        let dir = TempDir::new();
        let zip_path = dir.path().join("test.zip");
        let zip_file = std::fs::File::create(&zip_path).unwrap();
        let mut zip_writer = zip::ZipWriter::new(zip_file);
        zip_writer.start_file::<&str, ()>("report.json", Default::default()).unwrap();
        zip_writer.write_all(sample_report_json().as_bytes()).unwrap();
        zip_writer.finish().unwrap();

        let result = load_archive(zip_path.to_str().unwrap()).unwrap();
        let canonical = std::path::Path::new(&result).canonicalize().unwrap();
        let key = canonical.to_string_lossy().to_string();
        let cache = crate::application::lock::lock_recover(&crate::application::manifest_service::MANIFEST_CACHE);
        let cached = cache.get(&key);
        assert!(cached.is_some(), "load_archive from zip should cache manifest");
        assert_eq!(cached.unwrap().config_name, "base-windows");
    }

    #[test]
    fn test_load_archive_from_zip_no_report_json_returns_error() {
        let dir = TempDir::new();
        let zip_path = dir.path().join("empty.zip");
        let zip_file = std::fs::File::create(&zip_path).unwrap();
        let mut zip_writer = zip::ZipWriter::new(zip_file);
        zip_writer.start_file::<&str, ()>("some_file.txt", Default::default()).unwrap();
        zip_writer.write_all(b"hello").unwrap();
        zip_writer.finish().unwrap();

        let result = load_archive(zip_path.to_str().unwrap());
        assert!(result.is_err());
    }

    #[test]
    fn test_load_archive_invalid_zip_returns_error() {
        let dir = TempDir::new();
        let fake_zip = dir.path().join("fake.zip");
        std::fs::write(&fake_zip, b"not a zip file at all").unwrap();

        let result = load_archive(fake_zip.to_str().unwrap());
        assert!(result.is_err());
    }

    // ── Cycle 3: find_report_root ──

    #[test]
    fn test_find_report_root_direct() {
        let dir = TempDir::new();
        dir.write_json("report.json", &sample_report_json());

        let root = find_report_root(dir.path()).unwrap();
        assert_eq!(root, dir.path());
    }

    #[test]
    fn test_find_report_root_in_subdir() {
        let dir = TempDir::new();
        dir.write_json("sub/report.json", &sample_report_json());

        let root = find_report_root(dir.path()).unwrap();
        assert_eq!(root, dir.path().join("sub"));
    }

    #[test]
    fn test_find_report_root_not_found() {
        let dir = TempDir::new();
        dir.write_json("some_file.txt", "hello");

        let result = find_report_root(dir.path());
        assert!(result.is_err());
        assert!(result.unwrap_err().contains("report.json"));
    }
}
