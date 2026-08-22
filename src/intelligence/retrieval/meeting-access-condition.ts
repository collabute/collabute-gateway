import { sql } from 'drizzle-orm';
import { meetings } from '@/database/schema/meetings';

export interface MeetingAccessIdentity {
  userId: string;
  organizationId: string;
}

/**
 * Canonical relational meeting visibility rule used by agent and retrieval paths.
 *
 * Organization membership alone does not grant access. Agent and retrieval
 * context is always tenant-local: external direct shares are deliberately
 * view-only and never become inherited AI/MCP visibility.
 */
export function buildMeetingAccessCondition(identity: MeetingAccessIdentity) {
  return sql<boolean>`(
    ${meetings.organizationId} = ${identity.organizationId}
    and (
        ${meetings.createdBy} = ${identity.userId}
        or exists (
          select 1
          from organization_settings os
          where os.organization_id = ${identity.organizationId}
            and (
              os.meeting_auto_share_mode = 'organization'
              or (
                os.meeting_auto_share_mode = 'selected'
                and os.meeting_auto_share_user_ids @> jsonb_build_array(${identity.userId}::text)
              )
            )
        )
        or exists (
        select 1
        from meeting_participants mp
        where mp.meeting_id = ${meetings.id}
          and (
            mp.matched_user_id = ${identity.userId}
            or lower(mp.email) = (
              select lower("email")
              from "user"
              where "id" = ${identity.userId}
              limit 1
            )
          )
        )
        or exists (
        select 1
        from meeting_internal_shares mis
        where mis.meeting_id = ${meetings.id}
          and mis.recipient_user_id = ${identity.userId}
          and mis.organization_id = ${meetings.organizationId}
          and mis.revoked_at is null
        )
    )
  )`;
}
