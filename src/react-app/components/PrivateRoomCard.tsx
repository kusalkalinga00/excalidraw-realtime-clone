import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "@tanstack/react-router";
import "./client-feedback.css";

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
    <main className="excal-route-page">
      <div className="excal-route-card excal-private-room">
        <h1 className="excal-route-card__title">This room is private</h1>
        <p className="excal-route-card__description">
          Ask the owner for a link to open it.
        </p>
        <form className="excal-private-room__form" onSubmit={handleSubmit} noValidate>
          <label className="excal-private-room__label" htmlFor={inputId}>
            Share link or passphrase
          </label>
          <input
            ref={inputRef}
            id={inputId}
            className="excal-private-room__input"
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
          <p id={hintId} className="excal-private-room__hint">
            Paste a link that includes #link=… or enter the room passphrase.
          </p>
          {error ? (
            <p id={errorId} className="excal-private-room__error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="excal-route-card__actions">
            <button
              type="submit"
              className="excal-route-card__action excal-route-card__action--primary"
              disabled={busy}
            >
              {busy ? "Checking…" : "Open room"}
            </button>
            <Link to="/" className="excal-route-card__action">
              Go home
            </Link>
          </div>
        </form>
      </div>
    </main>
  );
};

export default PrivateRoomCard;
