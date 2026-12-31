// Onboarding Non-Negotiables Gate contracts — production routes with deterministic adapters, NOT hosted acceptance.
// Model: four-category-filter-contracts.mjs. Bundles the REAL /api/profiles
// and /api/settings routes plus the REAL registry, substitutes auth/DB/supabase
// adapters, and pins DECISIONS.md #5 + the 2026-11-29 rulings:
//   a. 0 non-negotiables + no skip flag  → deck returns needsOnboardingGate
//   b. 3 non-negotiables                 → deck returns profiles, no flag
//   c. explicitly skipped                → deck returns profiles, no flag
//   d. the 3 minimum is exact (2 blocked, 3 passes)
//   e. registry law: the onboarding step hardcodes NO enum arrays
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { build } from 'esbuild';
const S = { user: { id: 'viewer', email: 'qa@example.test' }, queue: [], suppressed: [], saved: { filter_values: {}, non_negotiables: [] } };
globalThis.__og = S;
const mocks = {
  '@/lib/app-auth': 'export async function getMember(){ return globalThis.__og.user }',
  '@/lib/identity-resolve': 'export async function suppressedUserIds(){ return globalThis.__og.suppressed ?? [] }',
  '@/db': `export const db={/* suspension lookup: fixtures are not suspended */execute(){return Promise.resolve({rows:[{suspended:false}]})},select(){const q={from(){return q},where(){return q},orderBy(){return q},limit(){return q},groupBy(){return q},then(ok,bad){if(!globalThis.__og.queue.length)throw Error('Unexpected DB read');return Promise.resolve(globalThis.__og.queue.shift()).then(ok,bad)}};return q}}`,
  '@/lib/request-guard': 'export function rejectCrossOrigin(){ return null }',
  '@/lib/supabase/api-auth': 'export async function createSupabaseClientForApi(){ return globalThis.__og.supabase }',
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
/* Every fixture candidate ANSWERS the gate's likely non-negotiable keys, so a
   3-flag member still has a real deck. */
const base = { displayName:'X', firstName:'X', birthDate:'1995-01-02', gender:'woman', city:'City', occupation:'Teacher', educationLevel:"Bachelor's degree", religion:'Christian', language:'English', vaccinationStatus:'vaccinated', isVerified:false, values:[], interests:[], lifestylePreferences:[], relationshipGoals:[], maritalStatus:'Never married', hasKids:'No kids', wantsKids:'want_kids', drinking:'socially', smoking:'Never', promptAnswers:[], bio:'x', diet:'vegan', politicalLean:'progressive', fitnessLevel:'dedicated' };
const mkRows = () => [
  { ...base, id:'alpha', createdAt:new Date(now-2*DAY), lastActiveAt:new Date(now) },
  { ...base, id:'bravo', createdAt:new Date(now-60*DAY), lastActiveAt:new Date(now-10*DAY) },
];
const PHOTOS = [{ userId:'alpha', storagePath:'a.jpg', isPrimary:true, position:0 }, { userId:'bravo', storagePath:'b.jpg', isPrimary:true, position:0 }];
const BASE_PREFS = { ageMin:18, ageMax:99, distanceKm:500, showGenders:[], relationshipIntents:[], verifiedOnly:false, photosRequired:true, vaccinationPreference:'any' };
async function get(prefs = {}) {
  S.queue = [
    [{ isVerified:true, vaccinationStatus:'vaccinated', values:[], interests:[], relationshipGoals:[] }],
    [], [], [{ ...BASE_PREFS, ...prefs }],
    mkRows(), [], [], [], [], PHOTOS, [], [], [],
  ];
  const r = await profiles.GET(new Request('http://local.test/api/profiles'));
  return { status: r.status, ...(await r.json()) };
}
let n = 0;
const check = async (name, fn) => { await fn(); console.log('ok ' + (++n) + ' - ' + name); };

const SKIP = registry.ONBOARDING_GATE_SKIP_KEY, SKIP_V = registry.ONBOARDING_GATE_SKIP_VALUE;

await check('a. zero non-negotiables and no skip flag → deck returns needsOnboardingGate', async () => {
  const r = await get({ filterValues: {}, nonNegotiables: [] });
  assert.equal(r.needsOnboardingGate, true);
  assert.ok(Array.isArray(r.profiles));
});
await check('b. three non-negotiables → deck returns profiles normally, no flag', async () => {
  const r = await get({ filterValues: { diet: ['vegan'], politics: ['progressive'], fitness: ['dedicated'] }, nonNegotiables: ['diet', 'politics', 'fitness'] });
  assert.equal(r.needsOnboardingGate, undefined);
  assert.deepEqual(r.profiles.map(p => p.id), ['alpha', 'bravo']);
});
await check('c. member who skipped → deck returns profiles with zero non-negotiables, no flag', async () => {
  const r = await get({ filterValues: { [SKIP]: [SKIP_V] }, nonNegotiables: [] });
  assert.equal(r.needsOnboardingGate, undefined);
  assert.deepEqual(r.profiles.map(p => p.id), ['alpha', 'bravo']);
});
await check('d. the 3 minimum is exact: 2 flags blocked, 3 flags pass', async () => {
  const two = await get({ filterValues: { diet: ['vegan'], politics: ['progressive'] }, nonNegotiables: ['diet', 'politics'] });
  assert.equal(two.needsOnboardingGate, true);
  const three = await get({ filterValues: { diet: ['vegan'], politics: ['progressive'], fitness: ['dedicated'] }, nonNegotiables: ['diet', 'politics', 'fitness'] });
  assert.equal(three.needsOnboardingGate, undefined);
  assert.equal(three.profiles.length, 2);
});
await check('e1. registry law: the onboarding gate step hardcodes no enum values', async () => {
  const src = readFileSync('src/components/onboarding/values-gate.tsx', 'utf8');
  assert.ok(src.includes('PREFERENCE_REGISTRY') && src.includes('PUBLIC_FILTER_KEYS'));
  for (const key of registry.PUBLIC_FILTER_KEYS) {
    const def = registry.PREFERENCE_REGISTRY[key];
    for (const v of def.values) {
      assert.ok(!src.includes(`'${v}'`) && !src.includes(`"${v}"`), `hardcoded enum value ${key}:${v} found in values-gate.tsx`);
    }
  }
  assert.ok(!src.includes('vaccination_stance'), 'the vault key must not appear in the gate');
});
await check('e2. registry law: the skip marker is the reserved constant, enforced server-side', async () => {
  assert.equal(SKIP, 'onboarding_gate');
  assert.equal(SKIP_V, 'skipped');
  const settingsSrc = readFileSync('src/app/api/settings/route.ts', 'utf8');
  const profilesSrc = readFileSync('src/app/api/profiles/route.ts', 'utf8');
  assert.ok(settingsSrc.includes('ONBOARDING_GATE_SKIP_KEY') && settingsSrc.includes('ONBOARDING_GATE_SKIP_VALUE'));
  assert.ok(profilesSrc.includes('ONBOARDING_GATE_SKIP_KEY') && profilesSrc.includes('ONBOARDING_GATE_SKIP_VALUE'));
  const gateSrc = readFileSync('src/components/onboarding/values-gate.tsx', 'utf8');
  assert.ok(gateSrc.includes('ONBOARDING_GATE_SKIP_KEY') && !gateSrc.includes('"onboarding_gate"') && !gateSrc.includes("'onboarding_gate'"));
});
await check('settings admits the exact skip marker and rejects variants', async () => {
  S.saved = { filter_values: {}, non_negotiables: [] };
  let r = await settings.POST(new Request('http://local.test/api/settings', { method: 'POST', body: JSON.stringify({ discovery: { filterValues: { [SKIP]: ['other'] } } }) }));
  assert.equal(r.status, 400);
  r = await settings.POST(new Request('http://local.test/api/settings', { method: 'POST', body: JSON.stringify({ discovery: { filterValues: { [SKIP]: [SKIP_V] } } }) }));
  assert.equal(r.status, 200);
  assert.deepEqual(S.saved.filter_values[SKIP], [SKIP_V]);
  r = await settings.POST(new Request('http://local.test/api/settings', { method: 'POST', body: JSON.stringify({ discovery: { nonNegotiables: [SKIP] } }) }));
  assert.equal(r.status, 400, 'the reserved key can never be a non-negotiable');
});
await check('the skip marker survives a later public-key panel write (merge round-trip)', async () => {
  S.saved = { filter_values: { [SKIP]: [SKIP_V] }, non_negotiables: [] };
  const r = await settings.POST(new Request('http://local.test/api/settings', { method: 'POST', body: JSON.stringify({ discovery: { filterValues: { diet: ['vegan'] } } }) }));
  assert.equal(r.status, 200);
  assert.deepEqual(S.saved.filter_values[SKIP], [SKIP_V], 'dropping the marker would re-gate a member who skipped');
  assert.deepEqual(S.saved.filter_values.diet, ['vegan']);
});
await check('a skipped member who later sets 3 non-negotiables is no longer flagged', async () => {
  S.saved = { filter_values: { [SKIP]: [SKIP_V], diet: ['vegan'], politics: ['progressive'], fitness: ['dedicated'] }, non_negotiables: ['diet', 'politics', 'fitness'] };
  const r = await get({ filterValues: S.saved.filter_values, nonNegotiables: S.saved.non_negotiables });
  assert.equal(r.needsOnboardingGate, undefined);
  assert.equal(r.profiles.length, 2);
});
await check('the gate flag carries the deck facets and leaves non-gated responses untouched', async () => {
  const r = await get();
  assert.equal(r.needsOnboardingGate, true);
  assert.equal(r.facets.total, 2);
  const gated = await get({ filterValues: { diet: ['vegan'] }, nonNegotiables: [] });
  assert.equal(gated.needsOnboardingGate, true);
  const cleared = await get({ filterValues: {}, nonNegotiables: [] });
  assert.equal(cleared.needsOnboardingGate, true);
});

console.log(`PASS ${n} onboarding non-negotiables gate contract checks with substituted adapters. No hosted acceptance claim.`);
