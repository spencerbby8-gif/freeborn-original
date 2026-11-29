"use client";
import { FreebornLoader } from "@/components/ui/freeborn-loader";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { UnvaxBadge } from "@/components/unvax-badge";
import { VerifyBadge } from "@/components/verify-badge";
import { AuthedImg } from "@/components/ui/authed-media";
import { PhotoLightbox } from "./photo-lightbox";
import { EndConversationDialog, type EndConversationKind } from "./unmatch-dialog";
import { readJsonSafe } from "@/lib/api-response";
import type { UnmatchReason } from "@/lib/match-lifecycle";
import { getAccessToken } from "@/lib/supabase/browser";
import { prettyText } from "@/lib/pretty-text";
import { genderOptions } from "@/lib/onboarding-data";
import { formatDistance, useDistanceUnits } from "@/lib/device-prefs";
import { showToast } from "@/components/toast-host";

const REPORT_REASONS: Array<{ value: string; label: string }> = [
  { value: "fake_profile", label: "Fake profile" },
  { value: "scam", label: "Scam or asking for money" },
  { value: "harassment", label: "Harassment" },
  { value: "safety", label: "Safety concern" },
  { value: "underage", label: "Underage" },
  { value: "inappropriate_media", label: "Inappropriate photos" },
  { value: "other", label: "Something else" },
];

type FullProfile = {
  id: string;
  name: string;
  age: number | null;
  city: string;
  region: string;
  occupation: string;
  education: string;
  educationLevel: string;
  bio: string;
  language: string;
  religion: string;
  maritalStatus: string;
  hasKids: string;
  wantsKids: string;
  drinking: string;
  smoking: string;
  heightCm: number | null;
  values: string[];
  interests: string[];
  lifestyle: string[];
  relationshipGoals: string[];
  prompts: Array<{ prompt?: string; answer?: string }>;
  photos: string[];
  verified: boolean;
  vaccinationStatus: string;
  replyRate: number | null;
  matchRate: number | null;
  conversationCount: number;
  memberSince: string | null;
  birthMonthYear: string;
  distanceKm: number | null;
  messageRestricted?: string | null;
  gender: string;
  dealBreakers: string[];
  /** "now" | "today" | "week" | "hidden" | null when idle beyond 7 days. */
  presence: string | null;
  /** City they asked for a mixer in, if they asked for one. */
  mixerCity: string | null;
  /** Computed server-side from the viewer's own row; null on your own profile. */
  inCommon?: { values: string[]; interests: string[]; lifestyle: string[] } | null;
  /* Mutual-Filter Vault: present on EVERY response (null when nothing is
     mutually matched — self-read, non-match, or consent-frozen). */
  vault?: { consentVersion: string; entries: Record<string, string> } | null;
  /** Only present when this card was opened as "View as others". */
  visibility?: { visible: boolean; reasons: string[] } | null;
};

/* Instant re-open: full profiles are cached after first fetch. This Map was
   written to and never read from, so the re-open it promised never happened.
   The key carries the viewer's origin because distanceKm in the payload is
   computed from it: a card cached before location consent must not be served
   after it, or the member reads a distance they never agreed to share. */
const profileCache = new Map<string, FullProfile>();

function joinedLabel(iso: string | null) {
  if (!iso) return "";
  const days = Math.floor((Date.now() - new Date(iso).getTime()) / 86400000);
  if (days < 1) return "Joined today";
  if (days < 31) return `Joined ${days} day${days === 1 ? "" : "s"} ago`;
  const months = Math.floor(days / 30.4);
  if (months < 12) return `Joined ${months} month${months === 1 ? "" : "s"} ago`;
  const years = Math.floor(months / 12);
  return `Joined ${years} year${years === 1 ? "" : "s"} ago`;
}

const GOAL_LABELS: Record<string, string> = {
  long_term: "Long-term relationship",
  life_partner: "Life partner",
  meaningful_connection: "Meaningful connection",
  still_exploring: "Still exploring",
};

const VAX_LABELS: Record<string, { label: string; cls: string }> = {
  unvaccinated: { label: "Unvaccinated", cls: "border-[var(--color-gold-500)]/40 bg-[var(--color-gold-500)]/10 text-[var(--color-gold-300)]" },
  vaccinated: { label: "Vaccinated", cls: "border-white/15 bg-white/[0.05] text-[var(--color-sand)]" },
  prefer_not_to_say: { label: "Private on vaccines", cls: "border-white/10 bg-white/[0.03] text-[var(--color-mist)]" },
};

/* One source of truth: the same options onboarding offers, not a second copy
   that can drift from it. */
const GENDER_LABELS: Record<string, string> = Object.fromEntries(
  genderOptions.map((g) => [g.value, g.label])
);

/* The wording has to match the window that produced it, which is the mistake the
   deck makes when it calls a 24-hour window "Online". /api/heartbeat is throttled
   to one real write per member per 2 minutes, so a 15-minute "now" is honest.
   "hidden" is its own value rather than a null, because a member who chose to
   hide their presence should read as having chosen, not as having been away. */
const PRESENCE_LABELS: Record<string, { short: string; long: string }> = {
  now: { short: "Now", long: "Active within the last 15 minutes" },
  today: { short: "Today", long: "Active within the last 24 hours" },
  week: { short: "This week", long: "Active within the last 7 days" },
  hidden: { short: "Private", long: "They hide their active status" },
};

function Chips({ items }: { items: string[] }) {
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((item) => (
        <span key={item} className="rounded-full border border-white/[0.08] bg-white/[0.03] px-3.5 py-1.5 text-[12px] font-semibold text-[var(--color-sand)]">
          {item}
        </span>
      ))}
    </div>
  );
}

/* One line of shared ground: a label, then the actual words you both said. Words
   rather than a count, because "3 in common" is a score and this is not one. */
