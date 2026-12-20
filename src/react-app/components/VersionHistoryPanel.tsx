import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { exportToSvg } from "@excalidraw/excalidraw";
import { History as HistoryIcon, Pencil, RotateCcw, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useTheme } from "@/theme-context";
import type { SyncFile } from "../../types/event.schema";
import { collectLiveReferencedFileIds } from "../../types/scene";
import { downloadRoomFile } from "../access-api";
import { bytesToDataUrl } from "../file-transfer";
import {
  HistoryApiError,
  MAX_SNAPSHOT_NAME_LENGTH,
  createSnapshot,
  deleteSnapshot,
  fetchSnapshot,
  fetchSnapshots,
  renameSnapshot,
  restoreSnapshot,
  type SnapshotScene,
  type SnapshotSummary,
  type SnapshotsMessage,
} from "../history-api";
import {
  DELETE_CONFIRM_TEXT,
  RESTORE_CONFIRM_TEXT,
  VIEWER_HISTORY_NOTE,
  canManageHistory,
  formatSnapshotAbsoluteTime,
  formatSnapshotElementCount,
  formatSnapshotTime,
  getHistoryFocusTarget,
  getSnapshotLabel,
  groupSnapshotsByDay,
  isPinnedSnapshot,
  mapHistoryError,
  validateSnapshotNameInput,
  type HistoryFocusTarget,
} from "../history-ui";
import type { AccessRole } from "../room-access";
import SidePanel from "./SidePanel";

export interface SnapshotsFeedEvent extends SnapshotsMessage {
  seq: number;
}

export interface VersionHistoryPanelProps {
  roomId: string;
  role: AccessRole;
  displayName: string | null;
  getCredential: () => { token: string } | null;
  /** Latest `snapshots` WS broadcast forwarded by the room component. */
  snapshotsEvent?: SnapshotsFeedEvent | null;
}

type BusyAction = "save" | "restore" | "rename" | "delete" | null;

const normalizeDisplayName = (value: string | null): string | null => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : null;
};

const normalizeAuthor = (value: string | null): string | null => {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed.length > 0 ? trimmed : null;
};

