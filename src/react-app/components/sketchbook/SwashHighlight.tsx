import type { ReactNode } from "react";

const SwashHighlight = ({ children }: { children: ReactNode }) => (
  <span className="relative inline-block px-2 whitespace-nowrap">
    <svg
      viewBox="0 0 320 90"
      preserveAspectRatio="none"
      aria-hidden="true"
      focusable="false"
      className="absolute inset-x-0 top-1/2 z-0 h-[1.18em] w-full -translate-y-1/2 -rotate-1 text-highlight"
    >
      <path
        d="M 12 26 C 62 12 136 16 198 10 C 244 6 286 12 310 22 L 304 68 C 264 80 212 82 158 78 C 104 74 54 80 16 70 Z"
        fill="currentColor"
      />
    </svg>
    <span className="relative z-10 text-highlight-ink">{children}</span>
  </span>
);

export default SwashHighlight;
