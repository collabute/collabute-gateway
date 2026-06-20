import { BadRequestException, HttpStatus } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { PUBLIC_KEY } from '@/core/common/decorators/public.decorator';
import { WebsiteSignupsController } from './website-signups.controller';
import { WebsiteSignupsService } from './website-signups.service';

describe('WebsiteSignupsController', () => {
  let controller: WebsiteSignupsController;
  let websiteSignupsService: jest.Mocked<Pick<WebsiteSignupsService, 'createSignup'>>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [WebsiteSignupsController],
      providers: [
        {
          provide: WebsiteSignupsService,
          useValue: {
            createSignup: jest.fn(),
          },
        },
      ],
    }).compile();

    controller = module.get(WebsiteSignupsController);
    websiteSignupsService = module.get(WebsiteSignupsService);
  });

  it('marks the endpoint as public', () => {
    expect(Reflect.getMetadata(PUBLIC_KEY, WebsiteSignupsController.prototype.createSignup)).toBe(
      true,
    );
  });

  it('returns 201 when a new website signup is created', async () => {
    websiteSignupsService.createSignup.mockResolvedValue('created');
    const response = {
      status: jest.fn(),
    };

    const result = await controller.createSignup(
      {
        email: 'User@Example.com',
        source: 'hero',
        detectedPlatform: 'mac',
        requestedPlatform: 'mac',
        pageUrl: 'https://collabute.ai/',
        referrer: '',
      },
      response as never,
    );

    expect(websiteSignupsService.createSignup).toHaveBeenCalledWith({
      email: 'user@example.com',
      source: 'hero',
      detectedPlatform: 'mac',
      requestedPlatform: 'mac',
      pageUrl: 'https://collabute.ai/',
      referrer: '',
      website: '',
    });
    expect(response.status).toHaveBeenCalledWith(HttpStatus.CREATED);
    expect(result).toEqual({
      success: true,
      status: 'created',
    });
  });

  it('returns 200 when an existing signup record is updated', async () => {
    websiteSignupsService.createSignup.mockResolvedValue('updated');
    const response = {
      status: jest.fn(),
    };

    const result = await controller.createSignup(
      {
        email: 'existing@example.com',
        source: 'pricing-monthly',
        detectedPlatform: 'windows',
        requestedPlatform: 'windows',
      },
      response as never,
    );

    expect(response.status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(result).toEqual({
      success: true,
      status: 'updated',
    });
  });

  it('throws BadRequestException for invalid payloads', async () => {
    await expect(
      controller.createSignup(
        {
          email: 'not-an-email',
          source: '',
          detectedPlatform: 'mac',
          requestedPlatform: 'mac',
        },
        {
          status: jest.fn(),
        } as never,
      ),
    ).rejects.toThrow(BadRequestException);
    expect(websiteSignupsService.createSignup).not.toHaveBeenCalled();
  });
});
