import {
  ForbiddenException,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-http-bearer';
import {
  createRemoteJWKSet,
  errors,
  jwtVerify,
  JWTPayload,
  JWTVerifyGetKey,
} from 'jose';
import { Issuer } from 'openid-client';
import { ConfigService } from '../../config/config/config.service';
import { JWT_PROVIDER_PROFILES, JwtProvider } from './jwt-providers';

export interface JwtOptions {
  issuer: string;
  audience: string;
  roles: string[];
  /** Path to the array of roles in the token, e.g. ['realm_access', 'roles']. */
  rolesClaim: string[];
  clientIds: string[];
}

export const configList = (value: string): string[] =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

/**
 * Builds a strategy that verifies JWT access tokens locally against the
 * issuer's published JWKS, without calling an introspection endpoint. Works
 * with any OAuth 2.0 / OpenID Connect provider that publishes discovery
 * metadata with a `jwks_uri`.
 */
export async function buildJwtStrategy(config: ConfigService) {
  const issuer: string = config.get('auth.jwt.issuer');
  const discovered = await Issuer.discover(issuer);
  if (
    discovered.issuer !== issuer ||
    !discovered.metadata.jwks_uri ||
    new URL(discovered.metadata.jwks_uri).protocol !== 'https:'
  ) {
    throw new Error(
      'Issuer discovery must match the configured issuer and provide HTTPS signing keys',
    );
  }
  return new JwtStrategy(
    {
      issuer,
      audience: config.get('auth.jwt.audience'),
      roles: configList(config.get('auth.jwt.roles')),
      rolesClaim:
        JWT_PROVIDER_PROFILES[config.get('auth.jwt.provider') as JwtProvider]
          .rolesClaim,
      clientIds: configList(config.get('auth.jwt.clientIds')),
    },
    createRemoteJWKSet(new URL(discovered.metadata.jwks_uri), {
      timeoutDuration: 5000,
      cooldownDuration: 30000,
    }),
  );
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy, 'bearer') {
  private readonly logger = new Logger(JwtStrategy.name);

  constructor(
    private readonly options: JwtOptions,
    private readonly key: JWTVerifyGetKey,
  ) {
    super();
  }

  async validate(token: string) {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, this.key, {
        algorithms: ['RS256'],
        issuer: this.options.issuer,
        audience: this.options.audience,
        requiredClaims: ['exp', 'iat', 'sub', 'iss', 'aud'],
      }));
    } catch (error) {
      if (
        error instanceof errors.JWTExpired ||
        error instanceof errors.JWTClaimValidationFailed ||
        error instanceof errors.JWSSignatureVerificationFailed ||
        error instanceof errors.JWSInvalid ||
        error instanceof errors.JWTInvalid ||
        error instanceof errors.JOSEAlgNotAllowed ||
        error instanceof errors.JWKSNoMatchingKey
      ) {
        this.logger.warn(`Access token rejected (${error.code})`);
        throw new UnauthorizedException();
      }
      this.logger.error('Signing-key validation unavailable');
      throw new ServiceUnavailableException('Token validation unavailable');
    }
    // RFC 9068 names the calling client `client_id`; Entra and Keycloak use
    // `azp`. The roles claim depends on the identity provider. Tokens carrying
    // delegated user scopes (`scp`) are rejected so only application tokens
    // are accepted.
    const roles = this.options.rolesClaim.reduce<unknown>(
      (claims, key) =>
        claims && typeof claims === 'object' ? claims[key] : undefined,
      payload,
    );
    const clientId = payload.client_id ?? payload.azp;
    if (
      payload.scp !== undefined ||
      typeof clientId !== 'string' ||
      !this.options.clientIds.includes(clientId) ||
      !Array.isArray(roles) ||
      !this.options.roles.some((role) => roles.includes(role))
    ) {
      this.logger.warn('Application access denied by caller or role policy');
      throw new ForbiddenException();
    }
    return payload;
  }

  /**
   * Reports whether a token would be accepted, for the health check. Rejected
   * tokens yield `false`; signing-key outages still throw.
   */
  async isTokenActive(token: string): Promise<boolean> {
    try {
      await this.validate(token);
      return true;
    } catch (error) {
      if (
        error instanceof UnauthorizedException ||
        error instanceof ForbiddenException
      ) {
        return false;
      }
      throw error;
    }
  }
}
