import { RESTRICTED_BODY, UNAVAILABLE_BODY, suspendedMayAccess } from "@/lib/access";
import { isAccountSuspended } from "@/lib/suspension";

/** In-route backstop for handlers that authenticate without getMember(). */
export async function refuseSuspended(request: Request, accountId: string): Promise<Response | null> {
  if (suspendedMayAccess(new URL(request.url).pathname, request.method)) return null;
  try {
    return (await isAccountSuspended(accountId)) ? Response.json(RESTRICTED_BODY, { status: 403 }) : null;
  } catch {
    return Response.json(UNAVAILABLE_BODY, { status: 503 });
  }
}
