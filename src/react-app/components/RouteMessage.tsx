import type { ReactNode } from "react";
import { Card, CardContent, CardDescription, CardHeader } from "@/components/ui/card";

export interface RouteMessageProps {
  title: string;
  description: string;
  role?: "alert";
  children: ReactNode;
}

/** Centered full-page card used by route error/not-found states. */
const RouteMessage = ({ title, description, role, children }: RouteMessageProps) => (
  <main className="flex min-h-dvh items-center justify-center bg-gradient-to-b from-muted/50 via-background to-background p-4 sm:p-6">
    <Card role={role} className="w-full max-w-[440px]">
      <CardHeader className="gap-2">
        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{title}</h1>
        <CardDescription className="text-sm leading-relaxed">
          {description}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-wrap items-center gap-2">{children}</div>
      </CardContent>
    </Card>
  </main>
);

export default RouteMessage;
