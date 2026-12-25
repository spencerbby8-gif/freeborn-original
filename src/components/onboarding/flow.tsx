"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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

  /* A3 — debounced draft autosave. Patches for one step accumulate until the
     debounce expires, so editing two fields quickly cannot discard the first.
     Empty strings and arrays are intentional edits and must survive reload too.
     The server persists autosaves WITHOUT advancing onboarding_step. */
  const pendingRef = useRef(false);
  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autosaveQueue = useRef<{
    step: OnboardingStepName;
    patch: Partial<OnboardingDraft>;
  } | null>(null);
  const autosaveInFlight = useRef<Set<Promise<boolean>>>(new Set());
  const autosaveToken = useRef<string | null>(null);

  const flushAutosave = useCallback((imminentExit = false): Promise<boolean> | null => {
    if (autosaveTimer.current) {
      clearTimeout(autosaveTimer.current);
      autosaveTimer.current = null;
    }
    const queued = autosaveQueue.current;
    if (!queued) return null;
    autosaveQueue.current = null;

    const request = (async () => {
      try {
        /* A page can finish unloading before an asynchronous session lookup
           resumes. Normal saves refresh the token; an imminent page exit uses
           the token cached while the edit was made and the same-origin Auth
           cookie as a fallback, then starts keepalive fetch immediately. */
        let token = autosaveToken.current;
        if (!imminentExit) {
          token = await getAccessToken().catch(() => token);
          autosaveToken.current = token;
        }
        if (!pendingRef.current) setSaveStatus("Saving draft…");
        const response = await fetch("/api/onboarding", {
          method: "POST",
          keepalive: true,
          credentials: "same-origin",
          headers: {
            "Content-Type": "application/json",
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ step: queued.step, patch: queued.patch, autosave: true }),
        });
        if (!response.ok) throw new Error(`Draft save failed (${response.status})`);
        if (!pendingRef.current) setSaveStatus("Draft saved");
        return true;
      } catch {
        /* Continue still sends the complete authoritative step and reports its
           own errors, but an HTTP 400/401/500 must never masquerade as success. */
        if (!pendingRef.current) setSaveStatus("Draft not saved");
        return false;
      }
    })();
    autosaveInFlight.current.add(request);
    void request.then(() => autosaveInFlight.current.delete(request));
    return request;
  }, []);

  const queueAutosave = (step: OnboardingStepName, patch: Partial<OnboardingDraft>) => {
    const previous = autosaveQueue.current;
    autosaveQueue.current = {
      step,
      patch: {
        ...(previous && previous.step === step ? previous.patch : {}),
        ...patch,
      },
    };
    /* Warm the session reference so pagehide can start its request without
       waiting for another asynchronous Auth lookup. */
    void getAccessToken().then((token: string | null) => {
      autosaveToken.current = token;
    }).catch(() => undefined);
    if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    autosaveTimer.current = setTimeout(() => {
      void flushAutosave();
    }, 700);
  };

  /* A debounce timer alone cannot survive reload, tab close, or SPA unmount.
     Flush the merged queue once; an already-started keepalive request is never
     duplicated. The listener is mount-only and all mutable work lives in refs. */
  useEffect(() => {
    const onExit = () => {
      void flushAutosave(true);
    };
    const onVisibility = () => {
      if (document.visibilityState === "hidden") onExit();
    };
    window.addEventListener("pagehide", onExit);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onExit);
      document.removeEventListener("visibilitychange", onVisibility);
      onExit();
    };
  }, [flushAutosave]);

  const goToStep = (index: number) => {
    const target = Math.max(0, Math.min(index, TOTAL_STEPS - 1));
    if (target === stepIndex) return;
    /* Back/Forward is also an exit from this step. Start its queued save now
       rather than letting edits on the next screen replace the timer. */
    void flushAutosave();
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
    if (pendingRef.current) return;
    /* Lock edits and duplicate Continue clicks BEFORE awaiting anything. The
       authoritative patch contains the complete current step, so its queued
       debounce is redundant; only already-started autosaves need draining. */
    pendingRef.current = true;
    setPending(true);
    setSaveStatus("Saving…");
    setFlowError(null);
    if (autosaveTimer.current) {
      clearTimeout(autosaveTimer.current);
      autosaveTimer.current = null;
    }
    autosaveQueue.current = null;
    const outstanding = [...autosaveInFlight.current];
    if (outstanding.length) await Promise.all(outstanding);
    setDraft((prev) => ({ ...prev, ...patch }));
    const token = await getAccessToken();
    autosaveToken.current = token;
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
