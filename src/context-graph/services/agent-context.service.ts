import { Injectable, Logger } from '@nestjs/common';
import {
  GraphRAGService,
  MeetingContext,
  DecisionContext,
  TaskContext,
  TopicContext,
} from './graph-rag.service';
import { GraphDbService } from '../graph-db.service';

export interface AgentContextRequest {
  userId: string;
  organizationId: string;
  query: string;
  embedding: number[];
  conversationType?: 'desktop_chat' | 'slack_agent' | 'api';
  meetingId?: string;
}

export interface AssembledContext {
  relevantMeetings: MeetingContext[];
  recentDecisions: DecisionContext[];
  relatedTasks: TaskContext[];
  topics: TopicContext[];
  userContext: UserContext;
  conversationSummary?: string;
  confidence: number;
  sources: string[];
}

export interface UserContext {
  recentMeetingsCount: number;
  pendingTasksCount: number;
  frequentTopics: string[];
  recentActivity: string[];
}

@Injectable()
export class AgentContextService {
  private readonly logger = new Logger(AgentContextService.name);

  constructor(
    private readonly graphRAG: GraphRAGService,
    private readonly graphDb: GraphDbService,
  ) {}

  async assembleContext(request: AgentContextRequest): Promise<AssembledContext> {
    const { userId, organizationId, query, embedding, meetingId } = request;

    // Get GraphRAG context based on query embedding
    const graphContext = await this.graphRAG.retrieveContext({
      query,
      embedding,
      userId,
      organizationId,
      maxResults: 5,
      maxHops: 2,
    });

    // Get user-specific context
    const userContextData = await this.graphRAG.getUserContext(userId, organizationId);

    // If we have a meeting context, get additional meeting-specific context
    let meetingSpecificContext: MeetingContext[] = [];
    if (meetingId) {
      meetingSpecificContext = await this.getMeetingSpecificContext(meetingId, organizationId);
    }

    // Merge meeting contexts (prioritize meeting-specific if available)
    const relevantMeetings = this.mergeMeetings(
      meetingSpecificContext,
      graphContext.meetings,
      userContextData.recentMeetings,
    );

    // Build user context summary
    const userContext: UserContext = {
      recentMeetingsCount: userContextData.recentMeetings.length,
      pendingTasksCount: userContextData.pendingTasks.length,
      frequentTopics: userContextData.frequentTopics.map((t) => t.name),
      recentActivity: this.buildRecentActivitySummary(userContextData),
    };

    // Calculate overall confidence based on retrieved context
    const confidence = this.calculateConfidence(graphContext, meetingId);

    // Build source references
    const sources = this.buildSourceReferences(graphContext, meetingId);

    return {
      relevantMeetings,
      recentDecisions: this.mergeDecisions(graphContext.decisions, userContextData.recentDecisions),
      relatedTasks: this.mergeTasks(graphContext.tasks, userContextData.pendingTasks),
      topics: graphContext.topics,
      userContext,
      confidence,
      sources,
    };
  }

