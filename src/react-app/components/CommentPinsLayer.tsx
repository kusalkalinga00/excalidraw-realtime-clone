import { cn } from "@/lib/utils";

export interface CommentPinView {
  id: string;
  x: number;
  y: number;
  initial: string;
  count: number;
  active: boolean;
  resolved: boolean;
  label: string;
}

export interface CommentPinsLayerProps {
  pins: readonly CommentPinView[];
  draft: { x: number; y: number } | null;
  onPinClick: (threadId: string, button: HTMLButtonElement) => void;
}

/**
 * Fixed, click-through overlay above the canvas holding comment pins and the
 * draft pin. Coordinates are viewport (client) pixels recomputed from the
 * live Excalidraw appState + scene on every rAF-throttled change tick; only
 * the pin buttons themselves accept pointer events.
 */
const CommentPinsLayer = ({
  pins,
  draft,
  onPinClick,
}: CommentPinsLayerProps) => (
  <div className="pointer-events-none fixed inset-0 z-[21] overflow-hidden">
    {pins.map((pin) => (
      <button
        key={pin.id}
        type="button"
        data-comment-pin="true"
        data-thread-id={pin.id}
        data-active={pin.active ? "true" : undefined}
        data-resolved={pin.resolved ? "true" : undefined}
        className="group pointer-events-auto absolute inline-flex -translate-x-1/2 -translate-y-[calc(100%+7px)] cursor-pointer touch-manipulation rounded-full border-0 bg-transparent p-0 outline-none"
        style={{ left: `${pin.x}px`, top: `${pin.y}px` }}
        aria-label={pin.label}
        aria-haspopup="dialog"
        aria-expanded={pin.active}
        title={pin.label}
        onClick={(event) => onPinClick(pin.id, event.currentTarget)}
      >
        <span
          className={cn(
            "relative inline-flex h-8 min-w-8 items-center justify-center gap-1 rounded-full rounded-bl-[5px] border-2 border-white px-1.5 text-xs leading-none font-semibold shadow-lg transition-transform group-hover:-translate-y-0.5 group-focus-visible:ring-[3px] group-focus-visible:ring-ring group-focus-visible:ring-offset-2 group-focus-visible:ring-offset-background motion-reduce:transition-none",
            pin.resolved
              ? "bg-slate-400 text-slate-950"
              : "bg-amber-400 text-neutral-950",
            pin.active &&
              (pin.resolved
                ? "ring-2 ring-white dark:ring-neutral-900"
                : "bg-amber-500 ring-2 ring-white dark:ring-neutral-900")
          )}
          aria-hidden="true"
        >
          <span className="inline-block max-w-[1.1em] overflow-hidden">
            {pin.initial}
          </span>
          <span className="text-[11px] font-bold">{pin.count}</span>
          <span
            className={cn(
              "absolute -bottom-[7px] left-1/2 h-0 w-0 -translate-x-1/2 border-x-[5px] border-t-[7px] border-x-transparent",
              pin.resolved
                ? "border-t-slate-400"
                : pin.active
                  ? "border-t-amber-500"
                  : "border-t-amber-400"
            )}
          />
        </span>
      </button>
    ))}
    {draft ? (
      <div
        className="pointer-events-none absolute flex size-7 -translate-x-1/2 -translate-y-1/2 items-center justify-center"
        data-comment-draft-pin="true"
        style={{ left: `${draft.x}px`, top: `${draft.y}px` }}
        aria-hidden="true"
      >
        <span className="block size-3.5 rounded-full border-2 border-white bg-amber-400 shadow-[0_0_0_4px_rgba(251,191,36,0.3)] motion-safe:animate-pulse motion-reduce:animate-none" />
      </div>
    ) : null}
  </div>
);

export default CommentPinsLayer;
