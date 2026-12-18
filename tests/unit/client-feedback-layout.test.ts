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
  const start = css.indexOf("@media (max-width: 940px)");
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
  test("desktop badge is passive and pinned to the top-left gap", () => {
    const badge = ruleBody(".excal-client-status");
    expect(badge).toContain("position: fixed");
    expect(badge).toContain("top: 12px");
    expect(badge).toContain("left: 62px");
    expect(badge).toContain("pointer-events: none");
  });

  test("narrow viewports move the badge above the toolbar and lift toasts", () => {
    expect(narrowBlock.length).toBeGreaterThan(0);
    const badge = ruleBody(".excal-client-status", narrowBlock);
    expect(badge).toContain("top: 2px");
    expect(badge).toContain("left: 8px");
    const notices = ruleBody(".excal-client-notices", narrowBlock);
    expect(notices).toContain("bottom: 64px");
  });

  test("notice cards stay interactive while the container ignores pointer events", () => {
    expect(ruleBody(".excal-client-notices")).toContain("pointer-events: none");
    expect(ruleBody(".excal-client-notice")).toContain("pointer-events: auto");
  });
});
