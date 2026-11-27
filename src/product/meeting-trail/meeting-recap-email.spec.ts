import {
  buildShareUrl,
  describeRecapEmailError,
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

describe('includeLink', () => {
  it('defaults to false and accepts a boolean', () => {
    expect(recapEmailSchema.parse({ to: ['a@b.co'], message: 'Hi' }).includeLink).toBe(false);
    expect(
      recapEmailSchema.parse({ to: ['a@b.co'], message: 'Hi', includeLink: true }).includeLink,
    ).toBe(true);
    expect(
      recapEmailSchema.safeParse({ to: ['a@b.co'], message: 'Hi', includeLink: 'yes' }).success,
    ).toBe(false);
  });

  it('ignores a client-supplied link', () => {
    const parsed = recapEmailSchema.parse({
      to: ['a@b.co'],
      message: 'Hi',
      linkUrl: 'https://evil.example',
    });
    expect(parsed).not.toHaveProperty('linkUrl');
  });
});

describe('describeRecapEmailError', () => {
  const message = (body: unknown) => {
    const parsed = recapEmailSchema.safeParse(body);
    if (parsed.success) throw new Error('expected a failure');
    return describeRecapEmailError(parsed.error);
  };

  it('gives one short message per problem', () => {
    const to = Array.from({ length: 21 }, (_, i) => `p${i}@acme.com`);
    expect(message({ to, message: 'Hi' })).toBe('Up to 20 recipients per email.');
    expect(message({ to: [], message: 'Hi' })).toBe('Add at least one recipient.');
    expect(message({ to: ['nope'], message: 'Hi' })).toBe(
      'One of the recipients is not a valid email address.',
    );
    expect(message({ to: ['a@b.co'], message: ' ' })).toBe('Write a message to send.');
    expect(message({ to: ['a@b.co'], message: 'x'.repeat(20_001) })).toBe(
      'The recap is too long. Keep it under 20,000 characters.',
    );
    expect(message(null)).toBe('The recap email request is not valid.');
  });
});

describe('buildShareUrl', () => {
  it('matches meeting-service: SHARE_BASE_URL or the collabute.ai default, then the token', () => {
    expect(buildShareUrl('tok_1')).toBe('https://collabute.ai/share/tok_1');
    expect(buildShareUrl('tok_1', '')).toBe('https://collabute.ai/share/tok_1');
    expect(buildShareUrl('tok_1', 'https://app.collabute.ai/s')).toBe(
      'https://app.collabute.ai/s/tok_1',
    );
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
