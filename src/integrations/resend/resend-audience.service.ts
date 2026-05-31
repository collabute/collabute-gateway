import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { Resend } from 'resend';

interface SyncResendUserInput {
  email: string;
  name?: string | null;
  source: 'jit_provisioning' | 'onboarding' | 'backfill';
}

type ResendErrorLike = {
  message?: string;
  name?: string;
  statusCode?: number | null;
  status?: number | null;
};

@Injectable()
export class ResendAudienceService {
  private readonly logger = new Logger(ResendAudienceService.name);
  private readonly resend: Resend | null;
  private readonly userSegmentId: string | null;

  constructor(private readonly configService: ConfigService) {
    const apiKey = this.configService.get('RESEND_API_KEY')?.trim();
    this.userSegmentId =
      this.configService.get('RESEND_USER_SEGMENT_ID')?.trim() ||
      this.configService.get('RESEND_AUDIENCE_ID')?.trim() ||
      null;
    this.resend = apiKey ? new Resend(apiKey) : null;

    if (this.configService.get('RESEND_AUDIENCE_ID') && !this.configService.get('RESEND_USER_SEGMENT_ID')) {
      this.logger.warn(
        'RESEND_AUDIENCE_ID is deprecated. Prefer RESEND_USER_SEGMENT_ID for the current Resend Contacts API.',
      );
    }
  }

  isConfigured(): boolean {
    return this.resend !== null;
  }

  async syncUser(input: SyncResendUserInput): Promise<boolean> {
    if (!this.resend) return false;

    const email = this.normalizeEmail(input.email);
    if (!email) {
      this.logger.warn(`Skipping Resend sync for invalid email from ${input.source}`);
      return false;
    }

    const { firstName, lastName } = this.splitName(input.name);

    const createResult = await this.resend.contacts.create({
      email,
      unsubscribed: false,
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
    });

    if (createResult.error) {
      if (!this.isConflict(createResult.error)) {
        this.logger.warn(`Failed to create Resend contact for ${email}: ${createResult.error.message}`);
        return false;
      }

      const updateResult = await this.resend.contacts.update({
        email,
        unsubscribed: false,
        ...(firstName ? { firstName } : {}),
        ...(lastName ? { lastName } : {}),
      });

      if (updateResult.error) {
        this.logger.warn(`Failed to update Resend contact for ${email}: ${updateResult.error.message}`);
        return false;
      }
    }

    if (!this.userSegmentId) return true;

    const segmentResult = await this.resend.contacts.segments.add({
      email,
      segmentId: this.userSegmentId,
    });

    if (segmentResult.error && !this.isConflict(segmentResult.error)) {
      this.logger.warn(
        `Failed to add ${email} to Resend user segment ${this.userSegmentId}: ${segmentResult.error.message}`,
      );
      return false;
    }

    return true;
  }

  private normalizeEmail(email: string): string | null {
    const normalized = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return null;
    return normalized;
  }

  private splitName(name?: string | null): { firstName?: string; lastName?: string } {
    const normalized = name?.trim();
    if (!normalized) return {};

    const [firstName, ...rest] = normalized.split(/\s+/);
    const lastName = rest.join(' ').trim();

    return {
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
    };
  }

  private isConflict(error: ResendErrorLike): boolean {
    const status = error.statusCode ?? error.status;
    if (status === 409) return true;

    const message = `${error.name ?? ''} ${error.message ?? ''}`.toLowerCase();
    return (
      message.includes('already exists') ||
      message.includes('duplicate') ||
      message.includes('conflict') ||
      message.includes('already in')
    );
  }
}
