import { relations } from 'drizzle-orm';
import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
} from 'drizzle-orm/pg-core';
import { linearSyncStatusEnum } from './enums';
import { organizations, users } from './auth';
import { tasks } from './tasks';
import { createId } from './utils';

// Linear workspace connection per organization
export const linearWorkspaces = pgTable(
  'linear_workspaces',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    // Linear organization info
    linearOrganizationId: text('linear_organization_id').notNull(),
    linearOrganizationName: text('linear_organization_name').notNull(),

    // OAuth tokens (should be encrypted at rest in production)
    accessToken: text('access_token').notNull(),
    refreshToken: text('refresh_token'),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),

    // Default team for issue creation
    defaultTeamId: text('default_team_id'),
    defaultTeamName: text('default_team_name'),

    // Who installed the integration
    installerUserId: text('installer_user_id'),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    // One workspace per organization
    organizationId: text('organization_id').notNull().unique(),
  },
  (table) => ({
    orgIdIdx: index('linear_workspaces_org_id_idx').on(table.organizationId),
    linearOrgIdIdx: index('linear_workspaces_linear_org_id_idx').on(table.linearOrganizationId),
  }),
);

export const linearWorkspacesRelations = relations(
  linearWorkspaces,
  ({ one, many }) => ({
    organization: one(organizations, {
      fields: [linearWorkspaces.organizationId],
      references: [organizations.id],
    }),
    installer: one(users, {
      fields: [linearWorkspaces.installerUserId],
      references: [users.id],
    }),
    identities: many(linearIdentities),
    teams: many(linearTeams),
    issues: many(taskLinearIssues),
  }),
);

// Map platform users to Linear users
export const linearIdentities = pgTable(
  'linear_identities',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    // Linear user info
    linearUserId: text('linear_user_id').notNull(),
    linearEmail: text('linear_email'),
    linearDisplayName: text('linear_display_name'),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    // Foreign keys
    userId: text('user_id').notNull(),
    workspaceId: text('workspace_id').notNull(),
  },
  (table) => ({
    userIdIdx: index('linear_identities_user_id_idx').on(table.userId),
    linearUserIdIdx: index('linear_identities_linear_user_id_idx').on(table.linearUserId),
    userWorkspaceUnique: unique('linear_identities_user_workspace_unique').on(
      table.userId,
      table.workspaceId,
    ),
  }),
);

export const linearIdentitiesRelations = relations(
  linearIdentities,
  ({ one }) => ({
    user: one(users, {
      fields: [linearIdentities.userId],
      references: [users.id],
    }),
    workspace: one(linearWorkspaces, {
      fields: [linearIdentities.workspaceId],
      references: [linearWorkspaces.id],
    }),
  }),
);

// Cache of Linear teams for the workspace
export const linearTeams = pgTable(
  'linear_teams',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    // Linear team info
    linearTeamId: text('linear_team_id').notNull(),
    linearTeamName: text('linear_team_name').notNull(),
    linearTeamKey: text('linear_team_key').notNull(), // e.g., "ENG"

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    // Foreign key
    workspaceId: text('workspace_id').notNull(),
  },
  (table) => ({
    workspaceIdIdx: index('linear_teams_workspace_id_idx').on(table.workspaceId),
    teamWorkspaceUnique: unique('linear_teams_team_workspace_unique').on(
      table.linearTeamId,
      table.workspaceId,
    ),
  }),
);

export const linearTeamsRelations = relations(linearTeams, ({ one }) => ({
  workspace: one(linearWorkspaces, {
    fields: [linearTeams.workspaceId],
    references: [linearWorkspaces.id],
  }),
}));

// Track task → Linear issue sync status
export const taskLinearIssues = pgTable(
  'task_linear_issues',
  {
    id: text('id').primaryKey().$defaultFn(createId),

    // Linear issue info
    linearIssueId: text('linear_issue_id'),
    linearIssueKey: text('linear_issue_key'), // e.g., "ENG-123"
    linearIssueUrl: text('linear_issue_url'),

    // Sync status tracking
    syncStatus: linearSyncStatusEnum('sync_status')
      .notNull()
      .default('PENDING'),
    syncAttempts: integer('sync_attempts').notNull().default(0),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    syncError: text('sync_error'),

    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),

    // Foreign keys - one issue per task
    taskId: text('task_id').notNull().unique(),
    workspaceId: text('workspace_id').notNull(),
  },
  (table) => ({
    taskIdIdx: index('task_linear_issues_task_id_idx').on(table.taskId),
    syncStatusIdx: index('task_linear_issues_sync_status_idx').on(table.syncStatus),
    workspaceIdIdx: index('task_linear_issues_workspace_id_idx').on(table.workspaceId),
  }),
);

export const taskLinearIssuesRelations = relations(
  taskLinearIssues,
  ({ one }) => ({
    task: one(tasks, {
      fields: [taskLinearIssues.taskId],
      references: [tasks.id],
    }),
    workspace: one(linearWorkspaces, {
      fields: [taskLinearIssues.workspaceId],
      references: [linearWorkspaces.id],
    }),
  }),
);
