import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { db } from "@/db";

/**
 * Account suspension, enforced on the server. The browser sign-out after
 * /api/security/check is a convenience only: a caller holding a valid token
 * must be refused here as well.
 */
export function activeSuspensionSql(email: SQLWrapper | string): SQL {
  return sql`exists (select 1 from public.suspensions s where lower(s.email) = lower(${email}) and s.active)`;
}

export async function isSuspendedEmail(email: string): Promise<boolean> {
  const result = await db.execute<{ suspended: boolean }>(sql`select ${activeSuspensionSql(sql`${email}::text`)} as suspended`);
  const rows = (result as unknown as { rows?: { suspended: boolean }[] }).rows ?? (result as unknown as { suspended: boolean }[]);
  return rows[0]?.suspended === true;
}
