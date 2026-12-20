import type { ReactNode } from "react";

const Doodle = ({ children }: { children: ReactNode }) => (
  <div className="relative mx-auto w-full max-w-[400px]">
    <div
      className="absolute inset-x-6 top-7 bottom-0 rotate-2 rounded-[28px] bg-ink-violet-soft"
      aria-hidden="true"
    />
    <div className="landing-doodle-paper relative rounded-[26px] border border-border/80 bg-card p-3 shadow-[0_18px_44px_-34px_rgba(28,25,23,0.5)] dark:shadow-none sm:p-4">
      <svg
        viewBox="0 0 360 240"
        aria-hidden="true"
        focusable="false"
        className="h-auto w-full"
      >
        {children}
      </svg>
    </div>
  </div>
);

const Pointer = ({
  x,
  y,
  name,
  colorClass,
}: {
  x: number;
  y: number;
  name: string;
  colorClass: string;
}) => (
  <g transform={`translate(${x} ${y})`}>
    <path
      d="M 0 0 L 0 21 L 5.5 16 L 9.5 24.5 L 13.5 22.7 L 9.5 14.5 L 16.5 14 Z"
      className={`${colorClass} stroke-white`}
      strokeWidth="1.8"
      strokeLinejoin="round"
    />
    <rect
      x="15"
      y="17"
      width="46"
      height="23"
      rx="11.5"
      className={colorClass}
    />
    <text
      x="38"
      y="33"
      textAnchor="middle"
      className="fill-white text-[13px] font-semibold"
    >
      {name}
    </text>
  </g>
);

export const CollabDoodle = () => (
  <Doodle>
    <rect
      x="36"
      y="32"
      width="288"
      height="176"
      rx="18"
      className="fill-background stroke-border"
      strokeWidth="2.5"
    />
    <rect
      x="44"
      y="40"
      width="272"
      height="160"
      rx="14"
      className="fill-none stroke-border"
      strokeWidth="1.5"
      strokeDasharray="4 6"
    />
    <circle
      cx="98"
      cy="84"
      r="19"
      className="fill-highlight stroke-foreground"
      strokeWidth="2.5"
    />
    <path
      d="M 78 158 C 96 120 124 112 150 140 C 168 160 194 152 212 124 C 224 106 246 106 266 126"
      className="fill-none stroke-ink-violet"
      strokeWidth="3.5"
      strokeLinecap="round"
    />
    <path
      d="M 270 66 C 272 74 274 76 282 78 C 274 80 272 82 270 90 C 268 82 266 80 258 78 C 266 76 268 74 270 66 Z"
      className="fill-highlight stroke-highlight-ink"
      strokeWidth="1.5"
      strokeLinejoin="round"
    />
    <g className="landing-cursor landing-cursor--1">
      <Pointer x={128} y={94} name="Mira" colorClass="fill-cursor-1" />
    </g>
    <g className="landing-cursor landing-cursor--2">
      <Pointer x={224} y={136} name="Theo" colorClass="fill-cursor-2" />
    </g>
    <g className="landing-cursor landing-cursor--3">
      <Pointer x={72} y={158} name="June" colorClass="fill-cursor-3" />
    </g>
  </Doodle>
);

export const ShareLinksDoodle = () => (
  <Doodle>
    <rect
      x="44"
      y="46"
      width="272"
      height="152"
      rx="20"
      className="fill-background stroke-border"
      strokeWidth="2.5"
    />
    <rect
      x="68"
      y="74"
      width="224"
      height="38"
      rx="19"
      className="fill-muted stroke-border"
      strokeWidth="2"
    />
    <g transform="translate(82 84) rotate(-35 16 5.5)">
      <rect
        x="0"
        y="0"
        width="21"
        height="11"
        rx="5.5"
        className="fill-none stroke-ink-violet"
        strokeWidth="2.5"
      />
      <rect
        x="11"
        y="0"
        width="21"
        height="11"
        rx="5.5"
        className="fill-none stroke-ink-violet"
        strokeWidth="2.5"
      />
    </g>
    <text x="124" y="98" className="fill-foreground text-[14px] font-medium">
      room.link/desk-7
    </text>
    <rect
      x="68"
      y="130"
      width="104"
      height="34"
      rx="17"
      className="fill-highlight stroke-highlight-ink"
      strokeWidth="2"
    />
    <text
      x="120"
      y="152"
      textAnchor="middle"
      className="fill-highlight-ink text-[13px] font-semibold"
    >
      View link
    </text>
    <rect
      x="184"
      y="130"
      width="104"
      height="34"
      rx="17"
      className="fill-ink-violet-soft stroke-ink-violet"
      strokeWidth="2"
    />
    <text
      x="236"
      y="152"
      textAnchor="middle"
      className="fill-foreground text-[13px] font-semibold"
    >
      Edit link
    </text>
    <g transform="translate(270 24) rotate(6)">
      <rect
        x="0"
        y="18"
        width="44"
        height="35"
        rx="8"
        className="fill-sticky stroke-sticky-ink"
        strokeWidth="2.5"
      />
      <path
        d="M 10 18 V 10 C 10 0 34 0 34 10 V 18"
        className="fill-none stroke-sticky-ink"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <circle cx="22" cy="33" r="4" className="fill-sticky-ink" />
      <path
        d="M 22 36 V 44"
        className="stroke-sticky-ink"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </g>
  </Doodle>
);

