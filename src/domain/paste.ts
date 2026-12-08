/**
 * Names of files pasted from the clipboard. A screenshot or a copied image arrives as
 * "image.png" (or with no name at all); several pastes into one folder would all be called the
 * same, so such files get a name with the time of the paste, like a screenshot on a phone.
 */

/** Names browsers give clipboard images and files without a name of their own. */
const GENERIC_NAME = /^(image|blob)?(\.[a-z0-9]+)?$/i;

/** File extensions of the types a clipboard holds without a file name. */
const EXTENSION_OF: Readonly<Record<string, string>> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/avif": ".avif",
  "image/bmp": ".bmp",
  "image/svg+xml": ".svg",
  "text/plain": ".txt",
  "text/html": ".html",
};

/** Whether a pasted file came with a name of its own (a copied file) rather than a clipboard default. */
export const hasOwnName = (name: string): boolean => !GENERIC_NAME.test(name);

const two = (value: number) => String(value).padStart(2, "0");

/** "2026-12-08 09.05.03" in local time (no ":" so the name is valid everywhere). */
export function pasteStamp(at: Date): string {
  return `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}`;
}

/**
 * The name a pasted file is uploaded under: its own name when it has a real one, otherwise
 * "Pasted image <time>" (or "Pasted file <time>") with an extension from its type. `index`
 * numbers several nameless files of one paste from the second on.
 */
export function pastedFileName(name: string, type: string, at: Date, index = 0): string {
  if (hasOwnName(name)) return name;
  const kept = /\.[a-z0-9]+$/i.exec(name)?.[0];
  const extension = EXTENSION_OF[type.toLowerCase()] ?? kept?.toLowerCase() ?? "";
  const label = type.toLowerCase().startsWith("image/") ? "Pasted image" : "Pasted file";
  return `${label} ${pasteStamp(at)}${index > 0 ? ` (${index + 1})` : ""}${extension}`;
}
