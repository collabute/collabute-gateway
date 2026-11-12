import { writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import neo4j, { type AuthToken, type Config as DriverConfig } from 'neo4j-driver';

/**
 * How the one-off Memgraph copy scripts connect to Memgraph, from the GRAPH_DB_*
 * environment the gateway task still carries. The gateway itself no longer
 * connects. Kept free of Nest imports so scripts can load it on its own.
 */
export interface GraphDbConfig {
  uri: string;
  username?: string;
  password?: string;
  caCert?: string;
}

type GraphDbEnvKey =
  | 'GRAPH_DB_URI'
  | 'GRAPH_DB_USERNAME'
  | 'GRAPH_DB_PASSWORD'
  | 'GRAPH_DB_CA_CERT'
  | 'NODE_ENV';

const DEFAULT_LOCAL_URI = 'bolt://localhost:7687';

function nonEmpty(value: string | undefined): string | undefined {
  return value?.trim() ? value.trim() : undefined;
}

/**
 * GRAPH_DB_* settings, or null when Memgraph is not configured. Development
 * falls back to a local Memgraph; other environments need GRAPH_DB_URI.
 */
export function resolveGraphDbConfig(
  get: (key: GraphDbEnvKey) => string | undefined,
): GraphDbConfig | null {
  const configuredUri = nonEmpty(get('GRAPH_DB_URI'));
  const isDevelopment = get('NODE_ENV') === 'development';
  const uri = configuredUri ?? (isDevelopment ? DEFAULT_LOCAL_URI : undefined);

  if (!uri) {
    return null;
  }

  return {
    uri,
    username: nonEmpty(get('GRAPH_DB_USERNAME')),
    password: nonEmpty(get('GRAPH_DB_PASSWORD')),
    caCert: nonEmpty(get('GRAPH_DB_CA_CERT')),
  };
}

export function graphDbAuthToken(config: GraphDbConfig): AuthToken | undefined {
  return config.username || config.password
    ? neo4j.auth.basic(config.username ?? '', config.password ?? '')
    : undefined;
}

export function graphDbDriverConfig(config: GraphDbConfig): DriverConfig {
  return {
    maxConnectionPoolSize: 50,
    connectionAcquisitionTimeout: 30000,
    connectionTimeout: 30000,
    ...graphDbTlsOptions(config.caCert),
  };
}

/**
 * Bolt TLS that trusts only the CA in GRAPH_DB_CA_CERT. The driver verifies the
 * certificate chain and that the certificate names the host in GRAPH_DB_URI.
 */
function graphDbTlsOptions(caCert: string | undefined): Partial<DriverConfig> {
  if (!caCert) return {};

  const pem = caCert.includes('-----BEGIN')
    ? caCert.replace(/\\n/g, '\n')
    : Buffer.from(caCert, 'base64').toString('utf8');
  // The driver only accepts trusted certificates as file paths.
  const caPath = join(tmpdir(), 'collabute-memgraph-ca.pem');
  writeFileSync(caPath, pem, { mode: 0o600 });

  return {
    encrypted: 'ENCRYPTION_ON',
    trust: 'TRUST_CUSTOM_CA_SIGNED_CERTIFICATES',
    trustedCertificates: [caPath],
  };
}
