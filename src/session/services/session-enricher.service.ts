import { Injectable, Logger } from '@nestjs/common';
import { DrizzleService } from '@/database/drizzle.service';
import { users, member, slackIdentities } from '@/database/schema';
import { eq } from 'drizzle-orm';
import type { ISessionEnricher } from '../interfaces/session-validator.interface';
import type { SessionUser, RequestUser } from '../types';

@Injectable()
export class SessionEnricherService implements ISessionEnricher {
  private readonly logger = new Logger(SessionEnricherService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  async enrichUser(sessionUser: SessionUser): Promise<RequestUser | null> {
    try {
      const [userWithRelations] = await this.drizzle.db
        .select({
          user: users,
          slackIdentity: slackIdentities,
        })
        .from(users)
        .leftJoin(slackIdentities, eq(users.id, slackIdentities.userId))
        .where(eq(users.id, sessionUser.id))
        .limit(1);

      if (!userWithRelations?.user) {
        this.logger.warn(`User ${sessionUser.id} not found during enrichment`);
        return null;
      }

      const [membership] = await this.drizzle.db
        .select()
        .from(member)
        .where(eq(member.userId, sessionUser.id))
        .limit(1);

      return {
        ...userWithRelations.user,
        session: {
          id: sessionUser.id,
          userId: sessionUser.id,
          token: '',
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          createdAt: new Date(),
          updatedAt: new Date(),
          ipAddress: null,
          userAgent: null,
          activeOrganizationId: membership?.organizationId ?? null,
        },
        activeOrganizationId: membership?.organizationId ?? null,
        membership: membership ?? null,
        slackIdentity: userWithRelations.slackIdentity ?? null,
      };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(`Failed to enrich user: ${errorMessage}`);
      return null;
    }
  }
}
