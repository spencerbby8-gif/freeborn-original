import { refuseSuspended } from "@/lib/access-guard";
import { rejectCrossOrigin } from "@/lib/request-guard";
import { createSupabaseClientForApi } from "@/lib/supabase/api-auth";
import { dbErrorMessage, normalizeDisplayName } from "@/lib/field-rules";
import { isPublicFilterKey, valuesInEnum, PUBLIC_FILTER_KEYS, ONBOARDING_GATE_SKIP_KEY, ONBOARDING_GATE_SKIP_VALUE } from "@/lib/vault-schema";

export async function GET(request: Request) {
  const supabase = await createSupabaseClientForApi(request);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email) return Response.json({ error: "Not signed in." }, { status: 401 });
  const restricted = await refuseSuspended(request, user.id);
  if (restricted) return restricted;

  const [profileRes, prefsRes, notifRes, privRes] = await Promise.all([
    supabase
      .from("user_profiles")
      .select(
        /* message_privacy and discover_privacy were read by the response below
           but never selected, so they always answered "everyone" no matter what
           the member had chosen. Since the Profile tab saves the whole object
           back, that wrong answer was then written over the real one. */
        "display_name, city, region, bio, occupation, education, discoverable, is_verified, onboarding_stage, message_privacy, discover_privacy, deal_breakers, interests, relationship_goals"
      )
      .eq("id", user.id)
      .maybeSingle(),
    supabase.from("discovery_preferences").select("*").eq("user_id", user.id).maybeSingle(),
    supabase.from("notification_preferences").select("*").eq("user_id", user.id).maybeSingle(),
    supabase.from("user_private_settings").select("*").eq("user_id", user.id).maybeSingle(),
  ]);

  const readError = [profileRes, prefsRes, notifRes, privRes].find((result) => result.error)?.error;
  if (readError) return Response.json({ error: "Couldn't load your settings. Please try again." }, { status: 500 });

  const profile = (profileRes.data ?? {}) as Record<string, unknown>;
  const prefs = (prefsRes.data ?? {}) as Record<string, unknown>;
  const notif = (notifRes.data ?? {}) as Record<string, unknown>;
  const priv = (privRes.data ?? {}) as Record<string, unknown>;

  return Response.json({
    account: { email: user.email },
    profile: {
      displayName: profile.display_name ?? "",
      interests: profile.interests ?? [],
      relationshipGoals: profile.relationship_goals ?? [],
      city: profile.city ?? "",
      region: profile.region ?? "",
      bio: profile.bio ?? "",
      occupation: profile.occupation ?? "",
      education: profile.education ?? "",
      discoverable: profile.discoverable ?? true,
      isVerified: profile.is_verified ?? false,
      stage: profile.onboarding_stage ?? "account_created",
      messagePrivacy: profile.message_privacy ?? "everyone",
      discoverPrivacy: profile.discover_privacy ?? "everyone",
      dealBreakers: Array.isArray(profile.deal_breakers)
        ? (profile.deal_breakers as string[])
        : [],
    },
    discovery: {
      relationshipIntents: prefs.relationship_intents ?? [],
      ageMin: prefs.age_min ?? 22,
      ageMax: prefs.age_max ?? 45,
      distanceKm: prefs.distance_km ?? 80,
      showGenders: prefs.show_genders ?? ["woman", "man", "non_binary"],
      verifiedOnly: prefs.verified_only ?? false,
      photosRequired: prefs.photos_required ?? true,
      vaccinationPreference: prefs.vaccination_preference ?? "any",
      /* Four-Category Filter selections (registry keys → match-any value lists)
         and non-negotiable flags. Read verbatim; validation happens on write. */
      filterValues: (prefs.filter_values ?? {}) as Record<string, string[]>,
      nonNegotiables: prefs.non_negotiables ?? [],
    },
    notifications: {
      matchAlerts: notif.match_alerts ?? true,
      messageAlerts: notif.message_alerts ?? true,
      likeAlerts: notif.like_alerts ?? true,
      profileActivity: notif.profile_activity ?? true,
    },
    privacy: {
      discoveryPaused: priv.discovery_paused ?? false,
      incognito: priv.incognito ?? false,
      hideDistance: priv.hide_distance ?? false,
      hideActiveStatus: priv.hide_active_status ?? false,
      readReceipts: priv.read_receipts ?? true,
    },
  });
}

