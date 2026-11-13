export type CronTaskName =
  | 'proactive-decks'
  | 'daily-briefings'
  | 'oauth-health-check'
  | 'dispatch-due-schedules'
  | 'embed-user-memories';

const DEFAULT_TASKS: CronTaskName[] = ['proactive-decks', 'daily-briefings'];
/** Run whatever COLLABUTE_CRON_TASKS lists, unless it lists `skip-<task>`. */
const ALWAYS_TASKS: CronTaskName[] = ['dispatch-due-schedules', 'embed-user-memories'];
const SUPPORTED_TASKS = new Set<CronTaskName>([
  'proactive-decks',
  'daily-briefings',
  'oauth-health-check',
  'dispatch-due-schedules',
  'embed-user-memories',
]);

export function parseCronTasks(raw: string | null | undefined): CronTaskName[] {
  const tokens = (raw ?? '')
    .split(',')
    .map((task) => task.trim())
    .filter(Boolean);

  const parsed = (!raw?.trim() ? [...DEFAULT_TASKS] : tokens)
    .flatMap((task): string[] =>
      task === 'morning-briefings' ? ['proactive-decks', 'daily-briefings'] : [task],
    )
    .filter((task): task is CronTaskName => SUPPORTED_TASKS.has(task as CronTaskName));

  const unique = [...new Set(parsed)];
  for (const task of ALWAYS_TASKS) {
    if (!tokens.includes(`skip-${task}`) && !unique.includes(task)) unique.push(task);
  }

  return unique;
}
