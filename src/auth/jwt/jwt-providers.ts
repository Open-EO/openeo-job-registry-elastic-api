export const JWT_PROVIDERS = ['generic', 'entra', 'cdse', 'cdas'] as const;
export type JwtProvider = typeof JWT_PROVIDERS[number];

interface JwtProviderProfile {
  /** Describes the accepted issuer in startup errors. */
  expectedIssuer: string;
  isValidIssuer: (issuer: string) => boolean;
  /** Path to the array of roles in the access token. */
  rolesClaim: string[];
}

const isHttpsUrl = (value: string): boolean => {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};

const exactIssuer = (issuer: string, rolesClaim: string[]) => ({
  expectedIssuer: issuer,
  isValidIssuer: (value: string) => value === issuer,
  rolesClaim,
});

// Keycloak puts realm roles under realm_access.roles.
const KEYCLOAK_ROLES = ['realm_access', 'roles'];

/**
 * Per identity provider: which issuers are accepted at startup and where the
 * token carries its roles. `generic` accepts any HTTPS issuer and reads the
 * RFC 9068 `roles` claim.
 */
export const JWT_PROVIDER_PROFILES: Record<JwtProvider, JwtProviderProfile> = {
  generic: {
    expectedIssuer: 'an HTTPS issuer URL',
    isValidIssuer: isHttpsUrl,
    rolesClaim: ['roles'],
  },
  entra: {
    // Tenant-specific v2 issuer; rejects multi-tenant (/common,
    // /organizations) and v1 (sts.windows.net) issuers.
    expectedIssuer:
      'a tenant-specific Entra v2 issuer (https://login.microsoftonline.com/<tenant-id>/v2.0)',
    isValidIssuer: (value) =>
      /^https:\/\/login\.microsoftonline\.com\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/v2\.0$/.test(
        value,
      ),
    rolesClaim: ['roles'],
  },
  // Copernicus Data Space Ecosystem and its staging realm (CDAS).
  cdse: exactIssuer(
    'https://identity.dataspace.copernicus.eu/auth/realms/CDSE',
    KEYCLOAK_ROLES,
  ),
  cdas: exactIssuer(
    'https://cdasid.cloudferro.com/auth/realms/CDAS',
    KEYCLOAK_ROLES,
  ),
};
