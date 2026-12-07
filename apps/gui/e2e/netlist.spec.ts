import { test, expect } from "@playwright/test";
import { tauriMockScript } from "./tauri-mock";

const NETWORK_CSV = [
  "Protocol,LocalAddress,LocalPort,RemoteAddress,RemotePort,State,ProcessName,PID",
  "TCP,192.168.1.10,443,10.0.0.1,80,ESTABLISHED,svchost.exe,1000",
  "TCP,192.168.1.10,8080,0.0.0.0,0,LISTENING,nginx.exe,2000",
  "UDP,192.168.1.10,53,0.0.0.0,0,,dns.exe,3000",
  "TCP,192.168.1.10,3389,10.0.0.2,12345,ESTABLISHED,svchost.exe,1000",
  "UDP,192.168.1.10,67,0.0.0.0,0,,dhcp.exe,1500",
].join("\n");

test.beforeEach(async ({ page }) => {
  await page.addInitScript(tauriMockScript({
    network: NETWORK_CSV,
    process: "",
    driver: "",
  }));
});

async function gotoPage(page: import("@playwright/test").Page, route: string) {
  await page.goto(route);
  await page.waitForURL("http://localhost:3000/", { timeout: 20_000 });
  await page.locator(`nav a[href="${route}"]`).last().click();
  await page.waitForTimeout(500);
  await page.waitForSelector('[role="row"]', { timeout: 15_000 }).catch(() => {});
}

test.describe("network list page", () => {
  test("1. sort — clicking a column header toggles sort indicator (▲/▼)", async ({ page }) => {
    await gotoPage(page, "/netlist");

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
    await gotoPage(page, "/netlist");

    const rows = page.locator('[role="row"]');
    await expect(rows.first()).toBeVisible({ timeout: 10_000 });

    const searchInput = page.locator('input[type="search"]').first();
    await expect(searchInput).toBeVisible({ timeout: 10_000 });

    await searchInput.fill("dns.exe");
    await page.waitForTimeout(600);

    const highlighted = page.locator('[role="row"] mark');
    await expect(highlighted.first()).toBeVisible({ timeout: 5_000 });
    await expect(highlighted.first()).toContainText("dns.exe");
  });

  test("3. search + sort interaction — sort after search works correctly", async ({ page }) => {
    await gotoPage(page, "/netlist");

    const searchInput = page.locator('input[type="search"]').first();
    await expect(searchInput).toBeVisible({ timeout: 10_000 });

    // Search for "UDP" — should match the two UDP rows
    await searchInput.fill("UDP");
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
    await gotoPage(page, "/netlist");

    // ── Step 1: Open the column filter dropdown ──────────────────
    const addFilterBtn = page.locator("button", { hasText: "新增筛选" });
    await expect(addFilterBtn).toBeVisible({ timeout: 10_000 });
    await addFilterBtn.click();

    // ── Step 2: Select a filterable column ────────────────────────
    // Pick "协议" (Protocol) column
    const protocolMenuItem = page.locator('[role="menuitem"]', { hasText: "协议" });
    await expect(protocolMenuItem).toBeVisible({ timeout: 5_000 });
    await protocolMenuItem.click();

    // ── Step 3: Filter dialog appears — interact with it ──────────
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible({ timeout: 5_000 });

    // For the "eq" text column: type to search candidates
    const filterSearch = dialog.locator('input[type="search"]');
    await expect(filterSearch).toBeVisible({ timeout: 5_000 });
    await filterSearch.fill("TCP");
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
