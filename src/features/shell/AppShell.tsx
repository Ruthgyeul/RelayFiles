"use client";

import { ERROR_NOTICE } from "@/shared/hooks/useNotice";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { NewTokenDialog } from "@/features/account/NewTokenDialog";
import { ReauthGate } from "@/features/account/ReauthDialog";
import { SignInDialog } from "@/features/account/SignInDialog";
import { isTypingTarget } from "@/features/shortcuts/shortcuts";
import { GlobalSearchDialog } from "@/features/search/GlobalSearchDialog";
import { SearchButton } from "@/features/search/SearchButton";
import { ShortcutsDialog } from "@/features/shortcuts/ShortcutsDialog";
import { COPY_FAILED } from "@/shared/lib/clipboard";
import { readLocalSetting, writeLocalSetting } from "@/shared/lib/local-setting";
import { AppFooter } from "./AppFooter";
import { AppHeader } from "./AppHeader";
import type { AnnouncementDto } from "@/contracts/server-settings";
import { BannerStack } from "./BannerStack";
import { Drawer } from "./Drawer";
import { activeNavItem } from "./nav";
import { PageTitleContext } from "./usePageTitle";
import { useShell } from "./ShellProvider";
import { Sidebar } from "./Sidebar";
import { Toasts } from "./Toasts";

const SIDEBAR_KEY = "relay.sidebarCollapsed";
const DESKTOP_QUERY = "(min-width: 1024px)";
const isBoolean = (value: unknown): value is boolean => typeof value === "boolean";

/**
 * Signed-in application frame: sidebar or drawer, header, banners, page, footer, dialogs.
 * Rendered inside ShellProvider (and TransfersProvider) by the app layout, which composes them
 * so the shell does not import the features that use it.
 */
export function AppShell({ announcement, children }: { announcement: AnnouncementDto | null; children: ReactNode }) {
  const shell = useShell();
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  // Global search covers the active account's files; the design offers it in the File Manager.
  const searchAvailable = pathname === "/files" || pathname.startsWith("/files/");
  const [pageTitle, setPageTitle] = useState<string | null>(null);

  // The collapsed sidebar is a per-device preference, read after hydration.
  useEffect(() => {
    const saved = readLocalSetting(SIDEBAR_KEY, isBoolean);
    if (saved) queueMicrotask(() => setCollapsed(true));
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k" && searchAvailable) {
        event.preventDefault();
        setSearchOpen((open) => !open);
        return;
      }
      if (event.key === "?" && !isTypingTarget(event.target)) setShortcutsOpen((open) => !open);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [searchAvailable]);

  const toggleNavigation = () => {
    if (window.matchMedia(DESKTOP_QUERY).matches) {
      setCollapsed((value) => {
        writeLocalSetting(SIDEBAR_KEY, !value);
        return !value;
      });
    } else {
      setDrawerOpen((open) => !open);
    }
  };
  const closeDrawer = useCallback(() => setDrawerOpen(false), []);
  const title = pageTitle ?? activeNavItem(pathname)?.title ?? "RelayFiles";

  return (
    <PageTitleContext value={setPageTitle}>
      <div className="flex min-h-dvh bg-bg text-t1">
        <Sidebar collapsed={collapsed} />
        <div className="flex min-h-dvh min-w-0 flex-1 flex-col">
          <AppHeader title={title} onMenu={toggleNavigation} menuExpanded={drawerOpen} action={searchAvailable ? <SearchButton onClick={() => setSearchOpen(true)} /> : undefined} />
          <Drawer open={drawerOpen} onClose={closeDrawer} />
          <main className="mx-auto box-border flex w-full max-w-[880px] flex-1 flex-col gap-3 px-4 pt-7 pb-14">
            <BannerStack announcement={announcement} />
            {children}
          </main>
          <AppFooter onShortcuts={() => setShortcutsOpen(true)} />
        </div>
      </div>
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
      {searchOpen && <GlobalSearchDialog open onClose={() => setSearchOpen(false)} notify={shell.notify} />}
      <SignInDialog
        open={shell.signInOpen}
        onClose={shell.closeSignIn}
        signupMode={shell.session.signupMode}
        onSignedIn={(session) => {
          shell.applySession(session);
          const account = session.accounts.find((item) => item.id === session.activeAccountId);
          if (account) shell.notify(`Signed in as ${account.name}`);
        }}
        onCreated={shell.accountCreated}
      />
      <NewTokenDialog account={shell.tokenToSave} onDone={shell.finishSaveToken} onCopied={(copied) => (copied ? shell.notify("Token copied") : shell.notify(COPY_FAILED, ERROR_NOTICE))} />
      <ReauthGate />
      <Toasts />
    </PageTitleContext>
  );
}
