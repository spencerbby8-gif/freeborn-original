"use client";

import { EmailPreferencesCard } from "@/components/app/member-communications";
import { loadFilters, saveFilters, type RoomFacets } from "@/components/app/filters";
import { FreebornLoader } from "@/components/ui/freeborn-loader";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { CheckIcon } from "@/components/icons";
import { PREFERENCE_REGISTRY } from "@/lib/vault-schema";

import Link from "next/link";
import { useEffect, useState } from "react";
import { createSupabaseBrowserClient } from "@/lib/supabase/browser";
import { Back, MenuRow, PrototypeIcon } from "./frame";
import { memberRequest, useMemberResource, type Settings } from "./data";

export function ScreenError({message,retry}:{message:string|null;retry?:()=>void}) {
  if (!message) return null;
  return <div role="alert" className="fb-error">{message}{retry && <Button unstyled type="button" onClick={retry} style={{display:'block',marginTop:8,textDecoration:'underline'}}>Try again</Button>}</div>;
}
export function Loading() {return <FreebornLoader/>;}
export function SettingsScreen() {
  const [error,setError]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  async function logout(){setBusy(true);setError(null);try{const {error}=await createSupabaseBrowserClient().auth.signOut();if(error)throw error;window.location.assign('/auth?mode=sign-in');}catch(e){setError(e instanceof Error?e.message:'Could not sign out.');setBusy(false);}}
  return <section className="screen active" aria-label="Settings"><div className="scroll">
    <div className="bare-head settings-head"><Back/><h1 className="display settings-title">Settings</h1></div>
    <div className="menu-group"><MenuRow href="/app/settings/account" icon="profile">Account</MenuRow><MenuRow href="/app/privacy" icon="shield">Privacy &amp; Safety</MenuRow><MenuRow href="/app/settings/notifications" icon="bell">Notifications</MenuRow><MenuRow href="/app/preferences" icon="filters">Discovery Preferences</MenuRow><MenuRow href="/app/premium" icon="card">Membership · coming later</MenuRow></div>
    <Link href="/app/premium" className="upgrade-banner"><span className="upgrade-crown"><PrototypeIcon name="crown"/></span><span className="upgrade-text"><b>Explore membership</b><small>Explore the planned membership. Not available yet.</small></span><PrototypeIcon name="next" className="chev gold"/></Link>
    <div className="menu-group"><MenuRow href="/app/settings/verification" icon="shield">Verification data &amp; withdrawal</MenuRow><MenuRow href="/app/settings/welcome" icon="info">How to use Freeborn</MenuRow><MenuRow href="/app/settings/support" icon="help">Help &amp; Support</MenuRow><MenuRow href="/app/settings/about" icon="info">About</MenuRow></div>
    <VaultCard/>
    <div className="settings-spacer"/>
    <ScreenError message={error}/><Button unstyled className="logout-btn" onClick={()=>void logout()} disabled={busy}>{busy?'Logging out…':'Log out'}</Button>
  </div></section>;
}

const intents=[{value:'long_term',label:'Something real'},{value:'friendship',label:'New friends'},{value:'still_exploring',label:'Not sure yet'}];
const suggestions=['Hiking','Photography','Travel','Matcha','Ambient music','Yoga','Foodie','Art'];
/* B3/B4 must-match section — same registry grouping as the Discover filter
   sheet, rendered on the page the empty-deck CTAs link to. */
