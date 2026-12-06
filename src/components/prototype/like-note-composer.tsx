"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { PhotoImage } from "@/components/ui/photo-image";
import { useModalFocus } from "./modal-focus";
import { ScreenError } from "./settings";

/**
 * A.6 Comment-to-Like — the note composer.
 *
 * Blueprint law (part 12 discipline + evidence line 11): the like always
 * carries a note anchored to something the surface ACTUALLY showed — one of
 * their displayed photos, their prompt, or their about text. No outcome
 * promises anywhere in the copy (Hinge's "2x" stat is Hinge's data, never
 * claimed as a Freeborn result).
 *
 * Opening this composer is the only path to send a like/superlike as an
 * initiator; like-backs elsewhere stay one-tap (responding needs no note).
 * The API enforces the same rule independently — this UI cannot bypass it
 * and scripted calls cannot bypass the API.
 */

export const NOTE_MAX = 280;

type Anchor = { kind: "photo"; index: number } | { kind: "prompt" } | { kind: "bio" };

function anchorKey(a: Anchor) {
  return a.kind === "photo" ? `photo-${a.index}` : a.kind;
}

export function LikeNoteComposer({
  name,
  photos,
  promptQuestion,
  promptAnswer,
  bio,
  intent,
  busy,
  error,
  onSend,
  onCancel,
}: {
  name: string;
  photos: string[];
  /** The prompt's question text when the surface knows it (may be null —
      the anchor chip still names the prompt honestly). */
  promptQuestion: string | null;
  promptAnswer: string | null;
  bio: string | null;
  intent: "like" | "superlike";
  busy: boolean;
  error: string | null;
  onSend: (note: string, noteKind: "photo" | "prompt" | "bio", notePhotoIndex: number | null) => void;
  onCancel: () => void;
}) {
  /* Anchors are ONLY the elements the surface displayed — never invented. */
  const anchors = useMemo(() => {
    const list: Anchor[] = [];
    if (promptAnswer && promptAnswer.trim()) list.push({ kind: "prompt" });
    if (bio && bio.trim()) list.push({ kind: "bio" });
    photos.forEach((_, i) => list.push({ kind: "photo", index: i }));
    return list;
  }, [photos, promptAnswer, bio]);

  const [anchor, setAnchor] = useState<Anchor | null>(anchors[0] ?? null);
  const [text, setText] = useState("");
  /* Open straight into the note field — the anchor is already preselected, so
     the keyboard appears immediately on mobile (approved polish2026-12-04).
     rAF lands after useModalFocus's setTimeout(0) first-control focus, so the
     field keeps focus while the tab trap still covers it. */
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    /* Chain through a macrotask + rAF so this focus lands AFTER
       useModalFocus's setTimeout(0) first-control focus (the anchor radios
       precede the field in DOM order); the tab trap then still covers it. */
    let raf = 0;
    const timer = window.setTimeout(() => {
      raf = requestAnimationFrame(() => fieldRef.current?.focus({ preventScroll: true }));
    }, 0);
    return () => { window.clearTimeout(timer); cancelAnimationFrame(raf); };
  }, []);
  /* Fade the clipped edge of the anchor row only when more anchors scroll. */
  const rowRef = useRef<HTMLDivElement>(null);
  const [rowOverflow, setRowOverflow] = useState(false);
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    const measure = () => setRowOverflow(row.scrollWidth > row.clientWidth + 1);
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [anchors.length]);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onCancel();
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onCancel, busy]);

  useModalFocus(true);

  const trimmed = text.trim();
  const canSend = !busy && anchor !== null && trimmed.length >= 1 && trimmed.length <= NOTE_MAX;

  const placeholder =
    anchor === null
      ? "Write a few words."
      : anchor.kind === "photo"
        ? `About their photo — what caught your eye?`
        : anchor.kind === "prompt"
          ? `Reply to what they wrote…`
          : `About ${name} — what stood out?`;

  return (
    <div className="new-sheet-shade">
      <div
        className={`new-sheet${intent === "superlike" ? " spark" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={intent === "superlike" ? "Add words to your spark" : `Send a note to ${name}`}
      >
        <h2 className="display">{intent === "superlike" ? `Add words to your spark` : `Send a note to ${name}`}</h2>
        <p>
          {intent === "superlike"
            ? `A few words are required before your spark can be sent. Pick what stood out and say why.`
            : `A few words are required before your like can be sent. Pick what stood out and say why.`}
        </p>

        {anchors.length > 0 ? (
          <>
            <p className="coral-label">What stood out</p>
            <div className="note-anchor-clip" data-overflow={rowOverflow ? "true" : undefined}>
            <div className="note-anchor-row" role="radiogroup" aria-label="What the note is about" ref={rowRef}>
              {anchors.map((a) => {
                const on = anchor !== null && anchorKey(anchor) === anchorKey(a);
                const label =
                  a.kind === "photo"
                    ? `Their photo ${a.index + 1}`
                    : a.kind === "prompt"
                      ? "Their prompt"
                      : `About ${name}`;
                return (
                  <Button
                    unstyled
                    key={anchorKey(a)}
                    role="radio"
                    aria-checked={on}
                    aria-label={label}
                    title={a.kind === "prompt" ? (promptQuestion ?? promptAnswer ?? undefined) : undefined}
                    className={`note-anchor ${on ? "on" : ""}`}
                    disabled={busy}
                    onClick={() => setAnchor(a)}
                  >
                    {a.kind === "photo" ? (
                      <>
                        <PhotoImage src={photos[a.index]} alt="" className="note-anchor-photo" />
                        {on ? <span className="note-anchor-check" aria-hidden>✓</span> : null}
                      </>
                    ) : (
                      <span className="note-anchor-text">{label}</span>
                    )}
                  </Button>
                );
              })}
            </div>
            </div>
          </>
        ) : null}

        <label className="new-field">
          Your note (required)
          <textarea
            rows={3}
            maxLength={NOTE_MAX}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={placeholder}
            aria-describedby="note-count"
            disabled={busy}
            ref={fieldRef}
          />
        </label>
        <p id="note-count" className={`note-count ${trimmed.length > NOTE_MAX - 40 ? "note-count-warn" : ""}`}>
          {trimmed.length}/{NOTE_MAX}
        </p>

        <ScreenError message={error} />

        <Button
          unstyled
          className="btn-grad wide"
          disabled={!canSend}
          onClick={() => {
            if (!anchor) return;
            onSend(trimmed, anchor.kind, anchor.kind === "photo" ? anchor.index : null);
          }}
        >
          {busy
            ? "Sending…"
            : canSend
              ? intent === "superlike"
                ? "Send spark"
                : "Send like"
              : intent === "superlike"
                ? "Add a few words to send this spark"
                : "Add a note to send this like"}
        </Button>
        <Button unstyled className="btn-ghost wide" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
