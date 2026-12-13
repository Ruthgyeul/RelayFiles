import { z } from "zod";
import { SHARE_ACCESS, VISIBILITIES } from "@/domain/tree";
import { MAX_DOWNLOAD_LIMIT, MAX_SHARE_NOTE_LENGTH, MAX_SHARE_PASSWORD_LENGTH, MIN_SHARE_PASSWORD_LENGTH, type BusyBadge } from "@/domain/share";
import { FILES, SEARCH, SHARE } from "@/config/policy";
import { RENUMBER_ORDERS, RENUMBER_SORTS, type RenumberEntry, type RenumberSkipReason } from "@/domain/renumber";

export type NodeKind = "video" | "audio" | "image" | "other";
export type NodeType = "folder" | "file";
export type Visibility = "inherit" | "private" | "public";
export type CoverMode = "auto" | "file" | "icon";

/** Share settings of a file or folder (the password itself never leaves the server). */
export interface NodeSettingsDto {
  visibility: Visibility;
  expiry: string;
  /** ISO time the item is deleted, if it has an expiry. */
  expAt: string | null;
  burn: boolean;
  downloadLimit: number | null;
  /** GB a share link to the item may send per UTC day (null: no limit of its own). */
  dailyCapGb: number | null;
  hasPassword: boolean;
  access: "both" | "stream";
  note: string;
  dlPaused: boolean;
}

/** A file or folder as listed in the File Manager. */
export interface NodeItem {
  id: string;
  type: NodeType;
  name: string;
  kind: NodeKind | null;
  /** Bytes as a decimal string; folders carry the total of their contents. */
  size: string;
  createdAt: string;
  /** Files: when the content last changed (the uploader's file time); absent for folders. */
  modifiedAt?: string;
  downloads: number;
  /** Direct children (folders only). */
  itemCount: number;
  /** Files inside, recursively (1 for a file). */
  fileCount: number;
  tags: string[];
  linkId: string;
  hasThumb: boolean;
  /** Folders: the id of a photo or video inside whose thumbnail stands for the folder in grid view (absent: none, or not read for this list). */
  cover?: string;
  /** Folders: how the cover is picked (auto: the first photo or video uploaded inside, file: one the owner chose, icon: none). */
  coverMode?: CoverMode;
  settings: NodeSettingsDto;
  /** Share-link download congestion: "Busy", "Server busy" or paused. */
  busy: BusyBadge | null;
  /** Listed in Favorites (absent otherwise). */
  favorite?: true;
  /** Received through an upload-only link and not known to be clean yet: being scanned, or the scan failed (visitors cannot get it). */
  scan?: "pending" | "failed";
  /** Files: the integrity check found bytes on disk that no longer match the checksum recorded at upload. */
  damaged?: true;
}

export interface FolderCrumb {
  id: string;
  name: string;
}

/** GET /api/folders/:id — a folder, its path and its children. */
export interface FolderView {
  folder: NodeItem;
  isRoot: boolean;
  /** From the root down to (and including) this folder. */
  path: FolderCrumb[];
  /** Visibility in effect for this folder (inherited or its own). */
  effectiveVisibility: "private" | "public";
  /** Visibility this folder would inherit (its parent's; private for the root). */
  parentVisibility: "private" | "public";
  children: NodeItem[];
  /** The root only: items in Favorites, for its entry at the top of the list. */
  favoriteCount?: number;
  /** The root only: files in the account ("All Files" entry). */
  allFileCount?: number;
}

/** GET /api/nodes/:id — details for the Properties dialog. */
export interface NodeProperties {
  item: NodeItem;
  isRoot: boolean;
  /** Folder names from the root to the parent ("root / Videos"); empty for the root. */
  location: string[];
  effectiveVisibility: "private" | "public";
  /** Files and folders anywhere inside (folders only). */
  contains: { files: number; folders: number } | null;
}

/** A tag search hit, with its folder path for context ("Videos / 2024"). */
export interface TaggedItem extends NodeItem {
  parentPath: string;
  /** The folder it is in, to open it there. */
  parentId: string;
  parentIsRoot: boolean;
  /** What "inherit" means for this item: the visibility of the folder it is in. */
  parentVisibility: "private" | "public";
}

export const nodeIdSchema = z.string().regex(/^[a-z0-9]{12}$/);

