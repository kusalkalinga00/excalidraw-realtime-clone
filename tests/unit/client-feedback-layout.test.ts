import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const css = readFileSync(
  new URL(
    "../../src/react-app/components/client-feedback.css",
    import.meta.url
  ),
  "utf8"
);

const readComponent = (name: string): string =>
  readFileSync(
    new URL(`../../src/react-app/components/${name}`, import.meta.url),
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
    const canvasSource = readComponent("ExcalidrawComponent.tsx");
    expect(canvasSource).toContain(
      "excal-client-hud pointer-events-none fixed top-3 left-[62px] z-[25] flex items-center gap-2"
    );

    const badgeSource = readComponent("ConnectionBadge.tsx");
    expect(badgeSource).toContain('from "@/components/ui/badge"');
    expect(badgeSource).toContain("pointer-events-none");
    expect(badgeSource).toContain('role="status"');
    expect(badgeSource).toContain('aria-live="polite"');
    expect(badgeSource).toContain("motion-reduce:animate-none");
    expect(badgeSource).not.toContain("client-feedback.css");
  });

  test("narrow viewports keep the HUD in the top strip and lift toasts", () => {
    const canvasSource = readComponent("ExcalidrawComponent.tsx");
    expect(canvasSource).toContain("max-[1080px]:top-0.5");
    expect(canvasSource).toContain("max-[1080px]:left-2");
    expect(canvasSource).toContain("max-[1080px]:gap-[5px]");
    expect(canvasSource).toContain(
      "max-[1080px]:max-w-[calc(100vw-16px)]"
    );
    expect(canvasSource).toContain("max-[480px]:gap-1");

    const badgeSource = readComponent("ConnectionBadge.tsx");
    expect(badgeSource).toContain("max-[1080px]:px-2");
    expect(badgeSource).toContain("max-[1080px]:text-[11px]");

    const accessSource = readComponent("AccessControl.tsx");
    expect(accessSource).toContain("max-[1080px]:h-5");
    expect(accessSource).toContain("max-[1080px]:gap-1");
    expect(accessSource).toContain("max-[1080px]:px-2");
    expect(accessSource).toContain("max-[1080px]:text-[11px]");
    expect(accessSource).toContain("max-[480px]:px-1.5");

    const noticeSource = readComponent("NoticeToasts.tsx");
    expect(noticeSource).toContain("max-w-[calc(100vw-2rem)]");
  });

  test("access chip is interactive and viewer uses an amber lock", () => {
    const source = readComponent("AccessControl.tsx");
    expect(source).not.toContain("client-feedback.css");
    expect(source).toContain('from "@/components/ui/dialog"');
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain('from "@/components/ui/tooltip"');
    expect(source).toContain("pointer-events-auto h-6");
    expect(source).toContain("touch-manipulation");
    expect(source).toContain("motion-reduce:transition-none");
    expect(source).toContain('variant="outline"');
    expect(source).toContain('size="sm"');
    expect(source).toContain("data-access-state={mode}");
    expect(source).toContain('aria-label={chipLabel}');
    expect(source).toContain("TooltipContent");
    expect(source).toContain("text-amber-600 dark:text-amber-300");
    expect(source).toContain("border-amber-500/40 bg-amber-500/10");
    expect(source).toContain("LockOpen");
  });

  test("access popover and form controls are touch-friendly and scroll-safe", () => {
    const source = readComponent("AccessControl.tsx");
    expect(source).toContain("DialogContent");
    expect(source).toContain("max-h-[calc(100dvh-2rem)]");
    expect(source).toContain("overflow-y-auto overscroll-contain");
    expect(source).toContain("sm:max-w-[380px]");
    expect(source).toContain("h-10 pr-16 text-base md:text-base");
    expect(source).toContain("h-10 sm:h-9");
    expect(source).toContain("<Alert");
    expect(source).toContain("ERROR_ALERT_CLASS");
    expect(source).toContain('role="dialog"');
    expect(source).toContain("Escape");
    expect(source).toContain("stopImmediatePropagation");
    expect(source).toContain("onOpenAutoFocus");
    expect(source).toContain("requestAnimationFrame");
    expect(source).toContain("Show passphrase");
    expect(source).toContain("Hide passphrase");
    expect(source).toContain("aria-pressed={showPassphrase}");
  });

  test("share chip is interactive, keyboard-visible, and adapts on narrow viewports", () => {
    const source = readComponent("ShareDialog.tsx");
    expect(source).not.toContain("client-feedback.css");

    expect(source).toContain('from "@/components/ui/dialog"');
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain('from "@/components/ui/tooltip"');
    expect(source).toContain("pointer-events-auto h-6");
    expect(source).toContain("touch-manipulation");
    expect(source).toContain("motion-reduce:transition-none");
    expect(source).toContain("max-[1080px]:h-5");
    expect(source).toContain("max-[1080px]:gap-1");
    expect(source).toContain("max-[1080px]:px-2");
    expect(source).toContain("max-[1080px]:text-[11px]");
    expect(source).toContain("max-[480px]:px-1.5");
    expect(source).toContain("max-[480px]:hidden");
    expect(source).toContain('aria-label={chipLabel}');
    expect(source).toContain('variant="outline"');
    expect(source).toContain('size="sm"');
    expect(source).toContain("TooltipContent");
    expect(source).toContain("Escape");
    expect(source).toContain("stopImmediatePropagation");
  });

  test("share dialog manager controls scroll safely and fit 375px viewports", () => {
    const source = readComponent("ShareDialog.tsx");
    expect(source).toContain("max-h-[calc(100dvh-2rem)]");
    expect(source).toContain("overflow-y-auto overscroll-contain");
    expect(source).toContain("sm:max-w-[400px]");
    expect(source).toContain("DialogContent");
    expect(source).toContain("DialogTitle");
    expect(source).toContain("DialogDescription");
    expect(source).toContain("RadioGroup");
    expect(source).toContain("RadioGroupItem");
    expect(source).toContain("Who can open this room");
    expect(source).toContain("min-h-9");
    expect(source).toContain("wrap-anywhere");
    expect(source).toContain("min-w-0 rounded-lg border bg-muted/30 p-3");
    expect(source).toContain("flex flex-wrap gap-1.5");
    expect(source).toContain("flex flex-col gap-2.5");
    expect(source).toContain("flex flex-col gap-2 rounded-lg border border-destructive/30");
    expect(source).toContain("ERROR_ALERT_CLASS");
    expect(source).toContain("<Alert");
    expect(source).toContain("h-10 sm:h-9");
    expect(source).toContain('variant="destructive"');
    expect(source).toContain("DESTRUCTIVE_OUTLINE_CLASS");
    expect(source).toContain("data-link-kind={kind}");
    expect(source).toContain("aria-busy={isBusy ? \"true\" : undefined}");
    expect(source).toContain("Turn on link-only");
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
    const source = readComponent("RoomName.tsx");
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain('from "@/components/ui/input"');
    expect(source).toContain('from "@/components/ui/alert"');
    expect(source).toContain('from "@/components/ui/tooltip"');
    expect(source).not.toContain("client-feedback.css");

    expect(source).toContain("pointer-events-none relative flex max-w-[180px]");
    expect(source).toContain("max-[1080px]:max-w-[140px]");
    expect(source).toContain("max-[480px]:max-w-[84px]");
    expect(source).toContain("h-6 max-w-full min-w-0");
    expect(source).toContain("h-5");
    expect(source).toContain("pointer-events-auto");
    expect(source).toContain("touch-manipulation");
    expect(source).toContain("motion-reduce:transition-none");
    expect(source).toContain("block min-w-0 truncate");
    expect(source).toContain("text-muted-foreground");
    expect(source).toContain("pointer-events-auto inline-flex h-6");
    expect(source).toContain("h-5 w-[160px] max-w-[42vw]");
    expect(source).toContain("text-base leading-[1.2] font-medium");
    expect(source).toContain("md:text-base");
    expect(source).toContain("Saving…");
    expect(source).toContain('role="status"');
    expect(source).toContain("<Alert");
    expect(source).toContain("top-[calc(100%+36px)]");
    expect(source).toContain("max-[1080px]:fixed max-[1080px]:top-[72px]");
    expect(source).toContain('aria-label={`Rename room: ${label}`}');
    expect(source).toContain("Escape");
    expect(source).toContain("stopImmediatePropagation");
  });

  test("display name chip has an accessible popover and narrow-viewport layout", () => {
    const source = readComponent("DisplayNameControl.tsx");
    expect(source).toContain('from "@/components/ui/popover"');
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain('from "@/components/ui/input"');
    expect(source).toContain('from "@/components/ui/label"');
    expect(source).not.toContain("client-feedback.css");
    expect(source).not.toContain("matchMedia");

    expect(source).toContain("h-6 max-w-[180px] min-w-0 shrink");
    expect(source).toContain("max-[1080px]:max-w-[120px]");
    expect(source).toContain("max-[480px]:max-w-[84px]");
    expect(source).toContain("touch-manipulation");
    expect(source).toContain("motion-reduce:transition-none");
    expect(source).toContain("pointer-events-auto");
    expect(source).toContain("block min-w-0 truncate");
    expect(source).toContain('data-display-name-state={customName ? "custom" : "guest"}');
    expect(source).toContain('aria-label={chipLabel}');

    expect(source).toContain("w-[300px] max-w-[calc(100vw-2rem)]");
    expect(source).toContain("max-h-[calc(100dvh-6rem)]");
    expect(source).toContain("max-[1080px]:max-h-[calc(100dvh-250px)]");
    expect(source).toContain("overflow-y-auto overscroll-contain");
    expect(source).toContain("sideOffset={36}");
    expect(source).toContain("max-[1080px]:mt-3.5");
    expect(source).toContain("motion-reduce:animate-none");
    expect(source).toContain('role="dialog"');

    expect(source).toContain("h-10 text-base md:text-base");
    expect(source).toContain("h-10 sm:h-9");
    expect(source).toContain("Alert");
    expect(source).toContain("Escape");
    expect(source).toContain("stopImmediatePropagation");
    expect(source).toContain("onOpenAutoFocus");
    expect(source).toContain("input.select()");
  });

  test("account controls live inside the display-name popover (no 7th HUD chip)", () => {
    const displayNameSource = readComponent("DisplayNameControl.tsx");
    expect(displayNameSource).toContain("useAccount()");
    expect(displayNameSource).toContain("Sign out");
    expect(displayNameSource).toContain("Dashboard");
    expect(displayNameSource).toContain("Sign in");
    expect(displayNameSource).toContain("flex flex-col gap-2 border-t pt-3");
    expect(displayNameSource).toContain("wrap-anywhere");
    expect(displayNameSource).toContain("flex flex-wrap items-center gap-2");
    expect(displayNameSource).toContain('to="/dashboard"');
    expect(displayNameSource).toContain('to="/login"');
    expect(displayNameSource).toContain("asChild");

    // The HUD strip keeps the six existing chips; account UI is not a new
    // top-level chip rendered by ExcalidrawComponent next to the others.
    const canvasSource = readComponent("ExcalidrawComponent.tsx");
    const hudStart = canvasSource.indexOf('className="excal-client-hud');
    const hudEnd = canvasSource.indexOf("<RoomLoading", hudStart);
    const hudMarkup = canvasSource.slice(hudStart, hudEnd);
    expect(hudMarkup).not.toContain("AccountMenu");
    expect(hudMarkup).not.toContain("account-menu");
    expect(hudMarkup).toContain("signInNext={buildRoomPath(drawId)}");
  });

  test("compact phone HUD fits within 375px by hiding the status label visually", () => {
    const canvasSource = readComponent("ExcalidrawComponent.tsx");
    expect(canvasSource).toContain("max-[1080px]:max-w-[calc(100vw-16px)]");
    expect(canvasSource).toContain("max-[480px]:gap-1");

    const badgeSource = readComponent("ConnectionBadge.tsx");
    expect(badgeSource).toContain("max-[480px]:p-1.5");
    expect(badgeSource).toContain('className="max-[480px]:sr-only"');
    expect(badgeSource).toContain("max-[1080px]:size-1.5");

    const roomSource = readComponent("RoomName.tsx");
    expect(roomSource).toContain("max-[480px]:max-w-[84px]");
    expect(roomSource).toContain("max-[480px]:px-1.5");

    const displayNameSource = readComponent("DisplayNameControl.tsx");
    expect(displayNameSource).toContain("max-[480px]:max-w-[84px]");
    expect(displayNameSource).toContain("max-[480px]:px-1.5");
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

  test("notices render through sonner with accessible roles and dismiss controls", () => {
    const source = readComponent("NoticeToasts.tsx");
    expect(source).not.toContain("client-feedback.css");
    expect(source).toContain('from "sonner"');
    expect(source).toContain("toast.custom(");
    expect(source).toContain("toast.dismiss(toastId)");
    expect(source).toContain("noticeRole(notice.tone)");
    expect(source).toContain('aria-atomic="true"');
    expect(source).toContain("data-notice-id={notice.id}");
    expect(source).toContain('aria-label="Dismiss notification"');
    expect(source).toContain("Infinity");
    expect(source).toContain("onDismiss: handleDismiss");
    expect(source).toContain("onAutoClose: handleDismiss");
    expect(source).toContain("signatures.get(notice.id) === signature");
    expect(source).toContain("pointer-events-auto");
    expect(source).toContain("wrap-anywhere");
    expect(readComponent("../routes/__root.tsx")).toContain("<Toaster />");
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
    expect(compactBlock).toContain(".excal-client-history__chip-label");
    expect(compactBlock).toContain(".excal-client-comments__label");
    expect(compactBlock).toContain("display: none");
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
    const source = readComponent("PresentationControls.tsx");
    expect(source).not.toContain("client-feedback.css");
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain("ChevronLeft");
    expect(source).toContain("ChevronRight");
    expect(source).toContain("MousePointer2");
    expect(source).toContain('variant="outline"');
    expect(source).toContain('size="sm"');
    expect(source).toContain("fixed bottom-5 left-1/2 z-50");
    expect(source).toContain("-translate-x-1/2");
    expect(source).toContain("pointer-events-none invisible translate-y-2 opacity-0");
    expect(source).toContain("touch-manipulation");
    expect(source).toContain("motion-reduce:transition-none");
    expect(source).toContain("tabular-nums");
    expect(source).toContain("aria-pressed:border-amber-500/60");
    expect(source).toContain("aria-pressed={laserActive}");
    expect(source).toContain("max-[480px]:bottom-3");
    expect(source).toContain("max-[480px]:h-7");

    expect(source).toContain("fixed top-[52px] right-3 z-[24]");
    expect(source).toContain("flex-wrap items-center justify-center");
    expect(source).toContain("max-[480px]:inset-x-2");
    expect(source).toContain("max-[480px]:rounded-xl");
    expect(source).toContain("max-w-[min(360px,calc(100vw-24px))]");
    expect(source).toContain('data-presenter-banner="true"');
    expect(source).toContain("Stop following");
    expect(source).toContain("is presenting —");
    expect(source).toContain("h-8 touch-manipulation rounded-full");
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
