"use client";

import { useState, type ReactNode } from "react";
import { Icon } from "./icon/Icon";

/**
 * Grid card picture of a folder (File Manager and share pages): the thumbnail of a photo or video
 * inside it (`src`), filling the 4:3 area, with a folder badge in the bottom-left corner. Shows
 * `fallback` (the plain folder icon) if the thumbnail cannot be loaded, e.g. when the file was
 * deleted since the listing.
 */
export function FolderCover({ src, fallback }: { src: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState(false);
  if (failed) return fallback;
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element -- user media from the files or share API, not optimizable by next/image */}
      <img src={src} alt="" loading="lazy" decoding="async" draggable={false} onError={() => setFailed(true)} className="size-full object-cover" />
      <span className="absolute bottom-2 left-2 flex size-[26px] items-center justify-center rounded-lg bg-overlay-dark">
        <Icon name="folder-simple" weight="fill" size={15} className="text-kind-folder" />
      </span>
    </>
  );
}
