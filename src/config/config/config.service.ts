import { Injectable, Logger } from '@nestjs/common';
import * as convict from 'convict';
import * as convict_validator from 'convict-format-with-validator';
import {
  AppConfig,
  ElasticsearchConfig,
  DocumentdbConfig,
  schema,
} from '../schema/config.schema';
import * as dotenv from 'dotenv';
import { AuthType } from '../../auth/models/authtypes.enum';
import {
  JWT_PROVIDER_PROFILES,
  JwtProvider,
} from '../../auth/jwt/jwt-providers';
import { documentdbClient } from '../../jobs/stores/documentdb/documentdb-connection';

@Injectable()
export class ConfigService {
  config: convict.Config<AppConfig>;

  constructor() {
    dotenv.config();
    convict.addFormats(convict_validator);
    this.config = convict(schema(process.env.JOB_STORE_TYPE));
    this.config.validate({ allowed: 'strict' });
    if (this.get('auth.type') === AuthType.BEARER) {
      new Logger(ConfigService.name).warn(
        'AUTH_TYPE=bearer is deprecated; use AUTH_TYPE=introspection',
      );
      this.config.set('auth.type', AuthType.INTROSPECTION);
    }
    this.validateJwtConfig();
    if (this.get('database.jobStore.type') === 'documentdb') {
      this.validateDocumentdbConfig();
    }
  }

  private validateJwtConfig(): void {
    if (this.get('auth.type') === AuthType.JWT) {
      const provider: JwtProvider = this.get('auth.jwt.provider');
      const profile = JWT_PROVIDER_PROFILES[provider];
      if (!profile.isValidIssuer(this.get('auth.jwt.issuer'))) {
        throw new Error(
          `JWT_ISSUER must be ${profile.expectedIssuer} for JWT_PROVIDER=${provider}`,
        );
      }
      for (const key of ['audience', 'roles', 'clientIds']) {
        if (
          !this.get(`auth.jwt.${key}`)
            .split(',')
            .some((v: string) => v.trim())
        ) {
          throw new Error(`auth.jwt.${key} is required in jwt mode`);
        }
      }
    }
  }

  private validateDocumentdbConfig(): void {
    const url = this.getDocumentdb('url');
    if (!url) throw new Error('DOCUMENTDB_URL is required');
    if (!this.getDocumentdb('database').trim())
      throw new Error('DOCUMENTDB_DATABASE is required');
    if (!this.getDocumentdb('collection').trim())
      throw new Error('DOCUMENTDB_COLLECTION is required');
    try {
      documentdbClient(url, this.getDocumentdb('tls'));
    } catch (error) {
      if (error instanceof Error) {
        throw new Error(
          error.message.replace('DocumentDB connection URL', 'DOCUMENTDB_URL'),
        );
      }
      throw error;
    }
  }

  get(configName: string) {
    return this.config.get(configName);
  }

  getElasticsearch<K extends keyof ElasticsearchConfig>(
    field: K,
  ): ElasticsearchConfig[K] {
    return this.get(`database.jobStore.elasticsearch.${field}`);
  }

  getElasticsearchHosts(): string[] {
    return this.getElasticsearch('hosts')
      .split(',')
      .map((host) => host.trim());
  }

  getDocumentdb<K extends keyof DocumentdbConfig>(
    field: K,
  ): DocumentdbConfig[K] {
    return this.get(`database.jobStore.documentdb.${field}`);
  }
}
