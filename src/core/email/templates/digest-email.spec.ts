import { render } from '@react-email/render';
import { DigestEmail } from './digest-email';

describe('DigestEmail', () => {
  it('renders every item title', async () => {
    const html = await render(
      DigestEmail({
        heading: '3 ticket updates',
        items: [
          { title: 'Task A moved to Done' },
          { title: 'Task B assigned to you' },
          { title: 'Task C commented on', description: 'New comment from Jane' },
        ],
        preferenceUrl: 'https://gateway.collabute.com/email-preferences?token=abc',
      }),
    );

    expect(html).toContain('Task A moved to Done');
    expect(html).toContain('Task B assigned to you');
    expect(html).toContain('New comment from Jane');
  });
});
