import { and, eq, or } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { dateOutcomes, matches, messages } from "@/db/schema";
import { getMember } from "@/lib/app-auth";
import { rejectCrossOrigin } from "@/lib/request-guard";
import { isUuid } from "@/lib/uuid";
import { wemmetEligible } from "@/lib/wemmet-eligibility";

export const dynamic = "force-dynamic";

/**
 * Private Date-Outcome Loop ("We met") — Task A.5.
 *
 * Blueprint law (part 12; controlling spec line 1233): the outcome question
 * exists ONLY after a member voluntarily reports an offline date. It is never
 * inferred from contact exchange, never shown to the other member, never
 * public, and never consumed by ranking (collection only in this task).
 *
 * One row per (match_id, reporter_id). The 24-hour edit window is enforced
 * here, under a per-pair advisory lock, so concurrent edits cannot silently
 * overwrite history; the unique key is DB law underneath.
 */

const EDIT_WINDOW_MS = 24 * 60 * 60 * 1000;

async function loadOwnMatch(matchId: string, memberId: string) {
  const [match] = await db
    .select({ id: matches.id, userA: matches.userA, userB: matches.userB, status: matches.status, createdAt: matches.createdAt })
    .from(matches)
    .where(and(eq(matches.id, matchId), or(eq(matches.userA, memberId), eq(matches.userB, memberId))))
    .limit(1);
  return match ?? null;
}

function serialize(row: { matchId: string; met: boolean; wantAgain: boolean | null; reportedAt: Date; updatedAt: Date }) {
  return {
    matchId: row.matchId,
    met: row.met,
    wantAgain: row.wantAgain,
    reportedAt: row.reportedAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** GET /api/matches/outcome?match=<uuid> — the caller's OWN outcome, never anyone else's. */
export async function GET(request: Request) {
  const member = await getMember(request);
  if (!member) return Response.json({ error: "Not signed in." }, { status: 401 });
  const crossOrigin = rejectCrossOrigin(request);
  if (crossOrigin) return crossOrigin;

  const matchId = new URL(request.url).searchParams.get("match") ?? "";
  if (!isUuid(matchId)) return Response.json({ error: "A valid match id is required." }, { status: 400 });

  const match = await loadOwnMatch(matchId, member.id);
  if (!match) return Response.json({ error: "Match not found." }, { status: 404 });

  const [row] = await db
    .select()
    .from(dateOutcomes)
    .where(and(eq(dateOutcomes.matchId, matchId), eq(dateOutcomes.reporterId, member.id)))
    .limit(1);

  return Response.json({
    outcome: row
      ? { ...serialize(row), canEditUntil: new Date(row.reportedAt.getTime() + EDIT_WINDOW_MS).toISOString() }
      : null,
  });
}

/**
 * POST /api/matches/outcome — record (or edit) the caller's own date report.
 * Body: { match: uuid, wantAgain?: boolean | null }
 * Reporting IS the voluntary "we met" indication; there is no met:false row.
 */
export async function POST(request: Request) {
  const member = await getMember(request);
  if (!member) return Response.json({ error: "Not signed in." }, { status: 401 });
  const crossOrigin = rejectCrossOrigin(request);
  if (crossOrigin) return crossOrigin;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  const { match, wantAgain } = (body ?? {}) as { match?: string; wantAgain?: unknown };
  if (!isUuid(match)) return Response.json({ error: "A valid match id is required." }, { status: 400 });
  if (wantAgain !== undefined && wantAgain !== null && typeof wantAgain !== "boolean") {
    return Response.json({ error: "wantAgain must be true, false, or omitted." }, { status: 400 });
  }

  const own = await loadOwnMatch(match, member.id);
  if (!own) return Response.json({ error: "Match not found." }, { status: 404 });
  if (own.status !== "active") return Response.json({ error: "This conversation is closed." }, { status: 409 });

  const otherId = own.userA === member.id ? own.userB : own.userA;

  /* Per-pair advisory lock (same pattern as /api/chat/reactions): the
     insert-vs-edit race must resolve serially so a late edit cannot clobber a
     row it never saw. */
  const result = await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(least(${member.id}::text, ${otherId}::text) || ':' || greatest(${member.id}::text, ${otherId}::text), 0))`
    );
    const [existing] = await tx
      .select()
      .from(dateOutcomes)
      .where(and(eq(dateOutcomes.matchId, match), eq(dateOutcomes.reporterId, member.id)))
      .for("update")
      .limit(1);

    if (!existing) {
      /* First-report gate — the SAME rule as the check-in card, enforced
         server-side so no client (stale bundle or direct API call) can create
         a report on an ineligible match: ≥7 days since the match AND a
         message from EACH member (src/lib/wemmet-eligibility.ts). A We Met
         prompt must never appear immediately after a match or merely because
         someone opens chat. Existing reports keep their 24h edit path —
         eligibility is checked only when a row is first created. */
      const senders = await tx
        .select({ senderId: messages.senderId })
        .from(messages)
        .where(eq(messages.matchId, match));
      if (
        !wemmetEligible({
          matchCreatedAt: own.createdAt,
          userA: own.userA,
          userB: own.userB,
          messageSenderIds: senders.map((s) => s.senderId),
        })
      )
        return { ineligible: true as const };
      const [inserted] = await tx
        .insert(dateOutcomes)
        .values({ matchId: match, reporterId: member.id, met: true, wantAgain: wantAgain ?? null })
        .returning();
      return { row: inserted, edited: false };
    }

    const age = Date.now() - existing.reportedAt.getTime();
    if (age > EDIT_WINDOW_MS) return { expired: true as const };
    const [updated] = await tx
      .update(dateOutcomes)
      .set({ wantAgain: wantAgain === undefined ? existing.wantAgain : wantAgain, updatedAt: new Date() })
      .where(eq(dateOutcomes.id, existing.id))
      .returning();
    return { row: updated, edited: true };
  });

  if ("ineligible" in result) {
    return Response.json(
      {
        error:
          "We Met opens at least 7 days after matching, once you've both sent a message.",
        code: "not_eligible",
      },
      { status: 409 }
    );
  }
  if ("expired" in result) {
    return Response.json(
      { error: "This report can no longer be changed." },
      { status: 409 }
    );
  }

  return Response.json({
    outcome: {
      ...serialize(result.row),
      edited: result.edited,
      canEditUntil: new Date(result.row.reportedAt.getTime() + EDIT_WINDOW_MS).toISOString(),
    },
  });
}
