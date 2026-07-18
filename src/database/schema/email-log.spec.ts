import { emailLog } from './email-log';

describe('emailLog schema', () => {
  it('has the expected columns', () => {
    expect(Object.keys(emailLog)).toEqual(
      expect.arrayContaining([
        'id',
        'userId',
        'organizationId',
        'dedupeKey',
        'notificationType',
        'category',
        'resendMessageId',
        'status',
        'error',
        'createdAt',
      ]),
    );
  });
});