function SharedRow({ label, items }: { label: string; items: string[] }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1.5">
      <p className="shrink-0 text-[10px] font-black uppercase tracking-[0.16em] text-[var(--color-ash)]">
        {label}
      </p>
      {items.map((item) => (
        <span
          key={item}
          className="rounded-full border border-[var(--color-gold-500)]/30 bg-[var(--color-gold-500)]/[0.08] px-3 py-1 text-[12px] font-bold text-[var(--color-gold-300)]"
        >
          {item}
        </span>
      ))}
    </div>
  );
}

function Block({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="text-[11px] font-black uppercase tracking-[0.22em] text-[var(--color-gold-500)]">{title}</p>
      <div className="mt-3">{children}</div>
    </div>
  );
}

export function ProfileView({
  profileId,
  onClose,
  asOthers = false,
}: {
  profileId: string;
  onClose: () => void;
  /** Ask the route whether the room can actually see this card, rather than
      only rendering it back to its owner. */
  asOthers?: boolean;
}) {
  const [profile, setProfile] = useState<FullProfile | null>(null);
  /* Why the card is empty. These are different situations for the member and
     only one of them has anything they can do about it, so they are told apart
     instead of collapsing into a single "couldn't load". */
  const [failed, setFailed] = useState<null | "auth" | "hidden" | "error">(null);
  /** Bumped by Try again; it is an effect dependency so a retry really refetches. */
  const [attempt, setAttempt] = useState(0);
  const [photoIdx, setPhotoIdx] = useState(0);
  const dragRef = useRef<{ startX: number; moved: boolean } | null>(null);

  useEffect(() => {
    setPhotoIdx(0);
    // Real distance: pass the viewer's (already-consented, cached) location.
    let qs = "";
    try {
      const raw = window.sessionStorage.getItem("freeborn.origin");
      if (raw) {
        const { lat, lng } = JSON.parse(raw) as { lat: number; lng: number };
        if (Number.isFinite(lat) && Number.isFinite(lng)) qs = `?lat=${lat}&lng=${lng}`;
      }
    } catch {
      /* no location → no distance */
    }
    if (asOthers) qs += `${qs ? "&" : "?"}as=others`;

    const cached = profileCache.get(profileId + qs);
    if (cached) {
      setProfile(cached);
      setFailed(null);
      return;
    }

    setProfile(null);
    setFailed(null);
    let cancelled = false;
    (async () => {
      try {
        /* The fix. /api/profile/[id] requires a signed-in member and answers 401
           without one (route.ts:54-57). Sessions live in localStorage, so no
           sb-* cookie reaches the server and the SSR fallback in api-auth.ts:31
           finds nothing: a Bearer token is the only credential this route will
           ever see. The deck sent one, which is why cards loaded and then every
           card you tapped said it could not. */
        const token = await getAccessToken().catch(() => null);
        const res = await fetch(`/api/profile/${profileId}${qs}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (cancelled) return;
        if (res.ok) {
          const json = await res.json();
          profileCache.set(profileId + qs, json.profile);
          setProfile(json.profile);
          return;
        }
        /* 401 = no session the route can read. 404 = the route refusing, which it
           answers for every refusal rather than 403 so that it stays useless as
           an oracle for whether an id exists (route.ts:59-61). Anything else is
           a fault on our side. */
        setFailed(res.status === 401 ? "auth" : res.status === 404 ? "hidden" : "error");
      } catch {
        /* Without this catch a rejected fetch left failed unset and profile null,
           which renders the spinner forever: an endless load with no way out. */
        if (!cancelled) setFailed("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [profileId, attempt, asOthers]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [onClose]);

  const photos = profile?.photos ?? [];
  const clampIdx = (i: number) => Math.max(0, Math.min(photos.length - 1, i));
  const vax = profile ? VAX_LABELS[profile.vaccinationStatus] ?? VAX_LABELS.prefer_not_to_say : null;
  const presence = profile?.presence ? PRESENCE_LABELS[profile.presence] ?? null : null;
  const units = useDistanceUnits();
  const sharedCount = profile?.inCommon
    ? profile.inCommon.values.length +
      profile.inCommon.interests.length +
      profile.inCommon.lifestyle.length
    : 0;
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  /* --- Member actions menu (3 dots) ------------------------------------------- */
  const [menuOpen, setMenuOpen] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);
  /** undefined = not loaded yet · null = no match · string = match id */
  const [theirMatchId, setTheirMatchId] = useState<string | null | undefined>(undefined);

  const ensureMatchId = async () => {
    if (theirMatchId !== undefined || !profile) return;
    try {
      const token = await getAccessToken().catch(() => null);
      const res = await fetch("/api/chat/matches", {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (res.ok) {
        const json = await res.json();
        const found = (json.matches ?? []).find((m: { with: { id: string } }) => m.with.id === profile.id);
        setTheirMatchId(found ? found.id : null);
        return;
      }
    } catch {
      /* fall through */
    }
    setTheirMatchId(null);
  };

  const openMenu = () => {
    setMenuOpen(true);
    void ensureMatchId();
  };

  /* Runs ONLY from the confirm sheet's danger button, which is what supplies `destructive`.
     The API refuses the call without it (409 needsConfirmation), so an auto-confirmed client
     would be the same as no confirmation at all — that is exactly what this component used to
     do, and `runDeleteConversation` used to omit the flag entirely and therefore always fail. */
  const runUnmatch = async (reason: UnmatchReason | null) => {
    if (!profile || actionBusy) return;
    setActionBusy("unmatch");
    try {
      const token = await getAccessToken().catch(() => null);
      const res = await fetch("/api/chat/unmatch", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ with: profile.id, ...(reason ? { reason } : {}), destructive: true }),
      });
      const json = await readJsonSafe<{ error?: string; alreadyEnded?: boolean }>(res);
      if (res.ok) {
        setEndKind(null);
        showToast({ tone: "success", title: "Conversation ended", body: `${profile.name} is no longer in your matches, and this thread is gone from your view.` });
        setMenuOpen(false);
        onClose();
      } else if (json?.alreadyEnded) {
        setEndKind(null);
        showToast({ tone: "info", title: "Already ended", body: `${profile.name} ended this conversation first. It stays readable for you.` });
        setMenuOpen(false);
      } else {
        showToast({ tone: "error", title: "Couldn't unmatch", body: json?.error ?? "Try again in a moment." });
      }
    } catch {
      showToast({ tone: "error", title: "Couldn't unmatch", body: "Check your connection and try again." });
    } finally {
      setActionBusy(null);
    }
  };

  const runDeleteConversation = async () => {
    if (!profile || actionBusy || !theirMatchId) return;
    setActionBusy("delete");
    try {
      const token = await getAccessToken().catch(() => null);
      const res = await fetch(`/api/chat/messages?match=${encodeURIComponent(theirMatchId)}`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        // Required by the route: wiping a shared thread is irreversible, so it answers
        // 409 needsConfirmation until a client says it showed the member what that means.
        body: JSON.stringify({ destructive: true }),
      });
      const delJson = await readJsonSafe<{ error?: string; deleted?: number }>(res);
      if (res.ok) {
        setEndKind(null);
        showToast({ tone: "success", title: "Conversation deleted", body: "Every message in this chat was removed." });
        setMenuOpen(false);
      } else {
        showToast({ tone: "error", title: "Couldn't delete the conversation", body: "Try again in a moment." });
      }
    } catch {
      showToast({ tone: "error", title: "Couldn't delete the conversation", body: "Check your connection and try again." });
    } finally {
      setActionBusy(null);
    }
  };

  const runBlock = async () => {
    if (!profile || actionBusy) return;
    setActionBusy("block");
    try {
      const token = await getAccessToken().catch(() => null);
      const res = await fetch("/api/blocks", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ profileId: profile.id }),
      });
      if (res.ok) {
        showToast({ tone: "success", title: "Member blocked", body: `${profile.name} can no longer contact you. Manage blocked members in Settings → Privacy & Safety.` });
        setMenuOpen(false);
        onClose();
      } else {
        showToast({ tone: "error", title: "Couldn't block this member", body: "Try again in a moment." });
      }
    } catch {
      showToast({ tone: "error", title: "Couldn't block this member", body: "Check your connection and try again." });
    } finally {
      setActionBusy(null);
    }
  };

  /* --- Report this member ---------------------------------------------------- */
  /* The end-of-conversation sheet: `null` = closed. Nothing destructive runs from the menu
     itself any more — the menu only opens this. */
  const [endKind, setEndKind] = useState<EndConversationKind | null>(null);
  const [reportOpen, setReportOpen] = useState(false);
  const [reportReason, setReportReason] = useState("");
  const [reportBusy, setReportBusy] = useState(false);

  const submitReport = async () => {
    if (!reportReason || reportBusy || !profile) return;
    setReportBusy(true);
    try {
      const token = await getAccessToken().catch(() => null);
      const res = await fetch("/api/reports", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ profileId: profile.id, reason: reportReason }),
      });
      if (res.ok) {
        showToast({
          tone: "success",
          title: "Report received",
          body: "Thank you. Freeborn's moderation reviews every report.",
        });
        setReportOpen(false);
        setReportReason("");
      } else {
        const json = await res.json().catch(() => ({}));
        showToast({ tone: "error", title: "Couldn't file the report", body: json.error ?? "Try again shortly." });
      }
    } catch {
      showToast({ tone: "error", title: "Couldn't file the report", body: "Check your connection and try again." });
    } finally {
      setReportBusy(false);
    }
  };

  const [choiceBusy, setChoiceBusy] = useState(false);
  const submitProfileChoice = async (choice: "pass" | "superlike") => {
    if (!profile || choiceBusy) return;
    setChoiceBusy(true);
    try {
      const token = await getAccessToken().catch(() => null);
      if (!token) { window.location.href = "/auth?mode=sign-in"; return; }
      const res = await fetch("/api/likes", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ profileId: profile.id, choice }),
      });
      if (!res.ok) throw new Error("choice failed");
      if (choice === "superlike") showToast({ tone: "success", title: "Super like sent", body: `${profile.name} will see that you stood out.` });
      onClose();
    } catch {
      showToast({ tone: "error", title: "Couldn't save your choice", body: "Check your connection and try again." });
    } finally { setChoiceBusy(false); }
  };

  const [msgBusy, setMsgBusy] = useState(false);
  /* Is a request already flying between us? The button must say so instead of
     offering to send a second one. */
  const [msgRequest, setMsgRequest] = useState<"none" | "outgoing" | "incoming">("none");
  useEffect(() => {
    if (!profile) return;
    let cancelled = false;
    void (async () => {
      const t = await getAccessToken().catch(() => null);
      if (!t || cancelled) return;
      const res = await fetch("/api/chat/requests", {
        headers: { Authorization: `Bearer ${t}` },
        cache: "no-store",
      }).catch(() => null);
      if (!res?.ok || cancelled) return;
      const json = (await res.json().catch(() => null)) as {
        incoming?: Array<{ from: { id: string } }>;
        outgoing?: Array<{ to: { id: string } }>;
      } | null;
      if (!json || cancelled) return;
      if (json.outgoing?.some((r) => r.to.id === profile.id)) setMsgRequest("outgoing");
      else if (json.incoming?.some((r) => r.from.id === profile.id)) setMsgRequest("incoming");
      else setMsgRequest("none");
    })();
    return () => {
      cancelled = true;
    };
  }, [profile]);

  /* Owner addendum 2026-11-15: this button used to call /api/chat/start, which
     demands a mutual like and answered 409 without one - and the 409 was
     swallowed here, so a member tapped "Message <name>" and NOTHING happened.
     The tap now creates a message request the other member answers in
     Messages; if a live conversation already exists it opens it, and if THEY
     already asked, it says so instead of queueing paper. */
  const handleMessage = async () => {
    if (!profile || msgBusy) return;
    setMsgBusy(true);
    try {
      const token = await getAccessToken().catch(() => null);
      if (!token) {
        window.location.href = "/auth?mode=sign-in";
        return;
      }
      const res = await fetch("/api/chat/requests", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ to: profile.id }),
      });
      const json = (await res.json().catch(() => null)) as
        | { matchId?: string; requestId?: string; incomingId?: string; error?: string }
        | null;
      if (res.ok && json?.matchId) {
        window.location.assign(`/app/chat?match=${json.matchId}`);
        return;
      }
      if (res.ok && json?.requestId) {
        setMsgRequest("outgoing");
        showToast({
          tone: "success",
          title: "Message request sent",
          body: `${profile.name} can accept it in Messages.`,
        });
        return;
      }
      if (res.ok && json?.incomingId) {
        setMsgRequest("incoming");
        showToast({
          tone: "info",
          title: `${profile.name} already asked`,
          body: "Their request is waiting in your Messages.",
        });
        return;
      }
      showToast({
        tone: "error",
        title: "Couldn't send the request",
        body: json?.error ?? "Check your connection and try again.",
      });
    } finally {
      setMsgBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[80] overflow-y-auto bg-[#070a14]">
      <div className="relative mx-auto max-w-[560px] px-3 pb-24 pt-3 sm:px-6">
        <div className="absolute inset-x-5 top-5 z-30 flex items-center justify-between">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close profile"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-[var(--color-pearl)] transition hover:bg-white/[0.1]"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
              <path d="M19 12H5m7 7-7-7 7-7" />
            </svg>
          </button>
          <span className="sr-only">Full profile</span>
          <div className="relative">
            <button
              type="button"
              onClick={() => (menuOpen ? setMenuOpen(false) : openMenu())}
              aria-label="Profile actions"
              title="Report, unmatch, block…"
              className="flex h-10 w-10 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-[var(--color-mist)] transition hover:bg-white/[0.1] hover:text-[var(--color-pearl)]"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
                <circle cx="12" cy="5" r="2" />
                <circle cx="12" cy="12" r="2" />
                <circle cx="12" cy="19" r="2" />
              </svg>
            </button>

            {menuOpen ? (
              <>
                <div className="fixed inset-0 z-[155]" onClick={() => setMenuOpen(false)} />
                <div className="animate-scale-in absolute right-0 top-12 z-[160] w-[240px] overflow-hidden rounded-2xl border border-white/[0.09] bg-[#10141f] shadow-[0_30px_80px_-16px_rgba(0,0,0,0.9)]">
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      setReportOpen(true);
                    }}
                    className="flex w-full items-center gap-3 px-4 py-3 text-left text-[13px] font-bold text-[var(--color-pearl)] transition hover:bg-white/[0.05]"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="M5 21V4a1 1 0 011-1h11l-2.5 4L17 11H6" />
                    </svg>
                    Report {profile?.name ?? "member"}
                  </button>
                  {theirMatchId ? (
                    <>
                      <button
                        type="button"
                        disabled={actionBusy !== null}
                        onClick={() => { setMenuOpen(false); setEndKind("delete"); }}
                        className="flex w-full items-center gap-3 border-t border-white/[0.06] px-4 py-3 text-left text-[13px] font-bold text-[var(--color-pearl)] transition hover:bg-white/[0.05] disabled:opacity-50"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <path d="M4 7h16M10 11v6M14 11v6M6 7l1 13a2 2 0 002 1.8h6A2 2 0 0017 20l1-13M9 7V5a1.5 1.5 0 011.5-1.5h3A1.5 1.5 0 0115 5v2" />
                        </svg>
                        {actionBusy === "delete" ? "Deleting…" : "Delete conversation"}
                      </button>
                      <button
                        type="button"
                        disabled={actionBusy !== null}
                        onClick={() => { setMenuOpen(false); setEndKind("unmatch"); }}
                        className="flex w-full items-center gap-3 border-t border-white/[0.06] px-4 py-3 text-left text-[13px] font-bold text-[var(--color-pearl)] transition hover:bg-white/[0.05] disabled:opacity-50"
                      >
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <path d="M18.6 6.6a5 5 0 010 7.1L12 20.3l-6.6-6.6a5 5 0 117.1-7.1l-.7.7" />
                          <path d="M4 4l16 16" />
                        </svg>
                        {"Unmatch"}
                      </button>
                    </>
                  ) : null}
                  <button
                    type="button"
                    disabled={actionBusy !== null}
                    onClick={() => void runBlock()}
                    className="flex w-full items-center gap-3 border-t border-white/[0.06] px-4 py-3 text-left text-[13px] font-bold text-red-300 transition hover:bg-red-500/10 disabled:opacity-50"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden>
                      <circle cx="12" cy="12" r="9" />
                      <path d="M5.7 5.7l12.6 12.6" />
                    </svg>
                    {actionBusy === "block" ? "Blocking…" : "Block"}
                  </button>
                </div>
              </>
            ) : null}
          </div>
        </div>

        {!profile && !failed ? (
          <div className="flex justify-center py-28">
            <FreebornLoader/>
          </div>
        ) : failed || !profile ? (
          <div className="py-24 text-center">
            <p className="font-display text-[22px] font-semibold text-[var(--color-pearl)]">
              {failed === "auth"
                ? "Your session needs a refresh."
                : failed === "hidden"
                  ? "This profile isn&rsquo;t available to you."
                  : "Couldn&rsquo;t load this profile."}
            </p>
            <p className="mx-auto mt-3 max-w-[34ch] text-sm leading-6 text-[var(--color-mist)]">
              {failed === "auth"
                ? "Profiles are only shown to signed-in members. Sign in again and this card will open."
                : failed === "hidden"
                  ? "They may have paused discovery, gone incognito, hidden their profile, or blocked you. Freeborn does not say which, because naming the reason would confirm who is here."
                  : "The request did not complete. Either your connection dropped it or our server did."}
            </p>
            <div className="mt-7 flex flex-col items-center gap-4">
              {failed === "auth" ? (
                <Link
                  href="/auth?mode=sign-in"
                  className="btn-ember rounded-full px-7 py-3 text-sm font-bold"
                >
                  Sign in again
                </Link>
              ) : (
                <button
                  type="button"
                  onClick={() => setAttempt((n) => n + 1)}
                  className="btn-ghost rounded-full px-7 py-3 text-sm font-bold"
                >
                  Try again
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="text-[13px] font-bold text-[var(--color-mist)] underline-offset-4 transition hover:text-[var(--color-pearl)] hover:underline"
              >
                Close
              </button>
            </div>
          </div>
        ) : (
          <div className="animate-scale-in space-y-5 pt-12">
            {profile.visibility ? (
              <div
                className={`rounded-[20px] border p-5 ${
                  profile.visibility.visible
                    ? "border-[var(--color-teal-300)]/30 bg-[var(--color-teal-300)]/[0.06]"
                    : "border-white/[0.08] bg-white/[0.02]"
                }`}
              >
                <p className="font-display text-[17px] font-semibold text-[var(--color-pearl)]">
                  {profile.visibility.visible ? "Visible to the room." : "Not visible to the room."}
                </p>
                <p className="mt-2 text-[13px] leading-6 text-[var(--color-mist)]">
                  {profile.visibility.visible
                    ? "A member who isn&rsquo;t a match of yours, with no filters set, can open this card and read all of it. This is not a complete impersonation: blocks and another member&rsquo;s own filters aren&rsquo;t simulated."
                    : "You can always read your own profile, so this card is not what a stranger sees. Right now:"}
                </p>
                {profile.visibility.visible || profile.visibility.reasons.length === 0 ? null : (
                  <ul className="mt-3 space-y-1.5">
                    {profile.visibility.reasons.map((r) => (
                      <li
                        key={r}
                        className="flex gap-2 text-[13px] leading-5 text-[var(--color-pearl)]"
                      >
                        <span
                          aria-hidden
                          className="mt-[7px] h-1 w-1 shrink-0 rounded-full bg-[var(--color-gold-500)]"
                        />
                        {r}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ) : null}
            {/* Photos */}
            {photos.length > 0 ? (
              <div
                className="relative -mx-3 overflow-hidden rounded-[30px] border border-white/[0.08] outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-gold-500)] sm:mx-0"
                style={{ touchAction: "pan-y" }}
                tabIndex={0}
                aria-label="Profile photos. Swipe or use the left and right arrow keys to browse."
                onKeyDown={(e) => {
                  if (e.key === "ArrowRight") setPhotoIdx((i) => clampIdx(i + 1));
                  if (e.key === "ArrowLeft") setPhotoIdx((i) => clampIdx(i - 1));
                }}
                onPointerDown={(e) => {
                  dragRef.current = { startX: e.clientX, moved: false };
                }}
                onPointerMove={(e) => {
                  if (dragRef.current && Math.abs(e.clientX - dragRef.current.startX) > 8) dragRef.current.moved = true;
                }}
                onPointerUp={(e) => {
                  const d = dragRef.current;
                  dragRef.current = null;
                  if (!d) return;
                  const dx = e.clientX - d.startX;
                  if (d.moved && Math.abs(dx) > 50) {
                    setPhotoIdx((i) => clampIdx(dx < 0 ? i + 1 : i - 1));
                  } else if (!d.moved) {
                    setLightboxIdx(photoIdx);
                  }
                }}
              >
                <div
                  className="flex"
                  style={{
                    transform: `translateX(${-photoIdx * 100}%)`,
                    transition: "transform 0.4s cubic-bezier(0.22,1,0.36,1)",
                  }}
                >
                  {photos.map((src, i) => (
                    <AuthedImg
                      key={i}
                      src={src}
                      alt={`${profile.name}, photo ${i + 1}`}
                      draggable={false}
                      className="aspect-[1/1.1] w-full shrink-0 select-none object-cover"
                    />
                  ))}
                </div>
                {photos.length > 1 ? (
                  <>
                    <div className="absolute inset-x-0 top-3 flex justify-center gap-1.5">
                      {photos.map((_, i) => (
                        <span key={i} className={`h-[4px] rounded-full transition-all duration-300 ${i === photoIdx ? "w-6 bg-white" : "w-3 bg-white/40"}`} />
                      ))}
                    </div>
                  </>
                ) : null}

                {/* Top-right badges: verification + unvaccinated stance */}
                <div className="absolute right-3 top-3 z-10 flex flex-col items-end gap-2">
                  {profile.verified ? (
                    <span className="rounded-full bg-night/55 p-1.5 backdrop-blur-sm">
                      <VerifyBadge size={20} />
                    </span>
                  ) : null}
                  {profile.vaccinationStatus === "unvaccinated" ? <UnvaxBadge size={20} /> : null}
                </div>

                {/* Tap-to-enlarge hint */}
                <span className="absolute bottom-16 right-3 z-10 rounded-full bg-black/50 px-2.5 py-1 text-[10px] font-bold text-white/70 backdrop-blur-sm">
                  Tap to enlarge
                </span>

                <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#070a14] via-transparent to-transparent" />
                <div className="pointer-events-none absolute inset-x-5 bottom-4">
                  <div className="flex items-center gap-2.5">
                    <h1 className="font-display text-[36px] font-medium leading-none text-[var(--color-pearl)]">
                      {profile.name}{profile.age ? `, ${profile.age}` : ""}
                    </h1>
                    {/* Badge lives ONLY at the top-right of the photo (see above) */}
                  </div>
                  <p className="mt-2 text-[14px] tracking-wide text-[var(--color-sand)]">
                    {profile.gender
                      ? `${GENDER_LABELS[profile.gender] ?? prettyText(profile.gender)} · `
                      : ""}
                    {profile.occupation ? `${profile.occupation} · ` : ""}
                    {profile.city}
                    {profile.region ? `, ${profile.region}` : ""}
                  </p>
                  {presence ? (
                    <p className="mt-2 inline-flex items-center gap-2 text-[12px] text-white/80">
                      <span className="h-2 w-2 rounded-full bg-emerald-400" /> Active {presence.short.toLowerCase()}
                    </p>
                  ) : null}
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    {profile.memberSince ? (
                      <p className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/40 px-2.5 py-1 text-[10.5px] font-bold uppercase tracking-wider text-white/70 backdrop-blur-sm">
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                          <circle cx="12" cy="12" r="9" />
                          <path d="M12 7v5l3 2" />
                        </svg>
                        {joinedLabel(profile.memberSince)}
                      </p>
                    ) : null}
                    {profile.distanceKm != null ? (
                      <p className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-black/40 px-2.5 py-1 text-[10.5px] font-bold uppercase tracking-wider text-white/70 backdrop-blur-sm">
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <path d="M12 21s-7-5.6-7-11a7 7 0 0114 0c0 5.4-7 11-7 11z" />
                          <circle cx="12" cy="10" r="2.5" />
                        </svg>
                        {formatDistance(profile.distanceKm, units)} away
                      </p>
                    ) : null}
                  </div>
                </div>
              </div>
            ) : null}

            <div className="rounded-[24px] border border-white/[0.10] bg-[linear-gradient(130deg,rgba(217,167,82,.10),rgba(255,255,255,.025)_55%,rgba(138,110,242,.08))] p-5">
              <p className="text-[12px] font-semibold text-[#e6b9a4]">Looking for</p>
              <p className="mt-2 font-display text-[23px] leading-tight text-[var(--color-pearl)]">
                {profile.relationshipGoals[0] ? (GOAL_LABELS[profile.relationshipGoals[0]] ?? prettyText(profile.relationshipGoals[0])) : "A meaningful connection"}
              </p>
              <p className="mt-2 text-[12.5px] leading-6 text-[var(--color-mist)]">The kind of connection they hope to build.</p>
            </div>

            {profile.inCommon && sharedCount > 0 ? (
              <div className="rounded-[24px] border border-white/[0.10] bg-[linear-gradient(130deg,rgba(217,167,82,.10),rgba(255,255,255,.025)_55%,rgba(138,110,242,.08))] p-5">
                <p className="text-[12px] font-semibold text-[#e6b9a4]">Ground you already share</p>
                <p className="mt-2 text-[12.5px] leading-6 text-[var(--color-mist)]">
                  Not a compatibility score. These are things you both said, so there is somewhere honest to start.
                </p>
                <div className="mt-4 space-y-3">
                  {profile.inCommon.values.length ? (
                    <SharedRow label="Values" items={profile.inCommon.values} />
                  ) : null}
                  {profile.inCommon.lifestyle.length ? (
                    <SharedRow label="How they live" items={profile.inCommon.lifestyle} />
                  ) : null}
                  {profile.inCommon.interests.length ? (
                    <SharedRow label="Interests" items={profile.inCommon.interests} />
                  ) : null}
                </div>
              </div>
            ) : null}

            {profile.vault && Object.keys(profile.vault.entries).length > 0 ? (
              <div className="rounded-[22px] border border-[var(--color-gold-500)]/25 bg-[var(--color-gold-500)]/[0.05] p-5">
                <p className="text-[11px] font-black uppercase tracking-[0.22em] text-[var(--color-gold-500)]">
                  Private preferences you share
                </p>
                <p className="mt-2 text-[12.5px] leading-6 text-[var(--color-mist)]">
                  Visible because you each chose the same answer privately. Nothing here is public.
                </p>
                <div className="mt-4 space-y-3">
                  {Object.entries(profile.vault.entries).map(([key, value]) => (
                    <SharedRow
                      key={key}
                      label={key === "vaccination_stance" ? "Vaccination" : key}
                      items={[VAX_LABELS[value]?.label ?? value]}
                    />
                  ))}
                </div>
              </div>
            ) : null}

            {/* Trust row */}
            <div className="grid grid-cols-3 gap-2.5">
              <div className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-3.5 text-center">
                <p className="font-display text-[22px] font-semibold text-[var(--color-pearl)]">
                  {profile.replyRate === null ? "New" : `${profile.replyRate}%`}
                </p>
                <p className="mt-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--color-mist)]">Reply rate</p>
              </div>
              <div className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-3.5 text-center">
                <p className="font-display text-[22px] font-semibold text-[var(--color-pearl)]">
                  {profile.matchRate === null ? "New" : `${profile.matchRate}%`}
                </p>
                <p className="mt-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--color-mist)]">Match rate</p>
              </div>
              <div className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-3.5 text-center">
                <p
                  className="font-display text-[22px] font-semibold text-[var(--color-pearl)]"
                  title={presence ? presence.long : "Last active more than 7 days ago"}
                >
                  {presence ? presence.short : "7+ days"}
                </p>
                <p className="mt-0.5 text-[10px] font-bold uppercase tracking-[0.14em] text-[var(--color-mist)]">Last active</p>
              </div>
            </div>

            {/* B9: the "Identity checked." paragraph was removed. It told other
                members that a pose-mimic selfie had been compared by two
                independent engines - implementation detail, not reassurance, and
                it invited distrust on someone else's profile. Verification is
                signalled by the badge at the top-right of the photo (see above);
                how the check works is explained where the member runs it
                (verify-modal) and on the safety page. Do not re-add engine copy
                to other-viewed profiles. */}

            {/* Stances */}
            <div className="flex flex-wrap gap-2">
              {vax ? (
                <span className={`rounded-full border px-3.5 py-1.5 text-[12px] font-bold ${vax.cls}`}>{vax.label}</span>
              ) : null}
              {profile.relationshipGoals.map((g) => (
                <span key={g} className="rounded-full border border-[var(--color-ember-500)]/30 bg-[var(--color-ember-500)]/[0.07] px-3.5 py-1.5 text-[12px] font-bold text-[#ffb4a6]">
                  {GOAL_LABELS[g] ?? prettyText(g)}
                </span>
              ))}
            </div>

            {profile.bio ? (
              <Block title="About me">
                <p className="text-[15px] leading-[1.85] text-[var(--color-ivory)]">{profile.bio}</p>
              </Block>
            ) : null}

            {profile.prompts.filter((p) => p.answer).map((p, i) => (
              <Block key={i} title={p.prompt ?? "A prompt"}>
                <p className="rounded-2xl border border-white/[0.07] bg-white/[0.025] p-4 text-[14px] leading-[1.8] text-[var(--color-ivory)]">
                  “{p.answer}”
                </p>
              </Block>
            ))}

            {profile.dealBreakers.length > 0 ? (
              <Block title="What they will not compromise on">
                <div className="rounded-[20px] border border-white/[0.07] bg-white/[0.025] p-4">
                  <p className="text-[12.5px] leading-6 text-[var(--color-mist)]">
                    Boundaries stated up front, so nobody has to learn them the
                    hard way three weeks in.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {profile.dealBreakers.map((d) => (
                      <span
                        key={d}
                        className="rounded-full border border-red-300/20 bg-red-400/[0.06] px-3.5 py-1.5 text-[12px] font-semibold text-[#f2c8c2]"
                      >
                        {d}
                      </span>
                    ))}
                  </div>
                </div>
              </Block>
            ) : null}

            {profile.values.length > 0 ? (
              <Block title="Values they stand on">
                <Chips items={profile.values} />
              </Block>
            ) : null}

            {profile.lifestyle.length > 0 ? (
              <Block title="How they live">
                <Chips items={profile.lifestyle} />
              </Block>
            ) : null}

            {profile.interests.length > 0 ? (
              <Block title="My passions">
                <Chips items={profile.interests} />
              </Block>
            ) : null}

            {profile.mixerCity ? (
              <div className="flex items-start gap-3 rounded-[20px] border border-white/[0.07] bg-white/[0.025] p-4">
                <svg
                  className="mt-0.5 shrink-0 text-[var(--color-gold-300)]"
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M17 21v-2a4 4 0 00-4-4H6a4 4 0 00-4 4v2" />
                  <circle cx="9.5" cy="7" r="3.2" />
                  <path d="M22 21v-2a4 4 0 00-3-3.87M16.5 3.6a4 4 0 010 7.75" />
                </svg>
                <div>
                  <p className="text-[13px] font-bold text-[var(--color-pearl)]">
                    Open to meeting in person in {profile.mixerCity}
                  </p>
                  <p className="mt-1 text-[12px] leading-5 text-[var(--color-mist)]">
                    They asked for a Freeborn mixer there. A venue is only ever
                    named once it has agreed in writing, and the agreement is
                    recorded before anything is announced.
                  </p>
                </div>
              </div>
            ) : null}

            {/* The details — a clean, editorial register */}
            {(() => {
              const details = [
                {
                  label: "Gender",
                  value: profile.gender
                    ? GENDER_LABELS[profile.gender] ?? prettyText(profile.gender)
                    : "",
                },
                { label: "Born", value: profile.birthMonthYear },
                { label: "Height", value: profile.heightCm ? `${profile.heightCm} cm` : "" },
                { label: "Language", value: profile.language },
                { label: "Religion", value: profile.religion },
                { label: "Marital status", value: profile.maritalStatus },
                { label: "Kids", value: profile.hasKids },
                { label: "Wants kids", value: profile.wantsKids },
                { label: "Drinking", value: profile.drinking },
                { label: "Smoking", value: profile.smoking },
                /* Level and institution are different facts and the old
                   `educationLevel || education` threw one of them away. */
                {
                  label: "Education",
                  value: profile.educationLevel ? prettyText(profile.educationLevel) : "",
                },
                { label: "Studied at", value: profile.education },
              ].filter((d) => d.value);
              if (!details.length) return null;
              return (
                <Block title="The details">
                  <div className="grid grid-cols-2 gap-2">
                    {details.map((d, i) => (
                      <div
                        key={d.label}
                        className="flex min-h-[72px] flex-col justify-center gap-1.5 rounded-[18px] border border-white/[0.08] bg-[#111522] px-4 py-3"
                      >
                        <p className="shrink-0 text-[10px] font-medium text-[var(--color-mist)]">{d.label}</p>
                        <p className="text-left text-[14px] font-medium text-[var(--color-ivory)]">{prettyText(d.value)}</p>
                      </div>
                    ))}
                  </div>
                </Block>
              );
            })()}

            {/* Start a conversation — or the member's privacy boundary */}
            <div className="sticky bottom-0 -mx-3 flex items-center gap-3 border-t border-white/[0.06] bg-[#070a14]/95 px-4 pb-4 pt-3 backdrop-blur-xl sm:-mx-6 sm:px-6">
              <button type="button" onClick={() => void submitProfileChoice("pass")} disabled={choiceBusy} aria-label={`Pass on ${profile.name}`} className="flex h-[58px] w-[58px] shrink-0 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-[var(--color-pearl)] disabled:opacity-50">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M6 6l12 12M18 6L6 18"/></svg>
              </button>
              {profile.messageRestricted ? (
                <div className="flex min-h-[58px] flex-1 items-center justify-center gap-2 rounded-full border border-white/10 bg-white/[0.03] px-3 py-3 text-center text-[12px] font-bold text-[var(--color-mist)]">
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" aria-hidden>
                    <rect x="5" y="10" width="14" height="10" rx="2.5" />
                    <path d="M8 10V7a4 4 0 018 0v3" />
                  </svg>
                  {profile.messageRestricted}
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() =>
            msgRequest === "incoming" ? window.location.assign("/app/chat") : void handleMessage()
          }
                  disabled={msgBusy}
                  className="btn-ember btn-shine relative flex min-h-[62px] flex-1 items-center justify-center gap-2 overflow-hidden rounded-full px-3 py-3 text-[14px] font-bold disabled:opacity-60"
                >
                  <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M21 11.5a8.4 8.4 0 01-8.5 8.3 8.8 8.8 0 01-3.7-.8L3 20.5l1.5-5.2a8.1 8.1 0 01-1-3.9A8.4 8.4 0 0112 3.2a8.4 8.4 0 019 8.3z" />
                  </svg>
                  {msgBusy
            ? "Opening…"
            : msgRequest === "outgoing"
              ? `Request sent to ${profile.name}`
              : msgRequest === "incoming"
                ? `Respond to ${profile.name}'s request`
                : "Say hello"}
                </button>
              )}
              <button type="button" onClick={() => void submitProfileChoice("superlike")} disabled={choiceBusy} aria-label={`Super like ${profile.name}`} title="Super like" className="superlike-btn flex h-[58px] w-[58px] shrink-0 items-center justify-center rounded-full disabled:opacity-50">
                <svg width="23" height="23" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M12 3c1.3 3.1 3.8 4.5 2.2 7.2 2.4-.6 3.7-2.5 3.6-4.2 2.6 2.1 3.3 5.8 1.8 8.8-1.2 2.5-3.4 4.2-6.1 4.2s-5.1-1.8-6.2-4.2C5.6 11.4 8 7.1 12 3z"/><path d="M12 19v2"/></svg>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Report dialog */}
      {endKind && profile ? (
        <EndConversationDialog
          kind={endKind}
          name={profile.name ?? "this member"}
          busy={actionBusy !== null}
          onCancel={() => setEndKind(null)}
          onConfirm={(reason) =>
            endKind === "unmatch" ? void runUnmatch(reason) : void runDeleteConversation()
          }
          onReport={() => {
            setEndKind(null);
            setReportOpen(true);
          }}
        />
      ) : null}

      {reportOpen && profile ? (
        <div
          className="fixed inset-0 z-[170] flex items-end justify-center bg-black/70 p-4 backdrop-blur-sm sm:items-center"
          role="dialog"
          aria-modal="true"
          onClick={() => setReportOpen(false)}
        >
          <div
            className="animate-scale-in w-full max-w-[400px] rounded-[24px] border border-white/[0.09] bg-[#0c101d] p-5 shadow-[0_50px_120px_-24px_rgba(0,0,0,0.95)]"
            onClick={(e) => e.stopPropagation()}
          >
            <p className="font-display text-[18px] font-semibold text-[var(--color-pearl)]">
              Report {profile.name}
            </p>
            <p className="mt-1 text-[12px] leading-4 text-[var(--color-mist)]">
              Reports are confidential. They never see this. What&apos;s wrong?
            </p>
            <div className="mt-4 space-y-1.5">
              {REPORT_REASONS.map((r) => (
                <button
                  key={r.value}
                  type="button"
                  onClick={() => setReportReason(r.value)}
                  className={`flex w-full items-center justify-between rounded-xl border px-4 py-2.5 text-left text-[13px] font-bold transition ${
                    reportReason === r.value
                      ? "border-[var(--color-ember-500)]/60 bg-[var(--color-ember-500)]/10 text-[var(--color-pearl)]"
                      : "border-white/[0.08] bg-white/[0.03] text-[var(--color-mist)] hover:text-[var(--color-pearl)]"
                  }`}
                >
                  {r.label}
                  {reportReason === r.value ? <span className="text-[var(--color-ember-300)]">●</span> : null}
                </button>
              ))}
            </div>
            <div className="mt-4 flex gap-2">
              <button
                type="button"
                disabled={!reportReason || reportBusy}
                onClick={() => void submitReport()}
                className="flex-1 rounded-full bg-[var(--gradient-ember-warm)] py-3 text-[13px] font-black text-white transition active:scale-[0.98] disabled:opacity-50"
              >
                {reportBusy ? "Sending…" : "Submit report"}
              </button>
              <button
                type="button"
                onClick={() => setReportOpen(false)}
                className="rounded-full border border-white/10 bg-white/[0.04] px-5 py-3 text-[13px] font-bold text-[var(--color-mist)] transition hover:text-[var(--color-pearl)]"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {lightboxIdx !== null && profile && photos.length > 0 ? (
        <PhotoLightbox
          photos={photos}
          name={profile.name}
          startIndex={lightboxIdx}
          onClose={() => setLightboxIdx(null)}
        />
      ) : null}
    </div>
  );
}
