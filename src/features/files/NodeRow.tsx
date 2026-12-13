"use client";

import { openAtPointer } from "@/features/file-list/context-menu";
import { useItemTouch } from "@/features/file-list/useItemTouch";
import { memo } from "react";
import { CLOCK_TICK_MS, FILES } from "@/config/policy";
import { formatClock, formatDateTime } from "@/domain/format";
import { settingTags } from "@/domain/tree";
import { previewKindOf } from "@/domain/media";
import { ListPreview } from "@/features/viewer/ListPreview";
import { useResume } from "@/features/viewer/useResume";
import { useClock } from "@/shared/hooks/useClock";
import { cn } from "@/shared/lib/cn";
import { BusyPill } from "@/shared/ui/BusyPill";
import { Pill } from "@/shared/ui/Pill";
import { Icon } from "@/shared/ui/icon/Icon";
import { LocalDate } from "@/shared/ui/LocalDate";
import { Tag } from "@/shared/ui/Tag";
import { fileUrls } from "@/shared/lib/files-api";
import { kindOf } from "@/shared/ui/node-kind";
import { toShareSettings } from "./settings";
import { MenuButton, RowButton } from "@/features/file-list/ItemButtons";
import { itemMeta, NAME_BUTTON, type ItemProps } from "./item-props";
import { NAV_ITEM_ATTR } from "@/features/file-list/useListKeyboard";

/** "1:12 / 4:05" when a video or audio file has a saved position. */
function ResumeMeta({ id }: { id: string }) {
  const point = useResume(id);
  if (!point) return null;
  return (
    <span className="flex items-center gap-1 text-accent-text">
      <Icon name="play-circle" weight="fill" />
      {formatClock(point.t)} / {formatClock(point.d)}
    </span>
  );
}

/**
 * User tags (clickable, start a tag search) followed by setting tags, without "Password" (shown
 * as a lock). Only an item with an expiry time reads the clock, so a tick renders its tags again
 * and nothing else of the list.
 */
function RowTags({ item, parentVisibility, onTag }: Pick<ItemProps, "item" | "parentVisibility" | "onTag">) {
  const now = useClock(CLOCK_TICK_MS.expiry, item.settings.expAt !== null);
  const settings = settingTags(toShareSettings(item.settings), item.downloads, parentVisibility, now).filter((tag) => tag.icon !== "lock-simple");
  if (item.tags.length === 0 && settings.length === 0) return null;
  return (
    <div className="mt-0.5 flex flex-wrap gap-1">
      {item.tags.map((tag) => (
        <Tag
          key={`#${tag}`}
          size="sm"
          icon="hash"
          title={tag}
          onClick={(event) => {
            event.stopPropagation();
            onTag(tag);
          }}
        >
          {tag}
        </Tag>
      ))}
      {settings.map((tag) => (
        <Tag key={tag.label} size="sm" icon={tag.icon}>
          {tag.label}
        </Tag>
      ))}
    </div>
  );
}

/** What a row adds to the item props: its Open (or Preview) and Download buttons. */
interface RowActions {
  onOpen: () => void;
  onDownload: () => void;
}

/**
 * One list row: checkbox, type icon (with folder count), name, meta, tags and actions. Memoized:
 * FileList passes props that keep their identity while the item and its state are the same
 * (`useStableRowProps`), so selecting one row does not render the others again.
 */
export const NodeRow = memo(function NodeRow({ item, parentPath, parentVisibility, selected, selecting, onToggle, onPrimary, onPreview, onMenu, onMenuAt, onTag, menuOpen, drag, drop, dropOver, lazy, onOpen, onDownload }: ItemProps & RowActions) {
  const kind = kindOf(item);
  const touchSelect = useItemTouch(selecting === true, () => onToggle(false));
  const folder = item.type === "folder";
  const preview = previewKindOf(item.type, item.kind);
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
        "relative flex flex-col gap-2.5 px-4 py-3 -outline-offset-2 [-webkit-touch-callout:none]",
        dropOver ? "bg-accent-soft outline-2 outline-accent-hi outline-dashed" : "bg-card",
        lazy && "[content-visibility:auto]",
      )}
      style={lazy ? { containIntrinsicSize: `auto ${preview ? FILES.previewRowEstimatePx : FILES.rowEstimatePx}px` } : undefined}
    >
      {/* Phones: the row buttons move under the name so it keeps the width (menu stays on top). */}
      <div className="flex items-center gap-3 max-sm:flex-wrap">
        <button
          type="button"
          role="checkbox"
          aria-checked={selected}
          aria-label={`Select ${item.name}`}
          onClick={(event) => onToggle(event.shiftKey)}
          className="flex size-10 shrink-0 items-center justify-center border-0 bg-transparent p-0 sm:size-[30px]"
        >
          <Icon name={selected ? "check-square" : "square"} weight={selected ? "fill" : "regular"} size={22} className={selected ? "text-accent-hi" : "text-t5"} />
        </button>
        <div className="relative flex w-9 shrink-0 justify-center">
          <Icon name={kind.icon} weight={folder ? "fill" : "regular"} size={28} style={{ color: kind.color }} />
          {folder && (
            <span className="absolute -right-0.5 -bottom-1 box-border flex h-4 min-w-4 items-center justify-center rounded-lg border border-card bg-btn px-[3px] text-[10px] font-bold">{item.itemCount}</span>
          )}
        </div>
        <div onClick={onPrimary} className="flex min-w-0 flex-1 cursor-pointer flex-col gap-[3px]">
          <span className="flex items-center gap-1.5 truncate text-[15px] font-bold">
            {/* The keyboard stop of the row: Enter opens, Space selects, arrows move (useListKeyboard). */}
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
            {item.favorite && <Icon name="star" weight="fill" size={13} label="In Favorites" className="shrink-0 text-warn-strong" />}
            {item.settings.hasPassword && <Icon name="lock-simple" size={13} label="Password protected" className="text-t4" />}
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
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[13px] text-t4">
            <span className="flex items-center gap-[5px]">
              <Icon name="calendar-blank" />
              <LocalDate value={item.createdAt} format={formatDateTime} />
            </span>
            <span>{itemMeta(item, parentPath)}</span>
            {!folder && (
              <span className="flex items-center gap-1" title="Downloads">
                <Icon name="download-simple" />
                {item.downloads}
              </span>
            )}
            {!folder && <ResumeMeta id={item.id} />}
          </div>
          <RowTags item={item} parentVisibility={parentVisibility} onTag={onTag} />
        </div>
        <div className="flex shrink-0 items-center gap-3 max-sm:order-last max-sm:w-full max-sm:pl-[88px]">
          {folder ? <RowButton icon="folder-open" label="Open" onClick={onOpen} /> : <RowButton icon="eye" label="Preview" onClick={onOpen} />}
          <RowButton icon="download-simple" label="Download" onClick={onDownload} />
        </div>
        <MenuButton label={`Actions for ${item.name}`} open={menuOpen} onMenu={onMenu} />
      </div>
      {preview && (
        <ListPreview
          id={item.id}
          name={item.name}
          kind={preview}
          src={fileUrls.stream(item.id)}
          thumbSrc={item.hasThumb ? fileUrls.thumb(item.id) : null}
          previewSrc={fileUrls.preview(item.id)}
          transcodeSrc={fileUrls.transcode(item.id)}
          loadOriginal
          onOpen={onPreview}
          className="sm:pl-[92px]"
        />
      )}
    </div>
  );
});
