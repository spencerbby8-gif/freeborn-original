/* A.7 — daily likes quota helpers (owner rulings 2026-12-04).
   The cap:8 outbound positive likes per UTC day, super likes included;
   like-backs/matched re-likes/passes exempt; chats never touched. */

export const DAILY_LIKE_LIMIT = 8;

/** The current UTC calendar day as YYYY-MM-DD — quota days are server UTC. */
export function utcDay(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** Next UTC midnight as an ISO timestamp — when the day's quota resets. */
export function nextUtcMidnightIso(now: Date = new Date()): string {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  ).toISOString();
}

/** Honest quota snapshot for API responses. */
export function likesQuotaPayload(consumed: number, now: Date = new Date()) {
  return {
    limit: DAILY_LIKE_LIMIT,
    remaining: Math.max(0, DAILY_LIKE_LIMIT - consumed),
    resetsAt: nextUtcMidnightIso(now),
  };
}
