import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { isUniqueViolation } from '@/database/pg-error.util';
import { folders, repoBindings, type RepoBinding } from '@/database/schema';
import {
  bindingHintsForTask,
  normalizeRepoFullName,
  resolveImplementationBaseBranch,
  resolvePreferredProvider,
  selectRepoBinding,
} from './context-packager';
import { ContextPackagerService } from './context-packager.service';
import {
  EMPTY_REPO_BINDING_SUGGESTION,
  toRepoBindingDto,
  type CreateRepoBindingBody,
  type RepoBindingDto,
  type RepoBindingSuggestionDto,
  type UpdateRepoBindingBody,
} from './repo-bindings.types';

@Injectable()
export class RepoBindingsService {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly packager: ContextPackagerService,
  ) {}

  async list(organizationId: string): Promise<{ items: RepoBindingDto[] }> {
    const rows = await this.drizzle.db
      .select()
      .from(repoBindings)
      .where(eq(repoBindings.organizationId, organizationId))
      .orderBy(desc(repoBindings.createdAt));

    return { items: rows.map(toRepoBindingDto) };
  }

  async getById(organizationId: string, id: string): Promise<RepoBindingDto> {
    return toRepoBindingDto(await this.loadBinding(organizationId, id));
  }

  async create(organizationId: string, body: CreateRepoBindingBody): Promise<RepoBindingDto> {
    this.assertSingleScope(body);
    await this.assertFolderInOrg(organizationId, body.folderId);

    try {
      const [row] = await this.drizzle.db
        .insert(repoBindings)
        .values({
          organizationId,
          repoFullName: body.repoFullName,
          baseBranch: body.baseBranch,
          preferredProvider: body.preferredProvider,
          linearTeamId: body.linearTeamId,
          jiraProjectId: body.jiraProjectId,
          folderId: body.folderId,
        })
        .returning();

      if (!row) {
        throw new BadRequestException('Failed to create repo binding');
      }
      return toRepoBindingDto(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new BadRequestException('A repository default already exists for this scope');
      }
      throw error;
    }
  }

  async update(
    organizationId: string,
    id: string,
    body: UpdateRepoBindingBody,
  ): Promise<RepoBindingDto> {
    const existing = await this.loadBinding(organizationId, id);
    const next = {
      linearTeamId: body.linearTeamId !== undefined ? body.linearTeamId : existing.linearTeamId,
      jiraProjectId: body.jiraProjectId !== undefined ? body.jiraProjectId : existing.jiraProjectId,
      folderId: body.folderId !== undefined ? body.folderId : existing.folderId,
    };
    this.assertSingleScope(next);
    await this.assertFolderInOrg(organizationId, next.folderId);

    try {
      const [row] = await this.drizzle.db
        .update(repoBindings)
        .set({
          ...(body.repoFullName ? { repoFullName: body.repoFullName } : {}),
          ...(body.baseBranch ? { baseBranch: body.baseBranch } : {}),
          ...(body.preferredProvider !== undefined
            ? { preferredProvider: body.preferredProvider }
            : {}),
          ...(body.linearTeamId !== undefined ? { linearTeamId: body.linearTeamId } : {}),
          ...(body.jiraProjectId !== undefined ? { jiraProjectId: body.jiraProjectId } : {}),
          ...(body.folderId !== undefined ? { folderId: body.folderId } : {}),
        })
        .where(
          and(eq(repoBindings.id, existing.id), eq(repoBindings.organizationId, organizationId)),
        )
        .returning();

      if (!row) {
        throw new NotFoundException(`Repo binding ${id} was not found`);
      }
      return toRepoBindingDto(row);
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new BadRequestException('A repository default already exists for this scope');
      }
      throw error;
    }
  }

  async remove(organizationId: string, id: string): Promise<{ success: true }> {
    const existing = await this.loadBinding(organizationId, id);
    await this.drizzle.db
      .delete(repoBindings)
      .where(and(eq(repoBindings.id, existing.id), eq(repoBindings.organizationId, organizationId)));
    return { success: true };
  }

  async resolveForTask(
    organizationId: string,
    taskId: string,
    requestedRepo?: string,
  ): Promise<RepoBindingSuggestionDto> {
    const normalizedRepo = requestedRepo ? normalizeRepoFullName(requestedRepo) : null;
    if (requestedRepo && !normalizedRepo) {
      throw new BadRequestException(
        `Invalid repo "${requestedRepo}". Use owner/name or a github.com URL.`,
      );
    }

    const task = await this.packager.loadTask(organizationId, taskId);
    const bindings = await this.drizzle.db
      .select()
      .from(repoBindings)
      .where(eq(repoBindings.organizationId, organizationId));

    const taskBinding = selectRepoBinding(bindings, bindingHintsForTask(task));
    const binding =
      normalizedRepo && taskBinding?.repoFullName !== normalizedRepo ? null : taskBinding;
    const repoFullName = normalizedRepo ?? binding?.repoFullName ?? null;
    if (!repoFullName) {
      return EMPTY_REPO_BINDING_SUGGESTION;
    }

    return {
      repoFullName,
      baseBranch: resolveImplementationBaseBranch({
        requestedRepo: normalizedRepo,
        selectedBinding: binding,
        bindings,
      }),
      preferredProvider: resolvePreferredProvider({ binding }),
    };
  }

  private async loadBinding(organizationId: string, id: string): Promise<RepoBinding> {
    const [row] = await this.drizzle.db
      .select()
      .from(repoBindings)
      .where(and(eq(repoBindings.id, id), eq(repoBindings.organizationId, organizationId)))
      .limit(1);

    if (!row) {
      throw new NotFoundException(`Repo binding ${id} was not found`);
    }
    return row;
  }

  private assertSingleScope(input: {
    linearTeamId?: string | null;
    jiraProjectId?: string | null;
    folderId?: string | null;
  }): void {
    const scopes = [input.linearTeamId, input.jiraProjectId, input.folderId].filter(
      (value): value is string => Boolean(value),
    );
    if (scopes.length > 1) {
      throw new BadRequestException(
        'A binding may be org-wide or scoped to exactly one of linearTeamId, jiraProjectId, or folderId.',
      );
    }
  }

  private async assertFolderInOrg(
    organizationId: string,
    folderId: string | null | undefined,
  ): Promise<void> {
    if (!folderId) return;

    const [folder] = await this.drizzle.db
      .select({ id: folders.id })
      .from(folders)
      .where(and(eq(folders.id, folderId), eq(folders.organizationId, organizationId)))
      .limit(1);

    if (!folder) {
      throw new BadRequestException('folderId is not a folder in this organization');
    }
  }
}
