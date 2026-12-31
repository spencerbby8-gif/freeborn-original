import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { decideMatchAccess, type MatchLifecycleStatus } from "@/lib/match-lifecycle";
import { chatMedia, matches, profilePhotos, userPrivateSettings, userProfiles, userSwipes } from "@/db/schema";
import { getMember } from "@/lib/app-auth";
import { isAccountSuspended } from "@/lib/suspension";
import { decideMediaAccess, needsPublishedProfilePhotoLookup } from "@/lib/media-access";
import { badIdResponse, isUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

/**
 * GET /api/chat/media/:id
 *
 * Streams one stored chat attachment — a photo, video or voice note sent
 * between two matched members.
 *
 * WHY THIS IS NOT SIMPLER
 *   This route used to have no authentication at all. Its comment said ids are
 *   "random uuids (unguessable)", and it answered with
 *   `Cache-Control: public, max-age=31536000, immutable`. Three problems:
 *
 *   1. Guessability is not an access control. Ids leak through browser history,
 *      Referer headers, shared links, proxy logs, and the message body of
 *      anyone who ever received the attachment (media is embedded in
 *      messages.body as [[image:/api/chat/media/<id>]]).
 *   2. `public` explicitly invites SHARED caches — CDNs, corporate proxies,
 *      Netlify's edge — to store private media for a year.
 *   3. No nosniff, and `mime` is client-declared at upload time.
 *
 *   On a platform where members may exchange intimate images, that was the
 *   highest-impact privacy defect in the codebase. Seven live messages
 *   referenced this route at the time of the audit.
 *
 *   Enforcing ownership needs a link from the media row to a conversation,
 *   which `chat_media` did not have. That column is added by
 *   db/migrations/2026-10-16-rls-and-media-ownership.sql — apply the migration
 *   BEFORE deploying this file.
 */
/* ── Byte-range serving ────────────────────────────────────────────────────────
   Safari - every iPhone, every Mac - will not play an <audio> or <video> whose
   server cannot answer a Range request. It opens with `bytes=0-1` and expects
   206 Partial Content carrying a Content-Range. Answered with a bare 200 and no
   Accept-Ranges, the media element errors out immediately: that is exactly "the
   voice note will not play" and "the video will not play", and it is why a
   member on an iPhone heard nothing at all. Seeking needs ranges too - without
   them there is no way to jump into the middle of a blob, so the waveform scrub
   and the video progress bar could never move.

   Only single ranges are parsed. A multi-range or malformed header falls back to
   the whole body, which is what a browser media element always wants anyway. */
type ByteRange = { start: number; end: number };

function parseByteRange(
  header: string | null,
  total: number
): ByteRange | "unsatisfiable" | null {
  if (!header || total <= 0) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  const rawStart = m[1];
  const rawEnd = m[2];
  if (rawStart === "" && rawEnd === "") return null;

  let start: number;
  let end: number;
  if (rawStart === "") {
    /* Suffix form - the last N bytes. */
    const n = Number(rawEnd);
    if (!Number.isFinite(n) || n <= 0) return null;
    start = Math.max(0, total - n);
    end = total - 1;
  } else {
    start = Number(rawStart);
    end = rawEnd === "" ? total - 1 : Math.min(Number(rawEnd), total - 1);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0) return null;
  if (start >= total || start > end) return "unsatisfiable";
  return { start, end };
}

/** Bytes backed by a plain ArrayBuffer, which is what Response accepts as a
    body. node-postgres hands bytea back as a Buffer; the hex form is decoded
    too rather than serving garbage if a driver or proxy ever surfaces it as
    text. */
function toBytes(value: unknown): Uint8Array<ArrayBuffer> {
  if (!value) return new Uint8Array(new ArrayBuffer(0));
  if (typeof value === "string") {
    const hex = value.startsWith("\\x") ? value.slice(2) : value;
    const out = new Uint8Array(new ArrayBuffer(Math.floor(hex.length / 2)));
    for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substring(i * 2, i * 2 + 2), 16);
    return out;
  }
  if (value instanceof Uint8Array) {
    const buf = new ArrayBuffer(value.byteLength);
    new Uint8Array(buf).set(value);
    return new Uint8Array(buf);
  }
  return new Uint8Array(new ArrayBuffer(0));
}

