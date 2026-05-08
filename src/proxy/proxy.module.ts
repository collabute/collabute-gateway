import { Module } from '@nestjs/common';
import { HttpProxyService } from './services/http-proxy.service';
import { WebSocketProxyService } from './services/websocket-proxy.service';
import { BACKEND_PROXY } from './interfaces/backend-proxy.interface';
import { RoutingModule } from '@/routing/routing.module';
import { ConfigModule } from '@/config/config.module';
import { RetrievalModule } from '@/modules/retrieval/retrieval.module';
import { SessionModule } from '@/session/session.module';

@Module({
  imports: [ConfigModule, RoutingModule, RetrievalModule, SessionModule],
  providers: [
    {
      provide: BACKEND_PROXY,
      useClass: HttpProxyService,
    },
    WebSocketProxyService,
  ],
  exports: [BACKEND_PROXY, WebSocketProxyService],
})
export class ProxyModule {}