/** PUT /api/nodes/:id/cover — how a folder's grid card picks its picture. */
export const coverSettingSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("auto") }),
  z.object({ mode: z.literal("icon") }),
  z.object({ mode: z.literal("file"), fileId: nodeIdSchema }),
]);
export type CoverSetting = z.infer<typeof coverSettingSchema>;

/** "root" or a node id. */
export const folderRefSchema = z.union([z.literal("root"), nodeIdSchema]);

export const tagSearchSchema = z.object({
  tags: z
    .string()
    .transform((value) => value.split(",").map((tag) => tag.trim().toLowerCase()).filter(Boolean))
    .pipe(z.array(z.string().max(24)).min(1).max(10)),
});

/** Global search query (empty = recent files). */
export const globalSearchSchema = z.object({ q: z.string().max(SEARCH.maxQueryLength) });

/** GET /api/v1/search: `q` searches like the web app; without it, `tags` (tagSearchSchema) lists items with all of them. */
export const apiV1SearchQuerySchema = z.object({ q: globalSearchSchema.shape.q.optional(), tags: z.string().optional().describe("Comma-separated tags") });

export const createFolderSchema = z.object({
  parentId: folderRefSchema,
  name: z.string().max(1024),
});

/** Result of creating a folder; `renamed` is true when the requested name was taken. */
export interface CreatedFolder {
  folder: NodeItem;
  requestedName: string;
  renamed: boolean;
}

const nodeIds = z.array(nodeIdSchema).min(1).max(FILES.maxBatchItems);

/** `?ids=a,b,c` on download URLs (zip). */
export const idsQuerySchema = z
  .string()
  .transform((value) => value.split(",").filter(Boolean))
  .pipe(nodeIds);

export const renameSchema = z.object({ name: z.string().max(1024) });

export const moveSchema = z.object({ ids: nodeIds, targetId: folderRefSchema, mode: z.enum(["move", "copy"]) });

export const deleteSchema = z.object({ ids: nodeIds });

/** POST /api/nodes/rename-batch: new names for items of one folder (different ids, at most FILES.maxBatchItems). */
export const renameBatchSchema = z.object({
  items: z
    .array(z.object({ id: nodeIdSchema, name: z.string().max(1024) }))
    .min(1)
    .max(FILES.maxBatchItems)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, "Each item can be renamed once."),
});

export const tagsSchema = z.object({
  ids: nodeIds,
  add: z.array(z.string().max(64)).max(50).default([]),
  remove: z.array(z.string().max(64)).max(50).default([]),
});

export const settingsSchema = z.object({
  visibility: z.enum(VISIBILITIES),
  /** Admins only; ignored for members (their items are deleted with the account). */
  expiry: z.string().max(16),
  burn: z.boolean(),
  downloadLimit: z.number().int().positive().max(MAX_DOWNLOAD_LIMIT).nullable(),
  /** GB a share link may send per UTC day; null = no limit, undefined = keep. */
  dailyCapGb: z.number().positive().max(SHARE.dailyCapMaxGb).nullable().optional(),
  /** undefined = keep, "" = remove, otherwise the new password. */
  password: z.union([z.literal(""), z.string().min(MIN_SHARE_PASSWORD_LENGTH).max(MAX_SHARE_PASSWORD_LENGTH)]).optional(),
  access: z.enum(SHARE_ACCESS),
  note: z.string().max(MAX_SHARE_NOTE_LENGTH),
  /** Folders: reset the visibility of everything inside to "inherit". */
  applyDown: z.boolean().default(false),
});

export const pauseSchema = z.object({ paused: z.boolean() });

/** GET /api/nodes/:id/renumber — how the files would be renamed. */
export const renumberQuerySchema = z.object({ sort: z.enum(RENUMBER_SORTS), order: z.enum(RENUMBER_ORDERS) });

/**
 * POST /api/nodes/:id/renumber — runs the reviewed plan (refused when the folder changed since).
 * `expect` = the files whose name changes, in plan order; `count` = how many files the plan
 * numbered. Without `count`, `expect` is the whole plan (the first release's clients). There is
 * no file limit: a folder holds at most FILES.maxItemsPerAccount items for members.
 */
export const renumberApplySchema = renumberQuerySchema.extend({
  expect: z.array(z.object({ id: nodeIdSchema, to: z.string().max(1024) })),
  count: z.number().int().nonnegative().optional(),
});

