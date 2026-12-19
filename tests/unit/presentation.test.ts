import { describe, expect, test } from "bun:test";
import {
  PRESENTATION_BAR_HIDE_MS,
  PRESENTATION_HEARTBEAT_MS,
  PRESENTER_STALE_MS,
  applyPresentationMessage,
  clampSlideIndex,
  getPresentationTargetIndex,
  getPresenterDisplayName,
  getPresenterFallbackName,
  isPresentShortcut,
  isPresenterStale,
  resolvePresentationKeyAction,
  viewportMatches,
  type ActivePresenter,
  type PresentationMessageData,
} from "../../src/react-app/presentation";

const frame = (
  overrides: Partial<PresentationMessageData> = {}
): PresentationMessageData => ({
  userId: "u-a",
  action: "start",
  slideId: "frame-1",
  slideIndex: 0,
  slideCount: 3,
  username: "Alice",
  ...overrides,
});

describe("presentation message reducer", () => {
  test("start creates the active presenter and slide updates it", () => {
    const started = applyPresentationMessage(null, frame(), 1000);
    expect(started).toEqual({
      userId: "u-a",
      username: "Alice",
      slideId: "frame-1",
      slideIndex: 0,
      slideCount: 3,
      startedAt: 1000,
      lastSeenAt: 1000,
    });

    const moved = applyPresentationMessage(
      started,
      frame({ action: "slide", slideId: "frame-2", slideIndex: 1 }),
      3000
    );
    expect(moved).toMatchObject({
      userId: "u-a",
      username: "Alice",
      slideId: "frame-2",
      slideIndex: 1,
      startedAt: 1000,
      lastSeenAt: 3000,
    });
  });

  test("late joiners adopt slide heartbeats without seeing start", () => {
    const adopted = applyPresentationMessage(
      null,
      frame({ action: "slide", slideIndex: 2, username: undefined }),
      2000
    );
    expect(adopted).toEqual({
      userId: "u-a",
      username: null,
      slideId: "frame-1",
      slideIndex: 2,
      slideCount: 3,
      startedAt: 2000,
      lastSeenAt: 2000,
    });
  });

  test("a newer presenter replaces the active one; older heartbeats are ignored", () => {
    const a = applyPresentationMessage(null, frame(), 1000);
    const b = applyPresentationMessage(
      a,
      frame({
        userId: "u-b",
        username: "Bob",
        slideId: "frame-b1",
        slideIndex: 1,
        slideCount: 4,
      }),
      2000
    );
    expect(b).toMatchObject({
      userId: "u-b",
      username: "Bob",
      slideId: "frame-b1",
      slideIndex: 1,
      slideCount: 4,
      startedAt: 2000,
    });

    // A keeps heartbeating but B (most recent start) stays shown.
    const afterAHeartbeat = applyPresentationMessage(
      b,
      frame({ action: "slide", slideId: "frame-3", slideIndex: 2 }),
      3000
    );
    expect(afterAHeartbeat).toBe(b);

    // A stop from the non-active presenter does not clear B.
    const afterAStop = applyPresentationMessage(
      b,
      frame({ action: "stop", slideId: null, slideIndex: 0, slideCount: 0 }),
      3500
    );
    expect(afterAStop).toBe(b);

    // B stopping clears the banner.
    const afterBStop = applyPresentationMessage(
      b,
      frame({
        userId: "u-b",
        action: "stop",
        slideId: null,
        slideIndex: 1,
        slideCount: 4,
      }),
      4000
    );
    expect(afterBStop).toBeNull();
  });

  test("re-starting the same presenter refreshes its start time and fields", () => {
    const a = applyPresentationMessage(null, frame(), 1000);
    const restarted = applyPresentationMessage(
      a,
      frame({
        slideId: "frame-3",
        slideIndex: 2,
        slideCount: 5,
        username: undefined,
      }),
      5000
    );
    expect(restarted).toMatchObject({
      userId: "u-a",
      username: "Alice",
      slideId: "frame-3",
      slideIndex: 2,
      slideCount: 5,
      startedAt: 1000,
      lastSeenAt: 5000,
    });
  });

  test("stop from an inactive presenter with no active state is a no-op", () => {
    expect(
      applyPresentationMessage(
        null,
        frame({ action: "stop", slideId: null, slideIndex: 0 }),
        1000
      )
    ).toBeNull();
  });

  test("presenters expire after 15s without a heartbeat", () => {
    expect(PRESENTATION_HEARTBEAT_MS).toBe(5000);
    expect(PRESENTER_STALE_MS).toBe(15000);
    expect(PRESENTATION_BAR_HIDE_MS).toBe(2500);
    const started = applyPresentationMessage(null, frame(), 10_000)!;
    expect(isPresenterStale(started, 10_000 + 14_999)).toBe(false);
    expect(isPresenterStale(started, 10_000 + 15_000)).toBe(true);
    const refreshed = applyPresentationMessage(
      started,
      frame({ action: "slide" }),
      24_000
    )!;
    expect(isPresenterStale(refreshed, 38_999)).toBe(false);
    expect(isPresenterStale(refreshed, 39_000)).toBe(true);
    expect(isPresenterStale(null, 99_999)).toBe(false);
  });

  test("resolves presenter names from username or Guest fallback", () => {
    expect(
      getPresenterDisplayName({ userId: "u-a", username: "Alice" })
    ).toBe("Alice");
    expect(
      getPresenterDisplayName({ userId: "u-a", username: null })
    ).toBe(getPresenterFallbackName("u-a"));
    expect(
      getPresenterDisplayName({ userId: "u-a", username: "   " })
    ).toBe(getPresenterFallbackName("u-a"));
    expect(getPresenterFallbackName("u-a")).toMatch(/^Guest [0-9A-F]{4}$/);
  });
});

