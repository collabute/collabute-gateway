import { Injectable, Logger } from '@nestjs/common';
import { WorkOS } from '@workos-inc/node';
import { and, eq, ne, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';
import { account, member, organization, user } from '@/database/schema';
import { BillingService } from '@/commerce/billing/billing.service';
import { TeamService } from '@/identity/team/team.service';

type Tx = Parameters<Parameters<DrizzleService['db']['transaction']>[0]>[0];

/**
 * Rows that point at a user without a foreign key, so deleting the user row
 * does not reach them. Everything else follows the schema's own ON DELETE
 * rules (cascade or set null).
 */
const USER_ROWS_TO_DELETE: ReadonlyArray<readonly [table: string, column: string]> = [
  ['meeting_shares', 'created_by'],
  ['external_task_comments', 'user_id'],
  ['google_identities', 'user_id'],
  ['linear_identities', 'user_id'],
  ['slack_identities', 'user_id'],
  ['teams_identities', 'user_id'],
  ['provider_user_mappings', 'user_id'],
  ['google_oauth_tokens', 'user_id'],
  ['gmail_oauth_tokens', 'user_id'],
  ['microsoft_oauth_tokens', 'user_id'],
  ['notion_connections', 'user_id'],
  ['calendar_provider_sync_state', 'user_id'],
  ['feedback_integrations', 'user_id'],
  ['browser_companion_pairings', 'user_id'],
  ['meeting_capture_client_sessions', 'user_id'],
  ['meeting_conversations', 'user_id'],
  ['task_conversations', 'user_id'],
  ['task_list_conversations', 'user_id'],
  ['home_chat_messages', 'user_id'],
  ['home_chat_sessions', 'user_id'],
  ['chat_artifacts', 'user_id'],
  ['folders', 'user_id'],
  ['hub_documents', 'owner_id'],
  ['company_brain_sources', 'created_by'],
  ['slack_suggestions', 'user_id'],
  ['teams_suggestions', 'user_id'],
  ['suggestion_feedback', 'user_id'],
  ['context_suggestion_outcomes', 'user_id'],
];

/** Team records that outlive the user; only the reference to them is cleared. */
const USER_REFERENCES_TO_CLEAR: ReadonlyArray<readonly [table: string, column: string]> = [
  ['tasks', 'assignee_id'],
  ['tasks', 'created_by_id'],
  ['affiliates', 'user_id'],
];

/**
 * Permanently deletes a user (App Store guideline 5.1.1(v)).
 *
 * Organizations the user is the only member of are deleted with everything in
 * them. In shared organizations the user's meetings stay with the team and a
 * teammate becomes owner if the user was the only one. Stripe subscriptions
 * end immediately, and the WorkOS user and deleted organizations are removed
 * so the account cannot sign back in.
 */
@Injectable()
export class AccountDeletionService {
  private readonly logger = new Logger(AccountDeletionService.name);
  private readonly workos: WorkOS;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly configService: ConfigService,
    private readonly billingService: BillingService,
    private readonly teamService: TeamService,
  ) {
    this.workos = new WorkOS(this.configService.get('WORKOS_API_KEY'));
  }

  async deleteAccount(userId: string): Promise<void> {
    const db = this.drizzle.db;
    const memberships = await db
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, userId));

    const organizationsToDelete: string[] = [];
    for (const { organizationId } of memberships) {
      const [teammate] = await db
        .select({ id: member.id })
        .from(member)
        .where(and(eq(member.organizationId, organizationId), ne(member.userId, userId)))
        .limit(1);
      if (teammate) {
        await this.teamService.transferOwnershipFromDeletedOwner(organizationId, userId);
      } else {
        organizationsToDelete.push(organizationId);
      }
    }

    const linkedWorkosIds = await db
      .select({ id: account.accountId })
      .from(account)
      .where(and(eq(account.userId, userId), eq(account.providerId, 'workos')));
    const workosUserIds = new Set(linkedWorkosIds.map((row) => row.id).filter(Boolean));
    if (userId.startsWith('user_')) workosUserIds.add(userId);

    await this.billingService.cancelSubscriptionsForAccountDeletion(userId, organizationsToDelete);

    await db.transaction(async (tx) => {
      for (const organizationId of organizationsToDelete) {
        await this.deleteOrganizationData(tx, organizationId);
      }
      for (const [table, column] of USER_REFERENCES_TO_CLEAR) {
        await tx.execute(
          sql`update ${sql.identifier(table)} set ${sql.identifier(column)} = null where ${sql.identifier(column)} = ${userId}`,
        );
      }
      for (const [table, column] of USER_ROWS_TO_DELETE) {
        await tx.execute(
          sql`delete from ${sql.identifier(table)} where ${sql.identifier(column)} = ${userId}`,
        );
      }
      await tx.delete(user).where(eq(user.id, userId));
    });

    for (const organizationId of organizationsToDelete) {
      await this.deleteFromWorkos(`organization ${organizationId}`, () =>
        this.workos.organizations.deleteOrganization(organizationId),
      );
    }
    for (const workosUserId of workosUserIds) {
      await this.deleteFromWorkos(`user ${workosUserId}`, () =>
        this.workos.userManagement.deleteUser(workosUserId),
      );
    }
    this.logger.log(
      `Deleted account ${userId} and ${organizationsToDelete.length} organization(s) it was alone in`,
    );
  }

  /**
   * Deletes every row scoped to the organization. The tables come from the
   * catalog so new tables are covered without changes here: tables whose
   * organization foreign key is SET NULL keep their rows, the rest are deleted
   * children first, and meeting-scoped tables without an organization column
   * or a cascading meeting key are cleared through the organization's meetings.
   */
  private async deleteOrganizationData(tx: Tx, organizationId: string): Promise<void> {
    const meetingTables = await tx.execute<{ table: string }>(sql`
      select cl.relname as "table"
      from pg_class cl
      join pg_namespace n on n.oid = cl.relnamespace
      join pg_attribute a on a.attrelid = cl.oid and a.attname = 'meeting_id' and not a.attisdropped
      where n.nspname = 'public' and cl.relkind in ('r', 'p') and not cl.relispartition
        and cl.relname <> 'meetings'
        and not exists (
          select 1 from pg_attribute o
          where o.attrelid = cl.oid and o.attname = 'organization_id' and not o.attisdropped
        )
        and not exists (
          select 1 from pg_constraint k
          where k.contype = 'f' and k.conrelid = cl.oid
            and k.confrelid = 'public.meetings'::regclass and k.confdeltype in ('c', 'n')
        )
    `);
    for (const { table } of meetingTables.rows) {
      await tx.execute(sql`
        delete from ${sql.identifier(table)}
        where meeting_id in (select id from meetings where organization_id = ${organizationId})
      `);
    }

    const scoped = await tx.execute<{ table: string }>(sql`
      select cl.relname as "table"
      from pg_class cl
      join pg_namespace n on n.oid = cl.relnamespace
      join pg_attribute a on a.attrelid = cl.oid and a.attname = 'organization_id' and not a.attisdropped
      where n.nspname = 'public' and cl.relkind in ('r', 'p') and not cl.relispartition
        and not exists (
          select 1 from pg_constraint k
          join pg_attribute ka on ka.attrelid = k.conrelid and ka.attnum = any(k.conkey)
          where k.contype = 'f' and k.conrelid = cl.oid and ka.attname = 'organization_id'
            and k.confrelid = 'public.organization'::regclass and k.confdeltype = 'n'
        )
    `);
    const edges = await tx.execute<{ child: string; parent: string }>(sql`
      select child.relname as child, parent.relname as parent
      from pg_constraint k
      join pg_class child on child.oid = k.conrelid
      join pg_class parent on parent.oid = k.confrelid
      join pg_namespace n on n.oid = child.relnamespace
      where k.contype = 'f' and n.nspname = 'public' and k.conrelid <> k.confrelid
    `);

    const tables = new Set(scoped.rows.map((row) => row.table));
    const children = new Map<string, string[]>();
    for (const { child, parent } of edges.rows) {
      if (!tables.has(child) || !tables.has(parent)) continue;
      children.set(parent, [...(children.get(parent) ?? []), child]);
    }
    const ordered: string[] = [];
    const visited = new Set<string>();
    const visit = (table: string) => {
      if (visited.has(table)) return;
      visited.add(table);
      for (const child of children.get(table) ?? []) visit(child);
      ordered.push(table);
    };
    [...tables].sort().forEach(visit);

    for (const table of ordered) {
      await tx.execute(
        sql`delete from ${sql.identifier(table)} where organization_id = ${organizationId}`,
      );
    }
    await tx.delete(organization).where(eq(organization.id, organizationId));
  }

  private async deleteFromWorkos(label: string, remove: () => Promise<unknown>): Promise<void> {
    try {
      await remove();
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 404) return;
      this.logger.error(`WorkOS delete failed for ${label}: ${(error as Error).message}`);
      throw error;
    }
  }
}
