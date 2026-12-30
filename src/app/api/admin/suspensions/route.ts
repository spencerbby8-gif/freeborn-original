import { sql } from "drizzle-orm";
import { db } from "@/db";
import { getMember } from "@/lib/app-auth";
import { rejectCrossOrigin } from "@/lib/request-guard";
import { isUuid } from "@/lib/uuid";

export const dynamic = "force-dynamic";

/** Operator-only suspension lifecycle. Every decision goes through the database
 *  functions, which lock per account and write the append-only audit event. */
async function operator(request: Request): Promise<string | null> {
  const member = await getMember(request);
  const allowed = (process.env.FREEBORN_ADMIN_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
  return member && allowed.includes(member.email.toLowerCase()) ? member.email.toLowerCase() : null;
}
const rowsOf = (r: unknown) => ((r as { rows?: unknown[] }).rows ?? r) as Record<string, unknown>[];
const headers = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  if (!(await operator(request))) return Response.json({ error: "Not found." }, { status: 404 });
  const suspensions = await db.execute(sql`select id, account_id, email, reason, source, active, identity_basis,
    created_at, created_by, lifted_at, lifted_by, lift_note, account_deleted_at
    from public.suspensions order by active desc, created_at desc limit 200`);
  const appeals = await db.execute(sql`select id, account_id, suspension_id, status, detail, created_at
    from public.appeals where status = 'under_review' order by created_at limit 200`);
  return Response.json({ suspensions: rowsOf(suspensions), appeals: rowsOf(appeals) }, { headers });
}

export async function POST(request: Request) {
  const blocked = rejectCrossOrigin(request);
  if (blocked) return blocked;
  const actor = await operator(request);
  if (!actor) return Response.json({ error: "Not found." }, { status: 404 });
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const text = (v: unknown) => (typeof v === "string" && v.trim().length > 0 && v.length <= 2000 ? v.trim() : null);
  const id = (v: unknown) => (typeof v === "string" && isUuid(v) ? v : null);
  const reason = text(body?.reason);
  if (!reason) return Response.json({ error: "A written reason is required." }, { status: 400 });

  if (body?.action === "impose" && id(body.accountId)) {
    const result = await db.execute(sql`select s.* from auth.users u,
      lateral freeborn_private.impose_suspension(u.id, u.email, null, ${reason}, 'manual', ${actor}) s
      where u.id = ${id(body.accountId)}::uuid`);
    const [row] = rowsOf(result);
    return row ? Response.json(row, { headers }) : Response.json({ error: "Unknown account." }, { status: 404 });
  }
  let result: unknown;
  if (body?.action === "lift" && id(body.suspensionId)) {
    result = await db.execute(sql`select freeborn_private.lift_suspension(${id(body.suspensionId)}::uuid, ${actor}, ${reason}) as ok`);
  } else if (body?.action === "resolve_appeal" && id(body.appealId) && (body.verdict === "cleared" || body.verdict === "upheld")) {
    result = await db.execute(sql`select freeborn_private.resolve_appeal(${id(body.appealId)}::uuid, ${body.verdict}, ${actor}, ${reason}) as ok`);
  } else if (body?.action === "map_legacy" && id(body.suspensionId) && id(body.accountId)) {
    result = await db.execute(sql`select freeborn_private.map_legacy_suspension(${id(body.suspensionId)}::uuid, ${id(body.accountId)}::uuid, ${actor}, ${reason}) as ok`);
  } else {
    return Response.json({ error: "Unknown action." }, { status: 400 });
  }
  const ok = rowsOf(result)[0]?.ok === true;
  return Response.json({ ok }, { status: ok ? 200 : 409, headers });
}
