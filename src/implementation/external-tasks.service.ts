import { Injectable, InternalServerErrorException, Logger } from '@nestjs/common';
import { and, desc, eq, or, sql } from 'drizzle-orm';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { DrizzleService } from '@/database/drizzle.service';
import { externalTasks, taskProviderConnections } from '@/database/schema';
import { createId } from '@/database/schema/utils';

/** The task fields meeting-service and the implement flow read. */
export interface ExternalTaskSummary {
  id: string;
  externalKey: string;
  title: string;
  providerType: string;
}

const COLLABUTE_KEY_PREFIX = 'COL';

/**
 * Looks up and creates `external_tasks` rows for Flow's implement feature.
 *
 * The task-management service used to own this. Native Collabute tasks are
 * written the same way it wrote them: one COLLABUTE provider connection per
 * organization, keys `COL-<n>` numbered per organization, status TODO,
 * priority MEDIUM.
 */
@Injectable()
export class ExternalTasksService {
  private readonly logger = new Logger(ExternalTasksService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly tokenEncryption: TokenEncryptionService,
  ) {}

  /**
   * Finds a task in the organization by its row id, provider id, or key
   * (the key match ignores case). Null when none matches.
   */
  async findTask(organizationId: string, identifier: string): Promise<ExternalTaskSummary | null> {
    const trimmed = identifier.trim();
    if (!trimmed) return null;

    const [row] = await this.drizzle.db
      .select({
        id: externalTasks.id,
        externalKey: externalTasks.externalKey,
        title: externalTasks.title,
        providerType: externalTasks.providerType,
      })
      .from(externalTasks)
      .where(
        and(
          eq(externalTasks.organizationId, organizationId),
          or(
            eq(externalTasks.id, trimmed),
            eq(externalTasks.externalId, trimmed),
            sql`upper(${externalTasks.externalKey}) = ${trimmed.toUpperCase()}`,
          ),
        ),
      )
      .orderBy(desc(externalTasks.updatedAt))
      .limit(1);

    return row ?? null;
  }

  /** Creates a native Collabute task (`COL-<n>`) in the organization. */
  async createCollabuteTask(
    organizationId: string,
    input: { title: string; description?: string },
  ): Promise<ExternalTaskSummary> {
    const connectionId = await this.ensureCollabuteConnection(organizationId);
    const now = new Date();

    const row = await this.drizzle.db.transaction(async (tx) => {
      // Serialize key allocation per organization so two creates can't both
      // take the same COL-<n>.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`collabute-task-key:${organizationId}`}))`,
      );

      const [latest] = await tx
        .select({
          maxNumber: sql<
            string | number | null
          >`max((substring(upper(${externalTasks.externalKey}) from '^COL-([0-9]+)$'))::bigint)`,
        })
        .from(externalTasks)
        .where(
          and(
            eq(externalTasks.organizationId, organizationId),
            eq(externalTasks.providerType, 'COLLABUTE'),
          ),
        );
      const nextNumber = Number(latest?.maxNumber ?? 0) + 1;
      const externalId = createId();

      const [inserted] = await tx
        .insert(externalTasks)
        .values({
          providerType: 'COLLABUTE',
          connectionId,
          externalId,
          externalKey: `${COLLABUTE_KEY_PREFIX}-${nextNumber}`,
          externalUrl: `collabute://tasks/${externalId}`,
          title: input.title,
          description: input.description ?? null,
          status: 'TODO',
          priority: 'MEDIUM',
          providerMetadata: { source: 'collabute-native' },
          syncDirection: 'outbound',
          lastSyncedAt: now,
          externalCreatedAt: now,
          externalUpdatedAt: now,
          organizationId,
        })
        .returning({
          id: externalTasks.id,
          externalKey: externalTasks.externalKey,
          title: externalTasks.title,
          providerType: externalTasks.providerType,
        });
      return inserted;
    });

    if (!row) {
      throw new InternalServerErrorException('Failed to create Collabute task');
    }
    this.logger.log(`Created Collabute task ${row.externalKey} for org ${organizationId}`);
    return row;
  }

  /** The organization's COLLABUTE provider connection id, created on first use. */
  private async ensureCollabuteConnection(organizationId: string): Promise<string> {
    const existing = await this.findCollabuteConnectionId(organizationId);
    if (existing) return existing;

    const [inserted] = await this.drizzle.db
      .insert(taskProviderConnections)
      .values({
        organizationId,
        providerType: 'COLLABUTE',
        providerWorkspaceId: organizationId,
        providerWorkspaceName: 'Collabute',
        accessToken: this.tokenEncryption.encrypt('collabute-native'),
        syncEnabled: false,
        defaultProjectName: 'Collabute Tasks',
      })
      .onConflictDoNothing()
      .returning({ id: taskProviderConnections.id });
    if (inserted) return inserted.id;

    // Another request created it first.
    const created = await this.findCollabuteConnectionId(organizationId);
    if (!created) {
      throw new InternalServerErrorException('Failed to initialize Collabute task storage');
    }
    return created;
  }

  private async findCollabuteConnectionId(organizationId: string): Promise<string | null> {
    const [row] = await this.drizzle.db
      .select({ id: taskProviderConnections.id })
      .from(taskProviderConnections)
      .where(
        and(
          eq(taskProviderConnections.organizationId, organizationId),
          eq(taskProviderConnections.providerType, 'COLLABUTE'),
        ),
      )
      .limit(1);
    return row?.id ?? null;
  }
}
