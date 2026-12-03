import "server-only";
import { logger } from "../logger";

/**
 * The steps of one maintenance run that failed. Each step runs on its own: a failure is logged
 * and noted, and the run goes on, so one broken step never skips the ones after it day after day.
 */
export class StepLog {
  readonly failed: string[] = [];

  /** Runs one step; undefined when it failed. */
  async run<T>(name: string, step: () => Promise<T>): Promise<T | undefined> {
    try {
      return await step();
    } catch (error) {
      this.fail(name, error);
      return undefined;
    }
  }

  /** Notes a failed step (once per name) and logs its error. */
  fail(name: string, error: unknown, meta: Record<string, unknown> = {}): void {
    logger.warn("maintenance step failed", { step: name, ...meta, error });
    if (!this.failed.includes(name)) this.failed.push(name);
  }
}