  private async getMeetingSpecificContext(
    meetingId: string,
    organizationId: string,
  ): Promise<MeetingContext[]> {
    if (!this.graphDb.isAvailable()) {
      return [];
    }

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (m:Meeting {id: $meetingId, organizationId: $orgId})

        // Get decisions from this meeting
        OPTIONAL MATCH (d:Decision)-[:MADE_DURING]->(m)

        // Get participants
        OPTIONAL MATCH (p:User)-[:ATTENDED]->(m)

        RETURN
          properties(m) AS meeting,
          collect(DISTINCT d.title) AS decisions,
          collect(DISTINCT p.name) AS participants
        `,
        { meetingId, orgId: organizationId },
      );

      if (result.records.length === 0) {
        return [];
      }

      const record = result.records[0].toObject();
      const meeting = record.meeting as Record<string, unknown>;
      const decisions = (record.decisions as string[]) || [];
      const participants = (record.participants as string[]) || [];

      if (!meeting) return [];

      return [
        {
          id: meeting.id as string,
          title: meeting.title as string,
          summary: meeting.summary as string | undefined,
          startTime: meeting.startTime as string,
          endTime: meeting.endTime as string | undefined,
          relevanceScore: 1.0, // Current meeting is always most relevant
          decisions: decisions.filter(Boolean),
          participants: participants.filter(Boolean),
        },
      ];
    } catch (error) {
      this.logger.error('Failed to get meeting-specific context', error);
      return [];
    }
  }

  private mergeMeetings(
    meetingSpecific: MeetingContext[],
    fromGraph: MeetingContext[],
    fromUser: MeetingContext[],
  ): MeetingContext[] {
    const seen = new Set<string>();
    const merged: MeetingContext[] = [];

    // Meeting-specific first (highest priority)
    for (const m of meetingSpecific) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        merged.push(m);
      }
    }

    // Graph results second
    for (const m of fromGraph) {
      if (!seen.has(m.id)) {
        seen.add(m.id);
        merged.push(m);
      }
    }

    // User's recent meetings last
    for (const m of fromUser) {
      if (!seen.has(m.id) && merged.length < 5) {
        seen.add(m.id);
        merged.push({ ...m, relevanceScore: m.relevanceScore * 0.8 });
      }
    }

    return merged.slice(0, 5);
  }

  private mergeDecisions(
    fromGraph: DecisionContext[],
    fromUser: DecisionContext[],
  ): DecisionContext[] {
    const seen = new Set<string>();
    const merged: DecisionContext[] = [];

    for (const d of fromGraph) {
      if (!seen.has(d.id)) {
        seen.add(d.id);
        merged.push(d);
      }
    }

    for (const d of fromUser) {
      if (!seen.has(d.id) && merged.length < 5) {
        seen.add(d.id);
        merged.push({ ...d, relevanceScore: d.relevanceScore * 0.8 });
      }
    }

    return merged.slice(0, 5);
  }

  private mergeTasks(fromGraph: TaskContext[], fromUser: TaskContext[]): TaskContext[] {
    const seen = new Set<string>();
    const merged: TaskContext[] = [];

    for (const t of fromGraph) {
      if (!seen.has(t.id)) {
        seen.add(t.id);
        merged.push(t);
      }
    }

    for (const t of fromUser) {
      if (!seen.has(t.id) && merged.length < 10) {
        seen.add(t.id);
        merged.push(t);
      }
    }

    return merged.slice(0, 10);
  }

  private buildRecentActivitySummary(userContext: {
    recentMeetings: MeetingContext[];
    pendingTasks: TaskContext[];
    recentDecisions: DecisionContext[];
  }): string[] {
    const activity: string[] = [];

    if (userContext.recentMeetings.length > 0) {
      const lastMeeting = userContext.recentMeetings[0];
      activity.push(`Last meeting: "${lastMeeting.title}"`);
    }

    if (userContext.pendingTasks.length > 0) {
      const urgentTasks = userContext.pendingTasks.filter(
        (t) => t.priority === 'HIGH' || t.priority === 'URGENT',
      );
      if (urgentTasks.length > 0) {
        activity.push(`${urgentTasks.length} urgent/high priority tasks pending`);
      }
    }

    if (userContext.recentDecisions.length > 0) {
      activity.push(`Recently involved in ${userContext.recentDecisions.length} decision(s)`);
    }

    return activity;
  }

  private calculateConfidence(
    graphContext: { totalScore: number; meetings: unknown[]; decisions: unknown[] },
    meetingId?: string,
  ): number {
    let confidence = 0;

    // Base confidence from graph retrieval score
    if (graphContext.totalScore > 0) {
      confidence += Math.min(graphContext.totalScore / 5, 0.5); // Max 0.5 from graph
    }

    // Bonus for having meeting context
    if (meetingId) {
      confidence += 0.2;
    }

    // Bonus for having decisions
    if (graphContext.decisions.length > 0) {
      confidence += 0.15;
    }

    // Bonus for having meetings
    if (graphContext.meetings.length > 0) {
      confidence += 0.15;
    }

    return Math.min(confidence, 1.0);
  }

  private buildSourceReferences(
    graphContext: { meetings: MeetingContext[]; decisions: DecisionContext[] },
    meetingId?: string,
  ): string[] {
    const sources: string[] = [];

    if (meetingId) {
      sources.push(`meeting:${meetingId}`);
    }

    for (const m of graphContext.meetings.slice(0, 3)) {
      if (m.id !== meetingId) {
        sources.push(`meeting:${m.id}`);
      }
    }

    for (const d of graphContext.decisions.slice(0, 3)) {
      sources.push(`decision:${d.id}`);
    }

    return sources;
  }

  formatContextForPrompt(context: AssembledContext): string {
    const sections: string[] = [];

    // User context
    if (context.userContext.recentActivity.length > 0) {
      sections.push(`## User Activity\n${context.userContext.recentActivity.join('\n')}`);
    }

    // Relevant meetings
    if (context.relevantMeetings.length > 0) {
      const meetingsText = context.relevantMeetings
        .map((m) => {
          let text = `- **${m.title}** (${m.startTime})`;
          if (m.summary) text += `\n  Summary: ${m.summary}`;
          if (m.decisions?.length) text += `\n  Decisions: ${m.decisions.join(', ')}`;
          return text;
        })
        .join('\n');
      sections.push(`## Related Meetings\n${meetingsText}`);
    }

    // Recent decisions
    if (context.recentDecisions.length > 0) {
      const decisionsText = context.recentDecisions
        .map(
          (d) =>
            `- **${d.title}** (${d.decisionType}, ${d.status})\n  ${d.description}${d.madeBy ? `\n  Made by: ${d.madeBy}` : ''}`,
        )
        .join('\n');
      sections.push(`## Recent Decisions\n${decisionsText}`);
    }

    // Related tasks
    if (context.relatedTasks.length > 0) {
      const tasksText = context.relatedTasks
        .map((t) => `- ${t.title} [${t.status}] ${t.priority}`)
        .join('\n');
      sections.push(`## Related Tasks\n${tasksText}`);
    }

    // Topics
    if (context.topics.length > 0) {
      const topicsText = context.topics.map((t) => t.name).join(', ');
      sections.push(`## Relevant Topics\n${topicsText}`);
    }

    if (sections.length === 0) {
      return '';
    }

    return `# Organizational Context\n\n${sections.join('\n\n')}`;
  }
}
