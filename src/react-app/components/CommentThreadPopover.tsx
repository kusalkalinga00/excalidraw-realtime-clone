import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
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
  isOwnComment,
  isThreadAuthor,
  mapCommentsError,
  validateCommentBodyInput,
  type CommentAuthorIdentity,
  type Point,
} from "../comments-ui";
import type { AccessRole } from "../room-access";
import {
  popoverPositionStyle,
  trapTabKey,
  usePopoverPosition,
} from "./comments-popover";
import "./client-feedback.css";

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

  const focusActionButton = (action: string, commentId?: string) => {
    requestAnimationFrame(() => {
      if (!mountedRef.current) {
        return;
      }
      const root = popoverRef.current;
      if (!root) {
        return;
      }
      const matches = Array.from(
        root.querySelectorAll<HTMLElement>("[data-comment-action]")
      ).filter(
        (element) =>
          element.getAttribute("data-comment-action") === action &&
          (commentId === undefined ||
            element.getAttribute("data-comment-id") === commentId)
      );
      const target =
        matches.find(
          (element) =>
            !element.matches(":disabled") &&
            element.getClientRects().length > 0
        ) ?? root;
      target.focus();
    });
  };

  const authToken = () => getCredentialRef.current()?.token ?? null;
  const isBusy = busyAction !== null;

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
    focusActionButton("edit", commentId);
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
      focusActionButton("edit", comment.id);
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
    focusActionButton("delete", commentId);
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
      focusActionButton("resolve");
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
    focusActionButton("delete-thread");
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
      className="excal-client-comments__popover excal-client-comments__thread"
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
      <div className="excal-client-comments__popover-head">
        <div className="excal-client-comments__popover-head-text">
          <h2 id={titleId} className="excal-client-comments__popover-title">
            Comment thread
          </h2>
          <p id={descriptionId} className="excal-client-comments__thread-meta">
            <span
              className={`excal-client-comments__badge${
                thread.resolved
                  ? " excal-client-comments__badge--resolved"
                  : " excal-client-comments__badge--open"
              }`}
            >
              {thread.resolved ? "Resolved" : "Open"}
            </span>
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
        <button
          type="button"
          className="excal-client-comments__icon-close"
          aria-label="Close comment thread"
          title="Close"
          disabled={isBusy}
          onClick={() => onClose()}
        >
          ×
        </button>
      </div>

      <ul className="excal-client-comments__comment-list">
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
              className="excal-client-comments__comment"
              data-comment-id={comment.id}
            >
              <div className="excal-client-comments__comment-head">
                <span className="excal-client-comments__comment-author">
                  {comment.author.name}
                </span>
                <span className="excal-client-comments__comment-time">
                  <time
                    dateTime={formatCommentIsoTime(comment.createdAt)}
                    title={formatCommentExactTime(comment.createdAt)}
                  >
                    {formatCommentRelativeTime(comment.createdAt, now)}
                  </time>
                  {comment.editedAt !== null ? (
                    <span
                      className="excal-client-comments__edited"
                      title={formatCommentExactTime(comment.editedAt)}
                    >
                      {" · edited"}
                    </span>
                  ) : null}
                </span>
              </div>

              {editing ? (
                <form
                  className="excal-client-comments__form"
                  onSubmit={(event) => handleEditSubmit(event, comment)}
                  noValidate
                >
                  <label
                    htmlFor={editId}
                    className="excal-client-comments__label"
                  >
                    Edit comment
                  </label>
                  <textarea
                    ref={editRef}
                    id={editId}
                    className="excal-client-comments__textarea"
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
                  <div className="excal-client-comments__field-meta">
                    <span
                      id={editHintId}
                      className="excal-client-comments__hint"
                    >
                      Cmd/Ctrl+Enter to save
                    </span>
                    <span
                      className={`excal-client-comments__char-count${
                        editCount > MAX_COMMENT_BODY_LENGTH
                          ? " excal-client-comments__char-count--over"
                          : ""
                      }`}
                      aria-hidden="true"
                    >
                      {`${editCount} / ${MAX_COMMENT_BODY_LENGTH}`}
                    </span>
                  </div>
                  {editError ? (
                    <p
                      id={editErrorId}
                      className="excal-client-comments__error"
                      role="alert"
                    >
                      {editError}
                    </p>
                  ) : null}
                  <div className="excal-client-comments__actions">
                    <button
                      type="submit"
                      className="excal-client-comments__button excal-client-comments__button--primary"
                      disabled={isBusy}
                    >
                      {busyAction === "edit" ? "Saving…" : "Save"}
                    </button>
                    <button
                      type="button"
                      className="excal-client-comments__button"
                      disabled={isBusy}
                      onClick={() => cancelEdit(comment.id)}
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <p className="excal-client-comments__comment-body">
                    {comment.body}
                  </p>
                  {allowEdit || allowDelete ? (
                    <div className="excal-client-comments__comment-actions">
                      {allowEdit ? (
                        <button
                          type="button"
                          className="excal-client-comments__link-button"
                          data-comment-action="edit"
                          data-comment-id={comment.id}
                          aria-label={`Edit comment by ${comment.author.name}`}
                          disabled={isBusy}
                          onClick={() => startEdit(comment)}
                        >
                          Edit
                        </button>
                      ) : null}
                      {allowDelete ? (
                        <button
                          type="button"
                          className="excal-client-comments__link-button excal-client-comments__link-button--danger"
                          data-comment-action="delete"
                          data-comment-id={comment.id}
                          aria-label={`Delete comment by ${comment.author.name}`}
                          disabled={isBusy}
                          onClick={() => requestDeleteComment(comment.id)}
                        >
                          Delete
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  {confirmingDelete ? (
                    <div className="excal-client-comments__confirm">
                      <p className="excal-client-comments__confirm-text">
                        {isFirst
                          ? "Delete this comment? Deleting the first comment deletes the whole thread. This can't be undone."
                          : "Delete this comment? This can't be undone."}
                      </p>
                      {deleteCommentError ? (
                        <p
                          className="excal-client-comments__error"
                          role="alert"
                        >
                          {deleteCommentError}
                        </p>
                      ) : null}
                      <div className="excal-client-comments__actions">
                        <button
                          type="button"
                          className="excal-client-comments__button excal-client-comments__button--danger"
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
                        </button>
                        <button
                          type="button"
                          className="excal-client-comments__button"
                          disabled={isBusy}
                          onClick={() => cancelDeleteComment(comment.id)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}
                </>
              )}
            </li>
          );
        })}
      </ul>

      {allowResolve || allowDeleteThread ? (
        <div className="excal-client-comments__thread-actions">
          {allowResolve ? (
            <button
              type="button"
              className="excal-client-comments__button"
              data-comment-action="resolve"
              disabled={isBusy}
              onClick={() => {
                void toggleResolved();
              }}
            >
              {busyAction === "resolve"
                ? "Resolving…"
                : busyAction === "reopen"
                  ? "Reopening…"
                  : thread.resolved
                    ? "Reopen thread"
                    : "Resolve thread"}
            </button>
          ) : null}
          {allowDeleteThread ? (
            <button
              type="button"
              className="excal-client-comments__button excal-client-comments__button--danger"
              data-comment-action="delete-thread"
              disabled={isBusy}
              onClick={requestDeleteThread}
            >
              Delete thread
            </button>
          ) : null}
        </div>
      ) : null}

      {confirmDeleteThread ? (
        <div className="excal-client-comments__confirm">
          <p className="excal-client-comments__confirm-text">
            Delete this thread and all its comments? This can't be undone.
          </p>
          {deleteThreadError ? (
            <p className="excal-client-comments__error" role="alert">
              {deleteThreadError}
            </p>
          ) : null}
          <div className="excal-client-comments__actions">
            <button
              type="button"
              className="excal-client-comments__button excal-client-comments__button--danger"
              data-comment-confirm-delete-thread="true"
              disabled={isBusy}
              onClick={() => {
                void submitDeleteThread();
              }}
            >
              {busyAction === "delete-thread" ? "Deleting…" : "Delete thread"}
            </button>
            <button
              type="button"
              className="excal-client-comments__button"
              disabled={isBusy}
              onClick={cancelDeleteThread}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      {actionError ? (
        <p className="excal-client-comments__error" role="alert">
          {actionError}
        </p>
      ) : null}
      {statusMessage ? (
        <p className="excal-client-comments__status" role="status">
          {statusMessage}
        </p>
      ) : null}

      <form
        className="excal-client-comments__reply"
        onSubmit={handleReplySubmit}
        noValidate
      >
        <label htmlFor={replyId} className="excal-client-comments__label">
          Reply
        </label>
        <textarea
          ref={replyRef}
          id={replyId}
          className="excal-client-comments__textarea"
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
        <div className="excal-client-comments__field-meta">
          <span id={replyHintId} className="excal-client-comments__hint">
            Cmd/Ctrl+Enter to send
          </span>
          <span
            className={`excal-client-comments__char-count${
              countCommentCodePoints(replyText) > MAX_COMMENT_BODY_LENGTH
                ? " excal-client-comments__char-count--over"
                : ""
            }`}
            aria-hidden="true"
          >
            {`${countCommentCodePoints(replyText)} / ${MAX_COMMENT_BODY_LENGTH}`}
          </span>
        </div>
        {replyError ? (
          <p
            id={replyErrorId}
            className="excal-client-comments__error"
            role="alert"
          >
            {replyError}
          </p>
        ) : null}
        <div className="excal-client-comments__actions">
          <button
            type="submit"
            className="excal-client-comments__button excal-client-comments__button--primary"
            disabled={isBusy}
          >
            {busyAction === "reply" ? "Replying…" : "Reply"}
          </button>
        </div>
      </form>
    </div>
  );
};

export default CommentThreadPopover;
