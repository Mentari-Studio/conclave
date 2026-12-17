/**
 * @fileoverview OAuth2 / OIDC SSO stub (ConclaveHub Pro feature).
 */

import type { FastifyInstance } from 'fastify';
import type { AuthPort } from '../ports/auth-port.js';

export interface SsoConfig {
  configured: boolean;
  enabled: boolean;
  proRequired: boolean;
  providerName: string;
  clientId: string;
  clientSecret: string;
  issuer: string;
  authUrl: string;
  tokenUrl: string;
  userinfoUrl: string;
  redirectUri: string;
  scopes: string;
  autoProvision: boolean;
}

export function getSsoConfig(): SsoConfig {
  return {
    configured: false,
    enabled: false,
    proRequired: true,
    providerName: 'SSO',
    clientId: '',
    clientSecret: '',
    issuer: '',
    authUrl: '',
    tokenUrl: '',
    userinfoUrl: '',
    redirectUri: '',
    scopes: 'openid email profile',
    autoProvision: false,
  };
}

export function sanitizeSsoUsername(claims: Record<string, unknown>): string {
  const raw = String(claims.preferred_username ?? claims.email ?? claims.sub ?? 'user');
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9._-]/g, '-')
      .slice(0, 32) || 'user'
  );
}

export function registerSsoRoutes(app: FastifyInstance, _ctx: AuthPort): void {
  app.get('/api/auth/sso/status', async () => ({
    enabled: false,
    proRequired: true,
    providerName: 'SSO',
  }));
  app.get('/api/auth/sso/login', async (_req, reply) => {
    return reply.code(403).send({ error: 'ConclaveHub Pro required for SSO / OAuth2' });
  });
}
