import { externalTasks, taskProviderConnections } from '@/database/schema';
import { ExternalTasksService } from './external-tasks.service';

type Row = Record<string, unknown>;

/** A drizzle select chain that resolves to `rows` at whichever step the query ends. */
function selectChain(rows: Row[]) {
  const end = Object.assign(Promise.resolve(rows), {
    limit: jest.fn().mockResolvedValue(rows),
    orderBy: jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue(rows) }),
  });
  return {
    from: jest.fn().mockReturnValue({ where: jest.fn().mockReturnValue(end) }),
  };
}

function insertChain(returned: Row[], captured: Row[]) {
  const returning = jest.fn().mockResolvedValue(returned);
  return {
    values: jest.fn((values: Row) => {
      captured.push(values);
      return {
        returning,
        onConflictDoNothing: jest.fn().mockReturnValue({ returning }),
      };
    }),
  };
}

const encryption = { encrypt: jest.fn((value: string) => `enc(${value})`) };

describe('ExternalTasksService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  describe('findTask', () => {
    it('returns the task summary scoped to the organization', async () => {
      const task = {
        id: 'task_1',
        externalKey: 'COL-7',
        title: 'Fix it',
        providerType: 'COLLABUTE',
      };
      const select = jest.fn().mockReturnValue(selectChain([task]));
      const service = new ExternalTasksService({ db: { select } } as never, encryption as never);

      await expect(service.findTask('org_1', '  col-7 ')).resolves.toEqual(task);
      expect(select).toHaveBeenCalledTimes(1);
    });

    it('returns null when nothing matches', async () => {
      const select = jest.fn().mockReturnValue(selectChain([]));
      const service = new ExternalTasksService({ db: { select } } as never, encryption as never);

      await expect(service.findTask('org_1', 'ENG-404')).resolves.toBeNull();
    });

    it('does not query for a blank identifier', async () => {
      const select = jest.fn();
      const service = new ExternalTasksService({ db: { select } } as never, encryption as never);

      await expect(service.findTask('org_1', '   ')).resolves.toBeNull();
      expect(select).not.toHaveBeenCalled();
    });
  });

  describe('createCollabuteTask', () => {
    function setup(input: { connection: Row[]; maxNumber: unknown }) {
      const inserted: Row[] = [];
      const connectionInserts: Row[] = [];
      const execute = jest.fn().mockResolvedValue(undefined);
      // The task insert echoes back what the service wrote.
      const tx = {
        execute,
        select: jest.fn().mockReturnValue(selectChain([{ maxNumber: input.maxNumber }])),
        insert: jest.fn(() => ({
          values: jest.fn((values: Row) => {
            inserted.push(values);
            return {
              returning: jest.fn().mockResolvedValue([
                {
                  id: 'task_new',
                  externalKey: values.externalKey,
                  title: values.title,
                  providerType: values.providerType,
                },
              ]),
            };
          }),
        })),
      };
      const db = {
        select: jest.fn().mockReturnValue(selectChain(input.connection)),
        insert: jest.fn((table: unknown) => {
          expect(table).toBe(taskProviderConnections);
          return insertChain([{ id: 'conn_new' }], connectionInserts);
        }),
        transaction: jest.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      };
      const service = new ExternalTasksService({ db } as never, encryption as never);
      return { service, db, tx, inserted, connectionInserts, execute };
    }

    it('creates the next COL key on the existing Collabute connection', async () => {
      const { service, db, tx, inserted, execute } = setup({
        connection: [{ id: 'conn_1' }],
        maxNumber: '41',
      });

      const task = await service.createCollabuteTask('org_1', {
        title: 'Add typecheck',
        description: 'Run tsc in CI',
      });

      expect(task).toEqual({
        id: 'task_new',
        externalKey: 'COL-42',
        title: 'Add typecheck',
        providerType: 'COLLABUTE',
      });
      expect(db.insert).not.toHaveBeenCalled();
      expect(execute).toHaveBeenCalledTimes(1);
      expect(tx.insert).toHaveBeenCalledWith(externalTasks);
      expect(inserted[0]).toMatchObject({
        providerType: 'COLLABUTE',
        connectionId: 'conn_1',
        externalKey: 'COL-42',
        title: 'Add typecheck',
        description: 'Run tsc in CI',
        status: 'TODO',
        priority: 'MEDIUM',
        syncDirection: 'outbound',
        providerMetadata: { source: 'collabute-native' },
        organizationId: 'org_1',
      });
      expect(inserted[0].externalUrl).toBe(`collabute://tasks/${String(inserted[0].externalId)}`);
    });

    it('starts at COL-1 and creates the Collabute connection on first use', async () => {
      const { service, inserted, connectionInserts } = setup({
        connection: [],
        maxNumber: null,
      });

      const task = await service.createCollabuteTask('org_2', { title: 'First task' });

      expect(task.externalKey).toBe('COL-1');
      expect(connectionInserts[0]).toMatchObject({
        organizationId: 'org_2',
        providerType: 'COLLABUTE',
        providerWorkspaceId: 'org_2',
        providerWorkspaceName: 'Collabute',
        accessToken: 'enc(collabute-native)',
        syncEnabled: false,
        defaultProjectName: 'Collabute Tasks',
      });
      expect(inserted[0]).toMatchObject({
        connectionId: 'conn_new',
        description: null,
        organizationId: 'org_2',
      });
    });
  });
});
