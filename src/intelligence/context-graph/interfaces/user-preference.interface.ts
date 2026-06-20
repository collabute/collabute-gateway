export interface UserPreferenceData {
  acceptanceRateByRule: Record<string, number>;
  skipCountByRule: Record<string, number>;
  sendCountByRule: Record<string, number>;
  totalSkips: number;
  totalSends: number;
  /** Rules with acceptance rate < 0.15 and volume >= 5 */
  suppressedRules: string[];
  /** Rules with acceptance rate > 0.85 and volume >= 5 */
  boostedRules: string[];
}
