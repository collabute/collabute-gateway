import { captureIdentityMatches, normalizeCaptureEmail } from './browser-companion-identity'

describe('browser companion capture identity', () => {
  it('matches the signed-in Google account to the paired Collabute account', () => {
    expect(normalizeCaptureEmail('  MuperDev@gmail.com ')).toBe('muperdev@gmail.com')
    expect(captureIdentityMatches('muperdev@gmail.com', 'MuperDev@gmail.com')).toBe(true)
    expect(captureIdentityMatches('muperdev@gmail.com', 'work@collabute.ai')).toBe(false)
    expect(captureIdentityMatches('muperdev@gmail.com', '')).toBe(false)
    expect(captureIdentityMatches('', 'muperdev@gmail.com')).toBe(false)
  })
})
