import type { EmailAutomationCondition } from '@/database/schema';
import type { PresetKey } from './library/library.generated';

export const AUTOMATION_EVENTS = [
  {
    key: 'user.signed_up',
    label: 'Signed up',
    sentence: 'someone signs up',
    description: 'A new Collabute account is created.',
    source: 'gateway',
  },
  {
    key: 'subscription.activated',
    label: 'Subscription activated',
    sentence: 'a subscription becomes active',
    description: 'A paid plan starts, including when a trial converts.',
    source: 'stripe',
  },
  {
    key: 'subscription.canceled',
    label: 'Subscription canceled',
    sentence: 'a subscription ends',
    description: 'Stripe ends the subscription (after a cancellation takes effect).',
    source: 'stripe',
  },
  {
    key: 'trial.ending',
    label: 'Trial ending',
    sentence: 'a trial is about to end',
    description: 'Stripe sends this 3 days before a trial ends.',
    source: 'stripe',
  },
  {
    key: 'payment.failed',
    label: 'Payment failed',
    sentence: 'a payment fails',
    description: 'Stripe could not charge the card on file.',
    source: 'stripe',
  },
  {
    key: 'team.invite_sent',
    label: 'Team invite sent',
    sentence: 'someone is invited to a team',
    description: 'A workspace member invites a teammate by email. The email goes to the invitee.',
    source: 'gateway',
  },
  {
    key: 'integration.connected',
    label: 'Integration connected',
    sentence: 'someone connects an integration',
    description: 'Linear, Slack, Google, Notion or another integration is connected.',
    source: 'gateway',
  },
] as const;

export type AutomationEventKey = (typeof AUTOMATION_EVENTS)[number]['key'];
export const AUTOMATION_EVENT_KEYS = AUTOMATION_EVENTS.map((event) => event.key) as AutomationEventKey[];

export const AUTOMATION_CONDITIONS = [
  {
    key: 'recorded_meeting',
    sentence: 'they have recorded a meeting',
    negatedSentence: "they haven't recorded a meeting",
    appliesTo: [],
  },
  {
    key: 'has_transcript',
    sentence: 'they have a transcript',
    negatedSentence: "they don't have a transcript yet",
    appliesTo: [],
  },
  {
    key: 'connected_integration',
    sentence: 'they have connected an integration',
    negatedSentence: "they haven't connected an integration",
    appliesTo: [],
  },
  {
    key: 'is_paying',
    sentence: "they're on a paid plan",
    negatedSentence: "they're not on a paid plan",
    appliesTo: [],
  },
  {
    key: 'is_trialing',
    sentence: "they're on a trial",
    negatedSentence: "they're not on a trial",
    appliesTo: [],
  },
  {
    key: 'subscription_active',
    sentence: 'their subscription is active',
    negatedSentence: 'their subscription is not active',
    appliesTo: [],
  },
  {
    key: 'renews_with_charge',
    sentence: 'their plan renews with a charge',
    negatedSentence: "their plan won't renew with a charge",
    appliesTo: ['trial.ending'],
  },
  {
    key: 'payment_past_due',
    sentence: 'their payment is past due',
    negatedSentence: 'their payment is not past due',
    appliesTo: ['payment.failed', 'subscription.activated', 'subscription.canceled', 'trial.ending'],
  },
  {
    key: 'invite_pending',
    sentence: 'the invite is still pending',
    negatedSentence: 'the invite is no longer pending',
    appliesTo: ['team.invite_sent'],
  },
] as const;

export type AutomationConditionKey = (typeof AUTOMATION_CONDITIONS)[number]['key'];
export const AUTOMATION_CONDITION_KEYS = AUTOMATION_CONDITIONS.map((c) => c.key) as AutomationConditionKey[];

export interface AutomationPreset {
  key: PresetKey;
  name: string;
  description: string;
  triggerEvent: AutomationEventKey;
  delayMinutes: number;
  conditions: EmailAutomationCondition[];
  exitConditions: EmailAutomationCondition[];
  frequency: 'once' | 'every_time';
  kind: 'marketing' | 'transactional';
}

const HOUR = 60;
const DAY = 24 * HOUR;

export const AUTOMATION_PRESETS: AutomationPreset[] = [
  {
    key: 'welcome',
    name: 'Welcome',
    description:
      "Welcomes new people. The gateway already sends Behrooz's founder note 10 minutes after signup, so check the two don't overlap before turning this on.",
    triggerEvent: 'user.signed_up',
    delayMinutes: 5,
    conditions: [],
    exitConditions: [],
    frequency: 'once',
    kind: 'marketing',
  },
  {
    key: 'activation_day2',
    name: 'Day-2 activation nudge',
    description:
      "Two days after signup, nudges people who haven't recorded a meeting yet. Replaces PostHog's \"Activation follow-up, day 2\".",
    triggerEvent: 'user.signed_up',
    delayMinutes: 2 * DAY,
    conditions: [{ key: 'recorded_meeting', negate: true }],
    exitConditions: [{ key: 'recorded_meeting', negate: false }],
    frequency: 'once',
    kind: 'marketing',
  },
  {
    key: 'trial_ending',
    name: 'Trial ending',
    description: 'Three days before a trial ends, tells people what happens next and how to keep their plan.',
    triggerEvent: 'trial.ending',
    delayMinutes: 0,
    conditions: [
      { key: 'is_trialing', negate: false },
      { key: 'renews_with_charge', negate: false },
    ],
    exitConditions: [],
    frequency: 'every_time',
    kind: 'transactional',
  },
  {
    key: 'subscription_activated',
    name: 'Subscription activated',
    description: 'Confirms a paid plan and points to what it unlocks.',
    triggerEvent: 'subscription.activated',
    delayMinutes: 0,
    conditions: [],
    exitConditions: [],
    frequency: 'every_time',
    kind: 'transactional',
  },
  {
    key: 'subscription_canceled',
    name: 'Subscription canceled (win-back)',
    description: "A day after a subscription ends, a short note asking what we could do better, unless they've come back.",
    triggerEvent: 'subscription.canceled',
    delayMinutes: DAY,
    conditions: [{ key: 'subscription_active', negate: true }],
    exitConditions: [{ key: 'subscription_active', negate: false }],
    frequency: 'once',
    kind: 'marketing',
  },
  {
    key: 'payment_failed',
    name: 'Payment failed',
    description: "An hour after a failed charge, asks people to update their card, unless Stripe's retry already worked.",
    triggerEvent: 'payment.failed',
    delayMinutes: HOUR,
    conditions: [{ key: 'payment_past_due', negate: false }],
    exitConditions: [{ key: 'payment_past_due', negate: true }],
    frequency: 'every_time',
    kind: 'transactional',
  },
  {
    key: 'team_invite_reminder',
    name: 'Team invite reminder',
    description: "Three days after an invite, reminds the invitee if they haven't accepted it yet.",
    triggerEvent: 'team.invite_sent',
    delayMinutes: 3 * DAY,
    conditions: [{ key: 'invite_pending', negate: false }],
    exitConditions: [{ key: 'invite_pending', negate: true }],
    frequency: 'once',
    kind: 'transactional',
  },
];
