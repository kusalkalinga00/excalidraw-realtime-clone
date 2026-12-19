import { cn } from "@/lib/utils";

export interface BrandMarkProps {
  className?: string;
}

const BrandMark = ({ className }: BrandMarkProps) => (
  <svg
    className={cn(
      "h-9 w-9 shrink-0 rounded-[10px] shadow-lg shadow-indigo-600/25 max-sm:h-8 max-sm:w-8",
      className
    )}
    viewBox="0 0 64 64"
    aria-hidden="true"
    focusable="false"
  >
    <defs>
      <linearGradient id="brand-mark-gradient" x1="8" y1="6" x2="56" y2="58">
        <stop offset="0" stopColor="#6366f1" />
        <stop offset="1" stopColor="#7c3aed" />
      </linearGradient>
    </defs>
    <rect width="64" height="64" rx="16" fill="url(#brand-mark-gradient)" />
    <g transform="rotate(45 32 32)">
      <rect x="24" y="9" width="16" height="7" rx="2.5" fill="#fbbf24" />
      <rect x="24" y="15" width="16" height="27" rx="1.5" fill="#ffffff" />
      <rect x="27" y="16" width="3" height="25" rx="1.5" fill="#c7d2fe" />
      <polygon points="24,42 40,42 32,54" fill="#fde68a" />
      <polygon points="28.6,49 35.4,49 32,54" fill="#1e1b4b" />
    </g>
  </svg>
);

export default BrandMark;
