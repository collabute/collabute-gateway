import { GatewayExceptionFilter } from './gateway-exception.filter';
import { HttpException, HttpStatus, NotFoundException, BadRequestException } from '@nestjs/common';
import type { ArgumentsHost } from '@nestjs/common';
import { z } from 'zod';

describe('GatewayExceptionFilter', () => {
  let filter: GatewayExceptionFilter;
  let mockResponse: {
    status: jest.Mock;
    json: jest.Mock;
    setHeader: jest.Mock;
  };
  let mockRequest: {
    url: string;
    method: string;
    headers: Record<string, string>;
  };

  beforeEach(() => {
    filter = new GatewayExceptionFilter();
    mockResponse = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn(),
      setHeader: jest.fn(),
    };
    mockRequest = {
      url: '/api/test',
      method: 'GET',
      headers: {
        'x-request-id': 'req_test_123',
      },
    };
  });

  const createMockHost = (): ArgumentsHost =>
    ({
      switchToHttp: () => ({
        getResponse: () => mockResponse,
        getRequest: () => mockRequest,
      }),
    }) as never;

  it('should be defined', () => {
    expect(filter).toBeDefined();
  });

  it('should catch HttpException and format error response', () => {
    const exception = new NotFoundException('Resource not found');
    const host = createMockHost();

    filter.catch(exception, host);

    expect(mockResponse.status).toHaveBeenCalledWith(404);
    expect(mockResponse.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: 'NOT_FOUND',
        message: 'Resource not found',
      },
      requestId: 'req_test_123',
      timestamp: expect.any(String),
      path: '/api/test',
    });
  });

  it('should handle BadRequestException', () => {
    const exception = new BadRequestException('Invalid input');
    const host = createMockHost();

    filter.catch(exception, host);

    expect(mockResponse.status).toHaveBeenCalledWith(400);
    expect(mockResponse.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: 'BAD_REQUEST',
        message: 'Invalid input',
      },
      requestId: 'req_test_123',
      timestamp: expect.any(String),
      path: '/api/test',
    });
  });

  it('turns a zod issue list into a readable message', () => {
    const parsed = z.object({ displayName: z.string().max(3) }).safeParse({ displayName: 'Cursor' });
    if (parsed.success) throw new Error('expected a validation failure');

    filter.catch(new BadRequestException(parsed.error.issues), createMockHost());

    expect(mockResponse.status).toHaveBeenCalledWith(400);
    const body = mockResponse.json.mock.calls[0][0] as { error: { message: string } };
    expect(body.error.message).toMatch(/^displayName: /);
    expect(body.error.message).not.toBe('Bad Request Exception');
  });

  it('treats a thrown ZodError as bad input, not a server error', () => {
    let error: unknown;
    try {
      z.object({ apiKey: z.string().min(1) }).parse({ apiKey: '' });
    } catch (caught) {
      error = caught;
    }

    filter.catch(error, createMockHost());

    expect(mockResponse.status).toHaveBeenCalledWith(400);
    const body = mockResponse.json.mock.calls[0][0] as { error: { code: string; message: string } };
    expect(body.error.code).toBe('BAD_REQUEST');
    expect(body.error.message).toMatch(/^apiKey: /);
  });

  it('should handle generic Error as internal server error', () => {
    const exception = new Error('Something went wrong');
    const host = createMockHost();

    filter.catch(exception, host);

    expect(mockResponse.status).toHaveBeenCalledWith(500);
    expect(mockResponse.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      },
      requestId: 'req_test_123',
      timestamp: expect.any(String),
      path: '/api/test',
    });
  });

  it('should sanitize 5xx HttpException messages and details', () => {
    const exception = new HttpException(
      {
        message: 'duplicate key value violates unique constraint "users_email_key"',
        details: { table: 'users', sql: 'insert into users values (...)' },
      },
      HttpStatus.INTERNAL_SERVER_ERROR,
    );
    const host = createMockHost();

    filter.catch(exception, host);

    expect(mockResponse.status).toHaveBeenCalledWith(500);
    expect(mockResponse.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
        details: undefined,
      },
      requestId: 'req_test_123',
      timestamp: expect.any(String),
      path: '/api/test',
    });
  });

  it('should handle unknown exceptions', () => {
    const exception = 'string error';
    const host = createMockHost();

    filter.catch(exception, host);

    expect(mockResponse.status).toHaveBeenCalledWith(500);
    expect(mockResponse.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: 'INTERNAL_SERVER_ERROR',
        message: 'An unexpected error occurred',
      },
      requestId: 'req_test_123',
      timestamp: expect.any(String),
      path: '/api/test',
    });
  });

  it('should include details from HttpException response', () => {
    const exception = new HttpException(
      {
        message: 'Validation failed',
        details: { field: ['error1', 'error2'] },
      },
      HttpStatus.BAD_REQUEST,
    );
    const host = createMockHost();

    filter.catch(exception, host);

    expect(mockResponse.json).toHaveBeenCalledWith({
      success: false,
      error: {
        code: 'BAD_REQUEST',
        message: 'Validation failed',
        details: { field: ['error1', 'error2'] },
      },
      requestId: 'req_test_123',
      timestamp: expect.any(String),
      path: '/api/test',
    });
  });

  it('should map common HTTP status codes to error codes', () => {
    const testCases = [
      { status: 400, code: 'BAD_REQUEST' },
      { status: 401, code: 'UNAUTHORIZED' },
      { status: 403, code: 'FORBIDDEN' },
      { status: 404, code: 'NOT_FOUND' },
      { status: 409, code: 'CONFLICT' },
      { status: 429, code: 'TOO_MANY_REQUESTS' },
      { status: 500, code: 'INTERNAL_SERVER_ERROR' },
      { status: 502, code: 'BAD_GATEWAY' },
      { status: 503, code: 'SERVICE_UNAVAILABLE' },
      { status: 504, code: 'GATEWAY_TIMEOUT' },
    ];

    testCases.forEach(({ status, code }) => {
      const exception = new HttpException('Test error', status);
      const host = createMockHost();

      filter.catch(exception, host);

      expect(mockResponse.json).toHaveBeenCalledWith(
        expect.objectContaining({
          error: expect.objectContaining({
            code,
          }),
        }),
      );
    });
  });

  it('should passthrough OAuth error payloads for MCP OAuth routes', () => {
    mockRequest.url = '/api/mcp/oauth/token';
    const exception = new HttpException(
      {
        error: 'invalid_grant',
        error_description: 'Invalid refresh token',
      },
      HttpStatus.BAD_REQUEST,
    );
    const host = createMockHost();

    filter.catch(exception, host);

    expect(mockResponse.status).toHaveBeenCalledWith(400);
    expect(mockResponse.json).toHaveBeenCalledWith({
      error: 'invalid_grant',
      error_description: 'Invalid refresh token',
    });
  });

  it('should passthrough OAuth error payloads for MCP main route', () => {
    mockRequest.url = '/api/mcp';
    const exception = new HttpException(
      {
        error: 'invalid_token',
        error_description: 'Missing bearer token',
      },
      HttpStatus.UNAUTHORIZED,
    );
    const host = createMockHost();

    filter.catch(exception, host);

    expect(mockResponse.status).toHaveBeenCalledWith(401);
    expect(mockResponse.json).toHaveBeenCalledWith({
      error: 'invalid_token',
      error_description: 'Missing bearer token',
    });
  });

  it('should passthrough JSON-RPC envelopes for MCP main route', () => {
    mockRequest.url = '/api/mcp';
    const exception = new HttpException(
      {
        jsonrpc: '2.0',
        id: null,
        error: {
          code: -32600,
          message: 'Invalid JSON-RPC request',
        },
      },
      HttpStatus.BAD_REQUEST,
    );
    const host = createMockHost();

    filter.catch(exception, host);

    expect(mockResponse.status).toHaveBeenCalledWith(400);
    expect(mockResponse.json).toHaveBeenCalledWith({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32600,
        message: 'Invalid JSON-RPC request',
      },
    });
  });

  it('should keep default wrapper for non-MCP OAuth routes', () => {
    mockRequest.url = '/api/not-mcp';
    const exception = new HttpException(
      {
        error: 'invalid_grant',
        error_description: 'Invalid refresh token',
      },
      HttpStatus.BAD_REQUEST,
    );
    const host = createMockHost();

    filter.catch(exception, host);

    expect(mockResponse.status).toHaveBeenCalledWith(400);
    expect(mockResponse.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        error: {
          code: 'BAD_REQUEST',
          message: 'Http Exception',
          details: undefined,
        },
        path: '/api/not-mcp',
      }),
    );
  });
});
