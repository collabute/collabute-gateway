import { BadRequestException, Inject, Injectable, forwardRef } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { codingAgentConnections, type CodingAgentProvider } from '@/database/schema';
import { GithubAppService } from '@/integrations/github/github-app.service';
import { CodingAgentsService } from '@/integrations/coding-agents/coding-agents.service';
import {
  CODING_AGENT_LABELS,
  CODING_AGENT_NAMES,
} from '@/integrations/coding-agents/coding-agents.types';
import { normalizeRepoFullName } from './context-packager';
import { pickDefaultCodingAgent } from './default-coding-agent';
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
    allowedProviders?: readonly CodingAgentProvider[],
  ): Promise<ImplementationPreflightDto> {
    const repoFullName = normalizeRepoFullName(body.repo);
    if (!repoFullName) {
      throw new BadRequestException(
        `Invalid repo "${body.repo}". Use owner/name or a github.com URL.`,
      );
    }

    const branch = body.branch.trim();
    const errors: string[] = [];
    const provider = await this.resolveProvider(organizationId, body.provider, allowedProviders);
    const connection = provider
      ? await this.codingAgents.getConnection(organizationId, provider)
      : null;
    if (!provider) {
      errors.push(
        `No coding-agent connection found. Connect ${CODING_AGENT_NAMES}, or pass provider.`,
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

    if (provider && connection) {
      const validation = await this.codingAgents.validateStoredKey(organizationId, provider);
      if (!validation.valid) {
        // A vendor outage or rate limit is not a bad key; don't send the user to replace it.
        errors.push(
          validation.rejected
            ? `${CODING_AGENT_LABELS[provider]} API key is invalid`
            : `Could not verify the ${CODING_AGENT_LABELS[provider]} API key. Try again shortly.`,
        );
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
    allowed?: readonly CodingAgentProvider[],
  ): Promise<CodingAgentProvider | null> {
    if (requested) return requested;

    const connections = await this.drizzle.db
      .select({
        provider: codingAgentConnections.provider,
        isDefault: codingAgentConnections.isDefault,
        validatedAt: codingAgentConnections.validatedAt,
        lastError: codingAgentConnections.lastError,
      })
      .from(codingAgentConnections)
      .where(eq(codingAgentConnections.organizationId, organizationId));

    return pickDefaultCodingAgent(
      allowed
        ? connections.filter((connection) =>
            allowed.some((candidate) => candidate === connection.provider),
          )
        : connections,
    );
  }
}
