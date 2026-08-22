import { relations, type InferSelectModel } from 'drizzle-orm';
import { index, jsonb, pgTable, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core';
import { organization, user } from './auth';
import { createId } from './utils';

/**
 * Org-scoped GitHub App installation. Replaces feedback_integrations PAT rows
 * (providerType=github) for repo metadata, PR status, and comments.
 * `encryptedToken` holds ciphertext; TokenEncryptionService is applied by callers.
 */
export const githubInstallations = pgTable(
  'github_installations',
  {
    id: text('id')
      .primaryKey()
      .$defaultFn(() => createId()),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    installationId: text('installation_id').notNull(),
    encryptedToken: text('encrypted_token'),
    accountLogin: text('account_login').notNull(),
    /**
     * GitHub repo identifiers the installation may use.
     * Values are GitHub numeric repo IDs and/or `owner/name` full names
     * (existing rows store full names). Readers must accept both.
     */
    allowedRepoIds: jsonb('allowed_repo_ids').$type<string[]>().default([]).notNull(),
    installerUserId: text('installer_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex('github_installations_installation_id_uidx').on(table.installationId),
    index('github_installations_org_idx').on(table.organizationId),
    index('github_installations_account_login_idx').on(table.accountLogin),
  ],
);

export const githubInstallationsRelations = relations(githubInstallations, ({ one }) => ({
  organization: one(organization, {
    fields: [githubInstallations.organizationId],
    references: [organization.id],
  }),
  installer: one(user, {
    fields: [githubInstallations.installerUserId],
    references: [user.id],
  }),
}));

export type GithubInstallation = InferSelectModel<typeof githubInstallations>;
