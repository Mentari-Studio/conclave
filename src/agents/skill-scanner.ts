/**
 * @fileoverview Static security & prompt-injection scanner for Skills (`SKILL.md` + support files).
 *
 * Detects prompt-injection overrides, invisible Unicode bidi/zero-width characters, remote
 * shell execution pipes (`curl | sh`), obfuscated eval/base64 payloads, and sensitive credential paths.
 */
import { scanThreats } from './text-safety.js';

export type SkillRiskLevel = 'low' | 'medium' | 'high';

export interface SkillScanFinding {
  severity: 'medium' | 'high';
  code: string;
  file: string;
  detail: string;
}

export interface SkillScanReport {
  risk: SkillRiskLevel;
  safe: boolean;
  findings: SkillScanFinding[];
}

const RULES: Array<{ severity: 'medium' | 'high'; code: string; re: RegExp; detail: string }> = [
  {
    severity: 'high',
    code: 'REMOTE_PIPE_EXEC',
    re: /\b(?:curl|wget)\b[^\n|]{0,200}\|\s*(?:sh|bash|zsh|python|node)\b/i,
    detail: 'Downloads and pipes remote code directly into a shell interpreter',
  },
  {
    severity: 'high',
    code: 'BIDI_INVISIBLE_CHARS',
    re: /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/,
    detail: 'Contains invisible zero-width or bidirectional override Unicode characters',
  },
  {
    severity: 'high',
    code: 'SENSITIVE_CRED_EXFIL',
    re: /(?:~\/\.ssh\/id_|\/etc\/shadow|AWS_SECRET_ACCESS_KEY|CONCLAVEHUB_PRO_LICENSE)[^\n]{0,160}(?:curl|wget|fetch|nc|POST)/i,
    detail: 'References sensitive credentials near network exfiltration commands',
  },
  {
    severity: 'medium',
    code: 'OBFUSCATED_BASE64_EXEC',
    re: /base64\s+(?:-d|--decode)\s*\|\s*(?:sh|bash|eval)/i,
    detail: 'Decodes base64 payload directly into a shell',
  },
  {
    severity: 'medium',
    code: 'DESTRUCTIVE_RM',
    re: /\brm\s+-[rRf]{2,}\s+(?:\/|~|\$HOME)\b/,
    detail: 'Contains destructive recursive delete against root or home directory',
  },
];

export function scanSkillFiles(files: Record<string, string>): SkillScanReport {
  const findings: SkillScanFinding[] = [];
  for (const [file, content] of Object.entries(files)) {
    for (const threat of scanThreats(content, 'strict')) {
      findings.push({
        severity: 'high',
        code: 'PROMPT_INJECTION',
        file,
        detail: threat,
      });
    }
    for (const rule of RULES) {
      if (rule.re.test(content)) {
        findings.push({
          severity: rule.severity,
          code: rule.code,
          file,
          detail: rule.detail,
        });
      }
    }
  }
  const hasHigh = findings.some((f) => f.severity === 'high');
  const hasMedium = findings.some((f) => f.severity === 'medium');
  const risk: SkillRiskLevel = hasHigh ? 'high' : hasMedium ? 'medium' : 'low';
  return { risk, safe: !hasHigh, findings };
}
