"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { CheckIcon } from "@/components/icons";
import { StepShell } from "@/components/onboarding/step-shell";
import {
  PREFERENCE_REGISTRY,
  PUBLIC_FILTER_KEYS,
  isPublicFilterKey,
  ONBOARDING_GATE_SKIP_KEY,
  ONBOARDING_GATE_SKIP_VALUE,
  ONBOARDING_GATE_MIN_MUST_MATCH,
} from "@/lib/vault-schema";
import { createSupabaseBrowserClient, getAccessToken } from "@/lib/supabase/browser";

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
 *
 * A9 draft autosave: mid-screen selections persist through the SAME ruled
 * settings write — debounced, single-flight and serialized — and come back
 * from GET /api/settings after a reload, Back/Forward remount, navigation
 * away or an interrupted session. Selections are never written to browser
 * storage (search choices may reveal health, religion or orientation — the
 * standing filters.ts ruling), so the authenticated settings row is the only
 * draft store.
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

  /* --- A9 autosave: one serialized writer for every settings write -------- */
  const AUTOSAVE_DEBOUNCE_MS = 400;
  /** True once the member interacted — hydration must never clobber a pick. */
  const touchedRef = useRef(false);
  /** Mirror of the latest rendered state, for writers that outlive a render. */
  const latestRef = useRef({ answers, mustMatch });
  /** Latest state not yet handed to the write chain. */
  const dirtyRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** All writes run strictly in order — a stale autosave can never land
      after (and overwrite) a newer Continue/Skip/hydration-era write. The
      chain itself never rejects (serialization must survive a failure), so
      it can NOT be the failure signal: flush awaits this latest run instead,
      which settles only when that write actually succeeded. */
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const lastRunRef = useRef<Promise<void>>(Promise.resolve());
  const mountedRef = useRef(true);

  useEffect(() => {
    latestRef.current = { answers, mustMatch };
  }, [answers, mustMatch]);

  const buildBody = useCallback((a: Record<string, string>, m: string[]) => {
    const filterValues: Record<string, string[]> = {};
    for (const key of Object.keys(a)) filterValues[key] = [a[key]];
    return { discovery: { filterValues, nonNegotiables: m } };
  }, []);

  /** POST /api/settings with one silent token refresh and one retry on
      transport/upstream errors — the flow's postWithRetry contract.
      Every write is issued with `keepalive` so a request that has already
      started survives pagehide (refresh, navigation away, tab close)
      instead of being cancelled with the page — the exit handler therefore
      never has to re-send an in-flight write, which is what would create
      duplicate writes. Bodies are far below the keepalive byte cap. */
  const sendSettings = useCallback(async (body: unknown): Promise<void> => {
    const attempt = async (): Promise<Response> => {
      const token = await getAccessToken().catch(() => null);
      return fetch("/api/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
        keepalive: true,
      });
    };
    let lastError: unknown = null;
    for (let round = 0; round < 2; round++) {
      let res: Response;
      try {
        res = await attempt();
      } catch (e) {
        lastError = e; // transport failure — one retry
        await new Promise((r) => setTimeout(r, 1300));
        continue;
      }
      if (res.status === 401 && round === 0) {
        await createSupabaseBrowserClient().auth.refreshSession().catch(() => undefined);
        continue; // one silent refresh, one retry
      }
      if (res.status >= 500 || res.status === 502 || res.status === 503 || res.status === 504) {
        lastError = new Error(`Upstream error (${res.status})`);
        await new Promise((r) => setTimeout(r, 1300));
        continue; // one retry on upstream errors
      }
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(json?.error ?? "Could not save. Press the button to try again.");
      }
      return; // success
    }
    throw lastError instanceof Error ? lastError : new Error("Network failure");
  }, []);

  /** Enqueue one write on the serialized chain. The returned promise still
      rejects so callers can surface the failure, while the chain itself
      never breaks — and `lastRunRef` always points at the most recent run
      so flush can await that run's real outcome (pending or failed), not
      the chain's swallowing wrapper. */
  const enqueueWrite = useCallback(
    (body: unknown): Promise<void> => {
      const run = chainRef.current.then(() => sendSettings(body));
      chainRef.current = run.then(
        () => undefined,
        () => undefined,
      );
      lastRunRef.current = run;
      return run;
    },
    [sendSettings],
  );

  /** Send the latest state if anything is unsaved, then await every queued
      write. Throws when the state could not be persisted (re-dirtied so the
      next tick, Continue or Skip retries it). With nothing dirty it awaits
      the latest enqueued run directly: a failed or still-pending autosave
      can never read as success, so Continue never advances on an unconfirmed
      save. */
  const flush = async (): Promise<void> => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (dirtyRef.current) {
      const { answers: a, mustMatch: m } = latestRef.current;
      dirtyRef.current = false;
      try {
        await enqueueWrite(buildBody(a, m));
      } catch (e) {
        dirtyRef.current = true;
        if (mountedRef.current) setError(e instanceof Error ? e.message : "Could not save. Press the button to try again.");
        throw e;
      }
    } else {
      try {
        await lastRunRef.current;
      } catch (e) {
        dirtyRef.current = true;
        if (mountedRef.current) setError(e instanceof Error ? e.message : "Could not save. Press the button to try again.");
        throw e;
      }
    }
    if (mountedRef.current) setError(null);
  };

  const scheduleWrite = () => {
    touchedRef.current = true;
    dirtyRef.current = true;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      void flush().catch(() => {
        /* failure already surfaced through setError inside flush */
      });
    }, AUTOSAVE_DEBOUNCE_MS);
  };

  /* Recover selections from the ruled server draft. Runs before the member
     can interact (touchedRef guard), validates every value against the
     registry, and never restores a flag without its answer. */
  useEffect(() => {
    let alive = true;
    (async () => {
      const token = await getAccessToken().catch(() => null);
      if (!token || !alive) return;
      type SettingsPayload = {
        discovery?: { filterValues?: Record<string, unknown>; nonNegotiables?: unknown };
      };
      let json: SettingsPayload | null = null;
      try {
        const res = await fetch("/api/settings", { headers: { Authorization: `Bearer ${token}` } });
        if (!res.ok || !alive) return;
        json = (await res.json()) as SettingsPayload;
      } catch {
        return; // offline/failed recovery keeps the empty start; Continue still saves
      }
      if (!alive || touchedRef.current || !json?.discovery) return;
      const rawValues = json.discovery.filterValues ?? {};
      const rawFlags: unknown[] = Array.isArray(json.discovery.nonNegotiables)
        ? json.discovery.nonNegotiables
        : [];
      const restoredAnswers: Record<string, string> = {};
      for (const [key, value] of Object.entries(rawValues)) {
        if (!isPublicFilterKey(key)) continue; // never the skip marker or unknown keys
        // The gate records exactly one answer per key: only a single-element
        // stored set round-trips (multi-value panel sets stay server-side).
        if (Array.isArray(value) && value.length === 1 && typeof value[0] === "string") {
          const def = PREFERENCE_REGISTRY[key];
          if ((def.values as readonly string[]).includes(value[0])) restoredAnswers[key] = value[0];
        }
      }
      const restoredMust = rawFlags.filter(
        (key): key is string => typeof key === "string" && Boolean(restoredAnswers[key]),
      );
      if (!alive || touchedRef.current) return;
      if (Object.keys(restoredAnswers).length || restoredMust.length) {
        setAnswers(restoredAnswers);
        setMustMatch(restoredMust);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  /* Flush on page exit (refresh, navigation away, tab close) and when the
     gate unmounts (Back to an earlier step) so a pick made in the debounce
     window is never dropped. A write that already started is safe on its
     own — every settings write is issued with `keepalive` — so the exit
     handler only needs to enqueue state that was still sitting in the
     debounce, which keeps exit from ever producing a duplicate write. */
  useEffect(() => {
    mountedRef.current = true;
    const flushOnExit = () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      if (dirtyRef.current) {
        const { answers: a, mustMatch: m } = latestRef.current;
        dirtyRef.current = false;
        void enqueueWrite(buildBody(a, m)).catch(() => {
          dirtyRef.current = true;
        });
      }
    };
    window.addEventListener("pagehide", flushOnExit);
    return () => {
      window.removeEventListener("pagehide", flushOnExit);
      mountedRef.current = false;
      flushOnExit();
    };
  }, [buildBody, enqueueWrite]);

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
  /* Live progress for the gate rule — the rule itself, per the approved
     requirements (KIMI A.4 spec 3a/3b; harness [39] owner rulings 2026-11-29;
     gate contracts check b passes a two-category set): answer >=3 keys and mark
     >=3 "Must match". A category count was never part of the rule — the old
     "n/3 categories" gauge contradicted a satisfied Continue (1/3 categories ·
     3/3 must-match with the button enabled), so the counter states exactly the
     enforced minimum. Answered-keys progress is implied: a must-match can only
     be marked on an answered key, and every disabled switch shows "Answer first". */

  const pick = (key: string, value: string) => {
    setError(null);
    const nextAnswers = { ...answers, [key]: value };
    setAnswers(nextAnswers);
    latestRef.current = { answers: nextAnswers, mustMatch };
    scheduleWrite();
  };

  const toggleMustMatch = (key: string) => {
    if (!answers[key]) return;
    setError(null);
    const nextMust = mustMatch.includes(key) ? mustMatch.filter((k) => k !== key) : [...mustMatch, key];
    setMustMatch(nextMust);
    latestRef.current = { answers, mustMatch: nextMust };
    scheduleWrite();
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
         become non-negotiables through the existing /api/settings path. The
         serialized autosave chain owns this write: flush whatever the debounce
         still holds so Continue can never race — or duplicate — a queued
         autosave of the same full state. nonNegotiables replaces wholesale
         server-side, so the gate's flags always land exactly as marked. */
      await flush();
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
      if (mode === "step") {
        /* Skipping sets ZERO non-negotiables and zero selections — only the
           reserved flow-state marker, so the deck route knows the member saw
           this gate and chose to browse without filters (ruling 2026-11-29).
           A9: an autosave may already hold this member's picks in the settings
           row, so the zeroing rides in the same ruled request — serialized on
           the write chain, superseding any queued pick. Standalone members
           keep standing panel choices: their skip only adds the marker. */
        if (timerRef.current) {
          clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        dirtyRef.current = false; // the zeroing write supersedes queued picks
        const filterValues: Record<string, string[]> = {
          [ONBOARDING_GATE_SKIP_KEY]: [ONBOARDING_GATE_SKIP_VALUE],
        };
        for (const key of Object.keys(latestRef.current.answers)) filterValues[key] = [];
        await enqueueWrite({ discovery: { filterValues, nonNegotiables: [] } });
      } else {
        await postJson("/api/settings", {
          discovery: { filterValues: { [ONBOARDING_GATE_SKIP_KEY]: [ONBOARDING_GATE_SKIP_VALUE] } },
        });
      }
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
      subtitle="Answer at least three things that matter to you, then mark three of them “Must match”. We’ll only show you people who match those."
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
        {mustMatch.length}/{ONBOARDING_GATE_MIN_MUST_MATCH} must-match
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
