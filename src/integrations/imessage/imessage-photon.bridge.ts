import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';

type SpectrumModule = typeof import('@spectrum-ts/core');

interface ImessageProviderModule {
  imessage: {
    (input: unknown): {
      space: {
        get(id: string, params?: { phone?: string }): Promise<PhotonSpace>;
      };
    };
    config(): unknown;
  };
}

interface SpectrumModules {
  imessage: ImessageProviderModule;
  spectrum: SpectrumModule;
}

export interface PhotonUser {
  address?: string;
  id: string;
  name?: string;
}

export interface PhotonSpace {
  __platform?: string;
  id: string;
  phone?: string;
  responding?: <T>(fn: () => T | Promise<T>) => Promise<T>;
  send(content: string): Promise<PhotonMessage | undefined>;
  type?: string;
}

export interface PhotonMessage {
  content: unknown;
  direction?: 'inbound' | 'outbound';
  id: string;
  parentId?: string;
  partIndex?: number;
  sender?: PhotonUser;
  space?: PhotonSpace;
  timestamp?: Date;
}

export interface PhotonApp {
  messages: AsyncIterable<[PhotonSpace, PhotonMessage]>;
  stop(): Promise<void>;
}

// The @spectrum-ts packages are ESM-only and the gateway compiles to CommonJS,
// where TypeScript rewrites `import()` to `require()`. Building the import
// through `new Function` keeps it a real dynamic import at runtime.
const dynamicImport = new Function('specifier', 'return import(specifier)') as <T>(
  specifier: string,
) => Promise<T>;
const SEND_RETRY_DELAYS_MS = [750, 1500, 3000];
/** How long a failed Photon init is remembered before another attempt. */
export const INIT_RETRY_BACKOFF_MS = 30_000;
const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT'] as const;

let modulesPromise: Promise<SpectrumModules> | null = null;

/** Loads an ESM module by specifier; tests pass a fake. */
export type SpectrumImporter = <T>(specifier: string) => Promise<T>;

export function loadSpectrumModules(
  importer: SpectrumImporter = dynamicImport,
): Promise<SpectrumModules> {
  modulesPromise ??= Promise.all([
    importer<SpectrumModule>('@spectrum-ts/core'),
    importer<ImessageProviderModule>('@spectrum-ts/imessage'),
  ])
    .then(([spectrum, imessage]) => ({ imessage, spectrum }))
    .catch((error: unknown) => {
      // Don't cache a failed import; the next caller tries again.
      modulesPromise = null;
      throw error;
    });

  return modulesPromise;
}

/**
 * Spectrum() registers one handler on both SIGTERM and SIGINT that stops
 * Spectrum and calls process.exit, which would cut Nest's graceful shutdown
 * short. Remove a handler added since the snapshot only if it was added to
 * both signals, so other code's handlers stay; onModuleDestroy stops the app.
 */
function snapshotSignalListeners(): Map<NodeJS.Signals, Set<(...args: unknown[]) => void>> {
  return new Map(
    SHUTDOWN_SIGNALS.map((signal) => [
      signal,
      new Set(process.listeners(signal) as Array<(...args: unknown[]) => void>),
    ]),
  );
}

function removeAddedSignalListeners(
  before: Map<NodeJS.Signals, Set<(...args: unknown[]) => void>>,
): void {
  const addedPerSignal = SHUTDOWN_SIGNALS.map((signal) => {
    const existing = before.get(signal) ?? new Set();
    return process
      .listeners(signal)
      .filter((listener) => !existing.has(listener as (...args: unknown[]) => void));
  });
  const [addedToFirst, ...addedToRest] = addedPerSignal;
  const addedToAll = addedToFirst.filter((listener) =>
    addedToRest.every((added) => added.includes(listener)),
  );

  for (const listener of addedToAll) {
    for (const signal of SHUTDOWN_SIGNALS) {
      process.removeListener(signal, listener);
    }
  }
}

/**
 * Outbound-only Photon client. Spectrum opens the inbound message stream only
 * when `app.messages` is iterated, which nothing in the gateway does yet, so
 * this never competes with the inbound worker for incoming messages.
 */
@Injectable()
export class ImessagePhotonBridge implements OnModuleDestroy {
  private readonly logger = new Logger(ImessagePhotonBridge.name);
  private appPromise: Promise<PhotonApp> | null = null;
  private appInitFailedAt: number | null = null;

  constructor(private readonly configService: ConfigService) {}

  isConfigured(): boolean {
    return Boolean(this.projectId && this.projectSecret);
  }

  getConfigStatus(): { configured: boolean } {
    return { configured: this.isConfigured() };
  }

  async getApp(): Promise<PhotonApp> {
    if (!this.isConfigured()) {
      throw new Error('Photon iMessage integration is not configured');
    }

    // Keep a failed init for INIT_RETRY_BACKOFF_MS so sends during a Photon
    // outage fail fast instead of each retrying initialization.
    if (
      this.appInitFailedAt !== null &&
      Date.now() - this.appInitFailedAt >= INIT_RETRY_BACKOFF_MS
    ) {
      this.appPromise = null;
      this.appInitFailedAt = null;
    }

    if (!this.appPromise) {
      const appPromise = this.createApp();
      this.appPromise = appPromise;
      appPromise.catch(() => {
        if (this.appPromise === appPromise) this.appInitFailedAt = Date.now();
      });
    }
    return this.appPromise;
  }

