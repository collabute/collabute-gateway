import { Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';
import { ConfigService } from '@/core/config/config.service';

// Shape written by encrypt(): 16-byte IV, 16-byte auth tag, ciphertext, all hex.
const ENCRYPTED_VALUE = /^[0-9a-f]{32}:[0-9a-f]{32}:[0-9a-f]*$/;

@Injectable()
export class TokenEncryptionService {
  private readonly algorithm = 'aes-256-gcm';
  private readonly key: Buffer;

  constructor(configService: ConfigService) {
    const encryptionKey = configService.get('ENCRYPTION_KEY');
    this.key = Buffer.from(encryptionKey.slice(0, 32));
  }

  encrypt(text: string): string {
    const iv = randomBytes(16);
    const cipher = createCipheriv(this.algorithm, this.key, iv);
    let encrypted = cipher.update(text, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const authTag = cipher.getAuthTag();
    return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted}`;
  }

  decrypt(encryptedText: string): string {
    const [ivHex, authTagHex, encrypted] = encryptedText.split(':');
    const iv = Buffer.from(ivHex, 'hex');
    const authTag = Buffer.from(authTagHex, 'hex');
    const decipher = createDecipheriv(this.algorithm, this.key, iv);
    decipher.setAuthTag(authTag);
    let decrypted = decipher.update(encrypted, 'hex', 'utf8');
    decrypted += decipher.final('utf8');
    return decrypted;
  }

  isEncrypted(value: string): boolean {
    return ENCRYPTED_VALUE.test(value);
  }

  /**
   * Decrypts a stored column value. Rows written before the column was encrypted
   * still hold plaintext; those pass through until OAuthTokenBackfillService
   * rewrites them.
   */
  decryptStored(value: string): string {
    return this.isEncrypted(value) ? this.decrypt(value) : value;
  }
}
