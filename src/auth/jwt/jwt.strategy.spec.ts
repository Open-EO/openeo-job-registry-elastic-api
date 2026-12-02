import {
  ForbiddenException,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  createLocalJWKSet,
  createRemoteJWKSet,
  exportJWK,
  generateKeyPair,
  JWTPayload,
  JWTVerifyGetKey,
  KeyLike,
  SignJWT,
} from 'jose';
import { createServer, Server } from 'http';
import { AddressInfo } from 'net';
import {
  JwtOptions,
  JwtStrategy,
  buildJwtStrategy,
  configList,
} from './jwt.strategy';
import { Issuer } from 'openid-client';
import { ConfigService } from '../../config/config/config.service';
import { Test } from '@nestjs/testing';
import * as request from 'supertest';
import { AppModule } from '../../app.module';
import { JOB } from '../../jobs/mocks/job.mock';
import { DatabaseService } from '../../jobs/services/database/database.service';
import { JobStore } from '../../jobs/stores/job-store';

export const jwtOptions: JwtOptions = {
  issuer: 'https://idp.example.com/realms/openeo',
  audience: 'job-registry',
  roles: ['JobRegistry.Access'],
  rolesClaim: ['roles'],
  clientIds: ['openeo-driver'],
};

describe('JwtStrategy', () => {
  let privateKey: KeyLike;
  let strategy: JwtStrategy;
  let localKeys: JWTVerifyGetKey;

  const sign = (claims: JWTPayload = {}, key = privateKey, kid = 'first') =>
    new SignJWT({
      iss: jwtOptions.issuer,
      aud: jwtOptions.audience,
      sub: 'service-principal',
      azp: jwtOptions.clientIds[0],
      roles: ['JobRegistry.Access'],
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 60,
      ...claims,
    })
      .setProtectedHeader({ alg: 'RS256', kid })
      .sign(key);

  beforeAll(async () => {
    const pair = await generateKeyPair('RS256');
    privateKey = pair.privateKey;
    localKeys = createLocalJWKSet({
      keys: [
        { ...(await exportJWK(pair.publicKey)), kid: 'first', alg: 'RS256' },
      ],
    });
  });

  beforeEach(() => {
    strategy = new JwtStrategy(jwtOptions, localKeys);
  });

  afterEach(() => jest.restoreAllMocks());

  it('accepts a signed application access token', async () => {
    expect(await strategy.validate(await sign())).toMatchObject({
      azp: jwtOptions.clientIds[0],
      roles: ['JobRegistry.Access'],
    });
  });

  it('accepts RFC 9068 tokens that identify the caller with client_id', async () => {
    expect(
      await strategy.validate(
        await sign({ azp: undefined, client_id: jwtOptions.clientIds[0] }),
      ),
    ).toMatchObject({ client_id: jwtOptions.clientIds[0] });
  });

  it('reads roles from the configured claim path, such as Keycloak realm roles', async () => {
    const keycloak = new JwtStrategy(
      { ...jwtOptions, rolesClaim: ['realm_access', 'roles'] },
      localKeys,
    );
    const realmRoles = {
      roles: undefined,
      realm_access: { roles: ['JobRegistry.Access'] },
    };
    const payload = await keycloak.validate(await sign(realmRoles));
    expect(payload.realm_access).toEqual(realmRoles.realm_access);
    expect(payload.roles).toBeUndefined();
    for (const claims of [
      { realm_access: undefined },
      { realm_access: { roles: ['Other.Role'] } },
      { realm_access: 'JobRegistry.Access' },
    ]) {
      await expect(
        keycloak.validate(await sign({ ...realmRoles, ...claims })),
      ).rejects.toBeInstanceOf(ForbiddenException);
    }
  });

  it.each([
    { exp: Math.floor(Date.now() / 1000) - 60 },
    { exp: undefined },
    { aud: 'other-api' },
    { iss: 'https://idp.example.com/realms/other' },
    { nbf: Math.floor(Date.now() / 1000) + 3600 },
  ])(
    'rejects invalid temporal, issuer and audience claims (%j)',
    async (claims) => {
      await expect(
        strategy.validate(await sign(claims)),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    },
  );

  it.each([
    { roles: undefined },
    { roles: ['Other.Role'] },
    { roles: 'JobRegistry.Access' },
    { azp: 'other-caller' },
    { azp: undefined },
    { client_id: 'other-caller' },
    { scp: 'delegated.permission' },
  ])(
    'rejects missing roles, unapproved callers and delegated tokens (%j)',
    async (claims) => {
      await expect(
        strategy.validate(await sign(claims)),
      ).rejects.toBeInstanceOf(ForbiddenException);
    },
  );

  it('rejects forged signatures, unsigned tokens and malformed tokens', async () => {
    const other = await generateKeyPair('RS256');
    await expect(
      strategy.validate(await sign({}, other.privateKey)),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(strategy.validate('not-a-token')).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    const unsigned = `${Buffer.from('{"alg":"none"}').toString(
      'base64url',
    )}.${Buffer.from('{}').toString('base64url')}.`;
    await expect(strategy.validate(unsigned)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
  });

  it('does not cache authorization past token expiry', async () => {
    const token = await sign({ exp: Math.floor(Date.now() / 1000) + 1 });
    await strategy.validate(token);
    jest.useFakeTimers();
    try {
      jest.setSystemTime(Date.now() + 2000);
      await expect(strategy.validate(token)).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('surfaces signing-key infrastructure failures', async () => {
    const unavailable = new JwtStrategy(jwtOptions, async () => {
      throw new Error('network error with sensitive details');
    });
    await expect(unavailable.validate(await sign())).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it('reports token activity for health checks without hiding outages', async () => {
    const other = await generateKeyPair('RS256');
    expect(await strategy.isTokenActive(await sign())).toBe(true);
    expect(await strategy.isTokenActive(await sign({}, other.privateKey))).toBe(
      false,
    );
    expect(await strategy.isTokenActive(await sign({ scp: 'user.read' }))).toBe(
      false,
    );
    const unavailable = new JwtStrategy(jwtOptions, async () => {
      throw new Error('network error');
    });
    await expect(
      unavailable.isTokenActive(await sign()),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('refreshes signing keys after rotation', async () => {
    const first = await generateKeyPair('RS256');
    const second = await generateKeyPair('RS256');
    let keys = [
      { ...(await exportJWK(first.publicKey)), kid: 'first', alg: 'RS256' },
    ];
    const server: Server = createServer((_req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ keys }));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    try {
      const address = server.address() as AddressInfo;
      const remote = new JwtStrategy(
        jwtOptions,
        createRemoteJWKSet(new URL(`http://127.0.0.1:${address.port}/keys`), {
          cooldownDuration: 0,
        }),
      );
      await remote.validate(await sign({}, first.privateKey));
      keys = [
        { ...(await exportJWK(second.publicKey)), kid: 'second', alg: 'RS256' },
      ];
      await remote.validate(await sign({}, second.privateKey, 'second'));
      await expect(
        remote.validate(await sign({}, first.privateKey)),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      );
    }
  });

  it('uses trusted discovery without needing a client secret', async () => {
    const values = {
      'auth.jwt.provider': 'generic',
      'auth.jwt.issuer': jwtOptions.issuer,
      'auth.jwt.audience': jwtOptions.audience,
      'auth.jwt.roles': ' JobRegistry.Access, ',
      'auth.jwt.clientIds': jwtOptions.clientIds.join(','),
    };
    const config = new ConfigService();
    jest.spyOn(config, 'get').mockImplementation((name) => values[name]);
    const discover = jest.spyOn(Issuer, 'discover').mockResolvedValue(
      new Issuer({
        issuer: jwtOptions.issuer,
        jwks_uri: 'https://idp.example.com/realms/openeo/certs',
      }),
    );
    expect(await buildJwtStrategy(config)).toBeInstanceOf(JwtStrategy);
    expect(discover).toHaveBeenCalledWith(jwtOptions.issuer);
    expect(configList(' one, two, ')).toEqual(['one', 'two']);
    discover.mockResolvedValue(new Issuer({ issuer: 'https://other-issuer' }));
    await expect(buildJwtStrategy(config)).rejects.toThrow('Issuer discovery');
  });

  it('enforces JWT authentication on HTTP job routes and leaves probes unauthenticated', async () => {
    const database = {
      saveJobs: jest.fn().mockImplementation(async (job) => job),
      queryJobs: jest.fn().mockResolvedValue({
        jobs: [JOB],
        pagination: { previous: null, next: null },
      }),
    };
    const jobStore = {
      checkHealth: jest.fn().mockResolvedValue({
        name: 'elasticsearch',
        status: 'up',
      }),
    };
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider('BearerStrategy')
      .useValue(strategy)
      .overrideProvider(DatabaseService)
      .useValue(database)
      .overrideProvider(JobStore)
      .useValue(jobStore)
      .compile();
    const app = module.createNestApplication();
    await app.init();
    try {
      await request(app.getHttpServer()).post('/jobs').send(JOB).expect(401);
      await request(app.getHttpServer())
        .post('/jobs')
        .set('Authorization', 'Bearer invalid')
        .send(JOB)
        .expect(401);
      await request(app.getHttpServer())
        .post('/jobs')
        .set('Authorization', `Bearer ${await sign({ roles: [] })}`)
        .send(JOB)
        .expect(403);
      await request(app.getHttpServer())
        .post('/jobs')
        .set('Authorization', `Bearer ${await sign()}`)
        .send(JOB)
        .expect(201)
        .expect(JOB);
      await request(app.getHttpServer())
        .post('/jobs/search/paginated')
        .set('Authorization', `Bearer ${await sign()}`)
        .send({ query: { match_all: {} } })
        .expect(200)
        .expect({
          jobs: [JOB],
          pagination: { previous: null, next: null },
        });
      await request(app.getHttpServer()).get('/health/ready').expect(200);
      jobStore.checkHealth.mockResolvedValue({
        name: 'elasticsearch',
        status: 'down',
        errors: ['unavailable'],
      });
      await request(app.getHttpServer()).get('/health/ready').expect(503);
      await request(app.getHttpServer())
        .get('/health/live')
        .expect(200)
        .expect({ status: 'ok' });
    } finally {
      await app.close();
    }
  });
});
