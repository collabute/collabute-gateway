import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { isoString, toNumber } from '@/intelligence/context-graph/context-sql';
import type { TopicCluster } from '../insight-engine.types';

type ClusterRow = {
  name: string;
  description: string | null;
  meeting_count: number | string;
  meetings: Array<{ id: string; title: string | null; date: string }> | null;
  decisions: Array<{ id: string; title: string; status: string }> | null;
};

@Injectable()
export class TopicIntelligenceService {
  private readonly logger = new Logger(TopicIntelligenceService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  /**
   * Topics from recent meeting summaries, grouped by name, with the meetings
   * that discussed them and the decisions made in those meetings. With a
   * userId, only meetings the user created or was matched as a participant of.
   */
  async getTopicClusters(
    organizationId: string,
    options?: { userId?: string; daysBack?: number },
  ): Promise<TopicCluster[]> {
    const daysBack = options?.daysBack ?? 30;
    const attended = options?.userId
      ? sql`and (m.created_by = ${options.userId} or exists (
          select 1 from meeting_participants mp
          where mp.meeting_id = m.id and mp.matched_user_id = ${options.userId}))`
      : sql``;

    try {
      const result = await this.drizzle.db.execute<ClusterRow>(sql`
        with mentions as (
          select distinct on (m.id, lower(topic->>'name'))
            lower(topic->>'name') as key, topic->>'name' as name,
            topic->>'description' as description,
            m.id as meeting_id, m.title,
            coalesce(m.actual_start, m.scheduled_start, m.created_at) as start_time
          from meetings m
          join transcriptions t on t.meeting_id = m.id
          join meeting_summaries ms on ms.transcription_id = t.id
          cross join lateral jsonb_array_elements(
            case when jsonb_typeof(ms.topics) = 'array' then ms.topics else '[]'::jsonb end
          ) as topic
          where m.organization_id = ${organizationId}
            and coalesce(topic->>'name', '') <> ''
            and coalesce(m.actual_start, m.scheduled_start, m.created_at)
              > now() - make_interval(days => ${daysBack}::int)
            ${attended}
        )
        select min(name) as name, max(description) as description,
          count(*) as meeting_count,
          jsonb_agg(jsonb_build_object('id', meeting_id, 'title', title, 'date', start_time)
            order by start_time) as meetings,
          (
            select coalesce(jsonb_agg(distinct jsonb_build_object(
              'id', d.id, 'title', d.title, 'status', lower(d.status))), '[]'::jsonb)
            from context_decisions d
            where d.organization_id = ${organizationId}
              and d.source_id in (select meeting_id from mentions inner_m where inner_m.key = mentions.key)
          ) as decisions
        from mentions
        group by key
        order by meeting_count desc
        limit 20
      `);

      return result.rows.map((row) => {
        const meetingCount = toNumber(row.meeting_count);
        const decisions = (row.decisions ?? []).filter((decision) => decision.id);
        const hasUnresolvedDecisions = decisions.some(
          (decision) => decision.status !== 'implemented' && decision.status !== 'completed',
        );
        const meetings = (row.meetings ?? []).map((meeting) => ({
          id: meeting.id,
          title: meeting.title ?? 'Untitled Meeting',
          date: isoString(meeting.date),
        }));

        let status: TopicCluster['status'];
        if (meetingCount >= 3 && hasUnresolvedDecisions) status = 'stalled';
        else if (meetingCount >= 3) status = 'recurring';
        else if (meetingCount === 1) status = 'trending';
        else status = 'resolved';

        return {
          name: row.name,
          description: row.description || null,
          meetingCount,
          meetings,
          decisions: decisions.map((decision) => ({
            id: decision.id,
            title: decision.title,
            status: decision.status || 'active',
          })),
          status,
          firstMentioned: meetings[0]?.date ?? '',
          lastMentioned: meetings[meetings.length - 1]?.date ?? '',
        };
      });
    } catch (error) {
      this.logger.error('Failed to get topic clusters', error);
      return [];
    }
  }
}
