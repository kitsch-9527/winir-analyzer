mod check;
mod manifest;

use check::{AllCheckResults, DataStatus, FileStatus};
use comfy_table::{
    modifiers::UTF8_ROUND_CORNERS,
    presets::UTF8_FULL,
    Cell, CellAlignment, Color, ContentArrangement, Table,
};
use manifest::{load_report, Report, ReportSource};
use std::path::Path;
use std::collections::HashMap;

// ── Entry point ──

fn main() {
    let args: Vec<String> = std::env::args().collect();

    let dir = match parse_args(&args) {
        Ok(d) => d,
        Err(e) => {
            eprintln!("{}", e);
            eprintln!("用法: render-verify <报告目录>");
            std::process::exit(1);
        }
    };

    let dir_path = Path::new(&dir);
    if !dir_path.exists() {
        eprintln!("❌ 路径不存在: {}", dir);
        std::process::exit(1);
    }

    let report = match load_report(dir_path) {
        Ok(r) => r,
        Err(e) => {
            eprintln!("❌ 加载报告失败: {}", e);
            std::process::exit(1);
        }
    };

    let results = check::run_all_checks(&report, dir_path);

    print_results(&report, &results);
    std::process::exit(if results.failed_sources == 0 { 0 } else { 1 });
}

// ── CLI arg parsing ──

fn parse_args(args: &[String]) -> Result<String, String> {
    if args.len() < 2 {
        return Err("缺少参数: 请指定报告目录".into());
    }

    let dir = &args[1];
    if dir.starts_with('-') {
        return Err(format!("未知选项: {}", dir));
    }

    Ok(dir.clone())
}

// ── Output formatting ──

fn print_results(report: &Report, results: &AllCheckResults) {
    println!();
    println!("{}", "═".repeat(72));
    println!("  📋 表单渲染验证报告");
    println!("{}", "═".repeat(72));
    println!();

    // ── Source verification table ──
    println!("{}", "▸ 逐源验证");
    println!("{}", "─".repeat(72));

    let mut table = Table::new();
    table
        .load_preset(UTF8_FULL)
        .apply_modifier(UTF8_ROUND_CORNERS)
        .set_content_arrangement(ContentArrangement::Dynamic)
        .set_header(vec![
            Cell::new("#").set_alignment(CellAlignment::Right),
            Cell::new("路径"),
            Cell::new("Module"),
            Cell::new("Render"),
            Cell::new("Badge"),
            Cell::new("文件"),
            Cell::new("数据"),
        ]);

    for src in &results.sources {
        let file_cell = styled_cell(src.file_status.symbol(), color_for_file(&src.file_status));
        let data_cell = styled_cell(
            &format!("{} {}", src.data_status.symbol(), src.data_status.detail()),
            color_for_data(&src.data_status),
        );

        table.add_row(vec![
            Cell::new(&src.index.to_string()).set_alignment(CellAlignment::Right),
            Cell::new(&src.path),
            Cell::new(&src.module),
            Cell::new(&src.render),
            Cell::new(&src.badge.to_string()).set_alignment(CellAlignment::Center),
            file_cell,
            data_cell,
        ]);
    }

    println!("{table}");
    println!();

    // ── Menu tree (GUI format) ──
    println!("{}", "▸ 菜单树 (GUI 渲染格式)");
    println!("{}", "─".repeat(72));
    render_menu_tree(report);
    println!();

    // ── Menu checks ──
    println!("{}", "▸ 菜单列表验证");
    println!("{}", "─".repeat(72));
    print_menu_item("Tab 分组", &results.menu.tab_grouping);
    print_menu_item("Label 非空", &results.menu.label_non_empty);
    print_menu_item("Badge 一致性", &results.menu.badge_consistency);
    print_menu_item("Render 映射", &results.menu.render_mapping);
    print_menu_item("默认选中", &results.menu.default_selection);
    print_menu_item("菜单顺序", &results.menu.menu_order);
    println!();

    // ── Summary ──
    println!("{}", "═".repeat(72));
    println!("  📊 汇总");
    println!("{}", "─".repeat(72));

    let menu_all_pass = results.menu.tab_grouping.passed
        && results.menu.label_non_empty.passed
        && results.menu.badge_consistency.passed
        && results.menu.render_mapping.passed
        && results.menu.default_selection.passed
        && results.menu.menu_order.passed;

    println!(
        "  菜单验证: {}",
        if menu_all_pass {
            "✅ 全部通过"
        } else {
            "❌ 有失败项"
        }
    );
    println!(
        "  数据验证: {}/{} 通过, {} 失败",
        results.passed_sources, results.total_sources, results.failed_sources
    );

    let overall = menu_all_pass && results.failed_sources == 0;
    println!();
    if overall {
        println!("  🎉 整体结果: ✅ 验证通过");
    } else {
        println!("  ❌ 整体结果: ❌ 验证失败");
    }
    println!("{}", "═".repeat(72));
    println!();
}