describe("presentation navigation helpers", () => {
  test("clamps slide indexes safely", () => {
    expect(clampSlideIndex(0, 3)).toBe(0);
    expect(clampSlideIndex(2, 3)).toBe(2);
    expect(clampSlideIndex(9, 3)).toBe(2);
    expect(clampSlideIndex(-4, 3)).toBe(0);
    expect(clampSlideIndex(1.9, 3)).toBe(1);
    expect(clampSlideIndex(Number.NaN, 3)).toBe(0);
    expect(clampSlideIndex(2, 0)).toBe(0);
  });

  test("computes next/previous/first/last target indexes bounded to the deck", () => {
    expect(getPresentationTargetIndex("next", 0, 3)).toBe(1);
    expect(getPresentationTargetIndex("next", 2, 3)).toBe(2);
    expect(getPresentationTargetIndex("previous", 2, 3)).toBe(1);
    expect(getPresentationTargetIndex("previous", 0, 3)).toBe(0);
    expect(getPresentationTargetIndex("first", 2, 3)).toBe(0);
    expect(getPresentationTargetIndex("last", 0, 3)).toBe(2);
    expect(getPresentationTargetIndex("next", 0, 0)).toBeNull();
    expect(getPresentationTargetIndex("last", 5, 2)).toBe(1);
  });

  test("maps presentation keys and ignores modifier combinations", () => {
    expect(resolvePresentationKeyAction({ key: "ArrowRight" })).toBe("next");
    expect(resolvePresentationKeyAction({ key: " ", code: "Space" })).toBe(
      "next"
    );
    expect(resolvePresentationKeyAction({ key: "PageDown" })).toBe("next");
    expect(resolvePresentationKeyAction({ key: "ArrowLeft" })).toBe(
      "previous"
    );
    expect(resolvePresentationKeyAction({ key: "PageUp" })).toBe("previous");
    expect(resolvePresentationKeyAction({ key: "Home" })).toBe("first");
    expect(resolvePresentationKeyAction({ key: "End" })).toBe("last");
    expect(resolvePresentationKeyAction({ key: "Escape" })).toBe("exit");
    expect(
      resolvePresentationKeyAction({ key: "ArrowRight", altKey: true })
    ).toBeNull();
    expect(
      resolvePresentationKeyAction({ key: "ArrowLeft", ctrlKey: true })
    ).toBeNull();
    expect(
      resolvePresentationKeyAction({ key: "ArrowRight", metaKey: true })
    ).toBeNull();
    expect(resolvePresentationKeyAction({ key: "a" })).toBeNull();
  });

  test("detects exactly Alt+P (without other modifiers) as present shortcut", () => {
    expect(isPresentShortcut({ key: "p", code: "KeyP", altKey: true })).toBe(
      true
    );
    expect(isPresentShortcut({ key: "P", code: "KeyP", altKey: true })).toBe(
      true
    );
    expect(isPresentShortcut({ key: "π", code: "KeyP", altKey: true })).toBe(
      true
    );
    expect(isPresentShortcut({ key: "p", code: "KeyP" })).toBe(false);
    expect(isPresentShortcut({ key: "p", code: "KeyP", altKey: true, ctrlKey: true })).toBe(
      false
    );
    expect(isPresentShortcut({ key: "p", code: "KeyP", altKey: true, metaKey: true })).toBe(
      false
    );
    expect(isPresentShortcut({ key: "o", code: "KeyO", altKey: true })).toBe(
      false
    );
  });

  test("compares viewports within tolerance", () => {
    const expected = { scrollX: 100, scrollY: -50, zoom: 1.25 };
    expect(viewportMatches({ ...expected }, expected)).toBe(true);
    expect(
      viewportMatches({ ...expected, scrollX: 100.8, zoom: 1.2505 }, expected)
    ).toBe(true);
    expect(
      viewportMatches({ ...expected, scrollX: 102 }, expected)
    ).toBe(false);
    expect(
      viewportMatches({ ...expected, scrollY: -60 }, expected)
    ).toBe(false);
    expect(viewportMatches({ ...expected, zoom: 1.3 }, expected)).toBe(false);
  });
});

// Compile-time check that ActivePresenter has the documented shape.
const _presenterShape: ActivePresenter = {
  userId: "u",
  username: null,
  slideId: null,
  slideIndex: 0,
  slideCount: 1,
  startedAt: 0,
  lastSeenAt: 0,
};
void _presenterShape;
