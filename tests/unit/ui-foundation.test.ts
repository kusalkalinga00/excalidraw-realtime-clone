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
    expect(css).toContain("--z-index-overlay: 1100;");
    expect(css).toContain("--z-index-popover: 1110;");
    expect(css).toContain("--z-index-tooltip: 1120;");
    expect(css).toContain("all: revert-layer;");
    expect(css).toContain("line-height: normal;");
  });

  test("Radix portal primitives use the app z-index tokens", () => {
    const readUi = (name: string) =>
      readFileSync(
        new URL(`../../src/react-app/components/ui/${name}`, import.meta.url),
        "utf8"
      );
    for (const file of ["dialog.tsx", "alert-dialog.tsx", "sheet.tsx"]) {
      expect(readUi(file)).toContain("z-[var(--z-index-overlay)]");
      expect(readUi(file)).not.toContain("z-50");
    }
    for (const file of ["dropdown-menu.tsx", "popover.tsx"]) {
      expect(readUi(file)).toContain("z-[var(--z-index-popover)]");
      expect(readUi(file)).not.toContain("z-50");
    }
    expect(readUi("tooltip.tsx")).toContain("z-[var(--z-index-tooltip)]");
    expect(readUi("tooltip.tsx")).not.toContain("z-50");
    expect(readUi("sonner.tsx")).toContain('from "@/theme-context"');
    expect(readUi("sonner.tsx")).not.toContain("next-themes");
    expect(readUi("button.tsx")).toContain('from "@/lib/utils"');
    expect(readUi("button.tsx")).not.toContain('from "cn"');
  });

  test("ThemeProvider follows prefers-color-scheme and toggles the dark class once", () => {
    const themeContext = readFileSync(
      new URL("../../src/react-app/theme-context.ts", import.meta.url),
      "utf8"
    );
    expect(themeContext).toContain('"(prefers-color-scheme: dark)"');
    expect(themeContext).toContain('export type Theme = "light" | "dark"');
    expect(themeContext).toContain(
      'export type ThemePreference = Theme | "system"'
    );
    expect(themeContext).toContain("excalidraw-theme-preference");
    expect(themeContext).toContain("export const useTheme");
    expect(themeContext).toContain("export const useThemePreference");
    expect(themeContext).toContain('classList.toggle("dark"');
    expect(themeContext).toContain('addEventListener("change"');

    const provider = readFileSync(
      new URL(
        "../../src/react-app/components/ThemeProvider.tsx",
        import.meta.url
      ),
      "utf8"
    );
    expect(provider).toContain("subscribeToSystemTheme");
    expect(provider).toContain("ThemeContext.Provider");
    expect(provider).toContain("ThemePreferenceContext.Provider");

    const main = readFileSync(
      new URL("../../src/react-app/main.tsx", import.meta.url),
      "utf8"
    );
    expect(main).toContain('import "./index.css";');
    expect(main).toContain("<ThemeProvider>");
  });
});
