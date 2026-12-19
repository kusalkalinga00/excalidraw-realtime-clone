import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import {
  Check,
  MoreHorizontal,
  Pencil,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  MAX_COMMENT_BODY_LENGTH,
  createCommentReply,
  deleteComment,
  deleteCommentThread,
  updateComment,
  updateCommentThread,
  type Comment,
  type CommentThread,
} from "../comments-api";
import {
  canDeleteComment,
  canDeleteThread,
  canEditComment,
  canResolveThread,
  countCommentCodePoints,
  formatCommentCount,
  formatCommentExactTime,
  formatCommentIsoTime,
  formatCommentRelativeTime,
  getAuthorInitial,
  isOwnComment,
  isThreadAuthor,
  mapCommentsError,
  validateCommentBodyInput,
  type CommentAuthorIdentity,
  type Point,
} from "../comments-ui";
import type { AccessRole } from "../room-access";
import {
  commentPopoverClassName,
  popoverPositionStyle,
  trapTabKey,
  usePopoverPosition,
} from "./comments-popover";

export interface CommentThreadPopoverProps {
  roomId: string;
  thread: CommentThread;
  /** Viewport (client) position of the thread's pin. */
  anchor: Point;
  role: AccessRole | null | undefined;
  owner?: boolean;
  identity: CommentAuthorIdentity;
  authorName: string;
  getCredential: () => { token: string } | null;
  onThreadUpdated: (thread: CommentThread) => void;
  onThreadRemoved: (threadId: string) => void;
  /** Called with the id of a comment this browser just created (e.g. a reply). */
  onAuthoredComment?: (commentId: string) => void;
  onClose: (restoreFocus?: boolean) => void;
}

type BusyAction =
  | "reply"
  | "edit"
  | "delete-comment"
  | "delete-thread"
  | "resolve"
  | "reopen"
  | null;

const focusByDataAttribute = (
  root: HTMLElement | null,
  attribute: string,
  value: string
): boolean => {
  if (!root) {
    return false;
  }
  const match = Array.from(
    root.querySelectorAll<HTMLElement>(`[${attribute}]`)
  ).find((element) => element.getAttribute(attribute) === value);
  if (!match || match.matches(":disabled") || match.getClientRects().length === 0) {
    return false;
  }
  match.focus();
  return true;
};

/**
 * Thread popover positioned beside its pin: comments with author/time, inline
 * edit/delete, resolve/reopen, delete thread, and a reply box (Cmd/Ctrl+Enter
 * submits). Permission-aware, keeps focus trapped while open, Escape closes
 * (cancelling an inline edit/confirm first), and returns focus to its trigger.
 */
