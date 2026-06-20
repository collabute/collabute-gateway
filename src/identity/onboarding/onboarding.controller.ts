import { Controller, Post, Body, BadRequestException, ForbiddenException } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { OnboardingService } from './onboarding.service';
import {
  completeOnboardingSchema,
  type CompleteOnboardingDto,
} from './dto/complete-onboarding.dto';
import {
  completePersonalOnboardingSchema,
  type CompletePersonalOnboardingDto,
} from './dto/complete-personal-onboarding.dto';

@Controller('api/onboarding')
export class OnboardingController {
  constructor(private readonly onboardingService: OnboardingService) {}

  @Post('complete')
  async completeOnboarding(@CurrentUser() user: RequestUser, @Body() body: CompleteOnboardingDto) {
    const parsed = completeOnboardingSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    return this.onboardingService.completeOnboarding(
      user.id,
      user.activeOrganizationId,
      parsed.data,
      { email: user.email, name: user.name, image: user.image },
    );
  }

  @Post('complete-personal')
  async completePersonalOnboarding(
    @CurrentUser() user: RequestUser,
    @Body() body: CompletePersonalOnboardingDto,
  ) {
    const parsed = completePersonalOnboardingSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new ForbiddenException('Organization required for personal onboarding');
    }

    return this.onboardingService.completePersonalOnboarding(user.id, organizationId, parsed.data);
  }

  @Post('skip')
  async skipOnboarding(@CurrentUser() user: RequestUser) {
    return this.onboardingService.skipOnboarding(user.id, user.activeOrganizationId, {
      email: user.email,
      name: user.name,
      image: user.image,
    });
  }
}
