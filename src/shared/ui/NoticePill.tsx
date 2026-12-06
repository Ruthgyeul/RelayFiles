import type { Notice } from "@/shared/hooks/useNotice";
import { FIXED_COLOR } from "@/shared/styles/palette";
import { Icon } from "./icon/Icon";

/**
 * Short notice pill at the top center, with an optional action ("Undo"); a failure gets a warning
 * mark and a close button. The live regions stay mounted (empty between notices), so screen
 * readers announce each message: confirmations politely, failures at once.
 */
export function NoticeRegion({ notice }: { notice: Notice | null }) {
  const error = notice?.tone === "error";
  return (
    <>
      <div role="status" aria-live="polite" aria-atomic="true">
        {notice && !error && <NoticePill notice={notice} />}
      </div>
      {/* role="alert" is assertive already; a second aria-live makes VoiceOver on iOS read it twice. */}
      <div role="alert" aria-atomic="true">
        {notice && error && <NoticePill notice={notice} />}
      </div>
    </>
  );
}

function NoticePill({ notice }: { notice: Notice }) {
  const error = notice.tone === "error";
  return (
    <div className="fixed top-[76px] left-1/2 z-(--z-notice) flex w-max max-w-[calc(100vw-32px)] -translate-x-1/2 items-center gap-2 rounded-full bg-t1 px-4 py-2.5 text-[14px] font-bold text-bg shadow-popover">
      {error ? <Icon name="warning-circle" weight="fill" className="shrink-0" style={{ color: FIXED_COLOR.dangerSolid }} /> : <Icon name="check" weight="bold" className="shrink-0" />}
      <span className="min-w-0 [overflow-wrap:anywhere]">{notice.message}</span>
      {notice.action && (
        <button type="button" onClick={notice.action.run} className="-my-1 ml-1 shrink-0 rounded-full border-0 bg-bg px-3 py-1 text-[13px] font-bold text-t1">
          {notice.action.label}
        </button>
      )}
      {error && (
        <button type="button" aria-label="Close" onClick={notice.dismiss} className="-my-1 -mr-1.5 flex size-7 shrink-0 items-center justify-center rounded-full border-0 bg-transparent text-bg">
          <Icon name="x" size={14} weight="bold" />
        </button>
      )}
    </div>
  );
}
