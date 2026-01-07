import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/config/config.service';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;

@Injectable()
export class GoogleTokenService {
  private readonly logger = new Logger(GoogleTokenService.name);
  private encryptionKey: Buffer | null = null;

  constructor(private readonly configService: ConfigService) {
    const keyString = this.configService.get('WORKOS_COOKIE_PASSWORD');
    if (keyString && keyString.length >= 32) {
      // Use first 32 bytes of the password as encryption key
      this.encryptionKey = Buffer.from(keyString.slice(0, 32), 'utf8');
    }
  }

  /**
   * Encrypts a token for secure storage in the database
   */
  encrypt(token: string): string {
    if (!this.encryptionKey) {
      this.logger.warn('No encryption key configured, storing token as-is');
      return token;
    }

    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, this.encryptionKey, iv);

    const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    // Format: iv + encrypted + authTag (all base64 encoded)
    const result = Buffer.concat([iv, encrypted, authTag]);
    return result.toString('base64');
  }

  /**
   * Decrypts a token retrieved from the database
   */
  decrypt(encryptedToken: string): string {
    if (!this.encryptionKey) {
      this.logger.warn('No encryption key configured, returning token as-is');
      return encryptedToken;
    }

    try {
      const data = Buffer.from(encryptedToken, 'base64');

      const iv = data.subarray(0, IV_LENGTH);
      const authTag = data.subarray(data.length - AUTH_TAG_LENGTH);
      const encrypted = data.subarray(IV_LENGTH, data.length - AUTH_TAG_LENGTH);

      const decipher = createDecipheriv(ALGORITHM, this.encryptionKey, iv);
      decipher.setAuthTag(authTag);

      const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);

      return decrypted.toString('utf8');
    } catch (error) {
      this.logger.error('Failed to decrypt token:', error);
      throw new Error('Failed to decrypt token');
    }
  }

  /**
   * Refreshes an access token using the refresh token
   */
  async refreshAccessToken(refreshToken: string): Promise<{
    accessToken: string;
    expiresAt: Date;
    newRefreshToken?: string;
  }> {
    const clientId = this.configService.get('GOOGLE_CLIENT_ID');
    const clientSecret = this.configService.get('GOOGLE_CLIENT_SECRET');

    if (!clientId || !clientSecret) {
      throw new Error('Google OAuth credentials not configured');
    }

    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        client_id: String(clientId),
        client_secret: String(clientSecret),
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
    });

    if (!response.ok) {
      const errorData = await response.text();
      this.logger.error(`Failed to refresh Google token: ${errorData}`);
      throw new Error('Failed to refresh Google access token');
    }

    const data = (await response.json()) as {
      access_token: string;
      expires_in: number;
      refresh_token?: string;
      scope: string;
      token_type: string;
    };

    const expiresAt = new Date(Date.now() + data.expires_in * 1000);

    return {
      accessToken: data.access_token,
      expiresAt,
      newRefreshToken: data.refresh_token,
    };
  }

  /**
   * Revokes a Google OAuth token
   */
  async revokeToken(token: string): Promise<boolean> {
    try {
      const response = await fetch(`https://oauth2.googleapis.com/revoke?token=${token}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      });

      if (!response.ok) {
        this.logger.warn(`Failed to revoke Google token: ${response.status}`);
        return false;
      }

      return true;
    } catch (error) {
      this.logger.error('Error revoking Google token:', error);
      return false;
    }
  }
}
