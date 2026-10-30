import type { ConfigService } from '@/core/config/config.service';
import {
  ImessagePhotonBridge,
  INIT_RETRY_BACKOFF_MS,
  type PhotonSpace,
  type SpectrumImporter,
} from './imessage-photon.bridge';

const CONFIGURED = { PHOTON_PROJECT_ID: 'id', PHOTON_PROJECT_SECRET: 'secret' };

/**
 * Stub the Spectrum modules instead of loading the real packages. The
 * fake Spectrum() registers SIGTERM/SIGINT handlers the way the real one does.
 */
function stubSpectrum(bridge: ImessagePhotonBridge, spectrum: jest.Mock) {
  const modules = {
    imessage: { imessage: Object.assign(jest.fn(), { config: jest.fn(() => ({})) }) },
    spectrum: { Spectrum: spectrum },
  };
  return jest
    .spyOn(bridge as unknown as { loadModules: () => Promise<unknown> }, 'loadModules')
    .mockResolvedValue(modules);
}

function spectrumAddingSignalHandlers(result: () => Promise<unknown>) {
  return jest.fn(async () => {
    const handleSignal = () => process.exit(0);
    process.on('SIGINT', handleSignal);
    process.on('SIGTERM', handleSignal);
    return result();
  });
}

function createBridge(values: Record<string, string | undefined> = {}) {
  const configService = {
    get: jest.fn((key: string) => values[key]),
  } as unknown as ConfigService;
  return new ImessagePhotonBridge(configService);
}

