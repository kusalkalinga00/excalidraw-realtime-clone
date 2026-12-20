import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  UNTITLED_ROOM_LABEL,
  mapRoomNameErrorMessage,
  type RoomNameSaveResult,
} from "../room-name";
import { validateRoomNameInput } from "../room-meta-api";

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

const CHIP_CLASS = cn(
  "h-6 max-w-full min-w-0 touch-manipulation rounded-full border-border/80 bg-popover/90 px-2.5 text-xs font-medium text-popover-foreground shadow-sm backdrop-blur-md motion-reduce:transition-none",
  "max-[1080px]:h-5 max-[1080px]:px-2 max-[1080px]:text-[11px]",
  "max-[480px]:px-1.5 max-[481px]:px-1.5"
);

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
      className="pointer-events-none relative flex max-w-[180px] min-w-0 flex-[0_1_auto] items-center max-[1080px]:max-w-[140px] max-[480px]:max-w-[84px] max-[481px]:max-w-[84px]"
    >
      {editing ? (
        <form
          className="pointer-events-auto inline-flex h-6 max-w-full min-w-0 items-center gap-1.5 rounded-full border border-ring bg-popover px-2 shadow-sm ring-[3px] ring-ring/30 max-[1080px]:h-5 max-[1080px]:px-1.5"
          onSubmit={handleSubmit}
          noValidate
          aria-busy={saving ? "true" : undefined}
        >
          <Input
            ref={inputRef}
            className="h-5 w-[160px] max-w-[42vw] min-w-0 flex-[1_1_auto] border-0 bg-transparent p-0 text-base leading-[1.2] font-medium shadow-none focus-visible:ring-0 md:text-base dark:bg-transparent max-[1080px]:w-[120px]"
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
            <span
              className="shrink-0 text-[11px] whitespace-nowrap text-muted-foreground"
              role="status"
            >
              Saving…
            </span>
          ) : null}
        </form>
      ) : canEdit ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              ref={chipRef}
              type="button"
              variant="outline"
              size="sm"
              className={cn(
                CHIP_CLASS,
                "pointer-events-auto",
                hasName ? "" : "text-muted-foreground"
              )}
              aria-label={`Rename room: ${label}`}
              onClick={startEditing}
            >
              <span className="block min-w-0 truncate">{label}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      ) : (
        <span
          className={cn(
            CHIP_CLASS,
            "inline-flex items-center",
            hasName ? "" : "text-muted-foreground"
          )}
          title={label}
        >
          <span className="block min-w-0 truncate">{label}</span>
        </span>
      )}
      {error ? (
        <Alert
          variant="destructive"
          id={errorId}
          className="pointer-events-none absolute top-[calc(100%+36px)] left-0 z-[30] grid w-max max-w-[min(280px,calc(100vw-24px))] grid-cols-1 rounded-lg border-destructive/30 bg-popover px-2.5 py-2 text-xs font-medium shadow-lg max-[1080px]:fixed max-[1080px]:top-[72px] max-[1080px]:left-2 max-[1080px]:max-w-[min(280px,calc(100vw-16px))]"
        >
          {error}
        </Alert>
      ) : null}
    </div>
  );
};

export default RoomName;
