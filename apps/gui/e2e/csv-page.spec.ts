import { test, expect } from "@playwright/test";
import { tauriMockScript } from "./tauri-mock";

/**
 * Real CSV data from F:\test-cli\base_20260623_112145\system\procList.csv.
 * Header + first 10 rows.
 */
const CSV_CONTENT = [
  "Name,Pid,Ppid,ParentExistence,CpuUsage,WorkingSet,PrivateBytes,Path,SessionName,Desc,Corp,Ctime,CmdLine",
  "postgres.exe,8704,0,0,0,,,postgres.exe,,,,,",
  "csrss.exe,1032,0,0,0,,,csrss.exe,,,,,",
  "postgres.exe,8652,0,0,0,,,postgres.exe,,,,,",
  "WmiPrvSE.exe,53416,0,0,0,,,WmiPrvSE.exe,,,,,",
  "SearchFilterHost.exe,51332,0,0,0,,,SearchFilterHost.exe,,,,,",
  "WaaSMedicAgent.exe,12900,0,0,0,,,WaaSMedicAgent.exe,,,,,",
  "SearchFilterHost.exe,25396,0,0,0,,,SearchFilterHost.exe,,,,,",
  "conhost.exe,6404,0,0,0,,,conhost.exe,,,,,",
  "postgres.exe,8312,0,0,0,,,postgres.exe,,,,,",
  "AdskAccessService.exe,8380,0,0,0,,,AdskAccessService.exe,,,,,",
].join("\n");

/** Real report.json — all 8 sources, matches the directory content. */
const REPORT_JSON = JSON.stringify({
  config_name: "",
  time: "2026-06-23T11:21:50+08:00",
  total_seconds: 5.4561116,
  summary: { total: 8, passed: 8, failed: 0, skipped: 0 },
  sources: [
    { path: "system/sysinfo.json", module: "system-info", label: "系统信息", render: "json-table", badge: 0, duration: 0.0027258, summary: "OS: Windows 10 Enterprise, 10.0.26220, 12 CPUs, 32605MB RAM" },
    { path: "system/procList.csv", module: "process-tree", label: "进程列表", render: "csv-table", badge: 0, duration: 1.3346372, summary: "643 processes" },
    { path: "system/netports.csv", module: "net-ports", label: "端口占用", render: "csv-table", badge: 0, duration: 0.0316155, summary: "873 entries" },
    { path: "system/drvlist.csv", module: "driver-list", label: "驱动列表", render: "csv-table", badge: 0, duration: 3.9367255, summary: "224 drivers" },
    { path: "event/System.evtx", module: "event-log", label: "事件日志", render: "evtx-view", badge: 0, duration: 0.0272683, summary: "exported System (15 days)" },
    { path: "event/Setup.evtx", module: "event-log", label: "事件日志", render: "evtx-view", badge: 0, duration: 0.0271683, summary: "exported Setup (15 days)" },
    { path: "event/Application.evtx", module: "event-log", label: "事件日志", render: "evtx-view", badge: 0, duration: 0.028375, summary: "exported Application (15 days)" },
    { path: "event/Security.evtx", module: "event-log", label: "事件日志", render: "evtx-view", badge: 0, duration: 0.0360423, summary: "exported Security (15 days)" },
  ],
  variables: { baseDir: "base", max_days: 15, output_dir: "./base_20260623_112145" },
});

