import { test, expect } from "@playwright/test";
import { tauriMockScript } from "./tauri-mock";

const PROCESS_CSV = [
  "Name,PID,PPID,CPUUsage,WorkingSet,PrivateBytes,Path,SessionName,Corp,CommandLine",
  "proc_a.exe,1000,500,2.5,1048576,524288,C:\\procs\\proc_a.exe,Console,CorpAlpha,proc_a.exe --arg",
  "proc_b.exe,2000,1000,5.0,2097152,1048576,C:\\procs\\proc_b.exe,Console,CorpBeta,proc_b.exe",
  "proc_c.exe,3000,1000,0.0,4194304,2097152,C:\\procs\\proc_c.exe,Console,CorpAlpha,proc_c.exe --verbose",
  "proc_d.exe,4000,3000,1.5,6291456,3145728,C:\\procs\\proc_d.exe,Service,CorpGamma,proc_d.exe -d",
].join("\n");

test.beforeEach(async ({ page }) => {
  await page.addInitScript(tauriMockScript({
    process: PROCESS_CSV,
    driver: "",
    network: "",
  }));
});

async function gotoPage(page: import("@playwright/test").Page, route: string) {
  await page.goto(route);
  await page.waitForURL("http://localhost:3000/", { timeout: 20_000 });
  await page.locator(`nav a[href="${route}"]`).last().click();
  await page.waitForTimeout(500);
  await page.waitForSelector('[role="row"]', { timeout: 15_000 }).catch(() => {});
}

test.describe("process list page", () => {
  test("1. sort — clicking a column header toggles sort indicator (▲/▼)", async ({ page }) => {
    await gotoPage(page, "/processlist");

    const firstHeader = page.locator('button[aria-label*="排序"]').first();
    await expect(firstHeader).toBeVisible({ timeout: 10_000 });

    // Initial state: not sorted (◇)
    await expect(firstHeader.locator("span").last()).toHaveText("◇");

    // Click — ascending
    await firstHeader.click();
    await page.waitForTimeout(500);
    await expect(firstHeader.locator("span").last()).toHaveText("▲");

    // Click again — descending
    await firstHeader.click();
    await page.waitForTimeout(500);
    await expect(firstHeader.locator("span").last()).toHaveText("▼");
  });

  test("2. global search — typing filters displayed rows (300 ms debounce)", async ({ page }) => {
    await gotoPage(page, "/processlist");

    const rows = page.locator('[role="row"]');
    await expect(rows.first()).toBeVisible({ timeout: 10_000 });

    const searchInput = page.locator('input[type="search"]').first();
    await expect(searchInput).toBeVisible({ timeout: 10_000 });

    await searchInput.fill("proc_b.exe");
    await page.waitForTimeout(600);

    const highlighted = page.locator('[role="row"] mark');
    await expect(highlighted.first()).toBeVisible({ timeout: 5_000 });
    await expect(highlighted.first()).toContainText("proc_b.exe");
  });

  test("3. search + sort interaction — sort after search works correctly", async ({ page }) => {
    await gotoPage(page, "/processlist");

    const searchInput = page.locator('input[type="search"]').first();
    await expect(searchInput).toBeVisible({ timeout: 10_000 });

    // Search for "CorpAlpha" — should match proc_a and proc_c
    await searchInput.fill("CorpAlpha");
    await page.waitForTimeout(600);

    // Click first sortable header
    const header = page.locator('button[aria-label*="排序"]').first();
    await header.click();
    await page.waitForTimeout(500);

    await expect(header.locator("span").last()).toHaveText("▲");

    const highlighted = page.locator('[role="row"] mark');
    const count = await highlighted.count();
    expect(count).toBeGreaterThanOrEqual(1);
  });

  test("4. column filter + sort — filter then sort works together", async ({ page }) => {
    await gotoPage(page, "/processlist");

    // ── Step 1: Open the column filter dropdown ──────────────────
    const addFilterBtn = page.locator("button", { hasText: "新增筛选" });
    await expect(addFilterBtn).toBeVisible({ timeout: 10_000 });
    await addFilterBtn.click();

    // ── Step 2: Select a filterable column ────────────────────────
    // Pick "厂商" (Corp) column
    const corpMenuItem = page.locator('[role="menuitem"]', { hasText: "厂商" });
    await expect(corpMenuItem).toBeVisible({ timeout: 5_000 });
    await corpMenuItem.click();

    // ── Step 3: Filter dialog appears — interact with it ──────────
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible({ timeout: 5_000 });

    // For the "eq" text column: type to search candidates
    const filterSearch = dialog.locator('input[type="search"]');
    await expect(filterSearch).toBeVisible({ timeout: 5_000 });
    await filterSearch.fill("CorpAlpha");
    await page.waitForTimeout(300);

    // Click the checkbox for the matched candidate
    const candidateCheckbox = dialog.locator('[role="option"]').first();
    await expect(candidateCheckbox).toBeVisible({ timeout: 5_000 });
    await candidateCheckbox.locator('input[type="checkbox"]').check();

    // ── Step 4: Confirm ───────────────────────────────────────────
    const confirmBtn = dialog.locator("button", { hasText: "确定" });
    await expect(confirmBtn).toBeEnabled({ timeout: 5_000 });
    await confirmBtn.click();

    await expect(dialog).not.toBeVisible({ timeout: 5_000 });
    await page.waitForTimeout(300);

    // ── Step 5: Sort ──────────────────────────────────────────────
    const header = page.locator('button[aria-label*="排序"]').first();
    await header.click();
    await page.waitForTimeout(500);

    await expect(header.locator("span").last()).toHaveText("▲");
  });
});
