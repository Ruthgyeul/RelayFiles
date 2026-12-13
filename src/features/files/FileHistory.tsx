"use client";

import { useState } from "react";
import { CLOCK_TICK_MS } from "@/config/policy";
import type { FileActivityDto, FileActivityPage } from "@/contracts/nodes";
import { formatAgo, formatDateTime } from "@/domain/format";
import { useApiQuery } from "@/shared/hooks/useApiQuery";
import { useNow } from "@/shared/hooks/useNow";
import { errorMessage } from "@/shared/lib/api-client";
import { filesApi } from "@/shared/lib/files-api";
import { Icon } from "@/shared/ui/icon/Icon";
import { HISTORY_LOOK, historyContext, historyText } from "./history-look";

/** Older pages loaded with "Show older", kept for the item they were loaded for. */
interface Older {
  nodeId: string;
  entries: FileActivityDto[];
  next: string | null;
}

/**
 * Properties "History": what happened to the item, newest first, and for a folder to what is
 * (or was) inside it. A page at a time; older pages load on request.
 */
export function FileHistory({ nodeId }: { nodeId: string }) {
  const now = useNow(true, CLOCK_TICK_MS.minutes);
  const first = useApiQuery<FileActivityPage>(nodeId, (id) => filesApi.history(id));
  const [older, setOlder] = useState<Older | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const page = first.status === "ready" ? first.data : null;
  const extra = older?.nodeId === nodeId ? older : null;
  const entries = page ? [...page.entries, ...(extra?.entries ?? [])] : [];
  const next = extra ? extra.next : (page?.nextCursor ?? null);

  const loadOlder = async () => {
    if (!next) return;
    setLoading(true);
    setError(null);
    try {
      const more = await filesApi.history(nodeId, next);
      setOlder({ nodeId, entries: [...(extra?.entries ?? []), ...more.entries], next: more.nextCursor });
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setLoading(false);
    }
  };

  return (
    <section aria-label="History" className="pt-3">
      <h3 className="pb-1 text-[11px] font-extrabold tracking-[.06em] text-t4">HISTORY</h3>
      {first.error && <p className="py-2 text-[13px] text-danger-text">{first.error}</p>}
      {page && entries.length === 0 && <p className="py-2 text-[13px] text-t4">Nothing recorded yet. Uploads, renames, moves and deletes will show up here.</p>}
      <ul className="m-0 list-none p-0">
        {entries.map((entry) => {
          const look = HISTORY_LOOK[entry.action];
          const context = historyContext(entry);
          return (
            <li key={entry.id} className="flex items-center gap-3 border-b border-card-line py-2">
              <span className="flex size-7 shrink-0 items-center justify-center rounded-[8px] bg-btn">
                <Icon name={look.icon} style={{ color: look.color }} />
              </span>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate text-[13px] font-semibold text-t1">{historyText(entry)}</span>
                {context && <span className="truncate text-[12px] text-t4">{context}</span>}
              </div>
              <time dateTime={entry.at} title={formatDateTime(entry.at)} className="shrink-0 text-[12px] text-t4">
                {formatAgo(Date.parse(entry.at), now)}
              </time>
            </li>
          );
        })}
      </ul>
      {error && <p className="py-2 text-[13px] text-danger-text">{error}</p>}
      {next && (
        <button type="button" disabled={loading} onClick={() => void loadOlder()} className="mt-2 border-0 bg-transparent px-0 py-1 text-[12px] font-semibold text-accent-icon disabled:text-t4">
          {loading ? "Loading…" : "Show older"}
        </button>
      )}
    </section>
  );
}
