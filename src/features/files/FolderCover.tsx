"use client";

import { useState, type ReactNode } from "react";
import { fileUrls } from "@/shared/lib/files-api";
import { Icon } from "@/shared/ui/icon/Icon";

/**
 * Grid card picture of a folder: the thumbnail of a photo or video inside it, filling the 4:3
 * area, with a folder badge in the bottom-left corner. Shows `fallback` (the plain folder icon)
 * if the thumbnail cannot be loaded, e.g. when the file was deleted since the listing.
 */
export function FolderCover({ cover, fallback }: { cover: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState(false);
  if (failed) return fallback;
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- user media is served with auth cookies, not optimizable by next/image */}
      <img src={fileUrls.thumb(cover)} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} className="size-full object-cover" />
      <span className="absolute bottom-2 left-2 flex size-[26px] items-center justify-center rounded-lg bg-overlay-dark">
        <Icon name="folder-simple" weight="fill" size={15} className="text-kind-folder" />
      </span>
    </>
  );
}
