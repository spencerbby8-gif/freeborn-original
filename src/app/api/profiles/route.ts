import { withSignedPhotos } from "@/lib/photo-sign";
import { withMemberApiErrors } from "@/lib/member-api-errors";
import { and, eq, getTableColumns, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { memberExclusions, dailyLikeUsage, discoveryPreferences, eventInterests, matches, profilePhotos, userPrivateLocations, userPrivateSettings, userProfiles, userSwipes } from "@/db/schema";
import { likesQuotaPayload, utcDay } from "@/lib/daily-like-quota";
import { resolvePhotoUrl } from "@/lib/photo-url";
import { suppressedUserIds } from "@/lib/identity-resolve";
import { getMember } from "@/lib/app-auth";
import { activeSuspensionSql } from "@/lib/suspension";
import { ageFromBirthDate } from "@/lib/age";
import { coordinateOrigin } from "@/lib/coordinate-origin";
import { PREFERENCE_REGISTRY, ONBOARDING_GATE_SKIP_KEY, ONBOARDING_GATE_SKIP_VALUE, ONBOARDING_GATE_MIN_MUST_MATCH } from "@/lib/vault-schema";

/* Registry-driven candidate answers (Addition 1: no column mapping lives here).
   drizzle's own table metadata provides DB column name -> row property; the
   registry provides key -> DB column. A key backed by an array column (pets)
   answers with its array; a text column answers with one value; unset = []. */
const profileFieldByDbColumn: Record<string, string> = Object.fromEntries(
  Object.entries(getTableColumns(userProfiles)).map(([prop, col]) => [col.name, prop])
);

function candidateAnswers(row: (typeof userProfiles.$inferSelect), key: string): string[] {
  const def = PREFERENCE_REGISTRY[key];
  if (!def || !def.column) return [];
  const field = profileFieldByDbColumn[def.column];
  if (!field) return [];
  const raw = (row as Record<string, unknown>)[field];
  if (Array.isArray(raw)) return raw.map((v) => String(v));
  return typeof raw === "string" && raw.trim() ? [raw.trim()] : [];
}

/* Stored selections and flags are sanitized at read time too: only public
   registry keys with enum-valid non-empty answers survive, and a non-negotiable
   flag whose key has no stored selection is dropped rather than allowed to
   silently widen or narrow the deck (the write path refuses such state; this is
   the belt-and-braces half of that invariant). */
function sanitizeFilterValues(raw: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const def = PREFERENCE_REGISTRY[key];
    if (!def || def.sensitivity !== "public" || !Array.isArray(value)) continue;
    const unique = [...new Set(value.filter((v): v is string => typeof v === "string" && def.values.includes(v)))];
    if (unique.length) out[key] = unique;
  }
  return out;
}

function sanitizeNonNegotiables(raw: unknown, selections: Record<string, string[]>): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw)].filter(
    (k): k is string =>
      typeof k === "string" && Boolean(PREFERENCE_REGISTRY[k]) &&
      PREFERENCE_REGISTRY[k].sensitivity === "public" && Boolean(selections[k]?.length)
  );
}

export const dynamic = "force-dynamic";

/* ageFromBirthDate now lives in src/lib/age.ts — it was copy-pasted
   verbatim into this file and /api/profile/[id]. Duplicating the AGE
   function specifically is how an under-18 member survives a partial fix. */

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

const list = (v: string | null) =>
  v
    ? v
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
    : [];

/* The window behind the "active today" filter. It is 24 hours, and the filter is
   now labelled with that number instead of the word "Online", which a 24-hour
   window does not mean. The badge on a card uses the tighter tiers below. */
const ONLINE_WINDOW_MS = 24 * 60 * 60 * 1000;