export const HistoryDoodle = () => (
  <Doodle>
    <g transform="translate(34 70) rotate(-5)">
      <rect
        width="156"
        height="112"
        rx="14"
        className="fill-muted stroke-border"
        strokeWidth="2"
      />
    </g>
    <g transform="translate(50 58) rotate(-2)">
      <rect
        width="164"
        height="120"
        rx="14"
        className="fill-card stroke-border"
        strokeWidth="2.5"
      />
    </g>
    <g transform="translate(70 46)">
      <rect
        width="190"
        height="136"
        rx="16"
        className="fill-card stroke-ink-violet"
        strokeWidth="2.5"
      />
      <text
        x="18"
        y="32"
        className="fill-ink-violet text-[13px] font-semibold tracking-wide uppercase"
      >
        Snapshot 3
      </text>
      <path
        d="M 18 56 C 50 48 82 62 116 54 C 134 50 150 56 170 53"
        className="fill-none stroke-foreground"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M 18 78 C 46 72 72 84 102 76"
        className="fill-none stroke-muted-foreground"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <rect
        x="18"
        y="94"
        width="92"
        height="27"
        rx="13.5"
        className="fill-highlight stroke-highlight-ink"
        strokeWidth="2"
      />
      <text
        x="64"
        y="112"
        textAnchor="middle"
        className="fill-highlight-ink text-[12px] font-semibold"
      >
        Restore
      </text>
    </g>
    <g transform="translate(276 38)">
      <circle
        cx="26"
        cy="26"
        r="25"
        className="fill-highlight stroke-foreground"
        strokeWidth="2.5"
      />
      <path
        d="M 26 12 L 26 27 L 37 33"
        className="fill-none stroke-foreground"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>
    <path
      d="M 286 152 C 302 140 316 142 328 154"
      className="fill-none stroke-ink-violet"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeDasharray="6 7"
    />
    <path
      d="M 328 154 L 316 153 M 328 154 L 321 143"
      className="fill-none stroke-ink-violet"
      strokeWidth="2.5"
      strokeLinecap="round"
    />
  </Doodle>
);

export const CommentsDoodle = () => (
  <Doodle>
    <path
      d="M 52 118 C 44 76 84 42 138 48 C 178 42 228 60 234 106 C 240 150 204 188 150 182 C 104 192 60 164 52 118 Z"
      className="fill-ink-violet-soft stroke-ink-violet"
      strokeWidth="3"
    />
    <g transform="translate(206 44)">
      <path
        d="M 18 36 V 56"
        className="stroke-foreground"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <circle
        cx="18"
        cy="18"
        r="17"
        className="fill-highlight stroke-foreground"
        strokeWidth="2.5"
      />
      <circle cx="18" cy="18" r="5" className="fill-foreground" />
    </g>
    <g transform="translate(94 78)">
      <path
        d="M 14 4 H 158 C 168 4 174 12 174 22 V 74 C 174 84 166 92 156 92 H 66 L 44 114 L 46 92 H 14 C 6 92 0 84 0 74 V 22 C 0 12 6 4 14 4 Z"
        className="fill-card stroke-foreground"
        strokeWidth="2.5"
        strokeLinejoin="round"
      />
      <circle cx="30" cy="30" r="11" className="fill-cursor-1" />
      <text
        x="30"
        y="34.5"
        textAnchor="middle"
        className="fill-white text-[12px] font-semibold"
      >
        M
      </text>
      <text x="49" y="35" className="fill-foreground text-[13px] font-semibold">
        Mira
      </text>
      <path
        d="M 28 56 C 58 50 92 58 128 54"
        className="fill-none stroke-muted-foreground"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M 28 74 C 50 70 70 76 96 73"
        className="fill-none stroke-muted-foreground"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
    </g>
    <circle cx="56" cy="190" r="6" className="fill-sticky stroke-sticky-ink" strokeWidth="2" />
  </Doodle>
);

