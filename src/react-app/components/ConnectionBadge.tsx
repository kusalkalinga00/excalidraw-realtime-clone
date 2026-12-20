import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type {
  ConnectionStatus,
  ConnectionStatusTone,
} from "../client-feedback";
import { getConnectionStatusMeta } from "../client-feedback";

export interface ConnectionBadgeProps {
  status: ConnectionStatus;
}

const TONE_DOT_CLASS: Record<ConnectionStatusTone, string> = {
  success: "bg-emerald-500",
  pending: "bg-amber-500",
  danger: "animate-pulse bg-red-500 motion-reduce:animate-none",
};

/**
 * Passive, accessible connection status pill. `pointer-events: none` keeps it
 * from ever intercepting canvas/toolbar/menu interactions.
 */
const ConnectionBadge = ({ status }: ConnectionBadgeProps) => {
  const meta = getConnectionStatusMeta(status);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="pointer-events-auto inline-flex">
          <Badge
            variant="outline"
            className={cn(
              "pointer-events-none h-6 gap-1.5 rounded-full border-border/80 bg-popover/90 px-2.5 text-xs font-medium text-popover-foreground shadow-sm select-none backdrop-blur-md motion-reduce:transition-none",
              "max-[1080px]:h-5 max-[1080px]:gap-1 max-[1080px]:px-2 max-[1080px]:text-[11px]",
              "max-[480px]:relative max-[480px]:p-1.5 max-[481px]:relative max-[481px]:p-1.5"
            )}
            role="status"
            aria-live="polite"
            aria-atomic="true"
            data-status={status}
            title={meta.description}
          >
            <span
              className={cn(
                "size-2 shrink-0 rounded-full max-[1080px]:size-1.5",
                TONE_DOT_CLASS[meta.tone]
              )}
              aria-hidden="true"
            />
            <span className="max-[481px]:sr-only">
              <span className="max-[480px]:sr-only">{meta.label}</span>
            </span>
          </Badge>
        </span>
      </TooltipTrigger>
      <TooltipContent>{meta.description}</TooltipContent>
    </Tooltip>
  );
};

export default ConnectionBadge;
