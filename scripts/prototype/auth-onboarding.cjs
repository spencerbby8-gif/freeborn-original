// Browser interaction regression only: intercepted fixture auth/APIs, not hosted signup acceptance.
const {chromium}=require('playwright');
const {hasFixtureOrigin}=require('./fixture-preflight.cjs');
const fs=require('node:fs/promises');
const base=process.env.FREEBORN_UI_BASE_URL||'http://127.0.0.1:3003';
const output=process.env.FREEBORN_UI_OUTPUT||'scripts/prototype/.shots/auth-onboarding';
if(!['localhost','127.0.0.1'].includes(new URL(base).hostname))throw Error('Local server only');
const id='f5166a7e-1480-40a5-a770-146fb8cfd007',peer='f5166a7e-1480-40a5-a770-146fb8cfd008';
const user={id,email:'fixture@example.test',aud:'authenticated',role:'authenticated',app_metadata:{},user_metadata:{}};
function session(){return {access_token:Buffer.from(JSON.stringify({alg:'HS256',typ:'JWT'})).toString('base64url')+'.'+Buffer.from(JSON.stringify({sub:id,aud:'authenticated',role:'authenticated',exp:Math.floor(Date.now()/1000)+3600})).toString('base64url')+'.fixture',refresh_token:'fixture',token_type:'bearer',expires_at:Math.floor(Date.now()/1000)+3600,expires_in:3600,user};}
const deck={id:peer,name:'Aria',age:27,city:'Brooklyn',occupation:'Designer',headline:'A curious mind and a kind heart.',traits:['Hiking'],photo:'/images/prototype/welcome.jpg',photos:['/images/prototype/welcome.jpg'],verified:true,presence:'today',distanceKm:10,isNew:true,relationshipGoals:['life_partner'],values:['Health autonomy'],lifestyle:['Natural living'],interests:['Hiking']};
const draft={display_name:'Taylor',birth_date:'1998-01-02',gender:'woman',city:'Brooklyn',region:'New York',relationship_goals:['long_term'],values:['Health autonomy'],bio:'I love long walks, thoughtful conversations and good coffee.',interests:['Hiking','Coffee','Reading'],lifestyle_preferences:['Natural living'],photos:[]};
const waitFor=async(fn,timeout=8000)=>{const t0=Date.now();for(;;){if(fn())return;if(Date.now()-t0>timeout)throw new Error('waitFor timed out');await new Promise(r=>setTimeout(r,50));}};
(async()=>{
 const html=await (await fetch(base+'/auth')).text();
 const paths=[...new Set([...html.matchAll(/<script\b[^>]*src="([^"]+)"/g)].map(m=>m[1]).filter(p=>p.startsWith('/_next/')))];
 const sources=await Promise.all(paths.map(async p=>(await fetch(base+p)).text()));
 if(!hasFixtureOrigin(sources))throw Error('Build an isolated fixture app; never run fake sessions against real auth.');
  const browser=await chromium.launch({headless:process.env.FREEBORN_HEADED!=='1',args:['--no-sandbox']});
 const results={scope:'Local browser with intercepted fixture auth/APIs. No hosted signup, inbox, RLS or physical-device claim.',checks:[],captures:[],errors:[]};
 for(const viewport of [{width:393,height:852},{width:1440,height:1000}]){
  const ctx=await browser.newContext({viewport,reducedMotion:'reduce'});
  await ctx.addInitScript(s=>{localStorage.setItem('sb-fixture-auth-token',JSON.stringify(s));sessionStorage.setItem('fb-security-checked',String(Date.now()));},session());
  // Records how every /api/settings fetch was issued so tests can assert the
  // keepalive guarantee on a request that is already in flight. Mirrored into
  // sessionStorage because completing onboarding lands on a new document.
  await ctx.addInitScript(()=>{try{window.__fbSettingsFetchFlags=JSON.parse(sessionStorage.getItem('fb-settings-fetch-flags')||'[]');}catch{window.__fbSettingsFetchFlags=[];}const orig=window.fetch;window.fetch=function(input,init){try{const url=typeof input==='string'?input:(input&&input.url)||'';if(url.indexOf('/api/settings')!==-1){const entry={method:(init&&init.method)||'GET',keepalive:Boolean(init&&init.keepalive)};window.__fbSettingsFetchFlags.push(entry);sessionStorage.setItem('fb-settings-fetch-flags',JSON.stringify(window.__fbSettingsFetchFlags));}}catch{}return orig.call(window,input,init);};});
   let profileStatus=200,deckMode='members',step='welcome',stepDraft=structuredClone(draft),verifyInvalid=true,signupMode='new',settingsState={filterValues:{},nonNegotiables:[]};
   let onboardingBehavior={kind:'ok'},releaseOnboarding=null;
  /* POST /api/settings behavior for the A9 edge checks:
     ok        — apply the write (default)
     hold      — park the request until the test releases it (in-flight window)
     reject    — respond 400 (non-retryable failure)
     fail500-once — 500 on the first arrival, then ok (built-in retry path)
     `after` applies to a held request once released. The behavior is captured
     when the request ARRIVES, so mutating it later cannot change an
     already-parked write. */
  let settingsBehavior={kind:'ok'},releaseHeld=null;
  const writes=[];
  await ctx.routeWebSocket('wss://fixture.supabase.co/**',ws=>{ws.onMessage(()=>{});});
  await ctx.route('https://fixture.supabase.co/**',async r=>{
   const req=r.request(),p=new URL(req.url()).pathname;let data=user,status=200;
   if(req.method()==='POST'){if(p.endsWith('/signup')){if(signupMode==='duplicate-error'){status=422;data={code:'user_already_exists',msg:'User already registered'};}else data={user:{...user,identities:signupMode==='duplicate-obfuscated'?[]:[{id:'fixture-email-identity',provider:'email',user_id:user.id}]},session:null};}else if(p.endsWith('/verify')){if(verifyInvalid){status=403;data={msg:'Token has expired or is invalid',error_code:'otp_expired'};}else data={...session(),user};}else data={};}
   await r.fulfill({status,json:data,headers:{'access-control-allow-origin':'*'}});
  });
  await ctx.route(base+'/api/**',async r=>{
   const req=r.request(),p=new URL(req.url()).pathname;let data={ok:true},status=200,heldRequest=false;
   if(req.method()==='POST'){let body={};try{body=req.postDataJSON()}catch{}writes.push({p,body,auth:!!req.headers().authorization});if(p==='/api/onboarding'){
      if(body.autosave===true){
       const b=onboardingBehavior;
       if(b.kind==='hold'){heldRequest=true;await new Promise(res=>{releaseOnboarding=res;});}
       if((b.kind==='fail500-once'&&!b.used)||b.after==='fail500'){b.used=true;status=500;data={error:'Draft save failed. Try again.'};}
      }
      /* A rejected write must not mutate the fixture's server-side draft. */
      if(status===200)Object.assign(stepDraft,body.patch);
     }if(p==='/api/settings'&&body?.discovery){const b=settingsBehavior;if(b.kind==='hold'){heldRequest=true;await new Promise(res=>{releaseHeld=res;});}if(b.kind==='reject'||b.after==='reject'){status=400;data={error:'Settings are unavailable right now.'};}else if(b.kind==='fail500-once'&&!b.used){b.used=true;status=500;data={error:'Upstream trouble. Try again.'};}else{if(body.discovery.filterValues!==undefined)settingsState.filterValues=body.discovery.filterValues;if(body.discovery.nonNegotiables!==undefined)settingsState.nonNegotiables=body.discovery.nonNegotiables;}}}
   else if(p==='/api/onboarding/state')data={completed:false,initialStep:step,draft:stepDraft};
   else if(p==='/api/settings')data={profile:{relationshipGoals:['long_term'],interests:[],displayName:'Taylor'},discovery:{relationshipIntents:['long_term'],ageMin:21,ageMax:40,distanceKm:80,showGenders:[],photosRequired:true,filterValues:settingsState.filterValues,nonNegotiables:settingsState.nonNegotiables},privacy:{},notifications:{},account:{}};
   else if(p==='/api/profiles'){status=profileStatus;data=status===200?{profiles:deckMode==='empty'?[]:[{...deck,id:peer}]}:{error:status===401?'Not signed in.':'We couldn’t load profiles right now. Please try again.'};}
   else if(p==='/api/profile/me')data={profile:{id,displayName:'Taylor',age:28,city:'Brooklyn',bio:draft.bio,photos:[],interests:[],values:[],relationshipGoals:[]}};
   else if(p.startsWith('/api/profile/')){status=profileStatus;data=status===200?{profile:{id,name:'Taylor',city:'Brooklyn',bio:draft.bio,photos:[],interests:[],values:[],relationshipGoals:[],lifestyle:[],drinking:'',language:''}}:{error:'Not signed in.'};}
   else if(p==='/api/verification')data={verified:true,status:'approved'};
   else if(p==='/api/chat/matches')data={matches:[]};
   else if(p==='/api/chat/requests')data={incoming:[],outgoing:[]};
   else if(p==='/api/notifications')data={notifications:[]};
   else if(p==='/api/likes')data={liked:[],likedYou:[]};
   try{await r.fulfill({status,json:data});}catch(e){if(!heldRequest)throw e;} // a held write released after its page went away may be unfillable; its state already landed
  });
  const page=await ctx.newPage();page.setDefaultTimeout(9000);page.on('pageerror',e=>results.errors.push(e.message));
  const dir=`${output}/${viewport.width}x${viewport.height}`;await fs.mkdir(dir,{recursive:true});
  const check=async(name,fn)=>{try{await fn();results.checks.push({viewport,name,ok:true});console.log('PASS',viewport.width,name);}catch(e){results.checks.push({viewport,name,ok:false,error:e.message});console.error('FAIL',viewport.width,name,e.message);}};
  const capture=async name=>{await page.screenshot({path:`${dir}/${name}.png`,animations:'disabled'});results.captures.push({viewport,name});};
  await check('Every selectable is an explicit option control, including all About fields',async()=>{
   step='bio';await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
   if(await page.locator('datalist').count())throw Error('Keyboard datalist remains');
   for(const [name,min,value] of [['Occupation',60,'Electrician'],['Education',10,"Master's degree"],['Language',50,'Nigerian Pidgin'],['Faith & beliefs',25,'African traditional religion']]){
    const field=page.getByLabel(name,{exact:true});if(await field.locator('option').count()<min)throw Error(name+' lacks options');await field.selectOption({label:value});
   }
   await page.getByLabel('Occupation',{exact:true}).selectOption('__custom__');await page.getByLabel('Occupation — your own answer',{exact:true}).fill('Marine engineer');
   const n=writes.length;await page.getByRole('button',{name:'Continue',exact:true}).click();await page.locator('[data-onboarding-step="6"]').waitFor();
   const patch=writes.slice(n).find(w=>w.p==='/api/onboarding')?.body.patch;if(patch?.occupation!=='Marine engineer'||patch.religion!=='African traditional religion'||patch.language!=='Nigerian Pidgin')throw Error('Selections not saved');await capture('explicit-options-saved');
  });
  await check('Every forward step resets the real scrollport to the top and focuses its heading',async()=>{
   step='welcome';stepDraft=structuredClone(draft);await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
   for(let i=1;i<7;i++){
    await page.locator(`[data-onboarding-step="${i}"]`).waitFor();
    const submit=page.locator('.fb-step-shell button[type=submit]');await submit.scrollIntoViewIfNeeded();await submit.click();await page.locator(`[data-onboarding-step="${i+1}"]`).waitFor();
    const state=await page.locator('.fb-step-shell').evaluate(el=>({top:el.closest('.fb-content').scrollTop,focus:document.activeElement===el.querySelector('h1'),overflow:el.scrollWidth>el.clientWidth+1}));
    if(state.top>1||!state.focus||state.overflow)throw Error('Step '+(i+1)+' '+JSON.stringify(state));
   }await capture('step-seven-top');
   await page.getByRole('button',{name:'Back',exact:true}).click();await page.locator('[data-onboarding-step="6"]').waitFor();if(await page.locator('.fb-content').evaluate(e=>e.scrollTop)>1)throw Error('Back retained scroll');
  });
  await check('A3: mid-screen picks autosave once with autosave:true, never advance, and survive reload',async()=>{
   // Audit A3 (red→green): choices made before Continue must persist — one
   // coalesced PATCH tagged autosave:true, the authoritative Continue save
   // untagged, and a reload rehydrates the picks from the server draft.
   step='interests';stepDraft=structuredClone(draft);
   await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
   const group=()=>page.locator('fieldset.setup-chip-group').filter({has:page.locator('legend.setup-label',{hasText:/^Interests/})});
   await group().locator('button.setup-chip[aria-pressed="false"]').first().waitFor();
   const before=writes.length;
   const labels=[];
   for(let i=0;i<2;i++){const chip=group().locator('button.setup-chip[aria-pressed="false"]').first();labels.push((await chip.innerText()).trim());await chip.click();}
   await page.waitForTimeout(900);
   const posts=writes.slice(before).filter(w=>w.p==='/api/onboarding');
   if(posts.length!==1)throw Error('expected one coalesced autosave, got '+posts.length+': '+JSON.stringify(posts.map(w=>w.body)));
   const body=posts[0].body;
   if(body.autosave!==true)throw Error('autosave flag missing: '+JSON.stringify(body));
   if(body.step!=='interests')throw Error('autosave step wrong: '+body.step);
   if(!Array.isArray(body.patch?.interests)||body.patch.interests.length!==5||!labels.every(l=>body.patch.interests.includes(l)))throw Error('picks missing from patch: '+JSON.stringify(body.patch));
   if(!posts[0].auth)throw Error('autosave missing bearer');
   if(await group().locator('button.setup-chip[aria-pressed="true"]').count()!==5)throw Error('screen lost picks before reload');
   await capture('a3-autosave-queued');
   await page.reload({waitUntil:'networkidle'});
   await group().locator('button.setup-chip[aria-pressed="true"]').first().waitFor();
   if(await group().locator('button.setup-chip[aria-pressed="true"]').count()!==5)throw Error('reload did not restore the picks');
   await capture('a3-autosave-reload');
   // Continue stays the authoritative, untagged save of the same state.
   const n2=writes.length;
   await page.getByRole('button',{name:'Continue',exact:true}).click();
   await page.locator('[data-onboarding-step="7"]').waitFor();
   const cont=writes.slice(n2).find(w=>w.p==='/api/onboarding');
   if(!cont)throw Error('Continue never saved');
   if(cont.body.autosave!==undefined)throw Error('Continue must not be an autosave: '+JSON.stringify(cont.body));
   if(cont.body.step!=='interests'||cont.body.patch?.interests?.length!==5)throw Error('Continue patch wrong: '+JSON.stringify(cont.body));
   // Leave a step-6 entry on the history top: the next check's browser-Back
   // pops back to "Find your kind of people." exactly as before this check.
   await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
    await page.locator('[data-onboarding-step="6"]').waitFor();
   });
  await check('A4: a hand-typed city after GPS saves manual provenance with null coordinates',async()=>{
   // Audit A4 (red→green): after "Use my location", typing a city by hand
   // must end GPS provenance — source flips to manual with null coordinates
   // in both the debounced autosave and the authoritative Continue save, and
   // the "Detected:" banner must not keep claiming the geocoded city.
   step='location';stepDraft=structuredClone(draft);
   await ctx.grantPermissions(['geolocation']);
   await ctx.setGeolocation({latitude:4.8156,longitude:7.0436,accuracy:15});
   await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
   await page.locator('[data-onboarding-step="3"]').waitFor();
   const before=writes.length;
   await page.locator('button.option-card').filter({hasText:'Use my location'}).click();
   await page.locator('button.option-card').filter({hasText:'Location captured'}).waitFor({timeout:25000});
   await page.waitForTimeout(900);
   const gpsPosts=writes.slice(before).filter(w=>w.p==='/api/onboarding');
   if(!gpsPosts.length||gpsPosts[gpsPosts.length-1].body?.patch?.location_source!=='gps')throw Error('expected a gps-labelled autosave after capture: '+JSON.stringify(gpsPosts.map(w=>w.body)));
   await page.locator('input[name="city"]').fill('Bonny');
   await page.waitForTimeout(900);
   const after=writes.slice(before).filter(w=>w.p==='/api/onboarding');
   const manual=after[after.length-1];
   if(!manual||manual.body?.autosave!==true)throw Error('expected a debounced autosave after typing: '+JSON.stringify(after.map(w=>w.body)));
   if(manual.body.patch?.location_source!=='manual'||manual.body.patch?.latitude!==null||manual.body.patch?.longitude!==null)
     throw Error('typed city kept gps provenance: '+JSON.stringify(manual.body));
   if(manual.body.patch?.city!=='Bonny')throw Error('typed city missing from patch: '+JSON.stringify(manual.body));
   if(await page.getByText(/Detected:/).count())throw Error('Detected banner still claims the geocoded city after a manual edit');
   const n2=writes.length;
   await page.getByRole('button',{name:'Continue',exact:true}).click();
   await page.locator('[data-onboarding-step="4"]').waitFor();
   const cont=writes.slice(n2).find(w=>w.p==='/api/onboarding');
   if(!cont||cont.body.autosave!==undefined)throw Error('expected the untagged Continue save: '+JSON.stringify(cont.body));
   if(cont.body.patch?.location_source!=='manual'||cont.body.patch?.latitude!==null||cont.body.patch?.longitude!==null)
     throw Error('Continue kept gps provenance: '+JSON.stringify(cont.body));
   await capture('a4-manual-provenance');
   // Leave a step-6 history entry on the top for the next check's browser-Back.
   step='interests';
   await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
   await page.locator('[data-onboarding-step="6"]').waitFor();
  });
  await check('A6: the min-3 interests rule is visible live, not only after Continue',async()=>{
   // Audit A6 (red→green): at 2 selected, nothing may mention the minimum
   // until Continue is pressed on the old build; the fix states it live
   // (rule line + emphasised counter) and Continue still guards.
   step='interests';stepDraft=structuredClone(draft);
   await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
   await page.locator('[data-onboarding-step="6"]').waitFor();
   const group=()=>page.locator('fieldset.setup-chip-group').filter({has:page.locator('legend.setup-label',{hasText:/^Interests/})});
   // Baseline draft has 3 — drop to exactly 2.
   if(await group().locator('button.setup-chip[aria-pressed="true"]').count()!==3)throw Error('expected 3 baseline interests');
   await group().locator('button.setup-chip[aria-pressed="true"]').first().click();
   if(await group().locator('button.setup-chip[aria-pressed="true"]').count()!==2)throw Error('expected 2 selected after deselect');
   await group().getByText(/Pick at least 3 interests/i).waitFor({timeout:5000});
   const counter=await group().locator('legend span').innerText();
   if(!counter.includes('2/10'))throw Error('counter should show 2/10, got '+counter);
   const counterColor=await group().locator('legend span').evaluate(el=>getComputedStyle(el).color);
   if(!counterColor||counterColor==='')throw Error('counter has no computed colour');
   // Continue still guards the minimum (defence in depth).
   const before=writes.length;
   await page.getByRole('button',{name:'Continue',exact:true}).click();
   await page.locator('[data-onboarding-step="6"]').waitFor();
   if(await page.locator('[role="alert"]').filter({hasText:/at least three interests/i}).count()!==1)throw Error('submit guard missing');
   if(writes.slice(before).some(w=>w.p==='/api/onboarding'))throw Error('Continue saved with 2 interests');
   // Meet the minimum — the live rule clears and Continue advances.
   await group().locator('button.setup-chip[aria-pressed="false"]').first().click();
   if(await group().getByText(/Pick at least 3 interests/i).count())throw Error('live rule did not clear at 3 selected');
   await page.getByRole('button',{name:'Continue',exact:true}).click();
   await page.locator('[data-onboarding-step="7"]').waitFor();
   await capture('a6-live-min-rule');
   // Leave a step-6 history entry on the top for the next check's browser-Back.
   step='interests';
   await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
   await page.locator('[data-onboarding-step="6"]').waitFor();
  });
   await check('A3: immediate pagehide flushes the debounce and an empty interest set stays empty',async()=>{
    step='interests';stepDraft=structuredClone(draft);onboardingBehavior={kind:'ok'};
    await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
    const group=()=>page.locator('fieldset.setup-chip-group').filter({has:page.locator('legend.setup-label',{hasText:/^Interests/})});
    const before=writes.length;
    await group().locator('button.setup-chip[aria-pressed="false"]').first().click();
    // No 700ms wait: pagehide must synchronously start the merged keepalive
    // write. Waiting for the intercepted request AFTER that signal avoids a
    // Chromium route-interception/unload race, not a debounce race.
    await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
    await waitFor(()=>writes.slice(before).some(w=>w.p==='/api/onboarding'&&w.body?.autosave===true));
    await page.reload({waitUntil:'networkidle'});
    if(await group().locator('button.setup-chip[aria-pressed="true"]').count()!==4)throw Error('immediate reload lost the latest pick');
    while(await group().locator('button.setup-chip[aria-pressed="true"]').count())await group().locator('button.setup-chip[aria-pressed="true"]').first().click();
    await page.waitForTimeout(900);
    const saves=writes.slice(before).filter(w=>w.p==='/api/onboarding'&&w.body?.autosave===true);
    const clearing=saves[saves.length-1];
    if(!clearing||!Array.isArray(clearing.body.patch?.interests)||clearing.body.patch.interests.length!==0)throw Error('empty array was filtered out: '+JSON.stringify(saves.map(w=>w.body)));
    await page.reload({waitUntil:'networkidle'});
    if(await group().locator('button.setup-chip[aria-pressed="true"]').count()!==0)throw Error('reload resurrected cleared interests');
    await capture('a3-immediate-reload-and-clear');
   });
   await check('A3: one debounce merges different fields and preserves deliberate empty text',async()=>{
    step='bio';stepDraft={...structuredClone(draft),language:'English',occupation:'Designer'};onboardingBehavior={kind:'ok'};
    await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
    const before=writes.length;
    await page.getByLabel('Occupation',{exact:true}).selectOption({label:'Electrician'});
    await page.getByLabel('Language',{exact:true}).selectOption({label:'Nigerian Pidgin'});
    await page.getByLabel('Short bio',{exact:true}).fill('');
    await page.waitForTimeout(900);
    const posts=writes.slice(before).filter(w=>w.p==='/api/onboarding'&&w.body?.autosave===true);
    if(posts.length!==1)throw Error('mixed edits were not coalesced: '+JSON.stringify(posts.map(w=>w.body)));
    const patch=posts[0].body.patch;
    if(patch.occupation!=='Electrician'||patch.language!=='Nigerian Pidgin'||patch.bio!=='')throw Error('merged patch lost a field or empty text: '+JSON.stringify(patch));
    await page.reload({waitUntil:'networkidle'});
    if(await page.getByLabel('Short bio',{exact:true}).inputValue()!=='')throw Error('empty bio was resurrected');
    if(await page.getByLabel('Occupation',{exact:true}).inputValue()!=='Electrician')throw Error('occupation was not restored');
    if(await page.getByLabel('Language',{exact:true}).inputValue()!=='Nigerian Pidgin')throw Error('language was not restored');
    await capture('a3-merged-fields-and-empty-text');
   });
   await check('A3: HTTP 500 is visible and never mutates the draft; authoritative Continue recovers',async()=>{
    step='interests';stepDraft=structuredClone(draft);onboardingBehavior={kind:'fail500-once'};
    await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
    const group=()=>page.locator('fieldset.setup-chip-group').filter({has:page.locator('legend.setup-label',{hasText:/^Interests/})});
    await group().locator('button.setup-chip[aria-pressed="false"]').first().click();
    await page.getByText('Draft not saved',{exact:true}).waitFor({timeout:9000});
    if(stepDraft.interests.length!==3)throw Error('failed autosave mutated fixture server state');
    onboardingBehavior={kind:'ok'};
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.locator('[data-onboarding-step="7"]').waitFor();
    if(stepDraft.interests.length!==4)throw Error('Continue did not recover the complete step');
    await capture('a3-http-failure-and-retry');
   });
   await check('A3: Continue locks edits before draining an in-flight autosave',async()=>{
    step='interests';stepDraft=structuredClone(draft);onboardingBehavior={kind:'hold'};
    await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
    const group=()=>page.locator('fieldset.setup-chip-group').filter({has:page.locator('legend.setup-label',{hasText:/^Interests/})});
    const before=writes.length;
    await group().locator('button.setup-chip[aria-pressed="false"]').first().click();
    await waitFor(()=>releaseOnboarding);
    await page.getByRole('button',{name:'Continue',exact:true}).click();
    await page.getByRole('button',{name:'Saving…',exact:true}).waitFor();
    // Simulate a click landing during the drain. It must not enqueue a second
    // autosave or replace the authoritative request's state.
    await group().locator('button.setup-chip[aria-pressed="false"]').first().evaluate(el=>el.click());
    await page.waitForTimeout(800);
    if(writes.slice(before).filter(w=>w.p==='/api/onboarding'&&w.body?.autosave===true).length!==1)throw Error('edit during Continue queued another autosave');
    releaseOnboarding();onboardingBehavior={kind:'ok'};
    await page.locator('[data-onboarding-step="7"]').waitFor();
    const writesForStep=writes.slice(before).filter(w=>w.p==='/api/onboarding');
    if(writesForStep.filter(w=>w.body?.autosave===true).length!==1||writesForStep.filter(w=>w.body?.autosave===undefined).length!==1)throw Error('Continue/autosave sequence duplicated: '+JSON.stringify(writesForStep.map(w=>w.body)));
    await capture('a3-continue-locks-drain');
   });
   await check('Step 8 selections autosave once, survive reload and Back/Forward, and never touch browser storage',async()=>{
    // Back/Forward requires an Interests entry immediately before the gate.
    // Seed it here rather than depending on whichever earlier audit case ran last.
    step='interests';stepDraft=structuredClone(draft);
    await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
    await page.locator('[data-onboarding-step="6"]').waitFor();
    step='values';settingsState={filterValues:{},nonNegotiables:[]};
   await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
   await page.getByRole('heading',{name:'What matters most?'}).waitFor();
   const before=writes.length;
   const fieldsets=page.locator('fieldset.new-fieldset');
   for(let i=0;i<3;i++){const fs=fieldsets.nth(i);await fs.locator('.interest-chips button').first().click();await fs.getByRole('switch').click();}
   await page.getByText('3/3 must-match').waitFor();
   // Debounced coalescing: rapid picks become EXACTLY one authenticated settings
   // write, and nothing advances the flow before Continue.
   await page.waitForTimeout(900);
   const phase=writes.slice(before).filter(w=>w.p==='/api/settings');
   if(phase.length!==1)throw Error('Expected one coalesced autosave, got '+phase.length+': '+JSON.stringify(phase.map(w=>w.body)));
   if(!phase[0].auth)throw Error('Autosave missing bearer');
   const disc=phase[0].body?.discovery;
   if(!disc||!Array.isArray(disc.nonNegotiables)||disc.nonNegotiables.length!==3||Object.keys(disc.filterValues??{}).length!==3)throw Error('Autosave body wrong: '+JSON.stringify(phase[0].body));
   if(writes.slice(before).some(w=>w.p==='/api/onboarding'))throw Error('Autosave advanced the flow');
   // Standing privacy ruling: selection data may reveal health/religion — it
   // must exist ONLY in the authenticated settings row, never browser storage.
   const stored=await page.evaluate(()=>JSON.stringify({local:localStorage,session:sessionStorage}));
   if(/vegetarian|vegan|omnivore|pescatarian|must-match|nonNegotiables/i.test(stored))throw Error('Selections leaked into browser storage');
   // Recovery 1: reload rehydrates from GET /api/settings.
   await page.reload({waitUntil:'networkidle'});
   await page.getByRole('heading',{name:'What matters most?'}).waitFor();
   await page.getByText('3/3 must-match').waitFor();
   if(await page.locator('[role=switch][aria-checked=true]').count()!==3)throw Error('Reload did not restore the three must-matches');
   // Recovery 2: browser Back to the previous step, Forward back to the gate
   // (popstate remount — the Back BUTTON would pushState and empty the stack).
   await page.goBack({waitUntil:'domcontentloaded'});
   await page.getByRole('heading',{name:'Find your kind of people.'}).waitFor();
   await page.goForward();
   await page.getByRole('heading',{name:'What matters most?'}).waitFor();
   await page.getByText('3/3 must-match').waitFor();
   if(await page.locator('[role=switch][aria-checked=true]').count()!==3)throw Error('Back/Forward lost the gate state');
   // Recovery 3: navigation away to the app, then a fresh return to the gate.
   await page.goto(base+'/app',{waitUntil:'networkidle'});
   await page.goto(base+'/onboarding?step=values',{waitUntil:'networkidle'});
   await page.getByRole('heading',{name:'What matters most?'}).waitFor();
   await page.getByText('3/3 must-match').waitFor();
   // Continue must not duplicate the settings write: the state on screen is
   // already the persisted state, so the serialized flush is a no-op.
   const settled=writes.filter(w=>w.p==='/api/settings').length;
   await page.getByRole('button',{name:'Continue',exact:true}).click();
   await page.waitForURL(/\/app\/settings\/welcome$/,{timeout:8000});
   if(writes.filter(w=>w.p==='/api/settings').length!==settled)throw Error('Continue duplicated the settings write');
   if(!writes.some(w=>w.p==='/api/onboarding'&&w.body?.step==='values'))throw Error('Continue never saved the values resume point');
   await capture('step8-autosave-recovered');
  });
  await check('Continue stays blocked while the latest autosave is pending or failed, then retries without duplicate writes',async()=>{
   step='values';settingsState={filterValues:{},nonNegotiables:[]};settingsBehavior={kind:'hold',after:'reject'};
   await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
   await page.getByRole('heading',{name:'What matters most?'}).waitFor();
   const before=writes.length;
   const fieldsets=page.locator('fieldset.new-fieldset');
   for(let i=0;i<3;i++){const fs=fieldsets.nth(i);await fs.locator('.interest-chips button').first().click();await fs.getByRole('switch').click();}
   await page.getByText('3/3 must-match').waitFor();
   // The debounced autosave is now in flight — parked by the route.
   await waitFor(()=>writes.slice(before).some(w=>w.p==='/api/settings'));
   let flags=await page.evaluate(()=>window.__fbSettingsFetchFlags||[]);
   if(!flags.some(f=>f.method==='POST'&&f.keepalive))throw Error('settings POST issued without keepalive: '+JSON.stringify(flags));
   // Continue while that write is still pending.
   await page.getByRole('button',{name:'Continue',exact:true}).click();
   await waitFor(()=>writes.slice(before).some(w=>w.p==='/api/profile/me'));
   // Release the parked write as a failure: flush must surface it, never swallow it.
   releaseHeld();settingsBehavior={kind:'fail500-once'};
   await page.getByRole('alert').filter({hasText:'Settings are unavailable right now.'}).waitFor();
   if(await page.locator('[data-onboarding-step=\"8\"]').count()!==1)throw Error('failed save left the gate');
   if(writes.slice(before).some(w=>w.p==='/api/onboarding'))throw Error('failed save advanced the flow');
   if(writes.slice(before).filter(w=>w.p==='/api/settings').length!==1)throw Error('expected exactly the one failed settings write');
   await capture('step8-failed-save-blocked');
   // Recovery: Continue retries the re-dirtied state — the next attempt takes
   // the built-in500-retry path and then succeeds, with no extra write.
   await page.getByRole('button',{name:'Continue',exact:true}).click();
   await page.waitForURL(/\/app\/settings\/welcome$/,{timeout:9000});
   await page.waitForTimeout(600);
   const settingsPosts=writes.slice(before).filter(w=>w.p==='/api/settings');
   if(settingsPosts.length!==3)throw Error('expected failed400 + failed500 + success = 3 settings posts, got '+settingsPosts.length+': '+JSON.stringify(settingsPosts));
   if(!writes.slice(before).some(w=>w.p==='/api/onboarding'&&w.body?.step==='values'))throw Error('retry never saved the values resume point');
   flags=await page.evaluate(()=>window.__fbSettingsFetchFlags||[]);
   const posts=flags.filter(f=>f.method==='POST');
   if(posts.length<3||posts.some(f=>!f.keepalive))throw Error('a settings POST lost keepalive: '+JSON.stringify(posts));
  });
  await check('Exit during an in-flight autosave keeps the single write (keepalive) and recovers after reload',async()=>{
   step='values';settingsState={filterValues:{},nonNegotiables:[]};settingsBehavior={kind:'hold',after:'ok'};
   await page.goto(base+'/onboarding',{waitUntil:'networkidle'});
   await page.getByRole('heading',{name:'What matters most?'}).waitFor();
   const before=writes.length;
   await page.locator('fieldset.new-fieldset').first().locator('.interest-chips button').first().click();
   // One pick → the debounced autosave starts and is parked in flight.
   await waitFor(()=>writes.slice(before).some(w=>w.p==='/api/settings'));
   const inflight=(await page.evaluate(()=>window.__fbSettingsFetchFlags||[])).filter(f=>f.method==='POST');
   if(!inflight.length||!inflight[inflight.length-1].keepalive)throw Error('in-flight settings POST is not keepalive: '+JSON.stringify(inflight));
   // (a) pagehide — tab close/refresh semantics must not re-send the write.
   await page.evaluate(()=>window.dispatchEvent(new Event('pagehide')));
   // (b) real unmount — flow Back tears the gate down while the POST is pending.
   await page.getByRole('button',{name:'Back',exact:true}).click();
   await page.locator('[data-onboarding-step=\"7\"]').waitFor();
   if(writes.slice(before).filter(w=>w.p==='/api/settings').length!==1)throw Error('exit duplicated the in-flight write');
   // (c) navigation away — a fresh document loads while the POST is still pending.
   await page.goto(base+'/app',{waitUntil:'networkidle'});
   if(writes.slice(before).filter(w=>w.p==='/api/settings').length!==1)throw Error('navigation duplicated the in-flight write');
   // Release: the already-started keepalive request completes server-side.
   releaseHeld();
   await waitFor(()=>Object.keys(settingsState.filterValues||{}).length>0);
   // Recovery after reload: a fresh load hydrates the pick the exit preserved.
   await page.goto(base+'/onboarding?step=values',{waitUntil:'networkidle'});
   await page.getByRole('heading',{name:'What matters most?'}).waitFor();
   await page.locator('fieldset.new-fieldset').first().locator('.interest-chips [aria-pressed=\"true\"]').waitFor();
   if(writes.slice(before).filter(w=>w.p==='/api/settings').length!==1)throw Error('recovery issued another settings write');
   const stored=await page.evaluate(()=>JSON.stringify({local:localStorage,session:sessionStorage}));
   if(/vegetarian|vegan|omnivore|pescatarian|must-match|nonNegotiables/i.test(stored))throw Error('selections leaked into browser storage');
   await capture('step8-exit-inflight-recovered');
  });
  await check('401 and 503 discovery errors never claim an exhausted deck; retry recovers',async()=>{
   for(const code of [401,503]){profileStatus=code;await page.goto(base+'/app',{waitUntil:'networkidle'});await page.getByRole('alert').filter({hasText:code===401?'Not signed in.':'couldn’t load profiles'}).waitFor();if(await page.getByText('That’s everyone for now.',{exact:true}).count()||await page.getByRole('button',{name:'Reset deck',exact:true}).count())throw Error('Failure presented as empty deck');await capture('deck-error-'+code);}
   profileStatus=200;await page.getByRole('button',{name:'Try again',exact:true}).click();await page.locator('.deck .profile-card').waitFor();await capture('deck-recovered');
  });
  await check('A genuine successful empty response still displays the honest empty deck',async()=>{
   deckMode='empty';await page.goto(base+'/app',{waitUntil:'networkidle'});await page.getByText('That’s everyone for now.',{exact:true}).waitFor();await capture('genuine-empty-deck');deckMode='members';
  });
  await check('Own-profile eye sends bearer authentication and displays the current profile',async()=>{
   profileStatus=200;let detailAuth=false;page.on('request',r=>{if(new URL(r.url()).pathname==='/api/profile/'+id)detailAuth=!!r.headers().authorization;});await page.goto(base+'/app/profile',{waitUntil:'networkidle'});await page.getByRole('button',{name:'View profile',exact:true}).click();await page.locator('.fb-detail-overlay .pd-name').filter({hasText:'Taylor'}).waitFor();if(!detailAuth)throw Error('Profile preview omitted bearer');await capture('own-profile-preview');
  });
  await check('Filter tip points to the flame beside profile values, not notifications; dismissal persists for the session',async()=>{
   await page.goto(base+'/app',{waitUntil:'networkidle'});await page.evaluate(()=>sessionStorage.removeItem('fb-discovery-filter-tip-v1'));await page.reload({waitUntil:'networkidle'});
   const tip=page.getByRole('note',{name:'Filter button tip'});await tip.waitFor();
   const filter=page.locator('.intent-chips').getByRole('button',{name:'Discovery filters',exact:true});
   if(await page.locator('.intent-chips .chip-rose,.intent-chips .chip-rose-dim').count()!==3)throw Error('Tip not beside member values/lifestyle chips');
   if(await page.getByRole('navigation',{name:'Main navigation'}).getByRole('link').count()!==4)throw Error('Four-tab navigation changed');
   const desc=await filter.getAttribute('aria-describedby');if(!desc||await tip.locator('[id]').getAttribute('id')!==desc)throw Error('Tip not attached to filter');
   if(await page.locator('.disc-head [aria-describedby]').count())throw Error('Tip attached to notifications');
   const bounds=await tip.boundingBox();if(bounds.x<0||bounds.x+bounds.width>viewport.width)throw Error('Tip overflows viewport');
   const like=page.getByRole('button',{name:'Like Aria',exact:true});const cardBox=await like.boundingBox();if(bounds.x<cardBox.x+cardBox.width&&bounds.x+bounds.width>cardBox.x&&bounds.y<cardBox.y+cardBox.height&&bounds.y+bounds.height>cardBox.y)throw Error('Tip covers the like action');await like.scrollIntoViewIfNeeded();if(!await like.evaluate(el=>{const r=el.getBoundingClientRect(),hit=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return !!hit&&(hit===el||el.contains(hit))}))throw Error('Tip or another layer intercepts like');
   await capture('filter-tip');await page.getByRole('button',{name:'Dismiss filter tip'}).click();await page.reload({waitUntil:'networkidle'});if(await tip.count())throw Error('Dismissal not retained');
   await filter.click();await page.getByRole('dialog',{name:'Discovery filters',exact:true}).waitFor();await page.getByRole('button',{name:'Close filters',exact:true}).click();
  });
  for(const duplicate of ['duplicate-obfuscated','duplicate-error'])await check('Existing signup '+duplicate+' directs to log in without OTP or onboarding',async()=>{
   signupMode=duplicate;await page.evaluate(()=>localStorage.clear());await page.goto(base+'/auth?mode=sign-up',{waitUntil:'networkidle'});
   await page.getByLabel('Email address',{exact:true}).fill('existing@example.test');await page.locator('input[name=password]').fill('Fixture-Password-2026!');
   const previous=writes.length;await page.getByRole('button',{name:'Continue',exact:true}).click();
   await page.locator('form').getByText('An account already exists for this email. Log in instead, or reset your password.',{exact:true}).waitFor();
   if(await page.getByRole('region',{name:'Verify your email'}).count()||new URL(page.url()).pathname!=='/auth')throw Error('Duplicate entered verification/onboarding');
   if(await page.getByLabel('Email address',{exact:true}).inputValue()!=='existing@example.test'||await page.locator('input[name=password]').inputValue()!=='')throw Error('Email/password transition unsafe');
   if(writes.slice(previous).some(w=>w.p==='/api/onboarding'))throw Error('Duplicate wrote onboarding');await capture(duplicate+'-log-in');signupMode='new';
  });
  await check('Email-code Continue spans its form and is centered; invalid then valid OTP works',async()=>{
   await page.evaluate(()=>localStorage.clear());await page.goto(base+'/auth?mode=sign-up',{waitUntil:'networkidle'});await page.getByLabel('Email address',{exact:true}).fill('fixture@example.test');await page.locator('input[name=password]').fill('Fixture-Password-2026!');await page.getByRole('button',{name:'Continue',exact:true}).click();await page.getByRole('region',{name:'Verify your email'}).waitFor();
   const d=await page.locator('.email-code-form').evaluate(form=>{const a=form.getBoundingClientRect(),b=form.querySelector('button[type=submit]').getBoundingClientRect();return{width:Math.abs(a.width-b.width),center:Math.abs(a.x+a.width/2-b.x-b.width/2)}});if(d.width>1||d.center>1)throw Error(JSON.stringify(d));await capture('email-code-full-width');
   await page.getByLabel('Email confirmation code',{exact:true}).fill('123456');await page.getByRole('button',{name:'Confirm and continue',exact:true}).click();await page.locator('#email-code-error p').waitFor();verifyInvalid=false;step='welcome';await page.getByRole('button',{name:'Confirm and continue',exact:true}).click();await page.waitForURL(base+'/onboarding');
  });
  await ctx.close();
 }
 await browser.close();await fs.mkdir(output,{recursive:true});await fs.writeFile(`${output}/results.json`,JSON.stringify(results,null,2));const failures=results.checks.filter(c=>!c.ok);console.log(JSON.stringify({checks:results.checks.length,failed:failures.length,captures:results.captures.length,pageErrors:results.errors.length}));if(failures.length||results.errors.length)process.exitCode=1;
})().catch(e=>{console.error(e);process.exitCode=1;});
