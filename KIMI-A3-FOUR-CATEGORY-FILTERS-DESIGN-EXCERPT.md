# Kimi K3 A.3: Four-Category Filter System Design

**Source:** `freeborn current state .md`, lines 1331–1450.  
**Type:** Historical Kimi-authored read-only design excerpt.  
**Repository pin recorded by Kimi:** `main` at `53b028d946f69cfb5e0dad46cfcaac8ee6371374`. This is the report's historical pin, not a claim about the current `main` branch.

**Completeness:** The supplied source report ends at line 1450 in the middle of the SQL sketch, immediately after the `filter_values` JSON check. The missing continuation was not present in the source file, so this document preserves the available excerpt and does not fabricate the rest. The SQL shown is a design sketch, not a complete migration to run.

---

All phases executed. Design doc follows (copy saved to freeborn-vault/design-four-category-filters.md).

DESIGN — Four-Category Filter System (read-only design; repo untouched)
Repo pin: main @ 53b028d946f69cfb5e0dad46cfcaac8ee6371374 ("Merge pull request #101 from spencerbby8-gif/fix/vault-settings-ui" — post-Vault, post-UI-fix). Every citation below was read at this pin this turn.

A. Current-state map (exactly how it works today)
A1. Where profile VALUES live — user_profiles (src/db/schema.ts)
One row per member; all four categories' "what I am" data is scattered single-text/arrays here:

Existing column	Line	Relevant to
values text[]	schema.ts:123	Lifestyle (soft affinity)
interests text[]	schema.ts:132	—
lifestylePreferences text[]	schema.ts:133	Lifestyle filter today (lifestyle param merges values+lifestylePreferences)
dealBreakers text[]	schema.ts:134	Legacy — see A5
relationshipGoals text[]	schema.ts:138	Family-adjacent intents
language text	schema.ts:154	—
religion text	schema.ts:155	Faith & Values value today
maritalStatus text	schema.ts:156	Family
hasKids text	schema.ts:157	Family
wantsKids text	schema.ts:158	Family value today
drinking text	schema.ts:159	Health & Body value today
smoking text	schema.ts:160	Health & Body adjacent
educationLevel text	schema.ts:161	—
vaccinationStatus text	schema.ts:152	Untouched by this design (public column + Vault key)
NOT FOUND in user_profiles: diet, cannabis, fitness level, school preference, practice level, political lean, living setting, pets, relocation openness — none exist in any table (verified: full column inventory of schema.ts:88–208 plus all other tables at :67–1452).

A2. Where filter PREFERENCES live — discovery_preferences (schema.ts:283–314)
One row per member (PK user_id FK→user_profiles, :286–288). Every column:

ageMin :289, ageMax :290, distanceKm :291
showGenders text[] default ["woman","man","non_binary"] :292–295
relationshipIntents text[] default ["long_term","meaningful_connection","life_partner"] :296–299
dealBreakerStrict boolean default true :300 — DEAD: declared, zero readers anywhere in src/ (grep repo-wide: only schema.ts:300 hits)
verifiedOnly :301, photosRequired :302, vaccinationPreference default "any" :303
createdAt/updatedAt :304–305; CHECKs on age/distance :307–313
There are NO per-category filter columns today. Category filtering (religion, kids, drinking…) exists only as session-scoped query params held in memory in the browser (src/components/app/filters.ts:82–106 — deliberately never persisted: "Search choices may reveal health, religion or orientation. Keep the live panel in memory," filters.ts:85–87).

