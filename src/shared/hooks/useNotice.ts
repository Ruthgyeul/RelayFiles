"use client";

import { useCallback, useRef, useState } from "react";
import { NOTICE } from "@/config/policy";

/** A button in a notice ("Undo"); running it closes the notice. */
export interface NoticeAction {
  label: string;
  run: () => void;
}

/** success: a confirmation (check mark, read politely); error: a failure (read at once, stays longer, can be closed). */
export type NoticeTone = "success" | "error";

export interface NoticeOptions {
  action?: NoticeAction;
  tone?: NoticeTone;
}

export interface Notice {
  message: string;
  tone: NoticeTone;
  action?: NoticeAction;
  /** Closes the notice now. */
  dismiss: () => void;
}

/** Options of a notice that reports a failure. */
export const ERROR_NOTICE: NoticeOptions = { tone: "error" };

export type Notify = (message: string, options?: NoticeOptions) => void;

/** The current short notice and a function that shows a new one (replacing the previous). */
export function useNotice(): [Notice | null, Notify] {
  const [notice, setNotice] = useState<Notice | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const notify = useCallback<Notify>((message, { action, tone = "success" } = {}) => {
    clearTimeout(timer.current);
    const dismiss = () => {
      clearTimeout(timer.current);
      setNotice(null);
    };
    setNotice({ message, tone, dismiss, ...(action ? { action: { label: action.label, run: () => (dismiss(), action.run()) } } : {}) });
    timer.current = setTimeout(dismiss, tone === "error" ? NOTICE.errorMs : action ? NOTICE.actionMs : NOTICE.showMs);
  }, []);
  return [notice, notify];
}