export interface RenumberPreview {
  /** Every numbered file in its new order; unchanged ones have from === to. */
  entries: RenumberEntry[];
  /** Files that keep their names (hidden or missing on disk). */
  skipped: { id: string; name: string; reason: RenumberSkipReason }[];
  /** Files whose name changes. */
  changes: number;
  /** "taken" order only: numbered files without a date taken in their metadata (placed by their modification time). */
  takenFallbacks?: number;
  /** Why the plan cannot run, or null. */
  conflict: string | null;
}

export interface RenumberResult {
  renamed: number;
  unchanged: number;
}

/** GET /api/nodes/:id/duplicates?recursive=1 */
export const duplicatesQuerySchema = z.object({ recursive: z.enum(["0", "1"]).default("0").transform((value) => value === "1") });

/** A file in a duplicate group, with its folder path relative to the scanned folder. */
export interface DuplicateFile {
  id: string;
  name: string;
  /** Folder names below the scanned folder ("Trip/Day 2"); "" for the folder itself. */
  folderPath: string;
  parentId: string;
  /** The file's folder is the account root (opened at /files). */
  parentIsRoot: boolean;
  kind: NodeKind | null;
  hasThumb: boolean;
  createdAt: string;
  modifiedAt: string | null;
}

export interface DuplicateGroupDto {
  sha256: string;
  /** Bytes of one copy as a decimal string. */
  size: string;
  /** Bytes the extra copies count in the quota. */
  wasted: string;
  /** Oldest first. */
  files: DuplicateFile[];
}

export interface DuplicatesResult {
  groups: DuplicateGroupDto[];
  /** Files compared. */
  scanned: number;
  /** Files without a recorded content hash (not compared). */
  unchecked: number;
  /** More files (or groups) than one scan handles; only part of the tree was compared. */
  truncated: boolean;
}

export type SettingsInput = z.infer<typeof settingsSchema>;

/** Result of a move or copy. */
export interface TransferResult {
  done: number;
  /** Items renamed to avoid a name clash in the target folder. */
  renamed: number;
  targetName: string;
}

/** A folder in the move/copy picker tree. */
export interface FolderNode {
  id: string;
  name: string;
  parentId: string | null;
}

export type LinkEventKind = "open" | "play" | "view" | "download" | "reset";

/** One entry of the link activity log. */
export interface LinkEventDto {
  kind: LinkEventKind;
  fileName: string;
  device: string;
  ipMasked: string;
  country: string;
  at: string;
}

export const FILE_ACTIVITY_ACTIONS = ["upload", "replace", "rename", "move", "copy", "delete", "restore", "version-restore", "visibility", "link-reset"] as const;
export type FileActivityAction = (typeof FILE_ACTIVITY_ACTIONS)[number];
export const FILE_ACTIVITY_ACTORS = ["owner", "token", "dav", "link", "system"] as const;
export type FileActivityActor = (typeof FILE_ACTIVITY_ACTORS)[number];

/** One entry of an item's history (Properties; GET /api/nodes/:id/history). */
export interface FileActivityDto {
  id: string;
  action: FileActivityAction;
  actor: FileActivityActor;
  /** The item's name when it happened (for a folder's history, often an item inside it). */
  name: string;
  /** Whether the entry is about the item itself, not something inside it. */
  self: boolean;
  detail: string | null;
  at: string;
}

export interface FileActivityPage {
  entries: FileActivityDto[];
  /** Pass as `?before=` for older entries; null when there are none. */
  nextCursor: string | null;
}

/** GET /api/nodes/:id/history query. */
export const fileActivityQuerySchema = z.object({ before: z.string().regex(/^[1-9][0-9]{0,18}$/).optional() });

/** An earlier version of a file (Version history; GET /api/nodes/:id/versions). */
export interface FileVersionDto {
  id: string;
  size: string;
  mime: string | null;
  /** When that content was last modified. */
  modifiedAt: string | null;
  /** When it was replaced (stopped being the current file). */
  replacedAt: string;
  /** When the daily cleanup removes it (FILE_VERSIONS_DAYS after it was replaced). */
  expiresAt: string;
}

export const fileVersionIdSchema = z.string().regex(/^[a-z0-9]{16}$/);
