/**
 * @fileoverview Safety Net status & repair API routes (`GET /api/security/status`, `POST /api/security/repair`).
 *
 * Powers the live "Safety Net Active" shield badge in the ConclaveHub header and the `/safety` page.
 *
 * @module web/routes/security-routes
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorCode, createErrorResponse, getErrorMessage } from '../../types.js';
import { isAdmin } from '../route-helpers.js';
import { isMultiUserMode } from '../../config/multiuser.js';
import { ensureSafeBinDir } from '../../hooks-config.js';
import {
  addCustomBlockRule,
  assertSafetyNetReady,
  detectSandboxRuntime,
  loadSecurityPolicy,
  removeCustomBlockRule,
  runSecurityAudit,
  verifySafetyNetReady,
} from '../../security/index.js';
import { execInCloudSandbox, getCloudSandboxConfig, saveCloudSandboxConfig } from '../../agents/cloud-sandbox.js';
import { agentErrorReply } from './agent-routes.js';

function buildStatusPayload(deep: boolean) {
  const health = verifySafetyNetReady();
  const policy = loadSecurityPolicy();
  const audit = runSecurityAudit({ deep });
  const active = health.active && audit.summary.critical === 0;

  return {
    active,
    health,
    customBlocklist: policy.customBlocklist ?? [],
    policy: {
      approvalMode: policy.approvalMode,
      unattendedMode: policy.unattendedMode,
      sandboxMode: policy.sandboxMode,
      sandboxReadonlyMounts: policy.sandboxReadonlyMounts,
      scrubSubprocessEnv: policy.scrubSubprocessEnv,
      writeSafeRoot: policy.writeSafeRoot,
      externalScannerEnabled: policy.externalScanner.enabled,
    },
    sandboxRuntime: detectSandboxRuntime(),
    audit,
    protections: [
      {
        id: 'fs',
        label: 'Filesystem & Root Protection',
        detail:
          'Blocks rm -rf /, ~, *, .., find -delete, shred, dd of=/dev/, mkfs, chmod -R 777 /, Python shutil.rmtree & Node rmSync on root/home',
        active: health.active,
      },
      {
        id: 'db',
        label: 'Production Database Guard',
        detail:
          'Blocks DROP DATABASE/SCHEMA/TABLE, TRUNCATE, DELETE FROM without WHERE, dropdb, Redis FLUSHALL, MongoDB drop, Prisma/Rails/Supabase DB reset',
        active: health.active,
      },
      {
        id: 'cloud',
        label: 'Cloud & Infra Wipe Guard',
        detail:
          'Blocks AWS/GCP/Azure deletes, Railway/Vercel/Fly/Supabase destroys, Terraform destroy/auto-approve, kubectl delete ns/--all, Docker prune',
        active: health.active,
      },
      {
        id: 'git',
        label: 'Git, Repo & Registry Guard',
        detail:
          'Blocks git push --force, git reset --hard, git clean -f, git stash clear, git checkout -- ., gh repo delete, and npm unpublish',
        active: health.active,
      },
      {
        id: 'writes',
        label: 'Sensitive File-Write Guard',
        detail:
          'Blocks writes to ~/.ssh, ~/.aws, ~/.kube, ~/.gnupg, .env*, /etc/sudoers, and ConclaveHub secret configs',
        active: true,
      },
      {
        id: 'secrets',
        label: 'Secret Redaction & Env Scrubbing',
        detail: 'Scrubs API, Railway, AWS, GitHub, and DB secrets from agent panes, webhooks, and Discord bridge',
        active: policy.scrubSubprocessEnv,
      },
      {
        id: 'ssrf',
        label: 'Cloud Metadata SSRF & Pipe-to-Shell',
        detail: 'Blocks curl/wget | sh and 169.254.169.254 / metadata.google.internal across all CLI agents',
        active: health.active,
      },
      {
        id: 'startup',
        label: 'Fail-Closed Startup Doctor',
        detail: `Verifies all ${health.wrappers.length} universal CLI wrappers before every launch; refuses or auto-closes CLI if damaged`,
        active: health.active,
      },
    ],
  };
}

export function registerSecurityRoutes(app: FastifyInstance): void {
  // Initialize safe-bin wrappers eagerly on server boot so Safety Net is immediately active.
  try {
    ensureSafeBinDir();
  } catch {
    /* surfaced via verifySafetyNetReady() as degraded */
  }

  app.get('/api/security/status', async (req: FastifyRequest) => {
    const { deep } = req.query as { deep?: string };
    const isDeep = deep === '1' || deep === 'true';
    return { success: true, data: buildStatusPayload(isDeep) };
  });

  app.post('/api/security/repair', async (req: FastifyRequest, reply: FastifyReply) => {
    if (isMultiUserMode() && !isAdmin(req)) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'Admin only in multi-user mode');
    }
    try {
      assertSafetyNetReady();
      return { success: true, data: buildStatusPayload(false) };
    } catch (err) {
      reply.code(500);
      return createErrorResponse(ApiErrorCode.INTERNAL_ERROR, getErrorMessage(err));
    }
  });

  app.post('/api/security/rules', async (req: FastifyRequest, reply: FastifyReply) => {
    if (isMultiUserMode() && !isAdmin(req)) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'Admin only in multi-user mode');
    }
    const body = (req.body ?? {}) as { pattern?: unknown; reason?: unknown; isRegex?: unknown };
    if (typeof body.pattern !== 'string' || !body.pattern.trim()) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, 'pattern is required');
    }
    try {
      addCustomBlockRule({
        pattern: body.pattern,
        reason: typeof body.reason === 'string' ? body.reason : undefined,
        isRegex: body.isRegex === true,
      });
      ensureSafeBinDir();
      return { success: true, data: buildStatusPayload(false) };
    } catch (err) {
      reply.code(400);
      return createErrorResponse(ApiErrorCode.INVALID_INPUT, getErrorMessage(err));
    }
  });

  app.delete('/api/security/rules/:id', async (req: FastifyRequest, reply: FastifyReply) => {
    if (isMultiUserMode() && !isAdmin(req)) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'Admin only in multi-user mode');
    }
    const { id } = req.params as { id: string };
    try {
      removeCustomBlockRule(id);
      ensureSafeBinDir();
      return { success: true, data: buildStatusPayload(false) };
    } catch (err) {
      reply.code(500);
      return createErrorResponse(ApiErrorCode.INTERNAL_ERROR, getErrorMessage(err));
    }
  });

  // Cloud Sandboxes (E2B, Daytona, Modal) — Pro `cloud-sandboxes` (403 in CE).
  app.get('/api/cloud-sandboxes/config', async (req: FastifyRequest, reply: FastifyReply) => {
    if (isMultiUserMode() && !isAdmin(req)) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'Admin only in multi-user mode');
    }
    try {
      return { success: true, data: getCloudSandboxConfig() };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.put('/api/cloud-sandboxes/config', async (req: FastifyRequest, reply: FastifyReply) => {
    if (isMultiUserMode() && !isAdmin(req)) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'Admin only in multi-user mode');
    }
    try {
      return { success: true, data: saveCloudSandboxConfig(req.body ?? {}) };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });

  app.post('/api/cloud-sandboxes/exec', async (req: FastifyRequest, reply: FastifyReply) => {
    if (isMultiUserMode() && !isAdmin(req)) {
      reply.code(403);
      return createErrorResponse(ApiErrorCode.FORBIDDEN, 'Admin only in multi-user mode');
    }
    const body = (req.body ?? {}) as { command?: string; cwd?: string; timeoutMs?: number };
    try {
      return {
        success: true,
        data: await execInCloudSandbox({
          command: String(body.command ?? ''),
          ...(typeof body.cwd === 'string' ? { cwd: body.cwd } : {}),
          ...(typeof body.timeoutMs === 'number' ? { timeoutMs: body.timeoutMs } : {}),
        }),
      };
    } catch (err) {
      return agentErrorReply(reply, err);
    }
  });
}
