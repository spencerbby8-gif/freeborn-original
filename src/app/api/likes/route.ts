import { withSignedPhotos } from "@/lib/photo-sign";
import { isAccountSuspended } from "@/lib/suspension";
import { withMemberApiErrors } from "@/lib/member-api-errors";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { ageFromBirthDate } from "@/lib/age";
import { resolvePhotoUrl } from "@/lib/photo-url";
import { undoMayDeleteMatchRow } from "@/lib/match-lifecycle";
import {
  memberExclusions,
  callSessions,
  chatMedia,
  matches,
  messages,
  profilePhotos,
  userPrivateLocations,
  userPrivateSettings,
  userProfiles,
  userSwipes,
} from "@/db/schema";
import { getMember, getLocalProfile } from "@/lib/app-auth";
import { rejectCrossOrigin } from "@/lib/request-guard";
import { isUuid } from "@/lib/uuid";
import { dailyLikeUsage } from "@/db/schema";
import { DAILY_LIKE_LIMIT, nextUtcMidnightIso, utcDay } from "@/lib/daily-like-quota";

/* --- A.6 comment-to-like ------------------------------------------------- */

const NOTE_MAX = 280;
const NOTE_KINDS = ["photo", "prompt", "bio"] as const;
type NoteKind = (typeof NOTE_KINDS)[number];
type NoteState = { note: string; noteKind: NoteKind; notePhotoIndex: number | null };

/**
 * Displayed photo order for a member (primary first, then position) — the
 * same order the deck shows, so a stored anchor index resolves honestly.
 */
async function photoUrlsFor(userId: string) {
  const rows = await db
    .select({ storagePath: profilePhotos.storagePath })
    .from(profilePhotos)
    .where(eq(profilePhotos.userId, userId))
    .orderBy(desc(profilePhotos.isPrimary), profilePhotos.position);
  return rows.map((r) => resolvePhotoUrl(r.storagePath));
}

function notePayload(
  row: { note: string | null; noteKind: string | null; notePhotoIndex: number | null },
  anchorPhotos: string[]
) {
  if (!row.note || !row.noteKind) return { note: null, noteKind: null, notePhotoIndex: null, notePhoto: null };
  const anchored =
    row.noteKind === "photo" &&
    row.notePhotoIndex != null &&
    row.notePhotoIndex >= 0 &&
    row.notePhotoIndex < anchorPhotos.length
      ? anchorPhotos[row.notePhotoIndex]
      : null;
  return { note: row.note, noteKind: row.noteKind, notePhotoIndex: row.notePhotoIndex, notePhoto: anchored };
}

/**
 * Validate the A.6 comment payload. Absent fields → null state (allowed only
 * for responding likes; a FRESH initiating like is refused in-transaction
 * with needsComment — the API cannot be bypassed by scripted bare likes).
 */
function validateNoteInput(
  raw: { note?: unknown; noteKind?: unknown; notePhotoIndex?: unknown },
  targetPhotoCount: number
): { ok: true; state: NoteState | null } | { ok: false; error: string; needsComment?: boolean } {
  const hasNote = raw.note !== undefined && raw.note !== null;
  const hasKind = raw.noteKind !== undefined && raw.noteKind !== null;
  const hasIndex = raw.notePhotoIndex !== undefined && raw.notePhotoIndex !== null;
  if (!hasNote && !hasKind && !hasIndex) return { ok: true, state: null };
  if (typeof raw.note !== "string") return { ok: false, error: "A note must be text." };
  const note = raw.note.trim();
  if (note.length < 1) return { ok: false, error: "Write a few words first.", needsComment: true };
  if (note.length > NOTE_MAX) return { ok: false, error: `Keep the note within ${NOTE_MAX} characters.` };
  if (!hasKind || typeof raw.noteKind !== "string" || !NOTE_KINDS.includes(raw.noteKind as NoteKind))
    return { ok: false, error: "Pick what the note is about — a photo, their prompt, or their profile." };
  const noteKind = raw.noteKind as NoteKind;
  let notePhotoIndex: number | null = null;
  if (noteKind === "photo") {
    if (!hasIndex || typeof raw.notePhotoIndex !== "number" || !Number.isInteger(raw.notePhotoIndex) || raw.notePhotoIndex < 0)
      return { ok: false, error: "Choose which photo the note is about." };
    if (raw.notePhotoIndex >= targetPhotoCount)
      return { ok: false, error: "That photo isn't on their profile anymore." };
    notePhotoIndex = raw.notePhotoIndex;
  } else if (hasIndex) {
    return { ok: false, error: "Only a photo note points at a photo." };
  }
  return { ok: true, state: { note, noteKind, notePhotoIndex } };
}

