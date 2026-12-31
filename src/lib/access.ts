/**
 * THE AUTHORIZATION MATRIX for suspended accounts. Deny by default: anything
 * under /api not listed here is refused to a suspended member, including routes
 * added later. Enforced by src/middleware.ts and again by getMember().
 * Human-readable version: docs/operations/suspension-access.md
 */
const SUSPENDED_ALLOWED: Record<string, readonly string[]> = {
  "/api/suspension/status": ["GET"],
  "/api/security/check": ["POST"],
  // Appeal, including its human challenge
  "/api/appeals": ["GET", "POST"],
  "/api/human/issue": ["POST"],
  "/api/human/verify": ["POST"],
  // Support and account notices
  "/api/support": ["GET", "POST"],
  "/api/member-notices": ["GET", "POST"],
  "/api/safety/cases": ["GET"],
  "/api/safety/cases/ack": ["POST"],
  "/api/email/preferences": ["GET", "POST"],
  // Data rights: export, deletion, erasure of sensitive answers
  "/api/account": ["GET", "POST"],
  "/api/account/export": ["GET"],
  "/api/account/deletion-status": ["GET"],
  "/api/vault": ["DELETE"],
  // Not member-authenticated (signature, secret or public)
  "/api/email/unsubscribe": ["GET"],
  "/api/email/webhook": ["POST"],
  "/api/email/inbound": ["POST"],
  "/api/internal/email-dispatch": ["POST"],
  "/api/auth/callback-exchange": ["POST"],
  "/api/health": ["GET"],
};

export function suspendedMayAccess(pathname: string, method: string): boolean {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  const verb = method === "HEAD" ? "GET" : method;
  if (verb === "OPTIONS") return true;
  return Object.hasOwn(SUSPENDED_ALLOWED, path) && SUSPENDED_ALLOWED[path].includes(verb);
}

export const RESTRICTED_BODY = {
  error: "Access to this account is restricted. You can appeal, contact support, export your data or delete your account.",
  code: "account_restricted",
} as const;
export const UNAVAILABLE_BODY = {
  error: "We couldn't check your account just now. Please try again shortly.",
  code: "access_check_unavailable",
} as const;
