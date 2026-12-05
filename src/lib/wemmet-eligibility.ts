/* We Met check-in eligibility — the ONE implementation of the approved rule.
 *
 * Blueprint law (corrected blueprint, Progressive Feature 5): a We Met-style
 * prompt may exist only for a match that is at least 7 days old whose
 * conversation is genuinely two-way — a message from EACH member. It must
 * never appear immediately after a match or merely because someone opens
 * chat. No message-count threshold beyond "both members have spoken" is
 * documented product law, so none is implemented here.
 *
 * Shared by:
 *   - GET  /api/chat/messages  → thread.weMet.eligible (check-in card gate)
 *   - POST /api/matches/outcome → first-report gate (409 when ineligible)
 * Both call sites must import THIS function so the two gates can never drift.
 */

/** Minimum match age before a We Met prompt may exist: 7 days, in ms. */
export const WEMMET_MIN_MATCH_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function wemmetEligible(input: {
  matchCreatedAt: Date;
  userA: string;
  userB: string;
  messageSenderIds: readonly string[];
  now?: number;
}): boolean {
  const now = input.now ?? Date.now();
  return (
    now - input.matchCreatedAt.getTime() >= WEMMET_MIN_MATCH_AGE_MS &&
    input.messageSenderIds.includes(input.userA) &&
    input.messageSenderIds.includes(input.userB)
  );
}
