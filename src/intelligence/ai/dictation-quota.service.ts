import { Injectable } from '@nestjs/common';
import { decideDictationAllowance, type DictationAllowance } from './dictation-quota';

@Injectable()
export class DictationQuotaService {
  /** Flow dictation is free and unlimited for everyone, whatever their plan or payment status. */
  allowance(): Promise<DictationAllowance> {
    return Promise.resolve(decideDictationAllowance());
  }
}
