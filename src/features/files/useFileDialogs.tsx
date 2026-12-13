"use client";

import { ERROR_NOTICE } from "@/shared/hooks/useNotice";
import { useRouter } from "next/navigation";
import { lazy, Suspense, useState, type ReactNode } from "react";
import type { CoverSetting, NodeItem } from "@/contracts/nodes";
import { deleteText, itemsLabel } from "@/domain/trash";
import { nameError, splitExtension } from "@/domain/names";
import { useShell } from "@/features/shell/ShellProvider";
import { errorMessage } from "@/shared/lib/api-client";
import { ConfirmDialog } from "@/shared/ui/ConfirmDialog";
import { PromptDialog } from "@/shared/ui/PromptDialog";
import type { ActivityRequest } from "./ActivityDialog";
import type { FileRequestsRequest } from "./FileRequestsDialog";
import { favoritesApi } from "@/shared/lib/favorites-api";
import { filesApi } from "@/shared/lib/files-api";
import { kindOf } from "@/shared/ui/node-kind";
import type { MoveRequest } from "./MoveDialog";
import type { SettingsRequest } from "./SettingsDialog";
import type { TagsRequest } from "./TagsDialog";
import { undoDelete } from "./undo-delete";
import type { ApplyChange } from "./useOptimisticList";

/** Loaded when first opened: the dialogs are not part of the list's first load. */
const ActivityDialog = lazy(() => import("./ActivityDialog").then((module) => ({ default: module.ActivityDialog })));
const FileRequestsDialog = lazy(() => import("./FileRequestsDialog").then((module) => ({ default: module.FileRequestsDialog })));
const MoveDialog = lazy(() => import("./MoveDialog").then((module) => ({ default: module.MoveDialog })));
const SettingsDialog = lazy(() => import("./SettingsDialog").then((module) => ({ default: module.SettingsDialog })));
const TagsDialog = lazy(() => import("./TagsDialog").then((module) => ({ default: module.TagsDialog })));

interface Context {
  isAdmin: boolean;
  accountDeletesAt: string | null;
  linkOf: (linkId: string) => string;
  /** Called after any change so the page reloads its data and clears the selection. */
  onChanged: () => void;
  /** Shows renames, deletes, moves and favorites on the list before the server confirms them. */
  optimistic?: ApplyChange;
}


/**
 * State and dialogs for file operations: rename, move/copy, delete, tags, share settings,
 * new link, activity, upload links and the admin download pause. Returns the openers and the dialogs.
 */
