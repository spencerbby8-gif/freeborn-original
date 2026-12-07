"use client";

import { useEffect, useRef, useState } from "react";
import { Wordmark } from "@/components/wordmark";
import { VerifyBadge } from "@/components/verify-badge";
import {
  normalizeDraft,
  STEP_ORDER,
  type OnboardingDraft,
  type OnboardingStepName,
} from "@/lib/onboarding-data";
import { createSupabaseBrowserClient, getAccessToken } from "@/lib/supabase/browser";

import { IdentityStep, IntentionsStep, LocationStep, WelcomeStep } from "./steps-a";
import { AboutStep, PhotosStep, VibeStep } from "./steps-b";
import { ValuesGate } from "@/components/onboarding/values-gate";

const TOTAL_STEPS = STEP_ORDER.length;

/** Read the step carried by the URL (?step=<name>), or -1 when absent/invalid. */
const stepFromUrl = (): number => {
  const raw = new URLSearchParams(window.location.search).get("step");
  return raw ? (STEP_ORDER as readonly string[]).indexOf(raw) : -1;
};

type OnboardingFlowProps = {
  initialDraft: OnboardingDraft;
  initialStep: OnboardingStepName;
};

export function OnboardingFlow({ initialDraft, initialStep }: OnboardingFlowProps) {
  const [stepIndex, setStepIndex] = useState(() => {
    // A ?step= URL wins (deep link / reload keeps the position); otherwise the
    // server draft decides where the flow resumes.
    const urlIndex = typeof window === "undefined" ? -1 : stepFromUrl();
    const base = Math.max(0, STEP_ORDER.indexOf(initialStep));
    return Math.min(urlIndex >= 0 ? urlIndex : base, TOTAL_STEPS - 1);
  });
  const [draft, setDraft] = useState<OnboardingDraft>(() => normalizeDraft(initialDraft));
  const [pending, setPending] = useState(false);
  const [saveStatus, setSaveStatus] = useState<string>("Ready");
  const [flowError, setFlowError] = useState<string | null>(null);
  /** Completion celebration — a brief "you're in" moment before the app opens. */
  const [celebrating, setCelebrating] = useState(false);

  const currentStep = STEP_ORDER[stepIndex];

  /* A3 — debounced draft autosave. Every mid-screen change queues a PATCH of
     the current step's fields with `autosave:true`; the server persists them
     WITHOUT advancing onboarding_step, so a reload restores the picks and a
     half-finished screen can never mark itself complete. Best-effort by
     design: failures stay silent and Continue remains the authoritative save
     (it cancels any queued autosave and awaits any in-flight one first, so
     the two can never race the same step). */
  const pendingRef = useRef(false);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autosaveSeq = useRef(0);
  const autosaveInFlight = useRef<Promise<void> | null>(null);

  const queueAutosave = (step: OnboardingStepName, patch: Partial<OnboardingDraft>) => {
    // Never let an autosave overwrite saved draft data with empty values —
    // clearing a field mid-edit must not persist a wipe.
    const usable: Partial<OnboardingDraft> = {};
    for (const [key, value] of Object.entries(patch) as Array<[keyof OnboardingDraft, unknown]>) {
      if (value === undefined || value === "") continue;
      if (Array.isArray(value) && value.length === 0) continue;
      (usable as Record<string, unknown>)[key] = value;
    }
    if (Object.keys(usable).length === 0) return;
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    const seq = ++autosaveSeq.current;
    autosaveTimer.current = setTimeout(() => {
      autosaveTimer.current = null;
      if (seq !== autosaveSeq.current || pendingRef.current) return;
      autosaveInFlight.current = (async () => {
        try {
          const token = await getAccessToken();
          await fetch("/api/onboarding", {
            method: "POST",
            keepalive: true,
            headers: {
              "Content-Type": "application/json",
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            body: JSON.stringify({ step, patch: usable, autosave: true }),
          });
        } catch {
          /* best-effort draft persistence — Continue reports real failures */
        }
      })();
    }, 700);
  };

  const goToStep = (index: number) => {
    const target = Math.max(0, Math.min(index, TOTAL_STEPS - 1));
    if (target === stepIndex) return;
    // Every step transition owns ONE history entry so browser Back/Forward
    // moves between steps instead of leaving the app (audit A2/c2).
    const url = new URL(window.location.href);
    url.searchParams.set("step", STEP_ORDER[target]);
    window.history.pushState({ ...(window.history.state as Record<string, unknown> | null), fbFlow: STEP_ORDER[target] }, "", url);
    setStepIndex(target);
  };

  const handleBack = () => goToStep(stepIndex - 1);

  // Keep the URL in step with the rendered step (fills a missing ?step= once
  // on mount; no-ops afterwards because goToStep already pushes the entry).
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("step") !== STEP_ORDER[stepIndex]) {
      url.searchParams.set("step", STEP_ORDER[stepIndex]);
      window.history.replaceState(window.history.state, "", url);
    }
  }, [stepIndex]);

  // Mount-only popstate listener: browser Back/Forward repositions the flow.
  // Kept off the render deps on purpose so the subscription never churns.
  useEffect(() => {
    const onPop = () => {
      const idx = stepFromUrl();
      if (idx >= 0) setStepIndex(idx);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  /** Every Continue saves the correct step, then advances (or completes). */
  /** POST with one automatic retry — survives transient preview restarts. */
  const postWithRetry = async (url: string, headers: Record<string, string>, body: string) => {
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(url, { method: "POST", headers, body });
        // Retry only on transport-level or upstream errors, not clean API errors.
        if (res.status >= 500 || res.status === 502 || res.status === 503 || res.status === 504) {
          lastError = new Error(`Upstream error (${res.status})`);
          await new Promise((r) => setTimeout(r, 1300));
          continue;
        }
        return res;
      } catch (err) {
        lastError = err;
        await new Promise((r) => setTimeout(r, 1300));
      }
    }
    throw lastError instanceof Error ? lastError : new Error("Network failure");
  };

  const saveAndAdvance = async (step: OnboardingStepName, patch: Partial<OnboardingDraft>) => {
    // A queued or in-flight autosave must never race the authoritative save.
    if (autosaveTimer.current) {
      clearTimeout(autosaveTimer.current);
      autosaveTimer.current = null;
    }
    autosaveSeq.current += 1;
    if (autosaveInFlight.current) {
      await autosaveInFlight.current.catch(() => {});
      autosaveInFlight.current = null;
    }
    pendingRef.current = true;
    setPending(true);
    setSaveStatus("Saving…");
    setFlowError(null);
    setDraft((prev) => ({ ...prev, ...patch }));
    const token = await getAccessToken();
    const headers = {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    };

    try {
      let res = await postWithRetry("/api/onboarding", headers, JSON.stringify({ step, patch }));
      if (res.status === 401) {
        /* A token caught mid-refresh is not a lost member. Refresh silently and
           retry the save ONCE before declaring the session gone: a slow step
           (photo upload on 4G) can outlive the access token, and without this
           the member's last screen never lands in onboarding_step, so their
           return resumes one screen early. */
        await createSupabaseBrowserClient()
          .auth.refreshSession()
          .catch(() => undefined);
        const retryToken = await getAccessToken();
        res = await postWithRetry(
          "/api/onboarding",
          {
            "Content-Type": "application/json",
            ...(retryToken ? { Authorization: `Bearer ${retryToken}` } : {}),
          },
          JSON.stringify({ step, patch }),
        );
      }
      if (res.status === 401) {
        setSaveStatus("Session expired");
        setFlowError("Your session expired mid-onboarding. Sign in again. Your progress is saved up to this screen.");
        setPending(false);
        return;
      }
      if (!res.ok) {
        const json = (await res.json().catch(() => null)) as { error?: string } | null;
        setSaveStatus("Save error");
        setFlowError(json?.error ?? "Could not save that step. Press Continue to try again.");
        setPending(false);
        return;
      }
      setSaveStatus("Saved");

      // Final screen: complete onboarding and enter the app.
      if (stepIndex >= TOTAL_STEPS - 1) {
        setSaveStatus("Finishing…");
        let done = await postWithRetry("/api/onboarding/complete", headers, "");
        if (done.status === 401) {
          /* Same mid-refresh race as the step save: one silent refresh, one
             retry, then — and only then — call the session gone. */
          await createSupabaseBrowserClient()
            .auth.refreshSession()
            .catch(() => undefined);
          const retryToken = await getAccessToken();
          done = await postWithRetry(
            "/api/onboarding/complete",
            {
              "Content-Type": "application/json",
              ...(retryToken ? { Authorization: `Bearer ${retryToken}` } : {}),
            },
            "",
          );
        }
        if (done.status === 401) {
          setSaveStatus("Session expired");
          setFlowError("Your session expired mid-onboarding. Sign in again. Your progress is saved up to this screen.");
          setPending(false);
          return;
        }
        const json = (await done.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
        if (!done.ok || !json?.ok) {
          setSaveStatus("Save error");
          setFlowError(json?.error ?? "Could not finish onboarding. Press the button to try again.");
          setPending(false);
          return;
        }
        /* Milestone moment (2026 onboarding research): celebrate the first
           meaningful action before the app opens — one breath, then in. */
        setCelebrating(true);
        window.setTimeout(() => window.location.assign("/app/settings/welcome"), 1500);
        return;
      }

      goToStep(stepIndex + 1);
    } catch {
      setSaveStatus("Save error");
      setFlowError("The preview server blinked for a moment and the save didn't land. Press Continue once more. Nothing was lost.");
    } finally {
      pendingRef.current = false;
      setPending(false);
    }
  };

  const common = {
    stepIndex,
    totalSteps: TOTAL_STEPS,
    draft,
    onBack: handleBack,
    onSave: (patch: Partial<OnboardingDraft>) => saveAndAdvance(currentStep, patch),
    onDraftPatch: (patch: Partial<OnboardingDraft>) => {
      if (!pendingRef.current) queueAutosave(currentStep, patch);
    },
    pending,
    saveStatus,
  };

  const renderStep = () => {
    switch (currentStep) {
      case "welcome":
        return (
          <WelcomeStep
            stepIndex={stepIndex}
            totalSteps={TOTAL_STEPS}
            onSave={(patch) => saveAndAdvance("welcome", patch)}
            pending={pending}
            saveStatus={saveStatus}
          />
        );
      case "identity":
        return <IdentityStep {...common} />;
      case "location":
        return <LocationStep {...common} />;
      case "relationship_intent":
        return <IntentionsStep {...common} />;
      case "bio":
        return <AboutStep {...common} />;
      case "interests":
        return <VibeStep {...common} />;
      case "photos":
        return <PhotosStep {...common} />;
      case "values":
        return (
          <ValuesGate
            stepIndex={stepIndex}
            totalSteps={TOTAL_STEPS}
            mode="step"
            onBack={handleBack}
            onSaved={() => saveAndAdvance("values", {})}
            saveStatus={saveStatus}
          />
        );
    }
  };

  if (celebrating) {
    return (
      <div className="animate-fade-in flex min-h-[60vh] flex-col items-center justify-center gap-5 text-center">
        <span className="animate-scale-in flex h-20 w-20 items-center justify-center rounded-full border border-[var(--color-teal-500)]/40 bg-[var(--color-teal-500)]/10">
          <VerifyBadge size={40} />
        </span>
        <h1 className="fb-h-display">You&apos;re in.</h1>
        <p className="fb-meta max-w-[36ch]">
          Your profile is ready and the room is waiting. Welcome to Freeborn.
        </p>
        <div className="mt-2">
          <Wordmark size="sm" />
        </div>
      </div>
    );
  }

  return (
    <div className="animate-fade-in">

      {flowError ? (
        <div
          role="alert"
          className="animate-scale-in mb-5 flex items-start gap-3 rounded-2xl border border-[rgba(255,107,122,0.25)] bg-[rgba(255,107,122,0.08)] px-4 py-3.5 text-[13px] font-bold leading-5 text-red-200"
        >
          <span className="mt-0.5 flex h-2 w-2 shrink-0 rounded-full bg-red-400" />
          {flowError}
        </div>
      ) : null}
      {renderStep()}
    </div>
  );
}
