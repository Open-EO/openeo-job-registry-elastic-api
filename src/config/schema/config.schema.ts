import * as convict from 'convict';
import { AuthType } from '../../auth/models/authtypes.enum';
import { JWT_PROVIDERS } from '../../auth/jwt/jwt-providers';
import {
  DEFAULT_JOB_STORE_TYPE,
  JOB_STORE_TYPES,
} from '../../jobs/stores/job-store-types';

export interface AppConfig {
  port: number;
}

export interface DocumentdbConfig {
  url: string;
  database: string;
  collection: string;
  tls: boolean;
}

export interface ElasticsearchConfig {
  hosts: string;
  jobsIdx: string;
}

export const schema = (jobStoreType: string): convict.Schema<AppConfig> => ({
  general: {
    port: {
      doc: 'Port that is used to bind the API',
      format: 'port',
      default: 3000,
      env: 'PORT',
      arg: 'port',
    },
    loglevel: {
      doc: 'Set the log level',
      format: 'String',
      default: 'error',
      env: 'LOG_LEVEL',
      arg: 'loglevel',
    },
    pretty: {
      doc: 'Enable pretty logging',
      format: 'Boolean',
      default: false,
      env: 'PRETTY',
      arg: 'pretty',
    },
  },
  auth: {
    type: {
      doc: 'Authentication type to use within the API',
      format: Object.values(AuthType),
      default: AuthType.INTROSPECTION,
      env: 'AUTH_TYPE',
      arg: 'auth_type',
    },
    roles: {
      doc: 'Comma separated list of roles. If set, the token must contain at least one of them in realm_access.roles. Empty disables the role check',
      format: 'String',
      default: '',
      env: 'AUTH_ROLES',
      arg: 'auth_roles',
    },
    oidc: {
      issuer: {
        doc: 'OIDC issuer URL',
        format: 'String',
        env: 'OIDC_ISSUER',
        default: 'https://example.com',
        arg: 'oidc_issuer',
      },
      clientId: {
        doc: 'OpenID Connect Client ID',
        format: '*',
        env: 'OIDC_CLIENT_ID',
        default: 'client_id',
        arg: 'oidc_client_id',
      },
      clientSecret: {
        doc: 'OpenID Connect Client Secret',
        format: '*',
        env: 'OIDC_CLIENT_SECRET',
        default: 'client_secret',
        arg: 'oidc_client_secret',
        sensitive: true,
      },
    },
    jwt: {
      provider: {
        doc: 'Identity provider: sets the accepted issuers and the roles claim (generic: any HTTPS issuer, roles claim)',
        format: [...JWT_PROVIDERS],
        default: 'generic',
        env: 'JWT_PROVIDER',
      },
      issuer: {
        doc: 'HTTPS access-token issuer; its discovery metadata must publish a jwks_uri',
        format: 'String',
        default: '',
        env: 'JWT_ISSUER',
      },
      audience: {
        doc: 'Exact access-token audience (aud claim)',
        format: 'String',
        default: '',
        env: 'JWT_AUDIENCE',
      },
      roles: {
        doc: 'Comma separated roles; at least one must be present in the provider roles claim',
        format: 'String',
        default: 'JobRegistry.Access',
        env: 'JWT_ROLES',
      },
      clientIds: {
        doc: 'Comma separated allowed caller client IDs (client_id or azp claim)',
        format: 'String',
        default: '',
        env: 'JWT_CLIENT_IDS',
      },
    },
  },
  database: {
    jobStore: {
      type: {
        doc: 'Storage backend for the v2 job registry',
        format: [...JOB_STORE_TYPES],
        default: DEFAULT_JOB_STORE_TYPE,
        env: 'JOB_STORE_TYPE',
      },
      ...((jobStoreType ?? DEFAULT_JOB_STORE_TYPE) === 'elasticsearch'
        ? {
            elasticsearch: {
              hosts: {
                doc: 'Comma separated list of Elasticsearch hosts',
                format: '*',
                default: 'http://localhost:9200,http://localhost:9201',
                env: 'DB_HOSTS',
                arg: 'db_hosts',
              },
              jobsIdx: {
                doc: 'Elasticsearch index used to store job information',
                format: '*',
                default: 'openeo-jobs-dev',
                env: 'DB_JOBS_IDX',
                arg: 'db_jobs_idx',
              },
            },
          }
        : {}),
      ...(jobStoreType === 'documentdb'
        ? {
            documentdb: {
              url: {
                doc: 'Azure DocumentDB MongoDB connection string',
                format: 'String',
                default: '',
                env: 'DOCUMENTDB_URL',
                sensitive: true,
              },
              database: {
                doc: 'DocumentDB database name',
                format: 'String',
                default: '',
                env: 'DOCUMENTDB_DATABASE',
              },
              collection: {
                doc: 'DocumentDB job collection name',
                format: 'String',
                default: 'job_registry',
                env: 'DOCUMENTDB_COLLECTION',
              },
              tls: {
                doc: 'Use TLS with certificate verification',
                format: 'Boolean',
                default: true,
                env: 'DOCUMENTDB_TLS',
              },
            },
          }
        : {}),
    },
    maxResults: {
      doc: 'Max results to return for query',
      format: 'Number',
      default: 1000,
      env: 'DB_MAX_RESULTS',
      arg: 'db_max_results',
    },
  },
  cache: {
    ttl: {
      doc: 'TTL in milliseconds for caching the results',
      format: 'Number',
      default: 5000,
      env: 'CACHE_TTL',
      arg: 'cache_ttl',
    },
    max: {
      doc: 'Maximum number of results to store in cache',
      format: 'Number',
      default: 100,
      env: 'CACHE_MAX_ENTRIES',
      arg: 'cache_max_entries',
    },
  },
  throttle: {
    ttl: {
      doc: 'TTL in milliseconds for throttling the requests',
      format: 'Number',
      default: 60000,
      env: 'THROTTLE_TTL',
      arg: 'throttle_ttl',
    },
    limit: {
      doc: 'Limit for throttling the requests',
      format: 'Number',
      default: 1000,
      env: 'THROTTLE_LIMIT',
      arg: 'throttle_limit',
    },
  },
  health: {
    es: {
      timeout: {
        doc: 'Timeout in milliseconds for ES health checks',
        format: 'Number',
        default: 500,
        env: 'HEALTH_ES_TIMEOUT',
        arg: 'health_es_teimout',
      },
    },
  },
});