const toDateTimeAttr = (createdAt: number): string | undefined => {
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

interface SnapshotPreviewProps {
  roomId: string;
  snapshotId: string;
  getCredential: () => { token: string } | null;
}

/**
 * Read-only preview for one saved version: fetches the stored scene, downloads
 * referenced R2 fileRefs when possible, and renders the live elements with
 * Excalidraw's `exportToSvg` (never touching the live canvas).
 */
const SnapshotPreview = ({
  roomId,
  snapshotId,
  getCredential,
}: SnapshotPreviewProps) => {
  const dark = useTheme() === "dark";
  const getCredentialRef = useRef(getCredential);
  getCredentialRef.current = getCredential;

  const [retryKey, setRetryKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [sceneState, setSceneState] = useState<{
    label: string;
    scene: SnapshotScene;
    missingImages: number;
  } | null>(null);
  const [svg, setSvg] = useState<SVGSVGElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setLoadError(null);
    setRenderError(null);
    setSceneState(null);
    setSvg(null);

    const load = async () => {
      try {
        const authToken = getCredentialRef.current()?.token ?? null;
        const detail = await fetchSnapshot(roomId, snapshotId, {
          authToken,
          signal: controller.signal,
        });
        if (!active) {
          return;
        }
        const scene = detail.scene;
        const files: Record<string, SyncFile> = { ...scene.files };
        const liveFileIds = collectLiveReferencedFileIds(scene.elements);
        const neededRefs = Object.values(scene.fileRefs).filter((ref) =>
          liveFileIds.has(ref.id)
        );
        let missingImages = 0;
        if (neededRefs.length > 0) {
          const results = await Promise.all(
            neededRefs.map(async (ref) => {
              try {
                const response = await downloadRoomFile(roomId, ref.id, {
                  authToken,
                  signal: controller.signal,
                });
                if (!response.ok) {
                  return {
                    ok: false as const,
                    aborted: Boolean(response.aborted),
                  };
                }
                const dataURL = bytesToDataUrl(
                  response.bytes,
                  ref.mimeType
                );
                const file = {
                  id: ref.id,
                  mimeType: ref.mimeType,
                  dataURL,
                  created: ref.created,
                  ...(ref.version !== undefined
                    ? { version: ref.version }
                    : {}),
                  lastRetrieved: Date.now(),
                } as unknown as SyncFile;
                return { ok: true as const, file };
              } catch {
                return { ok: false as const, aborted: false };
              }
            })
          );
          if (!active) {
            return;
          }
          for (const result of results) {
            if (result.ok) {
              files[result.file.id] = result.file;
            } else {
              if (result.aborted && controller.signal.aborted) {
                return;
              }
              missingImages += 1;
            }
          }
        }
        if (!active) {
          return;
        }
        setSceneState({
          label: getSnapshotLabel(detail.snapshot),
          scene: { ...scene, files },
          missingImages,
        });
        setLoading(false);
      } catch (error) {
        if (!active) {
          return;
        }
        if (error instanceof HistoryApiError && error.aborted) {
          return;
        }
        setLoading(false);
        setLoadError(mapHistoryError(error, "preview"));
      }
    };

    void load();
    return () => {
      active = false;
      controller.abort();
    };
  }, [roomId, snapshotId, retryKey]);

  const scene = sceneState?.scene ?? null;

  useEffect(() => {
    if (!scene) {
      setSvg(null);
      return;
    }
    const liveElements = scene.elements.filter((element) => !element.isDeleted);
    if (liveElements.length === 0) {
      setSvg(null);
      setRenderError(null);
      return;
    }
    let active = true;
    setRenderError(null);
    const render = async () => {
      try {
        const rendered = await exportToSvg({
          elements: liveElements as unknown as Parameters<
            typeof exportToSvg
          >[0]["elements"],
          appState: {
            exportBackground: true,
            exportPadding: 16,
            exportWithDarkMode: dark,
            // Dark exports invert the whole SVG with a CSS filter, so the
            // source background stays white and renders as near-black (#121212).
            viewBackgroundColor: "#ffffff",
          },
          files: scene.files as unknown as Parameters<
            typeof exportToSvg
          >[0]["files"],
          renderEmbeddables: false,
          skipInliningFonts: true,
        });
        if (!active) {
          return;
        }
        setSvg(rendered);
      } catch (error) {
        if (!active) {
          return;
        }
        console.error("Failed to render version preview", error);
        setSvg(null);
        setRenderError("Couldn't render a preview for this version.");
      }
    };
    void render();
    return () => {
      active = false;
    };
  }, [scene, dark]);

  useEffect(() => {
    const container = canvasRef.current;
    if (!container) {
      return;
    }
    container.replaceChildren();
    if (svg) {
      container.appendChild(svg);
    }
    return () => {
      container.replaceChildren();
    };
  }, [svg]);

  if (loading) {
    return (
      <p
        className="text-xs leading-relaxed text-muted-foreground wrap-anywhere"
        role="status"
      >
        Loading preview…
      </p>
    );
  }

  if (loadError) {
    return (
      <div className="flex flex-col items-start gap-2">
        <p
          className="w-full rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
          role="alert"
        >
          {loadError}
        </p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="max-[640px]:h-10"
          onClick={() => setRetryKey((key) => key + 1)}
        >
          Try again
        </Button>
      </div>
    );
  }

  if (!sceneState) {
    return null;
  }

  const liveCount = sceneState.scene.elements.filter(
    (element) => !element.isDeleted
  ).length;

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5"
      data-theme={dark ? "dark" : "light"}
    >
      {liveCount === 0 ? (
        <p className="text-xs leading-relaxed text-muted-foreground wrap-anywhere">
          This version has no visible elements.
        </p>
      ) : renderError ? (
        <p
          className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
          role="alert"
        >
          {renderError}
        </p>
      ) : svg ? (
        <div
          ref={canvasRef}
          className={cn(
            "flex min-h-[140px] items-center justify-center overflow-hidden rounded-lg border border-border p-2 [&_svg]:block [&_svg]:h-[180px] [&_svg]:w-full",
            dark ? "bg-[#121212]" : "bg-white"
          )}
          role="img"
          aria-label={`Preview of ${sceneState.label}`}
        />
      ) : (
        <p
          className="text-xs leading-relaxed text-muted-foreground wrap-anywhere"
          role="status"
        >
          Rendering preview…
        </p>
      )}
      {sceneState.missingImages > 0 ? (
        <p
          className="text-[11.5px] leading-snug text-amber-600 wrap-anywhere dark:text-amber-400"
          role="status"
        >
          {sceneState.missingImages === 1
            ? "1 large image couldn't be loaded, so it isn't shown in this preview."
            : `${sceneState.missingImages} large images couldn't be loaded, so they aren't shown in this preview.`}
        </p>
      ) : null}
    </div>
  );
};

/**
 * HUD History chip + version history side panel. Editors can save, restore,
 * rename, and delete versions; viewers get a read-only preview.
 */
