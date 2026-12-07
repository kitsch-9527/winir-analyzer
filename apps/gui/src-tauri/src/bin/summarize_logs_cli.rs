//! CLI for Flutter (and other hosts): print `LogSummaryPayload` as one JSON line to stdout.
//! Build: `cargo build --release -p winir-analyzer --bin hotech_summarize_logs`
//! Usage: `hotech_summarize_logs <extracted_root_dir>`

fn main() {
    let code = match run() {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("{}", e);
            1
        }
    };
    std::process::exit(code);
}

fn run() -> Result<(), String> {
    let root = std::env::args()
        .nth(1)
        .ok_or_else(|| "用法: hotech_summarize_logs <解压根目录>".to_string())?;
    let payload = hotech_analyzer_ui_lib::log_summary::summarize_logs_sync(root)?;
    let json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    println!("{}", json);
    Ok(())
}
