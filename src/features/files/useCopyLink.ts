"use client";

import { ERROR_NOTICE } from "@/shared/hooks/useNotice";
import { useShell } from "@/features/shell/ShellProvider";
import { canShareLink, COPY_FAILED, copyText, shareLink } from "@/shared/lib/clipboard";

/**
 * Copies text with a toast ("Copy failed" when it did not reach the clipboard); links say when
 * only the owner can open them. On a phone or tablet a link opens the share sheet instead, and is
 * copied when the browser refuses it.
 */
export function useCopyLink() {
  const { notify } = useShell();
  const copyWithNotice = (text: string, message: string) => {
    void copyText(text).then((copied) => (copied ? notify(message) : notify(COPY_FAILED, ERROR_NOTICE)));
  };
  const copyLink = (url: string, visibility: "private" | "public") => {
    const copy = () => copyWithNotice(url, visibility === "public" ? "Link copied" : "Link copied · private, only you can open it");
    if (canShareLink(url)) void shareLink(url).then((result) => result === "failed" && copy());
    else copy();
  };
  return { copyText: copyWithNotice, copyLink };
}
