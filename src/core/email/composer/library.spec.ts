import { EMAIL_LIBRARY, AUTOMATION_PRESET_EMAILS } from './library/library.generated';
import { AUTOMATION_PRESETS } from './automation-catalog';
import { compileEmail } from './compile-email';
import { sendProblems } from './email-campaigns.service';

describe('email library', () => {
  it.each(EMAIL_LIBRARY.map((entry) => [entry.slug, entry] as const))('%s compiles cleanly with known merge tags', async (_slug, entry) => {
    const compiled = await compileEmail(entry.format, { mjml: entry.content, html: entry.content, preheader: entry.preheader });
    expect(compiled.errors).toEqual([]);
    expect(await sendProblems({ ...compiled, subject: entry.subject, mjml: entry.content, format: entry.format })).toEqual([]);
  });

  it('has an email for every automation preset, ready to send', async () => {
    for (const preset of AUTOMATION_PRESETS) {
      const email = AUTOMATION_PRESET_EMAILS[preset.key];
      const compiled = await compileEmail('mjml', { mjml: email.mjml, preheader: email.preheader });
      expect(await sendProblems({ ...compiled, subject: email.subject, mjml: email.mjml, format: 'mjml' })).toEqual([]);
    }
  });
});