async function readDiscovery(request: Request) {
  /* B6. This endpoint returns real members' names, ages, cities, occupations
     and photographs. Authentication used to be OPTIONAL here: the Bearer token
     was read only to personalise the deck, so an anonymous caller fell through
     to the same query and received live member data.

     Measured on the live preview deployment before this guard:
       GET /api/profiles   (no cookie, no Bearer)   -> 200
       {"profiles":[{"id":"772a1827-...","name":"Spencer","age":23,
        "gender":"man","city":"Abraka","occupation":"Business owner", ...}]}

     That made the member directory public and crawlable, which is exactly what
     Privacy Policy clause 5 promises it is not. For a dating service used by
     people who are publicly identifiable by their health views, an open
     directory of faces and cities is a safety failure, not a technicality. */
  let viewer;
  try {
    viewer = await getMember(request);
  } catch {
    console.error("[member-profile] Member lookup unavailable");
    return Response.json({ error: "We couldn’t load profiles right now. Please try again." }, { status: 503 });
  }
  if (!viewer) {
    return Response.json({ error: "Not signed in." }, { status: 401 });
  }

  /* Signed-in viewer: their own card must never appear in their own deck,
     blocked members never appear in either direction, and the viewer's own
     vaccination stance powers the values-affinity ranking. */
  let viewerId: string | null = viewer.id;
  let viewerVax = "prefer_not_to_say";
  let viewerVerified = false;
  let viewerValues: string[] = [];
  let viewerInterests: string[] = [];
  let viewerGoals: string[] = [];
  let viewerProfileCity = "";
  let viewerProfileRegion = "";
  const hiddenIds = new Set<string>();
  /* Blocks and the viewer's own swipes both feed hiddenIds, but the ruling
     H3 empty state must tell them apart: a blocked member is gone for good,
     while a swiped card is a card this member already acted on — Reset deck
     brings passes back, so exhaustion-by-swiping is the soft "That's everyone"
     empty, never the non-negotiable hard empty. */
  const blockedIds = new Set<string>();
  /* The viewer is already resolved above, so the personalisation block runs
     unconditionally. It used to be gated on the presence of a Bearer header,
     which silently skipped blocks, swipes and preferences for any member
     authenticated by SSR cookie instead. */
  {
    if (viewerId) {
      const [viewerRow] = await db
        .select({
          vaccinationStatus: userProfiles.vaccinationStatus,
          isVerified: userProfiles.isVerified,
          values: userProfiles.values,
          interests: userProfiles.interests,
          relationshipGoals: userProfiles.relationshipGoals,
          city: userProfiles.city,
        })
        .from(userProfiles)
        .where(eq(userProfiles.id, viewerId))
        .limit(1);
      if (viewerRow) {
        viewerVax = viewerRow.vaccinationStatus;
        viewerValues = viewerRow.values ?? [];
        viewerInterests = viewerRow.interests ?? [];
        viewerGoals = viewerRow.relationshipGoals ?? [];
        viewerVerified = viewerRow.isVerified;
        viewerProfileCity = viewerRow.city ?? "";
      }
      const blocks = await db
        .select({ blockerId: memberExclusions.blockerId, blockedId: memberExclusions.blockedId })
        .from(memberExclusions)
        .where(or(eq(memberExclusions.blockerId, viewerId), eq(memberExclusions.blockedId, viewerId)));
      for (const b of blocks) {
        const other = b.blockerId === viewerId ? b.blockedId : b.blockerId;
        blockedIds.add(other);
        hiddenIds.add(other);
      }

      /* No silent recycling: every profile this member already swiped
         (pass, like, or superlike) stays out of the deck. Liked members
         live in the Likes tab; passed members return only if the member
         deliberately resets them. */
      const swiped = await db
        .select({ likedId: userSwipes.likedId })
        .from(userSwipes)
        .where(eq(userSwipes.likerId, viewerId));
      for (const s of swiped) hiddenIds.add(s.likedId);
    }
  }

  /* Standing preferences (Settings → Discovery) are the BASE filter for a
     signed-in viewer; the filter panel's query params refine a session on
     top. The settings screen has always displayed these values — the deck
     now honors them. No stored row → no base restriction (old behavior). */
  let baseAgeMin = NaN;
  let baseAgeMax = NaN;
  let baseGenders: string[] = [];
  let baseIntents: string[] = [];
  let baseVerifiedOnly = false;
  let basePhotosRequired = true;
  let baseVax = "any";
  let baseDistance = NaN;
  let storedFilterValues: unknown;
  let storedNonNegotiables: unknown;
  if (viewerId) {
    const [prefs] = await db
      .select()
      .from(discoveryPreferences)
      .where(eq(discoveryPreferences.userId, viewerId))
      .limit(1);
    if (prefs) {
      baseAgeMin = prefs.ageMin;
      baseAgeMax = prefs.ageMax;
      baseGenders = prefs.showGenders ?? [];
      baseIntents = prefs.relationshipIntents ?? [];
      baseVerifiedOnly = prefs.verifiedOnly;
      basePhotosRequired = prefs.photosRequired;
      baseVax = prefs.vaccinationPreference ?? "any";
      baseDistance = prefs.distanceKm;
      storedFilterValues = prefs.filterValues;
      storedNonNegotiables = prefs.nonNegotiables;
    }
  }

  /* Four-Category Filter selections (soft scoring) and non-negotiable flags
     (hard filters), stored on the same discovery_preferences row as the base
     preferences above. Empty for every member who has not set preferences —
     which must leave the deck byte-identical to the pre-feature ranking. */
  const viewerFilterValues = sanitizeFilterValues(storedFilterValues);
  const viewerNonNegotiables = sanitizeNonNegotiables(storedNonNegotiables, viewerFilterValues);

  /* Onboarding Non-Negotiables Gate (DECISIONS.md #5; rulings 2026-11-29):
     a member with FEWER than the gate minimum (3) non-negotiables who never
     explicitly skipped the onboarding gate gets needsOnboardingGate on the
     deck response — the
     DiscoverScreen redirects them to /onboarding?gate=1, so the deck cannot
     be reached by URL. The skip marker is the reserved flow-state key in
     filter_values (see vault-schema.ts), read here BEFORE sanitization
     because sanitizeFilterValues strips non-registry keys by design. */
  const rawGateValues =
    typeof storedFilterValues === "object" && storedFilterValues !== null && !Array.isArray(storedFilterValues)
      ? (storedFilterValues as Record<string, unknown>)
      : null;
  const skippedGate =
    Array.isArray(rawGateValues?.[ONBOARDING_GATE_SKIP_KEY]) &&
    (rawGateValues[ONBOARDING_GATE_SKIP_KEY] as unknown[]).includes(ONBOARDING_GATE_SKIP_VALUE);
  const needsOnboardingGate = viewerNonNegotiables.length < ONBOARDING_GATE_MIN_MUST_MATCH && !skippedGate;

  const url = new URL(request.url);
  const vaxParam = url.searchParams.get("vax"); // any | vaccinated | unvaccinated
  const vax = vaxParam !== null ? vaxParam : baseVax;
  const verifiedOnly = url.searchParams.has("verified") ? url.searchParams.get("verified") === "1" : baseVerifiedOnly;
  const onlineOnly = url.searchParams.get("online") === "1";
  const genderParam = list(url.searchParams.get("gender"));
  const genders = url.searchParams.has("gender") ? genderParam : baseGenders;
  const lifestyle = list(url.searchParams.get("lifestyle"));
  const interests = list(url.searchParams.get("interests"));
  const intentParams = list(url.searchParams.get("intent"));
  const intents = url.searchParams.has("intent") ? intentParams : baseIntents;
  const occupations = list(url.searchParams.get("occupation"));
  const educations = list(url.searchParams.get("education"));
  const religions = list(url.searchParams.get("religion"));
  const marital = list(url.searchParams.get("marital"));
  const kids = list(url.searchParams.get("kids"));
  const drinking = list(url.searchParams.get("drinking"));
  const smoking = list(url.searchParams.get("smoking"));
  const languages = list(url.searchParams.get("language"));
  const wantsKids = list(url.searchParams.get("wantsKids"));
  const newOnly = url.searchParams.get("new") === "1";
  const mixersOnly = url.searchParams.get("mixers") === "1";
  /* The filter panel needs the counts and nothing else. Facets describe the room
     before any of the viewer's filters, so they are identical with or without
     params, and skipping pass two keeps this from shipping the whole deck to a
     modal that only wanted numbers. */
  const facetsOnly = url.searchParams.get("facetsOnly") === "1";
  /* Photos used to be a standing preference with no control in the filter panel,
     so it removed members invisibly. "0" and "1" override it; absent means the
     saved preference still decides. */
  const photosParam = url.searchParams.get("photos");
  const photosRequired =
    photosParam === "0" ? false : photosParam === "1" ? true : basePhotosRequired;
  const ageMinParam = url.searchParams.get("ageMin");
  const ageMaxParam = url.searchParams.get("ageMax");
  const ageMin = ageMinParam !== null ? Number(ageMinParam) : baseAgeMin;
  const ageMax = ageMaxParam !== null ? Number(ageMaxParam) : baseAgeMax;
  const distanceParam = url.searchParams.get("distance");
  const origin = coordinateOrigin(url.searchParams);
  // 500 means "Anywhere" — treat it (and anything above) as no cap at all.
  const effectiveDistance = distanceParam !== null ? Number(distanceParam) : baseDistance;
  const distance = Number.isFinite(effectiveDistance) && effectiveDistance < 500 ? effectiveDistance : NaN;
  let fromLat = origin?.latitude ?? NaN;
  let fromLng = origin?.longitude ?? NaN;

  /* SUPPRESSION IS REAL, NOT DECORATIVE.
     moderation-policy.ts documents suppression's three effects; effect 1 is "not in the
     discovery deck". A tier that no query honours is exactly the "we told you it is
     enforced but nothing changed" failure that makes an enforcement system worse than
     none, so the exclusion is applied here, at the only place the deck is built.
     Existing conversations and profile links keep working, by design: suppression
     removes reach, not access. */
  const suppressed = await suppressedUserIds();

  const rows = await db
    .select()
    .from(userProfiles)
    .where(
      sql`${userProfiles.profileStatus} = 'active'
        and ${userProfiles.discoverable} = true
        and ${userProfiles.onboardingStage} = 'ready'
        and ${userProfiles.handle} is distinct from 'preview_visitor'
        and not ${activeSuspensionSql(userProfiles.id)}
        ${suppressed.length ? sql`and ${userProfiles.id} not in (${sql.raw(suppressed.map((u) => `'${u}'`).join(","))})` : sql``}`
    );

  /* (Feed ordering moved below — the ranking engine runs after the photo and
     location maps exist so it can score with complete facts.) */

  const likeRows = await db
    .select({ likedId: userSwipes.likedId, likeCount: sql<number>`count(*)::int` })
    .from(userSwipes)
    .where(eq(userSwipes.action, "like"))
    .groupBy(userSwipes.likedId);
  const countByProfile = new Map(likeRows.map((r) => [r.likedId, r.likeCount]));

  /* Privacy controls per candidate: snooze (discovery_paused), incognito,
     and the display flags the card should honor (hide distance / active). */
  const privRows = await db
    .select({
      userId: userPrivateSettings.userId,
      discoveryPaused: userPrivateSettings.discoveryPaused,
      incognito: userPrivateSettings.incognito,
      hideDistance: userPrivateSettings.hideDistance,
      hideActiveStatus: userPrivateSettings.hideActiveStatus,
    })
    .from(userPrivateSettings);
  const privByUser = new Map(privRows.map((r) => [r.userId, r]));

  /* Incognito members are visible only to members they liked or matched
     with (Bumble semantics) — everyone else never sees their card. */
  /* AUDIT NOTE (2026-11-09, acceptance evidence): the `admirerIds.has(row.id)` half of the
     exception below is unreachable in the deck. An admirer is by definition a member who
     already liked this profile, and the "no silent recycling" rule above adds every swiped
     profile to `hiddenIds`, which is applied before this loop. The incognito exclusion
     itself is exercised and passes; the admirer carve-out can only ever matter for a
     surface that does not filter swiped profiles. Recorded rather than silently removed,
     because changing either rule is a product decision, not a test fix. */
  const admirerIds = new Set<string>();
  const mutualIds = new Set<string>();
  if (viewerId) {
    const admirerRows = await db
      .select({ likerId: userSwipes.likerId })
      .from(userSwipes)
      .where(and(eq(userSwipes.likedId, viewerId), eq(userSwipes.action, "like")));
    for (const r of admirerRows) admirerIds.add(r.likerId);
    const myMatches = await db
      .select({ userA: matches.userA, userB: matches.userB })
      .from(matches)
      .where(and(or(eq(matches.userA, viewerId), eq(matches.userB, viewerId)), eq(matches.status, "active")));
    for (const m of myMatches) {
      mutualIds.add(m.userA === viewerId ? m.userB : m.userA);
    }
  }

  const photos = await db.select().from(profilePhotos);
  const photoByUser = new Map<string, { storagePath: string; isPrimary: boolean }>();
  const photosByUser = new Map<string, string[]>();
  const ordered = [...photos].sort((a, b) =>
    a.isPrimary === b.isPrimary ? a.position - b.position : a.isPrimary ? -1 : 1
  );
  for (const photo of ordered) {
    const existing = photoByUser.get(photo.userId);
    if (!existing || (photo.isPrimary && !existing.isPrimary)) photoByUser.set(photo.userId, photo);
    const l = photosByUser.get(photo.userId) ?? [];
    l.push(photo.storagePath);
    photosByUser.set(photo.userId, l);
  }

  const locations = await db.select().from(userPrivateLocations);
  const locByUser = new Map(locations.map((l) => [l.userId, l]));
  // A saved distance cap must work without asking the browser for GPS again.
  const savedOrigin=locByUser.get(viewer.id);
  if(!Number.isFinite(fromLat)||!Number.isFinite(fromLng)){
    fromLat=savedOrigin?.latitude??NaN;fromLng=savedOrigin?.longitude??NaN;
  }
  const haveOrigin=Number.isFinite(fromLat)&&Number.isFinite(fromLng);
  /* B1 — privacy-preserving place origin. A manual-city member stores a city
     and NO coordinates, so a capped search must run on the city name instead
     of failing the whole deck for the viewer or hiding every place-only
     member. Coarse granularity is CITY only (owner ruling): a region never
     stands in for a distance reading. Coordinates stay untouched: nothing is
     geocoded and no precision is invented. */
  const normPlace=(v?:string|null)=>(v??"").trim().toLowerCase();
  const viewerCity=normPlace(savedOrigin?.city)||normPlace(viewerProfileCity);
  const havePlace=viewerCity!=="";
  if(Number.isFinite(distance)&&!haveOrigin&&!havePlace&&!facetsOnly)return Response.json({profiles:[],locationRequired:true,error:"A distance filter needs your location. Add your city location in onboarding or choose Anywhere."});

  /* Who has asked for a mixer. At most one city per member, written only when
     they ask, so this is a stated intention and can be filtered and counted
     without inferring anything about anybody. */
  const mixerRows = await db.select({ userId: eventInterests.userId }).from(eventInterests);
  const mixerByUser = new Set(mixerRows.map((m) => m.userId));

  /* =========================================================================
     FREEBORN RANKING ENGINE
     Hard filters above are absolute truth — whatever a member filters for is
     exactly what they get. Below that, visibility is earned, gently:
       1. Values affinity  — unvaccinated members see unvaccinated people
                             first (a boost, never a forced exclusion unless
                             their own filter demands one).
       2. Completeness     — finished profiles rise, capped so new members
                             still get real exposure.
       3. Recency          — active members surface first.
       4. Freshness        — brand-new members get discovered.
       5. Diversity jitter — the deck never hardens into one fixed order.
     ========================================================================= */

  const DAY = 24 * 60 * 60 * 1000;
  const rankNow = Date.now();

  const completenessOf = (r: (typeof rows)[number]): number => {
    let filled = 0;
    const total = 12;
    if (r.displayName) filled++;
    if (r.birthDate) filled++;
    if (r.city) filled++;
    if (r.bio) filled++;
    if (r.occupation) filled++;
    if (r.language) filled++;
    if (r.religion) filled++;
    if (r.maritalStatus) filled++;
    if (r.hasKids) filled++;
    if (r.wantsKids) filled++;
    if (r.drinking) filled++;
    if (r.smoking) filled++;
    let bonus = 0;
    if ((r.values ?? []).length > 0) bonus += 2;
    if ((r.interests ?? []).length > 0) bonus += 2;
    if (Array.isArray(r.promptAnswers) && r.promptAnswers.length > 0) bonus += 2;
    return Math.min(1, (filled + bonus) / (total + 6));
  };

  const scoreOf = (r: (typeof rows)[number]): number => {
    let score = 0;

    // 1) Values affinity.
    if (viewerVax === "unvaccinated") {
      score += r.vaccinationStatus === "unvaccinated" ? 50 : r.vaccinationStatus === "prefer_not_to_say" ? 25 : 0;
    } else if (viewerVax === "vaccinated") {
      score += r.vaccinationStatus === "vaccinated" ? 20 : r.vaccinationStatus === "prefer_not_to_say" ? 10 : 0;
    } else {
      score += r.vaccinationStatus === viewerVax ? 10 : 5;
    }

    // 2) Completeness — a gentle, capped lift (max +18).
    score += completenessOf(r) * 18;

    // 3) Recency.
    const activeAt = r.lastActiveAt ? r.lastActiveAt.getTime() : 0;
    const idle = rankNow - activeAt;
    if (idle < DAY) score += 15;
    else if (idle < 3 * DAY) score += 9;
    else if (idle < 7 * DAY) score += 4;

    // 4) Freshness.
    const memberAge = rankNow - r.createdAt.getTime();
    if (memberAge < 14 * DAY) score += 12;
    else if (memberAge < 30 * DAY) score += 6;

    // 5) Diversity jitter.
    score += Math.random() * 4;

    return score;
  };

  rows.sort((a, b) => scoreOf(b) - scoreOf(a));

  const nowMs = Date.now();
  const DAY_MS = 24 * 60 * 60 * 1000;
  const NEW_MEMBER_MS = 14 * DAY_MS;

  /* Presence tiers, and the reason the badge no longer says "Online" for
     everybody it saw in the last day. /api/heartbeat is throttled to one real
     write per member per 2 minutes, so 15 minutes is a defensible "now". A
     member who hides their active status gets null and the card shows nothing. */
  const presenceOf = (lastActiveAt: Date | null, hidden: boolean) => {
    if (hidden || lastActiveAt == null) return null;
    const idle = nowMs - lastActiveAt.getTime();
    if (idle < 15 * 60 * 1000) return "now";
    if (idle < DAY_MS) return "today";
    if (idle < 7 * DAY_MS) return "week";
    return null;
  };

  /* PASS ONE: who this member is allowed to see at all. Their own card, blocks,
     the other member's discoverPrivacy, snooze and incognito. None of that is a
     preference the viewer set, so this set is "the room", and it is what the
     facet counts below describe. Counting after the viewer's filters would make
     every number move as they toggle, which tells them nothing. */
  const visible: Array<{
    row: (typeof rows)[number];
    hideDistance: boolean;
    hideActiveStatus: boolean;
  }> = [];
  /* Cards this member's own swipes hide (everything else in PASS ONE already
     said no) — kept out of the deck but counted for the ruling H3 test. */
  const swipedRoomIds = new Set<string>();
  for (const row of rows) {
    if (viewerId && row.id === viewerId) continue;
    if (blockedIds.has(row.id)) continue;
    const dp = (row as { discoverPrivacy?: string }).discoverPrivacy ?? "everyone";
    if (!["everyone", "verified", "unvaccinated"].includes(dp)) continue;
    if (dp === "verified" && !viewerVerified) continue;
    if (dp === "unvaccinated" && viewerVax !== "unvaccinated") continue;
    const priv = privByUser.get(row.id);
    if (priv?.discoveryPaused) continue;
    if (priv?.incognito && !(viewerId && (admirerIds.has(row.id) || mutualIds.has(row.id)))) {
      continue;
    }
    if (hiddenIds.has(row.id)) {
      swipedRoomIds.add(row.id);
      continue;
    }
    visible.push({
      row,
      hideDistance: priv?.hideDistance ?? false,
      hideActiveStatus: priv?.hideActiveStatus ?? false,
    });
  }

  /* Facets: how many members of the room have actually answered each field, and
     with which values. In a room this size a filter is dangerous rather than
     merely narrow, because every one of these fields is optional. The panel can
     now say "nobody has stated a religion yet" before the member toggles it,
     instead of emptying the deck and leaving them to guess why. */
  const tally = (get: (r: (typeof rows)[number]) => string | null | undefined) => {
    const values: Record<string, number> = {};
    let stated = 0;
    for (const v of visible) {
      const key = (get(v.row) ?? "").trim();
      if (!key) continue;
      stated += 1;
      values[key] = (values[key] ?? 0) + 1;
    }
    return { stated, values };
  };
  const tallyMany = (get: (r: (typeof rows)[number]) => string[] | null | undefined) => {
    const values: Record<string, number> = {};
    let stated = 0;
    for (const v of visible) {
      const arr = get(v.row) ?? [];
      if (!arr.length) continue;
      stated += 1;
      for (const item of arr) {
        const key = (item ?? "").trim();
        if (key) values[key] = (values[key] ?? 0) + 1;
      }
    }
    return { stated, values };
  };
  const facets = {
    total: visible.length,
    withPhoto: visible.filter((v) => photoByUser.has(v.row.id)).length,
    verified: visible.filter((v) => v.row.isVerified).length,
    newMembers: visible.filter((v) => nowMs - v.row.createdAt.getTime() < NEW_MEMBER_MS).length,
    openToMixers: visible.filter((v) => mixerByUser.has(v.row.id)).length,
    activeToday: visible.filter(
      (v) =>
        !v.hideActiveStatus &&
        v.row.lastActiveAt != null &&
        nowMs - v.row.lastActiveAt.getTime() < DAY_MS
    ).length,
    gender: tally((r) => r.gender),
    occupation: tally((r) => r.occupation),
    religion: tally((r) => r.religion),
    marital: tally((r) => r.maritalStatus),
    kids: tally((r) => r.hasKids),
    wantsKids: tally((r) => r.wantsKids),
    drinking: tally((r) => r.drinking),
    smoking: tally((r) => r.smoking),
    language: tally((r) => r.language),
    education: tally((r) => r.educationLevel),
    lifestyle: tallyMany((r) => Array.from(new Set([...(r.lifestylePreferences??[]),...(r.values??[])]))),
    interests: tallyMany((r) => r.interests),
    intents: tallyMany((r) => r.relationshipGoals),
    /* Four-Category Filter facets — how many of the room answered each key
       (registry-driven candidate answers; array columns tally per value). Same
       room, same before-the-viewer's-filters rule as every facet above. */
    diet: tally((r) => candidateAnswers(r, "diet")[0] ?? null),
    alcohol: tally((r) => candidateAnswers(r, "alcohol")[0] ?? null),
    cannabis: tally((r) => candidateAnswers(r, "cannabis")[0] ?? null),
    fitness: tally((r) => candidateAnswers(r, "fitness")[0] ?? null),
    schooling: tally((r) => candidateAnswers(r, "schooling")[0] ?? null),
    practice: tally((r) => candidateAnswers(r, "practice")[0] ?? null),
    politics: tally((r) => candidateAnswers(r, "politics")[0] ?? null),
    living_setting: tally((r) => candidateAnswers(r, "living_setting")[0] ?? null),
    pets: tallyMany((r) => candidateAnswers(r, "pets")),
    relocation: tally((r) => candidateAnswers(r, "relocation")[0] ?? null),
  };

  if (facetsOnly) return Response.json({ profiles: [], facets });

  /* Honest scarcity accounting over the room (rulings H3 + C). Room-level on
     purpose, mirroring facets: these numbers must not move with the viewer's
     other session filters (age, distance, ...), or they stop meaning anything.
       nnSatisfying — candidates answering INSIDE every non-negotiable set.
       matchedCount — of those, how many also match at least one soft-only key.
     Zero preferences set => both counts are irrelevant and every flag below is
     suppressed: the deck must stay byte-identical to the pre-feature order. */
  const softOnlyKeys = Object.keys(viewerFilterValues).filter((k) => !viewerNonNegotiables.includes(k));
  const hasPreferences = viewerNonNegotiables.length > 0 || Object.keys(viewerFilterValues).length > 0;
  let nnSatisfying = 0;
  let nnSatisfyingRoom = 0;
  let matchedCount = 0;
  if (hasPreferences) {
    const hardOk = (row: (typeof rows)[number]) =>
      viewerNonNegotiables.every((key) => {
        const answers = candidateAnswers(row, key);
        return answers.length > 0 && answers.some((a) => (viewerFilterValues[key] ?? []).includes(a));
      });
    for (const { row } of visible) {
      if (!hardOk(row)) continue;
      nnSatisfying++;
      if (softOnlyKeys.some((key) => candidateAnswers(row, key).some((a) => viewerFilterValues[key].includes(a)))) {
        matchedCount++;
      }
    }
    /* Ruling H3 judges the room, not the deck: a card this member already
       swiped still proves someone nearby matches the non-negotiables, so
       exhaustion-by-swiping must fall through to the soft empty (Reset deck
       brings passes back) instead of the hard "nobody matches" state. */
    nnSatisfyingRoom = nnSatisfying;
    for (const row of rows) {
      if (swipedRoomIds.has(row.id) && hardOk(row)) nnSatisfyingRoom++;
    }
  }

  /* A.7: the deck shows today's honest remaining quota (server UTC day).
     One primary-key lookup; no effect on ranking or deck contents. It runs
     before every deck-shaped response — including the hard-empty one — so the
     caption always has the authoritative count to render (B11). */
  const [quotaRow] = await db
    .select({ consumed: dailyLikeUsage.consumed })
    .from(dailyLikeUsage)
    .where(
      and(
        eq(dailyLikeUsage.memberId, viewer.id),
        eq(dailyLikeUsage.usageDate, utcDay())
      )
    )
    .limit(1);

  /* Ruling H3: zero candidates satisfy all non-negotiables => dedicated empty
     state. The deck stays empty and no filter is ever relaxed; the notice copy
     is fixed (approved) and the UI attaches its invite/share CTA to the flag.
     Evaluated over nnSatisfyingRoom — the viewer's own swipes never trigger
     it (see the swipedRoomIds note above). */
  if (viewerNonNegotiables.length > 0 && nnSatisfyingRoom === 0) {
    return Response.json({
      profiles: [],
      facets,
      likesQuota: likesQuotaPayload(quotaRow?.consumed ?? 0),
      hardEmpty: true,
      hardEmptyNotice:
        "Nobody nearby matches all your non-negotiables yet. New members join every day — invite someone who does.",
    });
  }

  /* PASS TWO: the viewer's own filters, applied to the room. */
  const out = [];
  const matchedByCandidate = new Map<string, number>();
  for (const { row, hideDistance, hideActiveStatus } of visible) {
    const age = ageFromBirthDate(row.birthDate);
    const isNew = nowMs - row.createdAt.getTime() < NEW_MEMBER_MS;

    if (photosRequired && !photoByUser.has(row.id)) continue;
    if (vax && vax !== "any" && row.vaccinationStatus !== vax) continue;
    if (verifiedOnly && !row.isVerified) continue;
    if (
      onlineOnly &&
      !(!hideActiveStatus && row.lastActiveAt != null && nowMs - row.lastActiveAt.getTime() < ONLINE_WINDOW_MS)
    ) {
      continue;
    }
    if (newOnly && !isNew) continue;
    if (mixersOnly && !mixerByUser.has(row.id)) continue;
    if (genders.length && (!row.gender || !genders.includes(row.gender))) continue;
    if (Number.isFinite(ageMin) && (age === null || age < ageMin)) continue;
    if (Number.isFinite(ageMax) && (age === null || age > ageMax)) continue;
    if (lifestyle.length && !lifestyle.some((x) => [...(row.lifestylePreferences ?? []),...(row.values ?? [])].includes(x))) continue;
    if (interests.length && !interests.some((x) => (row.interests ?? []).includes(x))) continue;
    if (intents.length && !intents.some((x) => (row.relationshipGoals ?? []).includes(x))) continue;
    if (occupations.length && !occupations.includes(row.occupation??"")) continue;
    if (educations.length && !educations.includes(row.educationLevel??row.education??"")) continue;
    if (religions.length && !religions.includes(row.religion ?? "")) continue;
    if (marital.length && !marital.includes(row.maritalStatus ?? "")) continue;
    if (kids.length && !kids.includes(row.hasKids ?? "")) continue;
    if (wantsKids.length && !wantsKids.includes(row.wantsKids ?? "")) continue;
    if (drinking.length && !drinking.includes(row.drinking ?? "")) continue;
    if (smoking.length && !smoking.includes(row.smoking ?? "")) continue;
    if (languages.length && !languages.includes(row.language ?? "")) continue;

    /* Four-Category Filter hard rules: a non-negotiable key requires the
       candidate to have ANSWERED and to be INSIDE the viewer's selections for
       that key. Unanswered = excluded. A non-negotiable is never silently
       ignored — the write path refuses flags without selections, the read-side
       sanitizer drops orphaned flags, and the contract tests pin the behavior. */
    const hardOk = viewerNonNegotiables.every((key) => {
      const answers = candidateAnswers(row, key);
      return answers.length > 0 && answers.some((a) => (viewerFilterValues[key] ?? []).includes(a));
    });
    if (!hardOk) continue;
    matchedByCandidate.set(
      row.id,
      softOnlyKeys.reduce(
        (acc, key) => acc + (candidateAnswers(row, key).some((a) => viewerFilterValues[key].includes(a)) ? 1 : 0),
        0
      )
    );

    const loc = locByUser.get(row.id);
    let distanceKm: number | null = null;
    if (hideDistance) {
      // A yes/no distance filter is itself a location oracle, even if the
      // returned distance is null. Treat hidden distance like unknown distance
      // for bounded searches, independent of the supplied origin.
      if (Number.isFinite(distance)) continue;
    } else if (haveOrigin && loc?.latitude != null && loc?.longitude != null) {
      distanceKm = Math.round(haversineKm(fromLat, fromLng, loc.latitude, loc.longitude));
      if (Number.isFinite(distance) && distanceKm > distance) continue;
    } else if (Number.isFinite(distance)) {
      /* B1 — city fallback when a haversine fix is impossible (either side
         is place-only). Same city keeps the member visible at city
         granularity; distanceKm stays null because coarse data never
         invents a kilometre reading. Same region deliberately does NOT pass
         a finite cap (owner ruling): region-wide exposure would bypass the
         distance the member actually selected, and no preference exists that
         explicitly opts into region-wide matching. The strict rules around
         it are unchanged: hideDistance still excludes the card from a capped
         search, and a place-only member whose city does not match still
         fails the cap. */
      const candidateCity = normPlace(loc?.city) || normPlace(row.city);
      const sameCity = viewerCity !== "" && candidateCity !== "" && viewerCity === candidateCity;
      if (!sameCity) continue;
    }

    const prompts = Array.isArray(row.promptAnswers)
      ? (row.promptAnswers as Array<{ prompt?: string; answer?: string }>)
      : [];
    const firstPrompt = prompts[0];
    const traits = [...(row.values ?? []), ...(row.interests ?? [])].slice(0, 3);

    out.push({
      id: row.id,
      name: row.displayName ?? row.firstName ?? "Member",
      age,
      gender: row.gender ?? "",
      city: row.city ?? "",
      occupation: row.occupation ?? "",
      heightCm: row.heightCmProfile ?? row.heightCm,
      headline: row.bio ?? "",
      promptQuestion: firstPrompt?.prompt ?? "A value I will not compromise on\u2026",
      promptAnswer: firstPrompt?.answer ?? "",
      traits,
      values: row.values ?? [],
      interests: row.interests ?? [],
      lifestyle: row.lifestylePreferences ?? [],
      relationshipGoals: row.relationshipGoals ?? [],
      photo: resolvePhotoUrl(photoByUser.get(row.id)?.storagePath ?? ""),
      photos: (photosByUser.get(row.id) ?? []).map(resolvePhotoUrl),
      hasPhoto: photoByUser.has(row.id),
      hideDistance,
      hideActiveStatus,
      /* "In common" - honest shared traits, never a compatibility percentage. */
      inCommon: {
        values: (row.values ?? []).filter((v) => viewerValues.includes(v)),
        interests: (row.interests ?? []).filter((i) => viewerInterests.includes(i)),
        goals: (row.relationshipGoals ?? []).filter((g) => viewerGoals.includes(g)),
      },
      verified: row.isVerified,
      /* Replaces the old boolean isOnline, which the deck rendered as the word
         "Online" over a 24-hour window. */
      presence: presenceOf(row.lastActiveAt, hideActiveStatus),
      vaccinationStatus: row.vaccinationStatus,
      distanceKm: hideDistance ? null : distanceKm,
      likes: countByProfile.get(row.id) ?? 0,
      joinedAt: row.createdAt,
      isNew,
      openToMixers: mixerByUser.has(row.id),
    });
  }

  /* Ruling C: honest widening. Fewer than 5 members of the room satisfy the
     non-negotiables (but at least one does) => the deck re-ranks matched-first
     (stable sort — equal match counts keep the existing score order, so a
     member with no preferences sees byte-identical ordering) and the response
     says so in the approved fixed copy. Nothing is excluded that the
     non-negotiables admit, and nothing they exclude can ever appear. */
  const widening = viewerNonNegotiables.length > 0 && nnSatisfying > 0 && nnSatisfying < 5;
  if (widening) {
    out.sort((a, b) => (matchedByCandidate.get(b.id) ?? 0) - (matchedByCandidate.get(a.id) ?? 0));
  }
  return Response.json({
    profiles: out,
    ...(needsOnboardingGate ? { needsOnboardingGate: true } : {}),
    likesQuota: likesQuotaPayload(quotaRow?.consumed ?? 0),
    facets,
    ...(widening
      ? {
          widened: true,
          matchedCount,
          widenedNotice:
            "Few people match all your non-negotiables, so we're showing you more people. Your non-negotiables still always apply — members who match more of your preferences appear first.",
        }
      : {}),
  });
}

const getHandler = withMemberApiErrors(readDiscovery, "discovery-read");

export const GET = withSignedPhotos(getHandler);
