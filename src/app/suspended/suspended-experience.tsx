"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Wordmark } from "@/components/wordmark";
import { createSupabaseBrowserClient, getAccessToken } from "@/lib/supabase/browser";
import { CONTACT_EMAIL } from "@/lib/site";

type Status = { restricted: boolean; appeal: { status: string } | null };

/** The whole surface a suspended member gets: appeal, support, notices, data. */
export function SuspendedExperience() {
  const [status, setStatus] = useState<Status | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [notices, setNotices] = useState<{ id: string; title?: string; body?: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState("");

  const call = useCallback(async (path: string, init: RequestInit = {}) => {
    const token = await getAccessToken();
    if (!token) {
      window.location.replace("/auth?mode=sign-in");
      throw new Error("signed out");
    }
    return fetch(path, { ...init, cache: "no-store", headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } });
  }, []);

  const load = useCallback(async () => {
    setProblem(null);
    try {
      const res = await call("/api/suspension/status");
      if (!res.ok) throw new Error("status");
      const next = (await res.json()) as Status;
      if (!next.restricted) {
        window.location.replace("/app");
        return;
      }
      setStatus(next);
      const list = await call("/api/member-notices");
      if (list.ok) {
        const json = await list.json();
        setNotices(Array.isArray(json.notices) ? json.notices.slice(0, 5) : []);
      }
    } catch {
      setProblem("We couldn't check your account just now. You are still signed in.");
    }
  }, [call]);

  useEffect(() => {
    void load();
  }, [load]);

  const exportData = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const res = await call("/api/account/export");
      if (!res.ok) throw new Error("export");
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await res.blob());
      link.download = "freeborn-data-export.json";
      document.body.appendChild(link);
      link.click();
      link.remove();
      // Revoking synchronously can cancel the download.
      window.setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
    } catch {
      setProblem("The export could not be prepared. Please try again.");
    }
    setBusy(false);
  };

  const signOut = async () => {
    await createSupabaseBrowserClient().auth.signOut().catch(() => undefined);
    window.location.assign("/auth?mode=sign-in");
  };

  const deleteAccount = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const res = await call("/api/account", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "delete" }) });
      if (!res.ok) throw new Error("delete");
      const json = await res.json();
      await createSupabaseBrowserClient().auth.signOut().catch(() => undefined);
      window.location.assign(json.completed === true ? "/?status=account-deleted" : `/?status=account-deletion-pending${json.deletionToken ? `#deletion=${encodeURIComponent(json.deletionToken)}` : ""}`);
    } catch {
      setProblem("The deletion request did not complete. Please try again or email support.");
      setBusy(false);
    }
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col gap-5 px-5 py-10 text-pearl">
      <Wordmark />
      <h1 className="font-display text-2xl">Your account access is restricted</h1>
      <p>
        You can&apos;t use discovery, matches, messages, stories or calls while this is in place, and your profile is not shown
        to other members.
      </p>
      {status?.appeal && (
        <p role="status">
          Your appeal: {status.appeal.status === "under_review" ? "submitted, waiting for review" : status.appeal.status === "cleared" ? "cleared" : "decision recorded"}.
        </p>
      )}
      {problem && (
        <p role="alert">
          {problem} <Button onClick={() => void load()}>Try again</Button>
        </p>
      )}
      {notices.length > 0 && (
        <section aria-label="Account notices">
          <h2 className="font-semibold">Notices</h2>
          <ul>
            {notices.map((n) => (
              <li key={n.id}>{n.title ?? n.body}</li>
            ))}
          </ul>
        </section>
      )}
      <Link className="underline" href="/appeal">Appeal or view your appeal</Link>
      <p>
        Support: <a className="underline" href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</a>
      </p>
      <Button onClick={() => void exportData()} disabled={busy}>Download my data</Button>
      <Button onClick={() => void load()} disabled={busy}>Check access again</Button>
      <Button onClick={() => void signOut()} disabled={busy}>Sign out</Button>
      <details>
        <summary>Delete my account</summary>
        <label className="mt-2 block">
          Type DELETE to permanently delete your account
          <input className="mt-1 block w-full rounded border border-white/30 bg-transparent p-2" value={confirmDelete} onChange={(e) => setConfirmDelete(e.target.value)} />
        </label>
        <Button onClick={() => void deleteAccount()} disabled={busy || confirmDelete !== "DELETE"}>Delete account</Button>
      </details>
    </main>
  );
}
