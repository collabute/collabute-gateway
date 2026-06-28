import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { eq, isNotNull } from 'drizzle-orm';
import { loadEnv } from '@/core/config/env';
import { AppModule } from '@/app.module';
import { DrizzleService } from '@/database/drizzle.service';
import {
  ParticipantContextService,
  type ParticipantInput,
} from '@/intelligence/context-graph/services/participant-context.service';
import { calendarEvents, meetingParticipants, meetings } from '@/database/schema';

loadEnv();

/**
 * One-off, idempotent backfill that projects existing meeting participants and
 * calendar attendees into the participant-entity layer of the context graph
 * (Person nodes + ATTENDED / INVITED_TO / IS_USER edges). Reuses the exact same
 * upsert path as the live endpoint, so re-running never duplicates.
 *
 * Run on demand (NOT wired into any cron):
 *   pnpm run backfill:participant-entities
 *   pnpm run backfill:participant-entities -- --dry-run
 */

const BATCH_LOG_EVERY = 100;

function isDryRun(): boolean {
  return process.argv.includes('--dry-run');
}

interface BackfillStats {
  meetingsProcessed: number;
  calendarEventsProcessed: number;
  participantsUpserted: number;
  linkedToUsers: number;
}

async function backfillMeetingParticipants(
  db: DrizzleService['db'],
  participantContext: ParticipantContextService,
  logger: Logger,
  dryRun: boolean,
  stats: BackfillStats,
): Promise<void> {
  const rows = await db
    .select({
      meetingId: meetings.id,
      organizationId: meetings.organizationId,
      email: meetingParticipants.email,
      displayName: meetingParticipants.displayName,
    })
    .from(meetingParticipants)
    .innerJoin(meetings, eq(meetingParticipants.meetingId, meetings.id));

  const byMeeting = new Map<string, { organizationId: string; participants: ParticipantInput[] }>();

  for (const row of rows) {
    if (!row.organizationId) continue;
    const entry = byMeeting.get(row.meetingId) ?? {
      organizationId: row.organizationId,
      participants: [],
    };
    entry.participants.push({
      ...(row.email ? { email: row.email } : {}),
      ...(row.displayName ? { name: row.displayName } : {}),
    });
    byMeeting.set(row.meetingId, entry);
  }

  logger.log(`Found ${byMeeting.size} meetings with participants to backfill`);

  for (const [meetingId, entry] of byMeeting) {
    if (entry.participants.length === 0) continue;

    if (dryRun) {
      stats.meetingsProcessed += 1;
      stats.participantsUpserted += entry.participants.length;
      continue;
    }

    const result = await participantContext.upsertParticipants({
      organizationId: entry.organizationId,
      participants: entry.participants,
      source: 'meeting_transcript',
      meetingId,
    });

    stats.meetingsProcessed += 1;
    stats.participantsUpserted += result.upserted;
    stats.linkedToUsers += result.linkedToUsers;

    if (stats.meetingsProcessed % BATCH_LOG_EVERY === 0) {
      logger.log(`...processed ${stats.meetingsProcessed} meetings`);
    }
  }
}

async function backfillCalendarAttendees(
  db: DrizzleService['db'],
  participantContext: ParticipantContextService,
  logger: Logger,
  dryRun: boolean,
  stats: BackfillStats,
): Promise<void> {
  const events = await db
    .select({
      id: calendarEvents.id,
      organizationId: calendarEvents.organizationId,
      attendeeProfiles: calendarEvents.attendeeProfiles,
      attendees: calendarEvents.attendees,
    })
    .from(calendarEvents)
    .where(isNotNull(calendarEvents.organizationId));

  logger.log(`Found ${events.length} calendar events to backfill`);

  for (const event of events) {
    if (!event.organizationId) continue;

    const participants: ParticipantInput[] = [];

    if (event.attendeeProfiles && event.attendeeProfiles.length > 0) {
      for (const profile of event.attendeeProfiles) {
        participants.push({
          ...(profile.email ? { email: profile.email } : {}),
          ...(profile.displayName ? { name: profile.displayName } : {}),
        });
      }
    } else if (event.attendees && event.attendees.length > 0) {
      for (const email of event.attendees) {
        if (email) participants.push({ email });
      }
    }

    if (participants.length === 0) continue;

    if (dryRun) {
      stats.calendarEventsProcessed += 1;
      stats.participantsUpserted += participants.length;
      continue;
    }

    const result = await participantContext.upsertParticipants({
      organizationId: event.organizationId,
      participants,
      source: 'calendar',
      meetingId: event.id,
    });

    stats.calendarEventsProcessed += 1;
    stats.participantsUpserted += result.upserted;
    stats.linkedToUsers += result.linkedToUsers;

    if (stats.calendarEventsProcessed % BATCH_LOG_EVERY === 0) {
      logger.log(`...processed ${stats.calendarEventsProcessed} calendar events`);
    }
  }
}

async function main(): Promise<void> {
  const logger = new Logger('BackfillParticipantEntities');
  const dryRun = isDryRun();

  if (dryRun) {
    logger.log('Running in DRY-RUN mode — no graph writes will be performed');
  }

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn', 'log'],
  });

  const stats: BackfillStats = {
    meetingsProcessed: 0,
    calendarEventsProcessed: 0,
    participantsUpserted: 0,
    linkedToUsers: 0,
  };

  try {
    const drizzle = app.get(DrizzleService);
    const participantContext = app.get(ParticipantContextService);

    await backfillMeetingParticipants(drizzle.db, participantContext, logger, dryRun, stats);
    await backfillCalendarAttendees(drizzle.db, participantContext, logger, dryRun, stats);

    logger.log(
      `Backfill complete${dryRun ? ' (dry-run)' : ''}: ` +
        `meetings=${stats.meetingsProcessed} calendarEvents=${stats.calendarEventsProcessed} ` +
        `participantsUpserted=${stats.participantsUpserted} linkedToUsers=${stats.linkedToUsers}`,
    );
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error('Participant-entity backfill failed:', error);
  process.exit(1);
});
