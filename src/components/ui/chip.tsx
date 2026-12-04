"use client";

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { CheckIcon } from "@/components/icons";


/**
 * A selectable chip, with its pressed state stated rather than implied by colour.
 *
 * The filter panel, the interest grid and the unmatch-reason picker each built this control;
 * only one of them set `aria-pressed`, so on the others a screen reader reported "button" and the
 * selection state was carried entirely by a background tint. `aria-pressed` is required by the
 * type here for the same reason `aria-label` is on IconButton: the property that was being
 * forgotten is the one that has to be impossible to forget.
 *
 * Not a replacement for a radio group when the choice is exclusive — pass the value in and let
 * the caller decide which chip is true, which is what keeps single-select panels honest.
 */
export type ChipProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  "aria-pressed": boolean;
  size?: "sm" | "md";
  leading?: ReactNode;
};

export const Chip = forwardRef<HTMLButtonElement, ChipProps>(function Chip(
  { size = "md", className, children, type = "button", leading, ...rest },
  ref
) {
  /* The Freeborn selected picker: a pressed chip shows the check, not just a
     colour swap (owner report 2026-12-03: tints alone read as hover noise on
     the gate and filter panels). aria-pressed remains the single source of
     truth — the icon is presentation of that state, never the state itself. */
  const pressed = rest["aria-pressed"] === true;
  return (
    <button
      ref={ref}
      type={type}
      className={["fb-chip", size === "sm" ? "fb-chip--sm" : "", className].filter(Boolean).join(" ")}
      {...rest}
    >
      {leading ?? (pressed ? <CheckIcon size={size === "sm" ? 11 : 13} className="fb-chip-check" /> : null)}
      {children}
    </button>
  );
});

export default Chip;
