import "./client-feedback.css";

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
      className={`excal-client-presentation__bar${
        visible ? "" : " excal-client-presentation__bar--hidden"
      }`}
      role="toolbar"
      aria-label="Presentation controls"
      aria-hidden={visible ? undefined : true}
      data-presentation-bar="true"
      onPointerEnter={onInteraction}
      onPointerMove={onInteraction}
      onFocus={onInteraction}
    >
      <button
        type="button"
        className="excal-client-presentation__control"
        aria-label="Previous slide"
        title="Previous slide (← / PageUp)"
        disabled={count === 0 || clampedIndex <= 0}
        tabIndex={visible ? undefined : -1}
        onClick={onPrevious}
      >
        ‹ Prev
      </button>
      <span
        className="excal-client-presentation__counter"
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-presentation-counter="true"
      >
        {`${count > 0 ? clampedIndex + 1 : 0} / ${count}`}
      </span>
      <button
        type="button"
        className="excal-client-presentation__control"
        aria-label="Next slide"
        title="Next slide (→ / Space / PageDown)"
        disabled={count === 0 || clampedIndex >= count - 1}
        tabIndex={visible ? undefined : -1}
        onClick={onNext}
      >
        Next ›
      </button>
      <button
        type="button"
        className="excal-client-presentation__control"
        aria-label="Laser pointer"
        aria-pressed={laserActive}
        title="Laser pointer"
        tabIndex={visible ? undefined : -1}
        onClick={onToggleLaser}
      >
        Laser
      </button>
      <button
        type="button"
        className="excal-client-presentation__control"
        aria-label="Exit presentation"
        title="Exit presentation (Esc)"
        tabIndex={visible ? undefined : -1}
        onClick={onExit}
      >
        Exit
      </button>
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
      className="excal-client-presentation__banner"
      role="status"
      aria-live="polite"
      data-presenter-banner="true"
      data-following={following ? "true" : "false"}
    >
      {following ? (
        <>
          <span className="excal-client-presentation__banner-text">
            {`Following ${presenterName}${
              safeCount > 0 ? ` — ${safeIndex + 1} / ${safeCount}` : ""
            }`}
          </span>
          <button
            type="button"
            className="excal-client-presentation__banner-button excal-client-presentation__banner-button--secondary"
            onClick={onStopFollowing}
          >
            Stop following
          </button>
        </>
      ) : (
        <>
          <span className="excal-client-presentation__banner-text">
            {`${presenterName} is presenting —`}
          </span>
          <button
            type="button"
            className="excal-client-presentation__banner-button"
            onClick={onFollow}
          >
            Follow
          </button>
        </>
      )}
    </div>
  );
};
