import { expect, test } from "./fixtures";
import { itemMenu, names, newFolder, openFiles } from "./helpers";

test("renames with the design's conflict message", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "Alpha");
  await newFolder(page, "Beta");
  await itemMenu(page, "Alpha", "Rename");
  const dialog = page.getByRole("dialog", { name: "Rename folder" });
  await dialog.getByRole("textbox").fill("Beta");
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect(dialog.getByText('Server rejected: "Beta" already exists here. Suggested: Beta (2)')).toBeVisible();
  await dialog.getByRole("textbox").fill("Gamma");
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect(page.getByText("Renamed")).toBeVisible();
  await expect.poll(() => names(page)).toEqual(["Beta", "Gamma"]);
});

test("moves, copies and deletes through the dialogs", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "Inbox");
  await newFolder(page, "Archive");

  await itemMenu(page, "Inbox", "Move");
  let dialog = page.getByRole("dialog", { name: 'Move "Inbox"' });
  await expect(dialog.getByRole("treeitem", { name: /Inbox/ })).toHaveAttribute("aria-disabled", "true");
  await expect(dialog.getByRole("treeitem", { name: /root/ })).toContainText("current");
  await dialog.getByRole("treeitem", { name: /Archive/ }).click();
  await expect(dialog.getByText("Move to Archive")).toBeVisible();
  await dialog.getByRole("button", { name: "Move here" }).click();
  await expect(page.getByText("Moved 1 item to Archive")).toBeVisible();
  await expect.poll(() => names(page)).toEqual(["Archive"]);

  await itemMenu(page, "Archive", "Copy");
  dialog = page.getByRole("dialog", { name: 'Copy "Archive"' });
  await dialog.getByRole("treeitem", { name: /root/ }).click();
  await dialog.getByRole("button", { name: "Copy here" }).click();
  await expect(page.getByText("Copied 1 item to root · renamed 1 to avoid duplicates")).toBeVisible();
  await expect(page.locator('[data-item="Archive (2)"]')).toContainText("1 item");

  await page.getByRole("checkbox", { name: "Select all" }).click();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Delete 2 items?" });
  await expect(confirm.getByText("0 files · 0 B will be moved to Recently deleted and can be restored for 24 hours, then they are removed for good. Share links to them stop working.")).toBeVisible();
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("2 items deleted")).toBeVisible();
  await expect(page.getByText("This folder is empty")).toBeVisible();
});

