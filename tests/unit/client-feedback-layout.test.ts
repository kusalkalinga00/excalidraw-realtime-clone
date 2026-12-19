import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const css = readFileSync(
  new URL(
    "../../src/react-app/components/client-feedback.css",
    import.meta.url
  ),
  "utf8"
);

const ruleBody = (selector: string, source = css): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
};

const narrowBlock = (() => {
  const start = css.indexOf("@media (max-width: 1080px)");
  if (start === -1) {
    return "";
  }
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === "{") {
      depth += 1;
    } else if (css[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        return css.slice(open + 1, index);
      }
    }
  }
  return "";
})();

const compactBlock = (() => {
  const start = css.indexOf("@media (max-width: 480px)");
  if (start === -1) {
    return "";
  }
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === "{") {
      depth += 1;
    } else if (css[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        return css.slice(open + 1, index);
      }
    }
  }
  return "";
})();

const reducedMotionBlock = (() => {
  const start = css.lastIndexOf("@media (prefers-reduced-motion: reduce)");
  if (start === -1) {
    return "";
  }
  const open = css.indexOf("{", start);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === "{") {
      depth += 1;
    } else if (css[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        return css.slice(open + 1, index);
      }
    }
  }
  return "";
})();

describe("client feedback overlay layout", () => {
  test("desktop HUD positions the passive badge beside the access chip", () => {
    const hud = ruleBody(".excal-client-hud");
    expect(hud).toContain("position: fixed");
    expect(hud).toContain("top: 12px");
    expect(hud).toContain("left: 62px");
    expect(hud).toContain("display: flex");
    expect(hud).toContain("pointer-events: none");

    const badge = ruleBody(".excal-client-status");
    expect(badge).not.toContain("position: fixed");
    expect(badge).toContain("pointer-events: none");
  });

  test("narrow viewports keep the HUD in the top strip and lift toasts", () => {
    expect(narrowBlock.length).toBeGreaterThan(0);
    const hud = ruleBody(".excal-client-hud", narrowBlock);
    expect(hud).toContain("top: 2px");
    expect(hud).toContain("left: 8px");
    expect(hud).toContain("gap: 5px");

    const badge = ruleBody(".excal-client-status", narrowBlock);
    expect(badge).toContain("padding: 2px 8px");
    expect(badge).toContain("font-size: 11px");

    const chip = ruleBody(".excal-client-access__chip", narrowBlock);
    expect(chip).toContain("min-height: 20px");
    expect(chip).toContain("padding: 2px 8px");

    const popover = ruleBody(".excal-client-access__popover", narrowBlock);
    expect(popover).toContain("position: fixed");
    expect(popover).toContain("top: 72px");
    expect(popover).toContain("right: auto");
    expect(popover).toContain("left: 8px");
    expect(popover).toContain("width: min(330px, calc(100vw - 56px))");
    expect(popover).toContain("max-height: calc(100dvh - 250px)");

    const notices = ruleBody(".excal-client-notices", narrowBlock);
    expect(notices).toContain("bottom: 64px");
  });

  test("access chip is interactive and viewer uses an amber lock", () => {
    const wrapper = ruleBody(".excal-client-access");
    expect(wrapper).toContain("position: relative");
    expect(wrapper).toContain("pointer-events: auto");
    const chip = ruleBody(".excal-client-access__chip");
    expect(chip).toContain("pointer-events: auto");
    expect(chip).toContain("cursor: pointer");
    expect(chip).toContain("min-height: 24px");
    expect(chip).toContain("touch-action: manipulation");
    const viewer = ruleBody(
      ".excal-client-access--viewer .excal-client-access__icon"
    );
    expect(viewer).toContain("#fbbf24");
    expect(ruleBody(".excal-client-access__chip:focus-visible")).toContain(
      "outline"
    );
  });

  test("access popover and form controls are touch-friendly and scroll-safe", () => {
    const popover = ruleBody(".excal-client-access__popover");
    expect(popover).toContain("top: calc(100% + 36px)");
    expect(popover).toContain("width: 330px");
    expect(popover).toContain("max-width: calc(100vw - 16px)");
    expect(popover).toContain("max-height: calc(100vh - 200px)");
    expect(popover).toContain("overflow-y: auto");
    expect(popover).toContain("pointer-events: auto");
    expect(popover).toContain("z-index: 30");
    const input = ruleBody(".excal-client-access__input");
    expect(input).toContain("font: 400 16px");
    expect(input).toContain("min-height: 40px");
    expect(input).toContain("width: 100%");
    const button = ruleBody(".excal-client-access__button");
    expect(button).toContain("min-height: 36px");
    expect(ruleBody(".excal-client-access__error")).toContain("border-radius");
    expect(reducedMotionBlock).toContain(".excal-client-access__chip");
    expect(reducedMotionBlock).toContain("transition: none");
    expect(reducedMotionBlock).toContain(".excal-client-access__popover");
    expect(reducedMotionBlock).toContain("animation: none");
  });

  test("share chip is interactive, keyboard-visible, and adapts on narrow viewports", () => {
    const wrapper = ruleBody(".excal-client-share");
    expect(wrapper).toContain("position: relative");
    expect(wrapper).toContain("pointer-events: auto");

    const chip = ruleBody(".excal-client-share__chip");
    expect(chip).toContain("min-height: 24px");
    expect(chip).toContain("padding: 4px 10px");
    expect(chip).toContain("pointer-events: auto");
    expect(chip).toContain("cursor: pointer");
    expect(chip).toContain("touch-action: manipulation");
    expect(ruleBody(".excal-client-share__chip:focus-visible")).toContain(
      "outline"
    );

    const popover = ruleBody(".excal-client-share__popover");
    expect(popover).toContain("pointer-events: auto");
    expect(popover).toContain("width: 330px");
    expect(popover).toContain("max-width: calc(100vw - 16px)");
    expect(popover).toContain("z-index: 30");

    const narrowChip = ruleBody(".excal-client-share__chip", narrowBlock);
    expect(narrowChip).toContain("min-height: 20px");
    expect(narrowChip).toContain("padding: 2px 8px");
    expect(narrowChip).toContain("font-size: 11px");

    const narrowPopover = ruleBody(".excal-client-share__popover", narrowBlock);
    expect(narrowPopover).toContain("position: fixed");
    expect(narrowPopover).toContain("top: 72px");
    expect(narrowPopover).toContain("right: auto");
    expect(narrowPopover).toContain("left: 8px");
    expect(narrowPopover).toContain("width: min(330px, calc(100vw - 56px))");
    expect(narrowPopover).toContain("max-height: calc(100dvh - 250px)");

    expect(reducedMotionBlock).toContain(".excal-client-share__chip");
    expect(reducedMotionBlock).toContain("transition: none");
    expect(reducedMotionBlock).toContain(".excal-client-share__popover");
    expect(reducedMotionBlock).toContain("animation: none");
  });

  test("share dialog manager controls scroll safely and fit 375px viewports", () => {
    const popover = ruleBody(".excal-client-share__popover");
    expect(popover).toContain("max-height: calc(100vh - 200px)");
    expect(popover).toContain("overflow-y: auto");
    expect(popover).toContain("overscroll-behavior: contain");

    const options = ruleBody(".excal-client-share__options");
    expect(options).toContain("display: flex");
    expect(options).toContain("flex-direction: column");
    const option = ruleBody(".excal-client-share__option");
    expect(option).toContain("min-height: 36px");
    expect(option).toContain("overflow-wrap: anywhere");
    expect(ruleBody(".excal-client-share__option", narrowBlock)).toContain(
      "min-height: 38px"
    );

    const linkRow = ruleBody(".excal-client-share__link-row");
    expect(linkRow).toContain("min-width: 0");
    expect(ruleBody(".excal-client-share__link-actions")).toContain(
      "flex-wrap: wrap"
    );
    expect(ruleBody(".excal-client-share__status")).toContain(
      "overflow-wrap: anywhere"
    );
    expect(ruleBody(".excal-client-share__confirm")).toContain(
      "flex-direction: column"
    );
    expect(ruleBody(".excal-client-share__error")).toContain(
      "overflow-wrap: anywhere"
    );
    expect(ruleBody(".excal-client-share__button")).toContain("min-height: 36px");
    expect(ruleBody(".excal-client-share__button--danger")).toContain(
      "rgba(248, 113, 113"
    );
  });

  test("private room gate uses a shadcn card, input and touch-friendly controls", () => {
    const source = readFileSync(
      new URL(
        "../../src/react-app/components/PrivateRoomCard.tsx",
        import.meta.url
      ),
      "utf8"
    );
    expect(source).toContain('from "@/components/ui/card"');
    expect(source).toContain('from "@/components/ui/input"');
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain("max-w-[440px]");
    expect(source).toContain("h-11 text-base md:text-sm");
    expect(source).toContain("min-h-dvh items-center justify-center");
    expect(source).toContain('role="alert"');
    expect(source).toContain("This room is private");
    expect(source).toContain("Paste a link that includes #link=… or enter the room passphrase.");
    expect(source).toContain("disabled={busy}");
    expect(source).toContain("Checking…");
    expect(source).toContain("Open room");
    expect(source).not.toContain("excal-private-room");
    expect(source).not.toContain("client-feedback.css");
  });

  test("room name chip truncates, edits inline, and adapts on narrow viewports", () => {
    const wrapper = ruleBody(".excal-client-room-name");
    expect(wrapper).toContain("position: relative");
    expect(wrapper).toContain("pointer-events: none");
    expect(wrapper).toContain("max-width: 180px");

    const chip = ruleBody(".excal-client-room-name__chip");
    expect(chip).toContain("min-height: 24px");
    expect(chip).toContain("padding: 4px 10px");
    expect(chip).toContain("pointer-events: auto");
    expect(chip).toContain("cursor: pointer");
    expect(chip).toContain("touch-action: manipulation");
    expect(chip).toContain("max-width: 100%");
    expect(ruleBody(".excal-client-room-name__chip:focus-visible")).toContain(
      "outline"
    );

    const label = ruleBody(".excal-client-room-name__label");
    expect(label).toContain("overflow: hidden");
    expect(label).toContain("text-overflow: ellipsis");
    expect(label).toContain("white-space: nowrap");

    const readonly = ruleBody(".excal-client-room-name__chip--readonly");
    expect(readonly).toContain("cursor: default");
    expect(readonly).not.toContain("cursor: pointer");
    expect(
      ruleBody(".excal-client-room-name--untitled .excal-client-room-name__chip")
    ).toContain("#94a3b8");

    const form = ruleBody(".excal-client-room-name__form");
    expect(form).toContain("pointer-events: auto");
    expect(form).toContain("max-width: 100%");
    const input = ruleBody(".excal-client-room-name__input");
    expect(input).toContain("font: 500 16px");
    expect(input).toContain("max-width: 42vw");
    expect(input).toContain("flex: 1 1 auto");
    const error = ruleBody(".excal-client-room-name__error");
    expect(error).toContain("position: absolute");
    expect(error).toContain("top: calc(100% + 36px)");
    expect(error).toContain("z-index: 30");
    const narrowError = ruleBody(".excal-client-room-name__error", narrowBlock);
    expect(narrowError).toContain("position: fixed");
    expect(narrowError).toContain("top: 72px");
    expect(narrowError).toContain("left: 8px");

    expect(ruleBody(".excal-client-room-name", narrowBlock)).toContain(
      "max-width: 140px"
    );
    const narrowChip = ruleBody(".excal-client-room-name__chip", narrowBlock);
    expect(narrowChip).toContain("min-height: 20px");
    expect(narrowChip).toContain("padding: 2px 8px");
    expect(narrowChip).toContain("font-size: 11px");
    expect(ruleBody(".excal-client-room-name__form", narrowBlock)).toContain(
      "min-height: 20px"
    );

    expect(reducedMotionBlock).toContain(".excal-client-room-name__chip");
    expect(reducedMotionBlock).toContain("transition: none");
  });

  test("display name chip has an accessible popover and narrow-viewport layout", () => {
    const wrapper = ruleBody(".excal-client-display-name");
    expect(wrapper).toContain("position: relative");
    expect(wrapper).toContain("pointer-events: auto");
    expect(wrapper).toContain("max-width: 180px");

    const chip = ruleBody(".excal-client-display-name__chip");
    expect(chip).toContain("min-height: 24px");
    expect(chip).toContain("padding: 4px 10px");
    expect(chip).toContain("pointer-events: auto");
    expect(chip).toContain("cursor: pointer");
    expect(chip).toContain("touch-action: manipulation");
    expect(chip).toContain("max-width: 100%");
    expect(
      ruleBody(".excal-client-display-name__chip:focus-visible")
    ).toContain("outline");

    const label = ruleBody(".excal-client-display-name__chip-label");
    expect(label).toContain("overflow: hidden");
    expect(label).toContain("text-overflow: ellipsis");
    expect(label).toContain("white-space: nowrap");

    const popover = ruleBody(".excal-client-display-name__popover");
    expect(popover).toContain("top: calc(100% + 36px)");
    expect(popover).toContain("width: 300px");
    expect(popover).toContain("max-width: calc(100vw - 16px)");
    expect(popover).toContain("max-height: calc(100vh - 200px)");
    expect(popover).toContain("overflow-y: auto");
    expect(popover).toContain("pointer-events: auto");
    expect(popover).toContain("z-index: 30");

    const input = ruleBody(".excal-client-display-name__input");
    expect(input).toContain("font: 400 16px");
    expect(input).toContain("min-height: 40px");
    expect(input).toContain("width: 100%");
    expect(ruleBody(".excal-client-display-name__button")).toContain(
      "min-height: 36px"
    );
    expect(ruleBody(".excal-client-display-name__error")).toContain(
      "border-radius"
    );

    expect(ruleBody(".excal-client-display-name", narrowBlock)).toContain(
      "max-width: 120px"
    );
    const narrowChip = ruleBody(
      ".excal-client-display-name__chip",
      narrowBlock
    );
    expect(narrowChip).toContain("min-height: 20px");
    expect(narrowChip).toContain("padding: 2px 8px");
    expect(narrowChip).toContain("font-size: 11px");

    const narrowPopover = ruleBody(
      ".excal-client-display-name__popover",
      narrowBlock
    );
    expect(narrowPopover).toContain("position: fixed");
    expect(narrowPopover).toContain("top: 72px");
    expect(narrowPopover).toContain("right: auto");
    expect(narrowPopover).toContain("left: 8px");
    expect(narrowPopover).toContain("width: min(300px, calc(100vw - 56px))");
    expect(narrowPopover).toContain("max-height: calc(100dvh - 250px)");

    expect(reducedMotionBlock).toContain(".excal-client-display-name__chip");
    expect(reducedMotionBlock).toContain("transition: none");
    expect(reducedMotionBlock).toContain(
      ".excal-client-display-name__popover"
    );
    expect(reducedMotionBlock).toContain("animation: none");
  });

  test("account controls live inside the display-name popover (no 7th HUD chip)", () => {
    const account = ruleBody(".excal-client-display-name__account");
    expect(account).toContain("display: flex");
    expect(account).toContain("border-top");

    const text = ruleBody(".excal-client-display-name__account-text");
    expect(text).toContain("overflow-wrap: anywhere");
    expect(text).toContain("font-size: 12px");

    const actions = ruleBody(".excal-client-display-name__account-actions");
    expect(actions).toContain("flex-wrap: wrap");

    const link = ruleBody(".excal-client-display-name__account-link");
    expect(link).toContain("min-height: 36px");
    expect(link).toContain("touch-action: manipulation");
    expect(ruleBody(".excal-client-display-name__account-link:focus-visible")).toContain(
      "outline"
    );

    const displayNameSource = readFileSync(
      new URL(
        "../../src/react-app/components/DisplayNameControl.tsx",
        import.meta.url
      ),
      "utf8"
    );
    expect(displayNameSource).toContain("useAccount()");
    expect(displayNameSource).toContain("excal-client-display-name__account-link");
    expect(displayNameSource).toContain("Sign out");
    expect(displayNameSource).toContain("Dashboard");

    // The HUD strip keeps the six existing chips; account UI is not a new
    // top-level chip rendered by ExcalidrawComponent next to the others.
    const canvasSource = readFileSync(
      new URL(
        "../../src/react-app/components/ExcalidrawComponent.tsx",
        import.meta.url
      ),
      "utf8"
    );
    const hudStart = canvasSource.indexOf('<div className="excal-client-hud">');
    const hudEnd = canvasSource.indexOf("<RoomLoading", hudStart);
    const hudMarkup = canvasSource.slice(hudStart, hudEnd);
    expect(hudMarkup).not.toContain("AccountMenu");
    expect(hudMarkup).not.toContain("account-menu");
    expect(hudMarkup).toContain("signInNext={buildRoomPath(drawId)}");
  });

  test("compact phone HUD fits within 375px by hiding the status label visually", () => {
    const narrowHud = ruleBody(".excal-client-hud", narrowBlock);
    expect(narrowHud).toContain("max-width: calc(100vw - 16px)");
    expect(ruleBody(".excal-client-status", narrowBlock)).toContain(
      "flex: 0 0 auto"
    );
    expect(ruleBody(".excal-client-room-name", narrowBlock)).toContain(
      "flex: 0 1 auto"
    );
    expect(ruleBody(".excal-client-display-name", narrowBlock)).toContain(
      "flex: 0 1 auto"
    );

    expect(compactBlock.length).toBeGreaterThan(0);
    expect(ruleBody(".excal-client-hud", compactBlock)).toContain("gap: 4px");
    expect(ruleBody(".excal-client-status", compactBlock)).toContain(
      "padding: 6px"
    );
    expect(compactBlock).toContain(".excal-client-room-name__chip");
    expect(compactBlock).toContain(".excal-client-display-name__chip");
    expect(compactBlock).toContain("padding: 2px 6px");
    const hiddenLabel = ruleBody(".excal-client-status__label", compactBlock);
    expect(hiddenLabel).toContain("position: absolute");
    expect(hiddenLabel).toContain("overflow: hidden");
    expect(hiddenLabel).toContain("clip: rect(0, 0, 0, 0)");
  });

  test("history chip and version history panel are accessible, scroll-safe, and fit small viewports", () => {
    const wrapper = ruleBody(".excal-client-history");
    expect(wrapper).toContain("position: relative");
    expect(wrapper).toContain("pointer-events: auto");

    const chip = ruleBody(".excal-client-history__chip");
    expect(chip).toContain("min-height: 24px");
    expect(chip).toContain("padding: 4px 10px");
    expect(chip).toContain("pointer-events: auto");
    expect(chip).toContain("cursor: pointer");
    expect(chip).toContain("touch-action: manipulation");
    expect(ruleBody(".excal-client-history__chip:focus-visible")).toContain(
      "outline"
    );

    const panel = ruleBody(".excal-client-history__panel");
    expect(panel).toContain("position: fixed");
    expect(panel).toContain("top: 0");
    expect(panel).toContain("right: 0");
    expect(panel).toContain("bottom: 0");
    expect(panel).toContain("width: min(390px, 100vw)");
    expect(panel).toContain("pointer-events: auto");
    expect(panel).toContain("z-index: 35");

    const body = ruleBody(".excal-client-history__body");
    expect(body).toContain("overflow-y: auto");
    expect(body).toContain("overscroll-behavior: contain");
    expect(ruleBody(".excal-client-history__input")).toContain("font: 400 16px");
    expect(ruleBody(".excal-client-history__input")).toContain(
      "min-height: 40px"
    );
    expect(ruleBody(".excal-client-history__button")).toContain(
      "min-height: 36px"
    );
    expect(ruleBody(".excal-client-history__error")).toContain(
      "overflow-wrap: anywhere"
    );
    expect(ruleBody(".excal-client-history__confirm")).toContain(
      "flex-direction: column"
    );
    expect(ruleBody(".excal-client-history__action-row")).toContain(
      "flex-wrap: wrap"
    );
    expect(ruleBody(".excal-client-history__item--pinned")).toContain(
      "rgba(59, 130, 246"
    );
    expect(ruleBody(".excal-client-history__preview-canvas")).toContain(
      "#ffffff"
    );
    expect(
      ruleBody(
        '.excal-client-history__preview-box[data-theme="dark"] .excal-client-history__preview-canvas'
      )
    ).toContain("#121212");

    const narrowChip = ruleBody(".excal-client-history__chip", narrowBlock);
    expect(narrowChip).toContain("min-height: 20px");
    expect(narrowChip).toContain("padding: 2px 8px");
    expect(narrowChip).toContain("font-size: 11px");
    expect(ruleBody(".excal-client-history", narrowBlock)).toContain(
      "flex: 0 0 auto"
    );
    expect(ruleBody(".excal-client-history__icon", narrowBlock)).toContain(
      "width: 11px"
    );

    const compactPanel = ruleBody(".excal-client-history__panel", compactBlock);
    expect(compactPanel).toContain("left: 0");
    expect(compactPanel).toContain("width: auto");
    expect(compactPanel).toContain("max-width: 100vw");
    expect(compactPanel).toContain("border-left: 0");
    expect(ruleBody(".excal-client-history__chip", compactBlock)).toContain(
      "padding: 2px 6px"
    );
    expect(compactBlock).toContain(".excal-client-share__chip,");
    expect(compactBlock).toContain(".excal-client-history__chip");

    expect(reducedMotionBlock).toContain(".excal-client-history__chip");
    expect(reducedMotionBlock).toContain("transition: none");
    expect(reducedMotionBlock).toContain(".excal-client-history__panel");
    expect(reducedMotionBlock).toContain("animation: none");
    expect(reducedMotionBlock).toContain(".excal-client-history__item");
  });

  test("loading indicator is non-blocking, centered, and respects reduced motion", () => {
    const source = readFileSync(
      new URL("../../src/react-app/components/RoomLoading.tsx", import.meta.url),
      "utf8"
    );
    expect(source).toContain('role="status"');
    expect(source).toContain('aria-live="polite"');
    expect(source).toContain(
      "pointer-events-none fixed inset-0 z-10 flex items-center justify-center"
    );
    expect(source).not.toContain("pointer-events-auto");
    expect(source).toContain("animate-in fade-in-0");
    expect(source).toContain("animate-out fade-out-0 fill-mode-forwards");
    expect(source).toContain("duration-[180ms]");
    expect(source).toContain("animate-spin");
    expect(source).toContain("motion-reduce:animate-none");
    expect(source).toContain(
      'window.matchMedia("(prefers-reduced-motion: reduce)")'
    );
    expect(source).toContain("Loading room…");
    expect(source).not.toContain("excal-client-loading");
    expect(source).not.toContain("client-feedback.css");
  });

  test("route message pages center a shadcn card with touch-friendly actions", () => {
    const message = readFileSync(
      new URL("../../src/react-app/components/RouteMessage.tsx", import.meta.url),
      "utf8"
    );
    expect(message).toContain('from "@/components/ui/card"');
    expect(message).toContain("flex min-h-dvh items-center justify-center");
    expect(message).toContain("max-w-[440px]");
    expect(message).not.toContain("excal-route-card");

    const root = readFileSync(
      new URL("../../src/react-app/routes/__root.tsx", import.meta.url),
      "utf8"
    );
    expect(root).toContain('title="Page not found"');
    expect(root).toContain('title="Something went wrong"');
    expect(root).toContain('role="alert"');
    expect(root).toContain("window.location.reload()");
    expect(root).toContain("<Button");

    const roomRoute = readFileSync(
      new URL(
        "../../src/react-app/routes/excalidraw/$drawId.tsx",
        import.meta.url
      ),
      "utf8"
    );
    expect(roomRoute).toContain('title="Invalid room link"');
    expect(roomRoute).toContain("ROOM_ID_MAX_LENGTH");
    expect(roomRoute).toContain("<Button");
  });

  test("hides the orphan Generate heading in the extra-tools menu", () => {
    const rule = ruleBody(
      '.App-toolbar__extra-tools-dropdown div[style*="font-weight: 600"]'
    );
    expect(rule).toContain("display: none");
  });

  test("notice cards stay interactive while the container ignores pointer events", () => {
    expect(ruleBody(".excal-client-notices")).toContain("pointer-events: none");
    expect(ruleBody(".excal-client-notice")).toContain("pointer-events: auto");
  });

  test("comments chip matches HUD chips, fits 375px, and has an active state", () => {
    const wrapper = ruleBody(".excal-client-comments");
    expect(wrapper).toContain("position: relative");
    expect(wrapper).toContain("pointer-events: auto");

    const chip = ruleBody(".excal-client-comments__chip");
    expect(chip).toContain("min-height: 24px");
    expect(chip).toContain("padding: 4px 10px");
    expect(chip).toContain("pointer-events: auto");
    expect(chip).toContain("cursor: pointer");
    expect(chip).toContain("touch-action: manipulation");
    expect(ruleBody(".excal-client-comments__chip:focus-visible")).toContain(
      "outline"
    );
    expect(ruleBody(".excal-client-comments__chip--active")).toContain(
      "rgba(251, 191, 36"
    );
    expect(ruleBody(".excal-client-comments__count")).toContain(
      "border-radius: 999px"
    );
    expect(ruleBody(".excal-client-comments__sr-only")).toContain(
      "clip: rect(0, 0, 0, 0)"
    );

    const narrowChip = ruleBody(".excal-client-comments__chip", narrowBlock);
    expect(narrowChip).toContain("min-height: 20px");
    expect(narrowChip).toContain("padding: 2px 8px");
    expect(narrowChip).toContain("font-size: 11px");
    expect(ruleBody(".excal-client-comments", narrowBlock)).toContain(
      "flex: 0 0 auto"
    );
    expect(ruleBody(".excal-client-comments__icon", narrowBlock)).toContain(
      "width: 11px"
    );
    expect(ruleBody(".excal-client-comments__count", narrowBlock)).toContain(
      "min-width: 14px"
    );

    const compactChip = ruleBody(".excal-client-comments__chip", compactBlock);
    expect(compactChip).toContain("padding: 2px 6px");
    expect(compactChip).toContain("gap: 3px");
    expect(compactBlock).toContain(".excal-client-share__chip-label");
    expect(compactBlock).toContain(".excal-client-history__chip-label");
    expect(compactBlock).toContain(".excal-client-comments__label");
    expect(compactBlock).toContain("display: none");
    expect(ruleBody(".excal-client-room-name", compactBlock)).toContain(
      "max-width: 84px"
    );
    expect(ruleBody(".excal-client-display-name", compactBlock)).toContain(
      "max-width: 84px"
    );
  });

  test("slides chip matches HUD chips, fits 375px, and the panel is accessible and scroll-safe", () => {
    const wrapper = ruleBody(".excal-client-slides");
    expect(wrapper).toContain("position: relative");
    expect(wrapper).toContain("pointer-events: auto");

    const chip = ruleBody(".excal-client-slides__chip");
    expect(chip).toContain("min-height: 24px");
    expect(chip).toContain("padding: 4px 10px");
    expect(chip).toContain("pointer-events: auto");
    expect(chip).toContain("cursor: pointer");
    expect(chip).toContain("touch-action: manipulation");
    expect(ruleBody(".excal-client-slides__chip:focus-visible")).toContain(
      "outline"
    );
    expect(ruleBody(".excal-client-slides__chip--active")).toContain(
      "rgba(251, 191, 36"
    );
    expect(ruleBody(".excal-client-slides__count")).toContain(
      "border-radius: 999px"
    );
    expect(ruleBody(".excal-client-slides__sr-only")).toContain(
      "clip: rect(0, 0, 0, 0)"
    );

    const narrowChip = ruleBody(".excal-client-slides__chip", narrowBlock);
    expect(narrowChip).toContain("min-height: 20px");
    expect(narrowChip).toContain("padding: 2px 8px");
    expect(narrowChip).toContain("font-size: 11px");
    expect(ruleBody(".excal-client-slides", narrowBlock)).toContain(
      "flex: 0 0 auto"
    );
    expect(ruleBody(".excal-client-slides__icon", narrowBlock)).toContain(
      "width: 11px"
    );
    expect(ruleBody(".excal-client-slides__count", narrowBlock)).toContain(
      "min-width: 14px"
    );

    const compactChip = ruleBody(".excal-client-slides__chip", compactBlock);
    expect(compactChip).toContain("padding: 2px 6px");
    expect(compactChip).toContain("gap: 3px");
    expect(compactBlock).toContain(".excal-client-slides__chip-label");
    expect(ruleBody(".excal-client-slides__count", compactBlock)).toContain(
      "min-width: 13px"
    );

    const panel = ruleBody(".excal-client-slides__panel");
    expect(panel).toContain("position: fixed");
    expect(panel).toContain("top: 0");
    expect(panel).toContain("right: 0");
    expect(panel).toContain("bottom: 0");
    expect(panel).toContain("width: min(390px, 100vw)");
    expect(panel).toContain("pointer-events: auto");
    expect(panel).toContain("z-index: 35");
    expect(ruleBody(".excal-client-slides__body")).toContain("overflow-y: auto");
    expect(ruleBody(".excal-client-slides__body")).toContain(
      "overscroll-behavior: contain"
    );
    expect(ruleBody(".excal-client-slides__input")).toContain("font: 400 16px");
    expect(ruleBody(".excal-client-slides__input")).toContain(
      "min-height: 40px"
    );
    expect(ruleBody(".excal-client-slides__button")).toContain(
      "min-height: 36px"
    );
    expect(ruleBody(".excal-client-slides__button--danger")).toContain(
      "rgba(248, 113, 113"
    );
    expect(ruleBody(".excal-client-slides__error")).toContain(
      "overflow-wrap: anywhere"
    );
    expect(ruleBody(".excal-client-slides__confirm")).toContain(
      "flex-direction: column"
    );
    expect(ruleBody(".excal-client-slides__actions")).toContain("flex-wrap: wrap");
    expect(ruleBody(".excal-client-slides__thumb")).toContain("aspect-ratio");

    const compactPanel = ruleBody(".excal-client-slides__panel", compactBlock);
    expect(compactPanel).toContain("left: 0");
    expect(compactPanel).toContain("width: auto");
    expect(compactPanel).toContain("max-width: 100vw");
    expect(compactPanel).toContain("border-left: 0");
    expect(ruleBody(".excal-client-slides__select", compactBlock)).toContain(
      "width: 96px"
    );

    expect(reducedMotionBlock).toContain(".excal-client-slides__chip");
    expect(reducedMotionBlock).toContain(".excal-client-slides__panel");
    expect(reducedMotionBlock).toContain("animation: none");
    expect(reducedMotionBlock).toContain("transition: none");
  });

  test("presenter control bar and follow banner are layered and touch-friendly", () => {
    const bar = ruleBody(".excal-client-presentation__bar");
    expect(bar).toContain("position: fixed");
    expect(bar).toContain("bottom: 20px");
    expect(bar).toContain("z-index: 50");
    expect(bar).toContain("pointer-events: auto");
    expect(bar).toContain("border-radius: 999px");
    expect(ruleBody(".excal-client-presentation__bar--hidden")).toContain(
      "visibility: hidden"
    );
    expect(ruleBody(".excal-client-presentation__bar--hidden")).toContain(
      "pointer-events: none"
    );
    const control = ruleBody(".excal-client-presentation__control");
    expect(control).toContain("min-height: 34px");
    expect(control).toContain("touch-action: manipulation");
    expect(
      ruleBody(
        '.excal-client-presentation__control[aria-pressed="true"]'
      )
    ).toContain("rgba(251, 191, 36");
    expect(ruleBody(".excal-client-presentation__counter")).toContain(
      "font-variant-numeric: tabular-nums"
    );

    const banner = ruleBody(".excal-client-presentation__banner");
    expect(banner).toContain("position: fixed");
    expect(banner).toContain("flex-wrap: wrap");
    expect(banner).toContain("pointer-events: auto");
    expect(banner).toContain("z-index: 24");
    expect(ruleBody(".excal-client-presentation__banner-button")).toContain(
      "min-height: 30px"
    );
    expect(
      ruleBody(".excal-client-presentation__banner-button:focus-visible")
    ).toContain("outline");
    expect(reducedMotionBlock).toContain(".excal-client-presentation__bar");
  });

  test("comment pins, draft capture, panel, and popovers stay layered and scroll-safe", () => {
    const pins = ruleBody(".excal-client-comments__pins");
    expect(pins).toContain("position: fixed");
    expect(pins).toContain("inset: 0");
    expect(pins).toContain("z-index: 21");
    expect(pins).toContain("pointer-events: none");
    expect(pins).toContain("overflow: hidden");
    const pin = ruleBody(".excal-client-comments__pin");
    expect(pin).toContain("position: absolute");
    expect(pin).toContain("pointer-events: auto");
    expect(pin).toContain("cursor: pointer");
    expect(pin).toContain("transform: translate(-50%");
    expect(ruleBody(".excal-client-comments__pin-face")).toContain(
      "border-radius: 15px"
    );
    expect(ruleBody(".excal-client-comments__draft-pin")).toContain(
      "pointer-events: none"
    );
    expect(ruleBody(".excal-client-comments__draft-dot")).toContain(
      "animation: excal-client-comments-pulse"
    );

    const capture = ruleBody(".excal-client-comments__capture");
    expect(capture).toContain("position: fixed");
    expect(capture).toContain("inset: 0");
    expect(capture).toContain("z-index: 19");
    expect(capture).toContain("cursor: crosshair");
    expect(ruleBody(".excal-client-comments__mode-hint")).toContain(
      "pointer-events: none"
    );

    const panel = ruleBody(".excal-client-comments__panel");
    expect(panel).toContain("position: fixed");
    expect(panel).toContain("top: 0");
    expect(panel).toContain("right: 0");
    expect(panel).toContain("bottom: 0");
    expect(panel).toContain("z-index: 35");
    expect(panel).toContain("width: min(390px, 100vw)");
    expect(panel).toContain("pointer-events: auto");
    expect(ruleBody(".excal-client-comments__body")).toContain(
      "overflow-y: auto"
    );
    expect(ruleBody(".excal-client-comments__body")).toContain(
      "overscroll-behavior: contain"
    );
    expect(ruleBody(".excal-client-comments__tab")).toContain("min-height: 40px");
    expect(ruleBody(".excal-client-comments__tab--active")).toContain(
      "border-bottom-color: #fbbf24"
    );
    expect(ruleBody(".excal-client-comments__item")).toContain("min-width: 0");
    expect(ruleBody(".excal-client-comments__item")).toContain(
      "text-align: left"
    );
    expect(ruleBody(".excal-client-comments__item-excerpt")).toContain(
      "overflow-wrap: anywhere"
    );
    expect(ruleBody(".excal-client-comments__button")).toContain(
      "min-height: 34px"
    );
    expect(ruleBody(".excal-client-comments__button--danger")).toContain(
      "rgba(248, 113, 113"
    );

    const popover = ruleBody(".excal-client-comments__popover");
    expect(popover).toContain("position: fixed");
    expect(popover).toContain("left: var(--comment-popover-left");
    expect(popover).toContain("top: var(--comment-popover-top");
    expect(popover).toContain("z-index: 40");
    expect(popover).toContain("width: min(340px, calc(100vw - 24px))");
    expect(popover).toContain("max-height: min(560px, calc(100dvh - 24px))");
    expect(popover).toContain("overflow-y: auto");
    expect(popover).toContain("pointer-events: auto");
    expect(ruleBody(".excal-client-comments__comment-body")).toContain(
      "white-space: pre-wrap"
    );
    expect(ruleBody(".excal-client-comments__comment-body")).toContain(
      "overflow-wrap: anywhere"
    );
    expect(ruleBody(".excal-client-comments__textarea")).toContain(
      "font: 400 16px"
    );
    expect(ruleBody(".excal-client-comments__textarea")).toContain(
      "min-height: 64px"
    );
    expect(ruleBody(".excal-client-comments__error")).toContain(
      "overflow-wrap: anywhere"
    );
    expect(ruleBody(".excal-client-comments__confirm")).toContain(
      "flex-direction: column"
    );
    expect(ruleBody(".excal-client-comments__actions")).toContain(
      "flex-wrap: wrap"
    );
    expect(ruleBody(".excal-client-comments__thread-actions")).toContain(
      "flex-wrap: wrap"
    );

    const compactPanel = ruleBody(".excal-client-comments__panel", compactBlock);
    expect(compactPanel).toContain("top: auto");
    expect(compactPanel).toContain("left: 0");
    expect(compactPanel).toContain("width: auto");
    expect(compactPanel).toContain("height: min(52dvh, 420px)");
    expect(compactPanel).toContain("border-radius: 14px 14px 0 0");
    expect(compactPanel).toContain("animation: excal-client-comments-sheet-in");
    const compactPopover = ruleBody(
      ".excal-client-comments__popover",
      compactBlock
    );
    expect(compactPopover).toContain("left: 8px");
    expect(compactPopover).toContain("right: 8px");
    expect(compactPopover).toContain("bottom: 8px");
    expect(compactPopover).toContain("max-height: min(72dvh, 620px)");

    expect(reducedMotionBlock).toContain(".excal-client-comments__chip");
    expect(reducedMotionBlock).toContain(".excal-client-comments__panel");
    expect(reducedMotionBlock).toContain(".excal-client-comments__draft-dot");
    expect(reducedMotionBlock).toContain("animation: none");
    expect(reducedMotionBlock).toContain("transition: none");
  });

  test("comments UI wires live frames, toasts, and accessible popover controls", () => {
    const panelSource = readFileSync(
      new URL(
        "../../src/react-app/components/CommentsPanel.tsx",
        import.meta.url
      ),
      "utf8"
    );
    expect(panelSource).toContain("createPortal");
    expect(panelSource).toContain("fetchComments");
    expect(panelSource).toContain("createCommentThread");
    expect(panelSource).toContain("createCommentNotice");
    expect(panelSource).toContain("hitTestElementAt");
    expect(panelSource).toContain("buildCommentAnchor");
    expect(panelSource).toContain("applyCommentsMessage");
    expect(panelSource).toContain("scrollX: scroll.scrollX");
    expect(panelSource).toContain("scrollY: scroll.scrollY");
    expect(panelSource).toContain('role="tablist"');
    expect(panelSource).toContain("onKeyDownCapture={handlePanelKeyDownCapture}");

    const popoverSource = readFileSync(
      new URL(
        "../../src/react-app/components/CommentThreadPopover.tsx",
        import.meta.url
      ),
      "utf8"
    );
    expect(popoverSource).toContain("createCommentReply");
    expect(popoverSource).toContain("updateComment");
    expect(popoverSource).toContain("deleteCommentThread");
    expect(popoverSource).toContain("updateCommentThread");
    expect(popoverSource).toContain("resolvedBy: authorName");
    expect(popoverSource).toContain("metaKey");
    expect(popoverSource).toContain('role="alert"');
    expect(popoverSource).toContain("canEditComment");
    expect(popoverSource).toContain("canDeleteComment");
    expect(popoverSource).toContain("canResolveThread");
    expect(popoverSource).toContain("onKeyDownCapture={handleKeyDownCapture}");
    expect(popoverSource).toContain("trapTabKey");

    const pinsSource = readFileSync(
      new URL(
        "../../src/react-app/components/CommentPinsLayer.tsx",
        import.meta.url
      ),
      "utf8"
    );
    expect(pinsSource).toContain("data-comment-pin");
    expect(pinsSource).toContain("aria-label={pin.label}");
    expect(pinsSource).toContain("data-comment-draft-pin");

    const canvasSource = readFileSync(
      new URL(
        "../../src/react-app/components/ExcalidrawComponent.tsx",
        import.meta.url
      ),
      "utf8"
    );
    expect(canvasSource).toContain("<CommentsPanel");
    expect(canvasSource).toContain("setCommentsEvents((current) => [");
    expect(canvasSource).toContain("setCommentsSyncKey((key) => key + 1)");
    expect(canvasSource).toContain("commentsEvents={commentsEvents}");
  });

  test("slides panel and presenter/follow UI wire the required helpers and shortcuts", () => {
    const slidesSource = readFileSync(
      new URL(
        "../../src/react-app/components/SlidesPanel.tsx",
        import.meta.url
      ),
      "utf8"
    );
    expect(slidesSource).toContain("getOrderedSlides");
    expect(slidesSource).toContain("reorderSlides");
    expect(slidesSource).toContain("createSlideFrameRect");
    expect(slidesSource).toContain("exportToSvg");
    expect(slidesSource).toContain("exportingFrame:");
    expect(slidesSource).toContain("IntersectionObserver");
    expect(slidesSource).toContain("scrollToContent");
    expect(slidesSource).toContain("viewportZoomFactor: 0.9");
    expect(slidesSource).toContain("fitToViewport: true");
    expect(slidesSource).toContain("animate: true");
    expect(slidesSource).toContain("newElementWith");
    expect(slidesSource).toContain("CaptureUpdateAction.IMMEDIATELY");
    expect(slidesSource).toContain("Add a frame to start a presentation");
    expect(slidesSource).toContain('data-slides-panel="true"');
    expect(slidesSource).toContain("Delete slide");
    expect(slidesSource).toContain("onDragStart");
    expect(slidesSource).toContain("onDrop");

    const controlsSource = readFileSync(
      new URL(
        "../../src/react-app/components/PresentationControls.tsx",
        import.meta.url
      ),
      "utf8"
    );
    expect(controlsSource).toContain('data-presentation-bar="true"');
    expect(controlsSource).toContain("aria-pressed={laserActive}");
    expect(controlsSource).toContain("data-presenter-banner");
    expect(controlsSource).toContain("Stop following");
    expect(controlsSource).toContain("is presenting —");
    expect(controlsSource).toContain("Follow");

    const canvasSource = readFileSync(
      new URL(
        "../../src/react-app/components/ExcalidrawComponent.tsx",
        import.meta.url
      ),
      "utf8"
    );
    expect(canvasSource).toContain("<SlidesPanel");
    expect(canvasSource).toContain("onStartPresenting={startPresenting}");
    expect(canvasSource).toContain("zenModeEnabled={presenting}");
    expect(canvasSource).toContain("viewModeEnabled={presenting ? true : !canEdit}");
    expect(canvasSource).toContain("PRESENTATION_HEARTBEAT_MS");
    expect(canvasSource).toContain("isPresenterStale");
    expect(canvasSource).toContain("isPresentShortcut");
    expect(canvasSource).toContain("resolvePresentationKeyAction");
    expect(canvasSource).toContain("requestFullscreen");
    expect(canvasSource).toContain("exitFullscreen");
    expect(canvasSource).toContain("<PresentationControlBar");
    expect(canvasSource).toContain("<PresenterBanner");
    expect(canvasSource).toContain("!presenting ? (");
  });
});