export async function POST(request: Request) {
  const blocked=rejectCrossOrigin(request);if(blocked)return blocked;
  const supabase = await createSupabaseClientForApi(request);
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user?.email) return Response.json({ error: "Not signed in." }, { status: 401 });
  const restricted = await refuseSuspended(request, user.id);
  if (restricted) return restricted;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  const { profile, discovery, notifications, privacy } = (body ?? {}) as {
    profile?: Record<string, unknown>;
    discovery?: Record<string, unknown>;
    notifications?: Record<string, unknown>;
    privacy?: Record<string, unknown>;
  };

  try {
    if (profile) {
      if (profile.interests !== undefined && (!Array.isArray(profile.interests) || profile.interests.length > 20 || profile.interests.some((x: unknown) => typeof x !== "string" || !x.trim() || x.length > 60))) {
        return Response.json({ error: "Choose at most 20 interests, each between 1 and 60 characters." }, { status: 400 });
      }
      const patch: Record<string, unknown> = {};
      /* Was `.slice(0, 40)`, which truncated but never checked the floor. The
         production CHECK allows NULL or 2..40, so an empty string violated it and
         the member got a 500 reading "Unknown error". Empty now means "leave it
         alone", which is what a member with no name yet needs in order to save
         anything else on this tab at all. */
      if (profile.displayName !== undefined) {
        const name = normalizeDisplayName(profile.displayName);
        if (!name.ok) return Response.json({ error: name.error }, { status: 400 });
        if (name.write) patch.display_name = name.value;
      }
      if (Array.isArray(profile.interests)) patch.interests = [...new Set(profile.interests.map((x: string) => x.trim()))];
      if (typeof profile.city === "string") patch.city = profile.city.slice(0, 60);
      if (typeof profile.region === "string") patch.region = profile.region.slice(0, 60);
      if (typeof profile.bio === "string") patch.bio = profile.bio.slice(0, 500);
      if (typeof profile.occupation === "string") patch.occupation = profile.occupation.slice(0, 80);
      if (typeof profile.education === "string") patch.education = profile.education.slice(0, 80);
      if (typeof profile.discoverable === "boolean") patch.discoverable = profile.discoverable;
      const PRIVACY_VALUES = new Set(["everyone", "verified", "unvaccinated"]);
      if (typeof profile.messagePrivacy === "string" && PRIVACY_VALUES.has(profile.messagePrivacy)) {
        patch.message_privacy = profile.messagePrivacy;
      }
      if (typeof profile.discoverPrivacy === "string" && PRIVACY_VALUES.has(profile.discoverPrivacy)) {
        patch.discover_privacy = profile.discoverPrivacy;
      }
      /* Deal breakers. The canonical vocabulary lives in onboarding-data.ts and
         the client offers it, but a member's own words are accepted too: a
         boundary nobody thought to list is still a boundary. Bounded to 12 short
         strings so this cannot become a second bio. */
      if (Array.isArray(profile.dealBreakers)) {
        patch.deal_breakers = (profile.dealBreakers as unknown[])
          .filter((x): x is string => typeof x === "string")
          .map((x) => x.trim().slice(0, 60))
          .filter(Boolean)
          .slice(0, 12);
      }
      const { error } = await supabase.from("user_profiles").update(patch).eq("id", user.id);
      if (error) throw error;
    }

    if (discovery) {
      const patch: Record<string, unknown> = { user_id: user.id };
      if (typeof discovery.ageMin === "number") patch.age_min = Math.min(99, Math.max(18, discovery.ageMin));
      if (typeof discovery.ageMax === "number") patch.age_max = Math.min(99, Math.max(18, discovery.ageMax));
      if (typeof discovery.distanceKm === "number") patch.distance_km = Math.min(500, Math.max(5, discovery.distanceKm));
      if (Array.isArray(discovery.showGenders)) patch.show_genders = discovery.showGenders;
      if (discovery.relationshipIntents !== undefined) {
        const intents = discovery.relationshipIntents;
        const allowed = new Set(["long_term", "life_partner", "meaningful_connection", "still_exploring", "friendship"]);
        if (!Array.isArray(intents) || intents.length > allowed.size || intents.some((x: unknown) => typeof x !== "string" || !allowed.has(x))) {
          return Response.json({ error: "Choose a supported relationship intention." }, { status: 400 });
        }
        patch.relationship_intents = [...new Set(intents)];
      }
      if (typeof discovery.verifiedOnly === "boolean") patch.verified_only = discovery.verifiedOnly;
      if (typeof discovery.photosRequired === "boolean") patch.photos_required = discovery.photosRequired;
      if (
        discovery.vaccinationPreference === "any" ||
        discovery.vaccinationPreference === "vaccinated" ||
        discovery.vaccinationPreference === "unvaccinated"
      ) {
        patch.vaccination_preference = discovery.vaccinationPreference;
      }
      /* Four-Category Filter selections — registry-validated (Addition 1: the
         registry is the only mapping source). The patch may carry either or
         both fields; selections merge over the stored row so a partial update
         never erases other keys, and the non-negotiable invariant is checked on
         the MERGED state, so a flag can never outlive its selection:
         non_negotiables ⊆ keys(filter_values) with non-empty enum answers. */
      if (discovery.filterValues !== undefined || discovery.nonNegotiables !== undefined) {
        const { data: currentPrefs, error: currentErr } = await supabase
          .from("discovery_preferences")
          .select("filter_values, non_negotiables")
          .eq("user_id", user.id)
          .maybeSingle();
        if (currentErr) throw currentErr;
        const currentValues = (currentPrefs?.filter_values ?? {}) as Record<string, unknown>;
        if (typeof currentValues !== "object" || currentValues === null || Array.isArray(currentValues)) {
          return Response.json({ error: "Stored filter selections are malformed." }, { status: 500 });
        }
        const merged: Record<string, string[]> = {};
        for (const [key, value] of Object.entries(currentValues)) {
          /* The reserved onboarding-gate marker round-trips on every merge —
             dropping it would re-gate a member who explicitly skipped. */
          if (key === ONBOARDING_GATE_SKIP_KEY && Array.isArray(value) && value.every((v) => typeof v === "string")) {
            merged[key] = value;
            continue;
          }
          if (isPublicFilterKey(key) && Array.isArray(value) && value.every((v) => typeof v === "string")) {
            merged[key] = value;
          }
        }
        if (discovery.filterValues !== undefined) {
          const incoming = discovery.filterValues as Record<string, unknown>;
          if (typeof incoming !== "object" || incoming === null || Array.isArray(incoming)) {
            return Response.json({ error: "filterValues must be an object of preference key to answers." }, { status: 400 });
          }
          /* +1: the reserved onboarding-gate marker may ride alongside the
             12 public keys (flow-state-in-filter_values — see vault-schema.ts). */
          if (Object.keys(incoming).length > PUBLIC_FILTER_KEYS.length + 1) {
            return Response.json({ error: "Unknown preference key." }, { status: 400 });
          }
          for (const [key, value] of Object.entries(incoming)) {
            if (key === ONBOARDING_GATE_SKIP_KEY) {
              /* Opaque flow state: only the exact skip marker is admitted;
                 never scored, never a non-negotiable. */
              if (
                !Array.isArray(value) || (value as unknown[]).length !== 1 ||
                (value as unknown[])[0] !== ONBOARDING_GATE_SKIP_VALUE
              ) {
                return Response.json({ error: "Unknown preference key." }, { status: 400 });
              }
              merged[key] = [ONBOARDING_GATE_SKIP_VALUE];
              continue;
            }
            if (!isPublicFilterKey(key)) {
              return Response.json({ error: "Unknown preference key." }, { status: 400 });
            }
            if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
              return Response.json({ error: "Preference answers must be a list of choices." }, { status: 400 });
            }
            const unique = [...new Set((value as string[]).map((v) => v.trim()).filter(Boolean))];
            if (!valuesInEnum(key, unique)) {
              return Response.json({ error: "Choose a supported answer for this preference." }, { status: 400 });
            }
            if (unique.length === 0) delete merged[key];
            else merged[key] = unique;
          }
        }
        let nextFlags: string[];
        if (discovery.nonNegotiables !== undefined) {
          const raw = discovery.nonNegotiables;
          if (!Array.isArray(raw) || raw.length > PUBLIC_FILTER_KEYS.length || raw.some((x: unknown) => typeof x !== "string")) {
            return Response.json({ error: "Non-negotiables must be a list of preference keys." }, { status: 400 });
          }
          nextFlags = [...new Set(raw as string[])];
          if (nextFlags.some((key) => !isPublicFilterKey(key))) {
            return Response.json({ error: "Unknown preference key." }, { status: 400 });
          }
        } else {
          nextFlags = (currentPrefs?.non_negotiables ?? []) as string[];
        }
        for (const key of nextFlags) {
          if (!merged[key]?.length) {
            return Response.json({ error: "Set your answer before marking a preference non-negotiable." }, { status: 400 });
          }
        }
        patch.filter_values = merged;
        patch.non_negotiables = nextFlags;
      }
      const { error } = await supabase
        .from("discovery_preferences")
        .upsert(patch, { onConflict: "user_id" });
      if (error) throw error;
    }

    if (notifications) {
      const patch: Record<string, unknown> = { user_id: user.id };
      if (typeof notifications.matchAlerts === "boolean") patch.match_alerts = notifications.matchAlerts;
      if (typeof notifications.messageAlerts === "boolean") patch.message_alerts = notifications.messageAlerts;
      if (typeof notifications.likeAlerts === "boolean") patch.like_alerts = notifications.likeAlerts;
      if (typeof notifications.profileActivity === "boolean") patch.profile_activity = notifications.profileActivity;
      const { error } = await supabase
        .from("notification_preferences")
        .upsert(patch, { onConflict: "user_id" });
      if (error) throw error;
    }

    /* Privacy controls — booleans only, upserted into user_private_settings.
       discovery_paused lives in the same row (the deck skips paused members). */
    if (privacy) {
      const patch: Record<string, unknown> = { user_id: user.id };
      if (typeof privacy.discoveryPaused === "boolean") patch.discovery_paused = privacy.discoveryPaused;
      if (typeof privacy.incognito === "boolean") patch.incognito = privacy.incognito;
      if (typeof privacy.hideDistance === "boolean") patch.hide_distance = privacy.hideDistance;
      if (typeof privacy.hideActiveStatus === "boolean") patch.hide_active_status = privacy.hideActiveStatus;
      if (typeof privacy.readReceipts === "boolean") patch.read_receipts = privacy.readReceipts;
      const { error } = await supabase
        .from("user_private_settings")
        .upsert(patch, { onConflict: "user_id" });
      if (error) throw error;
    }

    return Response.json({ ok: true });
  } catch (err) {
    /* A PostgREST failure is a plain object, so `err instanceof Error` was false
       for every database refusal and each one arrived as "Unknown error". That is
       how the display_name CHECK violation survived: the member saw a failure
       with no reason and the response carried none either. */
    return Response.json(
      { error: `Couldn't save settings: ${dbErrorMessage(err)}` },
      { status: 500 }
    );
  }
}
