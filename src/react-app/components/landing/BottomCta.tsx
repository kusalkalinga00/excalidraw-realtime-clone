import NewRoomButton from "./NewRoomButton";

export interface BottomCtaProps {
  creatingRoom: boolean;
  onNewRoom: () => void;
}

const BottomCta = ({ creatingRoom, onNewRoom }: BottomCtaProps) => (
  <section
    aria-labelledby="bottom-cta-title"
    className="mx-auto w-full max-w-6xl px-4 py-12 sm:px-6 sm:py-16"
  >
    <div className="relative overflow-hidden rounded-[2rem] border border-border bg-card px-5 py-12 text-center shadow-[0_24px_60px_-42px_rgba(28,25,23,0.55)] dark:shadow-none sm:px-10 sm:py-16">
      <div className="pointer-events-none absolute inset-0" aria-hidden="true">
        <div className="absolute -top-16 -left-12 size-56 rotate-[-12deg] rounded-[2rem] bg-highlight/40" />
        <div className="absolute -right-14 -bottom-24 size-64 rotate-12 rounded-[2.5rem] bg-ink-violet-soft" />
        <svg
          viewBox="0 0 120 120"
          aria-hidden="true"
          focusable="false"
          className="absolute top-6 right-6 hidden size-20 text-ink-violet sm:block"
          fill="none"
        >
          <path
            d="M 26 62 C 34 30 78 22 96 44 C 108 60 96 86 72 88 C 50 90 34 78 34 62 C 34 48 48 40 62 44"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeDasharray="7 7"
          />
          <path
            d="M 62 44 L 48 42 M 62 44 L 54 56"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </svg>
        <svg
          viewBox="0 0 80 80"
          aria-hidden="true"
          focusable="false"
          className="absolute bottom-6 left-6 hidden size-14 text-ink-violet sm:block"
          fill="none"
        >
          <path
            d="M 40 8 C 42 24 46 28 62 30 C 46 32 42 36 40 52 C 38 36 34 32 18 30 C 34 28 38 24 40 8 Z"
            stroke="currentColor"
            strokeWidth="2.5"
            strokeLinejoin="round"
          />
        </svg>
      </div>

      <div className="relative mx-auto max-w-2xl">
        <p className="text-xs font-semibold tracking-[0.16em] text-ink-violet uppercase">
          Your turn
        </p>
        <h2
          id="bottom-cta-title"
          className="mt-3 font-hand text-4xl leading-[1.02] font-normal tracking-tight sm:text-5xl"
        >
          Ready to sketch something together?
        </h2>
        <p className="mx-auto mt-4 max-w-xl text-base text-muted-foreground">
          Open a fresh canvas in one click, share the link, and see what shows
          up.
        </p>
        <div className="mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row sm:gap-4">
          <NewRoomButton creatingRoom={creatingRoom} onNewRoom={onNewRoom} />
          <p className="text-sm text-muted-foreground">
            No account needed <span aria-hidden="true">·</span> Free and open
            source
          </p>
        </div>
      </div>
    </div>
  </section>
);

export default BottomCta;
