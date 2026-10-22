/** Mount path of the gateway's own Inngest app (not the proxied `/api/inngest`). */
export const INNGEST_GATEWAY_SERVE_PATH = '/api/inngest-gateway';

export interface InngestSyncEnv {
  INNGEST_SIGNING_KEY?: string;
  INNGEST_SERVE_HOST?: string;
}

export interface InngestSyncLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface SyncInngestAppInput {
  port: number | string;
  /** Local mount path of the Inngest serve handler. */
  servePath: string;
  env: InngestSyncEnv;
  logger: InngestSyncLogger;
  fetchImpl?: typeof fetch;
  attempts?: number;
  retryDelayMs?: number;
}

const DEFAULT_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 5_000;

/**
 * Register this deployment's functions with the Inngest server on boot.
 *
 * The self-hosted Inngest server re-syncs every app's serve endpoint every
 * 60 seconds, but until then it keeps the previous function list: events for
 * new functions (e.g. `schedule.icon.generate`) are dropped and removed crons
 * keep firing into a 500. A PUT against our own serve endpoint runs the SDK's
 * out-of-band sync right away; `INNGEST_SERVE_HOST`/`INNGEST_SERVE_PATH` (set
 * by infra) make the SDK advertise the internal service URL instead of the
 * loopback one used here.
 */
export async function syncInngestApp(input: SyncInngestAppInput): Promise<boolean> {
  const { env, logger } = input;
  if (!env.INNGEST_SIGNING_KEY || !env.INNGEST_SERVE_HOST) {
    logger.info('Skipping Inngest app sync: INNGEST_SIGNING_KEY or INNGEST_SERVE_HOST not set');
    return false;
  }

  const fetchImpl = input.fetchImpl ?? fetch;
  const attempts = input.attempts ?? DEFAULT_ATTEMPTS;
  const retryDelayMs = input.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const url = `http://127.0.0.1:${input.port}${input.servePath}`;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const response = await fetchImpl(url, { method: 'PUT' });
      const body = await response.text();
      if (response.ok) {
        logger.info(`Inngest app synced to ${env.INNGEST_SERVE_HOST}: ${body}`);
        return true;
      }
      logger.warn(
        `Inngest app sync attempt ${attempt}/${attempts} failed (${response.status}): ${body}`,
      );
    } catch (error) {
      logger.warn(
        `Inngest app sync attempt ${attempt}/${attempts} errored: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    if (attempt < attempts) {
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }

  logger.warn('Inngest app sync failed; functions may be stale until the next successful sync');
  return false;
}
