"use client";

import { ERROR_NOTICE } from "@/shared/hooks/useNotice";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { ServerSnapshot } from "@/contracts/server-metrics";
import type { ServerSettings } from "@/contracts/server-settings";
import { usePageTitle } from "@/features/shell/usePageTitle";
import { useShell } from "@/features/shell/ShellProvider";
import { errorMessage } from "@/shared/lib/api-client";
import { AnnouncementCard } from "./AnnouncementCard";
import { AuditCard } from "./AuditCard";
import { ServerMetrics } from "./ServerMetrics";
import { settingsApi } from "./settings-api";
import { SignupCard } from "./SignupCard";
import { COPY_FAILED, copyText } from "@/shared/lib/clipboard";


/** Admin "Server" page: announcement, live metrics, services, new accounts and the audit log. */
export function ServerPage({ settings, snapshot }: { settings: ServerSettings; snapshot: ServerSnapshot }) {
  usePageTitle("Server");
  const router = useRouter();
  const { notify } = useShell();
  const [busy, setBusy] = useState(false);
  // Each saved change adds an audit entry; the log reloads from the newest one.
  const [changes, setChanges] = useState(0);

  const run = async (action: () => Promise<string | null>) => {
    setBusy(true);
    try {
      const message = await action();
      if (message) notify(message);
      setChanges((count) => count + 1);
      router.refresh();
    } catch (caught) {
      notify(errorMessage(caught), ERROR_NOTICE);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <AnnouncementCard
        key={settings.announcement?.id ?? "none"}
        announcement={settings.announcement}
        busy={busy}
        notify={notify}
        onPublish={(text, level) =>
          void run(async () => {
            await settingsApi.publish(text, level);
            return "Announcement published";
          })
        }
        onTakeDown={() =>
          void run(async () => {
            await settingsApi.takeDown();
            return "Announcement removed";
          })
        }
      />
      <ServerMetrics initial={snapshot} />
      <SignupCard
        mode={settings.signupMode}
        anonTotalQuota={settings.anonTotalQuota}
        invites={settings.invites}
        busy={busy}
        onMode={(mode) =>
          void run(async () => {
            await settingsApi.signupMode(mode);
            return null;
          })
        }
        onGenerate={(limits) =>
          void run(async () => {
            await settingsApi.newInvite(limits);
            return null;
          })
        }
        onCopy={(code) => {
          void copyText(code).then((copied) => (copied ? notify("Code copied") : notify(COPY_FAILED, ERROR_NOTICE)));
        }}
        onRevoke={(code) =>
          void run(async () => {
            await settingsApi.revokeInvite(code);
            return null;
          })
        }
      />
      <AuditCard changes={changes} />
    </div>
  );
}
