import { z } from 'zod';

export const mcpMethodSchema = z.enum([
  'initialize',
  'ping',
  'notifications/initialized',
  'tools/list',
  'tools/call',
  'resources/list',
  'resources/templates/list',
  'resources/read',
  'prompts/list',
  'prompts/get',
]);

export const mcpJsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: mcpMethodSchema,
  params: z.record(z.string(), z.unknown()).optional(),
});

export const initializeParamsSchema = z
  .object({
    protocolVersion: z.string().trim().min(1).optional(),
    capabilities: z.record(z.string(), z.unknown()).optional(),
    clientInfo: z
      .object({
        name: z.string().trim().min(1).optional(),
        version: z.string().trim().min(1).optional(),
      })
      .optional(),
  })
  .optional();

export const toolsCallParamsSchema = z.object({
  name: z.string().trim().min(1),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

export const resourcesReadParamsSchema = z.object({
  uri: z.string().trim().min(1),
});

export const promptsGetParamsSchema = z.object({
  name: z.string().trim().min(1),
  arguments: z.record(z.string(), z.unknown()).optional(),
});
