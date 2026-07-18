import { SignJWT, jwtVerify } from 'jose';

const PREFERENCE_TOKEN_EXPIRY = '30d';

export async function signPreferenceToken(userId: string, secret: string): Promise<string> {
  const key = new TextEncoder().encode(secret);
  return new SignJWT({ userId })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(PREFERENCE_TOKEN_EXPIRY)
    .sign(key);
}

export async function verifyPreferenceToken(
  token: string,
  secret: string,
): Promise<{ userId: string }> {
  const key = new TextEncoder().encode(secret);
  const { payload } = await jwtVerify(token, key);

  if (typeof payload.userId !== 'string') {
    throw new Error('Preference token payload missing userId');
  }

  return { userId: payload.userId };
}
