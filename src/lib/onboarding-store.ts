import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import {
  accounts,
  chatMedia,
  profilePhotos as localProfilePhotos, // same table as `profilePhotos`; the alias predates the storage fallback
  userProfiles as localUserProfiles,
} from "@/db/schema";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  EMPTY_DRAFT,
  genderOptions,
  relationshipGoalOptions,
  STEP_ORDER,
  type OnboardingDraft,
  type OnboardingStepName,
} from "@/lib/onboarding-data";

/* --- label ↔ value maps (UI labels vs Freeborn stored values) ----------- */

const genderLabelToValue = new Map(genderOptions.map((g) => [g.label, g.value]));
const genderValueToLabel = new Map(genderOptions.map((g) => [g.value, g.label]));
const intentLabelToValue = new Map(relationshipGoalOptions.map((g) => [g.label, g.value]));
const intentValueToLabel = new Map(relationshipGoalOptions.map((g) => [g.value, g.label]));

type SbProfileRow = {
  id: string;
  email: string | null;
  display_name: string | null;
  birth_date: string | null;
  gender: string | null;
  city: string | null;
  region: string | null;
  bio: string | null;
  language: string | null;
  religion: string | null;
  occupation: string | null;
  education: string | null;
  relationship_goals: string[] | null;
  values: string[] | null;
  interests: string[] | null;
  lifestyle_preferences: string[] | null;
  deal_breakers: string[] | null;
  onboarding_stage: string;
  onboarding_step: string;
  onboarding_completed_at: string | null;
};

type SbClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;

export async function loadProfileRow(
  userId: string,
  supabaseOverride?: SbClient
): Promise<SbProfileRow | null> {
  const supabase = supabaseOverride ?? (await createSupabaseServerClient());
  const { data } = await supabase
    .from("user_profiles")
    .select("*")
    .eq("id", userId)
    .maybeSingle();
  return (data as SbProfileRow | null) ?? null;
}

export async function ensureProfileRow(
  userId: string,
  email: string,
  supabaseOverride?: SbClient
) {
  const supabase = supabaseOverride ?? (await createSupabaseServerClient());
  const existing = await loadProfileRow(userId, supabase);
  if (existing) return existing;
  /* Idempotent, race-safe initialization (fixes the duplicate-key 500 found by
     the two-account walkthrough rig): two concurrent first probes for the same
     new member both reach this line — IGNORE DUPES lets exactly one insert win
     and both callers then read the same row. The old check-then-insert threw
     `user_profiles_pkey` on the loser. */
  const { error } = await supabase
    .from("user_profiles")
    .upsert({ id: userId, email }, { onConflict: "id", ignoreDuplicates: true });
  if (error) throw new Error(`Could not initialize onboarding profile: ${error.message}`);
  const row = await loadProfileRow(userId, supabase);
  if (!row) throw new Error("Could not initialize onboarding profile: row vanished after upsert.");
  return row;
}

/* --- load ---------------------------------------------------------------- */

/** Bucket that holds onboarding photos; each member owns the `${userId}/…` folder. */
const PHOTO_BUCKET = "profile-photos";

/**
 * Public URL for a stored photo path. The read path (photosForUser) and the
 * save path (savePhotos) must build the exact same string — draft sources are
 * matched back to rows by comparing against this, so a URL can never be
 * mistaken for a new storage path.
 */
function photoPublicUrl(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  storagePath: string
): string {
  return supabase.storage.from(PHOTO_BUCKET).getPublicUrl(storagePath).data.publicUrl;
}

/**
 * Resolves a member's photos. Primary source: Supabase (Storage-backed rows).
 * Fallback: the local mirror written when the storage bucket is unavailable —
 * so uploaded photos are never lost to onboarding either way.
 */
