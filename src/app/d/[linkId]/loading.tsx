import { Logo, Skeleton } from "@/shared/ui/Display";

/** Skeleton rows of the shared folder card while the share page loads. */
const ROWS = ["58%", "44%", "66%", "38%"];

/** Shown while a share page loads (a large folder, a slow disk): the page header and a skeleton card. */
export default function ShareLoading() {
  return (
    <div className="flex min-h-dvh flex-col bg-bg">
      <header className="flex h-[60px] shrink-0 items-center gap-2.5 border-b border-line bg-header px-5">
        <Logo size={28} withText className="text-[18px]" />
      </header>
      <main aria-busy="true" aria-label="Loading" className="mx-auto flex w-full max-w-[880px] flex-col gap-3 px-4 py-6">
        <div className="flex items-center gap-3.5 rounded-2xl border border-card-line bg-card px-5 py-[18px]">
          <Skeleton className="size-12 shrink-0 rounded-xl" />
          <div className="flex flex-1 flex-col gap-2.5">
            <Skeleton className="h-[18px] w-[38%] rounded-md" />
            <Skeleton className="h-3 w-[58%] rounded-md" />
          </div>
        </div>
        <div className="flex flex-col gap-px overflow-hidden rounded-2xl border border-card-line bg-card-line">
          {ROWS.map((width) => (
            <div key={width} className="flex items-center gap-3 bg-card px-4 py-3.5">
              <Skeleton className="size-[30px] shrink-0 rounded-lg" />
              <Skeleton className="h-3.5 rounded-md" style={{ width }} />
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
