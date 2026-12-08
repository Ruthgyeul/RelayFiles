"use client";

import { useEffect, useRef } from "react";
import { hasOwnName, pastedFileName } from "@/domain/paste";
import { isTypingTarget } from "@/features/shortcuts/shortcuts";
import type { UploadEntry } from "./read-drop";
import { useTransferActions, type UploadTarget } from "./transfers-context";

/** The files of a paste, nameless ones named by the time of the paste (domain/paste.ts). */
export function pastedEntries(files: readonly File[], at: Date): UploadEntry[] {
  let nameless = 0;
  return files.map((file) => {
    const name = pastedFileName(file.name, file.type, at, hasOwnName(file.name) ? 0 : nameless++);
    const renamed = name === file.name ? file : new File([file], name, { type: file.type, lastModified: file.lastModified });
    return { file: renamed, rel: name };
  });
}

/**
 * Ctrl/Cmd+V with files on the clipboard (a screenshot, files copied in the file manager)
 * uploads them into `target`, like a drop. Text pastes and pastes into a text field or an open
 * dialog are left alone. `target` null: nothing is pasted here.
 */
export function usePasteUpload(target: UploadTarget | null): void {
  const { upload } = useTransferActions();
  const latest = useRef({ upload, target });
  useEffect(() => {
    latest.current = { upload, target };
  });

  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      const { upload: send, target: into } = latest.current;
      if (!into || isTypingTarget(event.target) || document.querySelector('[role="dialog"]')) return;
      const files = [...(event.clipboardData?.files ?? [])];
      if (files.length === 0) return;
      event.preventDefault();
      send(pastedEntries(files, new Date()), into);
    };
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
  }, []);
}
