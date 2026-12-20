const STEPS = [
  {
    title: "Create a room",
    body: "Hit New room and you are on a fresh canvas in a second. No account, no setup, no blank-page ceremony.",
  },
  {
    title: "Share the link",
    body: "Copy the room URL and send it over. Add a passphrase or a view link if you want to choose who edits.",
  },
  {
    title: "Draw together",
    body: "Cursors, strokes and comments show up live. Come back later from your recent rooms or restore a snapshot.",
  },
];

const HowItWorks = () => (
  <section
    id="how-it-works"
    aria-labelledby="how-it-works-title"
    className="scroll-mt-28 py-16 sm:py-20 md:scroll-mt-20"
  >
    <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
      <div className="mx-auto max-w-2xl text-center">
        <p className="text-xs font-semibold tracking-[0.16em] text-ink-violet uppercase">
          How it works
        </p>
        <h2
          id="how-it-works-title"
          className="mt-3 font-hand text-4xl leading-[1.02] font-normal tracking-tight sm:text-5xl"
        >
          From blank page to shared board in three steps
        </h2>
        <p className="mt-4 text-base text-muted-foreground">
          No installs, no onboarding flow — just a link and a canvas.
        </p>
      </div>

      <ol className="mt-12 grid list-none gap-5 p-0 md:grid-cols-3 md:gap-6">
        {STEPS.map((step, index) => (
          <li
            key={step.title}
            className="flex min-w-0 flex-col rounded-3xl border border-border/80 bg-card/85 p-6 shadow-[0_16px_36px_-30px_rgba(28,25,23,0.5)] dark:shadow-none"
          >
            <div className="flex items-center gap-3">
              <span
                className="relative inline-flex size-14 shrink-0 items-center justify-center"
                aria-hidden="true"
              >
                <svg
                  viewBox="0 0 64 64"
                  aria-hidden="true"
                  focusable="false"
                  fill="none"
                  className="absolute inset-0 h-full w-full text-ink-violet"
                >
                  <path
                    d="M 33 6 C 48 4 59 16 58 32 C 57 48 46 59 31 58 C 16 57 5 46 6 31 C 7 15 18 7 33 6 Z"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                  />
                  <path
                    d="M 35 8 C 50 9 57 20 56 34"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                    opacity="0.5"
                  />
                </svg>
                <span className="relative font-hand text-3xl leading-none text-foreground">
                  {index + 1}
                </span>
              </span>
              <span className="text-xs font-semibold tracking-[0.16em] text-muted-foreground uppercase">
                Step {index + 1}
              </span>
            </div>
            <h3 className="mt-4 font-hand text-3xl leading-tight font-normal tracking-tight">
              {step.title}
            </h3>
            <p className="mt-2.5 text-sm leading-relaxed text-muted-foreground sm:text-[15px]">
              {step.body}
            </p>
          </li>
        ))}
      </ol>
    </div>
  </section>
);

export default HowItWorks;