/* -------------------------------------------------------------------------- */

async function profileCard(id: string) {
  const p = await getLocalProfile(id);
  if (!p || (await isAccountSuspended(p.id))) return null;
  const [photo] = await db
    .select()
    .from(profilePhotos)
    .where(eq(profilePhotos.userId, id))
    .orderBy(desc(profilePhotos.isPrimary), profilePhotos.position)
    .limit(1);
  return {
    id: p.id,
    name: p.displayName ?? "Member",
    age: ageFromBirthDate(p.birthDate),
    occupation: p.occupation ?? "",
    interests: p.interests ?? [],
    city: p.city ?? "",
    photo: resolvePhotoUrl(photo?.storagePath ?? ""),
    verified: p.isVerified,
  };
}

/* --- Nearby (audit L53 / B6) --------------------------------------------- */

/* The same 40 km radius the Likes "Nearby" filter has always promised. */
const NEARBY_KM = 40;

/* A stored location counts only as a complete finite pair. Blank or partial
   rows are unknown: never coerced to (0, 0) and never guessed from a city. */
function storedPair(lat: number | null | undefined, lng: number | null | undefined) {
  return typeof lat === "number" && typeof lng === "number" && Number.isFinite(lat) && Number.isFinite(lng)
    ? { latitude: lat, longitude: lng }
    : null;
}

