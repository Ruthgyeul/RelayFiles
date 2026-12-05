"use client";

import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import "@/shared/styles/globals.css";
import { ErrorScreen } from "@/features/errors/ErrorScreen";
import { ERROR_PRESETS } from "@/shared/ui/error-presets";
import { Button } from "@/shared/ui/Button";

/** Replaces the root layout when it fails. It renders its own document with the same styles. */
export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <html lang="en">
      <body>
        <title>Something went wrong · RelayFiles</title>
        <ErrorScreen
          preset={ERROR_PRESETS["500"]}
          reference={error.digest}
          actions={
            <Button variant="primary" size={40} icon="arrows-clockwise" hoverable onClick={() => retry()}>
              Try again
            </Button>
          }
        />
      </body>
    </html>
  );
}
