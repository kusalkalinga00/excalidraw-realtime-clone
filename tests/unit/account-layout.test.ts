import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const css = readFileSync(
  new URL("../../src/react-app/components/account.css", import.meta.url),
  "utf8"
);

const ruleBody = (selector: string, source = css): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = source.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? "";
};

const blockAfter = (marker: string): string => {
  const start = css.indexOf(marker);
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
};

describe("account and dashboard layout", () => {
  test("account menu is accessible, truncated, and opens a bounded popover", () => {
    const button = ruleBody(".account-menu__button");
    expect(button).toContain("min-height: 36px");
    expect(button).toContain("max-width: 230px");
    expect(button).toContain("cursor: pointer");
    expect(button).toContain("touch-action: manipulation");
    expect(ruleBody(".account-menu__button:focus-visible")).toContain("outline");

    const name = ruleBody(".account-menu__name");
    expect(name).toContain("overflow: hidden");
    expect(name).toContain("text-overflow: ellipsis");
    expect(name).toContain("white-space: nowrap");

    const popover = ruleBody(".account-menu__popover");
    expect(popover).toContain("position: absolute");
    expect(popover).toContain("width: 250px");
    expect(popover).toContain("max-width: calc(100vw - 28px)");
    expect(popover).toContain("z-index: 40");

    const email = ruleBody(".account-menu__email");
    expect(email).toContain("overflow-wrap: anywhere");

    const item = ruleBody(".account-menu__item");
    expect(item).toContain("min-height: 38px");
    expect(ruleBody(".account-menu__item:focus-visible")).toContain("outline");
  });

  test("sign-in card and form controls are touch-friendly", () => {
    expect(ruleBody(".account-auth-shell")).toContain("max-width: 460px");
    expect(ruleBody(".account-auth-card")).toContain("display: flex");
    expect(ruleBody(".account-auth-title")).toContain("clamp(");
    expect(ruleBody(".account-button--block")).toContain("width: 100%");
    expect(ruleBody(".account-actions-row")).toContain("flex-wrap: wrap");
    expect(ruleBody(".account-devlink a")).toContain("overflow-wrap: anywhere");
    expect(ruleBody("a.home-button")).toContain("text-decoration: none");
    const googleButton = ruleBody(".account-google-button");
    expect(googleButton).toContain("min-height: 50px");
    expect(googleButton).toContain("background: var(--home-surface)");
    expect(googleButton).toContain("color: var(--home-text)");
    expect(ruleBody(".account-google-mark")).toContain("width: 20px");
    const divider = ruleBody(".account-auth-divider");
    expect(divider).toContain("display: flex");
    expect(ruleBody(".account-auth-divider::before,\n.account-auth-divider::after")).toContain(
      "background: var(--home-border)"
    );
  });

  test("dashboard rooms wrap actions, truncate names, and fit 375px", () => {
    expect(ruleBody(".dashboard-shell")).toContain("max-width: 860px");
    const room = ruleBody(".dashboard-room");
    expect(room).toContain("border-radius: 16px");
    expect(room).toContain("display: flex");
    const main = ruleBody(".dashboard-room__main");
    expect(main).toContain("min-width: 0");
    const open = ruleBody(".dashboard-room__open");
    expect(open).toContain("min-width: 0");
    const name = ruleBody(".dashboard-room__name");
    expect(name).toContain("overflow: hidden");
    expect(name).toContain("text-overflow: ellipsis");
    expect(name).toContain("white-space: nowrap");
    const actions = ruleBody(".dashboard-room__actions");
    expect(actions).toContain("flex-wrap: wrap");
    const action = ruleBody(".dashboard-action");
    expect(action).toContain("min-height: 36px");
    expect(action).toContain("touch-action: manipulation");
    expect(ruleBody(".dashboard-action:focus-visible")).toContain("outline");
    expect(ruleBody(".dashboard-copy-url")).toContain("overflow-wrap: anywhere");
    expect(ruleBody(".dashboard-confirm")).toContain("flex-direction: column");
    expect(ruleBody(".dashboard-confirm__actions")).toContain("flex-wrap: wrap");
    expect(ruleBody(".dashboard-error__text")).toContain("overflow-wrap: anywhere");

    const narrow = blockAfter("@media (max-width: 560px)");
    expect(narrow).toContain(".dashboard-new-row");
    expect(ruleBody(".dashboard-new-row", narrow)).toContain("flex-direction: column");
    expect(ruleBody(".dashboard-action", narrow)).toContain("flex: 1 1 auto");
    expect(ruleBody(".home-topbar", narrow)).toContain("flex-wrap: wrap");
    expect(ruleBody(".account-menu__name", narrow)).toContain("max-width: 96px");
    expect(narrow).toContain(".home-topbar,\n  .dashboard-topbar {\n    position: relative;");
    expect(ruleBody(".account-menu", narrow)).toContain("position: static");
    expect(ruleBody(".account-menu__popover", narrow)).toContain(
      "width: min(250px, calc(100vw - 28px))"
    );
  });

  test("dashboard skeleton and popover respect reduced motion", () => {
    expect(ruleBody(".dashboard-skeleton__row")).toContain("animation:");
    const reduced = blockAfter("@media (prefers-reduced-motion: reduce)");
    expect(reduced).toContain(".account-menu__popover");
    expect(reduced).toContain(".dashboard-skeleton__row");
    expect(reduced).toContain("animation: none");
  });

  test("dark mode tokens override light defaults", () => {
    const dark = blockAfter("@media (prefers-color-scheme: dark)");
    expect(dark).toContain("--account-warn-soft");
    expect(dark).toContain("--account-skeleton-a");
    expect(css).toContain("var(--home-surface)");
    expect(css).toContain("var(--home-text)");
  });
});
