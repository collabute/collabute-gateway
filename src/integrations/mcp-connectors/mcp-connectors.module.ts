import { Module } from '@nestjs/common';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { MCP_CONNECTOR_PROVIDERS } from './mcp-connector-providers';
import { McpConnectorToolsService } from './mcp-connector-tools.service';
import { McpConnectorsController } from './mcp-connectors.controller';
import { MCP_CONNECTOR_PROVIDER_LIST, McpConnectorsService } from './mcp-connectors.service';

@Module({
  controllers: [McpConnectorsController],
  providers: [
    TokenEncryptionService,
    { provide: MCP_CONNECTOR_PROVIDER_LIST, useValue: MCP_CONNECTOR_PROVIDERS },
    McpConnectorsService,
    McpConnectorToolsService,
  ],
  exports: [McpConnectorsService, McpConnectorToolsService],
})
export class McpConnectorsModule {}
