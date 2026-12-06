"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { getAccessToken } from "@/lib/supabase/browser";

type Fix = {lat:number;lng:number;city:string|null};
type LocationSaveResult = {ok:boolean;source?:string;city?:string};

/* A browser that never invokes the geolocation callbacks would otherwise
   strand `busy` forever ("Finding your area…"). getCurrentPosition gets its
   own timeout option, but not every engine honors it — this watchdog fires
   when neither callback has arrived by timeout + grace. */
const GEO_TIMEOUT_MS = 15000;
const GEO_WATCHDOG_GRACE_MS = 3000;
const SAVE_TIMEOUT_MS = 15000;

/* The gauntlet rejections carry `fallback: "saved-city"` (B2) so the client
   can offer the coarse save; memberRequest only surfaces the message, so this
   call keeps the full body. The save itself is bounded — a hung request must
   never strand the busy state either. */
async function postLocation(body:Record<string,unknown>):Promise<LocationSaveResult> {
  const token = await getAccessToken();
  if (!token) throw new Error("Your session has expired. Please sign in again.");
  const response = await fetch("/api/location", {
    method: "POST",
    cache: "no-store",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    const error = new Error(typeof result?.error === "string" ? result.error : "Your position could not be saved.") as Error & {fallback?:string};
    if (result?.fallback === "saved-city") error.fallback = "saved-city";
    throw error;
  }
  return result as LocationSaveResult;
}

/* Browser-side failures (denied / unavailable / timeout / no callback) can
   never produce a fix to send, so the server's gauntlet never runs and its
   saved-city flag never arrives — the offer has to be made here too. The
   server still validates that a saved city exists; nothing pretends the
   coarse save is GPS. */
const BROWSER_FAILURE_MESSAGES = {
  denied: "Location access is off. Turn it on in your browser settings, or continue with your saved city.",
  unavailable: "Your device couldn't find a position (GPS unavailable). Try again outdoors, or continue with your saved city.",
  timeout: "Finding your position timed out. Try again, or continue with your saved city.",
  unsupported: "Location is not available in this browser. Continue with your saved city instead.",
} as const;

// Exact coordinates are session-memory only, never browser storage or public profile data.
export function useDiscoveryLocation(onSaved?:()=>void) {
  const [fix,setFix]=useState<Fix|null>(null);
  const generation=useRef(0);
  const invalidate=useCallback(()=>{generation.current++;},[]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  /* B2: the offer appears after a server rejection with the saved-city
     fallback flag AND after a browser-side GPS failure (the browser never
     produced a position, so the server was never asked). The member chooses
     it explicitly either way. */
  const [cityFallback,setCityFallback]=useState(false);
  const [savedCity,setSavedCity]=useState<string|null>(null);
  const [now,setNow]=useState<Date|null>(null);
  const onSavedRef=useRef(onSaved);
  useEffect(()=>{onSavedRef.current=onSaved;});
  /* Bounded retries: real phones cold-start GPS well past a single 15s
     window (the field failure behind B3). Retryable causes — timeout,
     unavailable, watchdog — get three bounded attempts; permission denial
     stops immediately. A fix that arrives after the watchdog (engines that
     ignore their own timeout) is still accepted: the watchdog only unblocks
     the UI, it never poisons a late success. */
  const request=useCallback((save=true)=>{
    if(!navigator.geolocation){
      setError(BROWSER_FAILURE_MESSAGES.unsupported);
      setCityFallback(true);
      setBusy(false);
      return;
    }
    const attempt=++generation.current;
    setBusy(true);setError(null);setCityFallback(false);
    const MAX_ATTEMPTS=3;
    const RETRY_GAP_MS=700;
    let timeouts=0;
    let unavailables=0;
    let succeeded=false;
    let gapTimer=0;
    let watchdog=0;
    const current=()=>attempt===generation.current;
    const postTerminal=()=>{
      if(!current()||succeeded)return;
      setFix(null);setBusy(false);
      setError(unavailables>0&&timeouts===0?BROWSER_FAILURE_MESSAGES.unavailable:BROWSER_FAILURE_MESSAGES.timeout);
      setCityFallback(true);
    };
    const advance=(n:number)=>{
      if(!current()||succeeded)return;
      if(n<MAX_ATTEMPTS){gapTimer=window.setTimeout(()=>startAttempt(n+1),RETRY_GAP_MS);return;}
      postTerminal();
    };
    const startAttempt=(n:number)=>{
      if(!current()||succeeded)return;
      let settled=false;
      watchdog=window.setTimeout(()=>{
        if(settled||!current()||succeeded)return;
        settled=true;
        timeouts+=1;
        advance(n);
      },GEO_TIMEOUT_MS+GEO_WATCHDOG_GRACE_MS);
      navigator.geolocation.getCurrentPosition(async position=>{
        // Gate on the request, not the attempt: a late fix after the
        // watchdog advanced the chain must still win.
        if(!current()||succeeded)return;
        settled=true;window.clearTimeout(watchdog);window.clearTimeout(gapTimer);
        succeeded=true;
        setBusy(true);setError(null);setCityFallback(false);
        const {latitude:lat,longitude:lng,accuracy:accuracyM}=position.coords;
        const next:Fix={lat,lng,city:null};setFix(next);
        try {
          const response=await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=en`,{signal:AbortSignal.timeout(9000)});
          if(response.ok){const place=await response.json();const city=typeof place.city==='string'&&place.city.trim()?place.city:typeof place.locality==='string'?place.locality:null;if(!current())return;next.city=city;setFix({...next});}
        }catch{/* Nearby filtering works without a city label; never invent a place — the heading stays generic. */}
        if(!current())return;
        if(save){
          try{await postLocation({lat,lng,accuracyM});if(!current())return;setSavedCity(null);setCityFallback(false);}
          catch(e){
            if(!current())return;
            const timedOut=e instanceof Error&&e.name==="AbortError";
            setError(timedOut?"Saving your location timed out. Try again.":(e instanceof Error?e.message:'Your position could not be saved.'));
            if((e as {fallback?:string}).fallback==="saved-city")setCityFallback(true);
          }
        }
        if(!current())return;
        setBusy(false);
      },e=>{
        if(settled||!current()||succeeded)return;
        settled=true;window.clearTimeout(watchdog);
        if(e.code===1){
          setFix(null);setBusy(false);
          setError(BROWSER_FAILURE_MESSAGES.denied);
          setCityFallback(true);
          return;
        }
        if(e.code===2)unavailables+=1;else timeouts+=1;
        advance(n);
      },{enableHighAccuracy:true,maximumAge:60000,timeout:GEO_TIMEOUT_MS});
    };
    startAttempt(1);
  },[]);
  /* B2 fallback: coarse save of the member's stored city — no coordinates,
     provenance manual, server-validated. Deck refetches on success. */
  const useSavedCity=useCallback(async()=>{
    if(busy)return;
    // Explicit member choice: cancel any pending GPS attempt so a late fix
    // cannot race the coarse save.
    generation.current++;
    setBusy(true);setError(null);
    try{const result=await postLocation({useSavedCity:true});setCityFallback(false);setSavedCity(result.city??null);onSavedRef.current?.();}
    catch(e){
      const timedOut=e instanceof Error&&e.name==="AbortError";
      setError(timedOut?"Saving your location timed out. Try again.":(e instanceof Error?e.message:'Your saved city could not be used.'));
      setCityFallback(false);
    }
    finally{setBusy(false);}
  },[busy]);
  useEffect(()=>{
    let live=true;let status:PermissionStatus|undefined;
    // A grant transition must NEVER touch an in-flight request: when the
    // member allows the prompt that THEIR tap raised, the pending
    // getCurrentPosition continues on its own. Spawning a competing request
    // here cancels the save (B3 regression, proven in location-recovery).
    const changed=()=>{if(status?.state!=='granted'){generation.current++;setFix(null);setBusy(false);}};
    void navigator.permissions?.query({name:'geolocation'}).then(s=>{if(!live)return;status=s;s.addEventListener('change',changed);if(s.state==='granted')request(false);}).catch(()=>undefined);
    const tick=()=>setNow(new Date());queueMicrotask(tick);const timer=setInterval(tick,60000);document.addEventListener('visibilitychange',tick);
    return()=>{live=false;invalidate();status?.removeEventListener('change',changed);clearInterval(timer);document.removeEventListener('visibilitychange',tick);};
  },[request,invalidate]);
  return {fix,busy,error,now,request:()=>request(true),cityFallback,useSavedCity,savedCity};
}
