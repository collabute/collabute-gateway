import { Module } from '@nestjs/common';
import { SessionModule } from '@/session/session.module';
import { RoutingModule } from '@/routing/routing.module';
import { TeamController } from './team.controller';
import { TeamService } from './team.service';

@Module({
  imports: [SessionModule, RoutingModule],
  controllers: [TeamController],
  providers: [TeamService],
  exports: [TeamService],
})
export class TeamModule {}
