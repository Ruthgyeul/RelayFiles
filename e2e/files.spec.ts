import { expect, test } from "./fixtures";
import { newFolder, openFiles } from "./helpers";

test("an empty root shows the design's empty state", async ({ page }) => {
  await openFiles(page);
  await expect(page.getByRole("main").getByText("This folder is empty")).toBeVisible();
  // Scoped to the folder header: while the page swaps in after sign-in, the old copy can still be
  // in the document for a moment and a page-wide match finds two.
  const header = page.getByRole("region", { name: "Folder" });
  await expect(header.getByText("root folder")).toBeVisible();
  await expect(header.getByText("Private", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Copy path" })).toHaveText("/");
});

test("creates folders, renames duplicates and navigates with crumbs", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "Videos");
  await page.getByRole("button", { name: "New folder" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New folder" });
  await dialog.getByRole("textbox").fill("Videos");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page.getByText('"Videos" already exists · created "Videos (2)"')).toBeVisible();

  await page.locator('[data-item="Videos"]').getByText("Videos", { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Videos" })).toBeVisible();
  await expect(page).toHaveURL(/\/files\/[a-z0-9]{12}$/);
  await expect(page.getByText("Private · inherited")).toBeVisible();
  await newFolder(page, "2024");
  await expect(page.getByRole("button", { name: "Copy path" })).toHaveText("/Videos");

  await page.getByRole("navigation", { name: "Path" }).getByRole("link", { name: "root" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "root" })).toBeVisible();
  const videos = page.locator('[data-item="Videos"]');
  await expect(videos).toContainText("1 item");
});

test("filters, searches, sorts and switches to the grid", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "b-folder");
  await newFolder(page, "a-folder");
  await expect(page.getByRole("group", { name: "Filter by type" }).getByRole("button", { name: /Folders\s*2/ })).toBeVisible();

  const names = () => page.locator("[data-item]").evaluateAll((els) => els.map((el) => el.getAttribute("data-item")));
  expect(await names()).toEqual(["a-folder", "b-folder"]);
  await page.getByRole("button", { name: /^Sort/ }).click();
  await page.getByRole("menuitem", { name: "Name Z → A" }).click();
  expect(await names()).toEqual(["b-folder", "a-folder"]);

  await page.locator("body").press("/");
  await page.getByRole("textbox", { name: "Search in this folder" }).fill("a-f");
  expect(await names()).toEqual(["a-folder"]);
  await page.getByRole("textbox", { name: "Search in this folder" }).fill("zzz");
  await expect(page.getByText("No matches")).toBeVisible();
  await page.getByRole("textbox", { name: "Search in this folder" }).fill("#");
  await expect(page.getByText("Type a tag after #").first()).toBeVisible();

  await page.getByRole("button", { name: "Search in this folder" }).click();
  await page.getByRole("button", { name: "Grid view" }).click();
  await expect(page.getByRole("button", { name: "List view" })).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button", { name: "List view" })).toBeVisible();
});

test("keeps the search, type filter and sort in the URL across a reload", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "b-folder");
  await newFolder(page, "a-folder");
  const names = () => page.locator("[data-item]").evaluateAll((els) => els.map((el) => el.getAttribute("data-item")));
  await page.getByRole("button", { name: /^Sort/ }).click();
  await page.getByRole("menuitem", { name: "Name Z → A" }).click();
  await page.locator("body").press("/");
  await page.getByRole("textbox", { name: "Search in this folder" }).fill("folder");
  await expect(page).toHaveURL(/[?&]q=folder(&|$)/);

  await page.reload();
  await expect(page.getByRole("textbox", { name: "Search in this folder" })).toHaveValue("folder");
  await expect.poll(names).toEqual(["b-folder", "a-folder"]);
  // Closing the search takes it out of the URL; the sort chosen here stays.
  await page.getByRole("button", { name: "Search in this folder" }).click();
  await expect(page).not.toHaveURL(/[?&]q=/);
  await expect(page).toHaveURL(/[?&]sort=/);
});

test("selection, menu and properties", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "Docs");
  await page.getByRole("checkbox", { name: "Select Docs" }).click();
  await expect(page.getByRole("toolbar", { name: "Files" })).toContainText("1");
  await page.getByRole("checkbox", { name: "Select all" }).click();

  await page.getByRole("button", { name: "Actions for Docs" }).click();
  await page.getByRole("menuitem", { name: "Properties" }).click();
  const dialog = page.getByRole("dialog", { name: "Properties of Docs" });
  await expect(dialog.getByText("Top level of this account")).toBeHidden();
  await expect(dialog.getByText("0 files, 0 folders")).toBeVisible();
  await expect(dialog.getByText("Deleted with account")).toBeVisible();
  await expect(dialog.getByText(/\/d\/[a-z0-9]{16}$/)).toBeVisible();
  // The QR code is drawn in the page for the same link.
  const link = (await dialog.getByText(/\/d\/[a-z0-9]{16}$/).textContent())!;
  await dialog.getByRole("button", { name: "QR code" }).click();
  const qr = dialog.getByRole("img", { name: `QR code for ${link}` });
  await expect(qr).toBeVisible();
  expect(await qr.locator("path").getAttribute("d")).toMatch(/^M\d+ \d+h\d+v1h-\d+z/);
  await expect(dialog.getByText("Private link: it opens only where you are signed in")).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Folder menu" }).click();
  await page.getByRole("menuitem", { name: "Direct link" }).click();
  await expect(page.getByText("Link copied · private, only you can open it")).toBeVisible();
});

test("other accounts' folders are not found", async ({ page, browser }) => {
  await openFiles(page);
  await newFolder(page, "Secret");
  await page.locator('[data-item="Secret"]').getByText("Secret", { exact: true }).click();
  await expect(page).toHaveURL(/\/files\/[a-z0-9]{12}$/);
  const url = page.url();

  const other = await browser.newContext();
  const intruder = await other.newPage();
  await openFiles(intruder);
  // The page streams behind the loading skeleton, so the not-found screen arrives with status 200.
  await intruder.goto(url);
  await expect(intruder.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await expect(intruder.getByText("Secret")).toBeHidden();
  await other.close();
});

test("moves between items with the keyboard, selects with Space and opens with Enter", async ({ page }) => {
  await openFiles(page);
  for (const name of ["Alpha", "Beta", "Gamma"]) await newFolder(page, name);
  const name = (item: string) => page.locator(`[data-item="${item}"] [data-nav-item]`);

  await name("Alpha").focus();
  await page.keyboard.press("ArrowDown");
  await expect(name("Beta")).toBeFocused();
  await page.keyboard.press("End");
  await expect(name("Gamma")).toBeFocused();
  // The Favorites entry above the items is the first stop.
  await page.keyboard.press("Home");
  await expect(page.locator('[data-entry="Favorites"]')).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(page.locator('[data-entry="Favorites"]')).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator('[data-entry="All Files"]')).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(name("Alpha")).toBeFocused();

  await page.keyboard.press("Space");
  await expect(page.getByRole("checkbox", { name: "Select Alpha" })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Shift+Space");
  await expect(page.getByText("2 selected")).toBeVisible();
  await page.keyboard.press("Space");
  await expect(page.getByRole("checkbox", { name: "Select Beta" })).toHaveAttribute("aria-checked", "false");

  // The grid moves by card; Enter opens the folder.
  await page.keyboard.press("g");
  await name("Alpha").focus();
  await page.keyboard.press("ArrowRight");
  await expect(name("Beta")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name: "Beta" })).toBeVisible();
});
