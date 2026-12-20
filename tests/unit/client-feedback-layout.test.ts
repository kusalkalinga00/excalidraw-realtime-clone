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
    expect(badgeSource).toContain('from "@/components/ui/tooltip"');
    expect(badgeSource).toContain("TooltipContent>{meta.description}");
    expect(badgeSource).not.toContain("client-feedback.css");

    // Reserve a top strip for the HUD so it never overlaps Excalidraw's top
    // toolbar; presentation mode drops the padding for the full-screen canvas.
    expect(canvasSource).toContain("excal-room box-border");
    expect(canvasSource).toContain("pt-0");
    expect(canvasSource).toContain("pt-11 max-[1080px]:pt-[26px]");
  });

  test("narrow viewports keep the HUD in the top strip and lift toasts", () => {
    const canvasSource = readComponent("ExcalidrawComponent.tsx");
    expect(canvasSource).toContain("max-[1080px]:top-0.5");
    expect(canvasSource).toContain("max-[1080px]:left-2");
    expect(canvasSource).toContain("max-[1080px]:gap-[5px]");
    expect(canvasSource).toContain(
      "max-[1080px]:max-w-[calc(100vw-16px)]"
    );
    expect(canvasSource).toContain("max-[920px]:gap-1");

    const badgeSource = readComponent("ConnectionBadge.tsx");
    expect(badgeSource).toContain("max-[1080px]:px-2");
    expect(badgeSource).toContain("max-[1080px]:text-[11px]");

    const accessSource = readComponent("AccessControl.tsx");
    expect(accessSource).toContain("max-[1080px]:h-5");
    expect(accessSource).toContain("max-[1080px]:gap-1");
    expect(accessSource).toContain("max-[1080px]:px-2");
    expect(accessSource).toContain("max-[1080px]:text-[11px]");
    expect(accessSource).toContain("max-[920px]:px-1.5");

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
    expect(source).toContain("max-[920px]:px-1.5");
    expect(source).toContain("max-[920px]:hidden");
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
    expect(source).toContain("max-[920px]:max-w-[84px]");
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
    expect(source).toContain("max-[920px]:max-w-[84px]");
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

  test("dashboard HUD pill links signed-in users first in the room HUD", () => {
    const source = readComponent("DashboardButton.tsx");
    expect(source).not.toContain("client-feedback.css");
    expect(source).toContain('from "@tanstack/react-router"');
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain("LayoutDashboard");
    expect(source).toContain('to="/dashboard"');
    expect(source).toContain('aria-label="Go to dashboard"');
    expect(source).toContain('aria-hidden="true"');
    expect(source).toContain("text-white");

    // Red filled pill with an AA-contrast dark-mode equivalent and focus ring.
    expect(source).toContain("bg-red-600 text-white");
    expect(source).toContain("border-red-700/60");
    expect(source).toContain("hover:bg-red-700");
    expect(source).toContain("dark:bg-red-700");
    expect(source).toContain("focus-visible:ring-[3px]");

    // Same pill sizing and responsive shrink rules as the Share trigger.
    expect(source).toContain("pointer-events-auto h-6");
    expect(source).toContain("max-[1080px]:h-5");
    expect(source).toContain("max-[1080px]:gap-1");
    expect(source).toContain("max-[1080px]:px-2");
    expect(source).toContain("max-[1080px]:text-[11px]");
    expect(source).toContain("max-[920px]:px-1.5");
    expect(source).toContain("max-[920px]:hidden");

    const canvasSource = readComponent("ExcalidrawComponent.tsx");
    const hudStart = canvasSource.indexOf('className="excal-client-hud');
    const hudEnd = canvasSource.indexOf("<RoomLoading", hudStart);
    const hudMarkup = canvasSource.slice(hudStart, hudEnd);
    const hudContentStart = hudMarkup.indexOf(">") + 1;
    const dashboardIndex = hudMarkup.indexOf("<DashboardButton />");
    const connectionIndex = hudMarkup.indexOf("<ConnectionBadge");
    expect(hudStart).toBeGreaterThan(-1);
    expect(dashboardIndex).toBeGreaterThan(-1);
    expect(connectionIndex).toBeGreaterThan(dashboardIndex);

    // The button is gated on `account.enabled && account.status === "signed-in"`
    // and is the first item inside the HUD.
    expect(
      hudMarkup.slice(hudContentStart, dashboardIndex).trim()
    ).toBe('{account.enabled && account.status === "signed-in" ? (');
    const gateStart = hudMarkup.indexOf(
      '{account.enabled && account.status === "signed-in" ? ('
    );
    const gateEnd = hudMarkup.indexOf(") : null}", gateStart);
    expect(gateStart).toBeGreaterThan(-1);
    expect(gateEnd).toBeGreaterThan(dashboardIndex);
  });

  test("HUD compact rules use one raised breakpoint below 920px without overflowing", () => {
    const canvasSource = readComponent("ExcalidrawComponent.tsx");
    expect(canvasSource).toContain("max-[920px]:gap-1");

    const dashboardSource = readComponent("DashboardButton.tsx");
    expect(dashboardSource).toContain(
      "max-[920px]:px-1.5 max-[920px]:has-[>svg]:px-1.5"
    );
    expect(dashboardSource).toContain(
      "max-[920px]:hidden"
    );

    for (const name of [
      "ConnectionBadge.tsx",
      "RoomName.tsx",
      "AccessControl.tsx",
      "DisplayNameControl.tsx",
      "ShareDialog.tsx",
      "SlidesPanel.tsx",
      "VersionHistoryPanel.tsx",
      "CommentsPanel.tsx",
    ]) {
      expect(readComponent(name)).toContain("max-[920px]:");
    }
  });

  test("HUD chip files drop the old 480px phone breakpoint", () => {
    for (const name of [
      "ExcalidrawComponent.tsx",
      "DashboardButton.tsx",
      "ConnectionBadge.tsx",
      "RoomName.tsx",
      "AccessControl.tsx",
      "DisplayNameControl.tsx",
      "ShareDialog.tsx",
      "SlidesPanel.tsx",
      "VersionHistoryPanel.tsx",
      "CommentsPanel.tsx",
    ]) {
      const source = readComponent(name);
      expect(source).not.toContain("max-[481px]");
      expect(source).not.toContain("max-[480px]");
    }
  });

  test("compact HUD fits within 375px by hiding the status label visually", () => {
    const canvasSource = readComponent("ExcalidrawComponent.tsx");
    expect(canvasSource).toContain("max-[1080px]:max-w-[calc(100vw-16px)]");
    expect(canvasSource).toContain("max-[920px]:gap-1");

    const badgeSource = readComponent("ConnectionBadge.tsx");
    expect(badgeSource).toContain("max-[920px]:p-1.5");
    expect(badgeSource).toContain('className="max-[920px]:sr-only"');
    expect(badgeSource).toContain("max-[1080px]:size-1.5");

    const roomSource = readComponent("RoomName.tsx");
    expect(roomSource).toContain("max-[920px]:max-w-[84px]");
    expect(roomSource).toContain("max-[920px]:px-1.5");

    const displayNameSource = readComponent("DisplayNameControl.tsx");
    expect(displayNameSource).toContain("max-[920px]:max-w-[84px]");
    expect(displayNameSource).toContain("max-[920px]:px-1.5");
  });

  test("version history panel uses shadcn, useTheme, and AlertDialog confirms", () => {
    expect(css).not.toContain("excal-client-history");

    const source = readComponent("VersionHistoryPanel.tsx");
    expect(source).toContain('from "@/components/ui/alert-dialog"');
    expect(source).toContain('from "@/components/ui/badge"');
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain('from "@/components/ui/input"');
    expect(source).toContain('from "@/components/ui/label"');
    expect(source).toContain('from "@/components/ui/scroll-area"');
    expect(source).toContain('from "@/theme-context"');
    expect(source).toContain('from "./SidePanel"');
    expect(source).toContain('from "@/components/ui/tooltip"');
    expect(source).toContain("TooltipContent>Version history");
    expect(source).toContain("h-6 touch-manipulation gap-1.5 rounded-full");
    expect(source).toContain("useTheme() === \"dark\"");
    expect(source).not.toContain("matchMedia");
    expect(source).not.toContain("prefers-color-scheme");
    expect(source).not.toContain("excal-client-history");
    expect(source).not.toContain("client-feedback.css");

    // Destructive flows use AlertDialog with the existing copy and busy labels.
    expect(source).toContain("<AlertDialog");
    expect(source).toContain("<AlertDialogContent");
    expect(source).toContain("<AlertDialogAction");
    expect(source).toContain("<AlertDialogCancel");
    expect(source).toContain("RESTORE_CONFIRM_TEXT");
    expect(source).toContain("DELETE_CONFIRM_TEXT");
    expect(source).toContain('data-confirm-restore="true"');
    expect(source).toContain('data-confirm-delete="true"');
    expect(source).toContain("event.preventDefault();");
    expect(source).toContain("Restoring…");
    expect(source).toContain("Deleting…");
    expect(source).toContain("Restore this version");
    expect(source).toContain("Save name");

    // Desktop docked / compact full-width shell, scrollable body and 375px fit.
    expect(source).toContain("<SidePanel");
    expect(source).toContain("panelRef={dialogRef}");
    expect(source).toContain("<ScrollArea");
    expect(source).toContain("wrap-anywhere");
    expect(source).toContain("min-w-0 flex-wrap");
    expect(source).toContain("max-[640px]:h-10");
    expect(source).toContain("focus-visible:ring-[3px]");
    expect(source).toContain('data-history-panel="true"');
    expect(source).toContain("data-snapshot-id={snapshot.id}");
    expect(source).toContain("aria-pressed={selected}");
    expect(source).toContain("busy={isBusy}");

    // Dark preview via theme-context and explicit preview canvas colors.
    expect(source).toContain('data-theme={dark ? "dark" : "light"}');
    expect(source).toContain('dark ? "bg-[#121212]" : "bg-white"');
    expect(source).toContain("[&_svg]:h-[180px]");

    // Keyboard trap / focus behaviour stays in place.
    expect(source).toContain('document.addEventListener("keydown", handleKeyDown, true)');
    expect(source).toContain('document.addEventListener("pointerdown", handlePointerDown, true)');
    expect(source).toContain("confirmingRestoreRef.current || confirmingDeleteRef.current");

    const sidePanelSource = readComponent("SidePanel.tsx");
    expect(sidePanelSource).toContain("motion-reduce:animate-none");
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
    const rootSource = readComponent("../routes/__root.tsx");
    expect(rootSource).toContain("<Toaster");
    expect(rootSource).toContain('position="bottom-center"');
    expect(rootSource).toContain("offset={{ bottom: 16 }}");
    expect(rootSource).toContain("mobileOffset={{ bottom: 64 }}");
  });

  test("comments chip uses shadcn styling, fits 375px, and has an active state", () => {
    const source = readComponent("CommentsPanel.tsx");
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain('from "@/components/ui/scroll-area"');
    expect(source).toContain('from "@/components/ui/avatar"');
    expect(source).toContain('from "@/components/ui/badge"');
    expect(source).toContain('from "./SidePanel"');
    expect(source).toContain("h-6 touch-manipulation gap-1.5 rounded-full");
    expect(source).toContain("max-[1080px]:h-5");
    expect(source).toContain("max-[920px]:hidden");
    expect(source).toContain("data-[active=true]:border-primary/50");
    expect(source).toContain("focus-visible:ring");
    expect(source).toContain('className="sr-only"');
    expect(source).toContain("pointer-events-auto");
    expect(source).toContain('from "@/components/ui/tooltip"');
    expect(source).toContain("TooltipContent>Comments");
    expect(source).not.toContain("excal-client-comments");
    expect(source).not.toContain("client-feedback.css");

  });

  test("slides panel uses shadcn, useTheme, AlertDialog confirm, and fits 375px", () => {
    expect(css).not.toContain("excal-client-slides");

    const source = readComponent("SlidesPanel.tsx");
    expect(source).toContain('from "@/components/ui/alert-dialog"');
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain('from "@/components/ui/input"');
    expect(source).toContain('from "@/components/ui/label"');
    expect(source).toContain('from "@/components/ui/scroll-area"');
    expect(source).toContain('from "@/theme-context"');
    expect(source).toContain('from "./SidePanel"');
    expect(source).toContain("useTheme() === \"dark\"");
    expect(source).not.toContain("prefers-color-scheme");
    expect(source).not.toContain("excal-client-slides");
    expect(source).not.toContain("client-feedback.css");

    // HUD chip matches the shared shadcn pill and drops its label below 920px.
    expect(source).toContain("h-6 touch-manipulation gap-1.5 rounded-full");
    expect(source).toContain("max-[1080px]:h-5");
    expect(source).toContain("max-[920px]:hidden");
    expect(source).toContain("data-[active=true]:border-primary/50");
    expect(source).toContain("focus-visible:ring-[3px]");
    expect(source).toContain('className="sr-only"');
    expect(source).toContain('from "@/components/ui/tooltip"');
    expect(source).toContain("TooltipContent>Slides");

    // Desktop docked / compact full-width shell with scrollable body.
    expect(source).toContain("<SidePanel");
    expect(source).toContain("panelRef={dialogRef}");
    expect(source).toContain("<ScrollArea");
    expect(source).toContain('data-slides-panel="true"');
    expect(source).toContain("wrap-anywhere");
    expect(source).toContain("truncate");
    expect(source).toContain("max-[640px]:h-10");
    expect(source).toContain("max-[640px]:w-24");

    // Thumbnails, drag reorder and focus hooks stay data-attribute driven.
    expect(source).toContain("aspect-video");
    expect(source).toContain("[&_svg]:size-full");
    expect(source).toContain("data-thumbnail-state={state}");
    expect(source).toContain("data-slide-thumbnail={slide.id}");
    expect(source).toContain("data-slide-id={slide.id}");
    expect(source).toContain("data-slide-index={slide.index}");
    expect(source).toContain('data-slide-select="true"');
    expect(source).toContain('data-slide-action="move-up"');
    expect(source).toContain('data-slide-action="move-down"');
    expect(source).toContain('data-slide-action="rename"');
    expect(source).toContain('data-slide-action="delete"');
    expect(source).toContain('data-slide-add="true"');
    expect(source).toContain("draggable={canEdit && !isRenaming}");
    expect(source).toContain("onDragStart");
    expect(source).toContain("onDrop");
    expect(source).toContain("max-[640px]:w-24");

    // Destructive delete uses AlertDialog with the existing copy/busy labels.
    expect(source).toContain("<AlertDialog");
    expect(source).toContain("<AlertDialogContent");
    expect(source).toContain("<AlertDialogAction");
    expect(source).toContain("<AlertDialogCancel");
    expect(source).toContain("Delete this slide? The frame is removed; its elements stay on the");
    expect(source).toContain('data-confirm-slide-delete="true"');
    expect(source).toContain("event.preventDefault();");
    expect(source).toContain("title=\"Present (Alt+P)\"");
    expect(source).toContain("aria-label={`Move ${slide.name} up`}");
    expect(source).toContain("aria-label={`Delete ${slide.name}`}");

    const sidePanelSource = readComponent("SidePanel.tsx");
    expect(sidePanelSource).toContain("motion-reduce:animate-none");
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

    expect(source).toContain(
      "fixed top-[116px] right-3 z-[24] flex max-w-[min(360px,calc(100vw-24px))]"
    );
    expect(source).toContain("flex-wrap items-center justify-center");
    expect(source).toContain("max-[1080px]:top-[92px]");
    expect(source).toContain("max-[480px]:inset-x-2");
    expect(source).toContain("max-[480px]:rounded-xl");
    expect(source).toContain("max-w-[min(360px,calc(100vw-24px))]");
    expect(source).toContain('data-presenter-banner="true"');
    expect(source).toContain("Stop following");
    expect(source).toContain("is presenting —");
    expect(source).toContain("h-8 touch-manipulation rounded-full");
  });

  test("comment pins, draft capture, panel, and popovers use shadcn utilities", () => {
    expect(css).not.toContain("excal-client-comments");

    const pinsSource = readComponent("CommentPinsLayer.tsx");
    expect(pinsSource).toContain("pointer-events-none fixed inset-0 z-[21] overflow-hidden");
    expect(pinsSource).toContain("pointer-events-auto absolute");
    expect(pinsSource).toContain("-translate-x-1/2 -translate-y-[calc(100%+7px)]");
    expect(pinsSource).toContain("group-hover:-translate-y-0.5");
    expect(pinsSource).toContain("group-focus-visible:ring-[3px]");
    expect(pinsSource).toContain("data-comment-pin");
    expect(pinsSource).toContain("data-comment-draft-pin");
    expect(pinsSource).toContain("motion-safe:animate-pulse");
    expect(pinsSource).toContain("motion-reduce:animate-none");

    const panelSource = readComponent("CommentsPanel.tsx");
    expect(panelSource).toContain("fixed inset-0 z-[19] cursor-crosshair");
    expect(panelSource).toContain("pointer-events-none fixed top-[144px]");
    expect(panelSource).toContain("max-[640px]:top-24");
    expect(panelSource).not.toContain("excal-client-comments");

    const sidePanelSource = readComponent("SidePanel.tsx");
    expect(sidePanelSource).toContain("fixed top-11 bottom-0 right-0 z-[35]");
    expect(sidePanelSource).toContain("max-[1080px]:top-[26px]");
    expect(sidePanelSource).toContain("w-full");
    expect(sidePanelSource).toContain("sm:w-[390px]");
    expect(sidePanelSource).toContain("max-[640px]:px-3");
    expect(sidePanelSource).toContain("motion-reduce:animate-none");
    expect(sidePanelSource).toContain('aria-label={closeLabel}');

    const popoverSource = readComponent("comments-popover.ts");
    expect(popoverSource).toContain("fixed top-[var(--comment-popover-top,8px)]");
    expect(popoverSource).toContain("left-[var(--comment-popover-left,8px)]");
    expect(popoverSource).toContain("z-40");
    expect(popoverSource).toContain("w-[min(340px,calc(100vw-24px))]");
    expect(popoverSource).toContain("max-h-[min(560px,calc(100dvh-24px))]");
    expect(popoverSource).toContain("overflow-y-auto overscroll-contain");
    expect(popoverSource).toContain("max-[640px]:inset-x-2");
    expect(popoverSource).toContain("max-[640px]:bottom-2");
    expect(popoverSource).toContain("max-[640px]:max-h-[min(72dvh,620px)]");
    expect(popoverSource).toContain("motion-reduce:animate-none");

    const threadSource = readComponent("CommentThreadPopover.tsx");
    expect(threadSource).toContain('from "@/components/ui/dropdown-menu"');
    expect(threadSource).toContain('from "@/components/ui/textarea"');
    expect(threadSource).toContain('from "@/components/ui/avatar"');
    expect(threadSource).toContain("whitespace-pre-wrap");
    expect(threadSource).toContain("wrap-anywhere");
    expect(threadSource).toContain("data-comment-action=\"edit\"");
    expect(threadSource).toContain("data-comment-action=\"delete\"");
    expect(threadSource).toContain("data-comment-action=\"resolve\"");
    expect(threadSource).toContain("data-comment-action=\"delete-thread\"");
    expect(threadSource).toContain("data-comment-confirm-delete=");
    expect(threadSource).toContain("data-comment-confirm-delete-thread");
    expect(threadSource).toContain("max-[640px]:h-10");
    expect(threadSource).not.toContain("excal-client-comments");

    const draftSource = readComponent("CommentDraftPopover.tsx");
    expect(draftSource).toContain('from "@/components/ui/textarea"');
    expect(draftSource).toContain("commentPopoverClassName");
    expect(draftSource).toContain("max-[640px]:h-10");
    expect(draftSource).not.toContain("excal-client-comments");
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
    expect(panelSource).toContain("<ScrollArea");
    expect(panelSource).toContain("<SidePanel");
    expect(panelSource).toContain("No open comments yet. Click anywhere on the canvas to add one.");
    expect(panelSource).toContain("No resolved comments yet. Resolve a thread to keep it here.");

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
