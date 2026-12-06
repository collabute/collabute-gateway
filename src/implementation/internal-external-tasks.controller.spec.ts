import { createHmac } from 'node:crypto';
import { BadRequestException, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { verifyInternalContext } from '@/edge/proxy/internal-context';
import { InternalExternalTasksController } from './internal-external-tasks.controller';

const SECRET = 'internal-service-key-0123456789abcdef';

/** Signs a context the way meeting-service's buildSignedInternalHeaders does. */
function signedContext(claims: Record<string, unknown>, secret = SECRET): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function meetingServiceHeaders(
  overrides: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  const now = Date.now();
  return {
    'x-internal-key': SECRET,
    'x-internal-service-key': SECRET,
    'x-user-id': 'user_1',
    'x-organization-id': 'org_1',
    'x-collabute-internal-context': signedContext({
      userId: 'user_1',
      organizationId: 'org_1',
      userRole: 'member',
      userPermissions: '',
      iat: now,
      exp: now + 60_000,
    }),
    ...overrides,
  };
}

const task = { id: 'task_1', externalKey: 'COL-3', title: 'Fix login', providerType: 'COLLABUTE' };

function setup() {
  const externalTasks = {
    findTask: jest.fn().mockResolvedValue(task),
    createCollabuteTask: jest.fn().mockResolvedValue(task),
  };
  const config = {
    get: jest.fn((key: string) => (key === 'INTERNAL_SERVICE_KEY' ? SECRET : undefined)),
  };
  const controller = new InternalExternalTasksController(config as never, externalTasks as never);
  return { controller, externalTasks, config };
}

describe('InternalExternalTasksController', () => {
  describe('GET /internal/external-tasks/:identifier', () => {
    it('returns the task for the signed organization', async () => {
      const { controller, externalTasks } = setup();

      await expect(controller.getTask(meetingServiceHeaders(), 'COL-3')).resolves.toEqual({ task });
      expect(externalTasks.findTask).toHaveBeenCalledWith('org_1', 'COL-3');
    });

    it('returns 404 when the task is not in the organization', async () => {
      const { controller, externalTasks } = setup();
      externalTasks.findTask.mockResolvedValueOnce(null);

      await expect(controller.getTask(meetingServiceHeaders(), 'ENG-9')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });
  });

  describe('POST /internal/external-tasks', () => {
    it('creates a Collabute task in the signed organization', async () => {
      const { controller, externalTasks } = setup();

      await expect(
        controller.createTask(meetingServiceHeaders(), {
          title: '  Fix login  ',
          description: 'Users get logged out',
        }),
      ).resolves.toEqual({ task });
      expect(externalTasks.createCollabuteTask).toHaveBeenCalledWith('org_1', {
        title: 'Fix login',
        description: 'Users get logged out',
      });
    });

    it('drops a blank description', async () => {
      const { controller, externalTasks } = setup();

      await controller.createTask(meetingServiceHeaders(), {
        title: 'Fix login',
        description: '  ',
      });
      expect(externalTasks.createCollabuteTask).toHaveBeenCalledWith('org_1', {
        title: 'Fix login',
        description: undefined,
      });
    });

    it.each([[{}], [{ title: '   ' }], [{ title: 42 }], [{ title: 'x'.repeat(501) }], [null]])(
      'rejects an invalid body %j',
      async (body) => {
        const { controller, externalTasks } = setup();

        await expect(controller.createTask(meetingServiceHeaders(), body)).rejects.toBeInstanceOf(
          BadRequestException,
        );
        expect(externalTasks.createCollabuteTask).not.toHaveBeenCalled();
      },
    );
  });

  describe('authentication', () => {
    const now = Date.now();
    it.each([
      ['no internal key', { 'x-internal-key': undefined }],
      ['a wrong internal key', { 'x-internal-key': 'x'.repeat(SECRET.length) }],
      ['no signed context', { 'x-collabute-internal-context': undefined }],
      [
        'a context signed with another key',
        {
          'x-collabute-internal-context': signedContext(
            { userId: 'user_1', organizationId: 'org_1', iat: now, exp: now + 60_000 },
            'other-key',
          ),
        },
      ],
      [
        'an expired context',
        {
          'x-collabute-internal-context': signedContext({
            userId: 'user_1',
            organizationId: 'org_1',
            iat: now - 120_000,
            exp: now - 60_000,
          }),
        },
      ],
      ['an organization header that differs from the signed one', { 'x-organization-id': 'org_2' }],
    ])('rejects a request with %s', async (_label, overrides) => {
      const { controller, externalTasks } = setup();

      await expect(
        controller.getTask(meetingServiceHeaders(overrides), 'COL-3'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      await expect(
        controller.createTask(meetingServiceHeaders(overrides), { title: 'Fix login' }),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(externalTasks.findTask).not.toHaveBeenCalled();
      expect(externalTasks.createCollabuteTask).not.toHaveBeenCalled();
    });

    it('rejects every request when INTERNAL_SERVICE_KEY is unset', async () => {
      const { controller, config } = setup();
      config.get.mockReturnValue(undefined);

      await expect(controller.getTask(meetingServiceHeaders(), 'COL-3')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    });
  });
});

describe('verifyInternalContext', () => {
  const now = 1_800_000_000_000;
  const claims = { userId: 'user_1', organizationId: 'org_1', iat: now, exp: now + 60_000 };

  it('returns the caller for a valid signature', () => {
    expect(verifyInternalContext(signedContext(claims), SECRET, now)).toEqual({
      userId: 'user_1',
      organizationId: 'org_1',
    });
  });

  it.each([
    [
      'a tampered payload',
      `${Buffer.from(JSON.stringify({ ...claims, organizationId: 'org_2' })).toString('base64url')}.${signedContext(claims).split('.')[1]}`,
    ],
    ['a missing signature', signedContext(claims).split('.')[0]],
    ['a lifetime longer than the TTL', signedContext({ ...claims, exp: now + 10 * 60_000 })],
    [
      'an iat in the future',
      signedContext({ ...claims, iat: now + 5 * 60_000, exp: now + 5 * 60_000 + 1 }),
    ],
    ['no organization', signedContext({ ...claims, organizationId: '' })],
    [
      'no user',
      signedContext({ userId: undefined, organizationId: 'org_1', iat: now, exp: now + 1 }),
    ],
  ])('returns null for %s', (_label, header) => {
    expect(verifyInternalContext(header, SECRET, now)).toBeNull();
  });

  it('returns null without a secret or header', () => {
    expect(verifyInternalContext(signedContext(claims), undefined, now)).toBeNull();
    expect(verifyInternalContext(undefined, SECRET, now)).toBeNull();
    expect(verifyInternalContext([signedContext(claims)], SECRET, now)).toBeNull();
  });
});
