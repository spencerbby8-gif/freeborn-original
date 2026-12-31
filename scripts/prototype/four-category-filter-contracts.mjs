// Four-Category Filter contracts — production routes with deterministic adapters, NOT hosted RLS acceptance.
// Model: discovery-privacy-contracts.mjs. Bundles the REAL /api/profiles and
// /api/settings routes plus the REAL registry, substitutes auth/DB/supabase
// adapters, and pins the 2026-11-27 rulings: non-negotiables are hard filters
// that are never silently ignored; soft selections only re-rank; hardCount=0
// gets the dedicated honest empty state; ranking is byte-identical when no
// preferences are set (Gate 2, golden order generated from the pre-change route).
import assert from 'node:assert/strict';
import { build } from 'esbuild';
const S = { user: { id: 'viewer', email: 'qa@example.com' }, queue: [], memberError: false, suppressed: [], saved: { filter_values: {}, non_negotiables: [] }, upserts: [] };
globalThis.__fc = S;
const mocks = {
  '@/lib/app-auth': 'export async function getMember(){ if(globalThis.__fc.memberError) throw Error("DB unavailable"); return globalThis.__fc.user }',
  '@/lib/identity-resolve': 'export async function suppressedUserIds(){ return globalThis.__fc.suppressed ?? [] }',
  '@/db': `export const db={/* suspension lookup: fixtures are not suspended */execute(){return Promise.resolve({rows:[{suspended:false}]})},select(){const q={from(){return q},where(){return q},orderBy(){return q},limit(){return q},groupBy(){return q},then(ok,bad){if(!globalThis.__fc.queue.length)throw Error('Unexpected DB read');return Promise.resolve(globalThis.__fc.queue.shift()).then(ok,bad)}};return q}}`,
  '@/lib/request-guard': 'export function rejectCrossOrigin(){ return null }',
  '@/lib/supabase/api-auth': 'export async function createSupabaseClientForApi(){ return globalThis.__fc.supabase }',
};
const built = await build({
  stdin: { contents: `export * as profiles from './src/app/api/profiles/route';export * as settings from './src/app/api/settings/route';export * as registry from './src/lib/vault-schema';`, resolveDir: process.cwd(), loader: 'ts' },
  bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'fixture', setup(b) { b.onResolve({ filter: /^@\/(?:db|lib\/(?:app-auth|identity-resolve|request-guard|supabase\/api-auth))$/ }, a => ({ path: a.path, namespace: 'fixture' })); b.onLoad({ filter: /.*/, namespace: 'fixture' }, a => ({ contents: mocks[a.path] ?? mocks['@/lib/request-guard'], loader: 'js' })); } }],
});
const { profiles, settings, registry } = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].text).toString('base64'));

S.supabase = {
  auth: { getUser: async () => ({ data: { user: S.user } }) },
  from(table) {
    return {
      select() { return this; },
      eq() { return this; },
      maybeSingle: async () => ({ data: { filter_values: S.saved.filter_values, non_negotiables: S.saved.non_negotiables }, error: null }),
      upsert: async (patch) => {
        S.upserts.push({ table, patch });
        if (table === 'discovery_preferences') {
          if ('filter_values' in patch) S.saved.filter_values = patch.filter_values;
          if ('non_negotiables' in patch) S.saved.non_negotiables = patch.non_negotiables;
        }
        return { error: null };
      },
    };
  },
};

