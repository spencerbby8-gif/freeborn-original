import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { RESTRICTED_BODY, UNAVAILABLE_BODY, suspendedMayAccess } from "@/lib/access";
import { isAccountSuspended } from "@/lib/suspension";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The account a request CLAIMS to be. The signature is deliberately not checked
 * here: the gate only ever removes access, and every route still verifies the
 * token with Supabase Auth. A holder of a valid token cannot change its subject,
 * and a forged token fails in the route. Same precedence as the API client.
 */
export function tokenSubject(token: string): string | null {
  try {
    const sub = JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8")).sub;
    return typeof sub === "string" && UUID.test(sub) ? sub : null;
  } catch {
    return null;
  }
}

async function claimedAccount(request: NextRequest): Promise<string | null> {
  const header = request.headers.get("authorization");
  if (header?.startsWith("Bearer ")) return tokenSubject(header.slice(7));
  if (!request.cookies.getAll().some((c) => /^sb-.+-auth-token/.test(c.name))) return null;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.SUPABASE_URL;
  const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? process.env.SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) return null;
  const supabase = createServerClient(url, key, { cookies: { getAll: () => request.cookies.getAll(), setAll: () => {} } });
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token ? tokenSubject(token) : null;
}

/** Returns the refusal to send, or null to continue. */
export async function suspensionGate(request: NextRequest): Promise<NextResponse | null> {
  const { pathname } = request.nextUrl;
  const isApi = pathname === "/api" || pathname.startsWith("/api/");
  const isMemberPage = /^\/(app|onboarding|admin)(\/|$)/.test(pathname);
  if (isApi ? suspendedMayAccess(pathname, request.method) : !isMemberPage) return null;
  try {
    const account = await claimedAccount(request);
    if (!account || !(await isAccountSuspended(account))) return null;
  } catch {
    // Pages render a shell only; their data comes from the APIs, which fail closed.
    return isApi ? NextResponse.json(UNAVAILABLE_BODY, { status: 503, headers: { "Retry-After": "15", "Cache-Control": "no-store" } }) : null;
  }
  return isApi
    ? NextResponse.json(RESTRICTED_BODY, { status: 403, headers: { "Cache-Control": "no-store" } })
    : NextResponse.redirect(new URL("/suspended", request.url));
}
