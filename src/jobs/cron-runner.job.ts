import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { loadEnv } from '@/core/config/env';
import { AppModule } from '@/app.module';
import { MorningBriefingService } from '@/intelligence/insight-engine/services/morning-briefing.service';
import { ProactiveDeckService } from '@/intelligence/insight-engine/services/proactive-deck.service';

loadEnv();

type CronTaskName = 'proactive-decks' | 'daily-briefings';
type SupportedCronTaskName = CronTaskName | 'morning-briefings';

const DEFAULT_TASKS: CronTaskName[] = ['proactive-decks', 'daily-briefings'];
const SUPPORTED_TASKS = new Set<SupportedCronTaskName>([
  'proactive-decks',
  'daily-briefings',
  'morning-briefings',
]);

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

function getEnabledTasks(): CronTaskName[] {
  const raw = process.env.COLLABUTE_CRON_TASKS?.trim();
  if (!raw) return DEFAULT_TASKS;

  return raw
    .split(',')
    .map((task) => task.trim())
    .filter((task): task is SupportedCronTaskName => SUPPORTED_TASKS.has(task as SupportedCronTaskName))
    .map((task): CronTaskName => (task === 'morning-briefings' ? 'daily-briefings' : task));
}

async function main() {
  const logger = new Logger('CollabuteCron');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  try {
    const tasks = getEnabledTasks();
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
        windowEndMinute: parseWindowMinute(
          process.env.MORNING_BRIEFING_WINDOW_END,
          9 * 60 + 30,
        ),
      });

      logger.log(`Daily briefing prewarm complete: ${JSON.stringify(result)}`);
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
