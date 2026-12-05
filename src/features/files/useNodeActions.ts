"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import type { FolderView } from "@/contracts/nodes";
import { folderHref, sharePageHref } from "@/shared/lib/routes";
import type { ActionHandlers } from "./item-actions";
import type { useFileDialogs } from "./useFileDialogs";
import type { ListedItem } from "./useFolderItems";
import type { useFileMedia } from "./useFileMedia";
import type { useFolderTools } from "./useFolderTools";

interface Options {
  view: FolderView;
  isAdmin: boolean;
  dialogs: ReturnType<typeof useFileDialogs>["open"];
  folderTools: ReturnType<typeof useFolderTools>["open"];
  media: ReturnType<typeof useFileMedia>;
  linkOf: (linkId: string) => string;
  copyLink: (url: string, visibility: "private" | "public") => void;
  onProperties: (id: string) => void;
  /** Where a subfolder opens (default: the File Manager; Favorites keep their own path). */
  folderHref?: (id: string) => Route;
}

/**
 * What each entry of an item's action menu does. The current folder (its header menu) is
 * handled like its own item: it moves within its parent and shares with the parent's visibility.
 * A tag search hit from another folder moves within, and inherits from, the folder it is in.
 */
export function useNodeActions({ view, isAdmin, dialogs, folderTools, media, linkOf, copyLink, onProperties, folderHref: hrefOf = (id) => folderHref(id) }: Options): (item: ListedItem) => ActionHandlers {
  const router = useRouter();
  const { folder, path, isRoot } = view;
  const parentOfCurrent = path.at(-2);
  return (item) => {
    const current = item.id === folder.id;
    const parentId = current ? (parentOfCurrent?.id ?? folder.id) : (item.parentId ?? folder.id);
    const parentVisibility = current ? view.parentVisibility : (item.parentVisibility ?? view.effectiveVisibility);
    const visibility = item.settings.visibility === "inherit" ? parentVisibility : item.settings.visibility;
    return {
      open: item.type === "folder" && !current ? () => router.push(hrefOf(item.id)) : undefined,
      preview: item.type === "file" ? () => media.preview(item) : undefined,
      download: () => media.download(item),
      downloadZip: item.type === "file" ? () => media.zip([item]) : undefined,
      toggleFavorite: () => void dialogs.toggleFavorite([item], !item.favorite),
      share: item.type === "folder" ? () => router.push(sharePageHref(item.linkId)) : undefined,
      uploadLinks: item.type === "folder" ? () => dialogs.uploadLinks(item) : undefined,
      tags: () => dialogs.tags([item]),
      directLink: () => copyLink(linkOf(item.linkId), current ? view.effectiveVisibility : visibility),
      newLink: () => dialogs.newLink(item),
      activity: () => dialogs.activity(item),
      settings: () => dialogs.settings(item, current && isRoot, parentVisibility),
      togglePause: isAdmin ? () => void dialogs.togglePause(item) : undefined,
      rescan: item.scan === "failed" ? () => void dialogs.rescan(item) : undefined,
      rename: () => dialogs.rename(item),
      copy: () => dialogs.move([item], "copy", parentId),
      move: () => dialogs.move([item], "move", parentId),
      delete: () => dialogs.remove([item]),
      renumber: item.type === "folder" ? () => folderTools.renumber(item) : undefined,
      duplicates: item.type === "folder" ? () => folderTools.duplicates(item) : undefined,
      autoClean: item.type === "folder" ? () => folderTools.autoClean(item) : undefined,
      versions: item.type === "file" ? () => folderTools.versions(item) : undefined,
      setCover: item.type === "file" ? () => void dialogs.setCover(parentId, { mode: "file", fileId: item.id }, "Folder cover set") : undefined,
      autoCover: item.type === "folder" ? () => void dialogs.setCover(item.id, { mode: "auto" }, "Cover is picked automatically") : undefined,
      iconCover: item.type === "folder" ? () => void dialogs.setCover(item.id, { mode: "icon" }, "Folder icon shown") : undefined,
      properties: () => onProperties(item.id),
    };
  };
}
