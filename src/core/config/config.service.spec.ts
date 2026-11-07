import { ConfigService } from './config.service';

/** Every variable the config schema requires; each test sets what it checks. */
function setRequiredEnv() {
  process.env.DATABASE_URL = 'postgresql://localhost/test';
  process.env.WORKOS_API_KEY = 'test-key';
  process.env.WORKOS_CLIENT_ID = 'test-client-id';
  process.env.WORKOS_COOKIE_PASSWORD = 'a'.repeat(32);
  process.env.WORKOS_WEBHOOK_SECRET = 'whsec_test';
  process.env.WORKOS_ACTIONS_SECRET = 'actions-secret';
  process.env.ENCRYPTION_KEY = 'b'.repeat(32);
}

describe('ConfigService', () => {
  let originalEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    originalEnv = process.env;
    process.env = { ...originalEnv };
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  it('should be defined', () => {
    setRequiredEnv();

    const service = new ConfigService();
    expect(service).toBeDefined();
  });

  it('should load configuration from environment', () => {
    process.env.NODE_ENV = 'production';
    process.env.PORT = '8080';
    setRequiredEnv();
    process.env.BACKEND_URL = 'http://localhost:3000';
    process.env.INTERNAL_SERVICE_KEY = 'c'.repeat(32); // required in production

    const service = new ConfigService();

    expect(service.get('NODE_ENV')).toBe('production');
    expect(service.get('PORT')).toBe(8080);
    expect(service.get('DATABASE_URL')).toBe('postgresql://localhost/test');
    expect(service.get('BACKEND_URL')).toBe('http://localhost:3000');
  });

  it('should use default values', () => {
    // Jest sets NODE_ENV=test; defaults only apply when it is unset. The
    // machine running the tests may set the others (a sandbox sets PORT).
    for (const key of ['NODE_ENV', 'PORT', 'BACKEND_URL', 'LOG_LEVEL']) delete process.env[key];
    setRequiredEnv();

    const service = new ConfigService();

    expect(service.get('NODE_ENV')).toBe('development');
    expect(service.get('PORT')).toBe(8080);
    expect(service.get('BACKEND_URL')).toBe('http://localhost:3000');
    expect(service.get('LOG_LEVEL')).toBe('info');
  });

  it('should throw error for missing required fields', () => {
    process.env.DATABASE_URL = '';

    expect(() => new ConfigService()).toThrow('Configuration validation failed');
  });

  it('should throw error for invalid cookie password length', () => {
    setRequiredEnv();
    process.env.WORKOS_COOKIE_PASSWORD = 'short';

    expect(() => new ConfigService()).toThrow('Configuration validation failed');
  });

  it('should have correct environment helpers', () => {
    setRequiredEnv();
    process.env.NODE_ENV = 'development';

    const service = new ConfigService();

    expect(service.isDevelopment).toBe(true);
    expect(service.isProduction).toBe(false);
    expect(service.isTest).toBe(false);
  });

  it('should transform PORT to number', () => {
    setRequiredEnv();
    process.env.PORT = '9000';

    const service = new ConfigService();

    expect(service.get('PORT')).toBe(9000);
    expect(typeof service.get('PORT')).toBe('number');
  });

  it('should transform BACKEND_TIMEOUT to number', () => {
    setRequiredEnv();
    process.env.BACKEND_TIMEOUT = '60000';

    const service = new ConfigService();

    expect(service.get('BACKEND_TIMEOUT')).toBe(60000);
    expect(typeof service.get('BACKEND_TIMEOUT')).toBe('number');
  });

  it('leaves EMAIL_FROM_ADDRESS unset and defaults EMAIL_FROM_NAME when not set', () => {
    setRequiredEnv();
    delete process.env.EMAIL_FROM_ADDRESS;
    delete process.env.EMAIL_FROM_NAME;
    delete process.env.SIGNUP_NOTIFY_EMAIL;

    const service = new ConfigService();

    expect(service.get('EMAIL_FROM_ADDRESS')).toBeUndefined();
    expect(service.get('EMAIL_FROM_NAME')).toBe('Collabute AI');
    expect(service.get('SIGNUP_NOTIFY_EMAIL')).toBe('behrooz@collabute.com');
  });

  it('rejects an EMAIL_PREFERENCE_TOKEN_SECRET shorter than 32 characters', () => {
    setRequiredEnv();
    process.env.EMAIL_PREFERENCE_TOKEN_SECRET = 'too-short';

    expect(() => new ConfigService()).toThrow('Configuration validation failed');
  });
});