function kmBetween(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLon = ((lon2 - lon1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/**
 * GET /api/likes
 * Returns both sides of the member's activity — honestly:
 *  - liked:    profiles this member liked (with when)
 *  - likedYou: profiles that liked THIS member (the #1 demanded feature the
 *              competitors never built), each flagged with match state.
 */
async function readLikes(request: Request) {
  const member = await getMember(request);
  if (!member) return Response.json({ error: "Not signed in." }, { status: 401 });
  const crossOrigin = rejectCrossOrigin(request);
  if (crossOrigin) return crossOrigin;

  // Blocked either way → invisible in both lists.
  const blockRows = await db
    .select({ blockerId: memberExclusions.blockerId, blockedId: memberExclusions.blockedId })
    .from(memberExclusions)
    .where(or(eq(memberExclusions.blockerId, member.id), eq(memberExclusions.blockedId, member.id)));
  const blockedSet = new Set(
    blockRows.map((b) => (b.blockerId === member.id ? b.blockedId : b.blockerId))
  );

  const myRows = await db
    .select({
      likedId: userSwipes.likedId,
      action: userSwipes.action,
      createdAt: userSwipes.createdAt,
      note: userSwipes.note,
      noteKind: userSwipes.noteKind,
      notePhotoIndex: userSwipes.notePhotoIndex,
    })
    .from(userSwipes)
    .where(and(eq(userSwipes.likerId, member.id), inArray(userSwipes.action, ["like", "superlike"])))
    .orderBy(desc(userSwipes.createdAt));

  const liked = [];
  for (const row of myRows) {
    if (blockedSet.has(row.likedId)) continue;
    const card = await profileCard(row.likedId);
    if (card) liked.push({ ...card, superlike: row.action === "superlike", likedAt: row.createdAt, ...notePayload(row, await photoUrlsFor(row.likedId)) });
  }

  const theirRows = await db
    .select({
      likerId: userSwipes.likerId,
      action: userSwipes.action,
      createdAt: userSwipes.createdAt,
      note: userSwipes.note,
      noteKind: userSwipes.noteKind,
      notePhotoIndex: userSwipes.notePhotoIndex,
    })
    .from(userSwipes)
    .where(and(eq(userSwipes.likedId, member.id), inArray(userSwipes.action, ["like", "superlike"])))
    .orderBy(desc(userSwipes.createdAt));

  /* The recipient's own displayed photos: incoming photo-anchored notes point
     at THESE, resolved at read time (never a stored URL that can rot). */
  const myPhotoUrls = await photoUrlsFor(member.id);

  /* Nearby is a server-side yes/no, never a distance. It is true only when:
       - the viewer has a stored coordinate pair (no fresh GPS needed),
       - the liker has a stored coordinate pair,
       - the liker has NOT hidden their distance (hidden distance is unknown,
         never a proximity signal: same rule as /api/profiles and the
         incognito-audit checkpoint), and
       - the great-circle distance is within NEARBY_KM.
     No kilometre figure is returned from this route. */
  const [viewerLoc] = await db
    .select({ latitude: userPrivateLocations.latitude, longitude: userPrivateLocations.longitude })
    .from(userPrivateLocations)
    .where(eq(userPrivateLocations.userId, member.id))
    .limit(1);
  const viewerPair = storedPair(viewerLoc?.latitude, viewerLoc?.longitude);
  const likerIds = theirRows.map((r) => r.likerId);
  const likerLocRows = likerIds.length
    ? await db
        .select({
          userId: userPrivateLocations.userId,
          latitude: userPrivateLocations.latitude,
          longitude: userPrivateLocations.longitude,
        })
        .from(userPrivateLocations)
        .where(inArray(userPrivateLocations.userId, likerIds))
    : [];
  const likerPrivRows = likerIds.length
    ? await db
        .select({ userId: userPrivateSettings.userId, hideDistance: userPrivateSettings.hideDistance })
        .from(userPrivateSettings)
        .where(inArray(userPrivateSettings.userId, likerIds))
    : [];
  const likerPairById = new Map(likerLocRows.map((r) => [r.userId, storedPair(r.latitude, r.longitude)]));
  const hideDistanceById = new Map(likerPrivRows.map((r) => [r.userId, r.hideDistance]));
  const isNearby = (likerId: string) => {
    if (!viewerPair || hideDistanceById.get(likerId) === true) return false;
    const pair = likerPairById.get(likerId);
    if (!pair) return false;
    return kmBetween(viewerPair.latitude, viewerPair.longitude, pair.latitude, pair.longitude) <= NEARBY_KM;
  };

  const likedYou = [];
  for (const row of theirRows) {
    if (blockedSet.has(row.likerId)) continue;
    const card = await profileCard(row.likerId);
    if (!card) continue;
    const [userA, userB] = [member.id, row.likerId].sort();
    const [match] = await db
      .select({ id: matches.id, status: matches.status })
      .from(matches)
      .where(and(eq(matches.userA, userA), eq(matches.userB, userB)))
      .limit(1);
    // Ended relationships cannot be liked back or opened as fresh matches.
    if (match && match.status !== "active" && match.status !== "archived") continue;
    likedYou.push({
      ...card,
      superlike: row.action === "superlike",
      likedAt: row.createdAt,
      matched: Boolean(match && (match.status === "active" || match.status === "archived")),
      matchId: match && (match.status === "active" || match.status === "archived") ? match.id : null,
      nearby: isNearby(row.likerId),
      ...notePayload(row, myPhotoUrls),
    });
  }

  return Response.json({ liked, likedYou });
}

/**
 * POST /api/likes — record a real swipe.
 * A match is created ONLY when the feeling is genuinely mutual (the other
 * member actually liked back). No fake reciprocity, ever.
 * Also accepts { action: "reset-passes" } to bring passed profiles back
 * on purpose — recycling is never silent.
 */
async function recordChoice(request: Request) {
  const member = await getMember(request);
  if (!member) return Response.json({ error: "Sign in to record likes." }, { status: 401 });
  const crossOrigin = rejectCrossOrigin(request);
  if (crossOrigin) return crossOrigin;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }
  const payload = (body ?? {}) as {
    profileId?: string;
    choice?: string;
    action?: string;
    requireIncomingLike?: boolean;
    note?: unknown;
    noteKind?: unknown;
    notePhotoIndex?: unknown;
  };

  /* Deliberate pass-reset: members choose to see passed people again. */
  if (payload.action === "reset-passes") {
    const removed = await db
      .delete(userSwipes)
      .where(and(eq(userSwipes.likerId, member.id), eq(userSwipes.action, "pass")))
      .returning({ likedId: userSwipes.likedId });
    return Response.json({ ok: true, reset: removed.length });
  }

  /* Undo the most recent swipe. An empty active match may be removed; a match
     with messages, media or call history is severed without deleting evidence.
     Blocked and explicitly ended matches are never removed by this action. */
  if (payload.action === "undo") {
    const [candidate] = await db.select({likedId:userSwipes.likedId,action:userSwipes.action,createdAt:userSwipes.createdAt})
      .from(userSwipes).where(eq(userSwipes.likerId,member.id)).orderBy(desc(userSwipes.createdAt)).limit(1);
    if(!candidate)return Response.json({error:"Nothing to undo yet."},{status:409});
    const result=await db.transaction(async (tx)=>{
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(least(${member.id}::text, ${candidate.likedId}::text) || ':' || greatest(${member.id}::text, ${candidate.likedId}::text), 0))`);
      const [last]=await tx.select({likedId:userSwipes.likedId,action:userSwipes.action,createdAt:userSwipes.createdAt}).from(userSwipes)
        .where(eq(userSwipes.likerId,member.id)).orderBy(desc(userSwipes.createdAt)).limit(1);
      if(!last||last.likedId!==candidate.likedId||last.action!==candidate.action||last.createdAt.getTime()!==candidate.createdAt.getTime())return {changed:true as const};
      let unmatched=false;
      if(last.action==='like'||last.action==='superlike'){
        const [userA,userB]=[member.id,last.likedId].sort();
        // A row lock ensures a concurrent message/media FK insert cannot be
        // committed between the history check and deletion of an empty match.
        const [match]=await tx.select({id:matches.id,status:matches.status}).from(matches)
          .where(and(eq(matches.userA,userA),eq(matches.userB,userB))).for('update');
        if(match?.status==='active'){
          const [anyMessage]=await tx.select({id:messages.id}).from(messages).where(eq(messages.matchId,match.id)).limit(1);
          const [anyMedia]=await tx.select({id:chatMedia.id}).from(chatMedia).where(eq(chatMedia.matchId,match.id)).limit(1);
          const [anyCall]=await tx.select({id:callSessions.id}).from(callSessions).where(eq(callSessions.matchId,match.id)).limit(1);
          if(undoMayDeleteMatchRow(Boolean(anyMessage||anyMedia||anyCall))){
            const removed=await tx.delete(matches).where(and(eq(matches.id,match.id),eq(matches.status,'active'))).returning({id:matches.id});unmatched=removed.length>0;
          }else{
            const severed=await tx.update(matches).set({status:'unmatched',unmatchedBy:member.id,unmatchedAt:new Date(),unmatchReason:'other'})
              .where(and(eq(matches.id,match.id),eq(matches.status,'active'))).returning({id:matches.id});unmatched=severed.length>0;
            if(unmatched)await tx.update(callSessions).set({status:'ended',endedAt:new Date(),endedBy:null,endReason:'unavailable'}).where(and(eq(callSessions.matchId,match.id),inArray(callSessions.status,['ringing','active'])));
          }
        }
      }
      await tx.delete(userSwipes).where(and(eq(userSwipes.likerId,member.id),eq(userSwipes.likedId,last.likedId)));
      return {undone:last.likedId,unmatched};
    });
    if('changed' in result)return Response.json({error:'Your latest choice changed. Please try again.'},{status:409});
    return Response.json({ok:true,...result});
  }

  /* Unlike — recourse for accidental taps (a trap users raged about on the
     other platforms). */
  if (payload.action === "unlike") {
    const { profileId: targetId } = payload;
    if (!isUuid(targetId)) return Response.json({ error: "A valid profile id is required." }, { status: 400 });
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(least(${member.id}::text, ${targetId}::text) || ':' || greatest(${member.id}::text, ${targetId}::text), 0))`);
      await tx.delete(userSwipes).where(and(eq(userSwipes.likerId, member.id), eq(userSwipes.likedId, targetId)));
    });
    return Response.json({ ok: true });
  }

  const { profileId, choice } = payload;
  if (!isUuid(profileId) || (choice !== "like" && choice !== "pass" && choice !== "superlike")) {
    return Response.json(
      { error: "A profile id and a choice of 'like', 'pass', or 'superlike' is required." },
      { status: 400 }
    );
  }

  const target = await getLocalProfile(profileId);
  if (!target) return Response.json({ error: "Profile not found." }, { status: 404 });
  if (member.id === profileId)
    return Response.json({ error: "You can't swipe on your own profile." }, { status: 400 });

  /* A.6: pass stays pure — no note ever rides a pass. */
  if (choice === "pass" && (payload.note !== undefined || payload.noteKind !== undefined || payload.notePhotoIndex !== undefined))
    return Response.json({ error: "A pass never carries a note." }, { status: 400 });

  /* A.6: the note payload is validated against the target's ACTUAL displayed
     photo count before anything is written — a photo anchor must point at a
     photo the surface really showed. */
  const [photoCountRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(profilePhotos)
    .where(eq(profilePhotos.userId, profileId));
  const noteCheck = validateNoteInput(payload, photoCountRow?.count ?? 0);
  if (!noteCheck.ok)
    return Response.json({ error: noteCheck.error, ...(noteCheck.needsComment ? { needsComment: true } : {}) }, { status: 400 });
  const noteState = noteCheck.state;

  // Serialize both directions with block/unblock. This closes the simultaneous
  // reciprocal-like race and prevents creating a match over a committed block.
  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(least(${member.id}::text, ${profileId}::text) || ':' || greatest(${member.id}::text, ${profileId}::text), 0))`);
    const [block] = await tx.select({ id: memberExclusions.id }).from(memberExclusions).where(or(
      and(eq(memberExclusions.blockerId, member.id), eq(memberExclusions.blockedId, profileId)),
      and(eq(memberExclusions.blockerId, profileId), eq(memberExclusions.blockedId, member.id))
    )).limit(1);
    if (block) return { blocked: true as const };
    const [userA, userB] = [member.id, profileId].sort();
    const [existing] = await tx.select({ id: matches.id, status: matches.status }).from(matches)
      .where(and(eq(matches.userA, userA), eq(matches.userB, userB))).limit(1);
    // A separate unmatch is terminal; never manufacture a new positive swipe.
    if (existing && existing.status !== "active" && existing.status !== "archived")
      return { ended: true as const };
    const [backSwipe] = await tx.select({ action: userSwipes.action }).from(userSwipes)
      .where(and(eq(userSwipes.likerId, profileId),eq(userSwipes.likedId,member.id),inArray(userSwipes.action,["like","superlike"]))).limit(1);
    // A message-from-Likes action only implies a like back while the incoming
    // like is still real. Do not silently send a new one if it was withdrawn.
    if (payload.requireIncomingLike === true && (choice !== "like" || (!backSwipe && !existing))) return { incomingGone:true as const };
    /* A.6 comment-to-like: a FRESH like (no back-swipe, no existing match) is
       the deliberate path — it must carry a note anchored to something the
       surface actually showed. Like-backs and re-likes stay one-tap; a note
       travels only when actually sent. */
    if (choice !== "pass" && !backSwipe && !existing && !noteState) return { needsComment: true as const };
    /* A.7 daily likes cap (owner rulings 2026-12-04): only a FRESH initiating
       positive swipe consumes a slot — like-backs, matched re-likes and passes
       never reach this branch. The ledger is increment-only per (member, UTC
       day): undo/unlike delete swipe rows but never refund a slot, so an
       undo -> re-like cycle only consumes another one. The upsert runs inside
       this same transaction with `where consumed < 8`, so concurrent requests
       serialize on the ledger row and can never push the day past 8. */
    if (choice !== "pass" && !backSwipe && !existing) {
      const [quotaRow] = await tx
        .insert(dailyLikeUsage)
        .values({ memberId: member.id, usageDate: utcDay(), consumed: 1 })
        .onConflictDoUpdate({
          target: [dailyLikeUsage.memberId, dailyLikeUsage.usageDate],
          set: { consumed: sql`${dailyLikeUsage.consumed} + 1` },
          where: sql`${dailyLikeUsage.consumed} < ${DAILY_LIKE_LIMIT}`,
        })
        .returning({ consumed: dailyLikeUsage.consumed });
      if (!quotaRow) return { quotaExhausted: true as const };
    }
    /* The note columns are always written with the swipe: a comment-less
       re-like CLEARS a previous note (stale notes never outlive their
       author's intent), and a pass clears too. The DB pairing CHECKs hold
       underneath regardless of which code path writes. */
    const noteColumns = choice === "pass"
      ? { note: null, noteKind: null, notePhotoIndex: null }
      : {
          note: noteState?.note ?? null,
          noteKind: noteState?.noteKind ?? null,
          notePhotoIndex: noteState?.notePhotoIndex ?? null,
        };
    await tx.insert(userSwipes).values({ likerId: member.id, likedId: profileId, action: choice, ...noteColumns })
      .onConflictDoUpdate({target:[userSwipes.likerId,userSwipes.likedId],set:{action:choice,createdAt:new Date(),...noteColumns}});
    const [{ count }] = await tx.select({ count: sql<number>`count(*)::int` }).from(userSwipes)
      .where(and(eq(userSwipes.likedId, profileId), eq(userSwipes.action, "like")));
    if (choice === "pass") return { likes: count, matched: false, matchId: null, newlyMatched: false };
    if (!backSwipe && !existing) return { likes: count, matched: false, matchId: null, newlyMatched: false };
    if (existing) return { likes: count, matched: true, matchId: existing.id, newlyMatched: false };
    // Another match path might insert without taking our pair lock. Never treat
    // an ON CONFLICT result as a live match without checking its status.
    const [created] = await tx.insert(matches).values({userA,userB,initiatedBy:member.id,lastMessageAt:new Date()})
      .onConflictDoNothing({target:[matches.userA,matches.userB]}).returning({id:matches.id});
    if (created) return { likes: count, matched: true, matchId: created.id, newlyMatched: true };
    const [winner] = await tx.select({id:matches.id,status:matches.status}).from(matches)
      .where(and(eq(matches.userA,userA),eq(matches.userB,userB))).limit(1);
    if (!winner || (winner.status !== "active" && winner.status !== "archived")) return {ended:true as const};
    return {likes:count,matched:true,matchId:winner.id,newlyMatched:false};
  });
  if ('blocked' in result) return Response.json({error:'Not available.'},{status:403});
  if ('quotaExhausted' in result) return Response.json({
    error: `You've used all ${DAILY_LIKE_LIMIT} likes for today. Your next like opens at midnight UTC.`,
    limit: DAILY_LIKE_LIMIT,
    remaining: 0,
    resetsAt: nextUtcMidnightIso(),
  }, { status: 429 });
  if ('needsComment' in result) return Response.json({error:'Add a short note to send a like — pick the photo, prompt, or something from their profile that stood out.',needsComment:true},{status:400});
  if ('ended' in result) return Response.json({error:'This conversation has ended.',endedPreviously: true},{status:409});
  if ('incomingGone' in result) return Response.json({error:'This like is no longer available. No message was sent.'},{status:409});
  return Response.json({ok:true,...result});
}

const getHandler = withMemberApiErrors(readLikes, "likes-read");

const postHandler = withMemberApiErrors(recordChoice, "discovery-choice");

export const GET = withSignedPhotos(getHandler);
export const POST = withSignedPhotos(postHandler);
