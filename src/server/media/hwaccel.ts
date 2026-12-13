import "server-only";
import { access, constants } from "node:fs/promises";
import { getEnv } from "@/config/env";
import { TRANSCODE } from "@/config/policy";
import { encoderArgs, encoderCandidates, encoderProbeArgs, isHardwareEncoder, type EncoderArgs, type VideoEncoder } from "@/domain/video-encoder";
import { logger } from "../logger";
import { countOne } from "../metrics/counters";
import { runCommand } from "../process/run-command";

const globalForEncoder = globalThis as unknown as { relayVideoEncoder?: { found: Promise<VideoEncoder> | null } };
const state = (globalForEncoder.relayVideoEncoder ??= { found: null });

/** Whether one test frame encodes with `encoder` on the device. */
async function encodes(encoder: Exclude<VideoEncoder, "software">, ffmpeg: string, device: string): Promise<boolean> {
  try {
    await runCommand(ffmpeg, encoderProbeArgs(encoder, device, TRANSCODE.hwProbeSize), { timeoutMs: TRANSCODE.hwProbeTimeoutMs, logFailures: false });
    return true;
  } catch {
    return false;
  }
}

async function detect(): Promise<VideoEncoder> {
  const { VIDEO_HWACCEL, VAAPI_DEVICE, FFMPEG_PATH } = getEnv("jobs");
  const candidates = encoderCandidates(VIDEO_HWACCEL);
  if (candidates.length === 0) return "software";
  // No device in this container or host (a Pi, k3s pods, Compose without the override): no test needed.
  const readable = await access(VAAPI_DEVICE, constants.R_OK | constants.W_OK).then(
    () => true,
    () => false,
  );
  if (readable) for (const encoder of candidates) if (await encodes(encoder, FFMPEG_PATH, VAAPI_DEVICE)) return encoder;
  const reason = readable ? "the device does not encode H.264 (driver missing?)" : "the device is missing or not accessible (render group?)";
  if (VIDEO_HWACCEL === "vaapi") logger.warn(`VIDEO_HWACCEL=vaapi but ${reason}: converting on the CPU`);
  else logger.info(`GPU video encoding unavailable: ${reason}`);
  return "software";
}

/**
 * The encoder this process converts with, found once (a test frame on VAAPI_DEVICE per
 * VIDEO_HWACCEL): the full VAAPI encoder, then its low-power path, else the CPU.
 */
export function videoEncoder(): Promise<VideoEncoder> {
  state.found ??= detect().catch((error: unknown) => {
    logger.warn("GPU video encoding check failed: converting on the CPU", { error });
    return "software" as const;
  });
  return state.found;
}

/**
 * A GPU conversion failed before it produced anything: this process converts on the CPU from
 * now on (the GPU stays unused until a restart checks it again).
 */
export function fallBackToSoftware(failed: VideoEncoder): void {
  if (!isHardwareEncoder(failed)) return;
  logger.warn("GPU video conversion failed: converting on the CPU from now on", { encoder: failed });
  state.found = Promise.resolve("software");
  void countOne("transcodes_hw_fallback");
}

/** Encoder arguments of the configured limits for `encoder`. */
export function encoderArgsOf(encoder: VideoEncoder): EncoderArgs {
  return encoderArgs(encoder, {
    maxHeightPx: TRANSCODE.maxHeightPx,
    preset: TRANSCODE.preset,
    crf: TRANSCODE.crf,
    vaapiQp: TRANSCODE.vaapiQp,
    device: getEnv("jobs").VAAPI_DEVICE,
  });
}
