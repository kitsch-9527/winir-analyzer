// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// R47c：mimalloc 全局分配器——管线 render/extract 在进程内是 12 线程分配
// 密集型负载，上游 evet A/B 实测 wall −20%/CPU −20.6%（perf-run/cold-bench.md）。
#[global_allocator]
static GLOBAL_ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() {
    hotech_analyzer_ui_lib::run()
}
