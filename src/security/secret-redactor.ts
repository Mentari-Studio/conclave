/**
 * @fileoverview Runtime secret redaction (Hermes RedactingFormatter parity).
 *
 * Scrubs API keys, cloud credentials, bearer tokens, private keys, and inline
 * password/secret assignments from outbound webhooks, Discord bridge posts,
 * logs, and error strings so credentials never leak out of agent sessions.
 *
 * @module security/secret-redactor
 */

const SECRET_PATTERNS: readonly [RegExp, string][] = [
  // PEM private keys
  [/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED:PRIVATE_KEY]'],
  // GitHub tokens (classic + fine-grained)
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, '[REDACTED:GITHUB_TOKEN]'],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, '[REDACTED:GITHUB_TOKEN]'],
  // Anthropic & OpenAI API keys
  [/\bsk-ant-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED:API_KEY]'],
  [/\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}\b/g, '[REDACTED:API_KEY]'],
  // Google API keys
  [/\bAIza[0-9A-Za-z_-]{35}\b/g, '[REDACTED:GOOGLE_API_KEY]'],
  // AWS access key IDs
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '[REDACTED:AWS_KEY]'],
  // Slack tokens
  [/\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g, '[REDACTED:SLACK_TOKEN]'],
  // Stripe live/test keys
  [/\b(?:sk|rk)_(?:live|test)_[0-9A-Za-z]{16,}\b/g, '[REDACTED:STRIPE_KEY]'],
  // Authorization headers (Bearer / Basic)
  [/(\bAuthorization\s*:\s*(?:Bearer|Basic)\s+)[^\s'",;]+/gi, '$1[REDACTED]'],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{20,}/g, '$1[REDACTED]'],
  // Inline key=value secret assignments (password=, secret=, api_key=, token=)
  [
    /(\b(?:password|passwd|secret|api_key|apikey|access_token|auth_token|private_key)\s*[:=]\s*["']?)([^\s"',;}{]{6,})(["']?)/gi,
    '$1[REDACTED]$3',
  ],
];

/** Scrub known secret patterns from text, replacing them with `[REDACTED]`. */
export function redactSecrets(input: string): string {
  if (!input) return input;
  let out = input;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** True when `input` matches at least one secret pattern. */
export function hasSecrets(input: string): boolean {
  if (!input) return false;
  return redactSecrets(input) !== input;
}
