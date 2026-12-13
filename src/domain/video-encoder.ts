/**
 * Video encoder arguments for conversions (ffmpeg): the CPU (libx264) or a GPU through VAAPI.
 * Decoding stays on the CPU in every case (sources are the formats browsers cannot play, which
 * GPUs often cannot decode either); only the frames are uploaded to the GPU to scale and encode.
 */

/** software = libx264; vaapi = h264_vaapi; vaapi-lp = h264_vaapi on the low-power (VDEnc) path, the only one some Intel GPUs have. */
export type VideoEncoder = "software" | "vaapi" | "vaapi-lp";

export const isHardwareEncoder = (encoder: VideoEncoder): boolean => encoder !== "software";

export interface EncodeSettings {
  /** Output height limit; never enlarged, width kept even. */
  maxHeightPx: number;
  /** libx264 preset and CRF. */
  preset: string;
  crf: number;
  /** h264_vaapi fixed quantizer. */
  vaapiQp: number;
  /** VAAPI render device (/dev/dri/renderD128). */
  device: string;
}

export interface EncoderArgs {
  /** Global options: before the input. */
  before: string[];
  /** Video filter and encoder: after the stream mapping. */
  video: string[];
}

/** `min(<max>\,ih)`: the comma escaped for the filter graph. */
const heightExpr = (maxHeightPx: number) => `min(${maxHeightPx}\\,ih)`;

/** ffmpeg arguments that scale to at most `maxHeightPx` and encode H.264 with `encoder`. */
export function encoderArgs(encoder: VideoEncoder, settings: EncodeSettings): EncoderArgs {
  if (encoder === "software") {
    return {
      before: [],
      video: ["-vf", `scale=-2:${heightExpr(settings.maxHeightPx)}`, "-c:v", "libx264", "-preset", settings.preset, "-crf", String(settings.crf), "-pix_fmt", "yuv420p"],
    };
  }
  return {
    before: ["-vaapi_device", settings.device],
    video: [
      // NV12 is what the encoder takes; the GPU scales after the upload.
      ...["-vf", `format=nv12,hwupload,scale_vaapi=w=-2:h=${heightExpr(settings.maxHeightPx)}`],
      ...["-c:v", "h264_vaapi", "-rc_mode", "CQP", "-qp", String(settings.vaapiQp)],
      ...(encoder === "vaapi-lp" ? ["-low_power", "1"] : []),
    ],
  };
}

/** A one-frame test encode with `encoder` into nothing: it succeeds only when the GPU really encodes. */
export function encoderProbeArgs(encoder: Exclude<VideoEncoder, "software">, device: string, size: string): string[] {
  return [
    ...["-nostdin", "-hide_banner", "-loglevel", "error"],
    ...["-vaapi_device", device],
    ...["-f", "lavfi", "-i", `color=c=black:s=${size}:d=0.1`],
    ...["-vf", "format=nv12,hwupload", "-c:v", "h264_vaapi"],
    ...(encoder === "vaapi-lp" ? ["-low_power", "1"] : []),
    ...["-frames:v", "1", "-f", "null", "-"],
  ];
}

/** The encoders to try, best first, for a VIDEO_HWACCEL setting. */
export function encoderCandidates(mode: "auto" | "vaapi" | "off"): Exclude<VideoEncoder, "software">[] {
  return mode === "off" ? [] : ["vaapi", "vaapi-lp"];
}

/** The encoder as the Server page names it. */
export function encoderLabel(encoder: VideoEncoder): string {
  switch (encoder) {
    case "software":
      return "CPU encoding (libx264)";
    case "vaapi":
      return "GPU encoding (VAAPI)";
    case "vaapi-lp":
      return "GPU encoding (VAAPI, low power)";
  }
}

/**
 * Whether a conversion that just ended should run again on the CPU: it used the GPU, exited
 * with an error of its own (not stopped by a signal) and produced nothing yet.
 */
export function retryOnCpu(encoder: VideoEncoder, exit: { code: number | null; signal: string | null }, producedOutput: boolean): boolean {
  return isHardwareEncoder(encoder) && exit.signal === null && exit.code !== 0 && !producedOutput;
}