export async function photosForUser(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  userId: string
): Promise<Array<{ id: string; src: string; isCover: boolean }>> {
  const { data } = await supabase
    .from("profile_photos")
    .select("*")
    .eq("user_id", userId)
    .order("position", { ascending: true });

  const rows = (data ?? []) as Array<{
    id: string;
    storage_path: string;
    is_primary: boolean;
  }>;

  if (rows.length) {
    const resolved = await Promise.all(
      rows.map(async (row) => ({
        id: row.id,
        src: /^https?:\/\//.test(row.storage_path)
          ? row.storage_path
          : photoPublicUrl(supabase, row.storage_path),
        isCover: row.is_primary,
      }))
    );
    return resolved;
  }

  const mirror = await db
    .select()
    .from(localProfilePhotos)
    .where(eq(localProfilePhotos.userId, userId))
    .orderBy(localProfilePhotos.position);

  return mirror.map((row) => ({
    id: row.id,
    src: row.storagePath,
    isCover: row.isPrimary,
  }));
}

export async function draftFromDb(
  userId: string,
  supabaseOverride?: SbClient
): Promise<OnboardingDraft> {
  const supabase = supabaseOverride ?? (await createSupabaseServerClient());
  const profile = await loadProfileRow(userId, supabase);
  if (!profile) return EMPTY_DRAFT;

  const [locRes, prefsRes, selfieRes] = await Promise.all([
    supabase.from("user_private_locations").select("*").eq("user_id", userId).maybeSingle(),
    supabase.from("discovery_preferences").select("*").eq("user_id", userId).maybeSingle(),
    supabase
      .from("verification_selfie_checks")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: true })
      .limit(1),
  ]);

  const location = locRes.data as {
    latitude: number | null;
    longitude: number | null;
    accuracy_m: number | null;
    source: string;
    country_code: string | null;
  } | null;
  const prefs = prefsRes.data as {
    age_min: number;
    age_max: number;
    distance_km: number;
    show_genders: string[];
    relationship_intents: string[];
    verified_only: boolean;
    photos_required: boolean;
  } | null;
  const selfie = (selfieRes.data ?? [])[0] as { created_at: string } | undefined;

  // Primary: Supabase Storage-backed rows. Fallback: local mirror — photos
  // are never lost to onboarding either way.
  const resolvedPhotos = await photosForUser(supabase, userId);

  return {
    ...EMPTY_DRAFT,
    display_name: profile.display_name ?? "",
    birth_date: profile.birth_date ?? "",
    gender: profile.gender ?? "",
    city: profile.city ?? "",
    region: profile.region ?? "",
    country_code: location?.country_code ?? "",
    location_source: ((location?.source as "manual" | "gps") ?? "manual") || "manual",
    latitude: location?.latitude ?? null,
    longitude: location?.longitude ?? null,
    accuracy_m: location?.accuracy_m ?? null,
    bio: profile.bio ?? "",
    relationship_goals: profile.relationship_goals ?? [],
    values: profile.values ?? [],
    interests: profile.interests ?? [],
    lifestyle_preferences: profile.lifestyle_preferences ?? [],
    deal_breakers: profile.deal_breakers ?? [],
    language: profile.language ?? "",
    religion: profile.religion ?? "",
    occupation: profile.occupation ?? "",
    education: profile.education ?? "",
    vaccinationStatus: (profile as { vaccination_status?: string }).vaccination_status ?? "prefer_not_to_say",
    age_min: prefs?.age_min ?? EMPTY_DRAFT.age_min,
    age_max: prefs?.age_max ?? EMPTY_DRAFT.age_max,
    distance_km: prefs?.distance_km ?? EMPTY_DRAFT.distance_km,
    show_genders: (prefs?.show_genders ?? []).map((v) => genderValueToLabel.get(v) ?? v),
    relationship_intents: (prefs?.relationship_intents ?? []).map(
      (v) => intentValueToLabel.get(v) ?? v
    ),
    verified_only: prefs?.verified_only ?? false,
    photos_required: prefs?.photos_required ?? true,
    photos: resolvedPhotos,
    verification: selfie
      ? { status: "submitted", submittedAt: selfie.created_at }
      : { status: "none" },
  };
}

/* --- photos --------------------------------------------------------------- */

