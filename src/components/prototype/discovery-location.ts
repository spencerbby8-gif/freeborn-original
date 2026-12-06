"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { getAccessToken } from "@/lib/supabase/browser";

type Fix = {lat:number;lng:number;city:string|null};
type LocationSaveResult = {ok:boolean;source?:string;city?:string};
/* The gauntlet rejections carry `fallback: "saved-city"` (B2) so the client
   can offer the coarse save; memberRequest only surfaces the message, so this
   call keeps the full body. */
async function postLocation(body:Record<string,unknown>):Promise<LocationSaveResult> {
  const token = await getAccessToken();
  if (!token) throw new Error("Your session has expired. Please sign in again.");
  const response = await fetch("/api/location", {
    method: "POST",
    cache: "no-store",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result === null) {
    const error = new Error(typeof result?.error === "string" ? result.error : "Your position could not be saved.") as Error & {fallback?:string};
    if (result?.fallback === "saved-city") error.fallback = "saved-city";
    throw error;
  }
  return result as LocationSaveResult;
}
// Exact coordinates are session-memory only, never browser storage or public profile data.
export function useDiscoveryLocation(onSaved?:()=>void) {
  const [fix,setFix]=useState<Fix|null>(null);
  const generation=useRef(0);
  const invalidate=useCallback(()=>{generation.current++;},[]);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  /* B2: the offer appears only after the server rejects a fix with the
     saved-city fallback flag; the member chooses it explicitly. */
  const [cityFallback,setCityFallback]=useState(false);
  const [savedCity,setSavedCity]=useState<string|null>(null);
  const onSavedRef=useRef(onSaved);
  useEffect(()=>{onSavedRef.current=onSaved;});
  const request=useCallback((save=true)=>{
    if(!navigator.geolocation){setError("Location is not available on this device. You can still search Anywhere.");return;}
    const attempt=++generation.current;
    setBusy(true);setError(null);setCityFallback(false);
    navigator.geolocation.getCurrentPosition(async position=>{
      if(attempt!==generation.current)return;
      const {latitude:lat,longitude:lng,accuracy:accuracyM}=position.coords;
      const next:Fix={lat,lng,city:null};setFix(next);
      try {
        const response=await fetch(`https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lng}&localityLanguage=en`,{signal:AbortSignal.timeout(9000)});
        if(response.ok){const place=await response.json();const city=typeof place.city==='string'&&place.city.trim()?place.city:typeof place.locality==='string'?place.locality:null;if(attempt!==generation.current)return;next.city=city;setFix({...next});}
      }catch{/* Nearby filtering works without a city label; never invent a place. */}
      if(attempt!==generation.current)return;
      if(save)try{await postLocation({lat,lng,accuracyM});setSavedCity(null);setCityFallback(false);}catch(e){
        setError(e instanceof Error?e.message:'Your position could not be saved.');
        if((e as {fallback?:string}).fallback==="saved-city")setCityFallback(true);
      }
      setBusy(false);
    },e=>{if(attempt!==generation.current)return;setFix(null);setBusy(false);setError(e.code===1?"Location access is off. You can still search Anywhere.":"We couldn’t find your position. Try again or search Anywhere.");},{enableHighAccuracy:true,maximumAge:60000,timeout:15000});
  },[]);
  /* B2 fallback: coarse save of the member's stored city — no coordinates,
     provenance manual, server-validated. Deck refetches on success. */
  const useSavedCity=useCallback(async()=>{
    if(busy)return;
    setBusy(true);setError(null);
    try{const result=await postLocation({useSavedCity:true});setCityFallback(false);setSavedCity(result.city??null);onSavedRef.current?.();}
    catch(e){setError(e instanceof Error?e.message:'Your saved city could not be used.');setCityFallback(false);}
    finally{setBusy(false);}
  },[busy]);
  useEffect(()=>{
    let live=true;let status:PermissionStatus|undefined;
    const changed=()=>{if(status?.state!=='granted'){generation.current++;setFix(null);setBusy(false);}else if(status?.state==='granted')request(false);};
    void navigator.permissions?.query({name:'geolocation'}).then(s=>{if(!live)return;status=s;s.addEventListener('change',changed);if(s.state==='granted')request(false);}).catch(()=>undefined);
    const tick=()=>setNow(new Date());queueMicrotask(tick);const timer=setInterval(tick,60000);document.addEventListener('visibilitychange',tick);
    return()=>{live=false;invalidate();status?.removeEventListener('change',changed);clearInterval(timer);document.removeEventListener('visibilitychange',tick);};
  },[request,invalidate]);
  const [now,setNow]=useState<Date|null>(null);
  return {fix,busy,error,now,request:()=>request(true),cityFallback,useSavedCity,savedCity};
}
