import { AuthIndicator } from './auth.indicator';
import { AuthService } from '../../auth/services/auth.service';

describe('AuthIndicator', () => {
  const isTokenActive = jest.fn();
  const getAuthClient = jest.fn();
  const indicator = new AuthIndicator({
    isTokenActive,
    getAuthClient,
  } as unknown as AuthService);
  const check = (authorization?: string) =>
    indicator.isHealthy(
      (authorization ? { authorization } : {}) as unknown as Headers,
    );

  beforeEach(() => jest.resetAllMocks());

  it('reports a missing or malformed token without validating it', async () => {
    expect(await check()).toEqual({
      auth: { status: 'down', state: 'missing' },
    });
    expect(await check('Basic abc')).toEqual({
      auth: { status: 'down', state: 'invalid' },
    });
    expect(isTokenActive).not.toHaveBeenCalled();
  });

  it('validates the token through the configured auth mode', async () => {
    // In jwt mode there is no introspection client; the indicator must not
    // depend on one.
    isTokenActive.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    expect(await check('Bearer good')).toEqual({
      auth: { status: 'up', state: 'ok' },
    });
    expect(await check('Bearer stale')).toEqual({
      auth: { status: 'down', state: 'expired' },
    });
    expect(isTokenActive).toHaveBeenNthCalledWith(1, 'good');
    expect(isTokenActive).toHaveBeenNthCalledWith(2, 'stale');
    expect(getAuthClient).not.toHaveBeenCalled();
  });
});
