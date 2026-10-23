import { DocumentsModule } from '@/product/documents/documents.module';
import { Module } from '@nestjs/common';
import { HttpProxyService } from './services/http-proxy.service';
import { WebSocketProxyService } from './services/websocket-proxy.service';
import { BACKEND_PROXY } from './interfaces/backend-proxy.interface';
import { RoutingModule } from '@/edge/routing/routing.module';
import { ConfigModule } from '@/core/config/config.module';
import { RetrievalModule } from '@/intelligence/retrieval/retrieval.module';
import { SessionModule } from '@/identity/session/session.module';
import { BrowserCompanionModule } from '@/product/browser-companion/browser-companion.module';

@Module({
  imports: [
    DocumentsModule,
    ConfigModule,
    RoutingModule,
    RetrievalModule,
    SessionModule,
    BrowserCompanionModule,
  ],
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
