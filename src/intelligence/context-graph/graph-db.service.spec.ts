import { readFileSync } from 'fs';
import neo4j from 'neo4j-driver';
import type { ConfigService } from '@/core/config/config.service';
import { GraphDbService } from './graph-db.service';

describe('GraphDbService vector search queries', () => {
  it('adds a WITH boundary after a procedure YIELD so Memgraph accepts filtering', () => {
    const service = new GraphDbService({ get: jest.fn() } as unknown as ConfigService);

    expect(service.vectorSearchClause('meeting_embedding', 'meeting', 'score')).toBe(
      "CALL vector_search.search('meeting_embedding', $k, $embedding)\n" +
        '      YIELD node AS meeting, similarity AS score\n' +
        '      WITH *',
    );
  });
});

describe('GraphDbService Bolt TLS', () => {
  const pem = '-----BEGIN CERTIFICATE-----\nMIIBfake\n-----END CERTIFICATE-----\n';

  const boot = async (env: Record<string, string | undefined>) => {
    const fakeDriver = { verifyConnectivity: jest.fn().mockResolvedValue(undefined), close: jest.fn() };
    const driverSpy = jest.spyOn(neo4j, 'driver').mockReturnValue(fakeDriver as never);
    const service = new GraphDbService({
      get: jest.fn((key: string) => ({ NODE_ENV: 'production', ...env })[key]),
    } as unknown as ConfigService);
    jest.spyOn(service as never, 'initializeSchema').mockResolvedValue(undefined as never);

    await service.onModuleInit();
    const options = driverSpy.mock.calls[0][2] as Record<string, unknown>;
    driverSpy.mockRestore();
    return options;
  };

  it('keeps plaintext Bolt when no CA certificate is configured', async () => {
    const options = await boot({ GRAPH_DB_URI: 'bolt://10.0.0.1:7687' });

    expect(options.encrypted).toBeUndefined();
    expect(options.trustedCertificates).toBeUndefined();
  });

  it.each([
    ['PEM', pem],
    ['PEM with escaped newlines', pem.replace(/\n/g, '\\n')],
    ['base64 PEM', Buffer.from(pem).toString('base64')],
  ])('turns on TLS pinned to the configured CA (%s)', async (_label, caCert) => {
    const options = await boot({ GRAPH_DB_URI: 'bolt://10.0.0.1:7687', GRAPH_DB_CA_CERT: caCert });

    expect(options).toMatchObject({
      encrypted: 'ENCRYPTION_ON',
      trust: 'TRUST_CUSTOM_CA_SIGNED_CERTIFICATES',
    });
    const [caPath] = options.trustedCertificates as string[];
    expect(readFileSync(caPath, 'utf8').trim()).toBe(pem.trim());
  });
});
