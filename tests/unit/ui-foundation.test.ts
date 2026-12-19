import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { cn } from "@/lib/utils";

describe("shadcn foundation", () => {
  test("resolves the @/* alias in bun test and merges Tailwind classes", () => {
    expect(cn("px-2 text-sm", "px-4")).toBe("text-sm px-4");
    expect(cn("flex", undefined, null, "gap-2")).toBe("flex gap-2");
  });

  test("components.json points at the react-app tree", () => {
    const config = JSON.parse(
      readFileSync(new URL("../../components.json", import.meta.url), "utf8")
    );
    expect(config.tailwind.css).toBe("src/react-app/index.css");
    expect(config.tailwind.baseColor).toBe("neutral");
    expect(config.tailwind.cssVariables).toBe(true);
    expect(config.aliases).toEqual({
      components: "@/components",
      utils: "@/lib/utils",
      ui: "@/components/ui",
      lib: "@/lib",
      hooks: "@/hooks",
    });
  });

  test("global stylesheet defines the Tailwind import, dark variant and theme tokens", () => {
    const css = readFileSync(
      new URL("../../src/react-app/index.css", import.meta.url),
      "utf8"
    );
    expect(css).toContain('@import "tailwindcss";');
    expect(css).toContain('@import "tw-animate-css";');
    expect(css).toContain("@custom-variant dark (&:is(.dark *));");
    expect(css).toContain("@theme inline");
    expect(css).toContain("--color-background: var(--background);");
    expect(css).toContain("--color-sidebar-ring: var(--sidebar-ring);");
    expect(css).toContain(":root {");
    expect(css).toContain(".dark {");
    expect(css).toContain("--radius:");
  });
});
