/**
 * Small per-device UI preferences in localStorage, stored as `{ v, data }` so a format
 * change can migrate or drop old values (docs/architecture.md "버전 관리"). Storage can be missing
 * or blocked (private mode), so every access is guarded.
 */
const VERSION = 1;

/** The stored text of a setting, or null (none, or storage blocked). */
export function readLocalRaw(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** A setting's value from its stored text; undefined when missing, of another version or invalid. */
export function parseLocalSetting<T>(raw: string | null, isValid: (value: unknown) => value is T): T | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as { v?: unknown; data?: unknown };
    return parsed.v === VERSION && isValid(parsed.data) ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** The stored text of a value. */
export function encodeLocalSetting(data: unknown): string {
  return JSON.stringify({ v: VERSION, data });
}

export function readLocalSetting<T>(key: string, isValid: (value: unknown) => value is T): T | undefined {
  return parseLocalSetting(readLocalRaw(key), isValid);
}

/** Stores a setting; false when storage is blocked or full. */
export function writeLocalSetting(key: string, data: unknown): boolean {
  try {
    window.localStorage.setItem(key, encodeLocalSetting(data));
    return true;
  } catch {
    // Preferences are a convenience; ignore blocked storage.
    return false;
  }
}

export function readSessionValue(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeSessionValue(key: string, value: string | null): void {
  try {
    if (value === null) window.sessionStorage.removeItem(key);
    else window.sessionStorage.setItem(key, value);
  } catch {
    // Ignore blocked storage.
  }
}
