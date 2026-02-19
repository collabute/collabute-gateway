const PAID_STATUSES = new Set(['trialing', 'active']);

export function isPaidStatus(status: string | null | undefined): boolean {
  if (!status) {
    return false;
  }

  return PAID_STATUSES.has(status);
}