A3. The feed pipeline — src/app/api/profiles/route.ts (569 lines, end to end)
Auth required (:55–64; anonymous = 401).
Viewer personalization (:80–118): reads viewer's vaccinationStatus, isVerified, values, interests, relationshipGoals (:82–92), collects blocks both directions (:100–106) and every profile the viewer swiped (:112–116) into hiddenIds.
Standing preferences base (:120–148): one select() from discovery_preferences (:133–137) seeds baseAgeMin/Max, baseGenders, baseIntents, baseVerifiedOnly, basePhotosRequired, baseVax, baseDistance (:139–147). Query params override; absent param = saved base (:151–193). dealBreakerStrict is not read here (nothing reads it).
The one SQL query (:204–213) filters ONLY global visibility: profile_status='active' and discoverable and onboarding_stage='ready' and handle is distinct from 'preview_visitor' plus suppression exclusion (:208–212). No viewer preference is a SQL predicate.
Ranking engine (:294–366): scoreOf = vax-affinity (50/25/20/10/5 tiers, :337–343) + completeness×18 (:346, counter :311–331 — counts religion/marital/hasKids/wantsKids/drinking/smoking etc. :314–325) + recency (:349–353) + freshness (:356–358) + random jitter×4 (:361). rows.sort :366.
PASS ONE — "the room" (:385–412): per-candidate drops for own-card/blocks/discoverPrivacy/snooze/incognito. Facets are tallied from the room before viewer filters (:414–469; facetsOnly=1 early-return :471) — "Counting after the viewer's filters would make every number move as they toggle" (:388–390).
PASS TWO — viewer's hard filters (:473–518): each param drops the candidate: photos :479, vax :480, verified :481, online :482–487, new :488, mixers :489, genders :490, age :491–492, lifestyle :493, interests :494, intents :495, occupation :496, education :497, religion :498, marital :499, kids :500, wantsKids :501, drinking :502, smoking :503, language :504, distance :506–518. Unanswered optional fields are excluded by any matching filter (!row.religion || !religions.includes(...) :498 — same pattern for all).
Serialization (:520–563): public card fields incl. values/interests/lifestyle/relationshipGoals (:538–541), inCommon (:548–552), vaccinationStatus (:557). Route exported as GET with withMemberApiErrors (:569).
Hard vs scoring today: every viewer preference in PASS TWO is a hard drop; the only soft signal is vax-affinity + completeness/recency in scoreOf. There is no soft "preference" tier for category fields and no non-negotiable mechanism — NOT FOUND anywhere in the pipeline.

A4. Facets — built from the room, keyed per field
RoomFacets type (filters.ts:60–80); tally/tallyMany over visible (route:419–443); facet object :444–469 covers religion, marital, kids, wantsKids, drinking, smoking, language, education (+ lifestyle/interests/intents). The live filter modal fetches them with facetsOnly=1 (prototype/filters.tsx:24) and merges facet keys into filter options (filters.tsx:27, 34, 36).

A5. Two dead things the task's warning predicted (surfaced, not adapted)
src/components/app/filter-panel.tsx — exports FilterPanel (filter-panel.tsx:251). Imported by NOTHING (repo-wide grep). Dead code.
src/components/app/home-deck.tsx — imported by NOTHING. The live deck is DiscoverScreen (prototype/screens.tsx:33), rendered by src/app/app/page.tsx (AppShell → DiscoverScreen).
dealBreakerStrict (schema.ts:300) and user_profiles.dealBreakers (:134): dealBreakers is written only by settings-view.tsx (:897, :1169–1180) — the component proven dead in Task 5 — and displayed in member-detail.tsx:75. The feed never reads either. Lesson applied in C: the new non-negotiable flag must be read by the feed route on day one, with a contract test proving it.
A6. Writers/readers of preference state
Standing prefs write: POST /api/settings validates + upserts discovery_preferences (settings/route.ts:160–176 — intents whitelist :160–162, verifiedOnly :164, photosRequired :165, vaccinationPreference enum :166–172, upsert :173–176). Reads it back in GET (:24).
Session filters: in-memory module state only (filters.ts:88–106); PreferencesForm mirrors a subset into session state after saving standing prefs (prototype/settings.tsx:54).
Profile values write: POST /api/profile/me — strict whitelist COLUMN (profile/me/route.ts:176–193), string fields trimmed with no enum validation (:228–229; enum enforcement today lives only in the UI option lists).
Values read by the editor UI: GET /api/profile/me (:40–45 select *).
B. Data model (recommendation + enums + migration sketch)
Recommendation: reuse 4 existing columns + add 9 value columns to user_profiles + add 2 columns to discovery_preferences. No new tables.
Reasoning. (1) Values already live on user_profiles and the whole pipeline reads that row wholesale (select() … from(userProfiles) route:204–206; completeness :311–331; serialization :526–563) — a parallel table would force a join into the hottest read path and a second write path. (2) Filters are strictly 1:1 with the member and already have a home row: discovery_preferences is read by the feed in the same query that seeds every base filter (route:133–137), and POST /api/settings already upserts it (settings/route.ts:173–176) — two ADD COLUMNs ride existing RLS/policies/grants (table-level privileges automatically cover new columns) with zero new policy surface, versus a new table needing the full vault-style RLS/grant/policy ceremony (20261126000000_mutual_filter_vault.sql:32–52). (3) The vault precedent used new tables because vault data is a new entity with a different threat model (encrypted payload, digest rows); these columns are ordinary public preferences on existing entities. (4) check:migrations byte-identity (check-migrations.mjs:50–61) forbids editing applied migration FILES — ALTER TABLE … ADD COLUMN in a new migration file is additive and replays cleanly.

