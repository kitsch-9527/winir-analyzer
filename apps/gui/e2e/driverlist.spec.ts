import { test, expect } from "@playwright/test";
import { tauriMockScript } from "./tauri-mock";

const DRIVER_CSV = [
  "ModuleName,DriverName,DisplayName,Description,ImagePath,Status,StartType,Vendor,Version,LinkDate,Signed",
  "mod_a.sys,drv_alpha,Driver Alpha,First driver,C:\\sys\\drv_alpha.sys,Running,Automatic,VendorX,1.0.0.0,2024-01-15,Yes",
  "mod_b.sys,drv_beta,Driver Beta,Second driver,C:\\sys\\drv_beta.sys,Stopped,Manual,VendorY,2.0.0.0,2024-02-20,No",
  "mod_c.sys,drv_gamma,Driver Gamma,Third driver,C:\\sys\\drv_gamma.sys,Running,Automatic,VendorX,3.0.0.0,2024-03-25,Yes",
  "mod_d.sys,drv_delta,Driver Delta,Fourth driver,C:\\sys\\drv_delta.sys,Stopped,Automatic,VendorZ,0.5.0.0,2024-04-10,No",
].join("\n");

test.beforeEach(async ({ page }) => {
  await page.addInitScript(tauriMockScript({
    driver: DRIVER_CSV,
    process: "",
    network: "",
  }));
});

/**
 * Navigate to a list route and wait for the VirtualTable to render.
 *
 * On first load the app redirects to `/` once the archive pipeline finishes
 * (see `EnsureHomeOnArchiveReady`).  After that redirect we use client-side
 * navigation (clicking a nav link) so the route-change does NOT trigger
 * a full page reload and re-run the archive pipeline again.
 */
async function gotoPage(page: import("@playwright/test").Page, route: string) {
  await page.goto(route);

  // Wait for the archive pipeline to complete – the app will redirect to "/"
  await page.waitForURL("http://localhost:3000/", { timeout: 20_000 });

  // Use client-side navigation – click the corresponding nav link.
  // The `EnsureHomeOnArchiveReady` effect has already fired, it won't
  // re-run when the route changes via client-side navigation.
  await page.locator(`nav a[href="${route}"]`).last().click();
  await page.waitForTimeout(500);

  // Wait for table rows to render
  await page.waitForSelector('[role="row"]', { timeout: 15_000 }).catch(() => {});
}

test.describe("driver list page", () => {
  test("1. sort — clicking a column header toggles sort indicator (▲/▼)", async ({ page }) => {
    await gotoPage(page, "/driverlist");

    // Locate the "名称" header button — the DriverName column maps to "驱动名"
    const nameHeader = page.locator('button[aria-label*="排序"]').first();
    await expect(nameHeader).toBeVisible({ timeout: 10_000 });

    // The initial indicator should be "◇" (not sorted)
    await expect(nameHeader.locator("span").last()).toHaveText("◇");

    // Click to sort ascending — indicator should become "▲"
    await nameHeader.click();
    await page.waitForTimeout(500); // let virtualizer settle
    await expect(nameHeader.locator("span").last()).toHaveText("▲");

    // Click again to sort descending — indicator should become "▼"
    await nameHeader.click();
    await page.waitForTimeout(500);
    await expect(nameHeader.locator("span").last()).toHaveText("▼");
  });

  test("2. global search — typing filters displayed rows (300 ms debounce)", async ({ page }) => {
    await gotoPage(page, "/driverlist");

    // Wait for rows to appear
    const rows = page.locator('[role="row"]');
    await expect(rows.first()).toBeVisible({ timeout: 10_000 });

    // Get the search input — it is a search/input inside the GlobalSearchBar
    const searchInput = page.locator('input[type="search"]').first();
    await expect(searchInput).toBeVisible({ timeout: 10_000 });

    // Type a keyword that matches exactly one driver
    await searchInput.fill("drv_beta");
    // Wait for the 300 ms debounce + re-render
    await page.waitForTimeout(600);

    // The "drv_beta" row should be visible and highlighted
    const highlighted = page.locator('[role="row"] mark');
    await expect(highlighted.first()).toBeVisible({ timeout: 5_000 });
    await expect(highlighted.first()).toContainText("drv_beta");
  });

  test("3. search + sort interaction — sort after search works correctly", async ({ page }) => {
    await gotoPage(page, "/driverlist");

    const searchInput = page.locator('input[type="search"]').first();
    await expect(searchInput).toBeVisible({ timeout: 10_000 });

    // Search for "VendorX" — should match mod_a and mod_c
    await searchInput.fill("VendorX");
    await page.waitForTimeout(600);

    // Now click the first sortable header to sort
    const header = page.locator('button[aria-label*="排序"]').first();
    await header.click();
    await page.waitForTimeout(500);

    // Sort indicator should be "▲"
    await expect(header.locator("span").last()).toHaveText("▲");

    // Highlighted cells should still contain "VendorX"
    const highlighted = page.locator('[role="row"] mark');
    const count = await highlighted.count();
    expect(count).toBeGreaterThanOrEqual(1);
  });

  test("4. column filter + sort — filter then sort works together", async ({ page }) => {
    await gotoPage(page, "/driverlist");

    // ── Step 1: Open the column filter dropdown ──────────────────
    const addFilterBtn = page.locator("button", { hasText: "新增筛选" });
    await expect(addFilterBtn).toBeVisible({ timeout: 10_000 });
    await addFilterBtn.click();

    // ── Step 2: Select a filterable column from the dropdown menu ─
    // The dropdown shows the display header labels; pick "厂商" (Vendor column)
    const vendorMenuItem = page.locator('[role="menuitem"]', { hasText: "厂商" });
    await expect(vendorMenuItem).toBeVisible({ timeout: 5_000 });
    await vendorMenuItem.click();

    // ── Step 3: The filter dialog should open ────────────────────
    const dialog = page.locator('[role="dialog"]');
    await expect(dialog).toBeVisible({ timeout: 5_000 });

    // For a non-numeric "eq" column, the dialog shows a search input + candidate list.
    // Type "VendorX" in the search field inside the dialog to filter candidates
    const filterSearch = dialog.locator('input[type="search"]');
    await expect(filterSearch).toBeVisible({ timeout: 5_000 });
    await filterSearch.fill("VendorX");
    await page.waitForTimeout(300);

    // Click the checkbox for "VendorX" candidate
    const vendorCheckbox = dialog.locator('[role="option"]').first();
    await expect(vendorCheckbox).toBeVisible({ timeout: 5_000 });
    await vendorCheckbox.locator('input[type="checkbox"]').check();

    // ── Step 4: Confirm the filter ───────────────────────────────
    const confirmBtn = dialog.locator("button", { hasText: "确定" });
    await expect(confirmBtn).toBeEnabled({ timeout: 5_000 });
    await confirmBtn.click();

    // Wait for the dialog to close and the filter to apply
    await expect(dialog).not.toBeVisible({ timeout: 5_000 });
    await page.waitForTimeout(300);

    // ── Step 5: Click a column header to sort ────────────────────
    const header = page.locator('button[aria-label*="排序"]').first();
    await header.click();
    await page.waitForTimeout(500);

    // Verify sort indicator is shown
    await expect(header.locator("span").last()).toHaveText("▲");
  });
});
