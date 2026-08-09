export type CronTaskName =
  | 'proactive-decks'
  | 'daily-briefings'
  | 'oauth-health-check'
  | 'dispatch-due-schedules';

const DEFAULT_TASKS: CronTaskName[] = ['proactive-decks', 'daily-briefings'];
const SUPPORTED_TASKS = new Set<CronTaskName>([
  'proactive-decks',
  'daily-briefings',
  'oauth-health-check',
  'dispatch-due-schedules',
]);

export function parseCronTasks(raw: string | null | undefined): CronTaskName[] {
  if (!raw?.trim()) return [...DEFAULT_TASKS];

  const parsed = raw
    .split(',')
    .map((task) => task.trim())
    .flatMap((task): string[] =>
      task === 'morning-briefings' ? ['proactive-decks', 'daily-briefings'] : [task],
    )
    .filter((task): task is CronTaskName => SUPPORTED_TASKS.has(task as CronTaskName));

  return [...new Set(parsed)];
}
