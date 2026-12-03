import { isShortSharePassword, MIN_SHARE_PASSWORD_LENGTH } from "@/domain/share";

/** Under a new share or upload link password: shown while the typed one is too short to save. */
export function PasswordLengthHint({ password }: { password: string }) {
  if (!isShortSharePassword(password)) return null;
  return <span className="text-[12px] font-normal text-pretty text-t4">At least {MIN_SHARE_PASSWORD_LENGTH} characters.</span>;
}