// ── Menu tree rendering (matches GUI TabBar layout) ──

#[derive(Debug)]
struct MenuGroup {
    label: String,
    module: String,
    badge_sum: i32,
    items: Vec<Menultem>,
}

#[derive(Debug)]
struct Menultem {
    path: String,
    badge: i32,
}

fn render_menu_tree(report: &Report) {
    if report.sources.is_empty() {
        println!("  (无 source)");
        return;
    }

    // Separate sources: GUI-visible (has label) vs CLI-only (no label)
    let visible: Vec<&ReportSource> = report.sources.iter().filter(|s| !s.label.is_empty()).collect();
    let hidden: Vec<&ReportSource> = report.sources.iter().filter(|s| s.label.is_empty() && !s.path.is_empty()).collect();

    // ── Section A: GUI-visible groups (exact GUI TabBar match) ──
    if !visible.is_empty() {
        let mut groups: HashMap<String, MenuGroup> = HashMap::new();
        let mut order: Vec<String> = Vec::new();

        for src in &visible {
            let key = format!("{}::{}", src.module, src.label);
            if !groups.contains_key(&key) {
                order.push(key.clone());
                groups.insert(
                    key.clone(),
                    MenuGroup {
                        label: src.label.clone(),
                        module: src.module.clone(),
                        badge_sum: 0,
                        items: Vec::new(),
                    },
                );
            }
            let group = groups.get_mut(&key).unwrap();
            group.badge_sum += src.badge.max(0);
            group.items.push(Menultem {
                path: src.path.clone(),
                badge: src.badge,
            });
        }

        // Tab bar line
        println!("  Tab 栏 (GUI 可见):");
        let tab_line: String = order
            .iter()
            .map(|key| {
                let g = &groups[key];
                if g.items.len() > 1 {
                    format!("  {}({})", g.label, g.items.len())
                } else {
                    format!("  {}", g.label)
                }
            })
            .collect::<Vec<_>>()
            .join(" ");
        println!("{}", tab_line);
        println!();

        // Grouped tree
        for key in &order {
            let group = &groups[key];
            let badge_str = format_badge(group.badge_sum);
            let count_str = if group.items.len() == 1 { "1 个 source".into() } else { format!("{} 个 source", group.items.len()) };
            let module_display = if group.module.is_empty() { "(空模块)".into() } else { group.module.clone() };
            println!("  ── {} · {} ──── {} ── {} (GUI)", module_display, group.label, badge_str, count_str);

            for (idx, item) in group.items.iter().enumerate() {
                let prefix = if idx == group.items.len() - 1 { "    └─ " } else { "    ├─ " };
                let file_name = extract_file_name(&item.path);
                println!("{}{}{}", prefix, file_name, if item.badge > 0 { format!("  [badge {}]", item.badge) } else { String::new() });
            }
            println!();
        }
    }

    // ── Section B: CLI-only sources (empty label, grouped by file format) ──
    if hidden.is_empty() {
        return;
    }

    // Group hidden sources by file extension for meaningful display
    let mut fmt_groups: HashMap<String, Vec<&ReportSource>> = HashMap::new();
    let mut fmt_order: Vec<String> = Vec::new();

    for src in &hidden {
        let fmt = classify_file_format(&src.path);
        if !fmt_groups.contains_key(&fmt) {
            fmt_order.push(fmt.clone());
            fmt_groups.insert(fmt.clone(), Vec::new());
        }
        fmt_groups.get_mut(&fmt).unwrap().push(src);
    }

    println!("  Tab 栏 (仅 CLI — 无 label, GUI 不可见):");
    let cli_tab_line: String = fmt_order
        .iter()
        .map(|fmt| {
            let count = fmt_groups[fmt].len();
            if count > 1 {
                format!("  {}({})", fmt, count)
            } else {
                format!("  {}", fmt)
            }
        })
        .collect::<Vec<_>>()
        .join(" ");
    println!("{}", cli_tab_line);
    println!();

    for fmt in &fmt_order {
        let items = &fmt_groups[fmt];
        let total_badge: i32 = items.iter().map(|s| s.badge.max(0)).sum();
        let count_str = if items.len() == 1 { "1 个 source".into() } else { format!("{} 个 source", items.len()) };

        // Check if any have error
        let has_error = items.iter().any(|s| s.error.is_some());
        let error_marker = if has_error { " ⚠️ 含错误" } else { "" };

        println!("  ── {} ──── {} ── {}{} (仅 CLI)", fmt, format_badge(total_badge), count_str, error_marker);

        for (idx, src) in items.iter().enumerate() {
            let prefix = if idx == items.len() - 1 { "    └─ " } else { "    ├─ " };
            let file_name = extract_file_name(&src.path);
            let badge_tag = if src.badge > 0 { format!("  [badge {}]", src.badge) } else { String::new() };
            let error_tag = if let Some(err) = &src.error { format!("  ⚠ {}", truncate_str(err, 60)) } else { String::new() };

            // Raw field metadata
            let raw_label = if src.label.is_empty() { "(空)" } else { &src.label };
            let raw_module = if src.module.is_empty() { "(空)" } else { &src.module };
            let raw_render = if src.render.is_empty() { "(空)" } else { &src.render };
            let raw_summary = src.summary.as_deref().map(|s| truncate_str(s, 40)).unwrap_or_default();
            let meta = if raw_summary.is_empty() {
                format!("  [label:{} module:{} render:{}]", raw_label, raw_module, raw_render)
            } else {
                format!("  [label:{} module:{} render:{} summary:{}]", raw_label, raw_module, raw_render, raw_summary)
            };

            println!("{}{}{}{} {}", prefix, file_name, badge_tag, error_tag, meta);
        }
        println!();
    }

    println!("  ({}/{} 个 source 因 label 为空, GUI 不渲染)", hidden.len(), report.sources.len());
    println!();
}

