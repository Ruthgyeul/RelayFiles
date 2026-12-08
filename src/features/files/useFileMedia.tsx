"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { withParams } from "@/domain/list-query";
import { openViewerEntry, updateViewerEntry, viewerEntryOf } from "./viewer-history";
import { TRANSFERS } from "@/config/policy";
import type { NodeItem } from "@/contracts/nodes";
import { zipName } from "@/domain/serving";
import { useShell } from "@/features/shell/ShellProvider";
import { useTransferActions } from "@/features/transfers/transfers-context";
import { MediaViewer, type ViewerItem } from "@/features/viewer/MediaViewer";
import { withSubtitles } from "@/features/viewer/subtitle-tracks";
import { fileUrls } from "@/shared/lib/files-api";

type Item = Pick<NodeItem, "id" | "type" | "name" | "kind" | "size" | "fileCount"> & Partial<Pick<NodeItem, "hasThumb">>;

const toViewerItem = (item: Item): ViewerItem => ({
  id: item.id,
  name: item.name,
  kind: item.kind ?? "other",
  src: fileUrls.stream(item.id),
  thumbSrc: item.hasThumb ? fileUrls.thumb(item.id) : null,
  previewSrc: fileUrls.preview(item.id),
  transcodeSrc: fileUrls.transcode(item.id),
});

/**
 * Downloads (single file, folder or selection as zip, recorded in the transfers panel) and
 * the media viewer for the files listed in the current folder.
 */
export function useFileMedia(listed: Item[], folderName: string, initialView?: string) {
  const { notify } = useShell();
  const transfers = useTransferActions();
  const files = useMemo(() => listed.filter((item) => item.type === "file"), [listed]);
  const [viewing, setViewing] = useState<string | null>(() => (initialView && files.some((item) => item.id === initialView) ? initialView : null));
  // The `?view=` link only opens the viewer once; closing it leaves the folder URL (search and sort kept).
  useEffect(() => {
    if (initialView) window.history.replaceState(null, "", `${window.location.pathname}${withParams(window.location.search, { view: null })}`);
  }, [initialView]);

  const listedIds = useRef(new Set(files.map((item) => item.id)));
  useLayoutEffect(() => {
    listedIds.current = new Set(files.map((item) => item.id));
  }, [files]);
  // The viewer has its own history entry: the back button (or a phone's back gesture) closes it
  // instead of leaving the page, and forward opens it again. `pushed`: the entry this page pushed
  // is the current one (a router refresh may rewrite its state, so it is not read back from there).
  const pushed = useRef(false);
  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const id = viewerEntryOf(event.state);
      pushed.current = id !== null;
      setViewing(id !== null && listedIds.current.has(id) ? id : null);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const open = (id: string) => {
    if (viewing === null) {
      openViewerEntry(id);
      pushed.current = true;
    }
    setViewing(id);
  };
  // Back to the entry before the viewer (popstate closes it), or just close when there is none.
  const close = () => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else {
      setViewing(null);
    }
  };

  const total = (items: Item[]) => items.reduce((sum, item) => sum + Number(item.size), 0);
  const fileCount = (items: Item[]) => items.reduce((sum, item) => sum + item.fileCount, 0);

  /** One zip for the given items (a folder, a file "as zip", or a selection). */
  const zip = (items: Item[]) => {
    if (items.length === 0) return;
    transfers.download({
      url: fileUrls.zip(items.map((item) => item.id)),
      title: zipName(items.map((item) => ({ name: item.name, folder: item.type === "folder" })), folderName),
      files: fileCount(items),
      total: total(items),
    });
  };
  const download = (item: Item) => {
    if (item.type === "folder") return zip([item]);
    transfers.download({ url: fileUrls.download(item.id), title: item.name, files: 1, total: Number(item.size) });
  };

  const viewer = (
    <MediaViewer
      items={withSubtitles(files.map(toViewerItem))}
      currentId={viewing}
      onSelect={(id) => {
        updateViewerEntry(id);
        setViewing(id);
      }}
      onClose={close}
      onDownload={(id) => {
        const item = files.find((entry) => entry.id === id);
        if (item) download(item);
      }}
      notify={notify}
    />
  );

  return {
    /** Opens a file in the viewer. */
    preview: (item: Item) => open(item.id),
    download,
    zip,
    /**
     * Selection "Download": each file and folder (as a zip) separately, like the design. Where the
     * browser can, they are saved into a folder the user picks, with per-file progress and cancel.
     */
    downloadEach: (items: Item[]) => {
      const each = () => items.forEach(download);
      if (items.length < TRANSFERS.fileListMin) return each();
      const saved = transfers.downloadToFolder(
        {
          title: `${items.length} items from ${folderName}`,
          items: items.map((item) =>
            item.type === "folder" ? { url: fileUrls.zip([item.id]), name: `${item.name}.zip`, size: Number(item.size) } : { url: fileUrls.download(item.id), name: item.name, size: Number(item.size) },
          ),
        },
        each,
      );
      if (!saved) each();
    },
    viewer,
  };
}