export const PresentationsDoodle = () => (
  <Doodle>
    <g transform="translate(228 26) rotate(4)">
      <rect
        width="104"
        height="68"
        rx="10"
        className="fill-muted stroke-border"
        strokeWidth="2"
      />
    </g>
    <g transform="translate(42 42) rotate(-1.5)">
      <rect
        width="228"
        height="132"
        rx="14"
        className="fill-card stroke-ink-violet"
        strokeWidth="2.5"
      />
      <rect
        x="10"
        y="10"
        width="208"
        height="112"
        rx="9"
        className="fill-none stroke-border"
        strokeWidth="1.5"
        strokeDasharray="4 6"
      />
      <path
        d="M 28 36 C 54 30 78 40 104 34"
        className="fill-none stroke-foreground"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <rect
        x="30"
        y="78"
        width="24"
        height="40"
        rx="4"
        className="fill-highlight stroke-highlight-ink"
        strokeWidth="2"
      />
      <rect
        x="64"
        y="62"
        width="24"
        height="56"
        rx="4"
        className="fill-ink-violet-soft stroke-ink-violet"
        strokeWidth="2"
      />
      <rect
        x="98"
        y="48"
        width="24"
        height="70"
        rx="4"
        className="fill-sticky stroke-sticky-ink"
        strokeWidth="2"
      />
      <path
        d="M 142 98 L 162 78 L 178 88 L 202 60"
        className="fill-none stroke-ink-violet"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M 202 60 L 188 62 M 202 60 L 200 74"
        className="fill-none stroke-ink-violet"
        strokeWidth="3"
        strokeLinecap="round"
      />
    </g>
    <g transform="translate(268 142)">
      <circle
        cx="26"
        cy="26"
        r="26"
        className="fill-highlight stroke-foreground"
        strokeWidth="2.5"
      />
      <path d="M 19 15 L 37 26 L 19 37 Z" className="fill-foreground" />
    </g>
    <g transform="translate(42 184)">
      <rect
        width="104"
        height="30"
        rx="8"
        className="fill-card stroke-foreground"
        strokeWidth="2.5"
      />
      <text
        x="52"
        y="20"
        textAnchor="middle"
        className="fill-foreground text-[13px] font-semibold"
      >
        PDF export
      </text>
    </g>
  </Doodle>
);

export const AccountsDoodle = () => (
  <Doodle>
    <g transform="translate(46 44)">
      <rect
        width="268"
        height="158"
        rx="16"
        className="fill-background stroke-border"
        strokeWidth="2.5"
      />
      <path d="M 0 34 H 268" className="stroke-border" strokeWidth="2" />
      <circle cx="20" cy="17" r="4" className="fill-cursor-2" />
      <circle
        cx="34"
        cy="17"
        r="4"
        className="fill-highlight stroke-foreground"
        strokeWidth="1.5"
      />
      <circle cx="48" cy="17" r="4" className="fill-cursor-3" />
      <circle
        cx="42"
        cy="76"
        r="22"
        className="fill-ink-violet-soft stroke-ink-violet"
        strokeWidth="2.5"
      />
      <circle cx="42" cy="70" r="7" className="fill-ink-violet" />
      <path
        d="M 28 90 C 32 80 52 80 56 90"
        className="fill-none stroke-ink-violet"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <path
        d="M 78 66 C 98 60 118 68 134 63"
        className="fill-none stroke-foreground"
        strokeWidth="3"
        strokeLinecap="round"
      />
      <path
        d="M 78 84 C 92 80 108 86 122 82"
        className="fill-none stroke-muted-foreground"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      <rect
        x="158"
        y="54"
        width="42"
        height="42"
        rx="9"
        className="fill-highlight stroke-highlight-ink"
        strokeWidth="2"
      />
      <rect
        x="208"
        y="54"
        width="42"
        height="42"
        rx="9"
        className="fill-background stroke-border"
        strokeWidth="2"
      />
      <rect
        x="158"
        y="104"
        width="42"
        height="38"
        rx="9"
        className="fill-background stroke-border"
        strokeWidth="2"
      />
      <rect
        x="208"
        y="104"
        width="42"
        height="38"
        rx="9"
        className="fill-ink-violet-soft stroke-ink-violet"
        strokeWidth="2"
      />
      <path
        d="M 170 75 L 177 82 L 190 66"
        className="fill-none stroke-highlight-ink"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </g>
    <path
      d="M 300 214 C 312 204 326 206 336 216"
      className="fill-none stroke-ink-violet"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeDasharray="6 7"
    />
  </Doodle>
);
