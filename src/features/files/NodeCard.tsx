"use client";

import { openAtPointer } from "@/features/file-list/context-menu";
import { useItemTouch } from "@/features/file-list/useItemTouch";
import { memo, type ReactNode } from "react";
import { cn } from "@/shared/lib/cn";
import { fileUrls } from "@/shared/lib/files-api";
import { BusyPill } from "@/shared/ui/BusyPill";
import { FolderCover } from "@/shared/ui/FolderCover";
import { Pill } from "@/shared/ui/Pill";
import { Icon } from "@/shared/ui/icon/Icon";
import { kindOf } from "@/shared/ui/node-kind";
import { MediaThumb, ResumeBar } from "./MediaThumb";
import { MenuButton } from "@/features/file-list/ItemButtons";
import { itemMeta, NAME_BUTTON, type CardProps } from "./item-props";
import { NAV_ITEM_ATTR } from "@/features/file-list/useListKeyboard";

/** Grid card: 4:3 preview area with the type icon (a folder: the cover of a photo or video inside, if any), corner checkbox, name, meta and menu (memoized like NodeRow). */
export const NodeCard = memo(function NodeCard({ item, parentPath, selected, selecting, onToggle, onPrimary, onPreview, onMenu, onMenuAt, menuOpen, drag, drop, dropOver, lazy }: CardProps) {
  const kind = kindOf(item);
  const touchSelect = useItemTouch(selecting === true, () => onToggle(false));
  const media = item.kind === "video" || item.kind === "image";
  const icon = <Icon name={kind.icon} weight={item.type === "folder" ? "fill" : "regular"} size={48} style={{ color: kind.color }} />;
  return (
    <div
      {...drag}
      {...drop}
      {...touchSelect}
      onContextMenu={(event) => {
        touchSelect.onContextMenu(event);
        if (!event.defaultPrevented && onMenuAt) openAtPointer(event, onMenuAt);
      }}
      data-item={item.name}
      className={cn(
        "relative flex flex-col overflow-hidden rounded-xl border [-webkit-touch-callout:none]",
        dropOver ? "bg-accent-soft" : "bg-sunk",
        dropOver || selected ? "border-accent-hi" : "border-card-line",
        lazy && "[contain-intrinsic-size:auto_220px] [content-visibility:auto]",
      )}
    >
      <div onClick={onPrimary} className="relative flex aspect-[4/3] cursor-pointer items-center justify-center overflow-hidden bg-bg">
        {media ? (
          <MediaThumb item={item} onOpen={onPreview} />
        ) : item.cover ? (
          <FolderCover key={item.cover} src={fileUrls.thumb(item.cover)} fallback={icon} />
        ) : (
          <>
            {icon}
            {item.kind === "audio" && <ResumeBar id={item.id} />}
          </>
        )}
      </div>
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        aria-label={`Select ${item.name}`}
        onClick={(event) => onToggle(event.shiftKey)}
        className="absolute top-1.5 left-1.5 flex size-[30px] items-center justify-center rounded-lg border-0 bg-grid-check p-0"
      >
        <Icon name={selected ? "check-square" : "square"} weight={selected ? "fill" : "regular"} size={18} className={selected ? "text-accent-hi" : "text-t5"} />
      </button>
      <div className="flex items-center gap-1 py-2.5 pr-1.5 pl-3">
        <div onClick={onPrimary} className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5">
          <span className="flex items-center gap-[5px] text-[14px] font-bold">
            <button
              type="button"
              {...{ [NAV_ITEM_ATTR]: item.id }}
              onClick={(event) => {
                event.stopPropagation();
                onPrimary();
              }}
              className={NAME_BUTTON}
            >
              {item.name}
            </button>
            {item.favorite && <Icon name="star" weight="fill" size={12} label="In Favorites" className="shrink-0 text-warn-strong" />}
            {item.settings.hasPassword && <Icon name="lock-simple" size={12} label="Password protected" className="text-t4" />}
            {item.busy && <BusyPill busy={item.busy} />}
            {item.scan && (
              <Pill tone={item.scan === "pending" ? "info" : "warn"} icon={item.scan === "pending" ? "shield-check" : "shield-warning"} title={item.scan === "pending" ? "Received through an upload link: being checked for viruses. Visitors can't get it yet." : "The virus check failed, so visitors can't get it. Choose Scan again in its menu."}>
                {item.scan === "pending" ? "SCANNING" : "NOT SCANNED"}
              </Pill>
            )}
            {item.damaged && (
              <Pill tone="warn" icon="warning" title="The integrity check found that this file's bytes on disk no longer match the checksum recorded at upload. Restore it from a backup.">
                DAMAGED
              </Pill>
            )}
          </span>
          <span className="truncate text-[12px] text-t4">{itemMeta(item, parentPath)}</span>
        </div>
        <MenuButton label={`Actions for ${item.name}`} open={menuOpen} onMenu={onMenu} />
      </div>
    </div>
  );
});

/** Empty list state with the design's five titles and the folder actions. */
export function EmptyFolder({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-col items-center gap-2 bg-card px-4 py-12 text-center">
      <span className="mb-1.5 flex size-14 items-center justify-center rounded-[14px] border border-ctrl bg-btn">
        <Icon name="folder-open" size={26} className="text-t4" />
      </span>
      <span className="text-[16px] font-bold">{title}</span>
      <span className="text-[13px] text-t4">Upload files or create a subfolder to get started.</span>
      {actions && <div className="mt-3 flex gap-2">{actions}</div>}
    </div>
  );
}
