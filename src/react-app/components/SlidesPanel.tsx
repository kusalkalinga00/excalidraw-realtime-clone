import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { FormEvent } from "react";
import {
  CaptureUpdateAction,
  exportToSvg,
  newElementWith,
} from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import type {
  ExcalidrawElement,
  ExcalidrawFrameElement,
  ExcalidrawMagicFrameElement,
} from "@excalidraw/excalidraw/element/types";
import {
  createSlideFrameRect,
  getOrderedSlides,
  reorderSlides,
  type ExcalidrawElementLike,
  type SlideFrame,
} from "../slides";
import PdfExportControl from "./PdfExportControl";
import "./client-feedback.css";

export interface SlidesPanelProps {
  excalidrawAPI: ExcalidrawImperativeAPI | null;
  canEdit: boolean;
  hydrated?: boolean;
  roomId: string;
  roomName: string | null;
  /** Called after slide mutations write to the scene so sync flushes promptly. */
  onSceneChanged?: () => void;
  /** Start presenter mode from the given slide (or the first slide). */
  onStartPresenting?: (slideId?: string | null) => void;
}

type SceneElement = ExcalidrawElement;
type FrameElement = ExcalidrawFrameElement | ExcalidrawMagicFrameElement;

const MAX_SLIDE_NAME_LENGTH = 80;
const THUMBNAIL_CACHE_LIMIT = 80;

const thumbnailCache = new Map<string, SVGSVGElement>();

const cacheThumbnail = (key: string, svg: SVGSVGElement): void => {
  if (thumbnailCache.has(key)) {
    thumbnailCache.delete(key);
  }
  thumbnailCache.set(key, svg);
  while (thumbnailCache.size > THUMBNAIL_CACHE_LIMIT) {
    const oldest = thumbnailCache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    thumbnailCache.delete(oldest);
  }
};

const isCompactViewport = (): boolean => {
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 480px)").matches
    );
  } catch {
    return false;
  }
};

