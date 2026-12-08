import { writeFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { parseEnvGroup } from "../src/config/env";
import { UPLOAD } from "../src/config/policy";
import { BYTES_PER_MB } from "../src/domain/quota";
import { expect, test } from "./fixtures";
import { names, openFiles } from "./helpers";

const file = (name: string, content: string, mimeType = "text/plain") => ({ name, mimeType, buffer: Buffer.from(content) });

async function choose(page: Page, trigger: () => Promise<void>, files: ReturnType<typeof file>[]) {
  const chooser = page.waitForEvent("filechooser");
  await trigger();
  await (await chooser).setFiles(files);
}

test("uploads from Home into a new folder and shows its link", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText(/^You're signed in as anon-/)).toBeVisible();
  await choose(page, () => page.getByRole("button", { name: "Select files" }).click(), [file("holiday.txt", "sun and sea")]);

  const panel = page.getByRole("region", { name: "Transfers" });
  await expect(panel.getByText("COMPLETE")).toBeVisible();
  await expect(panel.getByText(/1 file · 11 B · in 0:0\d · uploaded/)).toBeVisible();
  await expect(page.getByText("holiday is ready")).toBeVisible();
  await expect(page.getByRole("region", { name: "Last upload" }).getByText(/\/d\/[a-z0-9]{16}$/)).toBeVisible();

  await panel.getByRole("button", { name: "Close transfers" }).click();
  await expect(page.getByRole("button", { name: "Transfers · 1" })).toBeVisible();
  await page.getByRole("region", { name: "Last upload" }).getByRole("button", { name: "Open folder" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "holiday" })).toBeVisible();
  await expect(page.locator('[data-item="holiday.txt"]')).toContainText("11 B");
});

test("uploads files pasted into the folder, naming a screenshot by the time", async ({ page }) => {
  await openFiles(page);
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(["png"], "image.png", { type: "image/png" }));
    data.items.add(new File(["notes"], "notes.txt", { type: "text/plain" }));
    document.body.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true }));
  });
  await expect.poll(() => names(page)).toEqual(["notes.txt", expect.stringMatching(/^Pasted image \d{4}-\d{2}-\d{2} \d{2}\.\d{2}\.\d{2}\.png$/)]);
});

test("asks about duplicates and keeps both", async ({ page }) => {
  await openFiles(page);
  await choose(page, () => page.getByRole("button", { name: "Upload", exact: true }).click(), [file("a.txt", "one")]);
  await expect.poll(() => names(page)).toEqual(["a.txt"]);

  await choose(page, () => page.getByRole("button", { name: "Upload", exact: true }).click(), [file("a.txt", "two")]);
  const dialog = page.getByRole("dialog", { name: "1 file already exists in root" });
  await expect(dialog.getByText("a.txt")).toBeVisible();
  await dialog.getByRole("button", { name: /Keep both/ }).click();
  await expect.poll(() => names(page)).toEqual(["a (2).txt", "a.txt"]);

  await choose(page, () => page.getByRole("button", { name: "Upload", exact: true }).click(), [file("a.txt", "three")]);
  await page.getByRole("dialog", { name: "1 file already exists in root" }).getByRole("button", { name: /Skip duplicates/ }).click();
  await expect(page.getByText("Nothing to upload · all files already exist")).toBeVisible();
});

test("pauses while offline and resumes by itself", async ({ page, context }) => {
  await openFiles(page);
  // Hold the upload body so the connection can drop mid-transfer.
  let held = 0;
  await page.route("**/api/uploads/tus/**", async (route) => {
    if (route.request().method() === "PATCH" && held++ === 0) await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.continue().catch(() => undefined);
  });
  await choose(page, () => page.getByRole("button", { name: "Upload", exact: true }).click(), [file("big.bin", "x".repeat(200_000), "application/octet-stream")]);
  const panel = page.getByRole("region", { name: "Transfers" });
  await expect(panel.getByText("UPLOADING")).toBeVisible();
  await context.setOffline(true);
  await expect(panel.getByText("PAUSED")).toBeVisible();
  await expect(panel.getByText(/connection lost, resumes automatically/)).toBeVisible();
  await context.setOffline(false);
  await expect(panel.getByText("COMPLETE")).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => names(page)).toEqual(["big.bin"]);
});

