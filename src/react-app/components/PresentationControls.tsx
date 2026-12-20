import {
  ChevronLeft,
  ChevronRight,
  MousePointer2,
  Presentation,
  UserPlus,
  UserRoundX,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface PresentationControlBarProps {
  visible: boolean;
  /** Zero-based current slide index. */
  index: number;
  count: number;
  laserActive: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onToggleLaser: () => void;
  onExit: () => void;
  onInteraction: () => void;
}

const CONTROL_CLASS =
  "h-8 touch-manipulation rounded-full px-2.5 text-xs font-semibold motion-reduce:transition-none max-[480px]:h-7 max-[480px]:px-2 max-[480px]:text-[11px]";

/**
 * Small auto-hiding presenter control bar (prev, counter, next, laser, exit).
 * Hidden with visibility so controls are not reachable while faded out.
 */
export const PresentationControlBar = ({
  visible,
  index,
  count,
  laserActive,
  onPrevious,
  onNext,
  onToggleLaser,
  onExit,
  onInteraction,
}: PresentationControlBarProps) => {
  const clampedIndex = count > 0 ? Math.min(Math.max(index, 0), count - 1) : 0;
  return (
    <div
      className={cn(
        "fixed bottom-5 left-1/2 z-50 flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-1.5 rounded-full border border-border/80 bg-popover/95 px-2 py-1.5 text-xs font-medium text-popover-foreground shadow-lg backdrop-blur-md transition-all duration-200 motion-reduce:transition-none",
        "max-[480px]:bottom-3 max-[480px]:gap-1 max-[480px]:px-1.5 max-[480px]:py-1",
        visible
          ? ""
          : "pointer-events-none invisible translate-y-2 opacity-0"
      )}
      role="toolbar"
      aria-label="Presentation controls"
      aria-hidden={visible ? undefined : true}
      data-presentation-bar="true"
      onPointerEnter={onInteraction}
      onPointerMove={onInteraction}
      onFocus={onInteraction}
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={CONTROL_CLASS}
        aria-label="Previous slide"
        title="Previous slide (← / PageUp)"
        disabled={count === 0 || clampedIndex <= 0}
        tabIndex={visible ? undefined : -1}
        onClick={onPrevious}
      >
        <ChevronLeft className="size-3.5" aria-hidden="true" />
        Prev
      </Button>
      <span
        className="min-w-[54px] px-1.5 text-center whitespace-nowrap tabular-nums max-[480px]:min-w-[44px] max-[480px]:px-0.5 max-[480px]:text-[11px]"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-presentation-counter="true"
      >
        {`${count > 0 ? clampedIndex + 1 : 0} / ${count}`}
      </span>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={CONTROL_CLASS}
        aria-label="Next slide"
        title="Next slide (→ / Space / PageDown)"
        disabled={count === 0 || clampedIndex >= count - 1}
        tabIndex={visible ? undefined : -1}
        onClick={onNext}
      >
        Next
        <ChevronRight className="size-3.5" aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={cn(
          CONTROL_CLASS,
          "aria-pressed:border-amber-500/60 aria-pressed:bg-amber-500/15 aria-pressed:text-amber-800 dark:aria-pressed:text-amber-200"
        )}
        aria-label="Laser pointer"
        aria-pressed={laserActive}
        title="Laser pointer"
        tabIndex={visible ? undefined : -1}
        onClick={onToggleLaser}
      >
        <MousePointer2 className="size-3.5" aria-hidden="true" />
        Laser
      </Button>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className={CONTROL_CLASS}
        aria-label="Exit presentation"
        title="Exit presentation (Esc)"
        tabIndex={visible ? undefined : -1}
        onClick={onExit}
      >
        <X className="size-3.5" aria-hidden="true" />
        Exit
      </Button>
    </div>
  );
};

export interface PresenterBannerProps {
  presenterName: string;
  following: boolean;
  slideIndex: number;
  slideCount: number;
  onFollow: () => void;
  onStopFollowing: () => void;
}

/**
 * "&lt;name&gt; is presenting — Follow" banner for everyone else in the room,
 * switching to a "Following" indicator with a "Stop following" control.
 */
export const PresenterBanner = ({
  presenterName,
  following,
  slideIndex,
  slideCount,
  onFollow,
  onStopFollowing,
}: PresenterBannerProps) => {
  const safeCount = Math.max(0, Math.trunc(slideCount));
  const safeIndex =
    safeCount > 0 ? Math.min(Math.max(0, Math.trunc(slideIndex)), safeCount - 1) : 0;
  return (
    <div
      className="fixed top-[116px] right-3 z-[24] flex max-w-[min(360px,calc(100vw-24px))] flex-wrap items-center justify-center gap-2 rounded-full border border-primary/40 bg-popover/95 px-3 py-2 text-[12.5px] leading-snug font-medium text-popover-foreground shadow-lg backdrop-blur-md max-[1080px]:top-[92px] max-[480px]:inset-x-2 max-[480px]:max-w-none max-[480px]:rounded-xl"
      role="status"
      aria-live="polite"
      data-presenter-banner="true"
      data-following={following ? "true" : "false"}
    >
      {following ? (
        <>
          <span className="inline-flex min-w-0 items-center gap-1.5 wrap-anywhere">
            <Presentation
              className="size-3.5 shrink-0 text-primary"
              aria-hidden="true"
            />
            {`Following ${presenterName}${
              safeCount > 0 ? ` — ${safeIndex + 1} / ${safeCount}` : ""
            }`}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 touch-manipulation rounded-full px-3 text-xs max-[480px]:h-9"
            onClick={onStopFollowing}
          >
            <UserRoundX className="size-3.5" aria-hidden="true" />
            Stop following
          </Button>
        </>
      ) : (
        <>
          <span className="inline-flex min-w-0 items-center gap-1.5 wrap-anywhere">
            <Presentation
              className="size-3.5 shrink-0 text-primary"
              aria-hidden="true"
            />
            {`${presenterName} is presenting —`}
          </span>
          <Button
            type="button"
            size="sm"
            className="h-8 touch-manipulation rounded-full px-3 text-xs max-[480px]:h-9"
            onClick={onFollow}
          >
            <UserPlus className="size-3.5" aria-hidden="true" />
            Follow
          </Button>
        </>
      )}
    </div>
  );
};
