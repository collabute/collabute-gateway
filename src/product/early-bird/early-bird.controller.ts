import { BadRequestException, Body, Controller, HttpStatus, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { EarlyBirdService } from './early-bird.service';
import { createEarlyBirdSignupSchema } from './early-bird.types';

@Controller('api/early-bird')
export class EarlyBirdController {
  constructor(private readonly earlyBirdService: EarlyBirdService) {}

  @Post()
  @Public()
  async createSignup(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const parsed = createEarlyBirdSignupSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }

    const status = await this.earlyBirdService.createSignup(parsed.data);
    response.status(status === 'subscribed' ? HttpStatus.CREATED : HttpStatus.OK);

    return {
      success: true,
      status,
    };
  }
}
