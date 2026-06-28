import { Test, TestingModule } from '@nestjs/testing';
import { HealthController } from './health.controller';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';

describe('HealthController', () => {
  let controller: HealthController;
  let drizzleService: jest.Mocked<DrizzleService>;

  beforeEach(async () => {
    const mockDb = {
      execute: jest.fn(),
    };

    const mockDrizzleService = {
      db: mockDb,
    };

    const mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'MEETING_SERVICE_URL') return 'http://localhost:3001';
        if (key === 'TASK_SERVICE_URL') return 'http://localhost:3004';
        if (key === 'COMMUNICATION_SERVICE_URL') return 'http://localhost:3003';
        return '';
      }),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        {
          provide: DrizzleService,
          useValue: mockDrizzleService,
        },
        {
          provide: ConfigService,
          useValue: mockConfigService,
        },
      ],
    }).compile();

    controller = module.get<HealthController>(HealthController);
    drizzleService = module.get(DrizzleService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  describe('simpleHealth', () => {
    it('should return ok status', () => {
      const result = controller.simpleHealth();
      expect(result).toEqual({ status: 'ok' });
    });
  });

  describe('simpleHealthAlias', () => {
    it('should return ok status', () => {
      const result = controller.simpleHealthAlias();
      expect(result).toEqual({ status: 'ok' });
    });
  });

  describe('gatewayHealth', () => {
    it('should return healthy when all checks pass', async () => {
      (drizzleService.db.execute as jest.Mock).mockResolvedValue({});

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
      }) as never;

      const result = await controller.gatewayHealth();

      expect(result.status).toBe('healthy');
      expect(result.checks.database).toBe('healthy');
      expect(result.checks.services.meeting).toBe('healthy');
      expect(result.checks.services.task).toBe('healthy');
      expect(result.checks.services.communication).toBe('healthy');
      expect(result).toHaveProperty('timestamp');
      // Public payload is intentionally minimal — no build/runtime fingerprint.
      expect(result).not.toHaveProperty('uptime');
      expect(result).not.toHaveProperty('version');
    });

    it('should return unhealthy when database check fails', async () => {
      (drizzleService.db.execute as jest.Mock).mockRejectedValue(new Error('DB Error'));

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
      }) as never;

      const result = await controller.gatewayHealth();

      expect(result.status).toBe('unhealthy');
      expect(result.checks.database).toBe('unhealthy');
    });

    it('should return degraded when a service check fails', async () => {
      (drizzleService.db.execute as jest.Mock).mockResolvedValue({});

      global.fetch = jest.fn().mockImplementation((url: string) => {
        if (url.includes('3001')) {
          return Promise.reject(new Error('Service Error'));
        }
        return Promise.resolve({ ok: true });
      }) as never;

      const result = await controller.gatewayHealth();

      expect(result.status).toBe('degraded');
      expect(result.checks.database).toBe('healthy');
      expect(result.checks.services.meeting).toBe('unhealthy');
      expect(result.checks.services.task).toBe('healthy');
    });

    it('should return unhealthy when all checks fail', async () => {
      (drizzleService.db.execute as jest.Mock).mockRejectedValue(new Error('DB Error'));
      global.fetch = jest.fn().mockRejectedValue(new Error('Service Error')) as never;

      const result = await controller.gatewayHealth();

      expect(result.status).toBe('unhealthy');
      expect(result.checks.database).toBe('unhealthy');
      expect(result.checks.services.meeting).toBe('unhealthy');
      expect(result.checks.services.task).toBe('unhealthy');
      expect(result.checks.services.communication).toBe('unhealthy');
    });
  });
});
