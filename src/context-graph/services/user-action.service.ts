import { Injectable, Logger } from '@nestjs/common';
import { GraphDbService } from '../graph-db.service';
import { ContextPublisherService } from './context-publisher.service';
import { createId } from '@/database/schema/utils';

export interface TrackActionParams {
  userId: string;
  organizationId: string;
  actionType: string;
  metadata?: Record<string, unknown>;
  targetType?: string;
  targetId?: string;
}

@Injectable()
export class UserActionService {
  private readonly logger = new Logger(UserActionService.name);

  constructor(
    private readonly graphDb: GraphDbService,
    private readonly publisher: ContextPublisherService,
  ) {}

  async trackAction(params: TrackActionParams): Promise<void> {
    const { userId, organizationId, actionType, metadata = {}, targetType, targetId } = params;

    const actionId = createId();
    const timestamp = new Date().toISOString();

    // Publish event for async processing
    await this.publisher.publishUserAction({
      id: actionId,
      userId,
      organizationId,
      actionType,
      metadata,
      targetType,
      targetId,
    });

    // If the context graph is available, also write directly for immediate consistency.
    if (this.graphDb.isAvailable()) {
      try {
        await this.graphDb.runWriteQuery(
          `
          MATCH (u:User {id: $userId})
          CREATE (a:Action {
            id: $actionId,
            actionType: $actionType,
            timestamp: datetime($timestamp),
            userId: $userId,
            organizationId: $organizationId
          })
          WITH u, a
          FOREACH (_ IN CASE WHEN $metadata IS NOT NULL THEN [1] ELSE [] END | SET a.metadata = $metadata)
          FOREACH (_ IN CASE WHEN $targetType IS NOT NULL THEN [1] ELSE [] END | SET a.targetType = $targetType)
          FOREACH (_ IN CASE WHEN $targetId IS NOT NULL THEN [1] ELSE [] END | SET a.targetId = $targetId)
          CREATE (u)-[:PERFORMED]->(a)

          WITH a
          OPTIONAL MATCH (target)
          WHERE $targetId IS NOT NULL
            AND $targetType IS NOT NULL
            AND (
              (labels(target)[0] = $targetType AND target.id = $targetId)
            )
          FOREACH (_ IN CASE WHEN target IS NOT NULL THEN [1] ELSE [] END |
            CREATE (a)-[:ON]->(target)
          )

          RETURN a
          `,
          {
            userId,
            actionId,
            actionType,
            metadata: Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : null,
            timestamp,
            organizationId,
            targetType: targetType ?? null,
            targetId: targetId ?? null,
          },
        );
        this.logger.debug(`Tracked action: ${actionType} for user ${userId}`);
      } catch (error) {
        this.logger.error('Failed to track action in context graph', error);
      }
    }
  }

  async ensureUserNode(
    userId: string,
    email: string,
    name: string | null,
    organizationId?: string,
  ): Promise<void> {
    if (!this.graphDb.isAvailable()) {
      return;
    }

    try {
      await this.graphDb.runWriteQuery(
        `
        MERGE (u:User {id: $userId})
        ON CREATE SET
          u.email = $email,
          u.name = $name,
          u.createdAt = datetime(),
          u.lastActiveAt = datetime()
        ON MATCH SET
          u.lastActiveAt = datetime(),
          u.name = COALESCE($name, u.name)

        WITH u
        OPTIONAL MATCH (o:Organization {id: $organizationId})
        WHERE $organizationId IS NOT NULL
        FOREACH (_ IN CASE WHEN o IS NOT NULL THEN [1] ELSE [] END |
          MERGE (u)-[:MEMBER_OF]->(o)
        )

        RETURN u
        `,
        {
          userId,
          email,
          name,
          organizationId: organizationId ?? null,
        },
      );
    } catch (error) {
      this.logger.error('Failed to ensure user node', error);
    }
  }

  async ensureOrganizationNode(organizationId: string, name: string, slug?: string): Promise<void> {
    if (!this.graphDb.isAvailable()) {
      return;
    }

    try {
      await this.graphDb.runWriteQuery(
        `
        MERGE (o:Organization {id: $organizationId})
        ON CREATE SET
          o.name = $name,
          o.slug = $slug,
          o.createdAt = datetime()
        ON MATCH SET
          o.name = $name,
          o.slug = COALESCE($slug, o.slug)
        RETURN o
        `,
        {
          organizationId,
          name,
          slug: slug ?? null,
        },
      );
    } catch (error) {
      this.logger.error('Failed to ensure organization node', error);
    }
  }
}
