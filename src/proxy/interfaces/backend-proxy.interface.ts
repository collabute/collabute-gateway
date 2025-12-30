import type { ProxyContext } from '../types';

export interface IBackendProxy {
  proxyRequest(context: ProxyContext): Promise<void>;
}

export const BACKEND_PROXY = 'BACKEND_PROXY';
