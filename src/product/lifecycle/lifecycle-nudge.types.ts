export const LIFECYCLE_NUDGE_STEPS = ['day_2'] as const;
export type LifecycleNudgeStep = (typeof LIFECYCLE_NUDGE_STEPS)[number];

export const LIFECYCLE_NUDGE_VARIANTS = ['never_returned', 'never_recorded'] as const;
export type LifecycleNudgeVariant = (typeof LIFECYCLE_NUDGE_VARIANTS)[number];

export const LIFECYCLE_SKIP_REASONS = [
  'missing_identity',
  'user_not_found',
  'prefs_off',
  'already_activated',
] as const;
export type LifecycleSkipReason = (typeof LIFECYCLE_SKIP_REASONS)[number];

export interface LifecycleNudgeInput {
  email?: string;
  userId?: string;
  distinctId?: string;
  step: string;
}

export type LifecycleNudgeResult =
  | { accepted: true; skipped: true; reason: LifecycleSkipReason }
  | { accepted: true; skipped: false; userId: string; variant: LifecycleNudgeVariant; step: string };