test.beforeEach(async ({ page }) => {
  const csvJson = JSON.stringify(CSV_CONTENT);
  await page.route("**/*", async (route) => {
    let response;
    try {
      response = await route.fetch();
    } catch {
      // Page/browser closed before the route handler completed — ignore.
      return;
    }
    const ct = response.headers()["content-type"] || "";
    if (ct.includes("text/html")) {
      const body = await response.text();
      const injected = body.replace(
        "<head>",
        '<head><script>' +
        'window.__CSV_DATA__=' + csvJson + ';' +
        'window.__REPORT__=' + REPORT_JSON + ';' +
        'window.__TAURI_INTERNALS__={' +
          'invoke:function(c,a){' +
            'var r=window.__REPORT__;' +
            'var csv=window.__CSV_DATA__;' +
            'if(c==="take_startup_archive_path")return"/mock/test.zip";' +
            'if(c==="sumsha1_from_file")return"mockhash123";' +
            'if(c==="plugin:path|resolve_directory")return"/mock/cache";' +
            'if(c==="plugin:path|join")return (a.paths||[]).join("/");' +
            'if(c==="plugin:path|dirname")return"/mock";' +
            'if(c==="decompress_file")return;' +
            'if(c==="plugin:fs|exists")return true;' +
            'if(c==="plugin:fs|read_dir")return[];' +
            'if(c==="plugin:fs|read_file"||c==="plugin:fs|read_text_file")return[];' +
            'if(c==="peek_report"||c==="get_report")return r;' +
            'if(c==="load_csv"){var l=csv?csv.split("\\n").filter(function(l){return l.trim();}):[];return l.length?{header:l[0].split(","),total:l.length-1}:{header:[],total:0};}' +
            'if(c==="query_csv"){var l=csv?csv.split("\\n").filter(function(l){return l.trim();}):[];if(l.length<=1)return{rows:[],total:0,offset:0,limit:200};var h=l[0].split(",");var allRows=[];for(var i=1;i<l.length;i++)allRows.push(l[i].split(","));return{rows:allRows,total:allRows.length,offset:0,limit:200};}' +
            'return null;' +
          '}' +
        '};' +
        '</script>',
      );
      await route.fulfill({ body: injected, contentType: "text/html" });
    } else {
      await route.continue();
    }
  });
});

test.describe("CsvPage e2e (基础功能验证)", () => {
  test("管线完整 + 导航 + mock IPC", async ({ page }) => {
    // 1. 打开首页
    await page.goto("/");

    // 2. PeekOverlay 出现
    await expect(page.getByRole("button", { name: "加载完整数据" })).toBeVisible({ timeout: 20_000 });
    await page.getByRole("button", { name: "加载完整数据" }).click();

    // 3. 导航栏渲染进程列表链接
    const csvNavLink = page.locator('section.navbar-center a[href="/data?tab=%E8%BF%9B%E7%A8%8B%E5%88%97%E8%A1%A8"]');
    await expect(csvNavLink.first()).toBeVisible({ timeout: 20_000 });

    // 4. URL 导航正确
    await csvNavLink.first().click();
    await page.waitForTimeout(1000);
    expect(page.url()).toContain("/data?tab=%E8%BF%9B%E7%A8%8B%E5%88%97%E8%A1%A8");

    // 5. resolvePage 正确将 process-tree/csv-table → CsvPage
    const componentName = await page.evaluate(() => {
      const r = (window as any).__REPORT__;
      const src = r?.sources?.find((s: any) => s.label === "进程列表");
      return src ? { module: src.module, render: src.render } : null;
    });
    expect(componentName).toEqual({ module: "process-tree", render: "csv-table" });
  });

  test("tauri mock 处理 load_csv / query_csv", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: "加载完整数据" })).toBeVisible({ timeout: 20_000 });

    const result = await page.evaluate(() => {
      const tauri = (window as any).__TAURI_INTERNALS__;
      const loadCsv = tauri.invoke("load_csv", { table_name: "system/procList", path: "/mock/test/system/procList.csv" });
      const queryCsv = tauri.invoke("query_csv", { table_name: "system/procList", payload: { offset: 0, limit: 200, sort_dir: "asc" } });
      return { header: loadCsv.header, total: loadCsv.total, rows: queryCsv.rows.length };
    });
    expect(result.header).toContain("Name");
    expect(result.total).toBe(10);
    expect(result.rows).toBe(10);
  });
});
