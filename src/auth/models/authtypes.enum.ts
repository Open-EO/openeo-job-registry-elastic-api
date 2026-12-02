export enum AuthType {
  INTROSPECTION = 'introspection',
  JWT = 'jwt',
  /** @deprecated Former name of `introspection`; normalized by ConfigService. */
  BEARER = 'bearer',
}
