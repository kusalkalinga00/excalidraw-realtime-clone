import { Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export interface NewRoomButtonProps {
  creatingRoom: boolean;
  onNewRoom: () => void;
  size?: "default" | "lg";
  className?: string;
}

const NewRoomButton = ({
  creatingRoom,
  onNewRoom,
  size = "lg",
  className,
}: NewRoomButtonProps) => (
  <Button
    type="button"
    size={size}
    className={cn(
      "h-12 rounded-xl px-6 text-base font-semibold shadow-sm",
      className
    )}
    onClick={onNewRoom}
    disabled={creatingRoom}
    aria-busy={creatingRoom || undefined}
  >
    <Plus aria-hidden="true" />
    {creatingRoom ? "Opening…" : "New room"}
  </Button>
);

export default NewRoomButton;