const NN_CATEGORY_LABELS:Record<string,string>={health:'Health & Body',family:'Family',faith:'Faith & Values',lifestyle:'Lifestyle'};
const NN_CATEGORY_KEYS=Object.values(PREFERENCE_REGISTRY).filter(d=>d.sensitivity==='public').reduce<Record<string,string[]>>((acc,d)=>{(acc[d.category]??=[]).push(d.key);return acc;},{});
const nnFacetKey=(key:string)=>key==='wants_kids'?'wantsKids':key;
export function PreferencesScreen() {
  const resource=useMemberResource<Settings>('/api/settings');
  if(resource.loading)return <Loading/>;
  if(!resource.data)return <ScreenError message={resource.error} retry={()=>void resource.reload()}/>;
  return <PreferencesForm initial={resource.data}/>;
}
function PreferencesForm({initial}:{initial:Settings}) {
  const [ageMin,setAgeMin]=useState(initial.discovery.ageMin);
  const [ageMax,setAgeMax]=useState(initial.discovery.ageMax);
  const [miles,setMiles]=useState(Math.round(initial.discovery.distanceKm/1.609344));
  const [intent,setIntent]=useState(initial.discovery.relationshipIntents?.[0]??initial.profile.relationshipGoals?.[0]??'');
  const [genders,setGenders]=useState(initial.discovery.showGenders);
  /* The slider works in whole miles and this screen shows one intention, so both
     are lossy views of what is stored. Send them only when the member changes
     them; otherwise a save rewrote 25 km to 26 km and dropped saved intentions. */
  const [distanceTouched,setDistanceTouched]=useState(false);
  const [intentTouched,setIntentTouched]=useState(false);
  const [interests,setInterests]=useState(initial.profile.interests??[]);
  /* B3/B4: the four-category answers and their must-match flags live on this
     screen — the empty-deck CTAs land here, so the set that blocks the deck
     must be visible and editable without opening the Discover filter sheet. */
  const [filterValues,setFilterValues]=useState<Record<string,string[]>>(initial.discovery.filterValues??{});
  const [nonNegotiables,setNonNegotiables]=useState<string[]>(initial.discovery.nonNegotiables??[]);
  const facets=useMemberResource<{facets:RoomFacets}>('/api/profiles?facetsOnly=1');
  const [adding,setAdding]=useState(false);const [custom,setCustom]=useState('');
  const [saving,setSaving]=useState(false);const [error,setError]=useState<string|null>(null);const [saved,setSaved]=useState(false);
  const allInterests=[...new Set([...suggestions,...interests])];
  const touch=()=>setSaved(false);
  /* Same invariant as the Discover filter sheet: dropping a key's last answer
     also drops its must-match flag, so a flag can never outlive its answer. */
  const toggleNnValue=(key:string,value:string)=>{const cur=filterValues[key]??[];const next=cur.includes(value)?cur.filter(v=>v!==value):[...cur,value];const merged={...filterValues};if(next.length)merged[key]=next;else delete merged[key];setFilterValues(merged);setNonNegotiables(next.length?nonNegotiables:nonNegotiables.filter(k=>k!==key));touch();};
  const toggleMustMatch=(key:string)=>{setNonNegotiables(nonNegotiables.includes(key)?nonNegotiables.filter(k=>k!==key):[...nonNegotiables,key]);touch();};
  async function save(){setSaving(true);setError(null);setSaved(false);const distanceKm=distanceTouched?miles>=311?500:Math.min(499,Math.max(5,Math.round(miles*1.609344))):undefined;const relationshipIntents=intentTouched&&intent?[intent]:undefined;try{await memberRequest('/api/settings',{profile:{interests},discovery:{ageMin,ageMax,distanceKm,showGenders:genders,relationshipIntents,filterValues,nonNegotiables}});saveFilters({...loadFilters(),ageMin,ageMax,distance:distanceKm??initial.discovery.distanceKm,genders,intents:relationshipIntents??initial.discovery.relationshipIntents,filterValues,nonNegotiables});setSaved(true);}catch(e){setError(e instanceof Error?e.message:'Could not save preferences.');}finally{setSaving(false);}}
  return <section className="screen active" aria-label="Discovery preferences"><div className="scroll">
    <div className="bare-head"><Back href="/app/settings"/></div><h1 className="display pref-head">Discovery<br/>Preferences</h1><p className="pref-sub">Find people who fit your world.</p>
    <span className="coral-label pad-x">Looking for</span><div className="pref-pills">{intents.map(x=><Button unstyled key={x.value} aria-pressed={intent===x.value} className={`pref-pill ${intent===x.value?'selected':''}`} onClick={()=>{setIntent(x.value);setIntentTouched(true);touch();}}>{x.label}</Button>)}</div>
    <div className="pref-block"><div className="pref-block-head"><span>Age range</span><b>{ageMin} – {ageMax}</b></div><div className="dual-range"><div className="range-track"><div className="range-fill" style={{left:`${(ageMin-18)/81*100}%`,width:`${(ageMax-ageMin)/81*100}%`}}/></div><input aria-label="Minimum age" type="range" min="18" max="99" value={ageMin} onChange={e=>{setAgeMin(Math.min(+e.target.value,ageMax-1));touch();}}/><input aria-label="Maximum age" type="range" min="18" max="99" value={ageMax} onChange={e=>{setAgeMax(Math.max(+e.target.value,ageMin+1));touch();}}/></div></div>
    <div className="pref-block"><div className="pref-block-head"><span>Distance</span><b>{miles>=311?"Anywhere":`Within ${miles} miles`}</b></div><div className="single-range"><div className="range-track single"><div className="range-fill" style={{width:`${miles/311*100}%`}}/></div><input aria-label="Maximum distance" type="range" min="3" max="311" value={miles} onChange={e=>{setMiles(+e.target.value);setDistanceTouched(true);touch();}}/></div></div>
    <span className="coral-label pad-x">Interests</span><div className="interest-chips">{allInterests.map(x=><Button unstyled key={x} className={`i-chip ${interests.includes(x)?'on':''}`} aria-pressed={interests.includes(x)} onClick={()=>{setInterests(interests.includes(x)?interests.filter(i=>i!==x):[...interests,x].slice(0,20));touch();}}>{x}</Button>)}<Button unstyled className="i-chip add" onClick={()=>setAdding(!adding)}>+ Add more</Button></div>
    {adding&&<form onSubmit={e=>{e.preventDefault();const value=custom.trim();if(value){setInterests([...new Set([...interests,value])].slice(0,20));setCustom('');setAdding(false);touch();}}}><label className="fb-form-field">Add an interest<input value={custom} maxLength={60} onChange={e=>setCustom(e.target.value)} required/></label><Button unstyled className="btn-ghost" style={{margin:'0 22px 12px'}} type="submit">Add interest</Button></form>}
    <span className="coral-label pad-x">Show me</span><div className="pref-pills">{[{label:'Women',value:['woman']},{label:'Men',value:['man']},{label:'Everyone',value:[]}].map(x=><Button unstyled key={x.label} className={`pref-pill ${genders.length===x.value.length&&x.value.every(g=>genders.includes(g))?'selected':''}`} aria-pressed={genders.length===x.value.length&&x.value.every(g=>genders.includes(g))} onClick={()=>{setGenders(x.value);touch();}}>{x.label}</Button>)}</div>
    <span className="coral-label pad-x">Must matches</span>
    <p className="fineprint" style={{display:'block',padding:'0 22px 6px'}}>Pick what you want in each category, then mark the few that must match. Unanswered questions never filter anyone. A must-match only shows people who answered and match it.</p>
    <p className="fineprint" style={{display:'block',padding:'0 22px 4px'}}><b>Your must matches:</b> {nonNegotiables.length?nonNegotiables.map(k=>PREFERENCE_REGISTRY[k]?.label??k).join(', '):'None yet'}</p>
    {Object.entries(NN_CATEGORY_KEYS).map(([category,keys])=>(
      <div key={category} className="mx-4 my-5 space-y-4 rounded-[22px] border border-[var(--color-gold-500)]/25 bg-[var(--color-gold-500)]/[0.05] p-5">
        <p className="text-[11px] font-black uppercase tracking-[0.22em] text-[var(--color-gold-500)]">{NN_CATEGORY_LABELS[category]??category}</p>
        {keys.map(key=>{const def=PREFERENCE_REGISTRY[key];const selected=filterValues[key]??[];const isNN=nonNegotiables.includes(key);const facet=facets.data?.facets?.[nnFacetKey(key) as keyof RoomFacets];return(
          <fieldset className="new-fieldset" key={key}>
            <legend>{def.label}</legend>
            <div className="interest-chips">{def.values.map(v=><Chip key={v} size="sm" aria-pressed={selected.includes(v)} disabled={saving} onClick={()=>toggleNnValue(key,v)}>{def.labels?.[v]??v}</Chip>)}</div>
            <div className="flex items-center justify-between gap-3 pt-1">
              <span className="fineprint">{facet&&typeof facet==='object'&&'stated' in facet?`${facet.stated} nearby answered this`:'Optional'}</span>
              <Button variant="quiet" size="sm" role="switch" aria-checked={isNN} aria-label={`${def.label} must match`} disabled={saving||selected.length===0} onClick={()=>toggleMustMatch(key)}>{isNN&&<CheckIcon size={12}/>} Must match</Button>
            </div>
          </fieldset>);})}
      </div>
    ))}
    <ScreenError message={error}/>{saved&&<p role="status" className="fineprint center">Preferences saved.</p>}<div className="pref-foot"><Button unstyled className="btn-grad big wide" onClick={()=>void save()} disabled={saving}>{saving?'Saving…':'Save preferences'}</Button></div>
  </div></section>;
}

