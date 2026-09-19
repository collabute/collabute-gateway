import { relations, sql, type InferSelectModel } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { organization, user } from './auth';
import { createId } from './utils';

export const AGENT_WRITE_PROPOSAL_PROVIDERS = [
  'memory',
  'linear',
  'slack',
  'vercel',
  'integration',
  'github',
  'coding_agent',
] as const;
export type AgentWriteProposalProvider = (typeof AGENT_WRITE_PROPOSAL_PROVIDERS)[number];

export const AGENT_WRITE_PROPOSAL_ACTION = {
  LAUNCH_IMPLEMENTATION: 'launch_implementation',
} as const;
export type AgentWriteProposalAction =
  (typeof AGENT_WRITE_PROPOSAL_ACTION)[keyof typeof AGENT_WRITE_PROPOSAL_ACTION];

export const agentWriteProposals = pgTable(
  'agent_write_proposals',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    provider: text('provider').$type<AgentWriteProposalProvider>().notNull(),
    actionType: text('action_type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull().default({}),
    status: text('status').notNull().default('pending'), // pending | approved | rejected | executed
    reason: text('reason'),
    approvedBy: text('approved_by').references(() => user.id, { onDelete: 'set null' }),
    approvedAt: timestamp('approved_at', { withTimezone: true }),
    rejectedBy: text('rejected_by').references(() => user.id, { onDelete: 'set null' }),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }),
    executedAt: timestamp('executed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (table) => [
    index('agent_write_proposals_org_status_idx').on(table.organizationId, table.status),
    index('agent_write_proposals_user_idx').on(table.userId),
    index('agent_write_proposals_provider_idx').on(table.provider),
    index('agent_write_proposals_created_idx').on(table.createdAt),
    uniqueIndex('agent_write_proposals_pending_implementation_task_uidx')
      .on(table.organizationId, sql`(${table.payload}->>'taskId')`)
      .where(
        sql`${table.status} = 'pending' and ${table.provider} = 'coding_agent' and ${table.actionType} = 'launch_implementation'`,
      ),
  ],
);

export const agentWriteProposalsRelations = relations(agentWriteProposals, ({ one }) => ({
  organization: one(organization, {
    fields: [agentWriteProposals.organizationId],
    references: [organization.id],
  }),
  user: one(user, {
    fields: [agentWriteProposals.userId],
    references: [user.id],
  }),
  approver: one(user, {
    fields: [agentWriteProposals.approvedBy],
    references: [user.id],
    relationName: 'agentProposalApprover',
  }),
  rejecter: one(user, {
    fields: [agentWriteProposals.rejectedBy],
    references: [user.id],
    relationName: 'agentProposalRejecter',
  }),
}));

export type AgentWriteProposal = InferSelectModel<typeof agentWriteProposals>;
