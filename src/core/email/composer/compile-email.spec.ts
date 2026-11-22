import { applyMergeTags, unknownMergeTags } from './merge-tags';
import { compileEmail, withPreheader } from './compile-email';

describe('merge tags', () => {
  it('fills values, uses the fallback for blanks and escapes HTML', () => {
    const html = '<p>Hi {{first_name|there}}, {{ email }}</p>';
    expect(applyMergeTags(html, { first_name: '', email: 'a<b>@x.com' }, 'html')).toBe(
      '<p>Hi there, a&lt;b&gt;@x.com</p>',
    );
    expect(applyMergeTags('Hi {{first_name|there}}', { first_name: 'Sam' }, 'text')).toBe('Hi Sam');
  });

  it('blanks unknown values and reports unknown tags', () => {
    expect(applyMergeTags('{{plan_name}}!', {}, 'text')).toBe('!');
    expect(unknownMergeTags('{{first_name}} {{FIRST_NAME}}', '{{{RESEND_UNSUBSCRIBE_URL}}}')).toEqual([
      'FIRST_NAME',
      'RESEND_UNSUBSCRIBE_URL',
    ]);
  });
});

describe('compileEmail', () => {
  const mjml = '<mjml><mj-body><mj-section><mj-column><mj-text>Hello {{first_name|there}}</mj-text></mj-column></mj-section></mj-body></mjml>';

  it('compiles MJML to table HTML and plain text without the preheader', async () => {
    const result = await compileEmail('mjml', { mjml, preheader: 'Read me first' });
    expect(result.errors).toEqual([]);
    expect(result.html).toContain('<table');
    expect(result.html).toContain('Read me first');
    expect(result.text).toBe('Hello {{first_name|there}}');
  });

  it('reports an empty email and passes HTML through', async () => {
    expect((await compileEmail('mjml', { mjml: ' ' })).errors).toEqual(['The email is empty.']);
    expect(await compileEmail('html', { html: '<p>Hi <b>you</b></p>' })).toEqual({ html: '<p>Hi <b>you</b></p>', text: 'Hi you', errors: [] });
  });

  it('makes the preheader the preview text', () => {
    expect(withPreheader('<mjml><mj-body></mj-body></mjml>', 'A & B')).toBe(
      '<mjml><mj-head><mj-preview>A &amp; B</mj-preview></mj-head><mj-body></mj-body></mjml>',
    );
    expect(withPreheader('<mjml><mj-head><mj-preview>old</mj-preview></mj-head></mjml>', 'new')).toBe(
      '<mjml><mj-head><mj-preview>new</mj-preview></mj-head></mjml>',
    );
    expect(withPreheader('<mjml></mjml>', '  ')).toBe('<mjml></mjml>');
  });
});
