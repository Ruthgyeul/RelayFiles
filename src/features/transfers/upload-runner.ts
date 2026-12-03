import type { Upload, UploadOptions } from "tus-js-client";
import { UPLOAD } from "@/config/policy";
import { UPLOAD_METADATA } from "@/contracts/uploads";
import { resumeCandidates } from "./resume-candidates";

export interface BatchPlan {
  batchId: string;
  endpoint: string;
}

export interface RunnerEvents {
  /** Bytes sent so far across the batch (finished files plus what the files being sent sent). */
  onProgress: (done: number) => void;
  /** Every file was sent, cancelled or (with `continueOnError`) failed; `failed` counts the last. */
  onComplete: (failed: number, firstError?: string) => void;
  /** The batch stopped on a failed file (without `continueOnError`). */
  onError: (message: string) => void;
}

/** Per-file events for the transfer card's file list (all optional). */
export interface FileEvents {
  onFileStart?: (slot: number) => void;
  onFileProgress?: (slot: number, sent: number) => void;
  onFileDone?: (slot: number) => void;
  onFileFailed?: (slot: number, message: string) => void;
  onFileCancelled?: (slot: number) => void;
}

/** Continuing uploads a reload interrupted (signed-in uploads; upload-only links start over). */
export interface ResumeOptions {
  /** Keeps one account's stored uploads apart from another's on a shared device (the account id). */
  scope: string;
  /** Asks the server to hand an earlier unfinished upload to this batch's file `slot`; false when it can't. */
  claim: (batchId: string, slot: number, uploadId: string) => Promise<boolean>;
}

export interface RunnerOptions {
  /** A failed file is reported and the next one starts, instead of stopping the batch. */
  continueOnError?: boolean;
  resume?: ResumeOptions;
  /** Files sent at the same time (default UPLOAD.parallelFiles). */
  parallelFiles?: number;
}

/**
 * tus-js-client, loaded with the first upload instead of with every page (the transfers panel is
 * part of the app shell). Null until then.
 */
let tus: typeof import("tus-js-client") | null = null;
let loading: Promise<typeof import("tus-js-client")> | null = null;
function loadTus(): Promise<typeof import("tus-js-client")> {
  loading ??= import("tus-js-client").then((module) => (tus = module));
  return loading;
}

/** Waits before retrying a failed chunk (connection drops); 4xx answers are not retried. */
const RETRY_DELAYS_MS = [0, 1_000, 3_000, 5_000, 10_000];
const HTTP_CLIENT_ERROR = 400;
const HTTP_SERVER_ERROR = 500;
/** Statuses tus treats as temporary (offset conflict, locked), and the proxy's rate limit (Retry-After). */
const RETRYABLE_CLIENT_STATUSES = new Set([409, 423, 429]);

function statusOf(error: Error): number | null {
  return tus && error instanceof tus.DetailedError ? (error.originalResponse?.getStatus() ?? null) : null;
}

/** Client-safe message from a tus error (the server answers with a plain message body). */
function messageOf(error: Error): string {
  if (tus && error instanceof tus.DetailedError) {
    const status = error.originalResponse?.getStatus() ?? 0;
    const body = error.originalResponse?.getBody()?.trim();
    if (status >= HTTP_CLIENT_ERROR && body && body.length < 300 && !body.startsWith("<")) return body;
    if (!error.originalResponse) return "Connection lost";
  }
  return "Upload failed";
}

/** One file being sent: its tus upload and the bytes the server acknowledged so far. */
interface ActiveFile {
  upload: Upload;
  sent: number;
  /** Decided whether it continues an earlier upload; it may start (and restart after a pause). */
  settled: boolean;
}

/**
 * Sends the files of one upload batch through tus, up to `parallelFiles` at a time in slot
 * order, so a batch can be paused, resumed from the server's offsets, or cancelled as a unit or
 * file by file. The server places each slot on its own, in whatever order they finish.
 */
