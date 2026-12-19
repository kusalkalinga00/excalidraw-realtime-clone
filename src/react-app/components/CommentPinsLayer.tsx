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
  <div className="excal-client-comments__pins">
    {pins.map((pin) => (
      <button
        key={pin.id}
        type="button"
        data-comment-pin="true"
        data-thread-id={pin.id}
        className={`excal-client-comments__pin${
          pin.active ? " excal-client-comments__pin--active" : ""
        }${pin.resolved ? " excal-client-comments__pin--resolved" : ""}`}
        style={{ left: `${pin.x}px`, top: `${pin.y}px` }}
        aria-label={pin.label}
        aria-haspopup="dialog"
        aria-expanded={pin.active}
        title={pin.label}
        onClick={(event) => onPinClick(pin.id, event.currentTarget)}
      >
        <span className="excal-client-comments__pin-face" aria-hidden="true">
          <span className="excal-client-comments__pin-initial">
            {pin.initial}
          </span>
          <span className="excal-client-comments__pin-count">{pin.count}</span>
        </span>
      </button>
    ))}
    {draft ? (
      <div
        className="excal-client-comments__draft-pin"
        data-comment-draft-pin="true"
        style={{ left: `${draft.x}px`, top: `${draft.y}px` }}
        aria-hidden="true"
      >
        <span className="excal-client-comments__draft-dot" />
      </div>
    ) : null}
  </div>
);

export default CommentPinsLayer;
