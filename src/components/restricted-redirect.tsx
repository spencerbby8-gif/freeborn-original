"use client";

import { useEffect } from "react";
import { getAccessToken } from "@/lib/supabase/browser";

/** Moves a suspended member to the restricted screen. Navigation only: the
 *  browser session lives in local storage, so page requests carry no identity
 *  for the server to check. Data is protected by the API and database gates. */
export function RestrictedRedirect() {
  useEffect(() => {
    void (async () => {
      try {
        const token = await getAccessToken();
        if (!token) return;
        const res = await fetch("/api/suspension/status", { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
        if (res.ok && (await res.json()).restricted === true) window.location.replace("/suspended");
      } catch {
        /* the APIs still refuse */
      }
    })();
  }, []);
  return null;
}
