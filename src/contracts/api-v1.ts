import { z } from "zod";
import { EFFECTIVE_VISIBILITIES, NODE_KINDS, NODE_TYPES, SHARE_ACCESS, VISIBILITIES } from "@/domain/tree";
import { API_SCOPES } from "./api-tokens";

/**
 * Response bodies of /api/v1 as zod schemas, for the OpenAPI document (scripts/openapi.mts,
 * docs/openapi.json). The TypeScript types the app uses (NodeItem, FolderView, ApiV1Share, …)
 * stay where they are; api-v1.test.ts checks that each schema describes exactly its type, so
 * the document cannot drift from what the routes send.
 */

const isoTime = z.string().describe("ISO 8601 time");
const bytes = z.string().regex(/^\d+$/).describe("Bytes as a decimal string (may exceed 2^53)");
const visibility = z.enum(VISIBILITIES);
const effectiveVisibility = z.enum(EFFECTIVE_VISIBILITIES);

const nodeSettingsSchema = z.object({
  visibility,
  expiry: z.string().describe('Expiry label ("Never", "7 days", …); set by admins only'),
  expAt: isoTime.nullable(),
  burn: z.boolean().describe("Deleted after its first download (admins only)"),
  downloadLimit: z.number().int().nullable(),
  dailyCapGb: z.number().nullable().describe("GB a share link may send per UTC day (null: no limit of its own)"),
  hasPassword: z.boolean(),
  access: z.enum(SHARE_ACCESS),
  note: z.string(),
  dlPaused: z.boolean(),
});

const busyBadgeSchema = z.object({ level: z.union([z.literal(1), z.literal(2)]), label: z.string(), tip: z.string() });

export const nodeItemSchema = z.object({
  id: z.string(),
  type: z.enum(NODE_TYPES),
  name: z.string(),
  kind: z.enum(NODE_KINDS).nullable(),
  size: bytes.describe("Bytes as a decimal string; folders carry the total of their contents"),
  createdAt: isoTime,
  modifiedAt: isoTime.optional().describe("Files: when the content last changed"),
  downloads: z.number().int(),
  itemCount: z.number().int().describe("Direct children (folders)"),
  fileCount: z.number().int().describe("Files inside, recursively (1 for a file)"),
  tags: z.array(z.string()),
  linkId: z.string(),
  hasThumb: z.boolean(),
  cover: z.string().optional().describe("Folders: id of a photo or video inside whose thumbnail stands for the folder in grid view"),
  coverMode: z.enum(["auto", "file", "icon"]).optional().describe("Folders: how the cover is picked (auto: first photo or video uploaded inside, file: chosen by the owner, icon: none)"),
  settings: nodeSettingsSchema,
  busy: busyBadgeSchema.nullable(),
  favorite: z.literal(true).optional().describe("Listed in Favorites"),
  scan: z.enum(["pending", "failed"]).optional().describe("Received through an upload link and still being scanned, or not scannable (not shared)"),
  damaged: z.literal(true).optional().describe("Files: the integrity check found bytes on disk that no longer match the checksum recorded at upload"),
});

export const folderViewSchema = z.object({
  folder: nodeItemSchema,
  isRoot: z.boolean(),
  path: z.array(z.object({ id: z.string(), name: z.string() })).describe("From the root down to this folder"),
  effectiveVisibility,
  parentVisibility: effectiveVisibility,
  children: z.array(nodeItemSchema),
  favoriteCount: z.number().int().optional().describe("The root only: items in Favorites"),
  allFileCount: z.number().int().optional().describe("The root only: files in the account"),
});

export const createdFolderSchema = z.object({ folder: nodeItemSchema, requestedName: z.string(), renamed: z.boolean() });

export const taggedItemSchema = nodeItemSchema.extend({
  parentPath: z.string(),
  parentId: z.string(),
  parentIsRoot: z.boolean(),
  parentVisibility: z.enum(EFFECTIVE_VISIBILITIES).describe('Visibility of the folder it is in, which a "inherit" setting follows'),
});

