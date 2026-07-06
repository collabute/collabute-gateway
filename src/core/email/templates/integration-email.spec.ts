import { render } from '@react-email/render';
import { IntegrationEmail } from './integration-email';

describe('IntegrationEmail', () => {
  it('renders heading and description with no action button when actionUrl is absent', async () => {
    const react = IntegrationEmail({
      heading: 'Google Calendar connected',
      description: 'Your Google account is now connected to Collabute.',
      preferenceUrl: 'https://gateway.collabute.com/email-preferences?token=abc',
    });

    const html = await render(react);
    expect(html).toContain('Google Calendar connected');
    expect(html).toContain('Your Google account is now connected to Collabute.');
    expect(html).not.toContain('Manage integrations');
  });

  it('renders an action button when actionUrl is provided', async () => {
    const react = IntegrationEmail({
      heading: 'Notion disconnected',
      description: 'Reconnect it in Settings to keep using it.',
      actionUrl: 'https://app.collabute.com/settings/integrations',
      preferenceUrl: 'https://gateway.collabute.com/email-preferences?token=abc',
    });

    const html = await render(react);
    expect(html).toContain('Notion disconnected');
    expect(html).toContain('https://app.collabute.com/settings/integrations');
  });
});
