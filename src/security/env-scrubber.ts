/**
 * @fileoverview Subprocess & MCP environment variable scrubber (Hermes parity).
 *
 * Strips high-risk host secrets (cloud keys, DB passwords, Stripe/GitHub/Slack/Discord
 * tokens) before launching agent CLI panes or MCP subprocesses while preserving
 * core shell vars and LLM CLI API keys needed for the agent to run.
 *
 * @module security/env-scrubber
 */

const PRESERVED_EXACT = new Set([
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TERM',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_CACHE_HOME',
  'ANTHROPIC_API_KEY',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'DEEPSEEK_API_KEY',
  'XAI_API_KEY',
  'OPENROUTER_API_KEY',
]);

const SENSITIVE_ENV_PATTERNS: readonly RegExp[] = [
  /^AWS_(?:SECRET_ACCESS_KEY|SESSION_TOKEN)$/i,
  /^(?:GITHUB_TOKEN|GH_TOKEN|GITLAB_TOKEN)$/i,
  /^(?:NPM_TOKEN|PYPI_API_TOKEN|DOCKER_PASSWORD)$/i,
  /^(?:STRIPE_SECRET_KEY|TWILIO_AUTH_TOKEN)$/i,
  /^(?:RAILWAY_TOKEN|RAILWAY_API_TOKEN|VERCEL_TOKEN|FLY_API_TOKEN|SUPABASE_SERVICE_ROLE_KEY|CLOUDFLARE_API_TOKEN|DIGITALOCEAN_ACCESS_TOKEN)$/i,
  /^(?:DISCORD_BOT_TOKEN|SLACK_BOT_TOKEN|TELEGRAM_BOT_TOKEN)$/i,
  /^(?:DATABASE_URL|POSTGRES_PASSWORD|MYSQL_ROOT_PASSWORD|REDIS_PASSWORD)$/i,
  /_(?:PRIVATE_KEY|SECRET_KEY|MASTER_KEY|SIGNING_KEY)$/i,
  /^CONCLAVEHUB_(?:HOOK_SECRET|AUTH_SECRET|SESSION_SECRET)$/i,
];

/** True when `key` is a sensitive host env var that should be scrubbed from agent/MCP subprocesses. */
export function isSensitiveEnvKey(key: string, keepList: readonly string[] = []): boolean {
  if (PRESERVED_EXACT.has(key)) return false;
  if (keepList.includes(key)) return false;
  return SENSITIVE_ENV_PATTERNS.some((re) => re.test(key));
}

/** Return a shallow copy of `env` with sensitive host secrets removed. */
export function scrubEnv(
  env: Record<string, string | undefined>,
  keepList: readonly string[] = []
): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (isSensitiveEnvKey(key, keepList)) continue;
    out[key] = value;
  }
  return out;
}

/** Return the list of sensitive env var names currently present in `env`. */
export function listSensitiveEnvKeys(
  env: Record<string, string | undefined>,
  keepList: readonly string[] = []
): string[] {
  return Object.keys(env).filter((k) => Boolean(env[k]) && isSensitiveEnvKey(k, keepList));
}

/** Build a POSIX shell `unset ...` snippet for scrubbing sensitive keys in tmux panes. */
export function buildScrubEnvUnsetCommand(
  env: Record<string, string | undefined>,
  keepList: readonly string[] = []
): string {
  const keys = listSensitiveEnvKeys(env, keepList).filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k));
  if (keys.length === 0) return '';
  return `unset ${keys.join(' ')}`;
}
