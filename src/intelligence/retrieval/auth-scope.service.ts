import {
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import type { RequestUser } from '@/identity/session/types';
import { DrizzleService } from '@/database/drizzle.service';
import { meetings } from '@/database/schema/meetings';
import { RETRIEVAL_ERROR_CODES } from './retrieval.types';
import { buildMeetingAccessCondition } from './meeting-access-condition';

export interface MeetingConnectionsBasics {
  id: string;
  title: string;
  date: string | null;
}

@Injectable()
export class AuthScopeService {
  constructor(private readonly drizzle: DrizzleService) {}

  requireOrganization(user: RequestUser, requestId: string): string {
    if (!user.activeOrganizationId) {
      throw new ForbiddenException({
        message: 'Organization required',
        details: {
          code: RETRIEVAL_ERROR_CODES.RETRIEVAL_SCOPE_FORBIDDEN,
          requestId,
        },
      });
    }

    return user.activeOrganizationId;
  }

  getRequestId(request: Request): string {
    const incoming = request.headers['x-request-id'];
    if (Array.isArray(incoming)) {
      return incoming[0] || `retr_${Date.now()}`;
    }
    return incoming || `retr_${Date.now()}`;
  }

  async assertMeetingScope(options: {
    meetingId?: string;
    organizationId: string;
    user: RequestUser;
    requestId: string;
  }): Promise<void> {
    const { meetingId, organizationId, user, requestId } = options;
    if (!meetingId?.trim()) {
      throw new UnprocessableEntityException({
        message: 'meetingId is required for meeting context',
        details: {
          code: RETRIEVAL_ERROR_CODES.INVALID_RETRIEVAL_CONTRACT,
          requestId,
        },
      });
    }

    await this.assertMeetingScopeViaPostgres({
      meetingId,
      organizationId,
      user,
      requestId,
    });
  }

  async getMeetingBasicsForConnections(
    meetingId: string,
    organizationId: string,
  ): Promise<MeetingConnectionsBasics | null> {
    const [row] = await this.drizzle.db
      .select({
        id: meetings.id,
        title: meetings.title,
        actualStart: meetings.actualStart,
      })
      .from(meetings)
      .where(and(eq(meetings.id, meetingId), eq(meetings.organizationId, organizationId)))
      .limit(1);

    if (!row) {
      return null;
    }

    return {
      id: row.id,
      title: row.title?.trim() || 'Untitled Meeting',
      date: row.actualStart?.toISOString() ?? null,
    };
  }

  async listAccessibleMeetingIds(
    user: RequestUser,
    organizationId: string,
    limit = 2000,
  ): Promise<string[]> {
    const rows = await this.drizzle.db
      .select({ id: meetings.id })
      .from(meetings)
      .where(buildMeetingAccessCondition({ userId: user.id, organizationId }))
      .limit(limit);

    return rows.map((row) => row.id);
  }

  private buildPostgresMeetingAccessCondition(user: RequestUser, organizationId: string) {
    return buildMeetingAccessCondition({
      userId: user.id,
      organizationId,
    });
  }

  private async assertMeetingScopeViaPostgres(options: {
    meetingId: string;
    organizationId: string;
    user: RequestUser;
    requestId: string;
  }): Promise<void> {
    const { meetingId, organizationId, user, requestId } = options;

    const accessibleRows = await this.drizzle.db
      .select({ id: meetings.id })
      .from(meetings)
      .where(
        and(
          eq(meetings.id, meetingId),
          eq(meetings.organizationId, organizationId),
          this.buildPostgresMeetingAccessCondition(user, organizationId),
        ),
      )
      .limit(1);

    if (accessibleRows.length > 0) {
      return;
    }

    const [existingMeeting] = await this.drizzle.db
      .select({ id: meetings.id })
      .from(meetings)
      .where(and(eq(meetings.id, meetingId), eq(meetings.organizationId, organizationId)))
      .limit(1);

    if (!existingMeeting) {
      throw new NotFoundException({
        message: 'Meeting not found',
        details: {
          code: RETRIEVAL_ERROR_CODES.RETRIEVAL_MEETING_NOT_FOUND,
          requestId,
          meetingId,
        },
      });
    }

    throw new ForbiddenException({
      message: 'You do not have access to this meeting context',
      details: {
        code: RETRIEVAL_ERROR_CODES.RETRIEVAL_SCOPE_FORBIDDEN,
        requestId,
        meetingId,
      },
    });
  }
}
