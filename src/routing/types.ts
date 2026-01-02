export type ServiceName = 'meeting' | 'task' | 'communication';

export interface ServiceBackend {
  baseUrl: string;
  timeout: number;
  wsEnabled?: boolean;
}

export interface RouteConfig {
  publicRoutes: string[];
  services: {
    meeting: ServiceBackend;
    task: ServiceBackend;
    communication: ServiceBackend;
  };
  routes: Array<{
    pattern: string;
    service: 'meeting' | 'task' | 'communication';
    handlerType?: 'websocket' | 'webhook' | 'file-upload' | 'sse';
  }>;
  specialHandlers: Record<string, string>;
}

export interface RouteMatch {
  isPublic: boolean;
  handlerType: 'standard' | 'websocket' | 'webhook' | 'file-upload' | 'sse';
  service: 'meeting' | 'task' | 'communication';
  backendUrl: string;
  timeout: number;
}
