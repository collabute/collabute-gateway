import { pickDefaultCodingAgent } from './default-coding-agent';

const healthy = { validatedAt: new Date('2026-10-01'), lastError: null };
const rejected = {
  validatedAt: new Date('2026-10-01'),
  lastError: 'Devin rejected this API key (401). Replace it in Integrations.',
};

describe('pickDefaultCodingAgent', () => {
  it('returns null with no connections', () => {
    expect(pickDefaultCodingAgent([])).toBeNull();
  });

  it('prefers the default connection', () => {
    expect(
      pickDefaultCodingAgent([
        { provider: 'cursor', isDefault: false, ...healthy },
        { provider: 'devin', isDefault: true, ...healthy },
      ]),
    ).toBe('devin');
  });

  it('falls back in Cursor → Tembo → Devin order, not row order', () => {
    expect(
      pickDefaultCodingAgent([
        { provider: 'devin', isDefault: false, ...healthy },
        { provider: 'tembo', isDefault: false, ...healthy },
      ]),
    ).toBe('tembo');
  });

  it('skips a default whose key was rejected when another works', () => {
    expect(
      pickDefaultCodingAgent([
        { provider: 'devin', isDefault: true, ...rejected },
        { provider: 'tembo', isDefault: false, ...healthy },
      ]),
    ).toBe('tembo');
  });

  it('still returns a broken connection when nothing else exists', () => {
    expect(pickDefaultCodingAgent([{ provider: 'devin', isDefault: true, ...rejected }])).toBe(
      'devin',
    );
  });

  it('ignores providers it does not know', () => {
    expect(
      pickDefaultCodingAgent([
        { provider: 'copilot', isDefault: true, ...healthy },
        { provider: 'cursor', isDefault: false, ...healthy },
      ]),
    ).toBe('cursor');
  });
});
