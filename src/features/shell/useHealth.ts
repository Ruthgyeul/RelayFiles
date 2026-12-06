"use client";

import { STATUS } from "@/config/policy";
import { useState } from "react";
import { useVisibleInterval } from "@/shared/hooks/useVisibleInterval";
import type { Health } from "@/contracts/health";
import { levelOfHealth, type StatusLevel } from "@/domain/status";
import { apiFetch } from "@/shared/lib/api-client";

/** Overall server status for the footer; null until the first check finishes. Not polled while the tab is hidden. */
export function useHealth(): StatusLevel | null {
  const [level, setLevel] = useState<StatusLevel | null>(null);
  useVisibleInterval(() => {
    apiFetch<Health>("/api/health", { cache: "no-store" })
      .then((health) => setLevel(levelOfHealth(health.status)))
      .catch(() => setLevel("down"));
  }, STATUS.footerPollMs);
  return level;
}