  async getSpace(spaceId: string, phone?: string | null): Promise<PhotonSpace> {
    const app = await this.getApp();
    const modules = await this.loadModules();
    const imessageInstance = modules.imessage.imessage(app as never);

    return phone
      ? imessageInstance.space.get(spaceId, { phone })
      : imessageInstance.space.get(spaceId);
  }

  async sendText(space: PhotonSpace, text: string): Promise<PhotonMessage | undefined> {
    let currentSpace = space;
    let lastError: unknown;

    for (let attempt = 0; attempt <= SEND_RETRY_DELAYS_MS.length; attempt += 1) {
      try {
        return await this.sendTextOnce(currentSpace, text);
      } catch (error) {
        lastError = error;
        const attemptNumber = attempt + 1;
        const canRetry = attempt < SEND_RETRY_DELAYS_MS.length && this.isTransientSendError(error);

        if (!canRetry) {
          throw error;
        }

        this.logger.warn(
          `Transient Photon iMessage send failed on attempt ${attemptNumber}; retrying`,
          {
            error: this.getErrorMessage(error),
            spaceId: currentSpace.id,
          },
        );

        await this.sleep(SEND_RETRY_DELAYS_MS[attempt]);
        currentSpace = await this.rehydrateSpace(currentSpace);
      }
    }

    throw lastError instanceof Error ? lastError : new Error('Photon iMessage send failed');
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.appPromise) return;
    if (this.appInitFailedAt !== null) {
      // Init failed: there is no runtime to stop.
      this.appPromise = null;
      this.appInitFailedAt = null;
      return;
    }

    try {
      const app = await this.appPromise;
      await app.stop();
    } catch (error) {
      this.logger.warn('Failed to stop Photon runtime', error);
    } finally {
      this.appPromise = null;
      this.appInitFailedAt = null;
    }
  }

  private async createApp(): Promise<PhotonApp> {
    const projectId = this.projectId;
    const projectSecret = this.projectSecret;
    if (!projectId || !projectSecret) {
      throw new Error('Photon iMessage integration is not configured');
    }

    const modules = await this.loadModules();

    const signalListeners = snapshotSignalListeners();
    let app: Awaited<ReturnType<SpectrumModule['Spectrum']>>;
    try {
      app = await modules.spectrum.Spectrum({
        projectId,
        projectSecret,
        providers: [modules.imessage.imessage.config() as never],
        options: {
          logLevel: process.env.NODE_ENV === 'production' ? 'info' : 'warn',
        },
        telemetry: false,
      });
    } finally {
      removeAddedSignalListeners(signalListeners);
    }

    this.logger.log('Photon iMessage runtime initialized');
    return app as unknown as PhotonApp;
  }

  /** Seam for tests, which stub Spectrum instead of loading the real packages. */
  private loadModules(): Promise<SpectrumModules> {
    return loadSpectrumModules();
  }

  private async sendTextOnce(space: PhotonSpace, text: string): Promise<PhotonMessage | undefined> {
    if (typeof space.responding === 'function') {
      return space.responding(() => space.send(text));
    }

    return space.send(text);
  }

  private async rehydrateSpace(space: PhotonSpace): Promise<PhotonSpace> {
    try {
      return await this.getSpace(space.id, space.phone ?? null);
    } catch (error) {
      this.logger.warn('Failed to refresh Photon iMessage space before retry', {
        error: this.getErrorMessage(error),
        spaceId: space.id,
      });
      return space;
    }
  }

  private isTransientSendError(error: unknown): boolean {
    const message = this.getErrorMessage(error).toLowerCase();
    return (
      message.includes('econnreset') ||
      message.includes('unavailable') ||
      message.includes('upstream') ||
      message.includes('temporarily') ||
      message.includes('timeout') ||
      message.includes('deadline') ||
      message.includes('grpc') ||
      this.getGrpcCode(error) === 14
    );
  }

  private getGrpcCode(error: unknown): number | undefined {
    if (!error || typeof error !== 'object') {
      return undefined;
    }

    const record = error as Record<string, unknown>;
    if (typeof record.grpcCode === 'number') {
      return record.grpcCode;
    }

    const cause = record.cause;
    if (cause && typeof cause === 'object') {
      const causeRecord = cause as Record<string, unknown>;
      return typeof causeRecord.grpcCode === 'number' ? causeRecord.grpcCode : undefined;
    }

    return undefined;
  }

  private getErrorMessage(error: unknown): string {
    if (error instanceof Error) {
      return error.message;
    }

    return typeof error === 'string' ? error : 'Unknown error';
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private get projectId(): string | undefined {
    return (
      this.configService.get('PHOTON_PROJECT_ID') ??
      this.configService.get('SPECTRUM_PROJECT_ID') ??
      this.configService.get('PROJECT_ID')
    );
  }

  private get projectSecret(): string | undefined {
    return (
      this.configService.get('PHOTON_PROJECT_SECRET') ??
      this.configService.get('SPECTRUM_PROJECT_SECRET') ??
      this.configService.get('PROJECT_SECRET')
    );
  }
}