test("lists each file of a batch and cancels one while the others finish", async ({ page }) => {
  await openFiles(page);
  // Hold the bodies of the files sent together so they are still sending when two are cancelled.
  let held = 0;
  await page.route("**/api/uploads/tus/**", async (route) => {
    if (route.request().method() === "PATCH" && held++ < UPLOAD.parallelFiles) await new Promise((resolve) => setTimeout(resolve, 3_000));
    await route.continue().catch(() => undefined);
  });
  await choose(page, () => page.getByRole("button", { name: "Upload", exact: true }).click(), [
    file("first.bin", "x".repeat(200_000), "application/octet-stream"),
    file("second.txt", "two"),
    file("third.txt", "three"),
  ]);
  const panel = page.getByRole("region", { name: "Transfers" });
  await panel.getByRole("button", { name: "Show files" }).click();
  const list = panel.getByRole("list", { name: /^Files in / });
  await expect(list.getByRole("listitem")).toHaveCount(3);
  await expect(list.getByRole("meter", { name: "first.bin progress" })).toBeVisible();
  await list.getByRole("button", { name: "Cancel third.txt" }).click();
  await list.getByRole("button", { name: "Cancel first.bin" }).click();

  await expect(panel.getByText("COMPLETE")).toBeVisible({ timeout: 15_000 });
  await expect(panel.getByText("1 OF 1 FILE · 2 CANCELLED")).toBeVisible();
  await expect(list.getByRole("listitem").filter({ hasText: "second.txt" })).toContainText("Uploaded");
  await expect.poll(() => names(page)).toEqual(["second.txt"]);
});

test("sends several files of a batch at the same time", async ({ page }) => {
  await openFiles(page);
  await page.route("**/api/uploads/tus/**", async (route) => {
    if (route.request().method() === "PATCH") await new Promise((resolve) => setTimeout(resolve, 2_000));
    await route.continue().catch(() => undefined);
  });
  const files = ["a.txt", "b.txt", "c.txt", "d.txt", "e.txt"].map((name) => file(name, name));
  await choose(page, () => page.getByRole("button", { name: "Upload", exact: true }).click(), files);
  const panel = page.getByRole("region", { name: "Transfers" });
  await panel.getByRole("button", { name: "Show files" }).click();
  const list = panel.getByRole("list", { name: /^Files in / });
  // Files being sent show "<sent> of <size>"; the rest wait their turn.
  await expect(list.getByRole("listitem").filter({ hasText: / of / })).toHaveCount(UPLOAD.parallelFiles);
  await expect(list.getByRole("listitem").filter({ hasText: "Waiting" })).toHaveCount(files.length - UPLOAD.parallelFiles);

  await expect(panel.getByText("COMPLETE")).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => names(page)).toEqual(files.map((entry) => entry.name));
});

test("asks before leaving mid-upload and continues the same file after a reload", async ({ page }, testInfo) => {
  // One chunk (UPLOAD_CHUNK_SIZE_MB) plus a little: the second chunk is held, so a reload comes mid-upload.
  const chunk = parseEnvGroup("uploads", process.env).UPLOAD_CHUNK_SIZE_MB * BYTES_PER_MB;
  const path = testInfo.outputPath("resume.bin");
  await writeFile(path, Buffer.alloc(chunk + 1024, 7));
  await openFiles(page);

  let hold = true;
  let reached: () => void = () => undefined;
  const secondChunk = new Promise<void>((resolve) => (reached = resolve));
  const offsets: string[] = [];
  let creates = 0;
  await page.route("**/api/uploads/tus/**", async (route) => {
    const request = route.request();
    if (request.method() === "POST") creates += 1;
    if (request.method() === "PATCH") {
      offsets.push(request.headers()["upload-offset"] ?? "");
      if (hold && request.headers()["upload-offset"] !== "0") {
        reached();
        return; // Never answered: the reload cuts it off.
      }
    }
    await route.continue().catch(() => undefined);
  });

  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await (await chooser).setFiles(path);
  await secondChunk;
  expect(creates).toBe(1);

  const asked = new Promise<string>((resolve) => page.once("dialog", (dialog) => void dialog.accept().then(() => resolve(dialog.type()))));
  await page.reload();
  expect(await asked).toBe("beforeunload");
  await expect(page.getByRole("heading", { level: 1, name: "root" })).toBeVisible();

  hold = false;
  const resumed = page.waitForResponse((response) => response.url().endsWith("/api/uploads/resume"));
  const again = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await (await again).setFiles(path);
  expect((await resumed).status()).toBe(200);
  await expect(page.getByRole("region", { name: "Transfers" }).getByText("COMPLETE")).toBeVisible({ timeout: 30_000 });
  // No second upload was created; the last chunk continued from where the first one ended.
  expect(creates).toBe(1);
  expect(offsets.at(-1)).toBe(String(chunk));
  await expect.poll(() => names(page)).toEqual(["resume.bin"]);
});