export class BatchUploader {
  /** The next slot to start. */
  private nextSlot = 0;
  private readonly active = new Map<number, ActiveFile>();
  /** Bytes of the files that finished. */
  private finishedBytes = 0;
  private paused = false;
  private cancelled = false;
  /** A file failed without `continueOnError`: the batch stopped and reported it once. */
  private stopped = false;
  private completed = false;
  /** Slots cancelled before they started. */
  private readonly skipped = new Set<number>();
  private failed = 0;
  private firstError: string | undefined;
  /** Earlier uploads this batch already continues (two equal files must not share one). */
  private readonly claimed = new Set<string>();
  /** Earlier uploads a file of this batch is asking the server for right now. */
  private readonly claiming = new Set<string>();
  private readonly parallelFiles: number;

  constructor(
    private readonly plan: BatchPlan,
    private readonly files: File[],
    private readonly chunkSize: number,
    private readonly events: RunnerEvents & FileEvents,
    private readonly options: RunnerOptions = {},
  ) {
    this.parallelFiles = Math.max(1, options.parallelFiles ?? UPLOAD.parallelFiles);
  }

  start(): void {
    this.paused = false;
    // The first files start once tus-js-client is loaded; pause, resume and cancel meanwhile only
    // change the flags that pump() reads.
    loadTus().then(
      () => this.pump(),
      () => this.events.onError("Uploads could not start. Reload the page and try again."),
    );
  }

  pause(): void {
    this.paused = true;
    for (const file of this.active.values()) void file.upload.abort();
  }

  resume(): void {
    if (!this.paused || this.cancelled || this.stopped) return;
    this.paused = false;
    // Files still being decided start once that is done.
    for (const file of this.active.values()) if (file.settled) file.upload.start();
    this.pump();
  }

  /** Stops the batch and asks the server to discard the unfinished files. */
  cancel(): void {
    this.cancelled = true;
    for (const file of this.active.values()) void file.upload.abort(true).catch(() => undefined);
    this.active.clear();
  }

  /**
   * Cancels one file: one not started yet is skipped; one being sent is discarded on the server
   * (tus DELETE gives its reserved space back) and the next waiting file takes its place. A
   * finished file stays (false).
   */
  cancelFile(slot: number): boolean {
    if (this.cancelled || slot < 0 || slot >= this.files.length || this.skipped.has(slot)) return false;
    const file = this.active.get(slot);
    if (file) {
      this.active.delete(slot);
      this.events.onFileCancelled?.(slot);
      this.reportProgress();
      void file.upload.abort(true).catch(() => undefined);
      this.pump();
      return true;
    }
    if (slot < this.nextSlot) return false;
    this.skipped.add(slot);
    this.events.onFileCancelled?.(slot);
    this.pump();
    return true;
  }

  /** Starts waiting files while fewer than `parallelFiles` are being sent; reports the end once. */
  private pump(): void {
    // Not loaded yet: start() calls this again once it is.
    if (!tus || this.paused || this.cancelled || this.stopped || this.completed) return;
    while (this.active.size < this.parallelFiles) {
      while (this.skipped.has(this.nextSlot)) this.nextSlot += 1;
      if (this.nextSlot >= this.files.length) break;
      this.launch(this.nextSlot);
      this.nextSlot += 1;
    }
    if (this.active.size === 0 && this.nextSlot >= this.files.length) {
      this.completed = true;
      this.events.onComplete(this.failed, this.firstError);
    }
  }

  /** Bytes sent so far across the batch: finished files plus what the active ones sent. */
  private reportProgress(): void {
    let sent = this.finishedBytes;
    for (const file of this.active.values()) sent += file.sent;
    this.events.onProgress(sent);
  }

