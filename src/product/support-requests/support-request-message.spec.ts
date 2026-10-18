import { supportNoticeMessage, supportReplyMessage } from './support-request-message';

const request = {
  type: 'support',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  description: 'The recorder stops after ten minutes.\n\nIt happens every time.',
  createdAt: new Date('2026-10-18T09:30:00.000Z'),
};

describe('supportNoticeMessage', () => {
  it('names the request type and links to the admin page', () => {
    const notice = supportNoticeMessage({ ...request, adminUrl: 'https://collabute.ai/admin' });

    expect(notice.subject).toBe('[Collabute] Support Request - Ada Lovelace');
    expect(notice.text).toContain('Email: ada@example.com');
    expect(notice.text).toContain('https://collabute.ai/admin');
  });
});

describe('supportReplyMessage', () => {
  it('puts the answer first and quotes the original message', () => {
    const reply = supportReplyMessage({ ...request, message: '  Fixed in 2.4, please update.  ' });

    expect(reply.subject).toBe('Re: Your Collabute support request');
    expect(reply.text.startsWith('Fixed in 2.4, please update.\n')).toBe(true);
    expect(reply.text).toContain('Ada Lovelace wrote:');
    expect(reply.text).toContain('> The recorder stops after ten minutes.\n>\n> It happens every time.');
  });

  it('falls back to the support subject for unknown types', () => {
    expect(supportReplyMessage({ ...request, type: 'other', message: 'Hi' }).subject).toBe(
      'Re: Your Collabute support request',
    );
  });
});
