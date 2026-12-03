"use client";

import { Logo } from "@/shared/ui/Display";
import { AccountSection } from "./AccountSection";
import { ControlsSection } from "./ControlsSection";
import { DataSection } from "./DataSection";
import { FeedbackSection } from "./FeedbackSection";
import { OverlaysSection } from "./OverlaysSection";
import { TokensSection } from "./TokensSection";

/** Renders every shared primitive with its variants for review. */
export function UiCatalog() {
  return (
    <main className="mx-auto flex w-full max-w-[880px] flex-col gap-8 px-4 pt-7 pb-14">
      <header className="flex flex-col gap-3">
        <Logo size={28} withText className="text-[18px]" />
        <p className="m-0 text-[13px] text-t4">Shared UI primitives from the design prototype. Development only.</p>
      </header>
      <TokensSection />
      <ControlsSection />
      <FeedbackSection />
      <DataSection />
      <OverlaysSection />
      <AccountSection />
    </main>
  );
}