/**
 * Storage refused the upload (or is down) — keep the photo, and keep it SERVED.
 *
 * This function used to write the bytes to `public/uploads/<id>.<ext>` and store
 * that path in `profile_photos.storage_path`. That could never work where the
 * product actually runs: a Vercel deployment has a read-only, per-invocation
 * filesystem, and src/lib/photo-url.ts hands `/uploads/...` straight back to the
 * browser — which asks a Next.js server for a file that exists, if at all, only
 * on the instance that took the upload. The row is healthy, the image is
 * missing, and there is nothing to recover. Every storage hiccup during
 * onboarding would have minted another permanently broken photo, silently,
 * because the caller ignored the upload error.
 *
 * So mirror the store the photo manager already uses successfully: bytes go into
 * `chat_media` (Postgres, replicated with the database, no filesystem involved)
 * and the row points at `/api/chat/media/<id>`, which `GET /api/chat/media/:id`
 * authorizes for exactly this shape of row — including the "published as a
 * profile photo" branch added for it. Returns null when the draft holds nothing
 * image-shaped, so the caller can say so instead of inventing a path.
 */
async function storePhotoBytesInDatabase(userId: string, dataUrl: string): Promise<string | null> {
  const match = /^data:image\/(jpeg|jpg|png);base64,(.+)$/.exec(dataUrl);
  if (!match) return null;
  const mime = match[1] === "png" ? "image/png" : "image/jpeg";
  const bytes = Buffer.from(match[2], "base64");

  // These two rows exist to satisfy the foreign keys the mirror relied on; both
  // are no-ops for a member who already has them.
  await db
    .insert(accounts)
    .values({ id: userId, email: `${userId}@mirror.local` })
    .onConflictDoNothing();
  await db
    .insert(localUserProfiles)
    .values({ id: userId, email: `${userId}@mirror.local`, discoverable: false })
    .onConflictDoNothing({ target: localUserProfiles.id });

  const [media] = await db
    .insert(chatMedia)
    .values({ senderId: userId, kind: "image", mime, data: bytes })
    .returning({ id: chatMedia.id });
  if (!media) return null;
  return `/api/chat/media/${media.id}`;
}

/** Decode a data-URL photo into storable bytes (the source formats the editor accepts). */
function decodePhotoDataUrl(src: string): { bytes: Buffer; ext: "png" | "jpg"; mime: string } | null {
  const match = /^data:image\/(jpeg|jpg|png);base64,(.+)$/.exec(src);
  if (!match) return null;
  return {
    bytes: Buffer.from(match[2], "base64"),
    ext: match[1] === "png" ? "png" : "jpg",
    mime: match[1] === "png" ? "image/png" : "image/jpeg",
  };
}

type PlannedPhoto = {
  photo: OnboardingDraft["photos"][number];
  position: number;
  isPrimary: boolean;
  /** Deterministic bucket path for a new upload: `${userId}/${photo.id}.{ext}`. */
  uploadPath: string;
  decoded: { bytes: Buffer; ext: "png" | "jpg"; mime: string } | null;
  /** Set when the draft source matches an existing row — that row is kept. */
  keptRowId?: string;
  /** The path this photo must have once the save completes. */
  resolvedPath: string;
  /** True when a new row must be written (false = re-order an existing row). */
  insert: boolean;
};

/**
 * Save the photos step WITHOUT ever destroying the current set first.
 *
 * Phase 0 resolves every draft source against the database (existing rows are
 * matched by stored path or by their public URL; data URLs map to a
 * deterministic `${userId}/{photo.id}.{ext}` path) and throws — before any
 * mutation — when a source cannot be stored. Phases 1-2 store the complete
 * replacement set: kept rows are re-ordered in place, new photos are uploaded
 * (bucket first, Postgres mirror when storage refuses) and inserted. Phase 3
 * verifies the set by reading it back — rows AND storage objects. Only then
 * does phase 4 remove the stale rows, followed by their objects. Any failure
 * rolls this attempt back (inserted rows, uploaded objects, kept-row ordering)
 * and surfaces as an error — a save never reports success after losing photos.
 */
