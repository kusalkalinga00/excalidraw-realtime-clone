import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";

const readSource = (relativePath: string): string =>
  readFileSync(
    new URL(`../../src/react-app/${relativePath}`, import.meta.url),
    "utf8"
  );

const readRoot = (relativePath: string): string =>
  readFileSync(new URL(`../../${relativePath}`, import.meta.url), "utf8");

const landingFiles = [
  "components/HomePage.tsx",
  ...readdirSync(
    new URL("../../src/react-app/components/landing", import.meta.url)
  )
    .filter((name) => name.endsWith(".tsx"))
    .map((name) => `components/landing/${name}`),
];

describe("landing page", () => {
  test("sticky nav links to the feature and how-it-works anchors", () => {
    const home = readSource("components/HomePage.tsx");
    const header = readSource("components/SiteHeader.tsx");
    const features = readSource("components/landing/FeaturesSection.tsx");
    const howItWorks = readSource("components/landing/HowItWorks.tsx");

    expect(features).toContain('id="features"');
    expect(howItWorks).toContain('id="how-it-works"');
    expect(home).toContain("<SiteHeader");
    expect(home).toContain('href="#features"');
    expect(home).toContain('href="#how-it-works"');
    expect(header).toContain("sticky top-0");
    expect(header).toContain("<BrandMark />");
    expect(header).toContain("<ThemeSwitcher />");
  });

  test("nav keeps account controls conditional on account state", () => {
    const header = readSource("components/SiteHeader.tsx");
    expect(header).toContain("account.enabled ?");
    expect(header).toContain("account.status === \"signed-in\" ?");
    expect(header).toContain("<AccountMenu />");
    expect(header).toContain("<AccountMenu hideDashboardLink />");
    expect(header).toContain('<Link to="/dashboard">Dashboard</Link>');
    expect(header).toContain('<Link to="/login" search={{ next: "/" }}>');
    expect(header).toContain("Sign in");
    expect(header).toContain(": null");
  });

  test("hero, room launcher and bottom CTA all exist", () => {
    const home = readSource("components/HomePage.tsx");
    const hero = readSource("components/landing/Hero.tsx");
    const launcher = readSource("components/landing/RoomLauncher.tsx");
    const bottomCta = readSource("components/landing/BottomCta.tsx");
    const newRoomButton = readSource("components/landing/NewRoomButton.tsx");

    expect(home).toContain('import Hero from "./landing/Hero"');
    expect(home).toContain('import RoomLauncher from "./landing/RoomLauncher"');
    expect(home).toContain('import BottomCta from "./landing/BottomCta"');
    expect(home).toContain("<Hero ");
    expect(home).toContain("<RoomLauncher");
    expect(home).toContain("<BottomCta ");
    expect(home).toContain("handleNewRoom");
    expect(home).toContain("onNewRoom={onNewRoom}");

    expect(hero).toContain("<h1");
    expect(hero).toContain('id="home-title"');
    expect(hero).toContain("font-hand");
    expect(hero).toContain("<NewRoomButton");
    expect(hero).toContain("No account needed");
    expect(hero).toMatch(/Free and open\s+source/);

    expect(launcher).toContain("onJoinSubmit");
    expect(home).toContain("handleJoinSubmit");
    expect(launcher).toContain("aria-describedby={joinError ? errorId : hintId}");
    expect(launcher).toContain("aria-invalid={joinError ? true : undefined}");
    expect(launcher).toContain('id="recent-rooms-title"');
    expect(launcher).toContain("No recent rooms yet.");
    expect(launcher).toContain("Clear all");
    expect(launcher).toContain("onRemove(room.id)");

    expect(bottomCta).toContain("<NewRoomButton");
    expect(bottomCta).toContain("No account needed");
    expect(newRoomButton).toContain("disabled={creatingRoom}");
    expect(newRoomButton).toContain("aria-busy={creatingRoom || undefined}");
    expect(newRoomButton).toContain('creatingRoom ? "Opening…" : "New room"');

    expect(home).toContain('document.title = "Excalidraw Realtime"');
  });

  test("hero illustration animates cursors and stops all motion under reduced motion", () => {
    const css = readSource("index.css");
    const sketch = readSource("components/landing/SketchCanvas.tsx");

    expect(sketch).toContain("landing-cursor landing-cursor--1");
    expect(sketch).toContain("landing-cursor landing-cursor--2");
    expect(sketch).toContain("landing-cursor landing-cursor--3");
    expect(sketch).toMatch(/>\s*Mira\s*</);
    expect(sketch).toMatch(/>\s*Theo\s*</);
    expect(sketch).toMatch(/>\s*June\s*</);
    expect(sketch).toContain('aria-hidden="true"');

    expect(css).toContain("@keyframes landing-drift-1");
    expect(css).toContain(".landing-cursor--1");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");

    const reduced = css.slice(
      css.indexOf("@media (prefers-reduced-motion: reduce)")
    );
    expect(reduced).toContain(".landing-page .landing-cursor");
    expect(reduced).toContain(".landing-page *");
    expect(reduced).toContain(".sketchbook-page .landing-cursor");
    expect(reduced).toContain(".sketchbook-page *");
    expect(reduced).toContain("animation: none !important;");
    expect(reduced).toContain("transition: none !important;");
  });

  test("Excalifont is bundled locally and loaded with font-display swap", () => {
    const css = readSource("index.css");
    const fontPath = new URL(
      "../../public/fonts/Excalifont-Regular.woff2",
      import.meta.url
    );

    expect(existsSync(fontPath)).toBe(true);
    expect(readFileSync(fontPath).byteLength).toBeGreaterThan(0);
    expect(css).toContain("@font-face");
    expect(css).toContain('font-family: "Excalifont"');
    expect(css).toContain('url("/fonts/Excalifont-Regular.woff2") format("woff2")');
    expect(css).toContain("font-display: swap;");
    expect(css).toContain('--font-hand: "Excalifont"');
    const dark = css.slice(css.indexOf(".dark {"));
    expect(dark).toContain("--landing-violet:");
    expect(dark).toContain("--landing-highlight:");
    expect(dark).toContain("--landing-sticky:");
    expect(readRoot("README.md")).toContain("SIL Open Font License");
  });

  test("features, how it works and footer cover the real product surface", () => {
    const features = readSource("components/landing/FeaturesSection.tsx");
    const howItWorks = readSource("components/landing/HowItWorks.tsx");
    const footer = readSource("components/landing/LandingFooter.tsx");

    for (const title of [
      "Realtime collaboration",
      "Share links",
      "Version history",
      "Comments",
      "Presentations",
      "Accounts and dashboard",
    ]) {
      expect(features).toContain(title);
    }
    expect(features).toContain("And more");
    for (const item of [
      "Dark mode",
      "Works on mobile",
      "Free and open source",
      "Runs on Cloudflare's edge",
      "No account needed to draw",
    ]) {
      expect(features).toContain(item);
    }
    for (const step of ["Create a room", "Share the link", "Draw together"]) {
      expect(howItWorks).toContain(step);
    }
    expect(footer).toContain("BrandMark");
    expect(footer).toContain(
      "https://github.com/kusalkalinga00/excalidraw-realtime-clone"
    );
    expect(footer).toContain("new Date().getFullYear()");
  });

  test("landing page has one h1 and decorative SVGs are hidden from assistive tech", () => {
    const sources = landingFiles.map((file) => ({
      file,
      source: readSource(file),
    }));

    const h1Count = sources.reduce(
      (count, { source }) => count + (source.match(/<h1[\s>]/g)?.length ?? 0),
      0
    );
    expect(h1Count).toBe(1);

    for (const { file, source } of sources) {
      for (const match of source.matchAll(/<svg[\s\S]*?>/g)) {
        expect(`${file}: ${match[0]}`).toContain('aria-hidden="true"');
      }
    }
  });
});
