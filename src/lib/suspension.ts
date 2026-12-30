import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { db } from "@/db";

/** Suspension is keyed by the immutable Supabase Auth user id, never by email.
 *  Deliberately uncached: a decision applies to the very next request. */
export function activeSuspensionSql(accountId: SQLWrapper): SQL {
  return sql`exists (select 1 from public.suspensions s where s.account_id = ${accountId} and s.active)`;
}

/** Throws when the lookup cannot be performed. Callers must not treat that as "allowed". */
export async function isAccountSuspended(accountId: string): Promise<boolean> {
  const result = await db.execute<{ suspended: boolean }>(sql`select ${activeSuspensionSql(sql`${accountId}::uuid`)} as suspended`);
  const rows = (result as unknown as { rows?: { suspended: boolean }[] }).rows ?? (result as unknown as { suspended: boolean }[]);
  if (typeof rows?.[0]?.suspended !== "boolean") throw new Error("Member access check is temporarily unavailable.");
  return rows[0].suspended;
}
