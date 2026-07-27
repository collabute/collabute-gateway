import { NotionApiService } from './notion-api.service';
import { NotionObjectNotFoundError, NotionNotConnectedError } from './notion.types';
import type { NotionMarkdownService } from './notion-markdown.service';
import type { NotionOauthService } from './notion-oauth.service';

describe('NotionApiService request error classification', () => {
  const oauthMock = {
    getDecryptedToken: jest.fn(),
    handleRevokedToken: jest.fn(),
  } as unknown as jest.Mocked<NotionOauthService>;
  const markdownMock = {} as unknown as NotionMarkdownService;

  let service: NotionApiService;
  const fetchMock = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    (oauthMock.getDecryptedToken as jest.Mock).mockResolvedValue('token');
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('throws NotionObjectNotFoundError on a 404 object_not_found so callers can degrade gracefully', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 404,
      headers: new Map(),
      json: async () => ({
        code: 'object_not_found',
        message: 'Could not find database with ID: abc.',
      }),
    });

    await expect(service.getDataSource('user-1', { databaseId: 'abc' })).rejects.toBeInstanceOf(
      NotionObjectNotFoundError,
    );
  });

  it('still throws a generic Error for unexpected failures', async () => {
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      headers: new Map(),
      json: async () => ({ code: 'internal_server_error', message: 'boom' }),
    });

    const error = await service
      .getDataSource('user-1', { databaseId: 'abc' })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(NotionObjectNotFoundError);
    expect(error).not.toBeInstanceOf(NotionNotConnectedError);
  });

  beforeAll(() => {
    service = new NotionApiService(oauthMock, markdownMock);
  });
});
