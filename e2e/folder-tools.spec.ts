import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { itemMenu, names, newFolder, openFiles } from "./helpers";

const file = (name: string, content: string) => ({ name, mimeType: "text/plain", buffer: Buffer.from(content) });

/** Uploads one batch; `completed` is how many finished transfers the panel lists afterwards. */
async function upload(page: Page, files: ReturnType<typeof file>[], completed = 1) {
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await (await chooser).setFiles(files);
  await expect(page.getByRole("region", { name: "Transfers" }).getByText("COMPLETE")).toHaveCount(completed);
  await page.getByRole("button", { name: "Close transfers" }).click();
}

/**
 * One batch per file, in order: a batch sends several files at once and they arrive in any
 * order, while these tests need a known "date added" order.
 */
async function uploadInOrder(page: Page, files: ReturnType<typeof file>[]) {
  for (const [index, entry] of files.entries()) await upload(page, [entry], index + 1);
}

async function folderTool(page: Page, entry: string) {
  await page.getByRole("button", { name: "Folder menu" }).click();
  await page.getByRole("menuitem", { name: entry }).click();
}

test("renumbers the files of a folder in the chosen order", async ({ page }) => {
  await openFiles(page);
  await uploadInOrder(page, [file("c.txt", "3"), file("a.txt", "1"), file("b.txt", "2")]);
  await expect.poll(() => names(page)).toEqual(["a.txt", "b.txt", "c.txt"]);

  await folderTool(page, "Renumber files");
  const dialog = page.getByRole("dialog", { name: "Renumber files" });
  const newNames = dialog.getByRole("list", { name: "New names" });
  await expect(newNames.getByRole("listitem")).toHaveText(["a.txt01.txt", "b.txt02.txt", "c.txt03.txt"]);
  // Text files have no date taken: they are placed by their modification time, and the dialog says so.
  await dialog.getByRole("button", { name: "Date taken" }).click();
  await expect(dialog.getByText(/3 without a date taken/)).toBeVisible();
  await dialog.getByRole("button", { name: "Date created" }).click();
  await expect(newNames.getByRole("listitem").first()).toHaveText("c.txt01.txt");
  await dialog.getByRole("button", { name: "Newest first" }).click();
  await expect(newNames.getByRole("listitem").first()).toHaveText("b.txt01.txt");
  await dialog.getByRole("button", { name: "Renumber 3 files" }).click();

  await expect(page.getByText("Renumbered 3 files")).toBeVisible();
  await expect(dialog).toBeHidden();
  await expect.poll(() => names(page)).toEqual(["01.txt", "02.txt", "03.txt"]);
});

test("finds files with the same content and deletes the extra copy", async ({ page }) => {
  await openFiles(page);
  await uploadInOrder(page, [file("x.txt", "same"), file("y.txt", "same"), file("z.txt", "different")]);

  await folderTool(page, "Find duplicates");
  const dialog = page.getByRole("dialog", { name: "Find duplicates" });
  await expect(dialog.getByText("2 copies")).toBeVisible();
  await expect(dialog.getByRole("checkbox", { name: "Delete x.txt" })).toHaveAttribute("aria-checked", "false");
  await expect(dialog.getByRole("checkbox", { name: "Delete y.txt" })).toHaveAttribute("aria-checked", "true");

  // Every copy selected: nothing can be deleted.
  await dialog.getByRole("checkbox", { name: "Delete x.txt" }).click();
  await expect(dialog.getByRole("button", { name: "Delete selected" })).toBeDisabled();
  await dialog.getByRole("checkbox", { name: "Delete x.txt" }).click();

  await dialog.getByRole("button", { name: "Delete selected" }).click();
  await page.getByRole("dialog", { name: "Delete 1 file?" }).getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Deleted 1 file")).toBeVisible();
  await expect.poll(() => names(page)).toEqual(["x.txt", "z.txt"]);

  await folderTool(page, "Find duplicates");
  await expect(page.getByRole("dialog", { name: "Find duplicates" }).getByText("No duplicates found")).toBeVisible();
});