/** The whole blob - fetched only after access has been granted. */
async function wholeMedia(id: string): Promise<Uint8Array<ArrayBuffer>> {
  const [r] = await db
    .select({ data: chatMedia.data })
    .from(chatMedia)
    .where(eq(chatMedia.id, id))
    .limit(1);
  return toBytes(r?.data);
}

/** One window of the blob, cut by Postgres, so answering a seek on a 20 MB
    video does not pull 20 MB into the function. `substring` on bytea is
    1-based and inclusive. */
async function sliceMedia(id: string, start: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const [r] = await db
    .select({
      slice: sql<Buffer>`substring(${chatMedia.data} from ${start + 1} for ${length})`,
    })
    .from(chatMedia)
    .where(eq(chatMedia.id, id))
    .limit(1);
  return toBytes(r?.slice);
}

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const member = await getMember(request);
  // 401 uses the same JSON error shape as every other route (`{ error }`) so the
  // shared client reader (describeFailure/readJsonSafe) surfaces the server's own
  // message instead of falling back to a generic line. The 404s below stay bare and
  // indistinguishable on purpose (missing vs not-yours must not differ — see line 52).
  if (!member) return Response.json({ error: "Not signed in." }, { status: 401 });

  const { id } = await ctx.params;
  if (!isUuid(id)) return badIdResponse();

  /* Metadata first, bytes second. The old shape dragged the whole blob (up to
     20 MB) out of Postgres before deciding whether this requester may see it at
     all, and then had to send all of it in a single 200. Size comes from
     octet_length so a Range can be answered without loading bytes nobody asked
     for, and a rejected request now costs a metadata read instead of a
     multi-megabyte transfer. */
  const [row] = await db
    .select({
      mime: chatMedia.mime,
      kind: chatMedia.kind,
      matchId: chatMedia.matchId,
      senderId: chatMedia.senderId,
      size: sql<number>`octet_length(${chatMedia.data})`,
    })
    .from(chatMedia)
    .where(eq(chatMedia.id, id))
    .limit(1);

  // 404 rather than 403 for both "missing" and "not yours": a 403 confirms the
  // id exists, which turns this endpoint into an oracle for probing.
  if (!row) return new Response("Not found", { status: 404 });

  /* The decision lives in src/lib/media-access.ts so that every combination of these
     facts can be EXECUTED under test — the harness enumerates the truth table. The route's
     job is only to gather the facts, cheapest first: the conversation link (indexed,
     already loaded) and, only when nothing has granted yet, the profile-photo lookup. */
  let requesterIsParticipant = false;
  if (row.matchId) {
    /* The caller must be one of the two participants of this conversation — and the ANSWER to
       "may a former participant still open what they were sent" is the lifecycle table's, not
       this file's. The query below used to return a bare membership boolean, so the two rules
       agreed only by accident: a later edit to `read_media` (e.g. narrowing it to active
       matches) would have silently kept working here, and the member who was unmatched would
       keep their evidence while the rest of the product lost it. Selecting the row's status
       costs nothing (indexed by id) and makes the table the single authority. */
    const [conversation] = await db
      .select({ id: matches.id, status: matches.status, unmatchedBy: matches.unmatchedBy })
      .from(matches)
      .where(
        and(
          eq(matches.id, row.matchId),
          or(eq(matches.userA, member.id), eq(matches.userB, member.id))
        )
      )
      .limit(1);
    if (conversation) {
      requesterIsParticipant = decideMatchAccess({
        status: conversation.status as MatchLifecycleStatus,
        isParticipant: true,
        isActor: conversation.unmatchedBy === member.id,
        hasMessages: false,
        action: "read_media",
      }).allow;
    }
  }

  const facts = {
    senderSuspended: Boolean(row.senderId && row.senderId !== member.id && (await isAccountSuspended(row.senderId))),
    requesterId: member.id,
    mediaSenderId: row.senderId,
    mediaMatchId: row.matchId,
    requesterIsParticipant,
    publishedAsVisibleProfilePhoto: false,
    profilePhotoOwnerIncognito: false,
    requesterIsOwnerAdmirerOrMatch: false,
  };

  if (needsPublishedProfilePhotoLookup(facts)) {
    /* The audience that fixes disappearing profile photos:
       `/api/profile/photos` stores profile images as chat_media blobs (see that
       route's POST), and those rows have no conversation, so the rules above left
       them readable by their owner ONLY — the owner saw their own photo everywhere
       and every other member saw a broken image, which is exactly how "my photos
       disappeared" gets reported. An <img> for a profile photo is a *member*
       request, so the right rule is the one RLS already enforces on profile_photos
       itself. The predicate below is copied from policy "Discoverable members'
       photos are visible" (db/migrations/2026-10-16-rls-and-media-ownership.sql) so
       the two cannot drift, and it is no wider than the public `profile-photos`
       bucket this media substitutes for. It never widens a private conversation
       attachment: a blob counts only if the owner put it on their own profile. */
    const published = await db
      .select({
        id: profilePhotos.id,
        ownerId: profilePhotos.userId,
        ownerIncognito: userPrivateSettings.incognito,
      })
      .from(profilePhotos)
      .innerJoin(userProfiles, eq(userProfiles.id, profilePhotos.userId))
      .leftJoin(userPrivateSettings, eq(userPrivateSettings.userId, profilePhotos.userId))
      .where(
        and(
          eq(profilePhotos.storagePath, `/api/chat/media/${id}`),
          eq(userProfiles.profileStatus, "active"),
          eq(userProfiles.discoverable, true),
          inArray(userProfiles.onboardingStage, ["profile_setup", "ready"])
        )
      )
      .limit(1);
    const photo = published[0];
    facts.publishedAsVisibleProfilePhoto = Boolean(photo);
    facts.profilePhotoOwnerIncognito = Boolean(photo?.ownerIncognito);
    /* Incognito parity with the deck (src/app/api/profiles/route.ts): an incognito member
       stays visible only to members they liked or matched with, so their published photo
       must not stream to a stranger who learned its id another way. The owner never lands
       here — their own blob is granted earlier as the legacy sender, a profile photo
       carrying no match id — so this only ever narrows a stranger, never locks a member
       out of their own picture. Both halves are gathered as facts and decided in
       decideMediaAccess, so the full truth table stays executable under test. */
    if (photo?.ownerIncognito && photo.ownerId !== member.id) {
      const [likedByOwner] = await db
        .select({ id: userSwipes.likerId })
        .from(userSwipes)
        .where(
          and(
            eq(userSwipes.likerId, photo.ownerId),
            eq(userSwipes.likedId, member.id),
            eq(userSwipes.action, "like")
          )
        )
        .limit(1);
      const [matchedOwner] = await db
        .select({ id: matches.id })
        .from(matches)
        .where(
          and(
            or(eq(matches.userA, photo.ownerId), eq(matches.userB, photo.ownerId)),
            or(eq(matches.userA, member.id), eq(matches.userB, member.id)),
            eq(matches.status, "active")
          )
        )
        .limit(1);
      facts.requesterIsOwnerAdmirerOrMatch = Boolean(likedByOwner || matchedOwner);
    }
  }

  if (!decideMediaAccess(facts).allow) return new Response("Not found", { status: 404 });

  const total = Number(row.size) || 0;
  const range = parseByteRange(request.headers.get("range"), total);

  const headers = new Headers({
    "Content-Type": row.mime,
    // private: no shared cache may store this. no-store: do not persist it.
    // Media is immutable in principle, but privacy beats the byte savings.
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": row.kind === "file" ? "attachment" : "inline",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    /* Advertising ranges is half the fix: a player told that ranges work asks
       for metadata first instead of stalling on the whole file. */
    "Accept-Ranges": "bytes",
  });

  if (range === "unsatisfiable") {
    headers.set("Content-Range", `bytes */${total}`);
    return new Response(null, { status: 416, headers });
  }

  if (range) {
    const body = await sliceMedia(id, range.start, range.end - range.start + 1);
    headers.set("Content-Range", `bytes ${range.start}-${range.end}/${total}`);
    headers.set("Content-Length", String(body.byteLength));
    return new Response(body, { status: 206, headers });
  }

  const body = await wholeMedia(id);
  headers.set("Content-Length", String(body.byteLength));
  return new Response(body, { status: 200, headers });
}