  private launch(slot: number): void {
    const file = this.files[slot]!;
    const current = () => this.active.get(slot)?.upload === upload;
    this.events.onFileStart?.(slot);
    const upload: Upload = new tus!.Upload(file, {
      endpoint: this.plan.endpoint,
      chunkSize: this.chunkSize,
      retryDelays: RETRY_DELAYS_MS,
      removeFingerprintOnSuccess: true,
      // Stored in localStorage only where a later batch may continue it.
      storeFingerprintForResuming: this.options.resume !== undefined,
      ...this.fingerprintOption(),
      metadata: {
        [UPLOAD_METADATA.batch]: this.plan.batchId,
        [UPLOAD_METADATA.index]: String(slot),
        [UPLOAD_METADATA.filename]: file.name,
        [UPLOAD_METADATA.lastModified]: String(file.lastModified),
      },
      onShouldRetry: (error) => {
        const status = statusOf(error);
        return status === null || status >= HTTP_SERVER_ERROR || RETRYABLE_CLIENT_STATUSES.has(status);
      },
      onProgress: (sent) => {
        const entry = this.active.get(slot);
        if (entry?.upload !== upload) return;
        entry.sent = sent;
        this.events.onFileProgress?.(slot, sent);
        this.reportProgress();
      },
      onSuccess: () => {
        if (!current()) return;
        this.active.delete(slot);
        this.finishedBytes += file.size;
        this.events.onFileDone?.(slot);
        this.reportProgress();
        this.pump();
      },
      onError: (error) => {
        if (this.paused || this.cancelled || this.stopped || !current()) return;
        const message = messageOf(error);
        if (!this.options.continueOnError) return this.stop(message);
        this.active.delete(slot);
        this.failed += 1;
        this.firstError ??= message;
        this.events.onFileFailed?.(slot, message);
        this.reportProgress();
        this.pump();
      },
    });
    this.active.set(slot, { upload, sent: 0, settled: false });
    void this.settle(upload, file, slot);
  }

  /**
   * A file failed and the batch does not go on without it: the other files stop where they are
   * (their server state stays, so a later batch can continue them) and the failure is reported once.
   */
  private stop(message: string): void {
    this.stopped = true;
    for (const file of this.active.values()) void file.upload.abort();
    this.events.onError(message);
  }

  private fingerprintOption(): Pick<UploadOptions, "fingerprint"> {
    const scope = this.options.resume?.scope;
    if (!scope) return {};
    const fingerprint = tus?.defaultOptions.fingerprint;
    if (!fingerprint) return {};
    return { fingerprint: async (file, options) => `${await fingerprint(file, options)}-${scope}` };
  }

  /**
   * Continues an earlier unfinished upload of the same file when the server hands it to this
   * slot (the page was reloaded mid-upload), then starts. Stored uploads the server refuses
   * (finished, expired, changed) are forgotten. Files of this batch settle at the same time, so a
   * candidate is marked as being claimed before asking, and no other file asks for it meanwhile.
   */
  private async settle(upload: Upload, file: File, slot: number): Promise<void> {
    const current = () => this.active.get(slot)?.upload === upload && !this.cancelled;
    const resume = this.options.resume;
    if (resume) {
      try {
        const stored = await upload.findPreviousUploads();
        const taken = new Set([...this.claimed, ...this.claiming]);
        for (const candidate of resumeCandidates(stored, file.size, this.plan.endpoint, taken, UPLOAD.resumeCandidates)) {
          if (!current()) return;
          if (this.claimed.has(candidate.uploadId) || this.claiming.has(candidate.uploadId)) continue;
          this.claiming.add(candidate.uploadId);
          let granted = false;
          try {
            granted = await resume.claim(this.plan.batchId, slot, candidate.uploadId);
          } finally {
            this.claiming.delete(candidate.uploadId);
          }
          if (granted) {
            this.claimed.add(candidate.uploadId);
            upload.resumeFromPreviousUpload(candidate.stored);
            break;
          }
          await tus?.defaultOptions.urlStorage.removeUpload(candidate.stored.urlStorageKey);
        }
      } catch {
        // Storage blocked or the server unreachable: send the file from the start.
      }
    }
    const entry = this.active.get(slot);
    if (!current() || !entry) return;
    entry.settled = true;
    if (!this.paused && !this.stopped) upload.start();
  }
}