const now = new Date();
const DAY = 86400000;
const base = { displayName:'X', firstName:'X', birthDate:'1995-01-02', gender:'woman', city:'City', occupation:'Teacher', educationLevel:"Bachelor's degree", religion:'Christian', language:'English', vaccinationStatus:'vaccinated', isVerified:false, values:[], interests:[], lifestylePreferences:[], relationshipGoals:[], maritalStatus:'Never married', hasKids:'No kids', wantsKids:'want_kids', drinking:'socially', smoking:'Never', promptAnswers:[], bio:'x', diet:'vegan', cannabis:'never', fitnessLevel:'dedicated', schoolPreference:null, practiceLevel:'weekly', politicalLean:'progressive', livingSetting:'urban', relocationOpenness:'open', pets:[] };
const mkRows = () => [
  { ...base, id:'alpha', createdAt:new Date(now-2*DAY), lastActiveAt:new Date(now) },
  { ...base, id:'bravo', createdAt:new Date(now-60*DAY), lastActiveAt:new Date(now-10*DAY), religion:'Muslim', diet:'halal', politicalLean:'conservative', wantsKids:'dont_want_kids', drinking:'never', pets:['dog_owner'] },
  { ...base, id:'charlie', createdAt:new Date(now-20*DAY), lastActiveAt:new Date(now-3*DAY), politicalLean:undefined, diet:undefined, wantsKids:'open_to_kids', drinking:'rarely' },
];
const PHOTOS = [{ userId:'alpha', storagePath:'a.jpg', isPrimary:true, position:0 }, { userId:'bravo', storagePath:'b.jpg', isPrimary:true, position:0 }, { userId:'charlie', storagePath:'c.jpg', isPrimary:true, position:0 }];
const BASE_PREFS = { ageMin:18, ageMax:99, distanceKm:500, showGenders:[], relationshipIntents:[], verifiedOnly:false, photosRequired:true, vaccinationPreference:'any' };
const GOLDEN = ['alpha','charlie','bravo'];
async function get(params = '', prefs = {}) {
  S.queue = [
    [{ isVerified:true, vaccinationStatus:'vaccinated', values:[], interests:[], relationshipGoals:[] }],
    [], [], [{ ...BASE_PREFS, ...prefs }],
    mkRows(), [], [], [], [], PHOTOS, [], [], [],
  ];
  const r = await profiles.GET(new Request('http://local.test/api/profiles' + params));
  return { status: r.status, ...(await r.json()) };
}
const ids = (r) => r.profiles.map(p => p.id);
let n = 0;
const check = async (name, fn) => { await fn(); console.log('ok ' + (++n) + ' - ' + name); };

