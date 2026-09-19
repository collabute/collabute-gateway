import { relations, sql, type InferSelectModel } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { organization } from './auth';
import type { CodingAgentProvider } from './coding-agent-connections';
import { folders } from './folders';
import { createId } from './utils';

/**
 * Maps an org (and optional Linear team / Jira project / folder) to a GitHub repo
 * and preferred coding-agent harness.
 *
 * Each organization has at most one binding for any given scope.
 */
export const repoBindings = pgTable(
  'repo_bindings',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    linearTeamId: text('linear_team_id'),
    jiraProjectId: text('jira_project_id'),
    folderId: text('folder_id').references(() => folders.id, { onDelete: 'set null' }),
    repoFullName: text('repo_full_name').notNull(),
    baseBranch: text('base_branch').notNull().default('main'),
    preferredProvider: text('preferred_provider').$type<CodingAgentProvider>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('repo_bindings_org_idx').on(table.organizationId),
    index('repo_bindings_repo_idx').on(table.repoFullName),
    index('repo_bindings_linear_team_idx').on(table.linearTeamId),
    index('repo_bindings_jira_project_idx').on(table.jiraProjectId),
    index('repo_bindings_folder_idx').on(table.folderId),
    uniqueIndex('repo_bindings_org_default_uidx')
      .on(table.organizationId)
      .where(
        sql`${table.linearTeamId} is null and ${table.jiraProjectId} is null and ${table.folderId} is null`,
      ),
    uniqueIndex('repo_bindings_org_linear_team_uidx')
      .on(table.organizationId, table.linearTeamId)
      .where(sql`${table.linearTeamId} is not null`),
    uniqueIndex('repo_bindings_org_jira_project_uidx')
      .on(table.organizationId, table.jiraProjectId)
      .where(sql`${table.jiraProjectId} is not null`),
    uniqueIndex('repo_bindings_org_folder_uidx')
      .on(table.organizationId, table.folderId)
      .where(sql`${table.folderId} is not null`),
    check(
      'repo_bindings_single_scope_check',
      sql`num_nonnulls(${table.linearTeamId}, ${table.jiraProjectId}, ${table.folderId}) <= 1`,
    ),
  ],
);

export const repoBindingsRelations = relations(repoBindings, ({ one }) => ({
  organization: one(organization, {
    fields: [repoBindings.organizationId],
    references: [organization.id],
  }),
  folder: one(folders, {
    fields: [repoBindings.folderId],
    references: [folders.id],
  }),
}));

export type RepoBinding = InferSelectModel<typeof repoBindings>;