test("selects a range with Shift and renames it at once", async ({ page }) => {
  await openFiles(page);
  for (const name of ["Alpha", "Beta", "Gamma", "Delta"]) await newFolder(page, name);
  await expect.poll(() => names(page)).toEqual(["Alpha", "Beta", "Delta", "Gamma"]);

  await page.getByRole("checkbox", { name: "Select Alpha" }).click();
  await page.getByRole("checkbox", { name: "Select Delta" }).click({ modifiers: ["Shift"] });
  await expect(page.getByRole("checkbox", { name: "Select Beta" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("checkbox", { name: "Select Gamma" })).toHaveAttribute("aria-checked", "false");

  await page.getByRole("toolbar", { name: "Files" }).getByRole("button", { name: "Rename" }).click();
  const dialog = page.getByRole("dialog", { name: "Rename items" });
  await dialog.getByRole("textbox", { name: "Add before" }).fill("{n} ");
  const preview = dialog.getByRole("list", { name: "New names" });
  await expect(preview.getByRole("listitem").nth(2)).toContainText("03 Delta");
  // A name that one selected item already has is refused before anything changes.
  await dialog.getByRole("textbox", { name: "Add before" }).fill("");
  await dialog.getByRole("textbox", { name: "Find" }).fill("Beta");
  await dialog.getByRole("textbox", { name: "Replace with" }).fill("Alpha");
  // Both items that would end up as "Alpha" are marked.
  await expect(dialog.getByText("Another selected item gets this name.")).toHaveCount(2);
  await expect(dialog.getByRole("button", { name: "Rename 1 item" })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Find" }).fill("");
  await dialog.getByRole("textbox", { name: "Add before" }).fill("{n} ");
  await dialog.getByRole("button", { name: "Rename 3 items" }).click();
  await expect(page.getByText("Renamed 3 items")).toBeVisible();
  await expect.poll(() => names(page)).toEqual(["01 Alpha", "02 Beta", "03 Delta", "Gamma"]);
});

test("tags items and finds them by tag", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "Trip");
  await itemMenu(page, "Trip", "Tags");
  const dialog = page.getByRole("dialog", { name: "Tags · Trip" });
  await dialog.getByRole("textbox", { name: "Add a tag" }).fill("Road Trip");
  await dialog.getByRole("textbox", { name: "Add a tag" }).press("Enter");
  await expect(dialog.getByText("road-trip")).toBeVisible();
  await dialog.getByRole("button", { name: "Done" }).click();

  // Row tags are buttons, so the tag search works from the keyboard too.
  await page.locator('[data-item="Trip"]').getByRole("button", { name: "road-trip" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByText("across all folders")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Search in this folder" })).toHaveValue("#road-trip");
  await expect.poll(() => names(page)).toEqual(["Trip"]);
});

test("share settings, new link and activity", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "Public stuff");
  await itemMenu(page, "Public stuff", "Sharing & access");
  const dialog = page.getByRole("dialog", { name: "Folder settings · Public stuff" });
  await expect(dialog.getByText("Only the admin can set deletion schedules.")).toBeVisible();
  await dialog.getByRole("button", { name: /Public\s*Anyone with the link/ }).click();
  await dialog.getByRole("button", { name: "Stream only" }).click();
  await dialog.getByLabel("Max downloads").fill("5x");
  await expect(dialog.getByLabel("Max downloads")).toHaveValue("5");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Settings saved")).toBeVisible();
  const row = page.locator('[data-item="Public stuff"]');
  await expect(row.getByText("Public", { exact: true })).toBeVisible();
  await expect(row.getByText("Stream only")).toBeVisible();
  await expect(row.getByText("0 / 5 downloads")).toBeVisible();

  await itemMenu(page, "Public stuff", "New link");
  await page.getByRole("dialog", { name: 'Create a new link for "Public stuff"?' }).getByRole("button", { name: "New link" }).click();
  await expect(page.getByText("New link created · old link disabled")).toBeVisible();
  await itemMenu(page, "Public stuff", "Link activity");
  const log = page.getByRole("dialog", { name: "Link activity · Public stuff" });
  await expect(log.getByText("Link regenerated")).toBeVisible();
  await expect(log.getByText("Previous link disabled")).toBeVisible();
});

test("drags items onto a folder to move them", async ({ page }) => {
  test.skip(page.viewportSize()!.width < 1024, "Drag and drop is a desktop gesture; touch uses Move.");
  await openFiles(page);
  await newFolder(page, "Target");
  await newFolder(page, "Loose");
  await page.locator('[data-item="Loose"]').dragTo(page.locator('[data-item="Target"]'));
  await expect(page.getByText("Moved 1 item to Target")).toBeVisible();
  await expect.poll(() => names(page)).toEqual(["Target"]);
});

test("drags only the selected items a search shows", async ({ page }) => {
  test.skip(page.viewportSize()!.width < 1024, "Drag and drop is a desktop gesture; touch uses Move.");
  await openFiles(page);
  for (const name of ["Target box", "Box move", "Stay put"]) await newFolder(page, name);
  await page.getByRole("checkbox", { name: "Select Box move" }).click();
  await page.getByRole("checkbox", { name: "Select Stay put" }).click();
  // The search hides "Stay put", which stays checked.
  await page.locator("body").press("/");
  await page.getByRole("textbox", { name: "Search in this folder" }).fill("box");
  await expect.poll(() => names(page)).toEqual(["Box move", "Target box"]);
  await page.locator('[data-item="Box move"]').dragTo(page.locator('[data-item="Target box"]'));
  await expect(page.getByText("Moved 1 item to Target box")).toBeVisible();
  await page.getByRole("textbox", { name: "Search in this folder" }).fill("");
  await expect.poll(() => names(page)).toEqual(["Stay put", "Target box"]);
});

test("finds a folder in the move dialog, makes a new one and remembers it", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "Projects");
  await newFolder(page, "Notes");
  await page.locator('[data-item="Projects"]').getByText("Projects", { exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Projects" })).toBeVisible();
  await newFolder(page, "Drafts");
  await page.goto("/files");
  await expect(page.getByRole("heading", { level: 1, name: "root" })).toBeVisible();

  await itemMenu(page, "Notes", "Move");
  let dialog = page.getByRole("dialog", { name: 'Move "Notes"' });
  // Projects is closed: its folder shows once the filter finds it.
  await expect(dialog.getByRole("treeitem", { name: /Drafts/ })).toBeHidden();
  await dialog.getByRole("searchbox", { name: "Search folders" }).fill("draf");
  await expect(dialog.getByRole("treeitem")).toHaveCount(3);
  await dialog.getByRole("treeitem", { name: /Drafts/ }).click();

  await dialog.getByRole("button", { name: "New folder in Drafts" }).click();
  await dialog.getByRole("textbox", { name: "New folder in Drafts" }).fill("2026");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog.getByText("Move to 2026")).toBeVisible();
  await dialog.getByRole("button", { name: "Move here" }).click();
  await expect(page.getByText("Moved 1 item to 2026")).toBeVisible();
  await expect.poll(() => names(page)).toEqual(["Projects"]);

  // The last destination is offered next time.
  await newFolder(page, "Ideas");
  await itemMenu(page, "Ideas", "Move");
  dialog = page.getByRole("dialog", { name: 'Move "Ideas"' });
  await dialog.getByRole("group", { name: "Recent folders" }).getByRole("button", { name: "2026" }).click();
  await expect(dialog.getByRole("treeitem", { name: /2026/ })).toHaveAttribute("aria-selected", "true");
  await dialog.getByRole("button", { name: "Move here" }).click();
  await expect(page.getByText("Moved 1 item to 2026")).toBeVisible();
});

