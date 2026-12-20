import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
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
  commentPopoverClassName,
  popoverPositionStyle,
  trapTabKey,
  usePopoverPosition,
} from "./comments-popover";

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
      className={cn(commentPopoverClassName)}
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
      <div className="flex items-start justify-between gap-2.5">
        <div className="min-w-0">
          <h2 id={titleId} className="text-sm leading-tight font-semibold">
            New comment
          </h2>
          <p
            id={descriptionId}
            className="mt-1 text-xs leading-relaxed text-muted-foreground wrap-anywhere"
          >
            {`Commenting as ${authorName}. Anyone with the room link can reply.`}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="-mt-1 -mr-1 shrink-0 max-[640px]:size-10"
          aria-label="Cancel comment"
          title="Cancel"
          disabled={busy}
          onClick={onCancel}
        >
          <X className="size-4" aria-hidden="true" />
        </Button>
      </div>

      <form className="flex min-w-0 flex-col gap-1.5" onSubmit={handleSubmit} noValidate>
        <Label htmlFor={inputId} className="text-xs font-semibold">
          Comment
        </Label>
        <Textarea
          ref={textareaRef}
          id={inputId}
          className="min-h-[72px] resize-y"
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
        <div className="flex items-baseline justify-between gap-2">
          <span
            id={hintId}
            className="text-[11px] leading-snug text-muted-foreground"
          >
            Cmd/Ctrl+Enter to post
          </span>
          <span
            className={cn(
              "text-[11px] whitespace-nowrap",
              overLimit ? "font-medium text-destructive" : "text-muted-foreground"
            )}
            aria-hidden="true"
          >
            {`${charCount} / ${MAX_COMMENT_BODY_LENGTH}`}
          </span>
        </div>
        {error ? (
          <p
            id={errorId}
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
            role="alert"
          >
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            className="max-[640px]:h-10"
            disabled={busy}
          >
            {busy ? "Posting…" : "Add comment"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="max-[640px]:h-10"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </Button>
        </div>
      </form>
    </div>
  );
};

export default CommentDraftPopover;
