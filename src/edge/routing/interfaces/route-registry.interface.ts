import type { RouteMatch } from '../types';

export interface IRouteRegistry {
  isPublicRoute(path: string): boolean;
  getRouteMatch(path: string): RouteMatch;
  getBackendUrl(): string;
  getBackendTimeout(): number;
}

export const ROUTE_REGISTRY = 'ROUTE_REGISTRY';
