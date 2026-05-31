import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { Request } from 'express';
import type { RequestUser } from '@/identity/session/types';
import { GraphDbService } from '@/intelligence/context-graph/graph-db.service';
import { RETRIEVAL_ERROR_CODES } from './retrieval.types';

@Injectable()
export class AuthScopeService {
  constructor(private readonly graphDb: GraphDbService) {}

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

    if (!this.graphDb.isAvailable()) {
      throw new BadRequestException({
        message: 'Context graph is not available',
        details: {
          code: RETRIEVAL_ERROR_CODES.RETRIEVAL_GRAPH_QUERY_FAILED,
          requestId,
        },
      });
    }

    const result = await this.graphDb.runQuery(
      `
      MATCH (m:Meeting {id: $meetingId, organizationId: $orgId})
      OPTIONAL MATCH (u:User)-[:ATTENDED]->(m)
      WITH m, collect(DISTINCT u.id) AS attendeeIds
      RETURN m.id AS meetingId, attendeeIds
      LIMIT 1
      `,
      {
        meetingId,
        orgId: organizationId,
      },
    );

    if (result.records.length === 0) {
      throw new NotFoundException({
        message: 'Meeting not found',
        details: {
          code: RETRIEVAL_ERROR_CODES.RETRIEVAL_MEETING_NOT_FOUND,
          requestId,
          meetingId,
        },
      });
    }

    const attendeeIds = (result.records[0].get('attendeeIds') as string[] | null) ?? [];
    const membershipRole = user.membership?.role?.toLowerCase();
    const isAdminLike = membershipRole === 'owner' || membershipRole === 'admin';

    if (!isAdminLike && attendeeIds.length > 0 && !attendeeIds.includes(user.id)) {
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

  /**
   * Visibility guard for org + user scoped retrieval.
   * Uses organization boundary first, then user-level fields when present.
   */
  buildVisibilityPredicate(nodeAlias = 'n'): string {
    return `
      ${nodeAlias}.organizationId = $orgId AND (
        COALESCE(${nodeAlias}.visibility, 'org') IN ['org', 'public'] OR
        ${nodeAlias}.userId = $userId OR
        ${nodeAlias}.ownerUserId = $userId OR
        ${nodeAlias}.createdByUserId = $userId
      )
    `;
  }
}