const usePrefersDarkMode = (): boolean => {
  const [dark, setDark] = useState<boolean>(() => {
    try {
      return (
        typeof window !== "undefined" &&
        window.matchMedia("(prefers-color-scheme: dark)").matches
      );
    } catch {
      return false;
    }
  });

  useEffect(() => {
    let media: MediaQueryList;
    try {
      media = window.matchMedia("(prefers-color-scheme: dark)");
    } catch {
      return;
    }
    const update = () => setDark(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  return dark;
};

const readSceneElements = (
  api: ExcalidrawImperativeAPI | null
): SceneElement[] => {
  if (!api) {
    return [];
  }
  try {
    return api.getSceneElementsIncludingDeleted().slice() as SceneElement[];
  } catch {
    return [];
  }
};

const isFrameElement = (element: SceneElement): element is FrameElement =>
  element.type === "frame" || element.type === "magicframe";

const collectFrameExportElements = (
  frame: FrameElement,
  elements: readonly SceneElement[]
): SceneElement[] => {
  const ids = new Set<string>([frame.id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const element of elements) {
      if (element.isDeleted || ids.has(element.id)) {
        continue;
      }
      const candidate = element as SceneElement & { containerId?: unknown };
      const inFrame =
        typeof element.frameId === "string" && ids.has(element.frameId);
      const inContainer =
        typeof candidate.containerId === "string" &&
        ids.has(candidate.containerId);
      if (inFrame || inContainer) {
        ids.add(element.id);
        changed = true;
      }
    }
  }
  return elements.filter((element) => ids.has(element.id));
};

const buildThumbnailCacheKey = (
  frame: FrameElement,
  exportElements: readonly SceneElement[],
  dark: boolean
): string => {
  const versions = exportElements
    .map(
      (element) =>
        `${element.id}:${element.version}:${element.versionNonce}:${
          element.isDeleted ? 1 : 0
        }`
    )
    .sort()
    .join("|");
  const fileIds = exportElements
    .map((element) => {
      const fileId = (element as SceneElement & { fileId?: unknown }).fileId;
      return typeof fileId === "string" ? fileId : "";
    })
    .sort()
    .join(",");
  return `${dark ? "dark" : "light"}|${frame.id}:${frame.version}:${
    frame.versionNonce
  }:${frame.name ?? ""}:${frame.x},${frame.y},${frame.width},${
    frame.height
  }|${versions}|${fileIds}`;
};

const randomSeed = (): number => {
  try {
    const values = new Uint32Array(1);
    crypto.getRandomValues(values);
    return values[0] & 0x7fffffff;
  } catch {
    return Math.floor(Math.random() * 0x7fffffff);
  }
};

const createSlideElementId = (): string =>
  `slide-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 10)}`;

const createSlideFrameElement = (
  rect: { x: number; y: number; width: number; height: number },
  slideOrder: number
): FrameElement => {
  const now = Date.now();
  return {
    id: createSlideElementId(),
    type: "frame",
    x: rect.x,
    y: rect.y,
    width: rect.width,
    height: rect.height,
    angle: 0,
    strokeColor: "#bbb",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    roundness: null,
    seed: randomSeed(),
    version: 1,
    versionNonce: randomSeed(),
    index: null,
    isDeleted: false,
    groupIds: [],
    frameId: null,
    boundElements: null,
    updated: now,
    link: null,
    locked: false,
    name: null,
    customData: { slideOrder },
  } as FrameElement;
};

const SlidesIcon = () => (
  <svg
    className="excal-client-slides__icon"
    width="13"
    height="13"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <rect x="2" y="3" width="12" height="8.5" rx="1.5" />
    <path d="M5.5 14h5M8 11.5V14" />
    <path d="M7 5.5l2.5 1.5L7 8.5z" fill="currentColor" stroke="none" />
  </svg>
);

interface SlideThumbnailProps {
  slide: SlideFrame;
  frame: FrameElement;
  elements: readonly SceneElement[];
  files: ReturnType<ExcalidrawImperativeAPI["getFiles"]> | null;
  dark: boolean;
}

/**
 * Lazy frame thumbnail: renders only once scrolled near the viewport and
 * caches the exported SVG by frame + element versions.
 */
const SlideThumbnail = ({
  slide,
  frame,
  elements,
  files,
  dark,
}: SlideThumbnailProps) => {
  const holderRef = useRef<HTMLDivElement | null>(null);
  const [visible, setVisible] = useState(false);
  const [state, setState] = useState<"idle" | "loading" | "ready" | "error">(
    "idle"
  );

  const exportElements = collectFrameExportElements(frame, elements);
  const cacheKey = buildThumbnailCacheKey(frame, exportElements, dark);
  const latestRenderInputRef = useRef({ exportElements, files, frame });
  latestRenderInputRef.current = { exportElements, files, frame };

  useEffect(() => {
    const node = holderRef.current;
    if (!node) {
      return;
    }
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "120px" }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) {
      return;
    }
    const holder = holderRef.current;
    if (!holder) {
      return;
    }
    const cached = thumbnailCache.get(cacheKey);
    if (cached) {
      holder.replaceChildren(cached.cloneNode(true));
      setState("ready");
      return;
    }
    let cancelled = false;
    setState("loading");
    const render = async () => {
      try {
        const {
          exportElements: elementsToRender,
          files: filesToRender,
          frame: frameToRender,
        } = latestRenderInputRef.current;
        const rendered = await exportToSvg({
          elements: elementsToRender as unknown as Parameters<
            typeof exportToSvg
          >[0]["elements"],
          appState: {
            exportBackground: true,
            exportPadding: 16,
            exportWithDarkMode: dark,
            viewBackgroundColor: "#ffffff",
          },
          files: filesToRender as unknown as Parameters<
            typeof exportToSvg
          >[0]["files"],
          exportingFrame: frameToRender as unknown as Parameters<
            typeof exportToSvg
          >[0]["exportingFrame"],
          renderEmbeddables: false,
          skipInliningFonts: true,
        });
        if (cancelled) {
          return;
        }
        cacheThumbnail(cacheKey, rendered);
        holder.replaceChildren(rendered.cloneNode(true));
        setState("ready");
      } catch (error) {
        if (cancelled) {
          return;
        }
        console.error("Failed to render slide thumbnail", error);
        setState("error");
      }
    };
    void render();
    return () => {
      cancelled = true;
    };
  }, [visible, cacheKey, dark]);

  return (
    <div
      ref={holderRef}
      className="excal-client-slides__thumb"
      data-slide-thumbnail={slide.id}
      data-thumbnail-state={state}
      aria-hidden="true"
    />
  );
};

const trapTabKey = (event: KeyboardEvent, panel: HTMLElement | null): void => {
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

const validateSlideName = (
  value: string
): { ok: true; name: string | null } | { ok: false; error: string } => {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return { ok: true, name: null };
  }
  if (trimmed.length > MAX_SLIDE_NAME_LENGTH) {
    return {
      ok: false,
      error: `Slide name must be ${MAX_SLIDE_NAME_LENGTH} characters or fewer.`,
    };
  }
  return { ok: true, name: trimmed };
};

const SlidesPanel = ({
  excalidrawAPI,
  canEdit,
  hydrated = false,
  roomId,
  roomName,
  onSceneChanged,
  onStartPresenting,
}: SlidesPanelProps) => {
  const dark = usePrefersDarkMode();
  const baseId = useId();
  const dialogId = `${baseId}-slides-dialog`;
  const titleId = `${baseId}-slides-title`;
  const descriptionId = `${baseId}-slides-description`;
  const renameInputId = `${baseId}-slide-rename`;
  const renameErrorId = `${baseId}-slide-rename-error`;

  const [open, setOpen] = useState(false);
  const [selectedSlideId, setSelectedSlideId] = useState<string | null>(null);
  const [renamingSlideId, setRenamingSlideId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(
    null
  );
  const [status, setStatus] = useState<string | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [, setSceneTick] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const deleteConfirmRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const renamingSlideIdRef = useRef(renamingSlideId);
  const confirmingDeleteIdRef = useRef(confirmingDeleteId);
  const canEditRef = useRef(canEdit);
  const onSceneChangedRef = useRef(onSceneChanged);
  const onStartPresentingRef = useRef(onStartPresenting);

  openRef.current = open;
  renamingSlideIdRef.current = renamingSlideId;
  confirmingDeleteIdRef.current = confirmingDeleteId;
  canEditRef.current = canEdit;
  onSceneChangedRef.current = onSceneChanged;
  onStartPresentingRef.current = onStartPresenting;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Re-read the scene whenever Excalidraw changes (local drawing, remote
  // snapshots, programmatic slide mutations) so the count/list stays live.
  useEffect(() => {
    const api = excalidrawAPI;
    if (!api) {
      return;
    }
    const bump = () => setSceneTick((tick) => tick + 1);
    const unsubscribe = api.onChange(bump);
    bump();
    return () => {
      unsubscribe();
    };
  }, [excalidrawAPI, hydrated]);

  const elements = readSceneElements(excalidrawAPI);
  const slides = getOrderedSlides(elements as unknown as ExcalidrawElementLike[]);
  const files = excalidrawAPI ? excalidrawAPI.getFiles() : null;
  const selectedSlide =
    (selectedSlideId
      ? slides.find((slide) => slide.id === selectedSlideId)
      : undefined) ?? null;

  const focusSlideButton = useCallback(
    (slideId: string, selector: string) => {
      requestAnimationFrame(() => {
        if (!mountedRef.current) {
          return;
        }
        const rows =
          dialogRef.current?.querySelectorAll<HTMLElement>("[data-slide-id]");
        let target: HTMLElement | null = null;
        if (rows) {
          for (const row of rows) {
            if (row.dataset.slideId === slideId) {
              target = row.querySelector<HTMLElement>(selector);
              break;
            }
          }
        }
        target?.focus({ preventScroll: true });
      });
    },
    []
  );

  const closePanel = useCallback((returnFocus = true) => {
    const wasOpen = openRef.current;
    openRef.current = false;
    setOpen(false);
    setRenamingSlideId(null);
    setRenameDraft("");
    setRenameError(null);
    setConfirmingDeleteId(null);
    setStatus(null);
    setDragIndex(null);
    setDragOverIndex(null);
    if (returnFocus && wasOpen) {
      requestAnimationFrame(() => {
        if (mountedRef.current) {
          chipRef.current?.focus();
        }
      });
    }
  }, []);

  const openPanel = useCallback(() => {
    openRef.current = true;
    setOpen(true);
    setStatus(null);
    setRenamingSlideId(null);
    setRenameDraft("");
    setRenameError(null);
    setConfirmingDeleteId(null);
  }, []);

  const cancelRename = useCallback(
    (slideId?: string) => {
      const targetId = slideId ?? renamingSlideIdRef.current;
      setRenamingSlideId(null);
      setRenameDraft("");
      setRenameError(null);
      if (targetId) {
        focusSlideButton(targetId, ".excal-client-slides__action--rename");
      }
    },
    [focusSlideButton]
  );

  const cancelDelete = useCallback(
    (slideId?: string) => {
      const targetId = slideId ?? confirmingDeleteIdRef.current;
      setConfirmingDeleteId(null);
      if (targetId) {
        focusSlideButton(targetId, ".excal-client-slides__action--delete");
      }
    },
    [focusSlideButton]
  );

  // Losing edit access closes any open inline rename/confirm flow.
  useEffect(() => {
    if (canEdit) {
      return;
    }
    setRenamingSlideId(null);
    setRenameDraft("");
    setRenameError(null);
    setConfirmingDeleteId(null);
    setDragIndex(null);
    setDragOverIndex(null);
  }, [canEdit]);

  // Escape closes the panel (or cancels inline rename/confirm first) and Tab
  // stays inside the dialog; capture listeners keep Excalidraw shortcuts from
  // handling keys while the panel is open.
  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      // The PDF export dialog is a modal above the panel; let its own
      // Escape/Tab handling run without closing the panel underneath.
      if (exportDialogOpen) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        if (renamingSlideIdRef.current !== null) {
          cancelRename();
          return;
        }
        if (confirmingDeleteIdRef.current !== null) {
          cancelDelete();
          return;
        }
        closePanel(true);
        return;
      }
      if (event.key !== "Tab") {
        return;
      }
      trapTabKey(event, dialogRef.current);
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (exportDialogOpen) {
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
  }, [open, exportDialogOpen, closePanel, cancelRename, cancelDelete]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      dialogRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open || renamingSlideId === null) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      const input = renameInputRef.current;
      if (input) {
        input.focus();
        input.select();
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [open, renamingSlideId]);

  useEffect(() => {
    if (!open || confirmingDeleteId === null) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      deleteConfirmRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, confirmingDeleteId]);

  const applySceneElements = (nextElements: readonly SceneElement[]): void => {
    const api = excalidrawAPI;
    if (!api) {
      return;
    }
    api.updateScene({
      elements: nextElements as unknown as Parameters<
        ExcalidrawImperativeAPI["updateScene"]
      >[0]["elements"],
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    onSceneChangedRef.current?.();
    setSceneTick((tick) => tick + 1);
  };

  const handleSelectSlide = (slide: SlideFrame): void => {
    const api = excalidrawAPI;
    if (!api) {
      return;
    }
    const frame = elements.find(
      (element) => element.id === slide.id && !element.isDeleted && isFrameElement(element)
    );
    if (!frame) {
      return;
    }
    setSelectedSlideId(slide.id);
    api.scrollToContent(
      frame as unknown as Parameters<
        ExcalidrawImperativeAPI["scrollToContent"]
      >[0],
      { fitToViewport: true, viewportZoomFactor: 0.9, animate: true }
    );
    if (isCompactViewport()) {
      closePanel(true);
    }
  };

  const handleStartPresenting = (): void => {
    if (slides.length === 0) {
      return;
    }
    const startId = selectedSlide?.id ?? slides[0]?.id ?? null;
    onStartPresentingRef.current?.(startId);
  };

  const handleReorder = (fromIndex: number, toIndex: number): void => {
    if (!canEditRef.current || fromIndex === toIndex) {
      return;
    }
    const order = reorderSlides(slides, fromIndex, toIndex);
    if (order.size === 0) {
      return;
    }
    const updates = new Map<string, SceneElement>();
    for (const element of elements) {
      const nextOrder = order.get(element.id);
      if (nextOrder === undefined) {
        continue;
      }
      const currentOrder = (
        element.customData as { slideOrder?: unknown } | undefined
      )?.slideOrder;
      if (currentOrder === nextOrder) {
        continue;
      }
      updates.set(
        element.id,
        newElementWith(element, {
          customData: { ...(element.customData ?? {}), slideOrder: nextOrder },
        }) as SceneElement
      );
    }
    if (updates.size === 0) {
      return;
    }
    applySceneElements(
      elements.map((element) => updates.get(element.id) ?? element)
    );
    setStatus("Slide order updated.");
  };

  const handleMove = (slide: SlideFrame, direction: -1 | 1): void => {
    const from = slides.findIndex((item) => item.id === slide.id);
    const to = from + direction;
    if (from === -1 || to < 0 || to >= slides.length) {
      return;
    }
    handleReorder(from, to);
    focusSlideButton(
      slide.id,
      direction === -1
        ? ".excal-client-slides__action--move-up"
        : ".excal-client-slides__action--move-down"
    );
  };

  const handleAddSlide = (): void => {
    if (!canEditRef.current) {
      return;
    }
    const api = excalidrawAPI;
    if (!api) {
      return;
    }
    const appState = api.getAppState();
    const zoomValue =
      Number.isFinite(appState.zoom?.value) && appState.zoom.value > 0
        ? appState.zoom.value
        : 1;
    const zoom = zoomValue;
    const viewportCenter = {
      x:
        (Number.isFinite(appState.width) ? appState.width : 0) / 2 / zoom -
        (Number.isFinite(appState.scrollX) ? appState.scrollX : 0),
      y:
        (Number.isFinite(appState.height) ? appState.height : 0) / 2 / zoom -
        (Number.isFinite(appState.scrollY) ? appState.scrollY : 0),
    };
    const rect = createSlideFrameRect(slides, viewportCenter);
    const frame = createSlideFrameElement(rect, slides.length);
    applySceneElements([...elements, frame]);
    setSelectedSlideId(frame.id);
    setStatus("Slide added.");
    requestAnimationFrame(() => {
      const currentApi = excalidrawAPI;
      if (!currentApi) {
        return;
      }
      const fresh = currentApi
        .getSceneElementsIncludingDeleted()
        .find((element) => element.id === frame.id);
      if (fresh) {
        currentApi.scrollToContent(
          fresh as unknown as Parameters<
            ExcalidrawImperativeAPI["scrollToContent"]
          >[0],
          { fitToViewport: true, viewportZoomFactor: 0.9, animate: true }
        );
      }
      focusSlideButton(frame.id, ".excal-client-slides__select");
    });
  };

  const startRename = (slide: SlideFrame): void => {
    if (!canEditRef.current) {
      return;
    }
    const frame = elements.find((element) => element.id === slide.id);
    if (!frame || !isFrameElement(frame)) {
      return;
    }
    setConfirmingDeleteId(null);
    setRenamingSlideId(slide.id);
    setRenameDraft(frame.name ?? "");
    setRenameError(null);
    setStatus(null);
  };

  const submitRename = (event: FormEvent, slideId: string): void => {
    event.preventDefault();
    if (!canEditRef.current) {
      return;
    }
    const frame = elements.find(
      (element) =>
        element.id === slideId && !element.isDeleted && isFrameElement(element)
   );
    if (!frame || !isFrameElement(frame)) {
      return;
    }
    const validation = validateSlideName(renameDraft);
    if (!validation.ok) {
      setRenameError(validation.error);
      return;
    }
    const nextName = validation.name;
    if ((frame.name ?? null) !== nextName) {
      const updated = newElementWith(frame, { name: nextName }) as SceneElement;
      applySceneElements(
        elements.map((element) =>
          element.id === slideId ? updated : element
        )
      );
      setStatus(nextName ? "Slide renamed." : "Slide name cleared.");
    }
    setRenamingSlideId(null);
    setRenameDraft("");
    setRenameError(null);
    focusSlideButton(slideId, ".excal-client-slides__action--rename");
  };

  const requestDelete = (slide: SlideFrame): void => {
    if (!canEditRef.current) {
      return;
    }
    setRenamingSlideId(null);
    setRenameDraft("");
    setRenameError(null);
    setConfirmingDeleteId(slide.id);
    setStatus(null);
  };

  const handleDeleteSlide = (slide: SlideFrame): void => {
    if (!canEditRef.current) {
      return;
    }
    const frame = elements.find(
      (element) =>
        element.id === slide.id && !element.isDeleted && isFrameElement(element)
    );
    if (!frame || !isFrameElement(frame)) {
      return;
    }
    const updates = new Map<string, SceneElement>();
    updates.set(
      frame.id,
      newElementWith(frame, { isDeleted: true }) as SceneElement
    );
    // Excalidraw semantics: deleting a frame keeps its contents on the canvas
    // and clears their frameId instead of tombstoning them.
    for (const element of elements) {
      if (
        element.id !== frame.id &&
        !element.isDeleted &&
        element.frameId === frame.id
      ) {
        updates.set(
          element.id,
          newElementWith(element, { frameId: null }) as SceneElement
        );
      }
    }
    applySceneElements(
      elements.map((element) => updates.get(element.id) ?? element)
    );
    setConfirmingDeleteId(null);
    if (selectedSlideId === slide.id) {
      setSelectedSlideId(null);
    }
    setStatus("Slide deleted. Its elements stay on the canvas.");
    const remaining = slides.filter((item) => item.id !== slide.id);
    if (remaining.length === 0) {
      requestAnimationFrame(() => {
        if (!mountedRef.current) {
          return;
        }
        dialogRef.current
          ?.querySelector<HTMLElement>(".excal-client-slides__add")
          ?.focus({ preventScroll: true });
      });
    } else {
      const nextIndex = Math.min(slide.index, remaining.length - 1);
      focusSlideButton(remaining[nextIndex].id, ".excal-client-slides__select");
    }
  };

  return (
    <div className="excal-client-slides" ref={containerRef}>
      <button
        ref={chipRef}
        type="button"
        className={`excal-client-slides__chip${
          open ? " excal-client-slides__chip--active" : ""
        }`}
        aria-label={`Slides, ${slides.length} ${
          slides.length === 1 ? "slide" : "slides"
        }`}
        title="Slides"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onClick={() => (open ? closePanel(false) : openPanel())}
      >
        <SlidesIcon />
        <span className="excal-client-slides__chip-label">Slides</span>
        <span className="excal-client-slides__count" aria-hidden="true">
          {slides.length}
        </span>
        <span className="excal-client-slides__sr-only">
          {`${slides.length} ${slides.length === 1 ? "slide" : "slides"}`}
        </span>
      </button>

      {open ? (
        <div
          ref={dialogRef}
          id={dialogId}
          className="excal-client-slides__panel"
          role="dialog"
          aria-labelledby={titleId}
          aria-describedby={descriptionId}
          tabIndex={-1}
          data-slides-panel="true"
        >
          <div className="excal-client-slides__header">
            <div className="excal-client-slides__header-text">
              <h2 id={titleId} className="excal-client-slides__title">
                Slides
              </h2>
              <p
                id={descriptionId}
                className="excal-client-slides__description"
              >
                Turn canvas frames into a presentation. Present fullscreen and
                let others follow along.
              </p>
            </div>
            <button
              type="button"
              className="excal-client-slides__close"
              aria-label="Close slides"
              title="Close"
              onClick={() => closePanel(true)}
            >
              ×
            </button>
          </div>

          <div className="excal-client-slides__body">
            <div className="excal-client-slides__toolbar">
              <button
                type="button"
                className="excal-client-slides__button excal-client-slides__button--primary excal-client-slides__present"
                disabled={slides.length === 0}
                title="Present (Alt+P)"
                onClick={handleStartPresenting}
              >
                Present
              </button>
              {canEdit ? (
                <button
                  type="button"
                  className="excal-client-slides__button excal-client-slides__add"
                  onClick={handleAddSlide}
                >
                  Add slide
                </button>
              ) : null}
              <PdfExportControl
                excalidrawAPI={excalidrawAPI}
                roomId={roomId}
                roomName={roomName}
                slideCount={slides.length}
                onDialogOpenChange={setExportDialogOpen}
              />
            </div>

            {!canEdit ? (
              <p className="excal-client-slides__note">
                Viewers can present and follow along. Only editors can add,
                reorder, rename, or delete slides.
              </p>
            ) : null}

            {status ? (
              <p className="excal-client-slides__status" role="status">
                {status}
              </p>
            ) : null}

            {slides.length === 0 ? (
              <div className="excal-client-slides__empty">
                <p className="excal-client-slides__empty-text">
                  Add a frame to start a presentation
                </p>
                {canEdit ? (
                  <button
                    type="button"
                    className="excal-client-slides__button excal-client-slides__button--primary excal-client-slides__add"
                    onClick={handleAddSlide}
                  >
                    Add slide
                  </button>
                ) : null}
                <p className="excal-client-slides__hint">
                  Draw a frame on the canvas or add one here.
                </p>
              </div>
            ) : (
              <ol className="excal-client-slides__list">
                {slides.map((slide) => {
                  const frameElement = elements.find(
                    (element) =>
                      element.id === slide.id &&
                      !element.isDeleted &&
                      isFrameElement(element)
                  ) as FrameElement | undefined;
                  const isRenaming = renamingSlideId === slide.id;
                  const isConfirmingDelete = confirmingDeleteId === slide.id;
                  const isDragging = dragIndex === slide.index;
                  const isDragOver =
                    dragOverIndex === slide.index && dragIndex !== slide.index;
                  const isSelected = selectedSlideId === slide.id;
                  return (
                    <li
                      key={slide.id}
                      className={`excal-client-slides__entry${
                        isDragging ? " excal-client-slides__entry--dragging" : ""
                      }${
                        isDragOver ? " excal-client-slides__entry--dragover" : ""
                      }`}
                      data-slide-id={slide.id}
                      data-slide-index={slide.index}
                      draggable={canEdit && !isRenaming && !isConfirmingDelete}
                      onDragStart={(event) => {
                        if (!canEditRef.current) {
                          return;
                        }
                        event.dataTransfer.effectAllowed = "move";
                        try {
                          event.dataTransfer.setData(
                            "text/plain",
                            String(slide.index)
                          );
                        } catch {
                          // DataTransfer can be unavailable in some browsers.
                        }
                        setDragIndex(slide.index);
                        setDragOverIndex(slide.index);
                      }}
                      onDragOver={(event) => {
                        if (dragIndex === null) {
                          return;
                        }
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "move";
                        if (dragOverIndex !== slide.index) {
                          setDragOverIndex(slide.index);
                        }
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        const sourceIndex = dragIndex;
                        setDragIndex(null);
                        setDragOverIndex(null);
                        if (sourceIndex !== null && sourceIndex !== slide.index) {
                          handleReorder(sourceIndex, slide.index);
                        }
                      }}
                      onDragEnd={() => {
                        setDragIndex(null);
                        setDragOverIndex(null);
                      }}
                    >
                      <div className="excal-client-slides__row">
                        <button
                          type="button"
                          className={`excal-client-slides__select${
                            isSelected
                              ? " excal-client-slides__select--selected"
                              : ""
                          }`}
                          aria-label={`Show slide ${slide.index + 1}: ${
                            slide.name
                          }`}
                          title="Show on canvas"
                          onClick={() => handleSelectSlide(slide)}
                        >
                          {frameElement ? (
                            <SlideThumbnail
                              slide={slide}
                              frame={frameElement}
                              elements={elements}
                              files={files}
                              dark={dark}
                            />
                          ) : (
                            <span className="excal-client-slides__thumb" />
                          )}
                        </button>
                        <div className="excal-client-slides__meta">
                          <button
                            type="button"
                            className="excal-client-slides__name"
                            onClick={() => handleSelectSlide(slide)}
                          >
                            <span className="excal-client-slides__number">
                              {slide.index + 1}
                            </span>
                            <span className="excal-client-slides__name-text">
                              {slide.name}
                            </span>
                            {canEdit ? (
                              <span
                                className="excal-client-slides__drag"
                                title="Drag to reorder"
                                aria-hidden="true"
                              >
                                ⋮⋮
                              </span>
                            ) : null}
                          </button>

                          {isRenaming ? (
                            <form
                              className="excal-client-slides__rename"
                              onSubmit={(event) =>
                                submitRename(event, slide.id)
                              }
                              noValidate
                            >
                              <label
                                htmlFor={renameInputId}
                                className="excal-client-slides__sr-only"
                              >
                                Slide name
                              </label>
                              <input
                                ref={renameInputRef}
                                id={renameInputId}
                                className="excal-client-slides__input"
                                type="text"
                                value={renameDraft}
                                placeholder={`Slide ${slide.index + 1}`}
                                onChange={(event) => {
                                  setRenameDraft(event.target.value);
                                  setRenameError(null);
                                }}
                                onKeyDown={(event) => {
                                  if (event.key === "Escape") {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    cancelRename(slide.id);
                                  }
                                }}
                                autoComplete="off"
                                autoCapitalize="none"
                                autoCorrect="off"
                                spellCheck={false}
                                aria-invalid={
                                  renameError ? "true" : undefined
                                }
                                aria-describedby={
                                  renameError ? renameErrorId : undefined
                                }
                              />
                              {renameError ? (
                                <p
                                  id={renameErrorId}
                                  className="excal-client-slides__error"
                                  role="alert"
                                >
                                  {renameError}
                                </p>
                              ) : null}
                              <div className="excal-client-slides__actions">
                                <button
                                  type="submit"
                                  className="excal-client-slides__button excal-client-slides__button--primary excal-client-slides__button--small"
                                >
                                  Save name
                                </button>
                                <button
                                  type="button"
                                  className="excal-client-slides__button excal-client-slides__button--small"
                                  onClick={() => cancelRename(slide.id)}
                                >
                                  Cancel
                                </button>
                              </div>
                            </form>
                          ) : null}

                          {isConfirmingDelete ? (
                            <div
                              className="excal-client-slides__confirm"
                              role="group"
                              aria-label={`Confirm deleting ${slide.name}`}
                            >
                              <p className="excal-client-slides__confirm-text">
                                Delete this slide? The frame is removed; its
                                elements stay on the canvas.
                              </p>
                              <div className="excal-client-slides__actions">
                                <button
                                  ref={deleteConfirmRef}
                                  type="button"
                                  className="excal-client-slides__button excal-client-slides__button--danger excal-client-slides__button--small"
                                  onClick={() => handleDeleteSlide(slide)}
                                >
                                  Delete slide
                                </button>
                                <button
                                  type="button"
                                  className="excal-client-slides__button excal-client-slides__button--small"
                                  onClick={() => cancelDelete(slide.id)}
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </div>

                      {canEdit && !isRenaming && !isConfirmingDelete ? (
                        <div className="excal-client-slides__actions">
                          <button
                            type="button"
                            className="excal-client-slides__button excal-client-slides__button--small excal-client-slides__action--move-up"
                            disabled={slide.index === 0}
                            aria-label={`Move ${slide.name} up`}
                            title="Move up"
                            onClick={() => handleMove(slide, -1)}
                          >
                            ↑ Up
                          </button>
                          <button
                            type="button"
                            className="excal-client-slides__button excal-client-slides__button--small excal-client-slides__action--move-down"
                            disabled={slide.index === slides.length - 1}
                            aria-label={`Move ${slide.name} down`}
                            title="Move down"
                            onClick={() => handleMove(slide, 1)}
                          >
                            ↓ Down
                          </button>
                          <button
                            type="button"
                            className="excal-client-slides__button excal-client-slides__button--small excal-client-slides__action--rename"
                            aria-label={`Rename ${slide.name}`}
                            onClick={() => startRename(slide)}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            className="excal-client-slides__button excal-client-slides__button--small excal-client-slides__button--danger excal-client-slides__action--delete"
                            aria-label={`Delete ${slide.name}`}
                            onClick={() => requestDelete(slide)}
                          >
                            Delete
                          </button>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
};

export default SlidesPanel;
