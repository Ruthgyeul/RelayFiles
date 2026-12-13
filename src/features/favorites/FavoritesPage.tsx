"use client";

import { useState } from "react";
import type { FavoritesView } from "@/contracts/favorites";
import type { TaggedItem } from "@/contracts/nodes";
import { FAVORITE_SORT_KEYS, FAVORITE_SORT_OPTION_LABEL, FAVORITE_SORT_SHORT_LABEL, type FavoriteSortKey } from "@/domain/favorites";
import { pointRect } from "@/domain/menu";
import { itemsLabel } from "@/domain/trash";
import { sortOf, type ListQuery } from "@/domain/list-query";
import { emptyTitle, itemCount } from "@/domain/tree";
import { ActionMenu, anchorOf, type AnchorRect, type MenuEntry } from "@/shared/ui/ActionMenu";
import { FileList } from "@/features/files/FileList";
import { ListChrome } from "@/features/files/ListChrome";
import type { ItemProps } from "@/features/files/item-props";
import { PathBar } from "@/features/file-list/PathBar";
import { LazyPropertiesDialog as PropertiesDialog } from "@/features/files/LazyPropertiesDialog";
import { ToolButton, Toolbar, type SortOptions } from "@/features/file-list/Toolbar";
import { useFileSearch } from "@/features/files/useFileSearch";
import { useFileShortcuts } from "@/features/files/useFileShortcuts";
import { useListPage } from "@/features/files/useListPage";
import { useOptimisticList, type ApplyChange } from "@/features/files/useOptimisticList";
import { useListSort } from "@/features/file-list/useListSort";
import { useViewPrefs, type ViewPrefs } from "@/features/file-list/usePrefs";
import { favoriteFolderHref, favoritesHref, folderHref, sharePageHref } from "@/shared/lib/routes";
import { favoriteFolderMenu, favoriteItemMenu } from "./favorite-menu";
import { FavoriteFolderCard } from "./FavoriteFolderCard";
import { FavoriteFolderRow } from "./FavoriteFolderRow";
import { useFavoriteDialogs } from "./useFavoriteDialogs";
import { useFavoriteItems } from "./useFavoriteItems";

/** View and sort of Favorites, remembered apart from the File Manager's. */
const PREFS_KEY = "relay.favoritesView";
const DEFAULT_PREFS: ViewPrefs<FavoriteSortKey> = { view: "list", sort: "added" };
const SORT_OPTIONS: SortOptions<FavoriteSortKey> = { keys: FAVORITE_SORT_KEYS, label: FAVORITE_SORT_OPTION_LABEL, short: FAVORITE_SORT_SHORT_LABEL };

interface Props {
  view: FavoritesView;
  isAdmin: boolean;
  initialView?: string;
  /** Search, type filter and sort from the page's URL. */
  listQuery?: ListQuery;
}

/** An item's menu, an organizing folder's, or the selection's (right-click on one of several selected items). */
type Menu = { kind: "item" | "folder" | "selection"; id: string; anchor: AnchorRect };

/**
 * Favorites: items listed where they are (opening, sharing and renaming act on the item
 * itself), and organizing folders that exist only here. Search, tag search, type filters,
 * sort and grid or list work as in the File Manager; tag search covers every organizing folder.
 */
