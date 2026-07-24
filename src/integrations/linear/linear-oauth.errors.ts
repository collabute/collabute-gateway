import { BadRequestException } from '@nestjs/common';

export const LINEAR_WORKSPACE_ALREADY_CONNECTED_CODE = 'workspace_already_connected';

export class LinearWorkspaceAlreadyConnectedException extends BadRequestException {
  readonly oauthErrorCode = LINEAR_WORKSPACE_ALREADY_CONNECTED_CODE;

  constructor() {
    super('This Linear workspace is already connected to another Collabute workspace.');
  }
}

export function getLinearOAuthErrorCode(error: unknown): string {
  if (error instanceof LinearWorkspaceAlreadyConnectedException) {
    return error.oauthErrorCode;
  }
  return error instanceof Error ? error.message : 'oauth_failed';
}
