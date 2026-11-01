import { BadRequestException, Body, Controller, HttpStatus, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { createWebsiteSignupSchema } from './website-signups.types';
import { WebsiteSignupsService } from './website-signups.service';

@Controller('api/website-signups')
export class WebsiteSignupsController {
  constructor(private readonly websiteSignupsService: WebsiteSignupsService) {}

  @Post()
  @Public()
  async createSignup(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const parsed = createWebsiteSignupSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    const status = await this.websiteSignupsService.createSignup(parsed.data);
    response.status(status === 'created' ? HttpStatus.CREATED : HttpStatus.OK);

    return {
      success: true,
      status,
    };
  }
}
