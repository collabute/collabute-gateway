import { Test, TestingModule } from '@nestjs/testing';
import { SessionExtractionService } from './session-extraction.service';
import type { Request } from 'express';

describe('SessionExtractionService', () => {
  let service: SessionExtractionService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [SessionExtractionService],
    }).compile();

    service = module.get<SessionExtractionService>(SessionExtractionService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  it('should extract session from cookie', () => {
    const request = {
      cookies: { 'wos-session': 'test-token' },
      headers: {},
    } as unknown as Request;

    const token = service.extractSessionToken(request);
    expect(token).toBe('test-token');
  });

  it('should extract session from Bearer token', () => {
    const request = {
      cookies: {},
      headers: { authorization: 'Bearer test-bearer-token' },
    } as unknown as Request;

    const token = service.extractSessionToken(request);
    expect(token).toBe('test-bearer-token');
  });

  it('should prioritize cookie over Bearer token', () => {
    const request = {
      cookies: { 'wos-session': 'cookie-token' },
      headers: { authorization: 'Bearer bearer-token' },
    } as unknown as Request;

    const token = service.extractSessionToken(request);
    expect(token).toBe('cookie-token');
  });

  it('should return undefined when no token present', () => {
    const request = {
      cookies: {},
      headers: {},
    } as unknown as Request;

    const token = service.extractSessionToken(request);
    expect(token).toBeUndefined();
  });

  it('should return undefined when authorization header is malformed', () => {
    const request = {
      cookies: {},
      headers: { authorization: 'Basic test-token' },
    } as unknown as Request;

    const token = service.extractSessionToken(request);
    expect(token).toBeUndefined();
  });
});
