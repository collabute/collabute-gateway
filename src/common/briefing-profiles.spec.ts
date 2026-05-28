import { describe, expect, it } from 'bun:test';
import { normalizeBriefingProfile, resolveBriefingProfile } from './briefing-profiles';

describe('briefing profiles', () => {
  it('normalizes supported onboarding job titles', () => {
    expect(normalizeBriefingProfile('Product Manager')).toBe('pm');
    expect(normalizeBriefingProfile('CTO')).toBe('cto');
    expect(normalizeBriefingProfile('Chief Technology Officer')).toBe('cto');
    expect(normalizeBriefingProfile('CEO')).toBe('ceo');
    expect(normalizeBriefingProfile('Founder')).toBe('founder');
    expect(normalizeBriefingProfile('Co-founder')).toBe('founder');
  });

  it('maps desktop onboarding job titles to briefing profiles', () => {
    expect(normalizeBriefingProfile('Engineer')).toBe('cto');
    expect(normalizeBriefingProfile('Engineering Manager')).toBe('cto');
    expect(normalizeBriefingProfile('Designer')).toBe('pm');
  });

  it('falls back to PM membership role and owner to founder', () => {
    expect(resolveBriefingProfile({ jobTitle: null, membershipRole: 'pm' })).toBe('pm');
    expect(resolveBriefingProfile({ jobTitle: 'Engineer', membershipRole: 'owner' })).toBe('cto');
    expect(resolveBriefingProfile({ jobTitle: null, membershipRole: 'owner' })).toBe('founder');
    expect(resolveBriefingProfile({ jobTitle: 'CEO', membershipRole: 'member' })).toBe('ceo');
  });
});
