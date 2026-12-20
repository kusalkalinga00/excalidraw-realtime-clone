import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";

const readSource = (relativePath: string): string =>
  readFileSync(new URL(`../../src/react-app/${relativePath}`, import.meta.url), "utf8");

describe("account and dashboard layout", () => {
  test("account menu is accessible, truncated, and opens a bounded shadcn popover", () => {
    const source = readSource("components/AccountMenu.tsx");
    expect(source).toContain('from "@/components/ui/popover"');
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain("<PopoverTrigger asChild>");
    expect(source).toContain("<PopoverContent");
    expect(source).toContain('aria-label={`Account menu for ${user.email}`}');
    expect(source).toContain("title={user.email}");
    expect(source).toContain("max-w-[230px]");
    expect(source).toContain("rounded-full");
    expect(source).toContain("min-w-0 truncate");

    expect(source).toContain('role="dialog"');
    expect(source).toContain('aria-label="Account"');
    expect(source).toContain("aria-describedby={identityId}");
    expect(source).toContain("max-w-[calc(100vw-1.75rem)]");
    expect(source).toContain("motion-reduce:animate-none");
    expect(source).toContain("wrap-anywhere text-xs text-muted-foreground");
    expect(source).toContain("h-9 w-full justify-start gap-2 px-2.5");
    expect(source).toContain("disabled={signingOut}");
    expect(source).toContain('role="alert"');
    expect(source).not.toContain("account-menu__");
    expect(source).not.toContain("home.css");
    expect(source).not.toContain("account.css");
  });

  test("sign-in card and form controls are touch-friendly", () => {
    const source = readSource("components/LoginPage.tsx");
    expect(source).toContain('from "@/components/ui/card"');
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain('from "@/components/ui/input"');
    expect(source).toContain('from "@/components/ui/label"');
    expect(source).toContain('from "@/components/ui/alert"');
    expect(source).toContain("max-w-md");
    expect(source).toContain('id="login-disabled-title"');
    expect(source).toContain('id="login-sent-title"');
    expect(source).toContain('id="login-unconfigured-title"');
    expect(source).toContain('id="login-title"');
    expect(source).toContain('aria-label="Checking your session"');
    expect(source).toContain('aria-label="Redirecting"');
    expect(source).toContain('role="status"');
    expect(source).toContain('role="alert"');
    expect(source).toContain("h-12 w-full gap-2.5 text-base font-semibold");
    expect(source).toContain("size-5 shrink-0");
    expect(source).toContain("h-11 text-base md:text-sm");
    expect(source).toContain("mt-2 h-11 w-full");
    expect(source).toContain('role="separator"');
    expect(source).toContain('aria-label="or"');
    expect(source).toContain("wrap-anywhere");
    expect(source).toContain("Check your email — we sent a sign-in link to");
    expect(source).toContain("The link expires in 15 minutes and can only be used once.");
    expect(source).not.toContain("home-button");
    expect(source).not.toContain("account-google");
    expect(source).not.toContain("home.css");
    expect(source).not.toContain("account.css");
  });

  test("dashboard rooms wrap actions, truncate names, and fit 375px", () => {
    const source = readSource("components/DashboardPage.tsx");
    expect(source).toContain('from "@/components/ui/card"');
    expect(source).toContain('from "@/components/ui/button"');
    expect(source).toContain('from "@/components/ui/input"');
    expect(source).toContain('from "@/components/ui/badge"');
    expect(source).toContain('from "@/components/ui/skeleton"');
    expect(source).toContain("max-w-6xl");
    expect(source).toContain("rounded-2xl border border-border/80 bg-card/90");
    expect(source).toContain("bg-sticky/25");
    expect(source).toContain("grid-cols-1 gap-3 p-0 pt-1 md:grid-cols-2");
    expect(source).toContain("motion-safe:hover:-translate-y-1");
    expect(source).toContain("motion-safe:odd:rotate-[0.35deg]");
    expect(source).toContain("h-12 rounded-xl px-6 text-base font-semibold shadow-sm");
    expect(source).toContain('creating ? "Creating…" : "New room"');
    expect(source).toContain("<EmptyRoomsDoodle />");
    expect(source).toContain("<LoadingDoodle />");
    expect(source).toContain("<DisabledAccountsDoodle />");
    expect(source).toContain("<RedirectDoodle />");
    expect(source).toContain("<ErrorDoodle />");
    expect(source).toContain("flex flex-wrap items-center gap-2");
    expect(source).toContain("min-w-0 truncate transition-colors");
    expect(source).toContain("h-9 flex-1 gap-1.5 sm:flex-none");
    expect(source).toContain("flex flex-col gap-3 sm:flex-row sm:items-end");
    expect(source).toContain("flex min-w-0 flex-1 flex-col gap-2");
    expect(source).toContain("wrap-anywhere");
    expect(source).toContain("flex flex-col gap-2.5 rounded-xl border border-destructive/30");
    expect(source).toContain("flex flex-wrap gap-2");
    expect(source).toContain("block rounded-lg border bg-background px-2.5 py-2 font-mono text-xs wrap-anywhere select-all");
    expect(source).toContain("aria-label={`Open ${label}`}");
    expect(source).toContain("aria-label={`Open ${label} in room`}");
    expect(source).toContain("aria-label={`Copy link for ${label}`}");
    expect(source).toContain("aria-label={`Remove ${label} from dashboard`}");
    expect(source).toContain("aria-label={`Confirm remove ${label}`}");
    expect(source).toContain("aria-label={`Remove ${label} from your dashboard`}");
    expect(source).toContain("Also release ownership (the room becomes unowned)");
    expect(source).toContain("confirmRef.current?.focus()");
    expect(source).toContain('if (event.key === "Escape")');
    expect(source).toContain("No rooms match “{searchQuery.trim()}”.");
    expect(source).toContain('role="status"');
    expect(source).toContain('role="alert"');
    expect(source).not.toContain("dashboard-room__");
    expect(source).not.toContain("home.css");
    expect(source).not.toContain("account.css");
  });

  test("dashboard skeleton and popover respect reduced motion", () => {
    const dashboard = readSource("components/DashboardPage.tsx");
    expect(dashboard).toContain('from "@/components/ui/skeleton"');
    expect(dashboard).toContain("motion-reduce:animate-none");
    expect(dashboard).not.toContain("dashboard-skeleton-shimmer");

    const accountMenu = readSource("components/AccountMenu.tsx");
    expect(accountMenu).toContain("motion-reduce:animate-none");
  });

  test("dark mode and theme tokens come from the shadcn stylesheet", () => {
    const css = readSource("index.css");
    const dark = css.slice(css.indexOf(".dark {"));
    expect(dark).toContain("--background:");
    expect(dark).toContain("--foreground:");
    expect(dark).toContain("--destructive:");
    expect(css).toContain("@theme inline");

    const themeContext = readSource("theme-context.ts");
    expect(themeContext).toContain('export type Theme = "light" | "dark"');
    expect(themeContext).toContain("export const useTheme");

    for (const page of [
      "components/HomePage.tsx",
      "components/LoginPage.tsx",
      "components/DashboardPage.tsx",
    ]) {
      expect(readSource(page)).not.toContain("home-page");
    }
    for (const page of [
      "components/SiteHeader.tsx",
      "components/LoginPage.tsx",
      "components/DashboardPage.tsx",
    ]) {
      expect(readSource(page)).toContain("text-muted-foreground");
    }
    expect(readSource("components/HomePage.tsx")).toContain("landing-paper");
    expect(readSource("components/DashboardPage.tsx")).toContain(
      "landing-paper"
    );
    expect(readSource("components/LoginPage.tsx")).toContain(
      "sketchbook-page landing-paper"
    );
    expect(readSource("components/LoginPage.tsx")).not.toContain(
      "from-muted/50 via-background to-background"
    );
    expect(readSource("components/DashboardPage.tsx")).not.toContain(
      "from-muted/50 via-background to-background"
    );
  });

  test("login page uses the sketchbook shell, Excalifont title and accessible SVGs", () => {
    const login = readSource("components/LoginPage.tsx");
    const swash = readSource("components/sketchbook/SwashHighlight.tsx");

    expect(login).toContain('from "./SiteHeader"');
    expect(login).toContain('<SiteHeader currentPage="login" />');
    expect(login).toContain("sketchbook-page landing-paper");
    expect(login).toContain('id="login-title"');
    expect(login).toContain('id="login-disabled-title"');
    expect(login).toContain('id="login-unconfigured-title"');
    expect(login).toContain('id="login-sent-title"');
    expect(login).toContain('aria-label="Checking your session"');
    expect(login).toContain('aria-label="Redirecting"');

    expect(login).toContain("<h1");
    expect(login).toContain("font-hand text-4xl");
    expect(login.match(/<h1[\s>]/g)?.length ?? 0).toBe(1);
    expect(login).toContain("<SwashHighlight>back</SwashHighlight>");
    expect(login).toContain("<DisabledAccountsDoodle />");
    expect(login).toContain("<UnconfiguredSignInDoodle />");

    for (const match of login.matchAll(/<svg[\s\S]*?>/g)) {
      expect(match[0]).toContain('aria-hidden="true"');
    }
    expect(swash).toContain('aria-hidden="true"');

    expect(login).toContain("Continue with Google");
    expect(login).toContain("<GoogleMark />");
    expect(login).toContain(
      "/api/auth/google/start?next=${encodeURIComponent(next)}"
    );
    expect(login).toContain("<form");
    expect(login).toContain("onSubmit={handleSubmit}");
    expect(login).toContain("Send sign-in link");
    expect(login).toContain('role="separator"');
  });

  test("dashboard uses sketchbook header, paper, Excalifont title and reduced motion", () => {
    const dashboard = readSource("components/DashboardPage.tsx");
    const home = readSource("components/HomePage.tsx");
    const header = readSource("components/SiteHeader.tsx");
    const css = readSource("index.css");

    expect(dashboard).toContain('from "./SiteHeader"');
    expect(dashboard).toContain("<SiteHeader");
    expect(dashboard).toContain('currentPage="dashboard"');
    expect(home).toContain("<SiteHeader");
    expect(home).toContain('href="#features"');
    expect(home).toContain('href="#how-it-works"');
    expect(header).toContain("<BrandMark />");
    expect(header).toContain("<ThemeSwitcher />");
    expect(header).toContain("<AccountMenu hideDashboardLink />");

    expect(dashboard).toContain("landing-paper");
    expect(dashboard).toContain("sketchbook-page");
    expect(home).toContain("sketchbook-page");
    expect(css).toContain(".landing-paper");

    expect(dashboard.match(/<h1[\s>]/g)?.length ?? 0).toBe(1);
    expect(dashboard).toContain("font-hand text-4xl");
    expect(dashboard).toContain("<SwashHighlight>rooms</SwashHighlight>");
    for (const match of dashboard.matchAll(/<svg[\s\S]*?>/g)) {
      expect(match[0]).toContain('aria-hidden="true"');
    }

    const reduced = css.slice(
      css.indexOf("@media (prefers-reduced-motion: reduce)")
    );
    expect(reduced).toContain(".sketchbook-page .landing-cursor");
    expect(reduced).toContain(".sketchbook-page *");
    expect(reduced).toContain("animation: none !important;");
    expect(reduced).toContain("transition: none !important;");
  });

  test("legacy page stylesheets are deleted and no component imports them", () => {
    expect(
      existsSync(
        new URL("../../src/react-app/components/home.css", import.meta.url)
      )
    ).toBe(false);
    expect(
      existsSync(
        new URL("../../src/react-app/components/account.css", import.meta.url)
      )
    ).toBe(false);
  });
});