test("shows a delete and a favorite at once, and undoes a favorite the server refuses", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "Keep");
  await newFolder(page, "Gone");

  // The server answers late: the list does not wait for it.
  let release: () => void = () => undefined;
  const answered = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/nodes/delete", async (route) => {
    await answered;
    await route.continue();
  });
  await itemMenu(page, "Gone", "Delete");
  await page.getByRole("dialog", { name: 'Delete "Gone"?' }).getByRole("button", { name: "Delete" }).click();
  await expect.poll(() => names(page)).toEqual(["Keep"]);
  release();
  await expect(page.getByText("Deleted", { exact: true })).toBeVisible();
  await expect.poll(() => names(page)).toEqual(["Keep"]);

  // A refused favorite shows, then goes back with the error.
  await page.route("**/api/favorites", (route) => route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ success: false, error: "Favorites are unavailable", code: "INTERNAL" }) }));
  await itemMenu(page, "Keep", "Add to favorites");
  await expect(page.getByText("Favorites are unavailable")).toBeVisible();
  await expect(page.locator('[data-item="Keep"]').getByLabel("In Favorites")).toHaveCount(0);
});

test("selects by holding an item on a touch screen, then by tapping", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "Alpha");
  await newFolder(page, "Beta");
  const touch = { pointerType: "touch", isPrimary: true, bubbles: true };

  const alpha = page.locator('[data-item="Alpha"]');
  await alpha.dispatchEvent("pointerdown", touch);
  await expect(page.getByRole("checkbox", { name: "Select Alpha" })).toHaveAttribute("aria-checked", "true");
  await alpha.dispatchEvent("pointerup", touch);
  // The click after the hold does not open the folder.
  await alpha.dispatchEvent("click");
  await expect(page.getByRole("heading", { level: 1, name: "root" })).toBeVisible();

  // While something is selected, a tap selects instead of opening.
  const beta = page.locator('[data-item="Beta"]');
  await beta.dispatchEvent("pointerdown", touch);
  await beta.dispatchEvent("pointerup", touch);
  await beta.dispatchEvent("click");
  await expect(page.getByRole("checkbox", { name: "Select Beta" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("heading", { level: 1, name: "root" })).toBeVisible();
});

test("opens an item's menu with a right-click, and the selection's on a selected item", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "Alpha");
  await newFolder(page, "Beta");

  await page.locator('[data-item="Alpha"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Rename" }).click();
  const dialog = page.getByRole("dialog", { name: "Rename folder" });
  await dialog.getByRole("textbox").fill("Gamma");
  await dialog.getByRole("button", { name: "Rename" }).click();
  await expect.poll(() => names(page)).toEqual(["Beta", "Gamma"]);

  await page.getByRole("checkbox", { name: "Select all" }).click();
  await page.locator('[data-item="Beta"]').click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Download as zip" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("dialog", { name: "Delete 2 items?" })).toBeVisible();
});

test("shows what happened to an item in its Properties history", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "Draft");
  await itemMenu(page, "Draft", "Rename");
  const rename = page.getByRole("dialog", { name: "Rename folder" });
  await rename.getByRole("textbox").fill("Final");
  await rename.getByRole("button", { name: "Rename" }).click();
  await expect.poll(() => names(page)).toEqual(["Final"]);
  await itemMenu(page, "Final", "Properties");
  const history = page.getByRole("dialog", { name: "Properties of Final" }).getByRole("region", { name: "History" });
  await expect(history.getByText("Renamed from Draft")).toBeVisible();
});
