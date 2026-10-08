import { BadRequestException, Body, Controller, HttpStatus, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '@/core/common/decorators/public.decorator';
import { StartupGrantsService } from './startup-grants.service';
import { createStartupGrantSchema } from './startup-grants.types';

@Controller('api/startup-grants')
export class StartupGrantsController {
  constructor(private readonly startupGrantsService: StartupGrantsService) {}

  @Post()
  @Public()
  async createApplication(@Body() body: unknown, @Res({ passthrough: true }) response: Response) {
    const parsed = createStartupGrantSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    await this.startupGrantsService.createApplication(parsed.data);
    response.status(HttpStatus.CREATED);

    return { success: true };
  }
}
