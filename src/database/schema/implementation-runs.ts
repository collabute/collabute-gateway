import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { agentWriteProposals } from './agent-write-proposals';
import { organization } from './auth';
import type { CodingAgentProvider } from './coding-agent-connections';
import { createId } from './utils';

export const IMPLEMENTATION_RUN_STATUSES = [
  'queued',
  'running',
  'awaiting_pr',
  'pr_ready',
  'in_review',
  'changes_requested',
  'delivered',
  'failed',
  'cancelled',
] as const;
export type ImplementationRunStatus = (typeof IMPLEMENTATION_RUN_STATUSES)[number];

/**
 * One Cursor / Tembo dispatch for an external task, created from an approved
 * launch_implementation proposal.
 */
export const implementationRuns = pgTable(
  'implementation_runs',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    taskId: text('task_id').notNull(),
    proposalId: text('proposal_id')
      .notNull()
      .references(() => agentWriteProposals.id, { onDelete: 'cascade' }),
    provider: text('provider').$type<CodingAgentProvider>().notNull(),
    externalRunId: text('external_run_id'),
    agentUrl: text('agent_url'),
    repoFullName: text('repo_full_name').notNull(),
    promptSnapshot: text('prompt_snapshot').notNull(),
    status: text('status').$type<ImplementationRunStatus>().notNull().default('queued'),
    branch: text('branch'),
    prUrl: text('pr_url'),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index('implementation_runs_org_status_idx').on(table.organizationId, table.status),
    index('implementation_runs_task_idx').on(table.taskId),
    uniqueIndex('implementation_runs_proposal_id_uidx').on(table.proposalId),
    index('implementation_runs_external_run_idx').on(table.externalRunId),
    index('implementation_runs_provider_idx').on(table.provider),
  ],
);

export const implementationRunsRelations = relations(implementationRuns, ({ one }) => ({
  organization: one(organization, {
    fields: [implementationRuns.organizationId],
    references: [organization.id],
  }),
  proposal: one(agentWriteProposals, {
    fields: [implementationRuns.proposalId],
    references: [agentWriteProposals.id],
  }),
}));

export type ImplementationRun = InferSelectModel<typeof implementationRuns>;
