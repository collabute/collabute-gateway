import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { externalTaskComments, externalTasks, taskProviderConnections } from '@/database/schema';
import type { ConfigService } from '@/core/config/config.service';
import type { DrizzleService } from '@/database/drizzle.service';
import type { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import type { WebhookRegistrationService } from '@/core/common/services/webhook-registration.service';
import type { InngestService } from '@/jobs/inngest/inngest.service';
import { LinearOAuthService } from './linear-oauth.service';

const dialect = new PgDialect();

/** Renders a drizzle `where` condition so the spec can check its params. */
function whereParams(condition: unknown): unknown[] {
  return dialect.sqlToQuery(condition as SQL).params;
}

/**
 * Fake db for disconnectWorkspace: `select().from(externalTasks)` returns the
 * cached task ids, other selects return `selectRows`, and deletes are recorded
 * in order with their `where` condition.
 */
function fakeDisconnectDb(input: {
  lookupRow: Record<string, unknown>;
  cachedTaskIds: string[];
  selectRows?: Array<Record<string, unknown>>;
}) {
  const deletes: Array<{ table: unknown; where: unknown }> = [];
  const selectFrom = (table: unknown) => {
    const rows =
      table === externalTasks
        ? input.cachedTaskIds.map((id) => ({ id }))
        : (input.selectRows ?? []);
    return {
      where: jest.fn(() =>
        Object.assign(Promise.resolve(rows), { limit: jest.fn().mockResolvedValue(rows) }),
      ),
    };
  };
  const tx = {
    select: jest.fn(() => ({ from: jest.fn(selectFrom) })),
    delete: jest.fn((table: unknown) => ({
      where: jest.fn(async (where: unknown) => {
        deletes.push({ table, where });
      }),
    })),
  };
  const db = {
    select: jest.fn(() => ({
      from: jest.fn(() => ({
        where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([input.lookupRow]) })),
      })),
    })),
    transaction: jest.fn(async (fn: (t: typeof tx) => Promise<void>) => fn(tx)),
  };
  return { db, deletes };
}

describe('LinearOAuthService web return', () => {
  const config = {
    get: jest.fn((key: string) => {
      const values: Record<string, string> = {
        LINEAR_CLIENT_ID: 'linear-client',
        LINEAR_CLIENT_SECRET: 'linear-secret',
        INTERNAL_SERVICE_KEY: 'state-secret',
        APP_URL: 'https://api.example.com',
        FRONTEND_URL: 'https://dev.collabute.ai/',
      };
      return values[key];
    }),
  } as unknown as ConfigService;

  const createService = () =>
    new LinearOAuthService(
      config,
      {} as DrizzleService,
      {} as TokenEncryptionService,
      {} as WebhookRegistrationService,
      {} as InngestService,
    );

  it('preserves a signed web target and returns success to the frontend', () => {
    const service = createService();
    const installUrl = new URL(service.getUserInstallUrl('org-1', 'user-1', { returnTo: 'web' }));
    const state = installUrl.searchParams.get('state');

    expect(state).toBeTruthy();
    expect(service.resolveCallbackRedirect('linear', 'success', undefined, state!)).toBe(
      'https://dev.collabute.ai/app/integrations?provider=linear&status=success',
    );
  });

  it('does not trust a web target added to a state without updating its signature', () => {
    const service = createService();
    const installUrl = new URL(service.getUserInstallUrl('org-1', 'user-1'));
    const state = installUrl.searchParams.get('state')!;
    const payload = JSON.parse(Buffer.from(state, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >;
    const tampered = Buffer.from(JSON.stringify({ ...payload, returnTo: 'web' })).toString(
      'base64url',
    );

    expect(service.resolveCallbackRedirect('linear', 'error', 'access_denied', tampered)).toBe(
      'https://api.example.com/auth/oauth/complete?provider=linear&status=error&error=access_denied',
    );
  });

  it('returns a safe workspace-conflict result to the desktop app', () => {
    const service = createService();
    const installUrl = new URL(
      service.getUserInstallUrl('org-1', 'user-1', { returnTo: 'desktop' }),
    );
    const state = installUrl.searchParams.get('state');

    expect(state).toBeTruthy();
    expect(
      service.resolveCallbackRedirect('linear', 'error', 'workspace_already_connected', state!),
    ).toBe(
      'collabute://open?provider=linear&status=error&error=workspace_already_connected&integration=linear',
    );
  });
});

describe('LinearOAuthService.disconnectWorkspace', () => {
  const config = { get: jest.fn(() => 'x') } as unknown as ConfigService;

  function disconnectWith(cachedTaskIds: string[]) {
    const fake = fakeDisconnectDb({
      lookupRow: { id: 'ws_1', organizationId: 'org_1' },
      cachedTaskIds,
    });
    const service = new LinearOAuthService(
      config,
      { db: fake.db } as unknown as DrizzleService,
      {} as TokenEncryptionService,
      {} as WebhookRegistrationService,
      {} as InngestService,
    );
    jest
      .spyOn(
        service as unknown as { deleteWebhookForOrganization: () => Promise<void> },
        'deleteWebhookForOrganization',
      )
      .mockResolvedValue(undefined);
    return { service, deletes: fake.deletes };
  }

  it("deletes the org's cached Linear tasks and their comments, comments first", async () => {
    const { service, deletes } = disconnectWith(['task_1', 'task_2']);

    await service.disconnectWorkspace('org_1');

    const tables = deletes.map((entry) => entry.table);
    const commentsAt = tables.indexOf(externalTaskComments);
    const tasksAt = tables.indexOf(externalTasks);
    expect(commentsAt).toBeGreaterThanOrEqual(0);
    expect(tasksAt).toBeGreaterThan(commentsAt);
    expect(whereParams(deletes[commentsAt].where)).toEqual(['task_1', 'task_2']);
    // Only this provider's rows in this organization; COLLABUTE tasks stay.
    expect(whereParams(deletes[tasksAt].where)).toEqual(['org_1', 'LINEAR']);
    expect(tables).toContain(taskProviderConnections);
  });

  it('skips the task deletes when nothing is cached', async () => {
    const { service, deletes } = disconnectWith([]);

    await service.disconnectWorkspace('org_1');

    const tables = deletes.map((entry) => entry.table);
    expect(tables).not.toContain(externalTaskComments);
    expect(tables).not.toContain(externalTasks);
    expect(tables).toContain(taskProviderConnections);
  });
});
