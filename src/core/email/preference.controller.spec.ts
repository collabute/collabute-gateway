import { PreferenceController } from './preference.controller';
import { signPreferenceToken } from './preference-token';

const SECRET = 'a'.repeat(32);

describe('PreferenceController', () => {
  function makeController(listResult = { preferences: [{ category: 'MEETING_SUMMARY', deliveryMode: 'IMMEDIATE', updatedAt: null }] }) {
    const preferences = {
      list: jest.fn().mockResolvedValue(listResult),
      update: jest.fn().mockResolvedValue(listResult),
      resolveLinkUserId: jest.fn(async (id: string) => (id === 'workos_legacy' ? 'user_legacy' : id)),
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

  it('updates preferences on POST with a valid token using the flat form-urlencoded body shape', async () => {
    const { controller, preferences } = makeController();
    const token = await signPreferenceToken('user_1', SECRET);
    const res = { type: jest.fn().mockReturnThis(), send: jest.fn() };

    // This is the shape a native <form method="POST"> submit actually delivers:
    // a flat object with one deliveryMode_<CATEGORY> key per radio group, not
    // the old { token, updates: [...] } JSON array shape.
    await controller.updatePreferences(
      { token, deliveryMode_MEETING_SUMMARY: 'OFF' },
      res as never,
    );

    expect(preferences.update).toHaveBeenCalledWith('user_1', [
      { category: 'MEETING_SUMMARY', deliveryMode: 'OFF' },
    ]);
    expect(res.send).toHaveBeenCalledWith(expect.stringContaining('Saved'));
  });

  it('turns product emails off on a one-click unsubscribe with the token in the query string', async () => {
    const { controller, preferences } = makeController();
    const token = await signPreferenceToken('user_1', SECRET);
    const res = { type: jest.fn().mockReturnThis(), send: jest.fn() };

    await controller.updatePreferences({ 'List-Unsubscribe': 'One-Click' } as never, res as never, token);

    expect(preferences.update).toHaveBeenCalledWith('user_1', [
      { category: 'PRODUCT_TIPS', deliveryMode: 'OFF' },
    ]);
    expect(res.send).toHaveBeenCalledWith('Unsubscribed.');
  });

  it('maps a WorkOS user id in the token to the linked user', async () => {
    const { controller, preferences } = makeController();
    const token = await signPreferenceToken('workos_legacy', SECRET);
    const res = { type: jest.fn().mockReturnThis(), send: jest.fn() };

    await controller.updatePreferences({ 'List-Unsubscribe': 'One-Click' } as never, res as never, token);

    expect(preferences.update).toHaveBeenCalledWith('user_legacy', [
      { category: 'PRODUCT_TIPS', deliveryMode: 'OFF' },
    ]);
  });

  it('ignores unexpected/garbage keys in the form body instead of crashing', async () => {
    const { controller, preferences } = makeController();
    const token = await signPreferenceToken('user_1', SECRET);
    const res = { type: jest.fn().mockReturnThis(), send: jest.fn() };

    await controller.updatePreferences(
      {
        token,
        deliveryMode_MEETING_SUMMARY: 'OFF',
        // Not a real category -- should be dropped, not passed through to the service.
        deliveryMode_NOT_A_REAL_CATEGORY: 'OFF',
        // Unrelated field that a browser/extension might tack on.
        somethingElse: 'whatever',
      } as never,
      res as never,
    );

    expect(preferences.update).toHaveBeenCalledWith('user_1', [
      { category: 'MEETING_SUMMARY', deliveryMode: 'OFF' },
    ]);
    expect(res.send).toHaveBeenCalledWith(expect.stringContaining('Saved'));
  });

  it('renders the token as a real hidden form field and includes a submit button', async () => {
    const { controller } = makeController();
    const token = await signPreferenceToken('user_1', SECRET);
    const res = { type: jest.fn().mockReturnThis(), send: jest.fn() };

    await controller.getPreferences(token, res as never);

    const html = res.send.mock.calls[0][0] as string;
    expect(html).toContain(`<input type="hidden" name="token" value="${token}" />`);
    expect(html).toContain('<button type="submit">');
    // The token must no longer live only in a non-submitted data-token attribute.
    expect(html).not.toContain('data-token');
  });

  it('full round trip: GET renders the current value checked, then POSTing a changed value updates it', async () => {
    const { controller, preferences } = makeController({
      preferences: [{ category: 'MEETING_SUMMARY', deliveryMode: 'IMMEDIATE', updatedAt: null }],
    });
    const token = await signPreferenceToken('user_1', SECRET);
    const getRes = { type: jest.fn().mockReturnThis(), send: jest.fn() };

    await controller.getPreferences(token, getRes as never);
    const html = getRes.send.mock.calls[0][0] as string;

    // The GET page reflects IMMEDIATE as checked and OFF as not checked.
    expect(html).toMatch(
      /<input type="radio" name="deliveryMode_MEETING_SUMMARY" value="IMMEDIATE" checked \/>/,
    );
    expect(html).toMatch(
      /<input type="radio" name="deliveryMode_MEETING_SUMMARY" value="OFF" {2}\/>/,
    );

    // Simulate the user flipping the radio to OFF and submitting the form natively,
    // which arrives as the flat form-urlencoded body shape.
    const postRes = { type: jest.fn().mockReturnThis(), send: jest.fn() };
    await controller.updatePreferences(
      { token, deliveryMode_MEETING_SUMMARY: 'OFF' },
      postRes as never,
    );

    expect(preferences.update).toHaveBeenCalledWith('user_1', [
      { category: 'MEETING_SUMMARY', deliveryMode: 'OFF' },
    ]);
    expect(postRes.send).toHaveBeenCalledWith(expect.stringContaining('Saved'));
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