const VersionHistoryPanel = ({
  roomId,
  role,
  displayName,
  getCredential,
  snapshotsEvent = null,
}: VersionHistoryPanelProps) => {
  const canManage = canManageHistory(role);
  const [open, setOpen] = useState(false);
  const [snapshots, setSnapshots] = useState<SnapshotSummary[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [saveName, setSaveName] = useState("");
  const [saveNameError, setSaveNameError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<string | null>(null);
  const [confirmingRestore, setConfirmingRestore] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameNameError, setRenameNameError] = useState<string | null>(null);
  const [renameApiError, setRenameApiError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [focusRequestSeq, setFocusRequestSeq] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const saveInputRef = useRef<HTMLInputElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const restoreButtonRef = useRef<HTMLButtonElement | null>(null);
  const renameButtonRef = useRef<HTMLButtonElement | null>(null);
  const deleteButtonRef = useRef<HTMLButtonElement | null>(null);
  const listRetryRef = useRef<HTMLButtonElement | null>(null);

  const mountedRef = useRef(true);
  const pendingFocusRef = useRef<HistoryFocusTarget | null>(null);
  const openRef = useRef(open);
  const renamingRef = useRef(renaming);
  const busyActionRef = useRef<BusyAction>(busyAction);
  const selectedIdRef = useRef<string | null>(selectedId);
  const confirmingRestoreRef = useRef(confirmingRestore);
  const confirmingDeleteRef = useRef(confirmingDelete);
  const getCredentialRef = useRef(getCredential);
  const staleRef = useRef(false);
  const listRequestSeqRef = useRef(0);
  const lastEventSeqRef = useRef(0);

  openRef.current = open;
  renamingRef.current = renaming;
  busyActionRef.current = busyAction;
  selectedIdRef.current = selectedId;
  confirmingRestoreRef.current = confirmingRestore;
  confirmingDeleteRef.current = confirmingDelete;
  getCredentialRef.current = getCredential;

  const baseId = useId();
  const dialogId = `${baseId}-dialog`;
  const titleId = `${baseId}-title`;
  const descriptionId = `${baseId}-description`;
  const saveInputId = `${baseId}-save-name`;
  const saveHintId = `${baseId}-save-hint`;
  const saveNameErrorId = `${baseId}-save-name-error`;
  const renameInputId = `${baseId}-rename-name`;
  const renameHintId = `${baseId}-rename-hint`;
  const renameNameErrorId = `${baseId}-rename-name-error`;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const requestFocus = useCallback((target: HistoryFocusTarget) => {
    pendingFocusRef.current = target;
    setFocusRequestSeq((seq) => seq + 1);
  }, []);

  const resetActionState = useCallback(() => {
    setConfirmingRestore(false);
    setConfirmingDelete(false);
    setRenaming(false);
    setRenameDraft("");
    setRenameNameError(null);
    setRenameApiError(null);
    setActionError(null);
    setActionStatus(null);
  }, []);

  const resetTransient = useCallback(() => {
    setSelectedId(null);
    setSaveName("");
    setSaveNameError(null);
    setSaveError(null);
    setSaveStatus(null);
    setListError(null);
    resetActionState();
  }, [resetActionState]);

  // Losing edit access (for example an external downgrade) closes any inline
  // confirm/rename flow so it can't reappear stale if editing is unlocked again.
  useEffect(() => {
    if (canManage) {
      return;
    }
    resetActionState();
    setSaveNameError(null);
    setSaveError(null);
    setSaveStatus(null);
  }, [canManage, resetActionState]);

  const loadList = useCallback(async (): Promise<SnapshotSummary[] | null> => {
    const requestId = listRequestSeqRef.current + 1;
    listRequestSeqRef.current = requestId;
    setListLoading(true);
    try {
      const result = await fetchSnapshots(roomId, {
        authToken: getCredentialRef.current()?.token ?? null,
      });
      if (requestId !== listRequestSeqRef.current) {
        return null;
      }
      setListLoading(false);
      setListError(null);
      setSnapshots(result);
      const currentSelected = selectedIdRef.current;
      if (currentSelected && !result.some((item) => item.id === currentSelected)) {
        setSelectedId(null);
        resetActionState();
      }
      return result;
    } catch (error) {
      if (requestId !== listRequestSeqRef.current) {
        return null;
      }
      if (error instanceof HistoryApiError && error.aborted) {
        return null;
      }
      setListLoading(false);
      setListError(mapHistoryError(error, "load"));
      return null;
    }
  }, [roomId, resetActionState]);

  const closePanel = useCallback(
    (returnFocus = true) => {
      const wasOpen = openRef.current;
      openRef.current = false;
      listRequestSeqRef.current += 1;
      setOpen(false);
      setListLoading(false);
      resetTransient();
      if (returnFocus && wasOpen) {
        chipRef.current?.focus();
      }
    },
    [resetTransient]
  );

  const openPanel = useCallback(() => {
    resetTransient();
    if (staleRef.current) {
      staleRef.current = false;
    }
    openRef.current = true;
    setOpen(true);
    void loadList();
  }, [loadList, resetTransient]);

  const cancelRename = useCallback(() => {
    setRenaming(false);
    setRenameDraft("");
    setRenameNameError(null);
    setRenameApiError(null);
    requestFocus({ kind: "rename-button" });
  }, [requestFocus]);

  const handleRetryList = async () => {
    const result = await loadList();
    if (!mountedRef.current || !openRef.current) {
      return;
    }
    requestFocus(
      getHistoryFocusTarget(
        result
          ? {
              action: "list-retry",
              outcome: "success",
              resultSnapshotIds: result.map((snapshot) => snapshot.id),
            }
          : { action: "list-retry", outcome: "error" }
      )
    );
  };

  // Live updates: refetch while open; remember that the cached list is stale
  // when the panel is closed (it is refetched on the next open).
  useEffect(() => {
    const seq = snapshotsEvent?.seq ?? 0;
    if (seq === lastEventSeqRef.current) {
      return;
    }
    lastEventSeqRef.current = seq;
    if (!openRef.current) {
      staleRef.current = true;
      return;
    }
    void loadList();
  }, [snapshotsEvent, loadList]);

  // Escape closes the panel (or cancels an inline rename first) and Tab stays
  // inside the dialog; capture listeners keep Excalidraw shortcuts from
  // handling keys while the panel is open.
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      // Destructive confirms are modal AlertDialogs; let them own Escape/Tab.
      if (confirmingRestoreRef.current || confirmingDeleteRef.current) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (renamingRef.current) {
          cancelRename();
          return;
        }
        closePanel(true);
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      const panel = dialogRef.current;
      if (!panel) {
        return;
      }
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), [href], select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
        )
      ).filter((element) => element.getClientRects().length > 0);
      if (focusables.length === 0) {
        event.preventDefault();
        panel.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const activeInside =
        active instanceof Node && panel.contains(active) && active !== panel;
      if (event.shiftKey) {
        if (!activeInside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!activeInside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      // Clicks inside the confirmation dialogs' portal must not close the panel.
      if (confirmingRestoreRef.current || confirmingDeleteRef.current) {
        return;
      }
      const container = containerRef.current;
      if (
        container &&
        event.target instanceof Node &&
        !container.contains(event.target)
      ) {
        closePanel(false);
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("pointerdown", handlePointerDown, true);
    };
  }, [open, closePanel, cancelRename]);

  // Move focus into the dialog when opened.
  useEffect(() => {
    if (!open) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      dialogRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  // Move focus to the confirm action / rename input as they appear.
  useEffect(() => {
    if (!open) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      if (confirmingRestore) {
        document
          .querySelector<HTMLElement>('[data-confirm-restore="true"]')
          ?.focus();
      } else if (confirmingDelete) {
        document
          .querySelector<HTMLElement>('[data-confirm-delete="true"]')
          ?.focus();
      } else if (renaming) {
        const input = renameInputRef.current;
        if (input) {
          input.focus();
          input.select();
        }
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [open, confirmingRestore, confirmingDelete, renaming]);

  // Buttons that disable while an action is busy drop keyboard focus to
  // <body>; after the action settles, move focus to the policy target from
  // getHistoryFocusTarget, falling back to the name input or the dialog.
  useEffect(() => {
    if (!open) {
      pendingFocusRef.current = null;
      return;
    }
    const target = pendingFocusRef.current;
    if (!target) {
      return;
    }
    const panel = dialogRef.current;
    if (!panel) {
      pendingFocusRef.current = null;
      return;
    }
    let element: HTMLElement | null = null;
    switch (target.kind) {
      case "snapshot-entry": {
        const entries = panel.querySelectorAll<HTMLButtonElement>(
          "button[data-snapshot-id]"
        );
        for (const entry of entries) {
          if (entry.dataset.snapshotId === target.snapshotId) {
            element = entry;
            break;
          }
        }
        break;
      }
      case "save-input":
        element = saveInputRef.current;
        break;
      case "rename-input":
        element = renameInputRef.current;
        break;
      case "restore-button":
        element = restoreButtonRef.current;
        break;
      case "rename-button":
        element = renameButtonRef.current;
        break;
      case "delete-button":
        element = deleteButtonRef.current;
        break;
      case "list-retry":
        element = listRetryRef.current;
        break;
    }
    const destination = element ?? saveInputRef.current ?? panel;
    if (destination.matches(":disabled")) {
      // Wait for the busy action to finish re-enabling the control.
      return;
    }
    pendingFocusRef.current = null;
    destination.focus();
  }, [
    open,
    focusRequestSeq,
    busyAction,
    snapshots,
    confirmingRestore,
    confirmingDelete,
    renaming,
    listLoading,
    listError,
  ]);

  const beginBusy = (action: Exclude<BusyAction, null>): boolean => {
    if (busyActionRef.current !== null) {
      return false;
    }
    busyActionRef.current = action;
    setBusyAction(action);
    return true;
  };

  const endBusy = () => {
    busyActionRef.current = null;
    if (mountedRef.current) {
      setBusyAction(null);
    }
  };

  const selectSnapshot = useCallback(
    (snapshotId: string) => {
      if (busyActionRef.current !== null) {
        return;
      }
      setSelectedId(snapshotId);
      setSaveStatus(null);
      resetActionState();
    },
    [resetActionState]
  );

  const handleSaveNameChange = (value: string) => {
    setSaveName(value);
    setSaveError(null);
    setSaveStatus(null);
    const validation = validateSnapshotNameInput(value);
    setSaveNameError(validation.ok ? null : validation.error);
  };

  const handleSaveSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const validation = validateSnapshotNameInput(saveName);
    if (!validation.ok) {
      setSaveNameError(validation.error);
      saveInputRef.current?.focus();
      return;
    }
    if (!beginBusy("save")) {
      return;
    }
    setSaveNameError(null);
    setSaveError(null);
    setSaveStatus(null);
    try {
      const created = await createSnapshot(
        roomId,
        {
          name: validation.name,
          createdBy: normalizeDisplayName(displayName),
        },
        { authToken: getCredentialRef.current()?.token ?? null }
      );
      if (!mountedRef.current) {
        return;
      }
      setSnapshots((current) => [
        created,
        ...current.filter((item) => item.id !== created.id),
      ]);
      setSaveName("");
      setSaveStatus("Version saved.");
      requestFocus(
        getHistoryFocusTarget({
          action: "save",
          outcome: "success",
          createdSnapshotId: created.id,
        })
      );
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setSaveError(mapHistoryError(error, "save"));
      requestFocus(getHistoryFocusTarget({ action: "save", outcome: "error" }));
    } finally {
      endBusy();
    }
  };

  const selectedSnapshot = selectedId
    ? snapshots.find((item) => item.id === selectedId) ?? null
    : null;

  const handleRenameSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedSnapshot) {
      return;
    }
    const validation = validateSnapshotNameInput(renameDraft);
    if (!validation.ok) {
      setRenameNameError(validation.error);
      renameInputRef.current?.focus();
      return;
    }
    const currentName =
      typeof selectedSnapshot.name === "string" &&
      selectedSnapshot.name.trim().length > 0
        ? selectedSnapshot.name.trim()
        : null;
    if (validation.name === currentName) {
      setRenaming(false);
      setRenameDraft("");
      setRenameNameError(null);
      setRenameApiError(null);
      requestFocus({ kind: "rename-button" });
      return;
    }
    if (!beginBusy("rename")) {
      return;
    }
    setRenameNameError(null);
    setRenameApiError(null);
    setActionError(null);
    setActionStatus(null);
    try {
      const updated = await renameSnapshot(
        roomId,
        selectedSnapshot.id,
        validation.name,
        { authToken: getCredentialRef.current()?.token ?? null }
      );
      if (!mountedRef.current) {
        return;
      }
      setSnapshots((current) =>
        current.map((item) => (item.id === updated.id ? updated : item))
      );
      setRenaming(false);
      setRenameDraft("");
      setActionStatus("Version renamed.");
      requestFocus(
        getHistoryFocusTarget({ action: "rename", outcome: "success" })
      );
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setRenameApiError(mapHistoryError(error, "rename"));
      requestFocus(
        getHistoryFocusTarget({ action: "rename", outcome: "error" })
      );
    } finally {
      endBusy();
    }
  };

  const handleRestore = async (snapshotId: string) => {
    if (!beginBusy("restore")) {
      return;
    }
    setActionError(null);
    setActionStatus(null);
    try {
      await restoreSnapshot(
        roomId,
        snapshotId,
        { by: normalizeDisplayName(displayName) },
        { authToken: getCredentialRef.current()?.token ?? null }
      );
      if (!mountedRef.current) {
        return;
      }
      setConfirmingRestore(false);
      setActionStatus(
        "Version restored. Your previous drawing was saved as a version."
      );
      void loadList();
      requestFocus(
        getHistoryFocusTarget({ action: "restore", outcome: "success" })
      );
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setConfirmingRestore(false);
      setActionError(mapHistoryError(error, "restore"));
      requestFocus(
        getHistoryFocusTarget({ action: "restore", outcome: "error" })
      );
    } finally {
      endBusy();
    }
  };

  const handleDelete = async (snapshotId: string) => {
    if (!beginBusy("delete")) {
      return;
    }
    const previousSnapshotIds = snapshots.map((snapshot) => snapshot.id);
    setActionError(null);
    setActionStatus(null);
    try {
      await deleteSnapshot(roomId, snapshotId, {
        authToken: getCredentialRef.current()?.token ?? null,
      });
      if (!mountedRef.current) {
        return;
      }
      setSnapshots((current) =>
        current.filter((item) => item.id !== snapshotId)
      );
      setSelectedId((current) => (current === snapshotId ? null : current));
      resetActionState();
      setActionStatus("Version deleted.");
      requestFocus(
        getHistoryFocusTarget({
          action: "delete",
          outcome: "success",
          previousSnapshotIds,
          deletedSnapshotId: snapshotId,
        })
      );
    } catch (error) {
      if (!mountedRef.current) {
        return;
      }
      setConfirmingDelete(false);
      setActionError(mapHistoryError(error, "delete"));
      requestFocus(
        getHistoryFocusTarget({ action: "delete", outcome: "error" })
      );
    } finally {
      endBusy();
    }
  };

  const isBusy = busyAction !== null;
  const groups = groupSnapshotsByDay(snapshots);

  return (
    <div
      className="pointer-events-auto relative inline-flex shrink-0 items-center"
      ref={containerRef}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            ref={chipRef}
            type="button"
            variant="outline"
            size="sm"
            data-active={open ? "true" : undefined}
            className="h-6 touch-manipulation gap-1.5 rounded-full border-border/80 bg-popover/90 px-2.5 text-xs font-medium text-popover-foreground shadow-sm backdrop-blur-md motion-reduce:transition-none hover:bg-accent hover:text-accent-foreground data-[active=true]:border-primary/50 data-[active=true]:bg-primary/10 has-[>svg]:px-2.5 max-[1080px]:h-5 max-[1080px]:gap-1 max-[1080px]:px-2 max-[1080px]:has-[>svg]:px-2 max-[1080px]:text-[11px] max-[480px]:gap-[3px] max-[480px]:px-1.5 max-[480px]:has-[>svg]:px-1.5 max-[481px]:gap-[3px] max-[481px]:px-1.5 max-[481px]:has-[>svg]:px-1.5"
            aria-label="Version history"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={open ? dialogId : undefined}
            onClick={() => (open ? closePanel(false) : openPanel())}
          >
            <HistoryIcon
              className="size-3.5 max-[1080px]:size-[11px]"
              aria-hidden="true"
            />
            <span className="max-[480px]:hidden max-[481px]:hidden">History</span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>Version history</TooltipContent>
      </Tooltip>

      {open ? (
        <SidePanel
          panelRef={dialogRef}
          id={dialogId}
          titleId={titleId}
          descriptionId={descriptionId}
          title="Version history"
          description="Preview a saved version or restore the drawing to an earlier point."
          closeLabel="Close version history"
          onClose={() => closePanel(true)}
          busy={isBusy}
          data-history-panel="true"
        >
          <ScrollArea className="min-h-0 flex-1">
            <div className="flex flex-col gap-3 px-4 pt-3 pb-5 max-[640px]:px-3 max-[640px]:pb-4">
              {canManage ? (
                <form
                  className="flex min-w-0 flex-col gap-1.5 border-b border-border pb-3"
                  onSubmit={handleSaveSubmit}
                  noValidate
                >
                  <Label htmlFor={saveInputId} className="text-xs font-semibold">
                    Save version
                  </Label>
                  <div className="flex min-w-0 flex-wrap items-stretch gap-2">
                    <Input
                      ref={saveInputRef}
                      id={saveInputId}
                      className="h-10 min-w-0 flex-1 basis-[150px]"
                      type="text"
                      placeholder="Name (optional)"
                      value={saveName}
                      onChange={(event) =>
                        handleSaveNameChange(event.target.value)
                      }
                      disabled={busyAction === "save"}
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                      aria-invalid={saveNameError ? "true" : undefined}
                      aria-describedby={`${saveHintId}${
                        saveNameError ? ` ${saveNameErrorId}` : ""
                      }`}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      className="h-10 max-[640px]:h-11"
                      disabled={
                        busyAction === "save" || saveNameError !== null
                      }
                    >
                      {busyAction === "save" ? "Saving…" : "Save version"}
                    </Button>
                  </div>
                  <p
                    id={saveHintId}
                    className="text-xs leading-relaxed text-muted-foreground wrap-anywhere"
                  >
                    Optional name, up to {MAX_SNAPSHOT_NAME_LENGTH} characters.
                    Named versions are kept until deleted.
                  </p>
                  {saveNameError ? (
                    <p
                      id={saveNameErrorId}
                      className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
                      role="alert"
                    >
                      {saveNameError}
                    </p>
                  ) : null}
                  {saveError ? (
                    <p
                      className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
                      role="alert"
                    >
                      {saveError}
                    </p>
                  ) : null}
                  {saveStatus ? (
                    <p
                      className="text-xs leading-relaxed font-medium text-emerald-600 wrap-anywhere dark:text-emerald-400"
                      role="status"
                    >
                      {saveStatus}
                    </p>
                  ) : null}
                </form>
              ) : null}

              {!canManage ? (
                <p className="rounded-lg border border-border bg-muted/40 px-2.5 py-2 text-xs leading-relaxed text-foreground/90 wrap-anywhere">
                  {VIEWER_HISTORY_NOTE}
                </p>
              ) : null}

              {actionStatus ? (
                <p
                  className="text-xs leading-relaxed font-medium text-emerald-600 wrap-anywhere dark:text-emerald-400"
                  role="status"
                >
                  {actionStatus}
                </p>
              ) : null}

              <section
                className="flex min-w-0 flex-col gap-2"
                aria-label="Saved versions"
              >
                <div className="flex items-baseline justify-between gap-2">
                  <h3 className="text-[13px] leading-tight font-semibold">
                    Versions
                  </h3>
                  {listLoading && snapshots.length > 0 ? (
                    <span
                      className="text-[11px] leading-snug text-muted-foreground"
                      role="status"
                    >
                      Refreshing…
                    </span>
                  ) : null}
                </div>

                {listError ? (
                  <div className="flex flex-col items-start gap-2">
                    <p
                      className="w-full rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
                      role="alert"
                    >
                      {listError}
                    </p>
                    <Button
                      ref={listRetryRef}
                      type="button"
                      variant="outline"
                      size="sm"
                      className="max-[640px]:h-10"
                      disabled={listLoading}
                      onClick={() => {
                        void handleRetryList();
                      }}
                    >
                      {listLoading ? "Loading…" : "Try again"}
                    </Button>
                  </div>
                ) : null}

                {snapshots.length === 0 && listLoading ? (
                  <p
                    className="text-xs leading-relaxed text-muted-foreground wrap-anywhere"
                    role="status"
                  >
                    Loading versions…
                  </p>
                ) : null}

                {snapshots.length === 0 && !listLoading && !listError ? (
                  <p className="text-xs leading-relaxed text-muted-foreground wrap-anywhere">
                    No versions yet. Auto-save keeps recent versions while
                    people edit.
                  </p>
                ) : null}

                {snapshots.length > 0 ? (
                  <div
                    className="flex min-w-0 flex-col gap-3"
                    aria-busy={listLoading ? "true" : undefined}
                  >
                    {groups.map((group) => (
                      <div key={group.key} className="flex min-w-0 flex-col gap-1.5">
                        <h4 className="text-[11px] leading-tight font-semibold tracking-wide text-muted-foreground uppercase">
                          {group.label}
                        </h4>
                        <ul className="flex flex-col gap-1.5">
                          {group.snapshots.map((snapshot) => {
                            const selected = snapshot.id === selectedId;
                            const pinned = isPinnedSnapshot(snapshot);
                            const author = normalizeAuthor(
                              snapshot.createdBy
                            );
                            return (
                              <li key={snapshot.id} className="flex min-w-0 flex-col">
                                <button
                                  type="button"
                                  className={cn(
                                    "flex w-full min-w-0 flex-col items-start gap-1 rounded-lg border p-2.5 text-left text-xs leading-snug text-foreground transition-colors hover:bg-accent/50 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none",
                                    pinned
                                      ? "border-blue-500/40 bg-blue-500/10 dark:border-blue-400/30 dark:bg-blue-400/10"
                                      : "border-border bg-card",
                                    selected && "border-ring ring-2 ring-ring/30"
                                  )}
                                  aria-pressed={selected}
                                  data-snapshot-id={snapshot.id}
                                  data-snapshot-kind={snapshot.kind}
                                  onClick={() => selectSnapshot(snapshot.id)}
                                >
                                  <span className="flex max-w-full min-w-0 flex-wrap items-center gap-1.5">
                                    <span className="text-[12.5px] font-semibold wrap-anywhere">
                                      {getSnapshotLabel(snapshot)}
                                    </span>
                                    {pinned ? (
                                      <Badge
                                        variant="secondary"
                                        className="h-4 px-1.5 text-[10px] leading-none font-semibold"
                                      >
                                        {snapshot.kind === "manual"
                                          ? "Saved"
                                          : "Named"}
                                      </Badge>
                                    ) : null}
                                  </span>
                                  <span className="flex min-w-0 flex-wrap text-[11.5px] leading-snug text-muted-foreground wrap-anywhere">
                                    <time
                                      dateTime={toDateTimeAttr(
                                        snapshot.createdAt
                                      )}
                                      title={formatSnapshotAbsoluteTime(
                                        snapshot.createdAt
                                      )}
                                    >
                                      {formatSnapshotTime(snapshot.createdAt)}
                                    </time>
                                    {author ? (
                                      <span>{` · ${author}`}</span>
                                    ) : null}
                                    <span>
                                      {` · ${formatSnapshotElementCount(
                                        snapshot.elementCount
                                      )}`}
                                    </span>
                                  </span>
                                </button>

                                {selected ? (
                                  <div
                                    className="mt-1.5 flex min-w-0 flex-col gap-2 rounded-lg border border-border bg-muted/30 p-2.5"
                                    role="region"
                                    aria-label={`Preview of ${getSnapshotLabel(
                                      snapshot
                                    )}`}
                                  >
                                    <SnapshotPreview
                                      key={snapshot.id}
                                      roomId={roomId}
                                      snapshotId={snapshot.id}
                                      getCredential={getCredential}
                                    />

                                    {actionError ? (
                                      <p
                                        className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
                                        role="alert"
                                      >
                                        {actionError}
                                      </p>
                                    ) : null}

                                    {canManage ? (
                                      <>
                                        <AlertDialog
                                          open={confirmingRestore}
                                          onOpenChange={(nextOpen) => {
                                            if (
                                              !nextOpen &&
                                              busyActionRef.current === null
                                            ) {
                                              setConfirmingRestore(false);
                                              requestFocus({
                                                kind: "restore-button",
                                              });
                                            }
                                          }}
                                        >
                                          <AlertDialogContent>
                                            <AlertDialogHeader>
                                              <AlertDialogTitle>
                                                Restore this version?
                                              </AlertDialogTitle>
                                              <AlertDialogDescription>
                                                {RESTORE_CONFIRM_TEXT}
                                              </AlertDialogDescription>
                                            </AlertDialogHeader>
                                            <AlertDialogFooter>
                                              <AlertDialogCancel
                                                disabled={isBusy}
                                                className="max-[640px]:h-10"
                                              >
                                                Cancel
                                              </AlertDialogCancel>
                                              <AlertDialogAction
                                                data-confirm-restore="true"
                                                disabled={isBusy}
                                                className="max-[640px]:h-10"
                                                onClick={(event) => {
                                                  event.preventDefault();
                                                  void handleRestore(
                                                    snapshot.id
                                                  );
                                                }}
                                              >
                                                {busyAction === "restore"
                                                  ? "Restoring…"
                                                  : "Restore version"}
                                              </AlertDialogAction>
                                            </AlertDialogFooter>
                                          </AlertDialogContent>
                                        </AlertDialog>

                                        <AlertDialog
                                          open={confirmingDelete}
                                          onOpenChange={(nextOpen) => {
                                            if (
                                              !nextOpen &&
                                              busyActionRef.current === null
                                            ) {
                                              setConfirmingDelete(false);
                                              requestFocus({
                                                kind: "delete-button",
                                              });
                                            }
                                          }}
                                        >
                                          <AlertDialogContent>
                                            <AlertDialogHeader>
                                              <AlertDialogTitle>
                                                Delete this version?
                                              </AlertDialogTitle>
                                              <AlertDialogDescription>
                                                {DELETE_CONFIRM_TEXT}
                                              </AlertDialogDescription>
                                            </AlertDialogHeader>
                                            <AlertDialogFooter>
                                              <AlertDialogCancel
                                                disabled={isBusy}
                                                className="max-[640px]:h-10"
                                              >
                                                Cancel
                                              </AlertDialogCancel>
                                              <AlertDialogAction
                                                data-confirm-delete="true"
                                                variant="destructive"
                                                disabled={isBusy}
                                                className="max-[640px]:h-10"
                                                onClick={(event) => {
                                                  event.preventDefault();
                                                  void handleDelete(
                                                    snapshot.id
                                                  );
                                                }}
                                              >
                                                {busyAction === "delete"
                                                  ? "Deleting…"
                                                  : "Delete version"}
                                              </AlertDialogAction>
                                            </AlertDialogFooter>
                                          </AlertDialogContent>
                                        </AlertDialog>

                                        {!confirmingRestore &&
                                        !confirmingDelete &&
                                        !renaming ? (
                                          <div className="flex flex-wrap gap-2">
                                            <Button
                                              ref={restoreButtonRef}
                                              type="button"
                                              size="sm"
                                              className="max-[640px]:h-10"
                                              disabled={isBusy}
                                              onClick={() => {
                                                resetActionState();
                                                setConfirmingRestore(true);
                                              }}
                                            >
                                              <RotateCcw
                                                className="size-3.5"
                                                aria-hidden="true"
                                              />
                                              Restore this version
                                            </Button>
                                            <Button
                                              ref={renameButtonRef}
                                              type="button"
                                              variant="outline"
                                              size="sm"
                                              className="max-[640px]:h-10"
                                              disabled={isBusy}
                                              onClick={() => {
                                                resetActionState();
                                                setRenameDraft(
                                                  snapshot.name ?? ""
                                                );
                                                setRenaming(true);
                                              }}
                                            >
                                              <Pencil
                                                className="size-3.5"
                                                aria-hidden="true"
                                              />
                                              Rename
                                            </Button>
                                            <Button
                                              ref={deleteButtonRef}
                                              type="button"
                                              variant="destructive"
                                              size="sm"
                                              className="max-[640px]:h-10"
                                              disabled={isBusy}
                                              onClick={() => {
                                                resetActionState();
                                                setConfirmingDelete(true);
                                              }}
                                            >
                                              <Trash2
                                                className="size-3.5"
                                                aria-hidden="true"
                                              />
                                              Delete
                                            </Button>
                                          </div>
                                        ) : null}

                                        {renaming ? (
                                          <form
                                            className="flex min-w-0 flex-col gap-1.5"
                                            onSubmit={handleRenameSubmit}
                                            noValidate
                                          >
                                            <Label
                                              htmlFor={renameInputId}
                                              className="text-xs font-semibold"
                                            >
                                              Rename version
                                            </Label>
                                            <Input
                                              ref={renameInputRef}
                                              id={renameInputId}
                                              className="h-10"
                                              type="text"
                                              value={renameDraft}
                                              onChange={(event) => {
                                                const value =
                                                  event.target.value;
                                                setRenameDraft(value);
                                                setRenameApiError(null);
                                                const validation =
                                                  validateSnapshotNameInput(
                                                    value
                                                  );
                                                setRenameNameError(
                                                  validation.ok
                                                    ? null
                                                    : validation.error
                                                );
                                              }}
                                              disabled={busyAction === "rename"}
                                              autoComplete="off"
                                              autoCapitalize="none"
                                              autoCorrect="off"
                                              spellCheck={false}
                                              aria-invalid={
                                                renameNameError
                                                  ? "true"
                                                  : undefined
                                              }
                                              aria-describedby={`${renameHintId}${
                                                renameNameError
                                                  ? ` ${renameNameErrorId}`
                                                  : ""
                                              }`}
                                            />
                                            <p
                                              id={renameHintId}
                                              className="text-xs leading-relaxed text-muted-foreground wrap-anywhere"
                                            >
                                              Leave empty to remove the name.
                                            </p>
                                            {renameNameError ? (
                                              <p
                                                id={renameNameErrorId}
                                                className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
                                                role="alert"
                                              >
                                                {renameNameError}
                                              </p>
                                            ) : null}
                                            {renameApiError ? (
                                              <p
                                                className="rounded-lg border border-destructive/30 bg-destructive/10 px-2.5 py-2 text-xs leading-relaxed font-medium text-destructive wrap-anywhere"
                                                role="alert"
                                              >
                                                {renameApiError}
                                              </p>
                                            ) : null}
                                            <div className="flex flex-wrap gap-2">
                                              <Button
                                                type="submit"
                                                size="sm"
                                                className="max-[640px]:h-10"
                                                disabled={
                                                  busyAction === "rename" ||
                                                  renameNameError !== null
                                                }
                                              >
                                                {busyAction === "rename"
                                                  ? "Saving…"
                                                  : "Save name"}
                                              </Button>
                                              <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                className="max-[640px]:h-10"
                                                disabled={busyAction === "rename"}
                                                onClick={cancelRename}
                                              >
                                                Cancel
                                              </Button>
                                            </div>
                                          </form>
                                        ) : null}
                                      </>
                                    ) : null}
                                  </div>
                                ) : null}
                              </li>
                            );
                          })}
                        </ul>
                      </div>
                    ))}
                  </div>
                ) : null}
              </section>
            </div>
          </ScrollArea>
        </SidePanel>
      ) : null}
    </div>
  );
};

export default VersionHistoryPanel;
