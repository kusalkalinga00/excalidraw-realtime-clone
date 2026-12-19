import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import { LockKeyhole } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface PrivateRoomCardProps {
  error: string | null;
  busy: boolean;
  onSubmit: (input: string) => void;
  onClearError?: () => void;
}

/**
 * Full-page gate shown when the room requires a credential (LINK_REQUIRED /
 * INVALID_LINK or a terminal 4403 close). Accepts a pasted share link or the
 * room passphrase.
 */
const PrivateRoomCard = ({
  error,
  busy,
  onSubmit,
  onClearError,
}: PrivateRoomCardProps) => {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const inputId = useId();
  const hintId = useId();
  const errorId = useId();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    if (error) {
      inputRef.current?.focus();
    }
  }, [error]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    onSubmit(value);
  };

  return (
    <main className="flex min-h-dvh items-center justify-center bg-gradient-to-b from-muted/50 via-background to-background p-4 sm:p-6">
      <Card className="w-full max-w-[440px]">
        <CardHeader className="gap-2">
          <div className="flex items-center gap-2">
            <LockKeyhole
              className="size-5 shrink-0 text-muted-foreground"
              aria-hidden="true"
            />
            <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">
              This room is private
            </h1>
          </div>
          <CardDescription className="text-sm leading-relaxed">
            Ask the owner for a link to open it.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-2"
            onSubmit={handleSubmit}
            noValidate
          >
            <Label htmlFor={inputId}>Share link or passphrase</Label>
            <Input
              ref={inputRef}
              id={inputId}
              className="h-11 text-base md:text-sm"
              type="text"
              value={value}
              onChange={(event) => {
                setValue(event.target.value);
                if (error) {
                  onClearError?.();
                }
              }}
              placeholder="Paste a share link or passphrase"
              autoComplete="off"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              disabled={busy}
              aria-invalid={error ? "true" : undefined}
              aria-describedby={`${hintId}${error ? ` ${errorId}` : ""}`}
            />
            <p id={hintId} className="text-xs leading-relaxed text-muted-foreground">
              Paste a link that includes #link=… or enter the room passphrase.
            </p>
            {error ? (
              <p
                id={errorId}
                className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive"
                role="alert"
              >
                {error}
              </p>
            ) : null}
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                type="submit"
                className="h-10 flex-1 sm:flex-none"
                disabled={busy}
              >
                {busy ? "Checking…" : "Open room"}
              </Button>
              <Button asChild variant="outline" className="h-10 flex-1 sm:flex-none">
                <Link to="/">Go home</Link>
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>
    </main>
  );
};

export default PrivateRoomCard;