describe('ImessagePhotonBridge', () => {
  it.each([
    [{ PHOTON_PROJECT_ID: 'id', PHOTON_PROJECT_SECRET: 'secret' }],
    [{ SPECTRUM_PROJECT_ID: 'id', SPECTRUM_PROJECT_SECRET: 'secret' }],
    [{ PROJECT_ID: 'id', PROJECT_SECRET: 'secret' }],
  ])('is configured with %j', (values) => {
    expect(createBridge(values).isConfigured()).toBe(true);
  });

  it('is not configured without a project secret', () => {
    const bridge = createBridge({ PHOTON_PROJECT_ID: 'id' });

    expect(bridge.isConfigured()).toBe(false);
    expect(bridge.getConfigStatus()).toEqual({ configured: false });
  });

  it('refuses to start Photon without credentials', async () => {
    await expect(createBridge().getApp()).rejects.toThrow(
      'Photon iMessage integration is not configured',
    );
  });

  describe('sendText', () => {
    function retryingBridge() {
      const bridge = createBridge();
      const internals = bridge as unknown as {
        getSpace: (id: string, phone?: string | null) => Promise<PhotonSpace>;
        sleep: (ms: number) => Promise<void>;
      };
      const sleep = jest.spyOn(internals, 'sleep').mockResolvedValue(undefined);
      return { bridge, internals, sleep };
    }

    it('sends inside the responding indicator when the space has one', async () => {
      const { bridge } = retryingBridge();
      const send = jest.fn().mockResolvedValue({ id: 'out_1' });
      const responding = jest.fn((fn: () => unknown) => Promise.resolve(fn()));

      await expect(
        bridge.sendText({ id: 'space_1', responding, send } as unknown as PhotonSpace, 'hi'),
      ).resolves.toEqual({ id: 'out_1' });
      expect(responding).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith('hi');
    });

    it('retries transient failures on a refreshed space', async () => {
      const { bridge, internals, sleep } = retryingBridge();
      const send = jest.fn().mockRejectedValue(new Error('14 UNAVAILABLE: upstream reset'));
      const freshSend = jest.fn().mockResolvedValue({ id: 'out_2' });
      jest
        .spyOn(internals, 'getSpace')
        .mockResolvedValue({ id: 'space_1', send: freshSend } as PhotonSpace);

      await expect(bridge.sendText({ id: 'space_1', send }, 'hi')).resolves.toEqual({
        id: 'out_2',
      });
      expect(sleep).toHaveBeenCalledWith(750);
      expect(internals.getSpace).toHaveBeenCalledWith('space_1', null);
    });

    it('gives up after three retries', async () => {
      const { bridge, internals, sleep } = retryingBridge();
      const send = jest.fn().mockRejectedValue(new Error('deadline exceeded'));
      jest.spyOn(internals, 'getSpace').mockResolvedValue({ id: 'space_1', send } as PhotonSpace);

      await expect(bridge.sendText({ id: 'space_1', send }, 'hi')).rejects.toThrow(
        'deadline exceeded',
      );
      expect(send).toHaveBeenCalledTimes(4);
      expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([750, 1500, 3000]);
    });

    it('does not retry permanent failures', async () => {
      const { bridge, sleep } = retryingBridge();
      const send = jest.fn().mockRejectedValue(new Error('space not found'));

      await expect(bridge.sendText({ id: 'space_1', send }, 'hi')).rejects.toThrow(
        'space not found',
      );
      expect(send).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    });
  });

  describe('Spectrum signal handlers', () => {
    it('removes the SIGTERM/SIGINT handlers Spectrum adds so Nest owns shutdown', async () => {
      const before = {
        SIGINT: process.listenerCount('SIGINT'),
        SIGTERM: process.listenerCount('SIGTERM'),
      };
      const stop = jest.fn().mockResolvedValue(undefined);
      const bridge = createBridge(CONFIGURED);
      const spectrum = spectrumAddingSignalHandlers(async () => ({ messages: [], stop }));
      stubSpectrum(bridge, spectrum);

      await bridge.getApp();

      expect(spectrum).toHaveBeenCalledTimes(1);
      expect(process.listenerCount('SIGTERM')).toBe(before.SIGTERM);
      expect(process.listenerCount('SIGINT')).toBe(before.SIGINT);

      await bridge.onModuleDestroy();
      expect(stop).toHaveBeenCalledTimes(1);
    });

    it('keeps handlers that were registered before Spectrum started', async () => {
      const existing = jest.fn();
      process.on('SIGTERM', existing);
      try {
        const bridge = createBridge(CONFIGURED);
        stubSpectrum(
          bridge,
          spectrumAddingSignalHandlers(async () => ({ messages: [], stop: jest.fn() })),
        );

        await bridge.getApp();

        expect(process.listeners('SIGTERM')).toContain(existing);
      } finally {
        process.removeListener('SIGTERM', existing);
      }
    });

    it('keeps a SIGTERM-only handler that other code adds while Spectrum starts', async () => {
      const other = jest.fn();
      const bridge = createBridge(CONFIGURED);
      stubSpectrum(
        bridge,
        spectrumAddingSignalHandlers(async () => {
          process.on('SIGTERM', other);
          return { messages: [], stop: jest.fn() };
        }),
      );
      const before = {
        SIGINT: process.listenerCount('SIGINT'),
        SIGTERM: process.listenerCount('SIGTERM'),
      };
      try {
        await bridge.getApp();

        expect(process.listeners('SIGTERM')).toContain(other);
        expect(process.listenerCount('SIGTERM')).toBe(before.SIGTERM + 1);
        expect(process.listenerCount('SIGINT')).toBe(before.SIGINT);
      } finally {
        process.removeListener('SIGTERM', other);
      }
    });

    it('removes the handlers when Spectrum() rejects after adding them', async () => {
      const before = {
        SIGINT: process.listenerCount('SIGINT'),
        SIGTERM: process.listenerCount('SIGTERM'),
      };
      const bridge = createBridge(CONFIGURED);
      stubSpectrum(
        bridge,
        spectrumAddingSignalHandlers(() => Promise.reject(new Error('connect failed'))),
      );

      await expect(bridge.getApp()).rejects.toThrow('connect failed');

      expect(process.listenerCount('SIGTERM')).toBe(before.SIGTERM);
      expect(process.listenerCount('SIGINT')).toBe(before.SIGINT);
    });
  });

  describe('init backoff', () => {
    let now: number;

    beforeEach(() => {
      now = 1_000_000;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('reuses a successful init', async () => {
      const bridge = createBridge(CONFIGURED);
      const app = { messages: [], stop: jest.fn() };
      const spectrum = jest.fn().mockResolvedValue(app);
      stubSpectrum(bridge, spectrum);

      await expect(bridge.getApp()).resolves.toBe(app);
      await expect(bridge.getApp()).resolves.toBe(app);
      expect(spectrum).toHaveBeenCalledTimes(1);
    });

    it('keeps a rejected init for the backoff window instead of retrying', async () => {
      const bridge = createBridge(CONFIGURED);
      const spectrum = jest.fn().mockRejectedValue(new Error('photon down'));
      stubSpectrum(bridge, spectrum);

      await expect(bridge.getApp()).rejects.toThrow('photon down');
      now += INIT_RETRY_BACKOFF_MS - 1;
      await expect(bridge.getApp()).rejects.toThrow('photon down');

      expect(spectrum).toHaveBeenCalledTimes(1);
    });

    it('retries after createApp rejects once the backoff window has passed', async () => {
      const bridge = createBridge(CONFIGURED);
      const app = { messages: [], stop: jest.fn() };
      const spectrum = jest
        .fn()
        .mockRejectedValueOnce(new Error('photon down'))
        .mockResolvedValueOnce(app);
      stubSpectrum(bridge, spectrum);

      await expect(bridge.getApp()).rejects.toThrow('photon down');
      now += INIT_RETRY_BACKOFF_MS;

      await expect(bridge.getApp()).resolves.toBe(app);
      expect(spectrum).toHaveBeenCalledTimes(2);
    });

    it('has nothing to stop on shutdown after a failed init', async () => {
      const bridge = createBridge(CONFIGURED);
      stubSpectrum(bridge, jest.fn().mockRejectedValue(new Error('photon down')));
      const warn = jest.spyOn(
        (bridge as unknown as { logger: { warn: () => void } }).logger,
        'warn',
      );

      await expect(bridge.getApp()).rejects.toThrow('photon down');
      await bridge.onModuleDestroy();

      expect(warn).not.toHaveBeenCalled();
    });

    it('waits 30 to 60 seconds between attempts', () => {
      expect(INIT_RETRY_BACKOFF_MS).toBeGreaterThanOrEqual(30_000);
      expect(INIT_RETRY_BACKOFF_MS).toBeLessThanOrEqual(60_000);
    });
  });

  describe('loadSpectrumModules', () => {
    type BridgeModule = typeof import('./imessage-photon.bridge');

    /** A fresh copy of the bridge module, so each test starts with an empty cache. */
    function freshLoader(): BridgeModule['loadSpectrumModules'] {
      let loader: BridgeModule['loadSpectrumModules'] | undefined;
      jest.isolateModules(() => {
        loader = (jest.requireActual('./imessage-photon.bridge') as BridgeModule)
          .loadSpectrumModules;
      });
      if (!loader) throw new Error('bridge module did not load');
      return loader;
    }

    /** Rejects the first import, then resolves every later one. */
    function importerFailingOnce(): jest.MockedFunction<SpectrumImporter> {
      let calls = 0;
      const importer: SpectrumImporter = <T>(specifier: string): Promise<T> => {
        calls += 1;
        return calls === 1
          ? Promise.reject(new Error(`cannot load ${specifier}`))
          : Promise.resolve({ specifier } as T);
      };
      return jest.fn(importer) as unknown as jest.MockedFunction<SpectrumImporter>;
    }

    it('does not cache a failed import', async () => {
      const load = freshLoader();
      const importer = importerFailingOnce();

      const first = load(importer);
      await expect(first).rejects.toThrow('cannot load @spectrum-ts/core');

      const second = load(importer);
      expect(second).not.toBe(first);
      await expect(second).resolves.toEqual({
        imessage: { specifier: '@spectrum-ts/imessage' },
        spectrum: { specifier: '@spectrum-ts/core' },
      });
    });

    it('shares one in-flight import between callers', async () => {
      const load = freshLoader();
      const importer = importerFailingOnce();

      const first = load(importer);
      const second = load(importer);

      expect(second).toBe(first);
      await expect(first).rejects.toThrow('cannot load @spectrum-ts/core');
      // core and imessage, imported once for both callers.
      expect(importer).toHaveBeenCalledTimes(2);
    });

    it('caches a successful import', async () => {
      const load = freshLoader();
      const importer = importerFailingOnce();
      await expect(load(importer)).rejects.toThrow();

      const loaded = load(importer);
      await expect(loaded).resolves.toBeDefined();
      const callsAfterLoad = importer.mock.calls.length;

      expect(load(importer)).toBe(loaded);
      expect(importer).toHaveBeenCalledTimes(callsAfterLoad);
    });
  });
});