export function FavoritesPage({ view, isAdmin, initialView, listQuery }: Props) {
  const [prefs, setPrefs] = useViewPrefs(PREFS_KEY, FAVORITE_SORT_KEYS, DEFAULT_PREFS);
  const [sort, setSort] = useListSort(prefs.sort, (next) => setPrefs({ sort: next }), sortOf(listQuery?.sort ?? null, FAVORITE_SORT_KEYS));
  const search = useFileSearch(listQuery);
  const [menu, setMenu] = useState<Menu | null>(null);
  const title = view.folder?.name ?? "Favorites";

  const shown = useOptimisticList(view.items, { moveRemoves: false }, view);
  // Taken out of Favorites: the item leaves this list.
  const optimistic: ApplyChange = (change) => shown.apply(change.type === "favorite" && !change.favorite ? { type: "remove", ids: change.ids } : change);
  const { items, folders, counts, tagMode, wanted, q, searchError } = useFavoriteItems(view, search.filter, search.query, sort, shown.items);
  const { router, selection, linkOf, media, files, copyText, copyLink, propertiesFor, setPropertiesFor, refresh } = useListPage({ items, title, isAdmin, initialView, optimistic });
  const favorites = useFavoriteDialogs({ view, onChanged: selection.clear });
  const byId = new Map(items.map((item) => [item.id, item]));
  const withListed = (run: (item: TaggedItem) => void) => (listed: { id: string }) => {
    const item = byId.get(listed.id);
    if (item) run(item);
  };

  const crumbs = [{ id: "favorites", name: "Favorites" }, ...view.path];
  const parentHref = view.folder ? favoritesHref(view.path.at(-2)?.id ?? null) : null;
  const openItem = (item: TaggedItem) => (item.type === "folder" ? router.push(favoriteFolderHref([item.id])) : media.preview(item));
  const toggleMenu = (next: Menu) => setMenu((current) => (current?.kind === next.kind && current.id === next.id ? null : next));
  const toggleView = () => setPrefs({ view: prefs.view === "grid" ? "list" : "grid" });
  const changed = <T,>(run: (value: T) => void) => (value: T) => (run(value), selection.clear());

  useFileShortcuts({ selectAll: selection.selectAll, search: search.openSearch, toggleView, parent: () => parentHref && router.push(parentHref), clearSelection: selection.clear });

  const itemMenu = (item: TaggedItem) =>
    favoriteItemMenu(item, {
      open: openItem,
      preview: media.preview,
      download: media.download,
      showInFolder: (target) => router.push(folderHref(target.parentId, target.parentIsRoot)),
      moveInFavorites: (target) => favorites.open.move({ nodeIds: [target.id], folderIds: [], label: itemsLabel([target]) }),
      unfavorite: (target) => void files.open.toggleFavorite([target], false),
      share: (target) => router.push(sharePageHref(target.linkId)),
      tags: (target) => files.open.tags([target]),
      activity: files.open.activity,
      rename: files.open.rename,
      remove: (target) => favorites.open.remove([target]),
      properties: (target) => setPropertiesFor(target.id),
      cover: (folderId, setting, done) => void files.open.setCover(folderId, setting, done),
    });
  const selected = selection.items;
  const onSelection = {
    move: () => favorites.open.move({ nodeIds: selected.map((item) => item.id), folderIds: [], label: itemsLabel(selected) }),
    unfavorite: () => void files.open.toggleFavorite(selected, false),
    remove: () => favorites.open.remove(selected),
  };
  const selectionEntries: MenuEntry[] = [
    { label: "Move in favorites", icon: "arrow-bend-up-right", onSelect: onSelection.move },
    { label: "Remove from favorites", icon: "star", onSelect: onSelection.unfavorite },
    { label: "Delete", icon: "trash", danger: true, separator: true, onSelect: onSelection.remove },
  ];
  const menuItem = menu?.kind === "item" || menu?.kind === "selection" ? byId.get(menu.id) : undefined;
  const menuFolder = menu?.kind === "folder" ? view.folders.find((folder) => folder.id === menu.id) : undefined;

  const itemProps = (listed: { id: string }): ItemProps => {
    const item = byId.get(listed.id)!;
    return {
      item,
      parentPath: item.parentPath,
      parentVisibility: item.parentVisibility,
      selected: selection.has(item.id),
      selecting: selection.items.length > 0,
      onToggle: (range) => selection.toggle(item.id, range),
      onPrimary: () => openItem(item),
      onPreview: () => media.preview(item),
      onMenu: (anchor) => toggleMenu({ kind: "item", id: item.id, anchor: anchorOf(anchor) }),
      onMenuAt: (point) => setMenu({ kind: selection.has(item.id) && selected.length > 1 ? "selection" : "item", id: item.id, anchor: pointRect(point.x, point.y, window.innerWidth) }),
      onTag: changed(search.searchTag),
      menuOpen: menu?.kind === "item" && menu.id === item.id,
    };
  };
  const folderProps = (id: string) => ({ menuOpen: menu?.kind === "folder" && menu.id === id, onMenu: (anchor: HTMLElement) => toggleMenu({ kind: "folder", id, anchor: anchorOf(anchor) }) });

  const count = view.folders.length + view.items.length;
  const searching = tagMode || q !== "" || search.filter !== "all";
  return (
    <>
      <PathBar path={crumbs} rootIcon="star" hrefOf={(index) => favoritesHref(index === 0 ? null : crumbs[index]!.id)} onCopyPath={(text) => copyText(text, "Path copied")} />
      <div className="flex min-w-0 flex-col gap-0.5 px-0.5">
        <span className="truncate text-[22px] font-bold">{title}</span>
        <span className="text-[13px] text-t4">{view.folder ? itemCount(count) : `${itemCount(count)} · they stay where they are; opening, sharing or renaming here changes the item itself`}</span>
      </div>
      <Toolbar
        allSelected={selection.allSelected}
        selectedCount={selected.length}
        onToggleAll={selection.toggleAll}
        selectionActions={
          <>
            <ToolButton icon="arrow-bend-up-right" label="Move" title="Move in favorites" onClick={onSelection.move} />
            <ToolButton icon="star" label="Remove" title="Remove from favorites" onClick={onSelection.unfavorite} />
            <ToolButton icon="trash" label="Delete" danger onClick={onSelection.remove} />
          </>
        }
        folderActions={<ToolButton icon="folder-plus" label="New folder" onClick={favorites.open.newFolder} />}
        view={prefs.view}
        onToggleView={toggleView}
        onToggleSearch={search.toggleSearch}
        searchLabel="Search in Favorites"
        sort={sort}
        sortOptions={SORT_OPTIONS}
        onSort={changed((next: FavoriteSortKey) => setSort(next))}
        links={false}
        onRefresh={refresh}
      />
      <ListChrome
        search={search}
        counts={counts}
        showFilters={count > 0}
        onFilter={changed(search.setFilter)}
        tagMode={tagMode}
        wanted={wanted}
        matched={items.length}
        label="Search in Favorites"
        placeholder="Search in Favorites · #tag1 #tag2 for favorites with all tags"
        scope="in Favorites"
      />
      <FileList
        items={items}
        view={prefs.view}
        itemProps={itemProps}
        emptyTitle={searching ? searchError ?? emptyTitle({ tagMode, wanted, query: q, filter: search.filter }) : view.folder ? "This folder is empty" : "No favorites yet"}
        emptyActions={searching ? undefined : <span className="text-[13px] text-t4">Choose &quot;Add to favorites&quot; in an item&apos;s menu.</span>}
        onOpen={withListed(openItem)}
        onDownload={withListed(media.download)}
        hideEmpty={folders.length > 0}
        leading={folders.length > 0 ? folders.map((folder) => <FavoriteFolderRow key={folder.id} folder={folder} {...folderProps(folder.id)} />) : undefined}
        leadingCards={folders.length > 0 ? folders.map((folder) => <FavoriteFolderCard key={folder.id} folder={folder} {...folderProps(folder.id)} />) : undefined}
      />
      {menu && (menuItem || menuFolder) && (
        <ActionMenu
          anchor={menu.anchor}
          label={menu.kind === "selection" ? `Actions for ${itemsLabel(selected)}` : `Actions for ${menuItem?.name ?? menuFolder?.name ?? ""}`}
          entries={
            menu.kind === "selection"
              ? selectionEntries
              : menuItem
              ? itemMenu(menuItem)
              : favoriteFolderMenu(menuFolder!, {
                  open: (folder) => router.push(favoritesHref(folder.id)),
                  rename: favorites.open.rename,
                  move: (folder) => favorites.open.move({ nodeIds: [], folderIds: [folder.id], label: itemsLabel([folder]) }),
                  remove: (folder) => void favorites.open.deleteFolder(folder),
                })
          }
          onClose={() => setMenu(null)}
        />
      )}
      <PropertiesDialog
        nodeId={propertiesFor}
        onClose={() => setPropertiesFor(null)}
        linkOf={linkOf}
        onCopyLink={copyLink}
        onEditTags={(id) => {
          const item = byId.get(id);
          if (!item) return;
          setPropertiesFor(null);
          files.open.tags([item]);
        }}
        onZip={(id) => {
          const item = byId.get(id);
          if (item) media.zip([item]);
        }}
      />
      {media.viewer}
      {files.dialogs}
      {favorites.dialogs}
    </>
  );
}
