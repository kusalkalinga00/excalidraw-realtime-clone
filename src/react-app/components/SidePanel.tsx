import type { HTMLAttributes, ReactNode, Ref } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface SidePanelProps
  extends Omit<HTMLAttributes<HTMLDivElement>, "title"> {
  panelRef?: Ref<HTMLDivElement>;
  titleId: string;
  descriptionId: string;
  title: string;
  description: string;
  closeLabel: string;
  closeTitle?: string;
  onClose: () => void;
  busy?: boolean;
  children: ReactNode;
}

/**
 * Shared right-docked panel shell for Comments, Version history and Slides.
 * It stays non-modal on desktop (no backdrop) so the canvas remains usable,
 * and becomes a full-width sheet below the 640px breakpoint.
 */
const SidePanel = ({
  panelRef,
  id,
  titleId,
  descriptionId,
  title,
  description,
  closeLabel,
  closeTitle,
  onClose,
  busy,
  className,
  children,
  ...props
}: SidePanelProps) => (
  <div
    ref={panelRef}
    id={id}
    role="dialog"
    aria-labelledby={titleId}
    aria-describedby={descriptionId}
    aria-busy={busy ? "true" : undefined}
    tabIndex={-1}
    data-slot="side-panel"
    className={cn(
      "pointer-events-auto fixed top-11 bottom-0 right-0 z-[35] flex w-full max-w-full flex-col overflow-hidden border-l border-border bg-background text-foreground shadow-2xl outline-none animate-in fade-in slide-in-from-right-4 duration-200 motion-reduce:animate-none max-[1080px]:top-[26px] max-[640px]:border-l-0 sm:w-[390px]",
      className
    )}
    {...props}
  >
    <div className="flex shrink-0 items-start justify-between gap-2.5 border-b border-border px-4 py-3.5 max-[640px]:px-3 max-[640px]:py-3">
      <div className="min-w-0">
        <h2
          id={titleId}
          className="text-base leading-tight font-semibold tracking-tight"
        >
          {title}
        </h2>
        <p
          id={descriptionId}
          className="mt-1 text-xs leading-relaxed text-muted-foreground wrap-anywhere"
        >
          {description}
        </p>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="-mt-1 -mr-1 shrink-0 max-[640px]:size-10"
        aria-label={closeLabel}
        title={closeTitle}
        onClick={onClose}
      >
        <X className="size-4" aria-hidden="true" />
      </Button>
    </div>
    {children}
  </div>
);

export default SidePanel;
