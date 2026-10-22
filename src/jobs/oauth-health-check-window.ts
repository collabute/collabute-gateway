/**
 * Gates the oauth-health-check cron task so it only actually runs once
 * every `intervalHours`, even though the surrounding cron container invokes
 * every 15 minutes (EventBridge Scheduler on PROD, systemd timer on DEV). Mirrors the existing
 * windowStartMinute/windowEndMinute idiom used by daily-briefings in
 * cron-runner.job.ts, but as a simple hour-modulus check since this task
 * has no specific time-of-day requirement (unlike daily-briefings, which
 * must land in a user's morning).
 */
export function shouldRunOAuthHealthCheck(now: Date, intervalHours: number): boolean {
  if (intervalHours <= 0) return false;
  return now.getUTCHours() % intervalHours === 0 && now.getUTCMinutes() < 15;
}