/** "Shared by me": items that can be opened from outside. */
export const sharedViewSchema = z.object({
  items: z.array(taggedItemSchema.extend({ lastActivityAt: z.string().nullable().describe("Last open, play or download through the share link") })),
  truncated: z.boolean().describe("More items have share settings than the list reads"),
});

/** A batch planned for tus: send each file to `endpoint` with metadata batch, index and filename. */
export const preparedUploadSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("duplicates"), names: z.array(z.string()).describe("Names already taken; ask again with dup") }),
  z.object({ kind: z.literal("nothing") }),
  z.object({
    kind: z.literal("ready"),
    batchId: z.string(),
    endpoint: z.string().describe("tus endpoint (relative to the server)"),
    folder: z.object({ id: z.string(), name: z.string() }),
    files: z.array(z.object({ index: z.number().int(), rel: z.string(), size: z.number().int() })).describe("Files to send, by index into the request's list"),
  }),
]);

export const apiV1AccountSchema = z.object({
  id: z.string(),
  name: z.string(),
  isAdmin: z.boolean(),
  quotaBytes: bytes.nullable().describe("Null: no account limit"),
  usedBytes: bytes,
  scopes: z.array(z.enum(API_SCOPES)),
});

export const apiV1UploadedFileSchema = z.object({ nodeId: z.string(), name: z.string(), folderId: z.string(), linkId: z.string(), url: z.string() });

export const apiV1ShareSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.enum(NODE_TYPES),
  linkId: z.string(),
  url: z.string(),
  visibility,
  effectiveVisibility,
  access: z.enum(SHARE_ACCESS),
  downloadLimit: z.number().int().nullable(),
  downloads: z.number().int(),
  note: z.string(),
  hasPassword: z.boolean(),
  expiry: z.string(),
  expAt: isoTime.nullable(),
  burn: z.boolean(),
});

export const deletedCountSchema = z.object({ deleted: z.number().int() });

const favoriteFolderSchema = z.object({ id: z.string(), name: z.string(), parentId: z.string().nullable(), itemCount: z.number().int().describe("Favorites and folders directly inside") });

export const favoritesViewSchema = z.object({
  folder: favoriteFolderSchema.nullable().describe("The organizing folder shown; null for the top of Favorites"),
  path: z.array(z.object({ id: z.string(), name: z.string() })).describe("Organizing folders from the top of Favorites down to this one"),
  folders: z.array(favoriteFolderSchema),
  items: z.array(taggedItemSchema).describe("Items listed here, newest favorite first; parentPath is where they really are"),
  tree: z.array(z.object({ id: z.string(), name: z.string(), parentId: z.string().nullable() })).describe("Every organizing folder"),
});

/** An earlier version of a file (FILE_VERSIONS_DAYS). */
export const fileVersionSchema = z.object({
  id: z.string(),
  size: z.string().describe("Bytes, as a decimal string"),
  mime: z.string().nullable(),
  modifiedAt: z.string().nullable(),
  replacedAt: z.string(),
  expiresAt: z.string(),
});

/** A collection link: several files and folders behind one share link with settings of its own. */
export const collectionSchema = z.object({
  id: z.string(),
  linkId: z.string(),
  url: z.string(),
  name: z.string(),
  note: z.string(),
  expiry: z.string(),
  expAt: z.string().nullable(),
  burn: z.boolean(),
  downloadLimit: z.number().int().nullable(),
  downloads: z.number().int(),
  hasPassword: z.boolean(),
  access: z.enum(SHARE_ACCESS),
  createdAt: z.string(),
  items: z.array(z.object({ id: z.string(), type: z.enum(NODE_TYPES), name: z.string(), kind: z.enum(NODE_KINDS).nullable() })).describe("Its items in order"),
});
