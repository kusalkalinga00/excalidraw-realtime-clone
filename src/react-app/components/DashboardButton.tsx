import { Link } from "@tanstack/react-router";
import { LayoutDashboard } from "lucide-react";
import { Button } from "@/components/ui/button";

/**
 * Red HUD pill linking signed-in users back to their dashboard. The parent
 * only renders it when accounts are enabled and the user is signed in.
 */
const DashboardButton = () => (
  <Button
    asChild
    variant="outline"
    size="sm"
    className="pointer-events-auto h-6 touch-manipulation gap-1.5 rounded-full bg-red-600 text-white border-red-700/60 hover:bg-red-700 px-2.5 text-xs font-medium shadow-sm backdrop-blur-md transition-colors hover:text-white motion-reduce:transition-none focus-visible:ring-[3px] focus-visible:ring-red-500/60 focus-visible:ring-offset-2 focus-visible:ring-offset-background has-[>svg]:px-2.5 dark:bg-red-700 dark:border-red-400/60 dark:text-white dark:hover:bg-red-800 dark:hover:text-white dark:focus-visible:ring-red-300/70 max-[1080px]:h-5 max-[1080px]:gap-1 max-[1080px]:px-2 max-[1080px]:has-[>svg]:px-2 max-[1080px]:text-[11px] max-[480px]:px-1.5 max-[480px]:has-[>svg]:px-1.5 max-[481px]:px-1.5 max-[481px]:has-[>svg]:px-1.5"
  >
    <Link to="/dashboard" aria-label="Go to dashboard">
      <LayoutDashboard
        className="size-3.5 max-[1080px]:size-3"
        aria-hidden="true"
      />
      <span className="max-[480px]:hidden max-[481px]:hidden">Dashboard</span>
    </Link>
  </Button>
);

export default DashboardButton;
