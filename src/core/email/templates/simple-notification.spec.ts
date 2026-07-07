import { render } from '@react-email/render';
import { SimpleNotificationEmail } from './simple-notification';

describe('SimpleNotificationEmail', () => {
  it('renders heading and description with no action button when actionUrl is absent', async () => {
    const react = SimpleNotificationEmail({
      heading: 'Google Calendar connected',
      description: 'Your Google account is now connected to Collabute.',
      preferenceUrl: 'https://gateway.collabute.com/email-preferences?token=abc',
    });

    const html = await render(react);
    expect(html).toContain('Google Calendar connected');
    expect(html).toContain('Your Google account is now connected to Collabute.');
    expect(html).not.toContain('Manage integrations');
    expect(html).not.toContain('View task');
  });

  it('renders an action button with the given label when actionUrl is provided', async () => {
    const react = SimpleNotificationEmail({
      heading: 'Notion disconnected',
      description: 'Reconnect it in Settings to keep using it.',
      actionUrl: 'https://app.collabute.com/settings/integrations',
      actionLabel: 'Manage integrations',
      preferenceUrl: 'https://gateway.collabute.com/email-preferences?token=abc',
    });

    const html = await render(react);
    expect(html).toContain('Notion disconnected');
    expect(html).toContain('https://app.collabute.com/settings/integrations');
    expect(html).toContain('Manage integrations');
  });

  it('falls back to a default action label when actionUrl is provided without one', async () => {
    const react = SimpleNotificationEmail({
      heading: 'ENG-123 created',
      actionUrl: 'https://linear.app/collabute/issue/ENG-123',
    });

    const html = await render(react);
    expect(html).toContain('https://linear.app/collabute/issue/ENG-123');
    expect(html).toContain('View details');
  });
});
