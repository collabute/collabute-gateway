/** Programme perk codes (collabute.ai/perks/<programme>): 50% off Pro monthly for 3 months, 10 each. */
export const PERK_CODES = [
  { code: 'ANTLER50', programme: 'Antler' },
  { code: 'DFHQ50', programme: 'DFHQ' },
] as const;

export const PERK_PERCENT_OFF = 50;
export const PERK_MONTHS = 3;
export const PERK_CLAIMS = 10;

export function isPerkCode(code: string): boolean {
  return PERK_CODES.some((perk) => perk.code === code.trim().toUpperCase());
}