/// Classify a file path into a format label for display.
fn classify_file_format(path: &str) -> String {
    if path.is_empty() {
        return "错误(无路径)".into();
    }
    let lower = path.to_lowercase();
    if lower.ends_with(".reg") {
        "注册表 (.reg)".into()
    } else if lower.ends_with(".evtx") {
        "事件日志 (.evtx)".into()
    } else if lower.ends_with(".json") {
        "JSON 数据".into()
    } else if lower.ends_with(".csv") {
        "CSV 表格".into()
    } else if lower.ends_with(".txt") {
        "文本文件".into()
    } else if lower.ends_with(".db") || lower.ends_with(".db-wal") || lower.ends_with(".db-shm") {
        "SQLite 数据库".into()
    } else if lower.ends_with(".log") {
        "日志文件".into()
    } else if lower.contains("_tree.txt") {
        "目录树".into()
    } else {
        // Extract extension
        let parts: Vec<&str> = path.rsplitn(2, '.').collect();
        if parts.len() == 2 && !parts[0].is_empty() && parts[0].len() <= 8 {
            format!(".{} 文件", parts[0])
        } else {
            "未分类".into()
        }
    }
}

fn truncate_str(s: &str, max: usize) -> String {
    if s.len() <= max { s.to_string() } else { format!("{}…", &s[..max]) }
}

fn extract_file_name(path: &str) -> String {
    if path.is_empty() { return "(无文件)".into(); }
    let normalized = path.replace('\\', "/");
    let parts: Vec<&str> = normalized.split('/').collect();
    parts.last().unwrap_or(&path).to_string()
}

fn format_badge(badge: i32) -> String {
    if badge > 0 {
        format!("badge: {}", badge)
    } else {
        "badge: 0".into()
    }
}

fn print_menu_item(label: &str, item: &check::CheckItem) {
    let icon = if item.passed { "✅" } else { "❌" };
    println!("  {} {}: {}", icon, label, item.detail);
}

fn styled_cell(text: &str, color: Color) -> Cell {
    Cell::new(text).fg(color)
}

fn color_for_file(status: &FileStatus) -> Color {
    match status {
        FileStatus::Exists => Color::Green,
        FileStatus::Missing => Color::Red,
        FileStatus::NoPath => Color::DarkGrey,
    }
}

fn color_for_data(status: &DataStatus) -> Color {
    match status {
        DataStatus::Ok(_) => Color::Green,
        DataStatus::Fail(_) => Color::Red,
        DataStatus::NotChecked => Color::DarkGrey,
    }
}
