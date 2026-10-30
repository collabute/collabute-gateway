import type { ConfigService } from '@/core/config/config.service';
import { ImessagePhotonBridge, type PhotonSpace } from './imessage-photon.bridge';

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
});
