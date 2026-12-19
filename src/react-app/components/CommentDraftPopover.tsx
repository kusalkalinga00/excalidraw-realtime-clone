import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import {
  MAX_COMMENT_BODY_LENGTH,
  type CommentThread,
} from "../comments-api";
import {
  countCommentCodePoints,
  mapCommentsError,
  validateCommentBodyInput,
  type Point,
} from "../comments-ui";
import {
  popoverPositionStyle,
  trapTabKey,
  usePopoverPosition,
} from "./comments-popover";
import "./client-feedback.css";

export interface CommentDraftPopoverProps {
  /** Viewport (client) position of the draft pin. */
  anchorPosition: Point;
  authorName: string;
  onCreate: (body: string) => Promise<CommentThread>;
  onCreated: (thread: CommentThread) => void;
  onCancel: () => void;
}

/**
 * Composer popover opened after clicking the canvas in comment mode. Posts
 * the trimmed body (Cmd/Ctrl+Enter also submits); Escape cancels the draft.
 */
const CommentDraftPopover = ({
  anchorPosition,
  authorName,
  onCreate,
  onCreated,
  onCancel,
}: CommentDraftPopoverProps) => {
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const mountedRef = useRef(true);
  const busyRef = useRef(false);

  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const inputId = `${baseId}-input`;
  const hintId = `${baseId}-hint`;
  const errorId = `${baseId}-error`;

  const position = usePopoverPosition(containerRef, anchorPosition, {
    width: 340,
    height: 260,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      textareaRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const submit = async () => {
    if (busyRef.current) {
      return;
    }
    const validation = validateCommentBodyInput(body);
    if (!validation.ok) {
      setError(validation.error);
      textareaRef.current?.focus();
      return;
    }
    setError(null);
    busyRef.current = true;
    setBusy(true);
    try {
      const created = await onCreate(validation.value);
      if (mountedRef.current) {
        busyRef.current = false;
        setBusy(false);
      }
      onCreated(created);
    } catch (submitError) {
      if (!mountedRef.current) {
        return;
      }
      busyRef.current = false;
      setBusy(false);
      setError(mapCommentsError(submitError, "create"));
      textareaRef.current?.focus();
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submit();
  };

  const handleKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!busyRef.current) {
        onCancel();
      }
      return;
    }
    if (event.key === "Tab" && trapTabKey(containerRef.current, event)) {
      event.stopPropagation();
    }
  };

  const charCount = countCommentCodePoints(body);
  const overLimit = charCount > MAX_COMMENT_BODY_LENGTH;

  return (
    <div
      ref={containerRef}
      className="excal-client-comments__popover excal-client-comments__draft"
      role="dialog"
      aria-labelledby={titleId}
      aria-describedby={`${descriptionId} ${hintId}`}
      aria-busy={busy ? "true" : undefined}
      tabIndex={-1}
      data-comment-popover="true"
      data-comment-draft="true"
      style={popoverPositionStyle(position)}
      onKeyDownCapture={handleKeyDownCapture}
    >
      <div className="excal-client-comments__popover-head">
        <div className="excal-client-comments__popover-head-text">
          <h2 id={titleId} className="excal-client-comments__popover-title">
            New comment
          </h2>
          <p id={descriptionId} className="excal-client-comments__description">
            {`Commenting as ${authorName}. Anyone with the room link can reply.`}
          </p>
        </div>
        <button
          type="button"
          className="excal-client-comments__icon-close"
          aria-label="Cancel comment"
          title="Cancel"
          disabled={busy}
          onClick={onCancel}
        >
          ×
        </button>
      </div>

      <form className="excal-client-comments__form" onSubmit={handleSubmit} noValidate>
        <label htmlFor={inputId} className="excal-client-comments__label">
          Comment
        </label>
        <textarea
          ref={textareaRef}
          id={inputId}
          className="excal-client-comments__textarea"
          rows={3}
          value={body}
          placeholder="Add a comment…"
          disabled={busy}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={`${hintId}${error ? ` ${errorId}` : ""}`}
          onChange={(event) => {
            setBody(event.target.value);
            if (error) {
              setError(null);
            }
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              event.stopPropagation();
              void submit();
            }
          }}
        />
        <div className="excal-client-comments__field-meta">
          <span id={hintId} className="excal-client-comments__hint">
            Cmd/Ctrl+Enter to post
          </span>
          <span
            className={`excal-client-comments__char-count${
              overLimit ? " excal-client-comments__char-count--over" : ""
            }`}
            aria-hidden="true"
          >
            {`${charCount} / ${MAX_COMMENT_BODY_LENGTH}`}
          </span>
        </div>
        {error ? (
          <p id={errorId} className="excal-client-comments__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="excal-client-comments__actions">
          <button
            type="submit"
            className="excal-client-comments__button excal-client-comments__button--primary"
            disabled={busy}
          >
            {busy ? "Posting…" : "Add comment"}
          </button>
          <button
            type="button"
            className="excal-client-comments__button"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
};

export default CommentDraftPopover;