const CommentThreadPopover = ({
  roomId,
  thread,
  anchor,
  role,
  owner = false,
  identity,
  authorName,
  getCredential,
  onThreadUpdated,
  onThreadRemoved,
  onAuthoredComment,
  onClose,
}: CommentThreadPopoverProps) => {
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const busyRef = useRef<BusyAction>(null);
  const [replyText, setReplyText] = useState("");
  const [replyError, setReplyError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editError, setEditError] = useState<string | null>(null);
  const [confirmDeleteCommentId, setConfirmDeleteCommentId] = useState<
    string | null
  >(null);
  const [deleteCommentError, setDeleteCommentError] = useState<string | null>(
    null
  );
  const [confirmDeleteThread, setConfirmDeleteThread] = useState(false);
  const [deleteThreadError, setDeleteThreadError] = useState<string | null>(
    null
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const skipMenuFocusRestoreRef = useRef(false);
  const replyRef = useRef<HTMLTextAreaElement | null>(null);
  const editRef = useRef<HTMLTextAreaElement | null>(null);
  const mountedRef = useRef(true);
  const getCredentialRef = useRef(getCredential);
  getCredentialRef.current = getCredential;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const baseId = useId();
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const replyId = `${baseId}-reply`;
  const replyHintId = `${baseId}-reply-hint`;
  const replyErrorId = `${baseId}-reply-error`;
  const editId = `${baseId}-edit`;
  const editHintId = `${baseId}-edit-hint`;
  const editErrorId = `${baseId}-edit-error`;

  const position = usePopoverPosition(popoverRef, anchor, {
    width: 340,
    height: 380,
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Focus moves into the popover when it opens.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      popoverRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  // Inline edit textarea receives focus (cursor at the end).
  useEffect(() => {
    if (!editingId) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const input = editRef.current;
      if (!input) {
        return;
      }
      input.focus();
      const end = input.value.length;
      try {
        input.setSelectionRange(end, end);
      } catch {
        // Non-text input or detached value; focus is sufficient.
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [editingId]);

  useEffect(() => {
    if (!confirmDeleteCommentId) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      focusByDataAttribute(
        popoverRef.current,
        "data-comment-confirm-delete",
        confirmDeleteCommentId
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [confirmDeleteCommentId]);

  useEffect(() => {
    if (!confirmDeleteThread) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      focusByDataAttribute(
        popoverRef.current,
        "data-comment-confirm-delete-thread",
        "true"
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [confirmDeleteThread]);

  // Reset inline flows if a live update removes the target comment.
  useEffect(() => {
    if (
      editingId &&
      !thread.comments.some((comment) => comment.id === editingId)
    ) {
      setEditingId(null);
      setEditDraft("");
      setEditError(null);
    }
    if (
      confirmDeleteCommentId &&
      !thread.comments.some((comment) => comment.id === confirmDeleteCommentId)
    ) {
      setConfirmDeleteCommentId(null);
      setDeleteCommentError(null);
    }
  }, [thread.comments, editingId, confirmDeleteCommentId]);

  // Outside pointerdown closes the popover; clicks on a pin switch threads.
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (event.button !== 0) {
        return;
      }
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      if (popoverRef.current?.contains(target)) {
        return;
      }
      if (
        target instanceof Element &&
        target.closest("[data-comment-pin]")
      ) {
        return;
      }
      if (
        target instanceof Element &&
        (target.closest('[role="menu"]') ||
          target.closest('[data-slot="dropdown-menu-content"]'))
      ) {
        return;
      }
      if (busyRef.current !== null) {
        return;
      }
      onCloseRef.current(false);
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () =>
      document.removeEventListener("pointerdown", handlePointerDown, true);
  }, []);

  const beginBusy = (action: Exclude<BusyAction, null>): boolean => {
    if (busyRef.current !== null) {
      return false;
    }
    busyRef.current = action;
    setBusyAction(action);
    return true;
  };

  const endBusy = () => {
    busyRef.current = null;
    if (mountedRef.current) {
      setBusyAction(null);
    }
  };

  const focusCommentMenuTrigger = (commentId: string) => {
    requestAnimationFrame(() => {
      if (!mountedRef.current) {
        return;
      }
      const root = popoverRef.current;
      if (!root) {
        return;
      }
      const triggers = Array.from(
        root.querySelectorAll<HTMLElement>("[data-comment-menu-trigger]")
      );
      const target =
        triggers.find(
          (element) => element.dataset.commentMenuTrigger === commentId
        ) ?? root;
      target.focus();
    });
  };

  const focusThreadMenuTrigger = () => {
    requestAnimationFrame(() => {
      if (!mountedRef.current) {
        return;
      }
      const root = popoverRef.current;
      if (!root) {
        return;
      }
      const target =
        root.querySelector<HTMLElement>("[data-thread-menu-trigger]") ?? root;
      target.focus();
    });
  };

  const authToken = () => getCredentialRef.current()?.token ?? null;
  const isBusy = busyAction !== null;

  // Radix returns focus to the menu trigger after its close animation. When a
  // menu item opens an inline editor/confirm (or runs an async action whose
  // effect owns focus), keep focus on that destination instead.
  const handleMenuCloseAutoFocus = (event: Event) => {
    if (skipMenuFocusRestoreRef.current) {
      skipMenuFocusRestoreRef.current = false;
      event.preventDefault();
    }
  };

  const submitReply = async () => {
    if (busyRef.current !== null) {
      return;
    }
    const validation = validateCommentBodyInput(replyText);
    if (!validation.ok) {
      setReplyError(validation.error);
      replyRef.current?.focus();
      return;
    }
    if (!beginBusy("reply")) {
      return;
    }
    setReplyError(null);
    setActionError(null);
    setStatusMessage(null);
    try {
      const updated = await createCommentReply(
        roomId,
        thread.id,
        { body: validation.value, authorName },
        { authToken: authToken() }
      );
      if (!mountedRef.current) {
        return;
      }
      onThreadUpdated(updated);
      const previousIds = new Set(
        thread.comments.map((comment) => comment.id)
      );
      const createdComment = [...updated.comments]
        .reverse()
        .find(
          (comment) =>
            !previousIds.has(comment.id) &&
            comment.body === validation.value &&
            comment.author.name === authorName
        );
      if (createdComment) {
        onAuthoredComment?.(createdComment.id);
      }
      setReplyText("");
      setStatusMessage("Reply added.");
      requestAnimationFrame(() => {
        if (mountedRef.current) {
          replyRef.current?.focus();
        }
      });
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setReplyError(mapCommentsError(error, "reply"));
    } finally {
      endBusy();
    }
  };

  const handleReplySubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void submitReply();
  };

  const startEdit = (comment: Comment) => {
    if (busyRef.current !== null) {
      return;
    }
    skipMenuFocusRestoreRef.current = true;
    setEditingId(comment.id);
    setEditDraft(comment.body);
    setEditError(null);
    setConfirmDeleteCommentId(null);
    setDeleteCommentError(null);
    setConfirmDeleteThread(false);
    setDeleteThreadError(null);
    setActionError(null);
    setStatusMessage(null);
  };

  const cancelEdit = (commentId: string) => {
    if (busyRef.current !== null) {
      return;
    }
    setEditingId(null);
    setEditDraft("");
    setEditError(null);
    focusCommentMenuTrigger(commentId);
  };

  const submitEdit = async (comment: Comment) => {
    if (busyRef.current !== null) {
      return;
    }
    const validation = validateCommentBodyInput(editDraft);
    if (!validation.ok) {
      setEditError(validation.error);
      editRef.current?.focus();
      return;
    }
    if (!beginBusy("edit")) {
      return;
    }
    setEditError(null);
    setActionError(null);
    setStatusMessage(null);
    try {
      const updated = await updateComment(
        roomId,
        thread.id,
        comment.id,
        validation.value,
        { authToken: authToken() }
      );
      if (!mountedRef.current) {
        return;
      }
      onThreadUpdated(updated);
      setEditingId(null);
      setEditDraft("");
      setStatusMessage("Comment updated.");
      focusCommentMenuTrigger(comment.id);
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setEditError(mapCommentsError(error, "edit"));
    } finally {
      endBusy();
    }
  };

  const handleEditSubmit = (
    event: FormEvent<HTMLFormElement>,
    comment: Comment
  ) => {
    event.preventDefault();
    void submitEdit(comment);
  };

  const requestDeleteComment = (commentId: string) => {
    if (busyRef.current !== null) {
      return;
    }
    skipMenuFocusRestoreRef.current = true;
    setEditingId(null);
    setEditError(null);
    setConfirmDeleteThread(false);
    setDeleteThreadError(null);
    setDeleteCommentError(null);
    setActionError(null);
    setStatusMessage(null);
    setConfirmDeleteCommentId(commentId);
  };

  const cancelDeleteComment = (commentId: string) => {
    if (busyRef.current !== null) {
      return;
    }
    setConfirmDeleteCommentId(null);
    setDeleteCommentError(null);
    focusCommentMenuTrigger(commentId);
  };

  const submitDeleteComment = async (comment: Comment) => {
    if (!beginBusy("delete-comment")) {
      return;
    }
    setDeleteCommentError(null);
    setActionError(null);
    setStatusMessage(null);
    let removedThread = false;
    try {
      const updated = await deleteComment(
        roomId,
        thread.id,
        comment.id,
        { authToken: authToken() }
      );
      if (updated === null) {
        removedThread = true;
        busyRef.current = null;
        onThreadRemoved(thread.id);
        return;
      }
      if (!mountedRef.current) {
        return;
      }
      onThreadUpdated(updated);
      setConfirmDeleteCommentId(null);
      setStatusMessage("Comment deleted.");
      requestAnimationFrame(() => {
        if (mountedRef.current) {
          popoverRef.current?.focus({ preventScroll: true });
        }
      });
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setDeleteCommentError(mapCommentsError(error, "delete-comment"));
    } finally {
      if (removedThread) {
        busyRef.current = null;
      } else {
        endBusy();
      }
    }
  };

  const toggleResolved = async () => {
    skipMenuFocusRestoreRef.current = true;
    const nextResolved = !thread.resolved;
    const action = nextResolved ? "resolve" : "reopen";
    if (!beginBusy(action)) {
      return;
    }
    setActionError(null);
    setStatusMessage(null);
    try {
      const updated = await updateCommentThread(
        roomId,
        thread.id,
        {
          resolved: nextResolved,
          ...(nextResolved ? { resolvedBy: authorName } : {}),
        },
        { authToken: authToken() }
      );
      if (!mountedRef.current) {
        return;
      }
      onThreadUpdated(updated);
      setStatusMessage(nextResolved ? "Thread resolved." : "Thread reopened.");
      focusThreadMenuTrigger();
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setActionError(mapCommentsError(error, action));
    } finally {
      endBusy();
    }
  };

  const requestDeleteThread = () => {
    if (busyRef.current !== null) {
      return;
    }
    skipMenuFocusRestoreRef.current = true;
    setEditingId(null);
    setEditError(null);
    setConfirmDeleteCommentId(null);
    setDeleteCommentError(null);
    setDeleteThreadError(null);
    setActionError(null);
    setStatusMessage(null);
    setConfirmDeleteThread(true);
  };

  const cancelDeleteThread = () => {
    if (busyRef.current !== null) {
      return;
    }
    setConfirmDeleteThread(false);
    setDeleteThreadError(null);
    focusThreadMenuTrigger();
  };

  const submitDeleteThread = async () => {
    if (!beginBusy("delete-thread")) {
      return;
    }
    setDeleteThreadError(null);
    setActionError(null);
    setStatusMessage(null);
    let removedThread = false;
    try {
      await deleteCommentThread(roomId, thread.id, { authToken: authToken() });
      removedThread = true;
      busyRef.current = null;
      onThreadRemoved(thread.id);
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setDeleteThreadError(mapCommentsError(error, "delete-thread"));
    } finally {
      if (removedThread) {
        busyRef.current = null;
      } else {
        endBusy();
      }
    }
  };

  const handleKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (busyRef.current !== null) {
        return;
      }
      if (editingId !== null) {
        cancelEdit(editingId);
        return;
      }
      if (confirmDeleteCommentId !== null) {
        cancelDeleteComment(confirmDeleteCommentId);
        return;
      }
      if (confirmDeleteThread) {
        cancelDeleteThread();
        return;
      }
      onClose();
      return;
    }
    if (event.key === "Tab" && trapTabKey(popoverRef.current, event)) {
      event.stopPropagation();
    }
  };

  const now = Date.now();
  const threadAuthor = isThreadAuthor(thread, identity);
  const allowResolve = canResolveThread({ role, owner, isAuthor: threadAuthor });
  const allowDeleteThread = canDeleteThread({
    role,
    owner,
    isAuthor: threadAuthor,
  });

  return (
    <div
      ref={popoverRef}
      className={cn(commentPopoverClassName)}
      role="dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      aria-busy={isBusy ? "true" : undefined}
      tabIndex={-1}
      data-comment-popover="true"
      data-thread-id={thread.id}
      style={popoverPositionStyle(position)}
      onKeyDownCapture={handleKeyDownCapture}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 id={titleId} className="text-sm leading-tight font-semibold">
            Comment thread
          </h2>
          <p
            id={descriptionId}
            className="mt-1 flex flex-wrap items-center gap-x-1 gap-y-0.5 text-[11.5px] leading-relaxed text-muted-foreground wrap-anywhere"
          >
            <Badge
              variant={thread.resolved ? "secondary" : "outline"}
              className={cn(
                "h-5 px-1.5 text-[10px] font-semibold",
                !thread.resolved &&
                  "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:border-amber-400/30 dark:bg-amber-400/10 dark:text-amber-300"
              )}
            >
              {thread.resolved ? "Resolved" : "Open"}
            </Badge>
            <span>{` · ${formatCommentCount(thread.comments.length)}`}</span>
            {thread.resolved && thread.resolvedBy ? (
              <span>{` · by ${thread.resolvedBy}`}</span>
            ) : null}
            {thread.resolved && thread.resolvedAt !== null ? (
              <time
                dateTime={formatCommentIsoTime(thread.resolvedAt)}
                title={formatCommentExactTime(thread.resolvedAt)}
              >
                {` · ${formatCommentRelativeTime(thread.resolvedAt, now)}`}
              </time>
            ) : null}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {allowResolve || allowDeleteThread ? (
            <DropdownMenu
              onOpenChange={(nextOpen) => {
                if (nextOpen) {
                  skipMenuFocusRestoreRef.current = false;
                }
              }}
            >
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="-mt-1"
                  data-thread-menu-trigger="true"
                  aria-label="Thread actions"
                  title="Thread actions"
                  disabled={isBusy}
                >
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-48 data-[state=closed]:animate-none"
                onCloseAutoFocus={handleMenuCloseAutoFocus}
              >
                {allowResolve ? (
                  <DropdownMenuItem
                    data-comment-action="resolve"
                    disabled={isBusy}
                    onSelect={() => {
                      void toggleResolved();
                    }}
                  >
                    {thread.resolved ? (
                      <RotateCcw className="size-4" aria-hidden="true" />
                    ) : (
                      <Check className="size-4" aria-hidden="true" />
                    )}
                    {busyAction === "resolve"
                      ? "Resolving…"
                      : busyAction === "reopen"
                        ? "Reopening…"
                        : thread.resolved
                          ? "Reopen thread"
                          : "Resolve thread"}
                  </DropdownMenuItem>
                ) : null}
                {allowDeleteThread ? (
                  <DropdownMenuItem
                    variant="destructive"
                    data-comment-action="delete-thread"
                    disabled={isBusy}
                    onSelect={requestDeleteThread}
                  >
                    <Trash2 className="size-4" aria-hidden="true" />
                    Delete thread
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="-mt-1 -mr-1 max-[640px]:size-10"
            aria-label="Close comment thread"
            title="Close"
            disabled={isBusy}
            onClick={() => onClose()}
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>
      </div>

      <ul className="flex flex-col gap-2">
        {thread.comments.map((comment, index) => {
          const own = isOwnComment(comment, identity);
          const allowEdit = canEditComment({ role, owner, isAuthor: own });
          const allowDelete = canDeleteComment({ role, owner, isAuthor: own });
          const editing = editingId === comment.id;
          const confirmingDelete = confirmDeleteCommentId === comment.id;
          const isFirst = index === 0;
          const editCount = countCommentCodePoints(editDraft);
          return (
            <li
              key={comment.id}
              className="rounded-lg border border-border/70 bg-muted/30 p-2.5"
              data-comment-id={comment.id}
            >
              <div className="flex items-start gap-2">
                <Avatar size="sm" className="mt-0.5">
                  <AvatarFallback className="text-[10px] font-semibold">
                    {getAuthorInitial(comment.author.name)}
                  </AvatarFallback>
                </Avatar>
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                    <span className="text-xs font-semibold wrap-anywhere">
                      {comment.author.name}
                    </span>
                    <span className="flex items-center gap-1 text-[11px] whitespace-nowrap text-muted-foreground">
                      <time
                        dateTime={formatCommentIsoTime(comment.createdAt)}
                        title={formatCommentExactTime(comment.createdAt)}
                      >
                        {formatCommentRelativeTime(comment.createdAt, now)}
                      </time>
                      {comment.editedAt !== null ? (
                        <span title={formatCommentExactTime(comment.editedAt)}>
                          {" · edited"}
                        </span>
                      ) : null}
                      {!editing && (allowEdit || allowDelete) ? (
                        <DropdownMenu
                          onOpenChange={(nextOpen) => {
                            if (nextOpen) {
                              skipMenuFocusRestoreRef.current = false;
                            }
                          }}
                        >
                          <DropdownMenuTrigger asChild>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              className="-my-1 -mr-1 text-muted-foreground"
                              data-comment-menu-trigger={comment.id}
                              aria-label={`Actions for comment by ${comment.author.name}`}
                              disabled={isBusy}
                            >
                              <MoreHorizontal
                                className="size-3.5"
                                aria-hidden="true"
                              />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent
                            align="end"
                            className="w-40 data-[state=closed]:animate-none"
                            onCloseAutoFocus={handleMenuCloseAutoFocus}
                          >
                            {allowEdit ? (
                              <DropdownMenuItem
                                data-comment-action="edit"
                                data-comment-id={comment.id}
                                aria-label={`Edit comment by ${comment.author.name}`}
                                disabled={isBusy}
                                onSelect={() => startEdit(comment)}
                              >
                                <Pencil className="size-4" aria-hidden="true" />
                                Edit
                              </DropdownMenuItem>
                            ) : null}
                            {allowDelete ? (
                              <DropdownMenuItem
                                variant="destructive"
                                data-comment-action="delete"
                                data-comment-id={comment.id}
                                aria-label={`Delete comment by ${comment.author.name}`}
                                disabled={isBusy}
                                onSelect={() =>
                                  requestDeleteComment(comment.id)
                                }
                              >
                                <Trash2 className="size-4" aria-hidden="true" />
                                Delete
                              </DropdownMenuItem>
                            ) : null}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </span>
                  </div>

                  {editing ? (
                    <form
                      className="flex min-w-0 flex-col gap-1.5"
                      onSubmit={(event) => handleEditSubmit(event, comment)}
                      noValidate
                    >
                      <Label
                        htmlFor={editId}
                        className="text-xs font-semibold"
                      >
                        Edit comment
                      </Label>
                      <Textarea
                        ref={editRef}
                        id={editId}
                        className="min-h-16 resize-y"
                        rows={3}
                        value={editDraft}
                        disabled={isBusy}
                        aria-invalid={editError ? "true" : undefined}
                        aria-describedby={`${editHintId}${
                          editError ? ` ${editErrorId}` : ""
                        }`}
                        onChange={(event) => {
                          setEditDraft(event.target.value);
                          if (editError) {
                            setEditError(null);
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
                            void submitEdit(comment);
                          }
                        }}
                      />
                      <div className="flex items-baseline justify-between gap-2">
                        <span
                          id={editHintId}
                          className="text-[11px] leading-snug text-muted-foreground"
                        >
                          Cmd/Ctrl+Enter to save
                        </span>
                        <span
                          className={cn(
                            "text-[11px] whitespace-nowrap",
                            editCount > MAX_COMMENT_BODY_LENGTH
                              ? "font-medium text-destructive"
                              : "text-muted-foreground"
                          )}
                          aria-hidden="true"
                        >
                          {`${editCount} / ${MAX_COMMENT_BODY_LENGTH}`}
                        </span>
                      </div>
                      {editError ? (
                        <p
                          id={editErrorId}
                          className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
                          role="alert"
                        >
                          {editError}
                        </p>
                      ) : null}
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          type="submit"
                          size="sm"
                          className="max-[640px]:h-10"
                          disabled={isBusy}
                        >
                          {busyAction === "edit" ? "Saving…" : "Save"}
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="max-[640px]:h-10"
                          disabled={isBusy}
                          onClick={() => cancelEdit(comment.id)}
                        >
                          Cancel
                        </Button>
                      </div>
                    </form>
                  ) : (
                    <>
                      <p className="text-[13px] leading-relaxed whitespace-pre-wrap text-foreground wrap-anywhere">
                        {comment.body}
                      </p>
                      {confirmingDelete ? (
                        <div className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5">
                          <p className="text-xs leading-relaxed font-medium text-destructive wrap-anywhere">
                            {isFirst
                              ? "Delete this comment? Deleting the first comment deletes the whole thread. This can't be undone."
                              : "Delete this comment? This can't be undone."}
                          </p>
                          {deleteCommentError ? (
                            <p
                              className="text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
                              role="alert"
                            >
                              {deleteCommentError}
                            </p>
                          ) : null}
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              className="max-[640px]:h-10"
                              data-comment-confirm-delete={comment.id}
                              disabled={isBusy}
                              onClick={() => {
                                void submitDeleteComment(comment);
                              }}
                            >
                              {busyAction === "delete-comment"
                                ? "Deleting…"
                                : isFirst
                                  ? "Delete thread"
                                  : "Delete comment"}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="max-[640px]:h-10"
                              disabled={isBusy}
                              onClick={() => cancelDeleteComment(comment.id)}
                            >
                              Cancel
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>

      {confirmDeleteThread ? (
        <div className="flex flex-col gap-2 rounded-lg border border-destructive/30 bg-destructive/10 p-2.5">
          <p className="text-xs leading-relaxed font-medium text-destructive wrap-anywhere">
            Delete this thread and all its comments? This can't be undone.
          </p>
          {deleteThreadError ? (
            <p
              className="text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
              role="alert"
            >
              {deleteThreadError}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="destructive"
              size="sm"
              className="max-[640px]:h-10"
              data-comment-confirm-delete-thread="true"
              disabled={isBusy}
              onClick={() => {
                void submitDeleteThread();
              }}
            >
              {busyAction === "delete-thread" ? "Deleting…" : "Delete thread"}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="max-[640px]:h-10"
              disabled={isBusy}
              onClick={cancelDeleteThread}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}

      {actionError ? (
        <p
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
          role="alert"
        >
          {actionError}
        </p>
      ) : null}
      {statusMessage ? (
        <p
          className="text-xs leading-relaxed font-medium text-emerald-600 wrap-anywhere dark:text-emerald-400"
          role="status"
        >
          {statusMessage}
        </p>
      ) : null}

      <form
        className="flex min-w-0 flex-col gap-1.5 border-t border-border pt-2.5"
        onSubmit={handleReplySubmit}
        noValidate
      >
        <Label htmlFor={replyId} className="text-xs font-semibold">
          Reply
        </Label>
        <Textarea
          ref={replyRef}
          id={replyId}
          className="min-h-16 resize-y"
          rows={2}
          value={replyText}
          placeholder="Write a reply…"
          disabled={isBusy}
          aria-invalid={replyError ? "true" : undefined}
          aria-describedby={`${replyHintId}${
            replyError ? ` ${replyErrorId}` : ""
          }`}
          onChange={(event) => {
            setReplyText(event.target.value);
            if (replyError) {
              setReplyError(null);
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
              void submitReply();
            }
          }}
        />
        <div className="flex items-baseline justify-between gap-2">
          <span
            id={replyHintId}
            className="text-[11px] leading-snug text-muted-foreground"
          >
            Cmd/Ctrl+Enter to send
          </span>
          <span
            className={cn(
              "text-[11px] whitespace-nowrap",
              countCommentCodePoints(replyText) > MAX_COMMENT_BODY_LENGTH
                ? "font-medium text-destructive"
                : "text-muted-foreground"
            )}
            aria-hidden="true"
          >
            {`${countCommentCodePoints(replyText)} / ${MAX_COMMENT_BODY_LENGTH}`}
          </span>
        </div>
        {replyError ? (
          <p
            id={replyErrorId}
            className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
            role="alert"
          >
            {replyError}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            size="sm"
            className="max-[640px]:h-10"
            disabled={isBusy}
          >
            {busyAction === "reply" ? "Replying…" : "Reply"}
          </Button>
        </div>
      </form>
    </div>
  );
};

export default CommentThreadPopover;