Value columns added to user_profiles (all nullable; NULL = "hasn't answered"; reuse religion:155, wantsKids:158, drinking:159 as-is):

text

diet text, cannabis text, fitness_level text, school_preference text,
practice_level text, political_lean text, living_setting text,
relocation_openness text,        -- each + CHECK (col is null or col in (...))
pets text[] not null default '{}'  -- CHECK (pets <@ allowed array)
Filter columns added to discovery_preferences:

text

filter_values   jsonb not null default '{}'::jsonb   -- { "<key>": ["<enum>", ...] }
non_negotiables text[] not null default '{}'          -- subset of the 12 keys
-- CHECK (jsonb_typeof(filter_values) = 'object')
-- CHECK (non_negotiables <@ array['diet','alcohol','cannabis','fitness','schooling','wants_kids','religion','practice','politics','living_setting','pets','relocation'])
Enum values stored in filters: snake_case canonical values; labels live only in the UI registry (today's columns store display strings like "Want kids" — that inconsistency is flagged in H4).

Closed enums (mobile-friendly; grouped sensibly; NOT 40 religions)
Key	Values (canonical)	Count
diet	omnivore, pescatarian, vegetarian, vegan, halal, kosher, other, prefer_not_to_say	8
alcohol	never, rarely, socially, regularly, sober, prefer_not_to_say	6
cannabis	never, socially, regularly, prefer_not_to_say	4
fitness	rarely, moderate, dedicated, athlete, prefer_not_to_say	5
wants_kids	reuse existing column; canonicalize to: want_kids, dont_want_kids, open_to_kids, not_sure, prefer_not_to_say (editor/filter mismatch today — H4)	5
schooling	homeschool, public_school, private_school, undecided, prefer_not_to_say	5
religion	reuse existing religionOptions (onboarding-data.ts:237–239, 29 values incl. Other/PNTS) — no new enum; the live Pills component already handles >15 options with search + "Show all" disclosure (prototype/filters.tsx:12–14)	29
practice	daily, weekly, holidays, rarely, secular, prefer_not_to_say	6
politics	progressive, liberal, moderate, conservative, libertarian, apolitical, prefer_not_to_say	7
living_setting	urban, suburban, rural, homestead	4
pets	dog_owner, cat_owner, both, other_pets, no_pets, allergic, prefer_not_to_say	7
relocation	open, considering, not_open, prefer_not_to_say	4
Every enum ≤ 29 options; nothing exceeds one scroll + search disclosure.

Migration sketch + manifest/pin impact
New file supabase/migrations/20261128000000_four_category_filters.sql (sorts after 20261126000000; version uniqueness holds):

SQL

-- Four-Category Filter System (additive): closed-enum public preference values
-- plus per-member filter selections and non-negotiable flags. Nothing existing
-- is modified, renamed or dropped. vaccination_status is deliberately untouched.

alter table public.user_profiles
  add column if not exists diet text;
-- … (one ADD COLUMN per key) …
alter table public.user_profiles
  add constraint user_profiles_diet_check
    check (diet is null or diet in ('omnivore','pescatarian','vegetarian','vegan','halal','kosher','other','prefer_not_to_say'));
-- … CHECKs per column; pets: check (pets <@ array['dog_owner','cat_owner','both','other_pets','no_pets','allergic','prefer_not_to_say'])

alter table public.discovery_preferences
  add column if not exists filter_values jsonb not null default '{}'::jsonb,
  add column if not exists non_negotiables text[] not null default '{}',
  add constraint discovery_preferences_filter_values_json_check
    check (jsonb_typeof(filter_values) = 'object'),
