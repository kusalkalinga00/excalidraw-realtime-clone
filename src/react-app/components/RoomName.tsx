import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import {
  UNTITLED_ROOM_LABEL,
  mapRoomNameErrorMessage,
  type RoomNameSaveResult,
} from "../room-name";
import { validateRoomNameInput } from "../room-meta-api";
import "./client-feedback.css";

export interface RoomNameProps {
  name: string | null;
  canEdit: boolean;
  onRename: (name: string | null) => Promise<RoomNameSaveResult>;
}

const normalizeRoomName = (name: string | null): string | null => {
  if (typeof name !== "string") {
    return null;
  }
  const trimmed = name.trim();
  return trimmed.length > 0 ? trimmed : null;
};

/**
 * Room name chip in the HUD. Editors can rename inline (Enter/blur saves,
 * Escape cancels, empty clears); viewers get a non-focusable read-only label.
 */
const RoomName = ({ name, canEdit, onRename }: RoomNameProps) => {
  const currentName = normalizeRoomName(name);
  const label = currentName ?? UNTITLED_ROOM_LABEL;
  const hasName = currentName !== null;

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const baseId = useId();
  const errorId = `${baseId}-error`;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const editingRef = useRef(editing);
  const savingRef = useRef(saving);
  const returnFocusRef = useRef(false);
  const focusChipOnCloseRef = useRef(false);
  editingRef.current = editing;
  savingRef.current = saving;

  const nameRef = useRef<string | null>(currentName);
  const onRenameRef = useRef(onRename);
  nameRef.current = currentName;
  onRenameRef.current = onRename;

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    []
  );

  const closeEditing = useCallback((focusChip: boolean) => {
    editingRef.current = false;
    focusChipOnCloseRef.current = focusChip;
    setEditing(false);
    setDraft("");
    setError(null);
  }, []);

  // The chip button only exists when not editing, so return focus after the
  // editor unmounts rather than immediately.
  useEffect(() => {
    if (editing || !focusChipOnCloseRef.current) {
      return;
    }
    focusChipOnCloseRef.current = false;
    chipRef.current?.focus();
  }, [editing]);

  const cancelEditing = useCallback(() => {
    closeEditing(true);
  }, [closeEditing]);

  const startEditing = () => {
    if (!canEdit) {
      return;
    }
    editingRef.current = true;
    returnFocusRef.current = false;
    setDraft(nameRef.current ?? "");
    setError(null);
    setEditing(true);
  };

  // Escape cancels editing; capture listeners keep Excalidraw shortcuts from
  // handling it while the inline input is open.
  useEffect(() => {
    if (!editing) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (!savingRef.current) {
        cancelEditing();
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [editing, cancelEditing]);

  // Focus and select the prefilled value when editing starts, and restore
  // focus to the input if a save attempt fails.
  useEffect(() => {
    if (!editing || saving) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      if (input && !input.disabled) {
        input.focus();
        input.select();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [editing, saving]);

  // Losing edit permission (e.g. an external downgrade) closes the editor.
  useEffect(() => {
    if (canEdit || !editingRef.current) {
      return;
    }
    editingRef.current = false;
    setEditing(false);
    setDraft("");
    setError(null);
  }, [canEdit]);

  const saveDraft = useCallback(async () => {
    if (savingRef.current) {
      return;
    }
    const validation = validateRoomNameInput(draft);
    if (!validation.ok) {
      returnFocusRef.current = false;
      setError(validation.error);
      const input = inputRef.current;
      if (input) {
        input.focus();
      }
      return;
    }
    const nextName = validation.name;
    if (nextName === nameRef.current) {
      const focusChip = returnFocusRef.current;
      returnFocusRef.current = false;
      closeEditing(focusChip);
      return;
    }

    setError(null);
    savingRef.current = true;
    setSaving(true);
    let result: RoomNameSaveResult;
    try {
      result = await onRenameRef.current(nextName);
    } catch (renameError) {
      result = { ok: false, message: mapRoomNameErrorMessage(renameError) };
    }
    if (!mountedRef.current) {
      return;
    }
    savingRef.current = false;
    setSaving(false);
    const focusChip = returnFocusRef.current;
    returnFocusRef.current = false;
    if (result.ok) {
      closeEditing(focusChip);
    } else {
      setError(result.message);
    }
  }, [draft, closeEditing]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (savingRef.current) {
      return;
    }
    returnFocusRef.current = true;
    void saveDraft();
  };

  const handleBlur = () => {
    if (!editingRef.current || savingRef.current) {
      return;
    }
    returnFocusRef.current = false;
    void saveDraft();
  };

  return (
    <div
      ref={containerRef}
      className={`excal-client-room-name${
        hasName ? "" : " excal-client-room-name--untitled"
      }${editing ? " excal-client-room-name--editing" : ""}`}
    >
      {editing ? (
        <form
          className="excal-client-room-name__form"
          onSubmit={handleSubmit}
          noValidate
          aria-busy={saving ? "true" : undefined}
        >
          <input
            ref={inputRef}
            className="excal-client-room-name__input"
            type="text"
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              if (error) {
                setError(null);
              }
            }}
            onBlur={handleBlur}
            placeholder="Room name"
            aria-label="Room name"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            disabled={saving}
            aria-invalid={error ? "true" : undefined}
            aria-describedby={error ? errorId : undefined}
          />
          {saving ? (
            <span className="excal-client-room-name__saving" role="status">
              Saving…
            </span>
          ) : null}
        </form>
      ) : canEdit ? (
        <button
          ref={chipRef}
          type="button"
          className="excal-client-room-name__chip"
          title={label}
          aria-label={`Rename room: ${label}`}
          onClick={startEditing}
        >
          <span className="excal-client-room-name__label">{label}</span>
        </button>
      ) : (
        <span
          className="excal-client-room-name__chip excal-client-room-name__chip--readonly"
          title={label}
        >
          <span className="excal-client-room-name__label">{label}</span>
        </span>
      )}
      {error ? (
        <p id={errorId} className="excal-client-room-name__error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
};

export default RoomName;
