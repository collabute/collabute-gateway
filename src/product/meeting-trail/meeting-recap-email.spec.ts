import {
  isAllowedRecapLink,
  recapEmailSchema,
  recapFromHeader,
  recapSubject,
} from './meeting-recap-email';

describe('recapEmailSchema', () => {
  it('lowercases and dedupes recipients', () => {
    const parsed = recapEmailSchema.parse({
      to: [' Dana@Acme.com ', 'dana@acme.com', 'sam@acme.com'],
      message: 'Hi',
    });
    expect(parsed.to).toEqual(['dana@acme.com', 'sam@acme.com']);
  });

  it('rejects 21 recipients', () => {
    const to = Array.from({ length: 21 }, (_, i) => `p${i}@acme.com`);
    expect(recapEmailSchema.safeParse({ to, message: 'Hi' }).success).toBe(false);
  });

  it('accepts 20 recipients', () => {
    const to = Array.from({ length: 20 }, (_, i) => `p${i}@acme.com`);
    expect(recapEmailSchema.safeParse({ to, message: 'Hi' }).success).toBe(true);
  });

  it('rejects an invalid email, no recipients, and an empty or oversized message', () => {
    expect(recapEmailSchema.safeParse({ to: ['not-an-email'], message: 'Hi' }).success).toBe(false);
    expect(recapEmailSchema.safeParse({ to: [], message: 'Hi' }).success).toBe(false);
    expect(recapEmailSchema.safeParse({ to: ['a@b.co'], message: '   ' }).success).toBe(false);
    expect(
      recapEmailSchema.safeParse({ to: ['a@b.co'], message: 'x'.repeat(20_001) }).success,
    ).toBe(false);
  });
});

describe('isAllowedRecapLink', () => {
  it('allows https collabute.ai links when SHARE_BASE_URL is not set', () => {
    expect(isAllowedRecapLink('https://collabute.ai/share/tok_1')).toBe(true);
    expect(isAllowedRecapLink('https://app.collabute.ai/share/tok_1')).toBe(true);
  });

  it('refuses everything else', () => {
    for (const link of [
      'http://collabute.ai/share/tok_1',
      'https://collabute.ai.evil.com/share/tok_1',
      'https://evilcollabute.ai/share/tok_1',
      'https://user:pw@collabute.ai/share/tok_1',
      'https://collabute.ai:8443/share/tok_1',
      'javascript:alert(1)',
      'not a url',
    ]) {
      expect(isAllowedRecapLink(link)).toBe(false);
    }
  });

  it('follows SHARE_BASE_URL when it is set', () => {
    const base = 'https://share.example.com/share';
    expect(isAllowedRecapLink('https://share.example.com/share/tok_1', base)).toBe(true);
    expect(isAllowedRecapLink('https://share.example.com/other/tok_1', base)).toBe(false);
    expect(isAllowedRecapLink('https://share.example.com/share/', base)).toBe(false);
    expect(isAllowedRecapLink('https://collabute.ai/share/tok_1', base)).toBe(false);
  });
});

describe('recapFromHeader', () => {
  it('quotes the display name and uses the bare from address', () => {
    expect(recapFromHeader('Dana Reyes', 'Collabute AI <team@collabute.ai>')).toBe(
      '"Dana Reyes via Collabute" <team@collabute.ai>',
    );
  });

  it('strips characters that could break the header', () => {
    expect(recapFromHeader('Eve" <x@evil.com>\r\nBcc: a@b.c', 'team@collabute.ai')).toBe(
      '"Eve x@evil.com Bcc: a@b.c via Collabute" <team@collabute.ai>',
    );
  });

  it('encodes non-ASCII names', () => {
    const header = recapFromHeader('Zoë', 'team@collabute.ai');
    expect(header).toBe(
      `=?UTF-8?B?${Buffer.from('Zoë via Collabute').toString('base64')}?= <team@collabute.ai>`,
    );
  });
});

describe('recapSubject', () => {
  it('keeps the subject on one line', () => {
    expect(recapSubject('Sync\r\nBcc: x')).toBe('Recap: Sync Bcc: x');
  });
});
