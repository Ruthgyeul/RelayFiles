import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredUpload } from "./resume-candidates";

/** A stand-in for tus-js-client's Upload: the test decides when each file progresses, ends or fails. */
class FakeUpload {
  static all: FakeUpload[] = [];
  static previous: (StoredUpload & { urlStorageKey: string })[] = [];
  started = 0;
  aborted: boolean[] = [];
  resumedFrom: string | null = null;
  ended = false;

  constructor(
    readonly file: File,
    readonly options: {
      metadata: Record<string, string>;
      onProgress: (sent: number, total: number) => void;
      onSuccess: () => void;
      onError: (error: Error) => void;
    },
  ) {
    FakeUpload.all.push(this);
  }

  get slot(): number {
    return Number(this.options.metadata.index);
  }

  start(): void {
    this.started += 1;
  }

  succeed(): void {
    this.ended = true;
    this.options.onSuccess();
  }

  fail(message: string): void {
    this.ended = true;
    this.options.onError(new Error(message));
  }

  abort(terminate = false): Promise<void> {
    this.aborted.push(terminate);
    return Promise.resolve();
  }

  findPreviousUploads(): Promise<StoredUpload[]> {
    return Promise.resolve(FakeUpload.previous);
  }

  resumeFromPreviousUpload(stored: StoredUpload): void {
    this.resumedFrom = stored.uploadUrl;
  }
}

vi.mock("tus-js-client", () => ({
  Upload: FakeUpload,
  DetailedError: class DetailedError extends Error {},
  defaultOptions: { fingerprint: async () => "fp", urlStorage: { removeUpload: async () => undefined } },
}));

const { BatchUploader } = await import("./upload-runner");

const ENDPOINT = "/api/tus/vol";
const PLAN = { batchId: "batch", endpoint: ENDPOINT };
const CHUNK = 1024;

const file = (name: string, size: number) => new File([new Uint8Array(size)], name);
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function events() {
  return {
    onProgress: vi.fn<(done: number) => void>(),
    onComplete: vi.fn<(failed: number, firstError?: string) => void>(),
    onError: vi.fn<(message: string) => void>(),
    onFileStart: vi.fn<(slot: number) => void>(),
    onFileDone: vi.fn<(slot: number) => void>(),
    onFileFailed: vi.fn<(slot: number, message: string) => void>(),
    onFileCancelled: vi.fn<(slot: number) => void>(),
  };
}

/** Uploads started and not aborted, by slot. */
const running = () =>
  FakeUpload.all
    .filter((upload) => upload.started > 0 && upload.aborted.length === 0 && !upload.ended)
    .map((upload) => upload.slot)
    .sort();
const uploadOf = (slot: number) => FakeUpload.all.filter((upload) => upload.slot === slot).at(-1)!;

async function begin(files: File[], options: ConstructorParameters<typeof BatchUploader>[4] = {}) {
  const on = events();
  const runner = new BatchUploader(PLAN, files, CHUNK, on, { parallelFiles: 3, ...options });
  runner.start();
  await settle();
  return { runner, on };
}

beforeEach(() => {
  FakeUpload.all = [];
  FakeUpload.previous = [];
});

