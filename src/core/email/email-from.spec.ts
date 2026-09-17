import { DEFAULT_EMAIL_FROM_NAME, formatEmailFromHeader } from './email-from';

describe('formatEmailFromHeader', () => {
  it('wraps a bare address with the Collabute AI display name', () => {
    expect(formatEmailFromHeader('team@collabute.com')).toBe(
      'Collabute AI <team@collabute.com>',
    );
  });

  it('replaces an existing display name so "team" never leaks through', () => {
    expect(formatEmailFromHeader('team <team@collabute.com>')).toBe(
      'Collabute AI <team@collabute.com>',
    );
  });

  it('uses EMAIL_FROM_NAME when provided', () => {
    expect(formatEmailFromHeader('notifications@collabute.com', 'Collabute AI')).toBe(
      'Collabute AI <notifications@collabute.com>',
    );
  });

  it('falls back to Collabute AI when the name is blank', () => {
    expect(formatEmailFromHeader('notifications@collabute.com', '   ')).toBe(
      `${DEFAULT_EMAIL_FROM_NAME} <notifications@collabute.com>`,
    );
  });

  it('returns the display name alone when the address is missing', () => {
    expect(formatEmailFromHeader(undefined, undefined)).toBe(DEFAULT_EMAIL_FROM_NAME);
  });
});
