import { TokenEncryptionService } from './token-encryption.service';

describe('TokenEncryptionService', () => {
  const service = new TokenEncryptionService({
    get: () => '0123456789abcdef0123456789abcdef-rest-is-ignored',
  } as never);

  it('round-trips a value through encrypt and decrypt', () => {
    const ciphertext = service.encrypt('ya29.access-token');

    expect(ciphertext).not.toContain('ya29');
    expect(service.decrypt(ciphertext)).toBe('ya29.access-token');
  });

  it('recognises its own ciphertext and rejects provider tokens', () => {
    expect(service.isEncrypted(service.encrypt('token'))).toBe(true);
    expect(service.isEncrypted('ya29.a0AfH6SMB-plaintext')).toBe(false);
    expect(service.isEncrypted('1//0gLegacyRefreshToken')).toBe(false);
    expect(service.isEncrypted('EwBwA8l6BAAU.microsoft.token')).toBe(false);
  });

  it('decryptStored decrypts ciphertext and passes legacy plaintext through', () => {
    expect(service.decryptStored(service.encrypt('secret'))).toBe('secret');
    expect(service.decryptStored('ya29.legacy-plaintext')).toBe('ya29.legacy-plaintext');
  });
});
