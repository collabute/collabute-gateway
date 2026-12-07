import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { DrizzleService } from '@/database/drizzle.service';
import { meetings } from '@/database/schema/meetings';
import { buildMeetingAccessCondition } from '@/intelligence/retrieval/meeting-access-condition';

/**
 * Throws 404 MEETING_NOT_FOUND when the meeting is not in the organization, and
 * 403 MEETING_ACCESS_DENIED when it is but the user cannot see it.
 */
export async function assertMeetingAccess(
  db: DrizzleService['db'],
  input: { meetingId: string; userId: string; organizationId: string },
): Promise<void> {
  const accessible = await db
    .select({ id: meetings.id })
    .from(meetings)
    .where(
      and(
        eq(meetings.id, input.meetingId),
        eq(meetings.organizationId, input.organizationId),
        buildMeetingAccessCondition({
          userId: input.userId,
          organizationId: input.organizationId,
        }),
      ),
    )
    .limit(1);

  if (accessible.length > 0) return;

  const [existing] = await db
    .select({ id: meetings.id })
    .from(meetings)
    .where(and(eq(meetings.id, input.meetingId), eq(meetings.organizationId, input.organizationId)))
    .limit(1);

  if (!existing) {
    throw new NotFoundException({ code: 'MEETING_NOT_FOUND', message: 'Meeting not found' });
  }

  throw new ForbiddenException({
    code: 'MEETING_ACCESS_DENIED',
    message: 'You do not have access to this meeting.',
  });
}
