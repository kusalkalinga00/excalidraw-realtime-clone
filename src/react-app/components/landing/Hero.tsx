import NewRoomButton from "./NewRoomButton";
import SketchCanvas from "./SketchCanvas";

export interface HeroProps {
  creatingRoom: boolean;
  onNewRoom: () => void;
}

const Hero = ({ creatingRoom, onNewRoom }: HeroProps) => (
  <section aria-labelledby="home-title" className="relative">
    <div className="mx-auto grid w-full max-w-6xl items-center gap-8 px-4 pt-9 pb-8 sm:gap-10 sm:px-6 sm:pt-12 lg:grid-cols-[1.05fr_0.95fr] lg:gap-10 lg:pt-14 lg:pb-10">
      <div className="min-w-0">
        <p className="inline-flex items-center gap-2 rounded-full border border-border bg-card/80 px-3 py-1 text-xs font-semibold tracking-[0.13em] text-muted-foreground uppercase">
          <span className="size-1.5 rounded-full bg-live" aria-hidden="true" />
          Live collaborative whiteboard
        </p>
        <h1
          id="home-title"
          className="mt-4 font-hand text-[2.65rem] leading-[0.98] font-normal tracking-tight text-balance sm:mt-5 sm:text-6xl lg:text-[4.4rem]"
        >
          A shared canvas for{" "}
          <span className="relative inline-block px-2 whitespace-nowrap">
            <svg
              viewBox="0 0 320 90"
              preserveAspectRatio="none"
              aria-hidden="true"
              focusable="false"
              className="absolute inset-x-0 top-1/2 z-0 h-[1.18em] w-full -translate-y-1/2 -rotate-1 text-highlight"
            >
              <path
                d="M 12 26 C 62 12 136 16 198 10 C 244 6 286 12 310 22 L 304 68 C 264 80 212 82 158 78 C 104 74 54 80 16 70 Z"
                fill="currentColor"
              />
            </svg>
            <span className="relative z-10 text-highlight-ink">
              messy ideas
            </span>
          </span>
        </h1>
        <p className="mt-5 max-w-xl text-base leading-relaxed text-muted-foreground sm:text-lg">
          Sketch, scribble and brainstorm on an infinite whiteboard that updates
          as you draw. No sign-up, no setup — open a room and send the link.
        </p>
        <div className="mt-7 flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-4">
          <NewRoomButton creatingRoom={creatingRoom} onNewRoom={onNewRoom} />
          <p className="text-sm text-muted-foreground">
            No account needed <span aria-hidden="true">·</span> Free and open
            source
          </p>
        </div>
      </div>
      <div className="min-w-0">
        <SketchCanvas />
      </div>
    </div>
  </section>
);

export default Hero;
