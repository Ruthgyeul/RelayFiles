import { describe, expect, it, vi } from "vitest";
import { logger } from "../logger";
import { StepLog } from "./step-log";

describe("StepLog", () => {
  it("returns a step's result and notes nothing when it works", async () => {
    const steps = new StepLog();
    expect(await steps.run("ok", async () => 3)).toBe(3);
    expect(steps.failed).toEqual([]);
  });

  it("logs a failed step, notes its name once and lets the next steps run", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => logger);
    const steps = new StepLog();
    expect(await steps.run("audit log", () => Promise.reject(new Error("db down")))).toBeUndefined();
    steps.fail("audit log", new Error("again"));
    steps.fail("volume purge", new Error("EIO"), { volumeId: "v1" });
    expect(await steps.run("next", async () => "ran")).toBe("ran");
    expect(steps.failed).toEqual(["audit log", "volume purge"]);
    expect(warn).toHaveBeenCalledWith("maintenance step failed", expect.objectContaining({ step: "volume purge", volumeId: "v1" }));
  });
});
