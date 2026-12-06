"use client";

import { useRouter } from "next/navigation";
import { lazy, Suspense, useState, type ReactNode } from "react";
import type { DuplicateFile, NodeItem } from "@/contracts/nodes";
import { useShell } from "@/features/shell/ShellProvider";
import { folderHref } from "@/shared/lib/routes";
import { collectionNameFor } from "@/domain/collection";
import type { CollectionRequest } from "@/features/collections/CollectionDialog";
import type { AutoCleanRequest } from "./AutoCleanDialog";
import type { BatchRenameRequest } from "./BatchRenameDialog";
import type { DuplicatesRequest } from "./DuplicatesDialog";
import type { RenumberRequest } from "./RenumberDialog";
import { useCopyLink } from "./useCopyLink";
import type { VersionsRequest } from "./VersionsDialog";

/** Loaded when first opened: the dialogs are not part of the list's first load. */
const CollectionDialog = lazy(() => import("@/features/collections/CollectionDialog").then((module) => ({ default: module.CollectionDialog })));
const AutoCleanDialog = lazy(() => import("./AutoCleanDialog").then((module) => ({ default: module.AutoCleanDialog })));
const BatchRenameDialog = lazy(() => import("./BatchRenameDialog").then((module) => ({ default: module.BatchRenameDialog })));
const DuplicatesDialog = lazy(() => import("./DuplicatesDialog").then((module) => ({ default: module.DuplicatesDialog })));
const RenumberDialog = lazy(() => import("./RenumberDialog").then((module) => ({ default: module.RenumberDialog })));
const VersionsDialog = lazy(() => import("./VersionsDialog").then((module) => ({ default: module.VersionsDialog })));

interface FolderToolsOpen {
  renumber: (folder: NodeItem) => void;
  duplicates: (folder: NodeItem) => void;
  /** "Auto clean": the folder's daily move of old files to Recently deleted. */
  autoClean: (folder: NodeItem) => void;
  /** "Rename" for selected items; `others` = the folder's other names (null when unknown). */
  rename: (items: NodeItem[], others: string[] | null) => void;
  /** "Version history" of a file. */
  versions: (file: NodeItem) => void;
  /** "Share as collection": the selected items behind one new link. */
  collection: (items: NodeItem[]) => void;
}

/** Folder-wide tools: "Renumber files", "Find duplicates" and "Auto clean" from the folder menu, "Rename" for a selection, "Version history" of a file. */
export function useFolderTools(onChanged: () => void): { open: FolderToolsOpen; dialogs: ReactNode } {
  const router = useRouter();
  const { notify, activeAccount } = useShell();
  const { copyLink } = useCopyLink();
  const [collection, setCollection] = useState<CollectionRequest | null>(null);
  const [renumber, setRenumber] = useState<RenumberRequest | null>(null);
  const [duplicates, setDuplicates] = useState<DuplicatesRequest | null>(null);
  const [rename, setRename] = useState<BatchRenameRequest | null>(null);
  const [versions, setVersions] = useState<VersionsRequest | null>(null);
  const [autoClean, setAutoClean] = useState<AutoCleanRequest | null>(null);

  const changed = (message: string) => {
    notify(message);
    onChanged();
    router.refresh();
  };
  /** A copy's folder, with the copy open in the viewer. */
  const reveal = (file: DuplicateFile) => router.push(`${folderHref(file.parentId, file.parentIsRoot)}?view=${file.id}` as Parameters<typeof router.push>[0]);

  return {
    open: {
      renumber: (folder) => setRenumber({ folderId: folder.id, name: folder.name }),
      duplicates: (folder) => setDuplicates({ folderId: folder.id, name: folder.name }),
      versions: (file) => setVersions({ nodeId: file.id, name: file.name }),
      autoClean: (folder) => setAutoClean({ folderId: folder.id, name: folder.name }),
      collection: (items) => setCollection({ kind: "create", nodeIds: items.map((item) => item.id), name: collectionNameFor(items.map((item) => item.name)) }),
      rename: (items, others) => {
        // Names are unique in a folder, so the selected items' names are the ones to leave out.
        const selected = new Set(items.map((item) => item.name));
        setRename({ items: items.map((item) => ({ id: item.id, name: item.name, isFile: item.type === "file" })), others: others && others.filter((name) => !selected.has(name)) });
      },
    },
    dialogs: (
      <Suspense fallback={null}>
        {renumber && <RenumberDialog request={renumber} onClose={() => setRenumber(null)} onDone={changed} />}
        {rename && <BatchRenameDialog request={rename} onClose={() => setRename(null)} onDone={changed} />}
        {versions && <VersionsDialog request={versions} onClose={() => setVersions(null)} onDone={changed} />}
        {/* Mounted per folder, so each opening reads the saved rule afresh. */}
        {autoClean && <AutoCleanDialog key={autoClean.folderId} request={autoClean} onClose={() => setAutoClean(null)} onDone={changed} />}
        {duplicates && <DuplicatesDialog request={duplicates} onClose={() => setDuplicates(null)} onDone={changed} onReveal={reveal} />}
        {collection && (
          <CollectionDialog
            request={collection}
            isAdmin={activeAccount?.isAdmin ?? false}
            onClose={() => setCollection(null)}
            onSaved={(saved) => {
              setCollection(null);
              onChanged();
              copyLink(saved.url, "public");
            }}
          />
        )}
      </Suspense>
    ),
  };
}
