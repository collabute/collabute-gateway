export type ServiceName = 'meeting';

export interface ServiceBackend {
  baseUrl: string;
  timeout: number;
  wsEnabled?: boolean;
}

export interface RouteConfig {
  publicRoutes: string[];
  services: {
    meeting: ServiceBackend;
  };
  routes: Array<{
    pattern: string;
    service: ServiceName;
    handlerType?: 'websocket' | 'webhook' | 'file-upload' | 'sse';
  }>;
  specialHandlers: Record<string, string>;
}

export interface RouteMatch {
  isPublic: boolean;
  handlerType: 'standard' | 'websocket' | 'webhook' | 'file-upload' | 'sse';
  service: ServiceName;
  backendUrl: string;
  timeout: number;
}
