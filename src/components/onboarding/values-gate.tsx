"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { CheckIcon } from "@/components/icons";
import { StepShell } from "@/components/onboarding/step-shell";
import {
  PREFERENCE_REGISTRY,
  PUBLIC_FILTER_KEYS,
  ONBOARDING_GATE_SKIP_KEY,
  ONBOARDING_GATE_SKIP_VALUE,
  ONBOARDING_GATE_MIN_MUST_MATCH,
} from "@/lib/vault-schema";
import { getAccessToken } from "@/lib/supabase/browser";

/**
 * The Onboarding Non-Negotiables Gate (DECISIONS.md #5).
 *
 * Every registry-driven value on this screen comes from PREFERENCE_REGISTRY —
 * enums, labels, apiField and multi flags included. Nothing about a key is
 * hardcoded here; adding an enum value or a key to the registry is the whole
 * change.
 *
 * Writes, exactly as ruled:
 *  - "what I am" answers  → POST /api/profile/me (registry apiField validation)
 *  - filter selections +  → POST /api/settings (discovery.filterValues /
 *    non-negotiable flags   discovery.nonNegotiables, merge-validated server-side)
 * The onboarding completion route is deliberately NOT involved (it must never
 * write filter or vault data).
 */

const CONTINUE_HINT =
  "Pick at least 3 things that matter to you. We'll only show you people who match.";

const SKIP_CONFIRM_COPY =
  "You can set these later in Settings, but your matches will be better if you pick now.";

const CATEGORY_LABELS: Record<string, string> = {
  health: "Health & Body",
  family: "Family",
  faith: "Faith & Values",
  lifestyle: "Lifestyle",
};

export type ValuesGateProps = {
  stepIndex: number;
  totalSteps: number;
  /** "step" advances the onboarding flow via onSaved; "standalone" (?gate=1)
      returns the completed member to the app. */
  mode: "step" | "standalone";
  /** Step mode: the flow's saveAndAdvance("values", {}) — it persists the
      resume point and completes onboarding. */
  onSaved?: () => void;
  saveStatus?: string;
  /** Flow mode: in-app back to the previous step (the shell otherwise falls
      back to an /auth link, which exits the flow). */
  onBack?: () => void;
};

