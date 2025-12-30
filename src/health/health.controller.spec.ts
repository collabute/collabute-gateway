import { Test, TestingModule } from '@nestjs/testing';
import { HealthController } from './health.controller';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/config/config.service';

describe('HealthController', () => {
  let controller: HealthController;
  let drizzleService: jest.Mocked<DrizzleService>;
  let configService: jest.Mocked<ConfigService>;

  beforeEach(async () => {
    const mockDb = {
      execute: jest.fn(),
    };

    const mockDrizzleService = {
      db: mockDb,
    };

    const mockConfigService = {
      get: jest.fn((key: string) => {
        if (key === 'BACKEND_URL') return 'http://localhost:3000';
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
    configService = module.get(ConfigService);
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

  describe('gatewayHealth', () => {
    it('should return healthy when all checks pass', async () => {
      (drizzleService.db.execute as jest.Mock).mockResolvedValue({});

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
      }) as never;

      const result = await controller.gatewayHealth();

      expect(result.status).toBe('healthy');
      expect(result.checks.database).toBe('healthy');
      expect(result.checks.backend).toBe('healthy');
      expect(result).toHaveProperty('timestamp');
      expect(result).toHaveProperty('uptime');
    });

    it('should return unhealthy when database check fails', async () => {
      (drizzleService.db.execute as jest.Mock).mockRejectedValue(new Error('DB Error'));

      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
      }) as never;

      const result = await controller.gatewayHealth();

      expect(result.status).toBe('unhealthy');
      expect(result.checks.database).toBe('unhealthy');
      expect(result.checks.backend).toBe('healthy');
    });

    it('should return unhealthy when backend check fails', async () => {
      (drizzleService.db.execute as jest.Mock).mockResolvedValue({});

      global.fetch = jest.fn().mockRejectedValue(new Error('Backend Error')) as never;

      const result = await controller.gatewayHealth();

      expect(result.status).toBe('unhealthy');
      expect(result.checks.database).toBe('healthy');
      expect(result.checks.backend).toBe('unhealthy');
    });

    it('should return unhealthy when backend returns non-ok status', async () => {
      (drizzleService.db.execute as jest.Mock).mockResolvedValue({});

      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
      }) as never;

      const result = await controller.gatewayHealth();

      expect(result.status).toBe('unhealthy');
      expect(result.checks.backend).toBe('unhealthy');
    });

    it('should return unhealthy when all checks fail', async () => {
      (drizzleService.db.execute as jest.Mock).mockRejectedValue(new Error('DB Error'));
      global.fetch = jest.fn().mockRejectedValue(new Error('Backend Error')) as never;

      const result = await controller.gatewayHealth();

      expect(result.status).toBe('unhealthy');
      expect(result.checks.database).toBe('unhealthy');
      expect(result.checks.backend).toBe('unhealthy');
    });
  });
});
