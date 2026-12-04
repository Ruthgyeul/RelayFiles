import "server-only";
import { MEDIA } from "@/config/policy";
import type { CoverMode, NodeItem, Visibility } from "@/contracts/nodes";
import { bytesToGb } from "@/domain/traffic";
import { kindFromMime } from "@/domain/upload";
import type { NodeRow } from "../repositories/node.repo";

/** A row's visibility as the API names it, and back. */
export const VISIBILITY: Record<NodeRow["visibility"], Visibility> = { INHERIT: "inherit", PRIVATE: "private", PUBLIC: "public" };
export const VISIBILITY_TO_DB = { inherit: "INHERIT", private: "PRIVATE", public: "PUBLIC" } as const satisfies Record<Visibility, NodeRow["visibility"]>;

/** A folder's cover mode as the API names it, and back. */
export const COVER_MODE: Record<NonNullable<NodeRow["coverMode"]>, CoverMode> = { FILE: "file", ICON: "icon" };
/** The stored choice of each cover mode (automatic: none). */
export const COVER_MODE_TO_DB = { auto: null, file: "FILE", icon: "ICON" } as const satisfies Record<CoverMode, NodeRow["coverMode"]>;

/** The stored kind of a file of this MIME type ("video/mp4" → "VIDEO"). */
export function dbKindOfMime(mime: string): NonNullable<NodeRow["kind"]> {
  return kindFromMime(mime).toUpperCase() as NonNullable<NodeRow["kind"]>;
}

/** Whether the worker makes generated files (thumbnail, preview, stripped copy) for this kind. */
export const isProcessedKind = (kind: string | null | undefined): boolean => kind != null && (MEDIA.processedKinds as readonly string[]).includes(kind);

/** A row's kind as the API names it (folders have none). */
export function kindOf(kind: NodeRow["kind"]): NodeItem["kind"] {
  return kind ? (kind.toLowerCase() as NonNullable<NodeItem["kind"]>) : null;
}

/** The API shape of a row; folder stats (size, items, files) come from the caller. */
export function toNodeItem(row: NodeRow, extra: { size?: bigint; itemCount?: number; fileCount?: number } = {}): NodeItem {
  return {
    id: row.id,
    type: row.type === "FOLDER" ? "folder" : "file",
    name: row.name,
    kind: kindOf(row.kind),
    size: (extra.size ?? row.size).toString(),
    createdAt: row.createdAt.toISOString(),
    ...(row.modifiedAt ? { modifiedAt: row.modifiedAt.toISOString() } : {}),
    downloads: row.downloads,
    itemCount: extra.itemCount ?? 0,
    fileCount: extra.fileCount ?? (row.type === "FILE" ? 1 : 0),
    tags: row.tags,
    linkId: row.linkId,
    hasThumb: row.hasThumb,
    ...(row.type === "FOLDER" ? { coverMode: row.coverMode ? COVER_MODE[row.coverMode] : "auto" } : {}),
    settings: {
      visibility: VISIBILITY[row.visibility],
      expiry: row.expiryLabel,
      expAt: row.expAt?.toISOString() ?? null,
      burn: row.burn,
      downloadLimit: row.downloadLimit,
      dailyCapGb: bytesToGb(row.dailyBytesCap),
      hasPassword: row.passwordHash !== null,
      access: row.access === "STREAM" ? "stream" : "both",
      note: row.note,
      dlPaused: row.dlPaused,
    },
    busy: null,
    ...(row.scanState === "PENDING" ? { scan: "pending" as const } : row.scanState === "FAILED" ? { scan: "failed" as const } : {}),
  };
}
