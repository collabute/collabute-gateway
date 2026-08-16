export type CronTaskName =
  | 'proactive-decks'
  | 'daily-briefings'
  | 'oauth-health-check'
  | 'dispatch-due-schedules';

const DEFAULT_TASKS: CronTaskName[] = ['proactive-decks', 'daily-briefings'];
const DISPATCH_TASK: CronTaskName = 'dispatch-due-schedules';
const SKIP_DISPATCH_TASK = 'skip-dispatch-due-schedules';
const SUPPORTED_TASKS = new Set<CronTaskName>([
  'proactive-decks',
  'daily-briefings',
  'oauth-health-check',
  'dispatch-due-schedules',
]);

export function parseCronTasks(raw: string | null | undefined): CronTaskName[] {
  const tokens = (raw ?? '')
    .split(',')
    .map((task) => task.trim())
    .filter(Boolean);
  const skipDispatch = tokens.includes(SKIP_DISPATCH_TASK);

  const parsed = (!raw?.trim() ? [...DEFAULT_TASKS] : tokens)
    .flatMap((task): string[] =>
      task === 'morning-briefings' ? ['proactive-decks', 'daily-briefings'] : [task],
    )
    .filter((task): task is CronTaskName => SUPPORTED_TASKS.has(task as CronTaskName));

  const unique = [...new Set(parsed)];
  if (!skipDispatch && !unique.includes(DISPATCH_TASK)) {
    unique.push(DISPATCH_TASK);
  }

  return unique;
}
