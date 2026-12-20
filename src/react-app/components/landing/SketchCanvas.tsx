const SketchCanvas = () => (
  <div className="relative mx-auto w-full max-w-[540px]">
    <div
      className="absolute inset-x-5 top-7 bottom-2 rotate-2 rounded-[30px] bg-ink-violet-soft"
      aria-hidden="true"
    />
    <svg
      viewBox="0 0 560 440"
      aria-hidden="true"
      focusable="false"
      className="relative h-auto w-full drop-shadow-[0_22px_36px_rgba(28,25,23,0.12)] dark:drop-shadow-[0_22px_36px_rgba(0,0,0,0.45)]"
    >
      <defs>
        <pattern
          id="landing-canvas-dots"
          width="20"
          height="20"
          patternUnits="userSpaceOnUse"
        >
          <circle cx="2" cy="2" r="1.3" className="fill-paper-dot" />
        </pattern>
        <clipPath id="landing-canvas-clip">
          <rect x="26" y="20" width="508" height="400" rx="26" />
        </clipPath>
      </defs>

      <g transform="rotate(-0.6 280 220)">
        <rect
          x="26"
          y="20"
          width="508"
          height="400"
          rx="26"
          className="fill-card stroke-border"
          strokeWidth="2.5"
        />
        <g clipPath="url(#landing-canvas-clip)">
          <rect
            x="26"
            y="20"
            width="508"
            height="400"
            fill="url(#landing-canvas-dots)"
          />
        </g>

        {/* Room status pill */}
        <g transform="translate(52 44)">
          <rect
            x="0"
            y="0"
            width="186"
            height="34"
            rx="17"
            className="fill-muted stroke-border"
            strokeWidth="2"
          />
          <circle cx="18" cy="17" r="5" className="fill-live" />
          <text
            x="32"
            y="22"
            className="fill-muted-foreground text-[14px] font-medium"
          >
            room-42 · live
          </text>
        </g>

        {/* Sketched card on the left */}
        <g transform="translate(62 132) rotate(-1.5)">
          <rect
            x="0"
            y="0"
            width="176"
            height="112"
            rx="16"
            className="fill-card stroke-ink-violet"
            strokeWidth="3"
          />
          <rect
            x="5.5"
            y="5.5"
            width="165"
            height="101"
            rx="12"
            className="fill-none stroke-ink-violet"
            strokeOpacity="0.35"
            strokeWidth="1.5"
          />
          <path
            d="M 24 36 C 48 28 70 42 94 34 C 112 28 130 38 152 32"
            className="fill-none stroke-ink-violet"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <path
            d="M 24 62 C 42 56 60 66 80 60 C 96 55 112 64 128 58"
            className="fill-none stroke-muted-foreground"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
          <path
            d="M 24 86 C 40 80 58 90 78 84"
            className="fill-none stroke-muted-foreground"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </g>

        {/* Sticky note with a slow bob */}
        <g className="landing-float">
          <g transform="translate(344 96) rotate(-5)">
            <rect
              x="0"
              y="0"
              width="162"
              height="158"
              rx="8"
              className="fill-sticky stroke-sticky-ink"
              strokeWidth="2.5"
            />
            <path
              d="M 162 126 L 162 158 L 130 158 Z"
              className="fill-highlight stroke-sticky-ink"
              strokeWidth="2.5"
              strokeLinejoin="round"
            />
            <rect
              x="46"
              y="-12"
              width="70"
              height="22"
              rx="3"
              className="fill-highlight stroke-sticky-ink"
              strokeOpacity="0.35"
              strokeWidth="1.5"
              transform="rotate(2 81 0)"
            />
            <text
              x="22"
              y="78"
              className="fill-sticky-ink font-hand text-[34px]"
            >
              ship it!
            </text>
            <path
              d="M 22 104 C 46 96 66 110 92 102 C 108 97 122 104 138 100"
              className="fill-none stroke-sticky-ink"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
            <path
              d="M 22 128 C 42 122 60 134 86 126"
              className="fill-none stroke-sticky-ink"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          </g>
        </g>

        {/* Rough checked circle */}
        <g transform="translate(88 300)">
          <path
            d="M 58 4 C 88 2 110 24 108 52 C 106 80 82 98 52 96 C 24 94 4 72 6 44 C 8 20 28 6 58 4 Z"
            className="fill-ink-violet-soft stroke-ink-violet"
            strokeWidth="3"
          />
          <path
            d="M 62 8 C 90 8 106 28 104 54 C 102 78 82 92 54 92"
            className="fill-none stroke-ink-violet"
            strokeOpacity="0.4"
            strokeWidth="1.5"
          />
          <path
            d="M 34 50 L 50 66 L 82 30"
            className="fill-none stroke-ink-violet"
            strokeWidth="4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </g>

        {/* Connecting arrow */}
        <path
          d="M 250 186 C 276 172 298 188 322 196"
          className="fill-none stroke-foreground"
          strokeOpacity="0.65"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray="8 9"
        />
        <path
          d="M 322 196 L 304 184 M 322 196 L 303 205"
          className="fill-none stroke-foreground"
          strokeOpacity="0.65"
          strokeWidth="2.5"
          strokeLinecap="round"
        />

        {/* Sparkles */}
        <g className="landing-twinkle">
          <path
            d="M 286 66 C 288 76 291 79 301 81 C 291 83 288 86 286 96 C 284 86 281 83 271 81 C 281 79 284 76 286 66 Z"
            className="fill-highlight stroke-highlight-ink"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </g>
        <g className="landing-twinkle" style={{ animationDelay: "1.4s" }}>
          <path
            d="M 500 292 C 502 300 504 302 512 304 C 504 306 502 308 500 316 C 498 308 496 306 488 304 C 496 302 498 300 500 292 Z"
            className="fill-ink-violet-soft stroke-ink-violet"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </g>
        <g className="landing-twinkle" style={{ animationDelay: "2.3s" }}>
          <path
            d="M 52 250 C 54 257 56 259 63 261 C 56 263 54 265 52 272 C 50 265 48 263 41 261 C 48 259 50 257 52 250 Z"
            className="fill-highlight stroke-highlight-ink"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
        </g>

        {/* Collaborator cursors */}
        <g className="landing-cursor landing-cursor--1">
          <g transform="translate(212 154)">
            <path
              d="M 0 0 L 0 23 L 6 17.5 L 10.5 27 L 15 25 L 10.5 16 L 18 15.5 Z"
              className="fill-cursor-1 stroke-white"
              strokeWidth="2"
              strokeLinejoin="round"
            />
            <rect
              x="16"
              y="18"
              width="48"
              height="25"
              rx="12.5"
              className="fill-cursor-1"
            />
            <text
              x="40"
              y="35"
              textAnchor="middle"
              className="fill-white text-[14px] font-semibold"
            >
              Mira
            </text>
          </g>
        </g>

        <g className="landing-cursor landing-cursor--2">
          <g transform="translate(332 302)">
            <path
              d="M 0 0 L 0 23 L 6 17.5 L 10.5 27 L 15 25 L 10.5 16 L 18 15.5 Z"
              className="fill-cursor-2 stroke-white"
              strokeWidth="2"
              strokeLinejoin="round"
            />
            <rect
              x="16"
              y="18"
              width="48"
              height="25"
              rx="12.5"
              className="fill-cursor-2"
            />
            <text
              x="40"
              y="35"
              textAnchor="middle"
              className="fill-white text-[14px] font-semibold"
            >
              Theo
            </text>
          </g>
        </g>

        <g className="landing-cursor landing-cursor--3">
          <g transform="translate(404 214)">
            <path
              d="M 0 0 L 0 23 L 6 17.5 L 10.5 27 L 15 25 L 10.5 16 L 18 15.5 Z"
              className="fill-cursor-3 stroke-white"
              strokeWidth="2"
              strokeLinejoin="round"
            />
            <rect
              x="16"
              y="18"
              width="48"
              height="25"
              rx="12.5"
              className="fill-cursor-3"
            />
            <text
              x="40"
              y="35"
              textAnchor="middle"
              className="fill-white text-[14px] font-semibold"
            >
              June
            </text>
          </g>
        </g>
      </g>
    </svg>
  </div>
);

export default SketchCanvas;
