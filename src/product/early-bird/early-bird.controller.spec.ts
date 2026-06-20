import { Test, TestingModule } from '@nestjs/testing';
import { BadRequestException, HttpStatus } from '@nestjs/common';
import { PUBLIC_KEY } from '@/core/common/decorators/public.decorator';
import { EarlyBirdController } from './early-bird.controller';
import { EarlyBirdService } from './early-bird.service';

describe('EarlyBirdController', () => {
  let controller: EarlyBirdController;
  let earlyBirdService: jest.Mocked<Pick<EarlyBirdService, 'createSignup'>>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [EarlyBirdController],
      providers: [
        {
          provide: EarlyBirdService,
          useValue: {
            createSignup: jest.fn(),
          },
        },
      ],
    }).compile();

    controller = module.get(EarlyBirdController);
    earlyBirdService = module.get(EarlyBirdService);
  });

  it('marks the endpoint as public', () => {
    expect(Reflect.getMetadata(PUBLIC_KEY, EarlyBirdController.prototype.createSignup)).toBe(true);
  });

  it('returns 201 when a new signup is created', async () => {
    earlyBirdService.createSignup.mockResolvedValue('subscribed');
    const response = {
      status: jest.fn(),
    };

    const result = await controller.createSignup(
      {
        email: 'User@Example.com',
        source: 'hero',
        detectedPlatform: 'windows',
        requestedPlatform: 'windows',
      },
      response as never,
    );

    expect(earlyBirdService.createSignup).toHaveBeenCalledWith({
      email: 'user@example.com',
      source: 'hero',
      detectedPlatform: 'windows',
      requestedPlatform: 'windows',
      website: '',
    });
    expect(response.status).toHaveBeenCalledWith(HttpStatus.CREATED);
    expect(result).toEqual({
      success: true,
      status: 'subscribed',
    });
  });

  it('returns 200 when the email is already registered', async () => {
    earlyBirdService.createSignup.mockResolvedValue('already_joined');
    const response = {
      status: jest.fn(),
    };

    const result = await controller.createSignup(
      {
        email: 'existing@example.com',
        source: 'pricing',
        detectedPlatform: 'linux',
        requestedPlatform: 'windows',
      },
      response as never,
    );

    expect(response.status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(result).toEqual({
      success: true,
      status: 'already_joined',
    });
  });

  it('throws BadRequestException for invalid payloads', async () => {
    await expect(
      controller.createSignup(
        {
          email: 'not-an-email',
          source: '',
          detectedPlatform: 'windows',
          requestedPlatform: 'windows',
        },
        {
          status: jest.fn(),
        } as never,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(earlyBirdService.createSignup).not.toHaveBeenCalled();
  });
});
