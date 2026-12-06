// Local-only GPS/location recovery matrix for onboarding LocationStep and the
// Discovery deck: permission denied, unavailable, timeout, delayed response,
// no-callback hang (watchdog), successful acquisition, reverse-geocoding
// failure, server rejection, rate limiting, missing saved city, manual entry
// and saved-city recovery. Geolocation is a deterministic browser stub that
// delegates to the native implementation only in 'native' mode; APIs are
// intercepted. No hosted service, no RLS, no physical-device acceptance.
const { chromium } = require('playwright');
const { hasFixtureOrigin } = require('./fixture-preflight.cjs');
const fs = require('node:fs/promises');
const base = process.env.FREEBORN_UI_BASE_URL || 'http://127.0.0.1:3000';
const output = process.env.FREEBORN_UI_OUTPUT || 'scripts/prototype/.shots/location-recovery';
if (!['localhost', '127.0.0.1'].includes(new URL(base).hostname)) throw Error('Local server only');
const id = 'f5166a7e-1480-40a5-a770-146fb8cfd012', peer = 'f5166a7e-1480-40a5-a770-146fb8cfd013';
const user = { id, email: 'location@example.test', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
function session() {
  return {
    access_token: Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url') + '.' +
      Buffer.from(JSON.stringify({ sub: id, aud: 'authenticated', role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url') + '.fixture',
    refresh_token: 'fixture', token_type: 'bearer', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, user,
  };
}
const deck = { id: peer, name: 'Aria', age: 27, city: 'Warri', occupation: 'Designer', headline: 'A curious mind.', traits: ['Hiking'], photo: '/images/prototype/welcome.jpg', photos: ['/images/prototype/welcome.jpg'], verified: true, presence: 'today', distanceKm: 10, isNew: true };
const geoResponse = { city: 'Warri', locality: 'Warri', principalSubdivision: 'Rivers', countryCode: 'NG', localityInfo: { timezone: { name: 'Africa/Lagos' } } };
// Geolocation stub: per-call modes (last mode repeats). 'hang' never invokes
// either callback — the code under test must recover via its watchdog.
const GEO_STUB = `(() => {
  const native = navigator.geolocation;
  const wrapper = {
    watchPosition(success, error, options) { return native.watchPosition(success, error, options); },
    clearWatch(id) { return native.clearWatch(id); },
    getCurrentPosition(success, error, options) {
      const behavior = window.__geo || { mode: 'native' };
      const modes = behavior.modes || [behavior.mode || 'native'];
      const index = (window.__geoCalls = (window.__geoCalls || 0) + 1) - 1;
      const mode = modes[Math.min(index, modes.length - 1)];
      const delay = behavior.delay ?? 40;
      const fail = (code) => { try { error && error({ code, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: 'fixture' }); } catch {} };
      const succeed = () => { try { success && success({ coords: { latitude: behavior.lat ?? 6.5244, longitude: behavior.lng ?? 3.3792, accuracy: behavior.accuracy ?? 25, altitude: null, altitudeAccuracy: null, heading: null, speed: null }, timestamp: Date.now() }); } catch {} };
      if (mode === 'deny') return setTimeout(() => fail(1), delay);
      if (mode === 'unavailable') return setTimeout(() => fail(2), delay);
      if (mode === 'timeout') return setTimeout(() => fail(3), delay);
      if (mode === 'ok') return setTimeout(succeed, delay);
      if (mode === 'delayed') return setTimeout(succeed, behavior.delay ?? 3500);
      if (mode === 'slow') return setTimeout(succeed, behavior.slowDelay ?? behavior.delay ?? 19500); // fires AFTER the18s watchdog
      if (mode === 'hang') return;
      return native.getCurrentPosition(success, error, options);
    },
  };
  try { Object.defineProperty(navigator, 'geolocation', { value: wrapper, configurable: true, writable: true }); } catch {}
})();`;
// Controllable Permissions API: tests flip geolocation state mid-flight to
// prove a permission grant must NOT cancel the member's pending request.
const PERM_STUB = `(() => {
  try {
    const native = navigator.permissions;
    class FakeStatus {
      constructor() { this.state = 'prompt'; this._ls = []; }
      addEventListener(t, f) { if (t === 'change') this._ls.push(f); }
      removeEventListener(t, f) { this._ls = this._ls.filter((x) => x !== f); }
      dispatch() { this._ls.forEach((f) => { try { f(); } catch {} }); }
    }
    const status = new FakeStatus();
    window.__permStatus = status;
    Object.defineProperty(navigator, 'permissions', {
      value: { query: (desc) => (desc && desc.name === 'geolocation' ? Promise.resolve(status) : native.query(desc)) },
      configurable: true, writable: true,
    });
  } catch {}
})();`;

(async () => {
  const authResponse = await fetch(base + '/auth?mode=sign-in');
  if (!authResponse.ok) throw Error('Fixture preflight: local auth page unavailable');
  const html = await authResponse.text();
  const chunks = [...new Set([...html.matchAll(/<script\b[^>]*src="([^"]+)"/g)].map((m) => m[1]).filter((path) => path.startsWith('/_next/')))];
  const sources = await Promise.all(chunks.map(async (path) => { const response = await fetch(base + path); if (!response.ok) throw Error('Fixture preflight: script unavailable'); return response.text(); }));
  if (!hasFixtureOrigin(sources) || !sources.some((source) => source.includes('fixture-publishable-key'))) throw Error('Fixture preflight: rebuild a separate local fixture app with NEXT_PUBLIC_SUPABASE_URL=https://fixture.supabase.co and NEXT_PUBLIC_SUPABASE_ANON_KEY=fixture-publishable-key.');
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const results = { scope: 'Local intercepted APIs + deterministic geolocation stub. No hosted service, RLS or physical-device acceptance.', checks: [], captures: [], errors: [], consoleMessages: [] };
  const ctx = await browser.newContext({ viewport: { width: 393, height: 852 }, reducedMotion: 'reduce' });
  await ctx.addInitScript(`localStorage.setItem('sb-fixture-auth-token', ${JSON.stringify(JSON.stringify(session()))});sessionStorage.setItem('fb-security-checked', String(Date.now()));`);
  await ctx.addInitScript(GEO_STUB);
  await ctx.addInitScript(PERM_STUB);
  await ctx.routeWebSocket('wss://fixture.supabase.co/**', (ws) => {
    ws.onMessage((raw) => {
      if (typeof raw !== 'string') return;
      const m = JSON.parse(raw);
      if (!Array.isArray(m)) return;
      const [joinRef, ref, topic, event] = m;
      if (event === 'phx_join') ws.send(JSON.stringify([joinRef, ref, topic, 'phx_reply', { status: 'ok', response: { postgres_changes: [] } }]));
      else if (event === 'heartbeat') ws.send(JSON.stringify([null, ref, topic, 'phx_reply', { status: 'ok', response: {} }]));
    });
  });
  await ctx.route('https://fixture.supabase.co/**', async (r) => {
    const req = r.request(), p = new URL(req.url()).pathname;
    if (p.includes('/api/broadcast/') || p.endsWith('/broadcast')) return r.fulfill({ status: 202, json: {} });
    let data = user, status = 200;
    if (req.method() === 'POST') {
      const body = req.postDataJSON();
      if (p.endsWith('/signup')) data = { user: { ...user, identities: [{ id: 'fixture-email-identity', provider: 'email', user_id: user.id }] }, session: null };
      else if (p.endsWith('/verify')) data = { ...session(), user };
      else data = {};
    }
    await r.fulfill({ status, json: data, headers: { 'access-control-allow-origin': '*' } });
  });
  let step = 'location';
  const stepDraft = { display_name: 'Taylor', birth_date: '1998-01-2', gender: 'woman', city: '', region: '', country_code: '', location_source: 'manual', latitude: null, longitude: null, accuracy_m: null, relationship_goals: ['long_term'], values: [], bio: '', interests: [], lifestyle_preferences: [], photos: [] };
  let locationBehavior = 'ok'; // ok | reject | rate | missing-city
  let geocodeFail = false;
  const writes = [];
  await ctx.route('https://api.bigdatacloud.net/**', async (r) => {
    if (geocodeFail) return r.abort();
    await r.fulfill({ status: 200, json: geoResponse });
  });
  await ctx.route(base + '/api/**', async (r) => {
    const req = r.request(), p = new URL(req.url()).pathname;
    let data = { ok: true }, status = 200;
    if (req.method() === 'POST') {
      let body = {};
      try { body = req.postDataJSON(); } catch {}
      writes.push({ p, body, auth: !!req.headers().authorization });
      if (p === '/api/onboarding') Object.assign(stepDraft, body.patch);
      if (p === '/api/location') {
        if (locationBehavior === 'reject') { status = 400; data = { error: "Your GPS doesn't match your network location. Location not saved.", fallback: 'saved-city' }; }
        else if (locationBehavior === 'rate') { status = 429; data = { error: 'Location already updated recently. Try again in a few minutes.' }; }
        else if (locationBehavior === 'missing-city') { status = 400; data = { error: 'No saved city yet. Add your city to your profile, then try again.' }; }
        else data = body.useSavedCity ? { ok: true, source: 'manual', city: 'Warri' } : { ok: true, source: 'gps' };
      }
    } else if (p === '/api/onboarding/state') data = { completed: false, initialStep: step, draft: stepDraft };
    else if (p === '/api/settings') data = { profile: { relationshipGoals: ['long_term'], interests: [], displayName: 'Taylor' }, discovery: { relationshipIntents: ['long_term'], ageMin: 21, ageMax: 40, distanceKm: 80, showGenders: [], photosRequired: false, filterValues: {}, nonNegotiables: [] }, privacy: {}, notifications: {}, account: {} };
    else if (p === '/api/profiles') data = { profiles: [{ ...deck }] };
    else if (p === '/api/profile/me') data = { profile: { id, displayName: 'Taylor', age: 28, city: 'Warri', bio: '', photos: [], interests: [], values: [], relationshipGoals: [] } };
    else if (p.startsWith('/api/profile/')) data = { profile: { id: peer, name: 'Aria', city: 'Warri', bio: '', photos: [], interests: [], values: [], relationshipGoals: [], lifestyle: [], drinking: '', language: '' } };
    else if (p === '/api/notifications') data = { notifications: [] };
    else if (p === '/api/likes') data = { liked: [], likedYou: [] };
    else if (p === '/api/chat/matches') data = { matches: [] };
    else if (p === '/api/chat/requests') data = { incoming: [], outgoing: [] };
    await r.fulfill({ status, json: data });
  });
  const page = await ctx.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', (e) => results.errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'log' || m.type() === 'info' || m.type() === 'warning') results.consoleMessages.push(m.text()); });
  const dir = `${output}`;
  await fs.mkdir(dir, { recursive: true });
  const check = async (name, fn) => {
    try { await fn(); results.checks.push({ name, ok: true }); console.log('PASS', name); }
    catch (e) { results.checks.push({ name, ok: false, error: e.message }); console.error('FAIL', name, e.message); }
  };
  const capture = async (name) => { await page.screenshot({ path: `${dir}/${name}.png`, animations: 'disabled' }); results.captures.push(name); };
  const setGeo = (behavior) => page.evaluate((b) => { window.__geo = b; window.__geoCalls = 0; }, behavior);
  const headingButton = () => page.getByRole('button', { name: /Finding your area…|Refresh my location|Find people in my area/ });
  const offerButton = () => page.getByRole('button', { name: 'Continue with my saved city', exact: true });
  const lastLocationWrite = () => writes.filter((w) => w.p === '/api/location').at(-1);

  // ---------- Onboarding LocationStep ----------
  await check('Onboarding GPS permission denial stops immediately and offers the manual path', async () => {
    await page.goto(base + '/onboarding', { waitUntil: 'networkidle' });
    await page.locator('[data-onboarding-step="3"]', { hasText: "Where are you based?" }).waitFor();
    await setGeo({ mode: 'deny' });
    await page.getByRole('button', { name: /Use my location/ }).click();
    await page.getByText('Precise location was denied in your browser settings').waitFor();
    const calls = await page.evaluate(() => window.__geoCalls);
    if (calls !== 1) throw Error(`Denied must not retry (got ${calls} geolocation calls)`);
    if (await page.locator('button[aria-pressed="true"]').filter({ hasText: 'Type it myself' }).count() !== 1) throw Error('Manual path not auto-selected after denial');
    const gps = page.getByRole('button', { name: /Use my location|Finding you…/ });
    if (await gps.isDisabled()) throw Error('GPS button stuck disabled after denial');
    await capture('onboarding-denied');
  });
  await check('Onboarding GPS unavailable reports the distinct cause after bounded retries', async () => {
    await page.goto(base + '/onboarding', { waitUntil: 'networkidle' });
    await page.locator('[data-onboarding-step="3"]', { hasText: "Where are you based?" }).waitFor();
    await setGeo({ modes: ['unavailable', 'unavailable', 'unavailable', 'unavailable'] });
    await page.getByRole('button', { name: /Use my location/ }).click();
    await page.getByText("GPS unavailable").waitFor({ timeout: 15000 });
    const calls = await page.evaluate(() => window.__geoCalls);
    if (calls !== 4) throw Error(`Expected exactly 4 attempts, got ${calls}`);
    await capture('onboarding-unavailable');
  });
  await check('Onboarding GPS timeout reports the distinct cause after bounded retries', async () => {
    await page.goto(base + '/onboarding', { waitUntil: 'networkidle' });
    await page.locator('[data-onboarding-step="3"]', { hasText: "Where are you based?" }).waitFor();
    await setGeo({ modes: ['timeout', 'timeout', 'timeout', 'timeout'] });
    await page.getByRole('button', { name: /Use my location/ }).click();
    await page.getByText("didn't respond in time").waitFor({ timeout: 15000 });
    const calls = await page.evaluate(() => window.__geoCalls);
    if (calls !== 4) throw Error(`Expected exactly 4 attempts, got ${calls}`);
    await capture('onboarding-timeout');
  });
  await check('Onboarding browser that never answers is bounded by the watchdog, not stuck on Finding you…', async () => {
    await page.goto(base + '/onboarding', { waitUntil: 'networkidle' });
    await page.locator('[data-onboarding-step="3"]', { hasText: "Where are you based?" }).waitFor();
    await setGeo({ modes: ['hang', 'timeout', 'timeout', 'timeout'] });
    await page.getByRole('button', { name: /Use my location/ }).click();
    const gps = page.getByRole('button', { name: /Finding you…/ });
    await gps.waitFor();
    if (!await gps.isDisabled()) throw Error('Expected locating state to disable the GPS button while trying');
    await page.getByText("didn't respond in time").waitFor({ timeout: 30000 });
    const calls = await page.evaluate(() => window.__geoCalls);
    if (calls !== 4) throw Error(`Watchdog must advance the retry chain (got ${calls} calls)`);
    const gpsAgain = page.getByRole('button', { name: /Use my location/ });
    if (await gpsAgain.isDisabled()) throw Error('GPS button stuck after watchdog recovery');
    await capture('onboarding-watchdog-recovered');
  });
  await check('Onboarding a position that arrives after the watchdog is still accepted', async () => {
    await page.goto(base + '/onboarding', { waitUntil: 'networkidle' });
    await page.locator('[data-onboarding-step="3"]', { hasText: 'Where are you based?' }).waitFor();
    // attempt1's fix lands at19.5s — after the18s watchdog advanced the chain.
    await setGeo({ mode: 'slow', delay: 19500 });
    await page.getByRole('button', { name: /Use my location/ }).click();
    await page.getByText('Location captured').waitFor({ timeout: 26000 });
    const city = await page.locator('#city').inputValue();
    if (city !== 'Warri') throw Error(`Late success must still reverse-geocode (got "${city}")`);
    if (await page.getByText(/didn't respond in time|GPS unavailable|couldn't get a precise fix/).count()) throw Error('Late success must clear the terminal error');
    await capture('onboarding-late-success');
  });
  await check('Onboarding delayed GPS response still resolves and reverse-geocodes', async () => {
    await page.goto(base + '/onboarding', { waitUntil: 'networkidle' });
    await page.locator('[data-onboarding-step="3"]', { hasText: "Where are you based?" }).waitFor();
    await setGeo({ mode: 'delayed', delay: 3500 });
    await page.getByRole('button', { name: /Use my location/ }).click();
    await page.getByText('Location captured').waitFor({ timeout: 12000 });
    await page.getByText(/Detected: Warri/).waitFor();
    const city = await page.locator('#city').inputValue();
    if (city !== 'Warri') throw Error(`City not reverse-geocoded (got "${city}")`);
    await capture('onboarding-delayed-success');
  });
  await check('Onboarding reverse-geocoding failure keeps GPS coordinates and asks for the city', async () => {
    geocodeFail = true;
    await page.goto(base + '/onboarding', { waitUntil: 'networkidle' });
    await page.locator('[data-onboarding-step="3"]', { hasText: "Where are you based?" }).waitFor();
    await setGeo({ mode: 'ok' });
    await page.getByRole('button', { name: /Use my location/ }).click();
    await page.getByText("couldn't look up the city name").waitFor({ timeout: 12000 });
    if (await page.locator('#city').inputValue()) throw Error('City must stay empty when geocoding failed');
    await capture('onboarding-geocode-failed');
    await page.locator('#city').fill('Warri');
    const before = writes.length;
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.locator('[data-onboarding-step="4"]').waitFor();
    const patch = writes.slice(before).find((w) => w.p === '/api/onboarding')?.body.patch;
    if (patch?.location_source !== 'gps' || patch?.latitude == null || patch?.city !== 'Warri') throw Error('GPS patch must keep real coordinates with a typed city: ' + JSON.stringify(patch));
    geocodeFail = false;
  });
  await check('Onboarding manual entry saves no coordinates and works while GPS is still searching', async () => {
    // The previous check persisted GPS coords into the shared draft — start clean.
    Object.assign(stepDraft, { city: '', region: '', country_code: '', location_source: 'manual', latitude: null, longitude: null, accuracy_m: null });
    await page.goto(base + '/onboarding', { waitUntil: 'networkidle' });
    await page.locator('[data-onboarding-step="3"]', { hasText: "Where are you based?" }).waitFor();
    await setGeo({ mode: 'hang' });
    await page.getByRole('button', { name: /Use my location/ }).click();
    await page.getByRole('button', { name: /Finding you…/ }).waitFor();
    // Manual entry must be clickable immediately — no waiting on a silent browser.
    await page.getByRole('button', { name: /Type it myself/ }).click();
    const gps = page.getByRole('button', { name: /Use my location/ });
    await gps.waitFor();
    if (await gps.isDisabled()) throw Error('Manual entry did not cancel the hung GPS attempt');
    await page.locator('#city').fill('Port Harcourt');
    const before = writes.length;
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.locator('[data-onboarding-step="4"]').waitFor();
    const patch = writes.slice(before).find((w) => w.p === '/api/onboarding')?.body.patch;
    if (patch?.location_source !== 'manual') throw Error('Manual save must record manual provenance: ' + JSON.stringify(patch));
    if (patch?.latitude !== null || patch?.longitude !== null || patch?.accuracy_m !== null) throw Error('Manual fallback must save no coordinates: ' + JSON.stringify(patch));
    await capture('onboarding-manual-no-coords');
  });

  // ---------- Discovery deck ----------
  await check('Discovery GPS success keeps the time-based city heading', async () => {
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    await setGeo({ mode: 'ok' });
    const before = writes.length;
    await headingButton().click();
    await page.getByRole('button', { name: 'Refresh my location' }).waitFor({ timeout: 12000 });
    const heading = (await page.locator('.discovery-location-button').textContent())?.trim() ?? '';
    if (!/^(Morning|Afternoon|Evening|Tonight) in Warri$/.test(heading)) throw Error(`Expected time-based city heading, got "${heading}"`);
    const save = writes.slice(before).find((w) => w.p === '/api/location');
    if (!save || save.body.useSavedCity !== undefined || typeof save.body.lat !== 'number') throw Error('GPS save must post coordinates without the coarse-save flag: ' + JSON.stringify(save?.body));
    if (await offerButton().count()) throw Error('No fallback offer after a successful save');
    await capture('discovery-gps-success');
  });
  await check('Discovery permission denial shows a clear error and offers the saved-city fallback', async () => {
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    await setGeo({ mode: 'deny' });
    await headingButton().click();
    await page.getByText('Location access is off').waitFor();
    await offerButton().waitFor();
    const label = await headingButton().getAttribute('aria-label');
    if (label !== 'Find people in my area') throw Error(`UI stuck on "${label}" after denial`);
    await capture('discovery-denied-offer');
  });
  await check('Discovery unavailable position shows a distinct message and offers the fallback', async () => {
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    await setGeo({ mode: 'unavailable' });
    await headingButton().click();
    await page.getByText('GPS unavailable').waitFor();
    await offerButton().waitFor();
    await capture('discovery-unavailable-offer');
  });
  await check('Discovery GPS timeout shows a distinct message and offers the fallback', async () => {
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    await setGeo({ mode: 'timeout' });
    await headingButton().click();
    await page.getByText('Finding your position timed out').waitFor();
    await offerButton().waitFor();
    await capture('discovery-timeout-offer');
  });
  await check('Discovery hung GPS is bounded by the watchdog, never stuck on Finding your area…', async () => {
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    // attempt1 never answers (watchdog), attempts2-3 answer with a timeout.
    await setGeo({ modes: ['hang', 'timeout', 'timeout'] });
    await headingButton().click();
    const busy = page.getByRole('button', { name: 'Finding your area…' });
    await busy.waitFor();
    if (!await busy.isDisabled()) throw Error('Expected busy state while GPS is pending');
    await page.getByText('Finding your position timed out').waitFor({ timeout: 30000 });
    await offerButton().waitFor();
    const calls = await page.evaluate(() => window.__geoCalls);
    if (calls !== 3) throw Error(`Expected exactly 3 bounded attempts, got ${calls}`);
    const label = await headingButton().getAttribute('aria-label');
    if (label !== 'Find people in my area') throw Error(`UI stuck on "${label}" after watchdog`);
    await capture('discovery-watchdog-recovered');
  });
  await check('Discovery bounded retries: timeout, timeout, then success on the third attempt', async () => {
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    await setGeo({ modes: ['timeout', 'timeout', 'ok'] });
    const before = writes.length;
    await headingButton().click();
    await page.getByRole('button', { name: 'Refresh my location' }).waitFor({ timeout: 20000 });
    const calls = await page.evaluate(() => window.__geoCalls);
    if (calls !== 3) throw Error(`Expected the retry chain to reach attempt3, got ${calls} calls`);
    const save = writes.slice(before).find((w) => w.p === '/api/location');
    if (!save || typeof save.body.lat !== 'number') throw Error('Retried success must still save coordinates');
    if (await offerButton().count()) throw Error('No fallback offer after a retried success');
    await capture('discovery-retry-success');
  });
  await check('Discovery bounded retries stop after three attempts with the terminal message', async () => {
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    await setGeo({ modes: ['timeout', 'timeout', 'timeout'] });
    await headingButton().click();
    await page.getByText('Finding your position timed out').waitFor({ timeout: 20000 });
    await offerButton().waitFor();
    const calls = await page.evaluate(() => window.__geoCalls);
    if (calls !== 3) throw Error(`Retries must be bounded at3 attempts, got ${calls}`);
    await capture('discovery-retry-terminal');
  });
  await check('Discovery a position that arrives after the terminal error overrides it and is saved', async () => {
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    // attempt1's fix lands at21.5s — after attempts2-3 exhausted the retry
    // chain and posted the terminal timeout error at ~20.2s.
    await setGeo({ modes: ['slow', 'timeout', 'timeout'], slowDelay: 21500 });
    const before = writes.length;
    await headingButton().click();
    await page.getByText('Finding your position timed out').waitFor({ timeout: 25000 });
    await offerButton().waitFor();
    // The late fix must still win: error and offer cleared, save completed.
    await page.getByRole('button', { name: 'Refresh my location' }).waitFor({ timeout: 10000 });
    if (await page.getByText('Finding your position timed out').count()) throw Error('Late success must clear the terminal error');
    if (await offerButton().count()) throw Error('Late success must clear the fallback offer');
    const save = writes.slice(before).find((w) => w.p === '/api/location');
    if (!save || typeof save.body.lat !== 'number') throw Error('Late success must save coordinates');
    await capture('discovery-late-success');
  });
  await check('Discovery a permission grant mid-flight must not cancel the pending request or its save', async () => {
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    await setGeo({ mode: 'delayed', delay: 4000 });
    const before = writes.length;
    await headingButton().click();
    await page.waitForTimeout(900);
    // The member answers the permission prompt Allow while the tap's own
    // geolocation call is still pending — that grant must not spawn or
    // invalidate anything.
    await page.evaluate(() => { window.__permStatus.state = 'granted'; window.__permStatus.dispatch(); });
    await page.getByRole('button', { name: 'Refresh my location' }).waitFor({ timeout: 12000 });
    const calls = await page.evaluate(() => window.__geoCalls);
    if (calls !== 1) throw Error(`Permission grant must not start a second geolocation call (got ${calls})`);
    const save = writes.slice(before).find((w) => w.p === '/api/location');
    if (!save || typeof save.body.lat !== 'number') throw Error('The original request must still complete its save: ' + JSON.stringify(writes.slice(before)));
    await capture('discovery-grant-no-cancel');
  });
  await check('Discovery reverse-geocoding failure keeps the generic heading and still saves GPS', async () => {
    geocodeFail = true;
    const before = writes.length;
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    await setGeo({ mode: 'ok' });
    await headingButton().click();
    await page.getByRole('button', { name: 'Refresh my location' }).waitFor({ timeout: 12000 });
    const heading = (await page.locator('.discovery-location-button').textContent())?.trim();
    if (heading !== 'Date like you mean it') throw Error(`Geocode failure must keep the generic heading, got "${heading}"`);
    const save = writes.slice(before).find((w) => w.p === '/api/location');
    if (!save || typeof save.body.lat !== 'number') throw Error('GPS save must proceed without a city label');
    geocodeFail = false;
    await capture('discovery-geocode-failed-heading');
  });
  await check('Discovery server rejection keeps the B2 saved-city offer', async () => {
    locationBehavior = 'reject';
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    await setGeo({ mode: 'ok' });
    await headingButton().click();
    await page.getByText("Your GPS doesn't match your network location").waitFor();
    await offerButton().waitFor();
    await capture('discovery-server-reject-offer');
  });
  await check('Discovery saved-city recovery sends no coordinates and reports honest provenance', async () => {
    locationBehavior = 'ok'; // the rejection check armed 'reject'; recovery must succeed
    const before = writes.length;
    await offerButton().click();
    await page.getByText('Using your saved city — Warri.').waitFor();
    const save = writes.slice(before).find((w) => w.p === '/api/location');
    if (!save?.auth) throw Error('Coarse save must be authenticated');
    if (save.body.useSavedCity !== true || 'lat' in save.body || 'latitude' in save.body || 'lng' in save.body) throw Error('Coarse save must be {useSavedCity:true} only: ' + JSON.stringify(save.body));
    if (await offerButton().count()) throw Error('Offer must clear after recovery');
    await capture('discovery-saved-city-recovered');
  });
  await check('Discovery missing saved city explains itself and clears the offer', async () => {
    locationBehavior = 'missing-city';
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    await setGeo({ mode: 'deny' });
    await headingButton().click();
    await offerButton().waitFor();
    await offerButton().click();
    await page.getByText('No saved city yet').waitFor();
    if (await offerButton().count()) throw Error('Offer must clear when no saved city exists');
    locationBehavior = 'ok';
    await capture('discovery-missing-saved-city');
  });
  await check('Discovery rate limiting surfaces its message without a fallback offer', async () => {
    locationBehavior = 'rate';
    await page.goto(base + '/app', { waitUntil: 'networkidle' });
    await setGeo({ mode: 'ok' });
    await headingButton().click();
    await page.getByText('Location already updated recently').waitFor();
    if (await offerButton().count()) throw Error('A rate-limited coarse save would also be refused — no offer may appear');
    locationBehavior = 'ok';
    await capture('discovery-rate-limited');
  });
  await check('No raw coordinates reach the console', async () => {
    const leaks = results.consoleMessages.filter((text) => /latitude[=:]\s*-?\d|longitude[=:]\s*-?\d|\blat:\s*-?\d/i.test(text));
    if (leaks.length) throw Error('Coordinate-shaped console output: ' + JSON.stringify(leaks.slice(0, 3)));
  });

  await ctx.close();
  await browser.close();
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(`${output}/results.json`, JSON.stringify(results, null, 2));
  const failures = results.checks.filter((c) => !c.ok);
  console.log(JSON.stringify({ checks: results.checks.length, failed: failures.length, captures: results.captures.length, pageErrors: results.errors.length }));
  if (failures.length || results.errors.length) process.exitCode = 1;
})().catch((e) => { console.error(e); process.exitCode = 1; });