describe("BatchUploader", () => {
  it("sends at most parallelFiles files at once and starts the next as one finishes", async () => {
    const files = ["a", "b", "c", "d", "e"].map((name) => file(name, 10));
    const { on } = await begin(files);
    expect(running()).toEqual([0, 1, 2]);

    uploadOf(1).succeed();
    await settle();
    expect(running()).toEqual([0, 2, 3]);
    expect(on.onFileDone).toHaveBeenCalledWith(1);
    expect(on.onComplete).not.toHaveBeenCalled();

    for (const slot of [0, 2, 3]) uploadOf(slot).succeed();
    await settle();
    expect(running()).toEqual([4]);
    uploadOf(4).succeed();
    expect(on.onComplete).toHaveBeenCalledExactlyOnceWith(0, undefined);
  });

  it("reports the batch's bytes as finished files plus what each active file sent", async () => {
    const { on } = await begin([file("a", 100), file("b", 200), file("c", 300)]);
    uploadOf(0).options.onProgress(40, 100);
    uploadOf(1).options.onProgress(50, 200);
    expect(on.onProgress).toHaveBeenLastCalledWith(90);
    uploadOf(0).succeed();
    expect(on.onProgress).toHaveBeenLastCalledWith(150);
    uploadOf(2).options.onProgress(10, 300);
    expect(on.onProgress).toHaveBeenLastCalledWith(160);
  });

  it("finishes a batch of empty files", async () => {
    const { on } = await begin([file("a", 0), file("b", 0)]);
    uploadOf(0).succeed();
    uploadOf(1).succeed();
    expect(on.onComplete).toHaveBeenCalledExactlyOnceWith(0, undefined);
  });

  it("pauses every active file and resumes them from the server's offsets", async () => {
    const { runner } = await begin(["a", "b", "c", "d"].map((name) => file(name, 10)));
    runner.pause();
    for (const slot of [0, 1, 2]) expect(uploadOf(slot).aborted).toEqual([false]);
    expect(uploadOf(3)).toBeUndefined();

    runner.resume();
    for (const slot of [0, 1, 2]) expect(uploadOf(slot).started).toBe(2);
    expect(uploadOf(3)).toBeUndefined();
  });

  it("starts no new file while paused", async () => {
    const { runner } = await begin(["a", "b", "c", "d"].map((name) => file(name, 10)));
    runner.pause();
    // An upload that completed just before the pause took effect.
    uploadOf(0).succeed();
    await settle();
    expect(uploadOf(3)).toBeUndefined();
    runner.resume();
    await settle();
    expect(uploadOf(3).started).toBe(1);
  });

  it("cancels a waiting file by skipping it and an active one by discarding it", async () => {
    const { runner, on } = await begin(["a", "b", "c", "d", "e"].map((name) => file(name, 10)));
    expect(runner.cancelFile(3)).toBe(true);
    expect(runner.cancelFile(1)).toBe(true);
    expect(uploadOf(1).aborted).toEqual([true]);
    await settle();
    // Slot 3 was skipped, so slot 4 took the free place.
    expect(running()).toEqual([0, 2, 4]);
    expect(on.onFileCancelled.mock.calls).toEqual([[3], [1]]);

    uploadOf(0).succeed();
    expect(runner.cancelFile(0)).toBe(false);
    expect(runner.cancelFile(3)).toBe(false);
    uploadOf(2).succeed();
    uploadOf(4).succeed();
    expect(on.onComplete).toHaveBeenCalledExactlyOnceWith(0, undefined);
  });

  it("goes on after a failed file with continueOnError and counts it", async () => {
    const { on } = await begin(["a", "b", "c", "d"].map((name) => file(name, 10)), { continueOnError: true });
    uploadOf(1).fail("boom");
    await settle();
    expect(on.onFileFailed).toHaveBeenCalledWith(1, "Upload failed");
    expect(running()).toEqual([0, 2, 3]);
    for (const slot of [0, 2, 3]) uploadOf(slot).succeed();
    expect(on.onComplete).toHaveBeenCalledExactlyOnceWith(1, "Upload failed");
    expect(on.onError).not.toHaveBeenCalled();
  });

  it("stops the other files, keeping their server state, when a file fails without continueOnError", async () => {
    const { on } = await begin(["a", "b", "c", "d"].map((name) => file(name, 10)));
    uploadOf(0).fail("boom");
    uploadOf(2).fail("boom too");
    await settle();
    expect(on.onError).toHaveBeenCalledExactlyOnceWith("Upload failed");
    expect(uploadOf(1).aborted).toEqual([false]);
    expect(uploadOf(2).aborted).toEqual([false]);
    expect(uploadOf(3)).toBeUndefined();
    expect(on.onComplete).not.toHaveBeenCalled();
  });

  it("cancels the whole batch, discarding every active file", async () => {
    const { runner, on } = await begin(["a", "b", "c", "d"].map((name) => file(name, 10)));
    runner.cancel();
    for (const slot of [0, 1, 2]) expect(uploadOf(slot).aborted).toEqual([true]);
    uploadOf(0).succeed();
    await settle();
    expect(uploadOf(3)).toBeUndefined();
    expect(on.onComplete).not.toHaveBeenCalled();
  });

  it("hands one earlier upload to only one of two equal files settling together", async () => {
    const id = (n: number) => String(n).repeat(32);
    FakeUpload.previous = [1, 2].map((n) => ({ size: 10, creationTime: `2026-12-0${n}T00:00:00Z`, urlStorageKey: `key-${n}`, uploadUrl: `${ENDPOINT}/${id(n)}` }));
    const asked: string[] = [];
    const claim = vi.fn(async (_batch: string, _slot: number, uploadId: string) => {
      asked.push(uploadId);
      await settle();
      return true;
    });
    await begin([file("a", 10), file("a", 10)], { resume: { scope: "account", claim } });
    await settle();
    await settle();

    expect(new Set(asked).size).toBe(asked.length);
    const resumed = [uploadOf(0).resumedFrom, uploadOf(1).resumedFrom];
    expect(new Set(resumed)).toEqual(new Set([`${ENDPOINT}/${id(1)}`, `${ENDPOINT}/${id(2)}`]));
    expect(uploadOf(0).started).toBe(1);
    expect(uploadOf(1).started).toBe(1);
  });
});