test("keeps the replaced file as a version and restores it", async ({ page }) => {
  await openFiles(page);
  await upload(page, [file("notes.txt", "first draft")]);

  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await (await chooser).setFiles([file("notes.txt", "second draft")]);
  const duplicate = page.getByRole("dialog", { name: "1 file already exists in root" });
  await expect(duplicate.getByText(/the current ones are kept as versions for \d+ days?/)).toBeVisible();
  await duplicate.getByRole("button", { name: /^Replace/ }).click();
  await expect(page.getByRole("region", { name: "Transfers" }).getByText("COMPLETE")).toBeVisible();
  await page.getByRole("button", { name: "Close transfers" }).click();

  // The replacement has a new id: wait for the refreshed row before opening its menu.
  await expect(page.locator('[data-item="notes.txt"]')).toContainText("12 B");
  await page.getByRole("button", { name: "Actions for notes.txt" }).click();
  await page.getByRole("menuitem", { name: "Version history" }).click();
  const dialog = page.getByRole("dialog", { name: "Version history" });
  const versions = dialog.getByRole("list", { name: "Earlier versions" }).getByRole("listitem");
  await expect(versions).toHaveCount(1);
  await expect(versions.first()).toContainText("11 B");
  await versions.first().getByRole("button", { name: "Restore" }).click();
  await expect(page.getByText("Restored an earlier version of notes.txt")).toBeVisible();
  await expect(dialog).toBeHidden();

  // The draft that was current is now the earlier version (and the file has a new id again).
  await expect(page.locator('[data-item="notes.txt"]')).toContainText("11 B");
  await page.getByRole("button", { name: "Actions for notes.txt" }).click();
  await page.getByRole("menuitem", { name: "Version history" }).click();
  await expect(versions).toHaveCount(1);
  await expect(versions.first()).toContainText("12 B");
  await versions.first().getByRole("button", { name: "Delete this version" }).click();
  await versions.first().getByRole("button", { name: "Delete", exact: true }).click();
  await expect(dialog.getByText("No earlier versions.")).toBeVisible();
  expect(await names(page)).toEqual(["notes.txt"]);
});

test("turns a folder's auto clean on, changes it and turns it off", async ({ page }) => {
  await openFiles(page);
  await newFolder(page, "Inbox");
  await itemMenu(page, "Inbox", "Open");
  await expect(page.getByRole("heading", { level: 1, name: "Inbox" })).toBeVisible();
  await upload(page, [file("fresh.txt", "new")]);

  await folderTool(page, "Auto clean");
  const dialog = page.getByRole("dialog", { name: "Auto clean" });
  // Just uploaded: nothing is old enough yet.
  await expect(dialog.getByText("No files would move now.")).toBeVisible();
  await dialog.getByRole("button", { name: "7 days" }).click();
  await dialog.getByRole("button", { name: "Date added" }).click();
  await expect(dialog.getByText("added more than 7 days ago", { exact: false })).toBeVisible();
  await dialog.getByRole("button", { name: "Turn on" }).click();
  await expect(page.getByText("Auto clean is on")).toBeVisible();
  const header = page.getByRole("region", { name: "Folder" });
  await expect(header.getByText("Auto clean · 7 days")).toBeVisible();

  await folderTool(page, "Auto clean");
  await expect(dialog.getByRole("button", { name: "7 days" })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "30 days" }).click();
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(header.getByText("Auto clean · 30 days")).toBeVisible();

  await folderTool(page, "Auto clean");
  await dialog.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByText("Auto clean is off")).toBeVisible();
  await expect(header.getByText(/Auto clean ·/)).toBeHidden();
  await expect.poll(() => names(page)).toEqual(["fresh.txt"]);
});
