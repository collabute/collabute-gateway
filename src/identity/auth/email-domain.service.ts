import { Injectable } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';

@Injectable()
export class EmailDomainService {
  private readonly blockedDomains: ReadonlySet<string>;

  constructor(private readonly configService: ConfigService) {
    const configuredDomains = this.configService
      .get('BLOCKED_EMAIL_DOMAINS')
      .split(',')
      .map((domain) => domain.trim().toLowerCase())
      .filter(Boolean);

    this.blockedDomains = new Set(configuredDomains);
  }

  isBlockedDomain(email: string): boolean {
    const normalizedEmail = email.trim().toLowerCase();
    const atIndex = normalizedEmail.lastIndexOf('@');

    // Fail closed for invalid payloads from upstream auth actions.
    if (atIndex <= 0 || atIndex === normalizedEmail.length - 1) {
      return true;
    }

    const domain = normalizedEmail.slice(atIndex + 1);
    return this.blockedDomains.has(domain);
  }
}
