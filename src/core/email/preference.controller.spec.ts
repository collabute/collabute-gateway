import { PreferenceController } from './preference.controller';
import { signPreferenceToken } from './preference-token';

const SECRET = 'a'.repeat(32);

describe('PreferenceController', () => {
  function makeController(listResult = { preferences: [{ category: 'MEETING_SUMMARY', deliveryMode: 'IMMEDIATE', updatedAt: null }] }) {
    const preferences = {
      list: jest.fn().mockResolvedValue(listResult),
      update: jest.fn().mockResolvedValue(listResult),
    };
    const configService = { get: jest.fn(() => SECRET) };
    const controller = new PreferenceController(preferences as never, configService as never);
    return { controller, preferences };
  }

  it('renders the preferences page for a valid token', async () => {
    const { controller } = makeController();
    const token = await signPreferenceToken('user_1', SECRET);
    const res = { type: jest.fn().mockReturnThis(), send: jest.fn() };

    await controller.getPreferences(token, res as never);

    expect(res.send).toHaveBeenCalledWith(expect.stringContaining('MEETING_SUMMARY'));
  });

  it('renders an error page for an invalid token', async () => {
    const { controller } = makeController();
    const res = { type: jest.fn().mockReturnThis(), send: jest.fn(), status: jest.fn().mockReturnThis() };

    await controller.getPreferences('garbage-token', res as never);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res.send).toHaveBeenCalledWith(expect.stringContaining('invalid'));
  });

  it('updates preferences on POST with a valid token', async () => {
    const { controller, preferences } = makeController();
    const token = await signPreferenceToken('user_1', SECRET);
    const res = { type: jest.fn().mockReturnThis(), send: jest.fn() };

    await controller.updatePreferences(
      { token, updates: [{ category: 'MEETING_SUMMARY', deliveryMode: 'OFF' }] },
      res as never,
    );

    expect(preferences.update).toHaveBeenCalledWith('user_1', [
      { category: 'MEETING_SUMMARY', deliveryMode: 'OFF' },
    ]);
    expect(res.send).toHaveBeenCalledWith(expect.stringContaining('Saved'));
  });

  it('fails closed with 500 when EMAIL_PREFERENCE_TOKEN_SECRET is not configured', async () => {
    const preferences = {
      list: jest.fn().mockResolvedValue({ preferences: [] }),
      update: jest.fn().mockResolvedValue({ preferences: [] }),
    };
    const configService = { get: jest.fn(() => undefined) };
    const controller = new PreferenceController(preferences as never, configService as never);
    const res = { type: jest.fn().mockReturnThis(), send: jest.fn(), status: jest.fn().mockReturnThis() };

    await controller.getPreferences('any-token', res as never);

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.send).toHaveBeenCalledWith('<p>Preference center is not configured.</p>');
  });
});
