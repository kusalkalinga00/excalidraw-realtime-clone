import { useEffect, useRef } from "react";
import { CircleCheck, OctagonX, TriangleAlert, X } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { ClientNotice, NoticeTone } from "../client-feedback";
import { noticeRole } from "../client-feedback";

export interface NoticeToastsProps {
  notices: readonly ClientNotice[];
  onDismiss: (id: string) => void;
}

const TONE_ICON: Record<NoticeTone, typeof TriangleAlert> = {
  warning: TriangleAlert,
  error: OctagonX,
  success: CircleCheck,
};

const TONE_ICON_CLASS: Record<NoticeTone, string> = {
  warning: "text-amber-600 dark:text-amber-400",
  error: "text-red-600 dark:text-red-400",
  success: "text-emerald-600 dark:text-emerald-400",
};

const NoticeToast = ({
  notice,
  toastId,
}: {
  notice: ClientNotice;
  toastId: string | number;
}) => {
  const Icon = TONE_ICON[notice.tone];
  return (
    <div
      className="pointer-events-auto flex w-[var(--width)] max-w-[calc(100vw-2rem)] items-start gap-2.5 rounded-lg border border-border bg-popover/95 py-2.5 pr-2 pl-3.5 text-sm leading-snug font-medium text-popover-foreground shadow-lg backdrop-blur-md"
      role={noticeRole(notice.tone)}
      aria-atomic="true"
      data-notice-id={notice.id}
    >
      <Icon
        className={cn("mt-0.5 size-4 shrink-0", TONE_ICON_CLASS[notice.tone])}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 wrap-anywhere">{notice.message}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        className="-mt-0.5 -mr-0.5 size-6 shrink-0 text-muted-foreground hover:text-foreground"
        aria-label="Dismiss notification"
        onClick={() => toast.dismiss(toastId)}
      >
        <X className="size-3.5" aria-hidden="true" />
      </Button>
    </div>
  );
};

/**
 * Non-blocking sync notices shown through sonner's toaster. Each notice is
 * rendered as a custom toast so its stable id, role=status/alert semantics,
 * data-notice-id attribute and dismiss control are preserved while sonner
 * handles stacking, auto-dismiss timing and deduplication.
 */
const NoticeToasts = ({ notices, onDismiss }: NoticeToastsProps) => {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;
  const activeIdsRef = useRef<Set<string>>(new Set());
  const signaturesRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    const activeIds = activeIdsRef.current;
    const signatures = signaturesRef.current;
    const nextIds = new Set(notices.map((notice) => notice.id));

    for (const id of Array.from(activeIds)) {
      if (!nextIds.has(id)) {
        activeIds.delete(id);
        signatures.delete(id);
        toast.dismiss(id);
      }
    }

    for (const notice of notices) {
      const signature = `${notice.tone}\u0000${notice.message}\u0000${
        notice.autoDismissMs ?? ""
      }`;
      if (signatures.get(notice.id) === signature) {
        continue;
      }
      activeIds.add(notice.id);
      signatures.set(notice.id, signature);

      const handleDismiss = () => {
        if (!activeIdsRef.current.delete(notice.id)) {
          return;
        }
        signaturesRef.current.delete(notice.id);
        onDismissRef.current(notice.id);
      };
      const duration =
        notice.autoDismissMs !== undefined && notice.autoDismissMs > 0
          ? notice.autoDismissMs
          : Infinity;

      toast.custom(
        (toastId) => <NoticeToast notice={notice} toastId={toastId} />,
        {
          id: notice.id,
          duration,
          dismissible: true,
          onDismiss: handleDismiss,
          onAutoClose: handleDismiss,
        }
      );
    }
  }, [notices]);

  useEffect(() => {
    const activeIds = activeIdsRef.current;
    const signatures = signaturesRef.current;
    return () => {
      const ids = Array.from(activeIds);
      activeIds.clear();
      signatures.clear();
      for (const id of ids) {
        toast.dismiss(id);
      }
    };
  }, []);

  return null;
};

export default NoticeToasts;
