export type BriefingProfile = 'pm' | 'cto' | 'ceo' | 'founder';

export interface BriefingProfileConfig {
  profile: BriefingProfile;
  label: 'Product Manager' | 'CTO' | 'CEO' | 'Founder';
  title: string;
  rankingInstruction: string;
  keywords: string[];
}

export const BRIEFING_PROFILE_CONFIGS: Record<BriefingProfile, BriefingProfileConfig> = {
  pm: {
    profile: 'pm',
    label: 'Product Manager',
    title: 'Morning Briefing',
    rankingInstruction:
      'Rank product manager daily briefing actions. Prefer blockers, pending decisions, overdue high-priority tasks, orphaned decisions, and stalled product topics.',
    keywords: [
      'product',
      'roadmap',
      'feature',
      'customer',
      'user',
      'release',
      'priority',
      'decision',
      'blocker',
      'scope',
    ],
  },
  cto: {
    profile: 'cto',
    label: 'CTO',
    title: 'Technical Briefing',
    rankingInstruction:
      'Rank CTO daily briefing actions. Prefer engineering blockers, incidents, deployment or integration risk, security risk, stalled technical decisions, overdue engineering work, and cross-team execution risk.',
    keywords: [
      'engineering',
      'technical',
      'architecture',
      'incident',
      'security',
      'deployment',
      'deploy',
      'integration',
      'infra',
      'api',
      'bug',
      'performance',
      'reliability',
      'migration',
    ],
  },
  ceo: {
    profile: 'ceo',
    label: 'CEO',
    title: 'Executive Briefing',
    rankingInstruction:
      'Rank CEO daily briefing actions. Prefer company execution risk, customer or revenue impact, strategic pending decisions, cross-functional delays, and high-confidence commitments.',
    keywords: [
      'revenue',
      'customer',
      'client',
      'sales',
      'contract',
      'strategy',
      'strategic',
      'market',
      'enterprise',
      'risk',
      'commitment',
      'deadline',
      'launch',
    ],
  },
  founder: {
    profile: 'founder',
    label: 'Founder',
    title: 'Founder Briefing',
    rankingInstruction:
      'Rank founder daily briefing actions. Prefer high-leverage company, product, customer, team, investor, fundraising, and cross-functional risks requiring founder attention.',
    keywords: [
      'founder',
      'fundraising',
      'investor',
      'customer',
      'product-market',
      'market',
      'hiring',
      'team',
      'runway',
      'revenue',
      'partnership',
      'strategic',
      'launch',
    ],
  },
};

const ONBOARDING_JOB_TITLE_PROFILES: Record<string, BriefingProfile> = {
  ceo: 'ceo',
  cto: 'cto',
  founder: 'founder',
  'engineering manager': 'cto',
  'product manager': 'pm',
  engineer: 'cto',
  designer: 'pm',
};

const JOB_TITLE_ALIASES: Array<{ profile: BriefingProfile; matches: RegExp[] }> = [
  {
    profile: 'pm',
    matches: [
      /\bpm\b/i,
      /product\s*manager/i,
      /product\s*lead/i,
      /head\s*of\s*product/i,
      /chief\s*product\s*officer/i,
      /\bcpo\b/i,
    ],
  },
  {
    profile: 'cto',
    matches: [
      /\bcto\b/i,
      /chief\s*technology\s*officer/i,
      /chief\s*technical\s*officer/i,
      /head\s*of\s*engineering/i,
      /engineering\s*lead/i,
      /vp\s*engineering/i,
    ],
  },
  {
    profile: 'ceo',
    matches: [/\bceo\b/i, /chief\s*executive\s*officer/i, /managing\s*director/i],
  },
  {
    profile: 'founder',
    matches: [/\bfounder\b/i, /co[\s-]?founder/i],
  },
];

export function normalizeBriefingProfile(
  jobTitle?: string | null,
): BriefingProfile | null {
  const normalized = jobTitle?.trim();
  if (!normalized) return null;

  const onboardingMatch = ONBOARDING_JOB_TITLE_PROFILES[normalized.toLowerCase()];
  if (onboardingMatch) return onboardingMatch;

  for (const alias of JOB_TITLE_ALIASES) {
    if (alias.matches.some((pattern) => pattern.test(normalized))) {
      return alias.profile;
    }
  }

  return null;
}

export function resolveBriefingProfile(input: {
  jobTitle?: string | null;
  membershipRole?: string | null;
}): BriefingProfile | null {
  const fromJobTitle = normalizeBriefingProfile(input.jobTitle);
  if (fromJobTitle) return fromJobTitle;
  if (input.membershipRole === 'pm') return 'pm';
  if (input.membershipRole === 'owner') return 'founder';
  return null;
}

export function getBriefingProfileConfig(profile: BriefingProfile): BriefingProfileConfig {
  return BRIEFING_PROFILE_CONFIGS[profile];
}