await check('GATE 2 — empty preferences keep the byte-identical pre-change golden order (jitter-proof fixture)', async () => {
  assert.deepEqual(ids(await get('', { filterValues: {}, nonNegotiables: [] })), GOLDEN);
});
await check('non-negotiable mismatch never appears in the feed', async () => {
  assert.deepEqual(ids(await get('', { filterValues: { politics: ['progressive'] }, nonNegotiables: ['politics'] })), ['alpha']);
});
await check('a non-negotiable on an unanswered key excludes the silent candidate too', async () => {
  assert.deepEqual(ids(await get('', { filterValues: { diet: ['vegan'] }, nonNegotiables: ['diet'] })), ['alpha']);
});
await check('multiple non-negotiables intersect', async () => {
  assert.deepEqual(ids(await get('', { filterValues: { diet: ['vegan','halal'], politics: ['progressive'] }, nonNegotiables: ['diet','politics'] })), ['alpha']);
});
await check('hardCount = 0 returns the dedicated empty state with the approved copy and never a widened deck', async () => {
  const r = await get('', { filterValues: { politics: ['libertarian'] }, nonNegotiables: ['politics'] });
  assert.deepEqual(r.profiles, []);
  assert.equal(r.hardEmpty, true);
  assert.equal(r.hardEmptyNotice, 'Nobody nearby matches all your non-negotiables yet. New members join every day — invite someone who does.');
  assert.ok(r.facets);
  assert.equal(r.widened, undefined);
});
await check('hardCount between 1 and 4 widens honestly: flag, approved copy, non-negotiables still enforced', async () => {
  const r = await get('', { filterValues: { diet: ['vegan','halal'] }, nonNegotiables: ['diet'] });
  assert.deepEqual(ids(r), ['alpha','bravo']);
  assert.equal(r.widened, true);
  assert.equal(r.matchedCount, 0);
  assert.equal(r.widenedNotice, "Few people match all your non-negotiables, so we're showing you more people. Your non-negotiables still always apply — members who match more of your preferences appear first.");
});
await check('widened decks rank soft-matched candidates first', async () => {
  const r = await get('', { filterValues: { diet: ['vegan','halal'], politics: ['progressive'] }, nonNegotiables: ['diet'] });
  assert.deepEqual(ids(r), ['alpha','bravo']);
  assert.equal(r.matchedCount, 1);
});
await check('soft-only selections never exclude anyone and keep the golden order', async () => {
  assert.deepEqual(ids(await get('', { filterValues: { politics: ['progressive'] }, nonNegotiables: [] })), GOLDEN);
});
await check('no preferences at all behaves exactly like the legacy feed (param filters still work)', async () => {
  assert.deepEqual(ids(await get('?religion=Muslim')), ['bravo']);
  assert.deepEqual(ids(await get('?drinking=never')), ['bravo']);
  assert.deepEqual(ids(await get('?wantsKids=dont_want_kids')), ['bravo']);
  assert.equal(ids(await get('?kids=No kids')).length, 3);
});
await check('four-category facets count the room, not the filtered deck', async () => {
  const r = await get();
  assert.equal(r.facets.politics.stated, 2);
  assert.deepEqual(r.facets.politics.values, { progressive: 1, conservative: 1 });
  assert.equal(r.facets.diet.stated, 2);
  assert.deepEqual(r.facets.pets.values, { dog_owner: 1 });
  assert.equal(r.facets.total, 3);
});
await check('vaccination behavior is untouched: card serialization and the vax hard filter', async () => {
  const r = await get('?vax=unvaccinated');
  assert.deepEqual(r.profiles, []);
  const ok = await get();
  const alpha = ok.profiles.find(p => p.id === 'alpha');
  assert.equal(alpha.vaccinationStatus, 'vaccinated');
  for (const key of ['diet', 'politicalLean', 'pets', 'fitnessLevel']) assert.ok(!(key in alpha), key + ' must not ride the deck card');
});
await check('registry is the single mapping source and is complete', async () => {
  assert.equal(registry.PUBLIC_FILTER_KEYS.length, 12);
  for (const key of registry.PUBLIC_FILTER_KEYS) {
    const def = registry.PREFERENCE_REGISTRY[key];
    assert.equal(def.sensitivity, 'public');
    assert.ok(def.column, key + ' binds a column');
    assert.ok(def.apiField, key + ' binds an apiField');
    assert.ok(def.values.length >= 4, key + ' has a closed enum');
    for (const v of def.values) assert.ok(def.labels[v], key + ' label for ' + v);
  }
  assert.equal(registry.PREFERENCE_REGISTRY.vaccination_stance.sensitivity, 'vault');
  assert.equal(registry.enumFor('religion').length, 29);
});
await check('settings refuses a non-negotiable without a stored selection (invariant, merged state)', async () => {
  S.saved = { filter_values: {}, non_negotiables: [] };
  const r = await settings.POST(new Request('http://local.test/api/settings', { method: 'POST', body: JSON.stringify({ discovery: { nonNegotiables: ['diet'] } }) }));
  assert.equal(r.status, 400);
  const j = await r.json();
  assert.equal(j.error, 'Set your answer before marking a preference non-negotiable.');
});
await check('settings refuses unknown keys and off-enum values', async () => {
  let r = await settings.POST(new Request('http://local.test/api/settings', { method: 'POST', body: JSON.stringify({ discovery: { filterValues: { shoe_size: ['42'] } } }) }));
  assert.equal(r.status, 400);
  r = await settings.POST(new Request('http://local.test/api/settings', { method: 'POST', body: JSON.stringify({ discovery: { filterValues: { diet: ['carnivore'] } } }) }));
  assert.equal(r.status, 400);
});
await check('settings persists selections, then accepts the flag against the merged row', async () => {
  S.saved = { filter_values: {}, non_negotiables: [] };
  let r = await settings.POST(new Request('http://local.test/api/settings', { method: 'POST', body: JSON.stringify({ discovery: { filterValues: { diet: ['vegan', 'vegan', 'halal'] } } }) }));
  assert.equal(r.status, 200);
  assert.deepEqual(S.saved.filter_values.diet, ['vegan', 'halal']);
  r = await settings.POST(new Request('http://local.test/api/settings', { method: 'POST', body: JSON.stringify({ discovery: { nonNegotiables: ['diet'] } }) }));
  assert.equal(r.status, 200);
  assert.deepEqual(S.saved.non_negotiables, ['diet']);
});
await check('clearing a flagged selection is refused, not silently unflagged', async () => {
  S.saved = { filter_values: { diet: ['vegan'] }, non_negotiables: ['diet'] };
  const r = await settings.POST(new Request('http://local.test/api/settings', { method: 'POST', body: JSON.stringify({ discovery: { filterValues: { diet: [] } } }) }));
  assert.equal(r.status, 400);
  assert.deepEqual(S.saved.non_negotiables, ['diet']);
});

console.log(`PASS ${n} four-category filter contract checks with substituted adapters. No hosted RLS or SQL acceptance claim.`);
