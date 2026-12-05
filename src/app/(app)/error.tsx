"use client";

import { ErrorCard } from "@/features/errors/ErrorScreen";
import { ERROR_PRESETS } from "@/shared/ui/error-presets";
import { Button } from "@/shared/ui/Button";
import { ButtonLink } from "@/shared/ui/ButtonLink";

/**
 * Unexpected error in an app page, shown inside the shell: navigation, the account menu and the
 * transfers panel (uploads in progress) stay. The digest matches the server log entry.
 */
export default function AppError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <div className="flex justify-center py-6">
      <ErrorCard
        preset={ERROR_PRESETS["500"]}
        reference={error.digest}
        actions={
          <>
            <Button variant="primary" size={40} icon="arrows-clockwise" hoverable onClick={() => retry()}>
              Try again
            </Button>
            <ButtonLink href="/" icon="house">
              Go home
            </ButtonLink>
          </>
        }
      />
    </div>
  );
}
