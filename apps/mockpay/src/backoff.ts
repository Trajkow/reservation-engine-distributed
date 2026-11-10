/** Delay in seconds before the next attempt: 2, 5, 10, 30, 60, 60, ... */
export const BACKOFF_SCHEDULE_S = [2, 5, 10, 30, 60] as const;

/** `failedAttempts` = how many attempts have failed so far (>= 1). */
export function backoffSeconds(failedAttempts: number): number {
  const i = Math.max(0, Math.min(failedAttempts - 1, BACKOFF_SCHEDULE_S.length - 1));
  return BACKOFF_SCHEDULE_S[i]!;
}
