import { describe, expect, it } from "vitest";
import { encoderArgs, encoderCandidates, encoderLabel, encoderProbeArgs, isHardwareEncoder, retryOnCpu } from "./video-encoder";

const settings = { maxHeightPx: 720, preset: "veryfast", crf: 23, vaapiQp: 24, device: "/dev/dri/renderD128" };

describe("encoderArgs", () => {
  it("scales and encodes on the CPU with libx264", () => {
    expect(encoderArgs("software", settings)).toEqual({
      before: [],
      video: ["-vf", "scale=-2:min(720\\,ih)", "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p"],
    });
  });

  it("uploads to the VAAPI device, scales there and encodes with a fixed quantizer", () => {
    expect(encoderArgs("vaapi", settings)).toEqual({
      before: ["-vaapi_device", "/dev/dri/renderD128"],
      video: ["-vf", "format=nv12,hwupload,scale_vaapi=w=-2:h=min(720\\,ih)", "-c:v", "h264_vaapi", "-rc_mode", "CQP", "-qp", "24"],
    });
  });

  it("asks for the low-power path", () => {
    expect(encoderArgs("vaapi-lp", settings).video.slice(-2)).toEqual(["-low_power", "1"]);
    expect(encoderArgs("vaapi", settings).video).not.toContain("-low_power");
  });
});

describe("encoderProbeArgs", () => {
  it("encodes one frame of the device into nothing", () => {
    const args = encoderProbeArgs("vaapi-lp", "/dev/dri/renderD129", "256x256");
    expect(args.join(" ")).toBe(
      "-nostdin -hide_banner -loglevel error -vaapi_device /dev/dri/renderD129 -f lavfi -i color=c=black:s=256x256:d=0.1 -vf format=nv12,hwupload -c:v h264_vaapi -low_power 1 -frames:v 1 -f null -",
    );
    expect(encoderProbeArgs("vaapi", "/dev/dri/renderD128", "256x256")).not.toContain("-low_power");
  });
});

describe("encoderCandidates", () => {
  it("tries the full and then the low-power encoder unless off", () => {
    expect(encoderCandidates("auto")).toEqual(["vaapi", "vaapi-lp"]);
    expect(encoderCandidates("vaapi")).toEqual(["vaapi", "vaapi-lp"]);
    expect(encoderCandidates("off")).toEqual([]);
  });
});

describe("labels", () => {
  it("names each encoder", () => {
    expect(encoderLabel("software")).toBe("CPU encoding (libx264)");
    expect(encoderLabel("vaapi")).toBe("GPU encoding (VAAPI)");
    expect(encoderLabel("vaapi-lp")).toBe("GPU encoding (VAAPI, low power)");
    expect(isHardwareEncoder("software")).toBe(false);
    expect(isHardwareEncoder("vaapi-lp")).toBe(true);
  });
});

describe("retryOnCpu", () => {
  it("runs a GPU conversion again only when it failed by itself before any output", () => {
    expect(retryOnCpu("vaapi", { code: 1, signal: null }, false)).toBe(true);
    expect(retryOnCpu("vaapi-lp", { code: 234, signal: null }, false)).toBe(true);
    expect(retryOnCpu("vaapi", { code: 1, signal: null }, true)).toBe(false);
    expect(retryOnCpu("vaapi", { code: null, signal: "SIGKILL" }, false)).toBe(false);
    expect(retryOnCpu("vaapi", { code: 0, signal: null }, false)).toBe(false);
    expect(retryOnCpu("software", { code: 1, signal: null }, false)).toBe(false);
  });
});
