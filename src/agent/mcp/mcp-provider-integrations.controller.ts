import { BadRequestException, Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { DrizzleService } from '@/database/drizzle.service';
import { feedbackIntegrations } from '@/database/schema';

const githubConnectSchema = z.object({
  accessToken: z.string().trim().min(1),
  host: z.string().trim().url().optional(),
  displayName: z.string().trim().min(1).optional(),
  allowedRepositories: z.array(z.string().trim().min(1)).optional(),
  allowedOwners: z.array(z.string().trim().min(1)).optional(),
  allowedProjects: z.array(z.string().trim().min(1)).optional(),
});

type CurrentUserLike = {
  id?: string;
  userId?: string;
  activeOrganizationId?: string | null;
  organizationId?: string | null;
};

type GithubStatus = {
  connected: boolean;
  provider: 'github';
  displayName: string | null;
  host: string | null;
  organizationId: string | null;
  projectId: string | null;
  scopes: string[];
  status: 'active' | 'error' | 'disconnected';
  lastValidatedAt: string | null;
  lastValidationError: string | null;
  connectedBy: string | null;
  expiresAt: string | null;
  allowedResources: {
    repositories?: string[];
    owners?: string[];
    projects?: string[];
  };
};

@Controller('api/mcp/provider-integrations')
export class McpProviderIntegrationsController {
  constructor(private readonly drizzle: DrizzleService) {}

  @Get(':provider/status')
  async getStatus(
    @CurrentUser() user: CurrentUserLike,
    @Param('provider') provider: string,
  ): Promise<GithubStatus> {
    this.assertGithub(provider);
    const { organizationId } = this.resolveUser(user);
    const integration = await this.findGithubIntegration(organizationId);
    return this.toGithubStatus(integration);
  }

  @Post(':provider/connect')
  async connect(
    @CurrentUser() user: CurrentUserLike,
    @Param('provider') provider: string,
    @Body() body: unknown,
  ): Promise<GithubStatus> {
    this.assertGithub(provider);
    const { userId, organizationId } = this.resolveUser(user);
    const input = githubConnectSchema.parse(body);

    await this.drizzle.db
      .delete(feedbackIntegrations)
      .where(
        and(
          eq(feedbackIntegrations.organizationId, organizationId),
          eq(feedbackIntegrations.providerType, 'github'),
        ),
      );

    const [integration] = await this.drizzle.db
      .insert(feedbackIntegrations)
      .values({
        providerType: 'github',
        accessToken: input.accessToken,
        syncStatus: 'active',
        displayName: input.displayName ?? 'GitHub',
        organizationId,
        userId,
        config: {
          host: input.host ?? 'https://api.github.com',
          repositories: input.allowedRepositories ?? [],
          owners: input.allowedOwners ?? [],
          projects: input.allowedProjects ?? [],
        },
      })
      .returning();

    return this.toGithubStatus(integration);
  }

  @Delete(':provider')
  async disconnect(
    @CurrentUser() user: CurrentUserLike,
    @Param('provider') provider: string,
  ): Promise<{ success: boolean }> {
    this.assertGithub(provider);
    const { organizationId } = this.resolveUser(user);
    await this.drizzle.db
      .delete(feedbackIntegrations)
      .where(
        and(
          eq(feedbackIntegrations.organizationId, organizationId),
          eq(feedbackIntegrations.providerType, 'github'),
        ),
      );
    return { success: true };
  }

  private assertGithub(provider: string): asserts provider is 'github' {
    if (provider !== 'github') {
      throw new BadRequestException(`Unsupported MCP provider: ${provider}`);
    }
  }

  private resolveUser(user: CurrentUserLike): { userId: string; organizationId: string } {
    const userId = user.userId ?? user.id;
    const organizationId = user.organizationId ?? user.activeOrganizationId;
    if (!userId || !organizationId) {
      throw new BadRequestException('Missing authenticated user organization context');
    }
    return { userId, organizationId };
  }

  private async findGithubIntegration(
    organizationId: string,
  ): Promise<typeof feedbackIntegrations.$inferSelect | null> {
    const [integration] = await this.drizzle.db
      .select()
      .from(feedbackIntegrations)
      .where(
        and(
          eq(feedbackIntegrations.organizationId, organizationId),
          eq(feedbackIntegrations.providerType, 'github'),
        ),
      )
      .orderBy(desc(feedbackIntegrations.updatedAt))
      .limit(1);
    return integration ?? null;
  }

  private toGithubStatus(
    integration: typeof feedbackIntegrations.$inferSelect | null,
  ): GithubStatus {
    if (!integration) {
      return {
        connected: false,
        provider: 'github',
        displayName: null,
        host: null,
        organizationId: null,
        projectId: null,
        scopes: [],
        status: 'disconnected',
        lastValidatedAt: null,
        lastValidationError: null,
        connectedBy: null,
        expiresAt: null,
        allowedResources: {},
      };
    }

    const config = (integration.config ?? {}) as Record<string, unknown>;
    const repositories = Array.isArray(config.repositories)
      ? config.repositories.filter((value): value is string => typeof value === 'string')
      : [];
    const owners = Array.isArray(config.owners)
      ? config.owners.filter((value): value is string => typeof value === 'string')
      : [];
    const projects = Array.isArray(config.projects)
      ? config.projects.filter((value): value is string => typeof value === 'string')
      : [];

    return {
      connected: integration.syncStatus === 'active',
      provider: 'github',
      displayName: integration.displayName,
      host: typeof config.host === 'string' ? config.host : 'https://api.github.com',
      organizationId: integration.organizationId,
      projectId: null,
      scopes: ['repo'],
      status: integration.syncStatus === 'error' ? 'error' : 'active',
      lastValidatedAt: integration.updatedAt?.toISOString() ?? null,
      lastValidationError: integration.syncError,
      connectedBy: integration.userId,
      expiresAt: integration.tokenExpiresAt?.toISOString() ?? null,
      allowedResources: {
        repositories,
        owners,
        projects,
      },
    };
  }
}
