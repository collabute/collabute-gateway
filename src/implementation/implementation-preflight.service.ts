import { BadRequestException, Inject, Injectable, forwardRef } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { codingAgentConnections, type CodingAgentProvider } from '@/database/schema';
import { GithubAppService } from '@/integrations/github/github-app.service';
import { CodingAgentsService } from '@/integrations/coding-agents/coding-agents.service';
import { normalizeRepoFullName } from './context-packager';
import type {
  ImplementationPreflightDto,
  PreflightImplementationBody,
} from './implementation.types';

@Injectable()
export class ImplementationPreflightService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly codingAgents: CodingAgentsService,
    @Inject(forwardRef(() => GithubAppService))
    private readonly githubApp: GithubAppService,
  ) {}

  async preflight(
    organizationId: string,
    body: PreflightImplementationBody,
  ): Promise<ImplementationPreflightDto> {
    const repoFullName = normalizeRepoFullName(body.repo);
    if (!repoFullName) {
      throw new BadRequestException(
        `Invalid repo "${body.repo}". Use owner/name or a github.com URL.`,
      );
    }

    const branch = body.branch.trim();
    const errors: string[] = [];
    const provider = await this.resolveProvider(organizationId, body.provider);
    const connection = provider
      ? await this.codingAgents.getConnection(organizationId, provider)
      : null;
    if (!provider) {
      errors.push(
        'No coding-agent connection found. Connect Cursor or Tembo, or pass provider.',
      );
    } else if (!connection) {
      errors.push(`No ${provider} connection for this organization`);
    }

    const github = await this.githubApp.getStatus(organizationId);
    if (!github.connected) {
      errors.push('GitHub App is not connected');
    } else {
      try {
        const repos = await this.githubApp.listRepos(organizationId);
        const repoAllowed = repos.some(
          (repo) => repo.fullName.toLowerCase() === repoFullName.toLowerCase(),
        );
        if (!repoAllowed) {
          errors.push(`Repository ${repoFullName} is not available to the GitHub App`);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'GitHub repository check failed';
        errors.push(reason);
      }

      try {
        const branches = await this.githubApp.listBranches(organizationId, repoFullName);
        if (!branches.some((item) => item.name === branch)) {
          errors.push(`Branch ${branch} was not found on ${repoFullName}`);
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'GitHub branch check failed';
        errors.push(reason);
      }
    }

    if (provider === 'cursor' && connection) {
      const validation = await this.codingAgents.validateStoredKey(organizationId, 'cursor');
      if (!validation.valid) {
        errors.push('Cursor API key is invalid');
      }
    }

    return {
      ok: errors.length === 0,
      provider,
      repoFullName,
      branch,
      errors,
    };
  }

  private async resolveProvider(
    organizationId: string,
    requested?: CodingAgentProvider,
  ): Promise<CodingAgentProvider | null> {
    if (requested) return requested;

    const connections = await this.drizzle.db
      .select({
        provider: codingAgentConnections.provider,
        isDefault: codingAgentConnections.isDefault,
      })
      .from(codingAgentConnections)
      .where(eq(codingAgentConnections.organizationId, organizationId));

    const fallback = connections.find((connection) => connection.isDefault) ?? connections[0];
    return fallback?.provider ?? null;
  }
}
