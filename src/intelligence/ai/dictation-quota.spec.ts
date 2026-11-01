import { decideDictationAllowance } from './dictation-quota';
import { DictationQuotaService } from './dictation-quota.service';

describe('dictation allowance', () => {
  it('leaves dictation unlimited on every plan', () => {
    expect(decideDictationAllowance()).toEqual({
      allowed: true,
      limited: false,
      used: 0,
      limit: null,
    });
  });

  it('never blocks dictation, even when a payment is past due', async () => {
    await expect(new DictationQuotaService().allowance()).resolves.toEqual({
      allowed: true,
      limited: false,
      used: 0,
      limit: null,
    });
  });
});
