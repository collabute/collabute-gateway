import { render } from '@react-email/render';
import { SmokeTestEmail } from './smoke-test';

describe('React Email toolchain', () => {
  it('renders a .tsx component to an HTML string', async () => {
    const html = await render(SmokeTestEmail({ message: 'hello from jsx' }));
    expect(html).toContain('hello from jsx');
    // DOCTYPE format varies depending on @react-email/render version (HTML5 or XHTML)
    expect(html.toLowerCase()).toMatch(/<!doctype html/i);
  });
});