export function ValuesGate({ stepIndex, totalSteps, mode, onSaved, saveStatus, onBack }: ValuesGateProps) {
  /* One answer per key: the member picks what they ARE; the filter side stores
     it as a single-element match-any set, so a non-negotiable means "same
     answer". pets is multi in the registry but the gate deliberately records
     one answer here, matching every other key's "pick a value" contract. */
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [mustMatch, setMustMatch] = useState<string[]>([]);
  const [confirmingSkip, setConfirmingSkip] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /* Groups in registry order: first appearance of each category wins, keys
     keep their registry order inside the group. */
  const groups = useMemo(() => {
    const order: string[] = [];
    const byCategory: Record<string, string[]> = {};
    for (const key of PUBLIC_FILTER_KEYS) {
      const category = PREFERENCE_REGISTRY[key].category;
      if (!order.includes(category)) order.push(category);
      (byCategory[category] ??= []).push(key);
    }
    return order.map((category) => ({ category, keys: byCategory[category] }));
  }, []);

  const satisfied = mustMatch.length >= ONBOARDING_GATE_MIN_MUST_MATCH;
  /* Live progress for the gate rule (audit A7/d2): how many categories have an
     answer and how many must-matches are marked, against the stated3/3. */
  const answeredCategories = new Set(
    Object.keys(answers).filter((key) => answers[key]).map((key) => PREFERENCE_REGISTRY[key]?.category),
  ).size;

  const pick = (key: string, value: string) => {
    setError(null);
    setAnswers((prev) => ({ ...prev, [key]: value }));
  };

  const toggleMustMatch = (key: string) => {
    if (!answers[key]) return;
    setError(null);
    setMustMatch((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key],
    );
  };

  const bearerHeaders = async (): Promise<Record<string, string>> => {
    const token = await getAccessToken().catch(() => null);
    return {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };
  };

  const postJson = async (url: string, body: unknown) => {
    const res = await fetch(url, { method: "POST", headers: await bearerHeaders(), body: JSON.stringify(body) });
    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(json?.error ?? "Could not save. Press the button to try again.");
    }
  };

  const finish = () => {
    if (mode === "step" && onSaved) {
      /* The flow owns the resume-point save, completion and its own error UI
         from here; releasing the button lets a failed flow save be retried
         (the profile/settings writes above are idempotent). */
      onSaved();
      setBusy(false);
      return;
    }
    window.location.replace("/app");
  };

  const handleContinue = async () => {
    if (busy || !satisfied) return;
    setBusy(true);
    setError(null);
    try {
      /* 6a — the "what I am" values land on user_profiles through the
         existing registry-validated /api/profile/me path. */
      const profileBody: Record<string, string | string[]> = {};
      for (const [key, value] of Object.entries(answers)) {
        const def = PREFERENCE_REGISTRY[key];
        profileBody[def.apiField as string] = def.multi ? [value] : value;
      }
      await postJson("/api/profile/me", profileBody);
      /* 6b — the same answers become match-any selections and the marked keys
         become non-negotiables through the existing /api/settings path. A
         gated member by definition has zero stored flags, so sending the
         gate's flags replaces an empty set, never a member's panel choices. */
      const filterValues: Record<string, string[]> = {};
      for (const key of Object.keys(answers)) filterValues[key] = [answers[key]];
      await postJson("/api/settings", {
        discovery: { filterValues, nonNegotiables: mustMatch },
      });
      finish();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save. Press the button to try again.");
      setBusy(false);
    }
  };

  const handleSkip = async () => {
    setConfirmingSkip(false);
    setBusy(true);
    setError(null);
    try {
      /* Skipping sets ZERO non-negotiables and zero selections — only the
         reserved flow-state marker, so the deck route knows the member saw
         this gate and chose to browse without filters (ruling 2026-11-29). */
      await postJson("/api/settings", {
        discovery: { filterValues: { [ONBOARDING_GATE_SKIP_KEY]: [ONBOARDING_GATE_SKIP_VALUE] } },
      });
      finish();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save. Press the button to try again.");
      setBusy(false);
    }
  };

  return (
    <StepShell
      stepIndex={stepIndex}
      totalSteps={totalSteps}
      title="What matters most?"
      subtitle="Pick your answer in at least three categories, then mark them “Must match”. We’ll only show you people who match those."
      onContinue={(e) => {
        e?.preventDefault();
        void handleContinue();
      }}
      pending={busy}
      saveStatus={saveStatus}
      error={error}
      allowFinishLater={false}
      hideBack={mode === "standalone"}
      onBack={onBack}
      continueDisabled={!satisfied}
      continueHint={satisfied ? undefined : CONTINUE_HINT}
    >
      <p className="fineprint" role="status" style={{ marginTop: 0 }}>
        {answeredCategories}/{ONBOARDING_GATE_MIN_MUST_MATCH} categories · {mustMatch.length}/{ONBOARDING_GATE_MIN_MUST_MATCH} must-match
      </p>
      {groups.map(({ category, keys }) => (
        <div
          key={category}
          className="my-5 space-y-4 rounded-[22px] border border-[var(--color-gold-500)]/25 bg-[var(--color-gold-500)]/[0.05] p-5"
        >
          <p className="text-[11px] font-black uppercase tracking-[0.22em] text-[var(--color-gold-500)]">
            {CATEGORY_LABELS[category] ?? category}
          </p>
          {keys.map((key) => {
            const def = PREFERENCE_REGISTRY[key];
            const answered = Boolean(answers[key]);
            const isMust = mustMatch.includes(key);
            return (
              <fieldset className="new-fieldset" key={key}>
                <legend>{def.label}</legend>
                <div className="interest-chips">
                  {def.values.map((value) => (
                    <Chip
                      key={value}
                      size="sm"
                      aria-pressed={answers[key] === value}
                      disabled={busy}
                      onClick={() => pick(key, value)}
                    >
                      {def.labels[value] ?? value}
                    </Chip>
                  ))}
                </div>
                <div className="flex items-center justify-end gap-2 pt-1">
                  {!answered ? <span className="fineprint">Answer first</span> : null}
                  <Button
                    variant="quiet"
                    size="sm"
                    role="switch"
                    aria-checked={isMust}
                    aria-label={`${def.label} must match`}
                    disabled={busy || !answered}
                    onClick={() => toggleMustMatch(key)}
                  >
                    {isMust ? <CheckIcon size={12} /> : null} Must match
                  </Button>
                </div>
              </fieldset>
            );
          })}
        </div>
      ))}

      {/* Deliberately de-emphasized and below the fold: the gate is the point. */}
      <div className="mt-10 border-t border-white/[0.06] pt-6">
        {confirmingSkip ? (
          <div
            role="alertdialog"
            aria-label="Skip for now?"
            className="rounded-2xl border border-[rgba(255,255,255,0.14)] bg-[rgba(255,255,255,0.04)] px-4 py-4 text-center"
          >
            <p className="text-[13px] font-semibold leading-5 text-[var(--color-pearl)]">{SKIP_CONFIRM_COPY}</p>
            <div className="mt-3 flex items-center justify-center gap-3">
              <Button variant="quiet" size="sm" disabled={busy} onClick={() => void handleSkip()}>
                Skip anyway
              </Button>
              <Button variant="brand" size="sm" disabled={busy} onClick={() => setConfirmingSkip(false)}>
                Pick now
              </Button>
            </div>
          </div>
        ) : (
          <div className="text-center">
            <Button variant="quiet" size="sm" disabled={busy} onClick={() => setConfirmingSkip(true)}>
              Skip for now
            </Button>
          </div>
        )}
      </div>
    </StepShell>
  );
}

export default ValuesGate;
