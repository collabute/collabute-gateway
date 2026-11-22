import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadEnv } from '@/core/config/env';
import { AppModule } from '@/app.module';
import { MorningBriefingService } from '@/intelligence/insight-engine/services/morning-briefing.service';
import { ProactiveDeckService } from '@/intelligence/insight-engine/services/proactive-deck.service';
import { UserMemoryService } from '@/intelligence/user-memory';
import { GoogleOAuthService } from '@/integrations/google-oauth/google-oauth.service';
import { MicrosoftOAuthService } from '@/integrations/microsoft-oauth/microsoft-oauth.service';
import { SchedulesService } from '@/product/schedules/schedules.service';
import { parseCronTasks } from './cron-tasks';
import { shouldRunOAuthHealthCheck } from './oauth-health-check-window';

loadEnv();

const OAUTH_HEALTH_CHECK_INTERVAL_HOURS = 6;
// Refresh calls are per-user network round trips; running them one-at-a-time
// serializes the whole health check behind however many connections exist.
// Chunk into bounded-concurrency batches instead.
const OAUTH_HEALTH_CHECK_CONCURRENCY = 10;

/**
 * Runs `fn` over `items` in batches of at most `batchSize` running
 * concurrently. `fn` is expected to catch its own errors (as the
 * oauth-health-check callers do below) so one failed item never aborts the
 * rest of the batch.
 */
async function runInBatches<T>(
  items: T[],
  batchSize: number,
  fn: (item: T) => Promise<unknown>,
): Promise<void> {
  for (let i = 0; i < items.length; i += batchSize) {
    await Promise.all(items.slice(i, i + batchSize).map(fn));
  }
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseWindowMinute(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value);
  if (!match) return fallback;
  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return fallback;
  return hour * 60 + minute;
}

async function main() {
  const logger = new Logger('CollabuteCron');
  // Cron tasks are short-lived; the email composer's sender runs in the API server only.
  process.env.EMAIL_RUNNER_DISABLED = '1';
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const tasks = parseCronTasks(process.env.COLLABUTE_CRON_TASKS);
    logger.log(`Running cron tasks: ${tasks.join(', ') || 'none'}`);

    if (tasks.includes('proactive-decks')) {
      const service = app.get(ProactiveDeckService);
      const result = await service.prewarmDueProactiveDecks({
        batchSize: parsePositiveInt(
          process.env.PROACTIVE_DECK_BATCH_SIZE ?? process.env.MORNING_BRIEFING_BATCH_SIZE,
          100,
        ),
      });

      logger.log(`Proactive deck prewarm complete: ${JSON.stringify(result)}`);
    }

    if (tasks.includes('daily-briefings')) {
      const service = app.get(MorningBriefingService);
      const result = await service.prewarmDueDailyBriefings({
        batchSize: parsePositiveInt(process.env.MORNING_BRIEFING_BATCH_SIZE, 100),
        windowStartMinute: parseWindowMinute(process.env.MORNING_BRIEFING_WINDOW_START, 7 * 60),
        windowEndMinute: parseWindowMinute(process.env.MORNING_BRIEFING_WINDOW_END, 9 * 60 + 30),
      });

      logger.log(`Daily briefing prewarm complete: ${JSON.stringify(result)}`);
    }

    if (tasks.includes('oauth-health-check')) {
      const now = new Date();
      if (shouldRunOAuthHealthCheck(now, OAUTH_HEALTH_CHECK_INTERVAL_HOURS)) {
        const googleOAuth = app.get(GoogleOAuthService);
        const microsoftOAuth = app.get(MicrosoftOAuthService);

        const googleUserIds = await googleOAuth.listConnectedUserIds();
        const microsoftUserIds = await microsoftOAuth.listConnectedUserIds();

        await Promise.all([
          runInBatches(googleUserIds, OAUTH_HEALTH_CHECK_CONCURRENCY, (userId) =>
            googleOAuth.getAccessToken(userId).catch((error) => {
              logger.warn(`Google OAuth health check failed for user ${userId}: ${String(error)}`);
            }),
          ),
          runInBatches(microsoftUserIds, OAUTH_HEALTH_CHECK_CONCURRENCY, (userId) =>
            microsoftOAuth.getAccessToken(userId).catch((error) => {
              logger.warn(
                `Microsoft OAuth health check failed for user ${userId}: ${String(error)}`,
              );
            }),
          ),
        ]);

        logger.log(
          `OAuth health check complete: checked ${googleUserIds.length} Google, ${microsoftUserIds.length} Microsoft connections`,
        );
      } else {
        logger.log("Skipping oauth-health-check: outside this run's time window");
      }
    }

    if (tasks.includes('dispatch-due-schedules')) {
      const service = app.get(SchedulesService);
      // Reap before dispatching so this tick's fresh runs are never candidates.
      const reaped = await service.reapStaleRuns();
      logger.log(`Stale schedule run reap complete: ${JSON.stringify(reaped)}`);
      const result = await service.dispatchDueSchedules({
        batchSize: parsePositiveInt(process.env.SCHEDULE_DISPATCH_BATCH_SIZE, 50),
      });
      logger.log(`Schedule dispatch complete: ${JSON.stringify(result)}`);
    }

    if (tasks.includes('embed-user-memories')) {
      const result = await app.get(UserMemoryService).embedMissing();
      if (result) logger.log(`Memory embedding catch-up complete: ${JSON.stringify(result)}`);
    }
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error('Collabute cron failed:', error);
  process.exit(1);
});
