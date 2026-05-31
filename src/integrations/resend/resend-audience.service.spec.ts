import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@/core/config/config.service';
import { ResendAudienceService } from './resend-audience.service';

const createMock = jest.fn();
const updateMock = jest.fn();
const segmentAddMock = jest.fn();

jest.mock('resend', () => ({
  Resend: jest.fn().mockImplementation(() => ({
    contacts: {
      create: createMock,
      update: updateMock,
      segments: {
        add: segmentAddMock,
      },
    },
  })),
}));

describe('ResendAudienceService', () => {
  let service: ResendAudienceService;

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ResendAudienceService,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) => {
              if (key === 'RESEND_API_KEY') return 're_test';
              if (key === 'RESEND_USER_SEGMENT_ID') return 'seg_test';
              return undefined;
            }),
          },
        },
      ],
    }).compile();

    service = module.get<ResendAudienceService>(ResendAudienceService);
  });

  it('creates a contact and adds it to the configured segment', async () => {
    createMock.mockResolvedValue({ data: { id: 'contact_1' }, error: null });
    segmentAddMock.mockResolvedValue({ data: { id: 'seg_test' }, error: null });

    const result = await service.syncUser({
      email: 'Test@Example.com',
      name: 'Test User',
      source: 'jit_provisioning',
    });

    expect(result).toBe(true);
    expect(createMock).toHaveBeenCalledWith({
      email: 'test@example.com',
      firstName: 'Test',
      lastName: 'User',
      unsubscribed: false,
    });
    expect(segmentAddMock).toHaveBeenCalledWith({
      email: 'test@example.com',
      segmentId: 'seg_test',
    });
  });

  it('updates an existing contact when create returns a conflict', async () => {
    createMock.mockResolvedValue({
      data: null,
      error: { statusCode: 409, message: 'Contact already exists' },
    });
    updateMock.mockResolvedValue({ data: { id: 'contact_1' }, error: null });
    segmentAddMock.mockResolvedValue({ data: { id: 'seg_test' }, error: null });

    const result = await service.syncUser({
      email: 'test@example.com',
      name: 'Test User',
      source: 'onboarding',
    });

    expect(result).toBe(true);
    expect(updateMock).toHaveBeenCalledWith({
      email: 'test@example.com',
      firstName: 'Test',
      lastName: 'User',
      unsubscribed: false,
    });
  });
});
