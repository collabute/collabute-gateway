import { z } from 'zod';
import type { CodingAgentProvider, RepoBinding } from '@/database/schema';
import { CodingAgentProviderSchema } from '@/integrations/coding-agents/coding-agents.types';
import { normalizeRepoFullName } from './context-packager';

const optionalScopeId = z
  .union([z.string(), z.null()])
  .optional()
  .transform((value) => {
    if (value == null) return value;
    const trimmed = value.trim();
    return trimmed.length ? trimmed : null;
  });

function scopeCount(input: {
  linearTeamId?: string | null;
  jiraProjectId?: string | null;
  folderId?: string | null;
}): number {
  return [input.linearTeamId, input.jiraProjectId, input.folderId].filter(
    (value): value is string => Boolean(value),
  ).length;
}

function refineBindingScopes(
  input: {
    linearTeamId?: string | null;
    jiraProjectId?: string | null;
    folderId?: string | null;
  },
  ctx: z.RefinementCtx,
): void {
  if (scopeCount(input) > 1) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message:
        'A binding may be org-wide or scoped to exactly one of linearTeamId, jiraProjectId, or folderId.',
    });
  }
}

function refineRepoFullName(repoFullName: string, ctx: z.RefinementCtx): string | null {
  const normalized = normalizeRepoFullName(repoFullName);
  if (!normalized) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['repoFullName'],
      message: 'Use owner/name or a github.com URL.',
    });
  }
  return normalized;
}

export const createRepoBindingBodySchema = z
  .object({
    repoFullName: z.string().trim().min(1),
    baseBranch: z.string().trim().min(1),
    preferredProvider: CodingAgentProviderSchema.nullable().optional(),
    linearTeamId: optionalScopeId,
    jiraProjectId: optionalScopeId,
    folderId: optionalScopeId,
  })
  .superRefine((body, ctx) => {
    refineBindingScopes(body, ctx);
    refineRepoFullName(body.repoFullName, ctx);
  })
  .transform((body) => ({
    ...body,
    repoFullName: normalizeRepoFullName(body.repoFullName) ?? body.repoFullName,
    linearTeamId: body.linearTeamId ?? null,
    jiraProjectId: body.jiraProjectId ?? null,
    folderId: body.folderId ?? null,
    preferredProvider: body.preferredProvider ?? null,
  }));

export const updateRepoBindingBodySchema = z
  .object({
    repoFullName: z.string().trim().min(1).optional(),
    baseBranch: z.string().trim().min(1).optional(),
    preferredProvider: CodingAgentProviderSchema.nullable().optional(),
    linearTeamId: optionalScopeId,
    jiraProjectId: optionalScopeId,
    folderId: optionalScopeId,
  })
  .superRefine((body, ctx) => {
    refineBindingScopes(body, ctx);
    if (body.repoFullName) refineRepoFullName(body.repoFullName, ctx);
  })
  .transform((body) => ({
    ...body,
    repoFullName: body.repoFullName
      ? (normalizeRepoFullName(body.repoFullName) ?? body.repoFullName)
      : undefined,
  }));

export type CreateRepoBindingBody = z.infer<typeof createRepoBindingBodySchema>;
export type UpdateRepoBindingBody = z.infer<typeof updateRepoBindingBodySchema>;

export interface RepoBindingDto {
  id: string;
  organizationId: string;
  linearTeamId: string | null;
  jiraProjectId: string | null;
  folderId: string | null;
  repoFullName: string;
  baseBranch: string;
  preferredProvider: CodingAgentProvider | null;
  createdAt: string;
  updatedAt: string;
}

export interface RepoBindingSuggestionDto {
  repoFullName: string | null;
  baseBranch: string | null;
  preferredProvider: CodingAgentProvider | null;
}

export function toRepoBindingDto(row: RepoBinding): RepoBindingDto {
  return {
    id: row.id,
    organizationId: row.organizationId,
    linearTeamId: row.linearTeamId,
    jiraProjectId: row.jiraProjectId,
    folderId: row.folderId,
    repoFullName: row.repoFullName,
    baseBranch: row.baseBranch,
    preferredProvider: row.preferredProvider ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export const EMPTY_REPO_BINDING_SUGGESTION: RepoBindingSuggestionDto = {
  repoFullName: null,
  baseBranch: null,
  preferredProvider: null,
};
