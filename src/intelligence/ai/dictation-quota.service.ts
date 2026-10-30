import { Injectable } from '@nestjs/common';
import { EntitlementService } from '@/commerce/billing/entitlement.service';
import type { RequestUser } from '@/identity/session/types';
import { decideDictationAllowance, type DictationAllowance } from './dictation-quota';

@Injectable()
export class DictationQuotaService {
  constructor(private readonly entitlement: EntitlementService) {}

  async allowance(user: RequestUser): Promise<DictationAllowance> {
    const organizationId = user.activeOrganizationId ?? user.membership?.organizationId ?? null;
    if (!organizationId) return decideDictationAllowance({ paymentBlocked: false });

    const entitlement = await this.entitlement.getEntitlement(organizationId);
    return decideDictationAllowance({ paymentBlocked: entitlement.gates.reason === 'PAST_DUE' });
  }
}
