import type { FileActivityAction, FileActivityActor, FileActivityDto } from "@/contracts/nodes";
import { FIXED_COLOR, KIND_COLOR, THEME_COLOR } from "@/shared/styles/palette";
import type { IconName } from "@/shared/ui/icon/Icon";

/** Icon and color per entry of an item's history (Properties). */
export const HISTORY_LOOK: Record<FileActivityAction, { icon: IconName; color: string }> = {
  upload: { icon: "upload-simple", color: THEME_COLOR.accentIcon },
  replace: { icon: "arrows-clockwise", color: THEME_COLOR.accentIcon },
  rename: { icon: "pencil-simple", color: KIND_COLOR.folder },
  move: { icon: "arrows-out-cardinal", color: KIND_COLOR.folder },
  copy: { icon: "copy", color: KIND_COLOR.folder },
  delete: { icon: "trash", color: FIXED_COLOR.dangerText },
  restore: { icon: "arrow-counter-clockwise", color: FIXED_COLOR.okText },
  "version-restore": { icon: "clock-counter-clockwise", color: FIXED_COLOR.okText },
  visibility: { icon: "eye", color: FIXED_COLOR.warnOrange },
  "link-reset": { icon: "link-break", color: FIXED_COLOR.warnOrange },
};

/** Who did it, when it was not the account itself through the app. */
const ACTOR_LABEL: Record<FileActivityActor, string | null> = {
  owner: null,
  token: "API token",
  dav: "WebDAV",
  link: "Upload link",
  system: "Automatic",
};

/** What happened, as one line: "Renamed from Draft.txt", "Moved to Photos". */
export function historyText({ action, detail }: Pick<FileActivityDto, "action" | "detail">): string {
  switch (action) {
    case "upload":
      return "Uploaded";
    case "replace":
      return "Replaced with a new upload";
    case "rename":
      return detail ? `Renamed from ${detail}` : "Renamed";
    case "move":
      return detail ? `Moved to ${detail}` : "Moved";
    case "copy":
      return detail ? `Copied from ${detail}` : "Copied";
    case "delete":
      return "Deleted";
    case "restore":
      return "Restored from Recently deleted";
    case "version-restore":
      return "Earlier version restored";
    case "visibility":
      return detail ? `Visibility set to ${detail}` : "Visibility changed";
    case "link-reset":
      return "Share link regenerated";
  }
}

/** The second line: the item's name in a folder's history, and who did it unless the owner did. */
export function historyContext({ name, self, actor }: Pick<FileActivityDto, "name" | "self" | "actor">): string {
  return [self ? null : name, ACTOR_LABEL[actor]].filter((part): part is string => part !== null).join(" · ");
}
