import type { ComponentType } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  AccountsDoodle,
  CollabDoodle,
  CommentsDoodle,
  HistoryDoodle,
  PresentationsDoodle,
  ShareLinksDoodle,
} from "./FeatureDoodles";

interface Feature {
  title: string;
  blurb: string;
  points: string[];
  Doodle: ComponentType;
}

const FEATURES: Feature[] = [
  {
    title: "Realtime collaboration",
    blurb: "Draw with anyone on the same canvas, at the same time.",
    points: [
      "See everyone's cursors and who is in the room",
      "Strokes and edits appear live over WebSockets",
      "Reconnects quietly if the network blips",
    ],
    Doodle: CollabDoodle,
  },
  {
    title: "Share links",
    blurb: "Send a link that lets people in on your terms.",
    points: [
      "Create view-only or edit links for any room",
      "Protect a room with a password or passphrase",
      "Rotate or revoke links whenever you like",
    ],
    Doodle: ShareLinksDoodle,
  },
  {
    title: "Version history",
    blurb: "Every big change leaves a trail you can go back to.",
    points: [
      "Automatic snapshots while you work",
      "Save named checkpoints before a big edit",
      "Restore any snapshot for everyone at once",
    ],
    Doodle: HistoryDoodle,
  },
  {
    title: "Comments",
    blurb: "Leave feedback right where the idea lives.",
    points: [
      "Pin threads to shapes or spots on the canvas",
      "Reply, resolve and reopen together",
      "Pins follow the board as you pan and zoom",
    ],
    Doodle: CommentsDoodle,
  },
  {
    title: "Presentations",
    blurb: "Turn frames into slides, straight from the canvas.",
    points: [
      "Frames become slides in your own order",
      "Present fullscreen and guide others along",
      "Export your board or deck to PDF",
    ],
    Doodle: PresentationsDoodle,
  },
  {
    title: "Accounts and dashboard",
    blurb: "Keep your rooms in one tidy place.",
    points: [
      "Sign in with Google or an email magic link",
      "Rooms you create save to your dashboard",
      "Search, pin and manage boards across devices",
    ],
    Doodle: AccountsDoodle,
  },
];

const AND_MORE = [
  "Dark mode",
  "Works on mobile",
  "Free and open source",
  "Runs on Cloudflare's edge",
  "No account needed to draw",
];

const FeaturesSection = () => (
  <section
    id="features"
    aria-labelledby="features-title"
    className="scroll-mt-28 py-16 sm:py-20 md:scroll-mt-20"
  >
    <div className="mx-auto w-full max-w-6xl px-4 sm:px-6">
      <div className="mx-auto max-w-2xl text-center">
        <p className="text-xs font-semibold tracking-[0.16em] text-ink-violet uppercase">
          Features
        </p>
        <h2
          id="features-title"
          className="mt-3 font-hand text-4xl leading-[1.02] font-normal tracking-tight sm:text-5xl"
        >
          A whole whiteboard toolkit, without the clutter
        </h2>
        <p className="mt-4 text-base text-muted-foreground">
          Everything you need to think together — from a quick doodle to a
          polished presentation — and nothing you don't.
        </p>
      </div>

      <div className="mt-12 flex flex-col gap-14 sm:mt-16 sm:gap-16 lg:gap-20">
        {FEATURES.map(({ title, blurb, points, Doodle }, index) => {
          const reversed = index % 2 === 1;
          return (
            <article
              key={title}
              className="grid min-w-0 items-center gap-6 md:grid-cols-2 md:gap-10 lg:gap-16"
            >
              <div className={cn("min-w-0", reversed && "md:order-2")}>
                <Doodle />
              </div>
              <div className={cn("min-w-0", reversed && "md:order-1")}>
                <span className="inline-flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1 text-xs font-semibold text-muted-foreground">
                  <span
                    className="font-hand text-base leading-none text-ink-violet"
                    aria-hidden="true"
                  >
                    {String(index + 1).padStart(2, "0")}
                  </span>
                  Feature
                </span>
                <h3 className="mt-4 font-hand text-3xl leading-tight font-normal tracking-tight sm:text-4xl">
                  {title}
                </h3>
                <p className="mt-3 text-base leading-relaxed text-muted-foreground sm:text-lg">
                  {blurb}
                </p>
                <ul className="mt-5 list-none space-y-2.5 p-0">
                  {points.map((point) => (
                    <li
                      key={point}
                      className="flex items-start gap-2.5 text-sm text-foreground sm:text-[15px]"
                    >
                      <span
                        className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full bg-highlight text-highlight-ink"
                        aria-hidden="true"
                      >
                        <Check className="size-3.5" strokeWidth={3} />
                      </span>
                      <span>{point}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </article>
          );
        })}
      </div>

      <div className="mt-16 rounded-3xl border border-dashed border-border bg-card/75 px-5 py-7 sm:px-8">
        <div className="flex flex-col gap-1.5 sm:flex-row sm:items-end sm:justify-between">
          <h3 className="font-hand text-3xl leading-none font-normal">
            And more
          </h3>
          <p className="text-sm text-muted-foreground">
            Small details that make it a joy to use every day.
          </p>
        </div>
        <ul className="mt-5 flex list-none flex-wrap gap-x-6 gap-y-3 p-0">
          {AND_MORE.map((item) => (
            <li
              key={item}
              className="flex items-center gap-2 text-sm text-foreground sm:text-[15px]"
            >
              <span
                className="flex size-5 shrink-0 items-center justify-center rounded-full border border-ink-violet/40 bg-ink-violet-soft text-ink-violet"
                aria-hidden="true"
              >
                <Check className="size-3" strokeWidth={3} />
              </span>
              {item}
            </li>
          ))}
        </ul>
      </div>
    </div>
  </section>
);

export default FeaturesSection;
