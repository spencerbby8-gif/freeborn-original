import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { appeals } from "@/db/schema";
import { getMember } from "@/lib/app-auth";
import { isAccountSuspended } from "@/lib/suspension";

export const dynamic = "force-dynamic";

/** The only suspension facts a member receives: whether access is restricted
 *  and where their own latest appeal stands. Never a reason or detection detail. */
export async function GET(request: Request) {
  const headers = { "Cache-Control": "no-store" };
  try {
    const member = await getMember(request);
    if (!member) return Response.json({ error: "Not signed in." }, { status: 401, headers });
    const restricted = await isAccountSuspended(member.id);
    const [latest] = await db
      .select({ status: appeals.status, createdAt: appeals.createdAt, reviewedAt: appeals.reviewedAt })
      .from(appeals).where(eq(appeals.accountId, member.id))
      .orderBy(desc(appeals.createdAt)).limit(1);
    return Response.json({ restricted, appeal: latest ?? null }, { headers });
  } catch {
    return Response.json({ error: "Account status is temporarily unavailable." }, { status: 503, headers });
  }
}