export function useFileDialogs({ isAdmin, accountDeletesAt, linkOf, onChanged, optimistic }: Context) {
  const router = useRouter();
  const { notify, config } = useShell();
  const [rename, setRename] = useState<{ item: NodeItem; error?: string } | null>(null);
  const [move, setMove] = useState<MoveRequest | null>(null);
  const [remove, setRemove] = useState<NodeItem[] | null>(null);
  const [tags, setTags] = useState<TagsRequest | null>(null);
  const [settings, setSettings] = useState<SettingsRequest | null>(null);
  const [activity, setActivity] = useState<ActivityRequest | null>(null);
  const [relink, setRelink] = useState<NodeItem | null>(null);
  const [uploadLinks, setUploadLinks] = useState<FileRequestsRequest | null>(null);
  const [busy, setBusy] = useState(false);

  const changed = (message?: string) => {
    if (message) notify(message);
    onChanged();
    router.refresh();
  };

  const open = {
    rename: (item: NodeItem) => setRename({ item }),
    /** The folders the items are in (one, or several for a selection across folders). */
    move: (items: NodeItem[], mode: "move" | "copy", parentIds: string | readonly string[]) =>
      setMove({ ids: items.map((item) => item.id), mode, label: itemsLabel(items), parentIds: typeof parentIds === "string" ? [parentIds] : [...new Set(parentIds)] }),
    remove: (items: NodeItem[]) => setRemove(items),
    tags: (items: NodeItem[]) =>
      setTags({
        ids: items.map((item) => item.id),
        name: items.length === 1 ? items[0]!.name : `${items.length} items`,
        tags: items.map((item) => item.tags).reduce((shared, list) => shared.filter((tag) => list.includes(tag))),
      }),
    settings: (item: NodeItem, isRoot: boolean, parentVisibility: "private" | "public") => setSettings({ item, isRoot, parentVisibility }),
    activity: (item: NodeItem) => setActivity({ id: item.id, name: item.name, url: linkOf(item.linkId) }),
    newLink: (item: NodeItem) => setRelink(item),
    uploadLinks: (item: NodeItem) => setUploadLinks({ folderId: item.id, name: item.name }),
    /** Adds items to the top of Favorites (`add`) or takes them out; nothing moves on disk. */
    toggleFavorite: async (items: NodeItem[], add: boolean) => {
      const ids = items.map((item) => item.id);
      const shown = optimistic?.({ type: "favorite", ids, favorite: add });
      try {
        await (add ? favoritesApi.add(ids) : favoritesApi.remove(ids));
        shown?.done();
        changed(add ? "Added to favorites" : "Removed from favorites");
      } catch (caught) {
        shown?.undo();
        notify(errorMessage(caught), ERROR_NOTICE);
      }
    },
    rescan: async (item: NodeItem) => {
      try {
        await filesApi.rescan(item.id);
        changed("Scanning again");
      } catch (caught) {
        notify(errorMessage(caught), ERROR_NOTICE);
      }
    },
    /** Sets how a folder's grid card picks its picture, then refreshes the list. */
    setCover: async (folderId: string, setting: CoverSetting, done: string) => {
      try {
        await filesApi.setCover(folderId, setting);
        changed(done);
      } catch (caught) {
        notify(errorMessage(caught), ERROR_NOTICE);
      }
    },
    togglePause: async (item: NodeItem) => {
      try {
        await filesApi.setPaused(item.id, !item.settings.dlPaused);
        changed(item.settings.dlPaused ? "Downloads resumed" : "Downloads paused");
      } catch (caught) {
        notify(errorMessage(caught), ERROR_NOTICE);
      }
    },
  };

  const run = async (action: () => Promise<void>, close: () => void) => {
    setBusy(true);
    try {
      await action();
      close();
    } catch (caught) {
      notify(errorMessage(caught), ERROR_NOTICE);
    } finally {
      setBusy(false);
    }
  };

  const removeItems = async (items: NodeItem[]) => {
    const { deleted, trashIds } = await filesApi.remove(items.map((item) => item.id));
    notify(deleted === 1 ? "Deleted" : `${deleted} items deleted`, { action: undoDelete(trashIds, { notify, done: () => router.refresh() }) });
    changed();
  };
  // With a list to show it on: the items leave at once and the dialog closes; they come back if the delete fails.
  const removeNow = async (items: NodeItem[], apply: ApplyChange) => {
    const shown = apply({ type: "remove", ids: items.map((item) => item.id) });
    setRemove(null);
    try {
      await removeItems(items);
      shown.done();
    } catch (caught) {
      shown.undo();
      notify(errorMessage(caught), ERROR_NOTICE);
    }
  };

  const removal = remove ? deleteText(remove, config.trashRetentionHours) : null;
  const dialogs: ReactNode = (
    <Suspense fallback={null}>
      {rename && (
        <PromptDialog
          key={rename.item.id}
          open
          title={rename.item.type === "folder" ? "Rename folder" : "Rename file"}
          icon={kindOf(rename.item).icon}
          iconColor={kindOf(rename.item).color}
          iconWeight={rename.item.type === "folder" ? "fill" : "regular"}
          initialValue={rename.item.name}
          confirmLabel="Rename"
          validate={(value) => (value ? nameError(value) : "")}
          selectOnFocus={(value) => [0, splitExtension(value, rename.item.type === "file")[0].length]}
          error={rename.error}
          onCancel={() => setRename(null)}
          onSubmit={(value) => {
            if (value === rename.item.name) return setRename(null);
            filesApi
              .rename(rename.item.id, value)
              .then(() => {
                optimistic?.({ type: "rename", id: rename.item.id, name: value }).done();
                setRename(null);
                changed("Renamed");
              })
              .catch((caught: unknown) => setRename({ item: rename.item, error: errorMessage(caught) }));
          }}
        />
      )}
      {move && (
        <MoveDialog
          request={move}
          onClose={() => setMove(null)}
          onDone={(message) => {
            if (move.mode === "move") optimistic?.({ type: "move", ids: move.ids }).done();
            changed(message);
          }}
        />
      )}
      <ConfirmDialog
        open={remove !== null}
        tone="danger"
        icon="trash"
        title={removal?.title ?? ""}
        description={removal?.text}
        confirmLabel="Delete"
        busy={busy}
        onCancel={() => setRemove(null)}
        onConfirm={() => (optimistic ? void removeNow(remove!, optimistic) : void run(() => removeItems(remove!), () => setRemove(null)))}
      />
      {tags && (
        <TagsDialog
          request={tags}
          onClose={() => {
            setTags(null);
            changed();
          }}
        />
      )}
      {settings && (
        <SettingsDialog
          key={settings.item.id}
          request={settings}
          isAdmin={isAdmin}
          accountDeletesAt={accountDeletesAt}
          onClose={() => setSettings(null)}
          onSaved={(message) => {
            setSettings(null);
            changed(message);
          }}
        />
      )}
      {activity && <ActivityDialog request={activity} onClose={() => setActivity(null)} />}
      {uploadLinks && <FileRequestsDialog key={uploadLinks.folderId} request={uploadLinks} notify={notify} onClose={() => setUploadLinks(null)} />}
      <ConfirmDialog
        open={relink !== null}
        tone="accent"
        icon="arrows-clockwise"
        title={`Create a new link for "${relink?.name ?? ""}"?`}
        description="The current link stops working immediately."
        confirmLabel="New link"
        busy={busy}
        onCancel={() => setRelink(null)}
        onConfirm={() =>
          void run(async () => {
            await filesApi.newLink(relink!.id);
            changed("New link created · old link disabled");
          }, () => setRelink(null))
        }
      />
    </Suspense>
  );

  return { open, dialogs };
}