async function savePhotos(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  userId: string,
  photos: OnboardingDraft["photos"]
) {
  if (!Array.isArray(photos) || photos.length === 0) throw new Error("No photos to save.");
  const requested = photos.slice(0, 6);

  // Phase 0 — resolve the complete target set before touching anything.
  const { data: existingData, error: existingError } = await supabase
    .from("profile_photos")
    .select("id, storage_path, position, is_primary")
    .eq("user_id", userId);
  if (existingError) throw new Error(`Could not read existing onboarding photos: ${existingError.message}`);
  const existing = (existingData ?? []) as Array<{
    id: string;
    storage_path: string;
    position: number;
    is_primary: boolean;
  }>;

  const consumedRowIds = new Set<string>();
  const planned: PlannedPhoto[] = [];

  for (const [index, photo] of requested.entries()) {
    if (!photo || typeof photo.src !== "string" || !photo.src.trim()) {
      throw new Error("Every photo needs an image source.");
    }
    // Match the draft source to an existing row: exact stored path first
    // (bucket paths and legacy mirror paths), then the public URL form the
    // read path hands the client. Anything else must be a data URL — an
    // unmatched or unsupported source fails the save before any mutation, so
    // a URL can never be stored in storage_path or dropped silently.
    let row =
      existing.find((r) => !consumedRowIds.has(r.id) && r.storage_path === photo.src) ??
      (/^https?:\/\//.test(photo.src)
        ? existing.find((r) => !consumedRowIds.has(r.id) && photoPublicUrl(supabase, r.storage_path) === photo.src)
        : undefined);
    const decoded = decodePhotoDataUrl(photo.src);

    if (!row && !decoded) {
      throw new Error(
        /^https?:\/\//.test(photo.src)
          ? "That photo no longer exists on the server. Refresh the page and try again."
          : "That photo source is not supported. Refresh the page and try again."
      );
    }

    let uploadPath = "";
    if (decoded) {
      if (!/^[A-Za-z0-9_-]+$/.test(photo.id)) throw new Error("Invalid photo identifier.");
      uploadPath = `${userId}/${photo.id}.${decoded.ext}`;
      if (!row) {
        // A retry after a failed save re-uses deterministic paths: keep the
        // row that already holds this path instead of creating a duplicate.
        const samePath = existing.find((r) => !consumedRowIds.has(r.id) && r.storage_path === uploadPath);
        if (samePath) row = samePath;
        else if (planned.some((p) => p.resolvedPath === uploadPath)) {
          throw new Error("Duplicate photo in the save request.");
        }
      }
    }
    if (row) consumedRowIds.add(row.id);

    planned.push({
      photo,
      position: index,
      isPrimary: photo.isCover === true,
      uploadPath,
      decoded,
      keptRowId: row?.id,
      resolvedPath: row ? row.storage_path : uploadPath,
      insert: !row,
    });
  }

  // Enough state to undo exactly this attempt if anything fails.
  const insertedPaths: string[] = [];
  const uploadedPaths: string[] = [];
  const keptOriginals = existing
    .filter((r) => consumedRowIds.has(r.id))
    .map((r) => ({ id: r.id, position: r.position, is_primary: r.is_primary }));

  const rollback = async () => {
    for (const path of insertedPaths) {
      const { error } = await supabase.from("profile_photos").delete().eq("storage_path", path).eq("user_id", userId);
      if (error) console.warn(`[onboarding] photo rollback row delete failed: ${error.message}`);
    }
    for (const original of keptOriginals) {
      const { error } = await supabase
        .from("profile_photos")
        .update({ position: original.position, is_primary: original.is_primary })
        .eq("id", original.id)
        .eq("user_id", userId);
      if (error) console.warn(`[onboarding] photo rollback restore failed: ${error.message}`);
    }
    if (uploadedPaths.length) {
      const { error } = await supabase.storage.from(PHOTO_BUCKET).remove(uploadedPaths);
      if (error) console.warn(`[onboarding] photo rollback storage remove failed: ${error.message}`);
    }
  };

  // Phases 1-2 — store every new photo and re-order kept rows. Nothing has
  // been deleted yet: the previous set stays fully intact until the
  // replacement is verified.
  for (const item of planned) {
    const photo = item.photo;
    if (!item.insert) {
      const { error } = await supabase
        .from("profile_photos")
        .update({ position: item.position, is_primary: item.isPrimary })
        .eq("id", item.keptRowId)
        .eq("user_id", userId);
      if (error) {
        await rollback();
        throw new Error(`Photos could not be saved: ${error.message}`);
      }
      continue;
    }

    try {
      let path: string | null = null;
      if (item.decoded) {
        const { error: uploadError } = await supabase.storage
          .from(PHOTO_BUCKET)
          .upload(item.uploadPath, new Uint8Array(item.decoded.bytes), {
            contentType: item.decoded.mime,
            upsert: true,
          });
        if (!uploadError) {
          uploadedPaths.push(item.uploadPath);
          path = item.uploadPath;
        } else {
          console.warn(`[onboarding] photo ${photo.id} was not stored: ${uploadError.message}`);
        }
      }

      if (path) {
        const { error: insertError } = await supabase.from("profile_photos").insert({
          user_id: userId,
          storage_path: path,
          position: item.position,
          is_primary: item.isPrimary,
        });
        if (!insertError) {
          insertedPaths.push(path);
          item.resolvedPath = path;
          continue;
        }
        console.warn(`[onboarding] photo row ${photo.id} was not stored: ${insertError.message}`);
        // The row never existed — drop the object this attempt just uploaded
        // so a failed write cannot leave it orphaned.
        const { error: cleanupError } = await supabase.storage.from(PHOTO_BUCKET).remove([path]);
        if (cleanupError) console.warn(`[onboarding] orphaned photo cleanup failed: ${cleanupError.message}`);
        path = null;
      }

      // No durable Storage row — mirror image bytes in Postgres and serve them
      // through the authorized media route. Never invent an unreadable path.
      const mirrored = await storePhotoBytesInDatabase(userId, photo.src);
      if (mirrored) {
        await db.insert(localProfilePhotos).values({
          userId,
          storagePath: mirrored,
          position: item.position,
          isPrimary: item.isPrimary,
        });
        insertedPaths.push(mirrored);
        item.resolvedPath = mirrored;
        continue;
      }
      throw new Error(`Photo ${item.position + 1} could not be stored.`);
    } catch (e) {
      await rollback();
      throw e instanceof Error ? e : new Error(String(e));
    }
  }

  // Phase 3 — verify the replacement set (rows read back from the database,
  // objects listed from storage) before anything is removed.
  const verifyFail = async (reason: string): Promise<never> => {
    await rollback();
    throw new Error(`Photos could not be verified: ${reason}`);
  };
  const { data: verifyRows, error: verifyRowsError } = await supabase
    .from("profile_photos")
    .select("storage_path, position, is_primary")
    .eq("user_id", userId);
  if (verifyRowsError) await verifyFail(verifyRowsError.message);
  const verified = (verifyRows ?? []) as Array<{ storage_path: string; position: number; is_primary: boolean }>;
  for (const item of planned) {
    const matches = verified.filter((r) => r.storage_path === item.resolvedPath);
    if (matches.length !== 1) await verifyFail(`photo ${item.photo.id} is missing from the database`);
    if (matches[0].position !== item.position || matches[0].is_primary !== item.isPrimary) {
      await verifyFail(`photo ${item.photo.id} order or cover was not stored`);
    }
  }
  const { data: listed, error: listError } = await supabase.storage.from(PHOTO_BUCKET).list(userId, { limit: 1000 });
  if (listError) await verifyFail(listError.message);
  const objectNames = new Set(((listed ?? []) as Array<{ name: string }>).map((entry) => entry.name));
  for (const item of planned) {
    if (item.resolvedPath.startsWith("/")) continue; // mirror rows are served by the media route
    if (!objectNames.has(item.resolvedPath.slice(userId.length + 1))) {
      await verifyFail(`photo ${item.photo.id} object is missing from storage`);
    }
  }

  // Phase 4 — only now, with the replacement set verified, remove what it
  // replaced: stale rows first, then their storage objects (a failure here
  // can only ever leave extra rows behind, never lose the verified set).
  // photo_count is maintained by profile_photos row triggers. Do not overwrite it.
  const staleRows = existing.filter((row) => !consumedRowIds.has(row.id));
  for (const row of staleRows) {
    const { error } = await supabase.from("profile_photos").delete().eq("id", row.id).eq("user_id", userId);
    if (error) throw new Error(`Old photos could not be cleaned up: ${error.message}`);
  }
  const removable = staleRows
    .map((row) => row.storage_path)
    .filter((p) => typeof p === "string" && p.length > 0 && !p.startsWith("/") && !/^https?:\/\//.test(p));
  if (removable.length > 0) {
    const { error } = await supabase.storage.from(PHOTO_BUCKET).remove(removable);
    if (error) console.warn(`[onboarding] stale photo objects could not be removed: ${error.message}`);
  }
}

/* --- apply a step patch ----------------------------------------------------- */

export async function applyStepPatch(
  userId: string,
  email: string,
  step: OnboardingStepName,
  patch: Partial<OnboardingDraft>,
  supabaseOverride?: SbClient,
  options?: {
    /**
     * false = AUTOSAVE: persist the patch's fields and every step side effect
     * (location, preferences, photos) WITHOUT touching onboarding_step or
     * onboarding_stage — the flow only advances on an explicit Continue.
     * Audit A3: mid-screen selections must survive a reload, and an autosave
     * must never mark a step complete.
     */
    advance?: boolean;
  }
): Promise<OnboardingStepName> {
  const supabase = supabaseOverride ?? (await createSupabaseServerClient());
  const advance = options?.advance !== false;
  const stepIndex = STEP_ORDER.indexOf(step);
  const nextStep = STEP_ORDER[Math.min(stepIndex + 1, STEP_ORDER.length - 1)];

  const profilePatch: Record<string, unknown> = {};
  if (advance) {
    profilePatch.onboarding_step = nextStep;
    if (stepIndex >= STEP_ORDER.indexOf("identity")) {
      profilePatch.onboarding_stage = "profile_setup";
    }
  }
  const has = (key: keyof OnboardingDraft) => patch[key] !== undefined;

  if (has("display_name")) profilePatch.display_name = patch.display_name;
  if (has("birth_date")) profilePatch.birth_date = patch.birth_date;
  if (has("gender")) profilePatch.gender = patch.gender;
  if (has("city")) profilePatch.city = patch.city;
  if (has("region")) profilePatch.region = patch.region;
  if (has("bio")) profilePatch.bio = patch.bio;
  if (has("language")) profilePatch.language = typeof patch.language === "string" ? patch.language.trim().slice(0,80) : "";
  if (has("religion")) profilePatch.religion = typeof patch.religion === "string" ? patch.religion.trim().slice(0,80) : "";
  if (has("occupation")) profilePatch.occupation = patch.occupation;
  if (has("education")) profilePatch.education = patch.education;
  if (has("vaccinationStatus")) profilePatch.vaccination_status = patch.vaccinationStatus;
  if (has("relationship_goals")) profilePatch.relationship_goals = patch.relationship_goals;
  if (has("values")) profilePatch.values = patch.values;
  if (has("interests")) profilePatch.interests = patch.interests;
  if (has("lifestyle_preferences"))
    profilePatch.lifestyle_preferences = patch.lifestyle_preferences;
  if (has("deal_breakers")) profilePatch.deal_breakers = patch.deal_breakers;

  // Persist photos BEFORE the profile update so the step only advances once
  // the photo set is stored and verified — a failed save must not mark the
  // step complete or lose photos silently.
  if (has("photos")) {
    // Security rule: any new face photo invalidates the identity check until
    // the member re-verifies — mirrors /api/profile/photos exactly, so the
    // reminder comes back no matter which upload path was used.
    const { error: verificationResetError } = await supabase.from("user_profiles").update({ is_verified: false }).eq("id", userId);
    if (verificationResetError) throw new Error(`Could not reset photo verification: ${verificationResetError.message}`);

    // Expected Storage failures are mirrored inside savePhotos. Unexpected
    // database failures must surface rather than returning false success.
    await savePhotos(supabase, userId, patch.photos ?? []);
  }

  // An autosave of a photos-only (or otherwise field-less) patch carries no
  // profile columns — skip the UPDATE entirely (an empty SET is invalid).
  if (Object.keys(profilePatch).length > 0) {
    const { error: profileError } = await supabase.from("user_profiles").update(profilePatch).eq("id", userId);
    if (profileError) throw new Error(`Could not save onboarding profile: ${profileError.message}`);
  }

  if (has("city") || has("region") || has("location_source") || has("latitude")) {
    const { error: locationError } = await supabase.from("user_private_locations").upsert(
      {
        user_id: userId,
        latitude: patch.latitude ?? null,
        longitude: patch.longitude ?? null,
        accuracy_m: patch.accuracy_m ?? null,
        source: patch.location_source ?? "manual",
        city: patch.city ?? "",
        region: patch.region ?? "",
        country_code: patch.country_code || null,
      },
      { onConflict: "user_id" }
    );
    if (locationError) throw new Error(`Could not save onboarding location: ${locationError.message}`);
  }

  const prefsTouched =
    has("age_min") ||
    has("age_max") ||
    has("distance_km") ||
    has("show_genders") ||
    has("relationship_intents") ||
    has("verified_only") ||
    has("photos_required");

  if (prefsTouched) {
    const prefsPatch: Record<string, unknown> = { user_id: userId };
    if (has("age_min")) prefsPatch.age_min = patch.age_min;
    if (has("age_max")) prefsPatch.age_max = patch.age_max;
    if (has("distance_km")) prefsPatch.distance_km = patch.distance_km;
    if (has("show_genders"))
      prefsPatch.show_genders = (patch.show_genders ?? []).map(
        (label) => genderLabelToValue.get(label) ?? label
      );
    if (has("relationship_intents"))
      prefsPatch.relationship_intents = (patch.relationship_intents ?? []).map(
        (label) => intentLabelToValue.get(label) ?? label
      );
    if (has("verified_only")) prefsPatch.verified_only = patch.verified_only;
    if (has("photos_required")) prefsPatch.photos_required = patch.photos_required;

    const { error: preferencesError } = await supabase
      .from("discovery_preferences")
      .upsert(prefsPatch, { onConflict: "user_id" });
    if (preferencesError) throw new Error(`Could not save onboarding preferences: ${preferencesError.message}`);
  }

  if (patch.verification?.status === "submitted" && patch.verification.selfie) {
    const existing = await supabase
      .from("verification_selfie_checks")
      .select("id")
      .eq("user_id", userId)
      .limit(1);
    if (!existing.data?.length) {
      const match = /^data:image\/(jpeg|jpg|png);base64,(.+)$/.exec(patch.verification.selfie);
      let path = `selfie-${userId}-${Date.now()}`;
      if (match) {
        const uploadPath = `${userId}/selfie-${randomUUID()}.jpg`;
        const { error } = await supabase.storage
          .from("verification-selfies")
          .upload(uploadPath, new Uint8Array(Buffer.from(match[2], "base64")), {
            contentType: "image/jpeg",
            upsert: false,
          });
        if (!error) path = uploadPath;
      }
      const { error: verificationError } = await supabase.from("verification_selfie_checks").insert({
        user_id: userId,
        storage_path: path,
        pose_id: "onboarding",
        pose_asset_path: "onboarding",
        status: "pending",
      });
      if (verificationError) throw new Error(`Could not save onboarding verification: ${verificationError.message}`);
    }
  }

  return advance ? nextStep : step;
}

/* --- completion -------------------------------------------------------------- */

export async function completeOnboarding(userId: string, supabaseOverride?: SbClient) {
  const supabase = supabaseOverride ?? (await createSupabaseServerClient());
  const { error } = await supabase
    .from("user_profiles")
    .update({
      profile_status: "active",
      onboarding_stage: "ready",
      onboarding_step: "finish",
      onboarding_completed_at: new Date().toISOString(),
      discoverable: true,
    })
    .eq("id", userId)
    .is("onboarding_completed_at", null);
  if (error) throw new Error(`Could not complete onboarding: ${error.message}`);
}

/* --- local preview-room helpers ----------------------------------------------- */

export async function getPreviewVisitorProfileId(): Promise<string | null> {
  const [row] = await db
    .select({ id: localUserProfiles.id })
    .from(localUserProfiles)
    .where(eq(localUserProfiles.handle, "preview_visitor"))
    .limit(1);
  return row?.id ?? null;
}

export async function ensureLocalMirrorProfile(userId: string, email: string) {
  await db
    .insert(accounts)
    .values({ id: userId, email })
    .onConflictDoNothing();
  await db
    .insert(localUserProfiles)
    .values({ id: userId, email, discoverable: false })
    .onConflictDoNothing({ target: localUserProfiles.id });
}