export function PrivacyScreen() {
  const resource=useMemberResource<Settings>('/api/settings');const [busy,setBusy]=useState(false);const [error,setError]=useState<string|null>(null);
  async function toggle(key:'distance'|'active'|'discoverable'|'receipts'){
    if(!resource.data||busy)return;setBusy(true);setError(null);const s=resource.data;
    const body=key==='discoverable'?{profile:{discoverable:!s.profile.discoverable}}:{privacy:key==='distance'?{hideDistance:!s.privacy.hideDistance}:key==='active'?{hideActiveStatus:!s.privacy.hideActiveStatus}:{readReceipts:!s.privacy.readReceipts}};
    try{await memberRequest('/api/settings',body);await resource.reload();}catch(e){setError(e instanceof Error?e.message:'Could not save privacy setting.');}finally{setBusy(false);}
  }
  const s=resource.data;
  return <section className="screen active" aria-label="Privacy and safety"><div className="scroll"><div className="privacy-head-row"><Back href="/app/settings"/><h1 className="display privacy-title">Privacy &amp;<br/>Safety</h1></div><p className="privacy-sub">Your boundaries, clearly visible and easy to control.</p><Link href="/app/settings/safety" className="safety-center"><span className="safety-ic"><PrototypeIcon name="shield"/></span><span className="safety-text"><b>Safety center</b><small>Block, report and review account protections.</small></span><PrototypeIcon name="next" className="chev"/></Link>
    {resource.loading?<Loading/>:s?<div className="toggle-group">{([{key:'distance',label:'Show my distance',note:'Approximate distance. Hiding it removes you from distance-limited discovery searches.',on:!s.privacy.hideDistance},{key:'active',label:'Show active status',note:'Recent activity, never exact location',on:!s.privacy.hideActiveStatus},{key:'discoverable',label:'Discoverable',note:'Appear in other members’ decks',on:s.profile.discoverable},{key:'receipts',label:'Read receipts',note:'Let matches know when you’ve read',on:s.privacy.readReceipts}] as const).map(t=><div className="toggle-row" key={t.key}><div className="toggle-text"><b>{t.label}</b><small id={t.key==='distance'?'privacy-distance-note':undefined}>{t.note}</small></div><Button unstyled className={`toggle ${t.on?'on':''}`} role="switch" aria-label={t.label} aria-describedby={t.key==='distance'?'privacy-distance-note':undefined} aria-checked={t.on} disabled={busy} onClick={()=>void toggle(t.key)}/></div>)}</div>:null}<ScreenError message={error??resource.error} retry={()=>void resource.reload()}/><div className="menu-group"><MenuRow href="/app/settings/privacy" icon="lock">Who can find &amp; contact me</MenuRow><MenuRow href="/app/settings/stories" icon="eye">Story audience</MenuRow></div>
  </div></section>;
}
export function NotificationSettingsScreen(){
  const resource=useMemberResource<Settings>('/api/settings');const [busy,setBusy]=useState(false);const [error,setError]=useState<string|null>(null);
  async function toggle(key:keyof Settings['notifications']){if(!resource.data||busy)return;setBusy(true);setError(null);try{await memberRequest('/api/settings',{notifications:{[key]:!resource.data.notifications[key]}});await resource.reload();}catch(e){setError(e instanceof Error?e.message:'Could not save.');}finally{setBusy(false);}}
  return <section className="screen active"><div className="scroll"><div className="bare-head settings-head"><Back href="/app/settings"/><h1 className="display settings-title">Notifications</h1></div><p className="new-inline-note">Likes, matches and message alerts work while Freeborn is open. Browser alerts need permission. Closed-app push and profile-activity alerts are not available.</p>{resource.loading?<Loading/>:<div className="toggle-group">{([{key:'likeAlerts',label:'Likes'},{key:'messageAlerts',label:'Messages'},{key:'matchAlerts',label:'Matches'}] as const).map(t=><div className="toggle-row" key={t.key}><div className="toggle-text"><b>{t.label}</b></div><Button unstyled className={`toggle ${resource.data?.notifications[t.key]?'on':''}`} role="switch" aria-label={t.label} aria-checked={Boolean(resource.data?.notifications[t.key])} disabled={busy||!resource.data} onClick={()=>void toggle(t.key)}/></div>)}</div>}<ScreenError message={error??resource.error}/><EmailPreferencesCard/></div></section>;
}
export function PremiumScreen(){
  const [plan,setPlan]=useState(1);const [notice,setNotice]=useState(false);
  return <section className="screen active" aria-label="Premium"><div className="scroll premium-scroll"><div className="bare-head"><Back href="/app/settings"/></div><div className="premium-hero"><span className="crown-ring"><PrototypeIcon name="crown"/></span><h1 className="display premium-head">Get more<br/>meaningful matches</h1><p className="premium-sub">A look at the planned membership. These plans are not live or purchasable.</p></div><div className="feature-grid">{['Intentional discovery','Thoughtful conversations','Privacy controls','Profile verification'].map(f=><div className="feature-item" key={f}><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#e9c37c"/><path d="M8.3 12.4l2.5 2.5 4.9-5.1" stroke="#241a10" strokeWidth="1.8" fill="none"/></svg><span>{f}</span></div>)}</div><div className="plan-row">{[{len:'1 Month',price:'Not live',save:''},{len:'3 Months',price:'Not live',save:''},{len:'6 Months',price:'Not live',save:''}].map((p,i)=><Button unstyled key={p.len} className={`plan-card ${plan===i?'selected':''}`} aria-pressed={plan===i} onClick={()=>setPlan(i)}>{i===1&&<span className="plan-badge">Coming later</span>}<span className="plan-len">{p.len}</span><span className="plan-price">{p.price}</span>{p.save&&<span className="plan-note">{p.save}</span>}</Button>)}</div><Button unstyled className="btn-grad big" onClick={()=>setNotice(true)}>Check availability</Button>{notice&&<ScreenError message="Purchases are not available yet. No payment was taken and no subscription was created."/>}<p className="fineprint center">Subscriptions are not available yet. No payment will be taken.</p></div></section>;
}

/* ---- Mutual-Filter Vault — settings is the only consent surface at launch.
   Consent copy (approved, v1): stored encrypted, shown only on identical
   answers, deletable anytime, never public. Consent precedes saves (403
   otherwise, enforced server-side). Stale consent keeps the owner's editor
   fully live (invariant V-2) and prompts re-acceptance. ---- */
const VAULT_ANSWERS=["vaccinated","unvaccinated","prefer_not_to_say"] as const;
const VAULT_ANSWER_LABELS: Record<string,string>={vaccinated:"Vaccinated",unvaccinated:"Unvaccinated",prefer_not_to_say:"Prefer not to say"};
type VaultState={ok:boolean;consent:{acceptedAt:string;version:string;current:boolean}|null;entries:Record<string,string>};
export function VaultCard(){
  const [state,setState]=useState<VaultState|null>(null);
  const [loadError,setLoadError]=useState<string|null>(null);
  const [dismissed,setDismissed]=useState(false);
  const [stance,setStance]=useState<string>("");
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const [saved,setSaved]=useState(false);
  async function load(){setError(null);setLoadError(null);try{const s=await memberRequest<VaultState>('/api/vault');setState(s);setStance(s.entries.vaccination_stance??'');}catch(e){setLoadError(e instanceof Error?e.message:'Could not load private preferences.');}}
  useEffect(()=>{void load();},[]);
  async function accept(){setBusy(true);setError(null);try{await memberRequest('/api/vault/consent',{accepted:true});await load();}catch(e){setError(e instanceof Error?e.message:'Could not save consent.');}finally{setBusy(false);}}
  async function save(){setBusy(true);setError(null);setSaved(false);try{await memberRequest('/api/vault',{entries:stance?{vaccination_stance:stance}:{}});setSaved(true);await load();}catch(e){setError(e instanceof Error?e.message:'Could not save private preferences.');}finally{setBusy(false);}}
  async function deleteAll(){setBusy(true);setError(null);try{await memberRequest('/api/vault',undefined,undefined,'DELETE');setStance('');await load();}catch(e){setError(e instanceof Error?e.message:'Could not delete private preferences.');}finally{setBusy(false);}}
  if(dismissed)return null;
  return (
    <div className="mx-4 my-5 space-y-4 rounded-[22px] border border-[var(--color-gold-500)]/25 bg-[var(--color-gold-500)]/[0.05] p-5">
      <p className="text-[11px] font-black uppercase tracking-[0.22em] text-[var(--color-gold-500)]">Private preferences</p>
      {loadError?<ScreenError message={loadError} retry={()=>void load()}/>:!state?<Loading/>:!state.consent?(
        <>
          <p className="text-[12.5px] leading-6 text-[var(--color-mist)]">These preferences are private. They&apos;re stored encrypted and shown only to members who chose the same answers. You can delete them anytime. They&apos;re never public.</p>
          <div className="space-y-2">
            <Button variant="brand" size="md" block loading={busy} loadingLabel="Saving…" onClick={()=>void accept()}>Save &amp; continue</Button>
            <Button variant="quiet" size="md" block disabled={busy} onClick={()=>setDismissed(true)}>No thanks</Button>
          </div>
        </>
      ):(
        <>
          {state.consent && !state.consent.current ? <p role="status" className="inline-block rounded-full border border-[var(--color-ember-500)]/30 bg-[var(--color-ember-500)]/[0.08] px-3 py-1 text-[12px] font-bold text-[var(--color-ember-300)]">Your answers are saved but hidden from other members until you accept the updated terms below.</p> : null}
          <div className="flex flex-wrap gap-2">{VAULT_ANSWERS.map(v=><Chip key={v} aria-pressed={stance===v} disabled={busy} onClick={()=>{setStance(v);setSaved(false);}}>{VAULT_ANSWER_LABELS[v]}</Chip>)}</div>
          <Button variant="brand" size="md" block loading={busy} loadingLabel="Saving…" onClick={()=>void save()}>Save</Button>
          {saved&&<p role="status" className="text-[12.5px] leading-6 text-[var(--color-mist)]">Private preferences saved.</p>}
          <p className="text-[12.5px] leading-6 text-[var(--color-mist)]">Answers are shown to another member only when you both picked the same one.</p>
          <Button variant="danger" size="md" block loading={busy} loadingLabel="Deleting…" onClick={()=>void deleteAll()}>Delete all private preferences</Button>
        </>
      )}
      <ScreenError message={error}/>
    </div>
  );
}