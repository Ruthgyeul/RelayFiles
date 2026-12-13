import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { FolderView } from "@/contracts/nodes";
import { VIEWER } from "@/config/policy";
import { minimalDocx, minimalXlsx, onePagePdf, openFiles, PNG, silentWav } from "./helpers";

async function uploadTwo(page: Page) {
  await openFiles(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await (await chooser).setFiles([
    { name: "dot.png", mimeType: "image/png", buffer: PNG },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello relay") },
  ]);
  await expect(page.locator('[data-item="notes.txt"]')).toBeVisible();
  await page.getByRole("region", { name: "Transfers" }).getByRole("button", { name: "Close transfers" }).click();
}

const rootItems = (page: Page) => page.evaluate(async () => ((await (await fetch("/api/folders/root")).json()) as { data: FolderView }).data.children);

test("previews files in the viewer and steps between them", async ({ page }) => {
  await uploadTwo(page);
  await page.locator('[data-item="dot.png"]').getByRole("button", { name: "Preview" }).click();
  const viewer = page.getByRole("dialog", { name: "dot.png" });
  await expect(viewer.getByRole("img", { name: "dot.png" })).toBeVisible();
  await expect(viewer.getByText("1 / 2")).toBeVisible();

  await viewer.getByRole("button", { name: "Next file" }).click();
  const other = page.getByRole("dialog", { name: "notes.txt" });
  await expect(other.getByText("hello relay")).toBeVisible();
  await expect(other.getByText("Text · 1 line")).toBeVisible();
  await page.keyboard.press("p");
  await expect(page.getByRole("dialog", { name: "dot.png" })).toBeVisible();
  await page.getByRole("button", { name: "Close viewer" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("previews text, code, Markdown, tables and PDFs, and says when there is no preview", async ({ page }) => {
  await openFiles(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await (await chooser).setFiles([
    { name: "README.md", mimeType: "text/markdown", buffer: Buffer.from("# Relay notes\n\n- [x] done\n\n<script>alert(1)</script>\n") },
    { name: "deploy.sh", mimeType: "text/x-sh", buffer: Buffer.from("#!/usr/bin/env bash\necho deploy\n") },
    { name: "team.csv", mimeType: "text/csv", buffer: Buffer.from('name,role\n"Lee, J",dev\n') },
    { name: "archive.zip", mimeType: "application/zip", buffer: Buffer.from("PK\u0003\u0004\u0000\u0000") },
    { name: "manual.pdf", mimeType: "application/pdf", buffer: onePagePdf() },
  ]);
  await expect(page.locator('[data-item="manual.pdf"]')).toBeVisible();
  await page.getByRole("region", { name: "Transfers" }).getByRole("button", { name: "Close transfers" }).click();

  await page.locator('[data-item="README.md"]').getByRole("button", { name: "Preview" }).click();
  const readme = page.getByRole("dialog", { name: "README.md" });
  await expect(readme.getByRole("heading", { name: "Relay notes" })).toBeVisible();
  // Raw HTML in Markdown is shown as text, never run.
  await expect(readme.getByText("<script>alert(1)</script>")).toBeVisible();
  await readme.getByRole("button", { name: "Source" }).click();
  await expect(readme.getByText("# Relay notes")).toBeVisible();

  await page.getByRole("button", { name: "Close viewer" }).click();
  await page.locator('[data-item="deploy.sh"]').getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("dialog", { name: "deploy.sh" }).getByText("Shell · 2 lines")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "deploy.sh" }).locator(".hljs-built_in", { hasText: "echo" })).toBeVisible();

  await page.getByRole("button", { name: "Close viewer" }).click();
  await page.locator('[data-item="team.csv"]').getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("dialog", { name: "team.csv" }).getByRole("cell", { name: "Lee, J" })).toBeVisible();

  await page.getByRole("button", { name: "Close viewer" }).click();
  await page.locator('[data-item="manual.pdf"]').getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("dialog", { name: "manual.pdf" }).getByText("PDF · 1 page")).toBeVisible();
  await expect(page.getByRole("dialog", { name: "manual.pdf" }).getByLabel("Page 1")).toBeVisible();

  await page.getByRole("button", { name: "Close viewer" }).click();
  await page.locator('[data-item="archive.zip"]').getByRole("button", { name: "Preview" }).click();
  await expect(page.getByRole("dialog", { name: "archive.zip" }).getByText("No preview for this file type")).toBeVisible();
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(width[0]).toBeLessThanOrEqual(width[1]!);
});

test("previews Word documents and Excel workbooks", async ({ page }) => {
  await openFiles(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await (await chooser).setFiles([
    { name: "report.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", buffer: minimalDocx("Quarterly report", ["Revenue grew <fast>."]) },
    { name: "budget.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: minimalXlsx({ Budget: [["item", "cost"], ["server", 129.5]], Notes: [["note"], ["k3s"]] }) },
  ]);
  await expect(page.locator('[data-item="budget.xlsx"]')).toBeVisible();
  await page.getByRole("region", { name: "Transfers" }).getByRole("button", { name: "Close transfers" }).click();

  await page.locator('[data-item="report.docx"]').getByRole("button", { name: "Preview" }).click();
  const report = page.getByRole("dialog", { name: "report.docx" });
  await expect(report.getByRole("heading", { name: "Quarterly report" })).toBeVisible();
  await expect(report.getByText("Revenue grew <fast>.")).toBeVisible();

  await page.getByRole("button", { name: "Close viewer" }).click();
  await page.locator('[data-item="budget.xlsx"]').getByRole("button", { name: "Preview" }).click();
  const budget = page.getByRole("dialog", { name: "budget.xlsx" });
  await expect(budget.getByText("Excel workbook · 2 sheets")).toBeVisible();
  await expect(budget.getByRole("cell", { name: "129.5" })).toBeVisible();
  await budget.getByRole("tab", { name: "Notes" }).click();
  await expect(budget.getByRole("cell", { name: "k3s" })).toBeVisible();
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(width[0]).toBeLessThanOrEqual(width[1]!);
});

test("shows media previews under file names at every width", async ({ page }) => {
  await uploadTwo(page);
  await expect(page.locator('[data-item="dot.png"] [data-preview="image"] img')).toBeVisible();
  await expect(page.locator('[data-item="notes.txt"] [data-preview]')).toHaveCount(0);

  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await (await chooser).setFiles([{ name: "tone.wav", mimeType: "audio/wav", buffer: silentWav() }]);
  const player = page.locator('[data-item="tone.wav"] audio');
  await expect(player).toBeVisible();
  await page.getByRole("region", { name: "Transfers" }).getByRole("button", { name: "Close transfers" }).click();
  await expect(player).toHaveAttribute("preload", "none");
  await player.click();
  await expect(page.getByRole("dialog", { name: "tone.wav" })).toHaveCount(0);

  await page.locator('[data-item="dot.png"] [data-preview="image"] img').click();
  await expect(page.getByRole("dialog", { name: "dot.png" })).toBeVisible();
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(width[0]).toBeLessThanOrEqual(width[1]!);
});

test("closes the viewer with the back button and opens it again with forward", async ({ page }) => {
  await uploadTwo(page);
  const folderUrl = page.url();
  await page.locator('[data-item="dot.png"] [data-preview="image"] img').click();
  const viewer = page.getByRole("dialog", { name: "dot.png" });
  await expect(viewer).toBeVisible();
  await page.goBack();
  await expect(viewer).toHaveCount(0);
  expect(page.url()).toBe(folderUrl);
  await expect(page.locator('[data-item="dot.png"]')).toBeVisible();
  await page.goForward();
  await expect(viewer).toBeVisible();
  await page.getByRole("button", { name: "Close viewer" }).click();
  await expect(viewer).toHaveCount(0);
  expect(page.url()).toBe(folderUrl);
});

test("downloads originals and zips, recorded in the transfers panel", async ({ page }) => {
  await uploadTwo(page);
  const single = page.waitForEvent("download");
  await page.locator('[data-item="notes.txt"]').getByRole("button", { name: "Download" }).click();
  const file = await single;
  expect(file.suggestedFilename()).toBe("notes.txt");
  expect(await readFile((await file.path())!, "utf8")).toBe("hello relay");
  const panel = page.getByRole("region", { name: "Transfers" });
  await expect(panel.getByText("DOWNLOAD", { exact: true })).toBeVisible();
  await expect(panel.getByText("1 file · 11 B · saving in your browser")).toBeVisible();

  await page.getByRole("checkbox", { name: "Select all" }).click();
  const saved = page.waitForEvent("download");
  await page.getByRole("button", { name: "Zip" }).click();
  const zip = await saved;
  expect(await zip.failure()).toBeNull();
  // Headless Chromium reports non-ASCII names as "download", so check the header the browser gets.
  const again = await page.request.get(zip.url());
  expect(again.headers()["content-disposition"]).toContain("filename*=UTF-8''root%20%C2%B7%202%20items.zip");
  await expect(panel.getByText("root · 2 items.zip")).toBeVisible();
});

test("shows a saved playback position in the row", async ({ page }) => {
  await uploadTwo(page);
  const notes = (await rootItems(page)).find((item) => item.name === "notes.txt")!;
  await page.evaluate((id) => localStorage.setItem("relay.resume", JSON.stringify({ v: 1, data: { [id]: { t: 72, d: 245 } } })), notes.id);
  await page.reload();
  await expect(page.locator('[data-item="notes.txt"]')).toContainText("1:12 / 4:05");
});

test("loads subtitle files beside a video as WebVTT tracks", async ({ page }) => {
  await openFiles(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await (await chooser).setFiles([
    // Not a playable video: the track list does not depend on playback.
    { name: "clip.mp4", mimeType: "video/mp4", buffer: Buffer.from("not really a video") },
    { name: "clip.srt", mimeType: "application/x-subrip", buffer: Buffer.from('1\r\n00:00:01,000 --> 00:00:02,500\r\nHello, <font color="red">relay</font>\r\n') },
    { name: "clip.en.vtt", mimeType: "text/vtt", buffer: Buffer.from("WEBVTT\n\n00:01.000 --> 00:02.000\nHi\n") },
  ]);
  await expect(page.locator('[data-item="clip.en.vtt"]')).toBeVisible();
  await page.getByRole("region", { name: "Transfers" }).getByRole("button", { name: "Close transfers" }).click();

  await page.locator('[data-item="clip.mp4"]').getByRole("button", { name: "Preview" }).click();
  const tracks = page.getByRole("dialog", { name: "clip.mp4" }).locator('video track[kind="subtitles"]');
  await expect(tracks).toHaveCount(2);
  // The browser parses the converted WebVTT into cues (a hidden track loads too); the first track shows.
  const parsed = () =>
    tracks.evaluateAll((elements) =>
      (elements as HTMLTrackElement[]).map((element) => {
        const showing = element.track.mode === "showing";
        if (element.track.mode === "disabled") element.track.mode = "hidden";
        const cues = Array.from(element.track.cues ?? []).map((cue) => `${cue.startTime}-${cue.endTime} ${(cue as VTTCue).text}`);
        return { label: element.label, lang: element.srclang, blob: element.src.startsWith("blob:"), showing, cues };
      }),
    );
  await expect
    .poll(parsed)
    .toEqual([
      { label: "Subtitles", lang: "", blob: true, showing: true, cues: ["1-2.5 Hello, relay"] },
      { label: "English", lang: "en", blob: true, showing: false, cues: ["1-2 Hi"] },
    ]);
  const width = await page.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  expect(width[0]).toBeLessThanOrEqual(width[1]!);
});

test("plays pictures as a slideshow that stops at the end", async ({ page }) => {
  // Fake timers that keep running on their own; the end fast-forwards past a slide's time.
  await page.clock.install();
  await openFiles(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  await (await chooser).setFiles([
    { name: "a.png", mimeType: "image/png", buffer: PNG },
    { name: "b.png", mimeType: "image/png", buffer: PNG },
    { name: "c.png", mimeType: "image/png", buffer: PNG },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello relay") },
  ]);
  await expect(page.locator('[data-item="notes.txt"]')).toBeVisible();
  await page.getByRole("region", { name: "Transfers" }).getByRole("button", { name: "Close transfers" }).click();

  await page.locator('[data-item="a.png"]').getByRole("button", { name: "Preview" }).click();
  await page.getByRole("dialog", { name: "a.png" }).getByRole("button", { name: "Play slideshow" }).click();
  await expect(page.getByText("Slideshow started")).toBeVisible();
  // Each picture shows for VIEWER.slideshowIntervalMs (4 s) and fades in.
  const picture = page.getByRole("dialog", { name: "b.png" }).getByRole("img", { name: "b.png" });
  await expect(picture).toBeVisible({ timeout: 10_000 });
  expect(await picture.evaluate((img) => getComputedStyle(img).transitionDuration)).toBe("0.4s");
  await expect(page.getByRole("dialog", { name: "c.png" })).toBeVisible({ timeout: 10_000 });
  // The last picture ends the slideshow; it does not go on to notes.txt or wrap around.
  await expect(page.getByText("Slideshow ended")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole("dialog", { name: "c.png" }).getByRole("button", { name: "Play slideshow" })).toBeVisible();

  // Space starts again from the first picture, without the fade under reduced motion; the user's own step stops it.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.keyboard.press(" ");
  const first = page.getByRole("dialog", { name: "a.png" });
  await expect(first.getByRole("button", { name: "Pause slideshow" })).toBeVisible();
  expect(await first.getByRole("img", { name: "a.png" }).evaluate((img) => getComputedStyle(img).transitionDuration)).toBe("0s");
  await page.keyboard.press("ArrowRight");
  const second = page.getByRole("dialog", { name: "b.png" });
  await expect(second.getByRole("button", { name: "Play slideshow" })).toBeVisible();
  // Longer than a slide shows (VIEWER.slideshowIntervalMs): a slideshow still running would have moved on.
  await page.clock.runFor(VIEWER.slideshowIntervalMs * 2);
  await expect(second).toBeVisible();
});

/** A 30-second AVI (MPEG-4 Part 2 video, MP3 sound): a container browsers cannot play. */
function aviClip(): Buffer {
  const dir = mkdtempSync(join(tmpdir(), "relay-e2e-"));
  try {
    const path = join(dir, "clip.avi");
    execFileSync(process.env.FFMPEG_PATH || "ffmpeg", ["-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=30:size=320x180:rate=10", "-f", "lavfi", "-i", "sine=duration=30", "-c:v", "mpeg4", "-c:a", "mp3", path]);
    return readFileSync(path);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

for (const player of ["the browser's own HLS", "hls.js"] as const) {
  test(`seeks anywhere in a converted video (${player})`, async ({ page }) => {
    // Without native HLS (Firefox, older Chrome) the viewer loads hls.js.
    if (player === "hls.js") await page.addInitScript(() => {
      const original = HTMLMediaElement.prototype.canPlayType;
      HTMLMediaElement.prototype.canPlayType = function (type: string) {
        return type.includes("mpegurl") ? "" : original.call(this, type);
      };
    });
    await openFiles(page);
    const chooser = page.waitForEvent("filechooser");
    await page.getByRole("button", { name: "Upload", exact: true }).click();
    await (await chooser).setFiles([{ name: "clip.avi", mimeType: "video/x-msvideo", buffer: aviClip() }]);
    await expect(page.locator('[data-item="clip.avi"]')).toBeVisible();
    await page.getByRole("region", { name: "Transfers" }).getByRole("button", { name: "Close transfers" }).click();

    const segments: string[] = [];
    page.on("request", (request) => {
      const match = /\/hls\/(\d+)\.ts/.exec(request.url());
      if (match) segments.push(match[1]!);
    });
    await page.locator('[data-item="clip.avi"]').getByRole("button", { name: "Preview" }).click();
    const video = page.getByRole("dialog", { name: "clip.avi" }).locator("video");
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => element.readyState), { timeout: 30_000 }).toBeGreaterThanOrEqual(2);
    await video.evaluate((element: HTMLVideoElement) => {
      element.pause();
      element.currentTime = 22;
    });
    // The part at 22 s is converted when the player asks for it (segment 5 of 4-second segments).
    await expect.poll(() => video.evaluate((element: HTMLVideoElement) => [element.readyState >= 2, Math.round(element.currentTime)]), { timeout: 30_000 }).toEqual([true, 22]);
    expect(segments).toContain("5");
  });
}

