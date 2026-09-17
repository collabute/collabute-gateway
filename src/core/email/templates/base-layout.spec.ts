import { render } from '@react-email/render';
import { BaseLayout } from './base-layout';

describe('BaseLayout', () => {
  it('renders the heading, children, and preference-center link', async () => {
    const html = await render(
      BaseLayout({
        previewText: 'Preview text',
        heading: 'Your transcript is ready',
        preferenceUrl: 'https://gateway.collabute.com/email-preferences?token=abc',
        children: 'Body content goes here',
      }),
    );

    expect(html).toContain('Your transcript is ready');
    expect(html).toContain('Body content goes here');
    expect(html).toContain('Collabute AI');
    expect(html).toContain('https://gateway.collabute.com/email-preferences?token=abc');
  });

  it('omits the preference-center link entirely when preferenceUrl is not provided', async () => {
    const html = await render(
      BaseLayout({
        previewText: 'Preview text',
        heading: 'Your transcript is ready',
        children: 'Body content goes here',
      }),
    );

    expect(html).toContain('Your transcript is ready');
    expect(html).toContain('Body content goes here');
    expect(html).not.toContain('notification preferences');
  });
});
