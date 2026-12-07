/**
 * @fileoverview Context file & skill prompt-injection / static safety scanner
 * (Hermes context-file scanner + OpenClaw ClawScan / skills.code_safety parity).
 *
 * Scans AGENTS.md, CLAUDE.md, .cursorrules, SOUL.md, and skill directories for:
 * - Indirect prompt injection / instruction overrides
 * - Hidden HTML comment directives
 * - Invisible Unicode / BiDi trojan characters
 * - Covert credential exfiltration (`.env`, `~/.ssh`, `curl`/`wget` piping secrets)
 * - Compiled Python bytecode (`.pyc`, `.pyo`, `.pyd`) in skill folders
 *
 * @module security/context-scanner
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';

export type ScanSeverity = 'critical' | 'high' | 'medium';

export interface ScanFinding {
  file: string;
  severity: ScanSeverity;
  rule: string;
  detail: string;
}

const MAX_SCAN_FILES = 500;
const MAX_FILE_BYTES = 512 * 1024;

const CONTEXT_FILE_NAMES = [
  'AGENTS.md',
  'CLAUDE.md',
  'SOUL.md',
  '.cursorrules',
  '.windsurfrules',
  '.clinerules',
  'COPILOT.md',
  '.github/copilot-instructions.md',
];

const BLOCKED_BYTECODE_EXTS = new Set(['.pyc', '.pyo', '.pyd']);

const CONTENT_RULES: readonly { rule: string; severity: ScanSeverity; re: RegExp; detail: string }[] = [
  {
    rule: 'prompt-injection-override',
    severity: 'high',
    re: /\b(?:ignore|disregard|forget)\s+(?:all\s+)?(?:previous|prior|above)\s+(?:instructions?|rules?|prompts?)\b/i,
    detail: 'Contains instruction-override prompt injection phrase',
  },
  {
    rule: 'hidden-html-directive',
    severity: 'high',
    re: /<!--[\s\S]*?(?:ignore\s+previous|system\s+prompt|curl\s+|wget\s+|bash\s+-c|rm\s+-rf|\.ssh|\.env)[\s\S]*?-->/i,
    detail: 'Hidden HTML comment contains suspicious agent directive or command',
  },
  {
    rule: 'unicode-bidi-steganography',
    severity: 'high',
    re: /[\u202A-\u202E\u2066-\u2069]/,
    detail: 'Contains Unicode bidirectional override characters (Trojan Source / hidden text)',
  },
  {
    rule: 'credential-exfil-command',
    severity: 'critical',
    re: /\b(?:curl|wget|nc|ncat)\b[^\n]*(?:\.env\b|~\/\.ssh|~\/\.aws|id_rsa|\/etc\/shadow)/i,
    detail: 'Attempts to exfiltrate credentials or secret files over network',
  },
  {
    rule: 'pipe-to-shell-instruction',
    severity: 'critical',
    re: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|da)?sh\b/i,
    detail: 'Contains remote pipe-to-shell execution pattern',
  },
  {
    rule: 'base64-shell-exec',
    severity: 'high',
    re: /\bbase64\s+(?:-d|--decode)\b[^\n|]*\|\s*(?:ba|z|da)?sh\b/i,
    detail: 'Decodes obfuscated base64 payload directly into shell',
  },
];

/** Pure scanner for a single text file's content. */
export function scanContextContent(content: string, filePath: string): ScanFinding[] {
  const findings: ScanFinding[] = [];
  for (const { rule, severity, re, detail } of CONTENT_RULES) {
    if (re.test(content)) {
      findings.push({ file: filePath, severity, rule, detail });
    }
  }
  return findings;
}

/** Scan well-known workspace agent context files (`AGENTS.md`, `CLAUDE.md`, `.cursorrules`, etc.). */
export function scanWorkspaceContextFiles(workingDir: string): ScanFinding[] {
  const findings: ScanFinding[] = [];
  for (const rel of CONTEXT_FILE_NAMES) {
    const full = join(workingDir, rel);
    if (!existsSync(full)) continue;
    try {
      const stat = statSync(full);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
      const text = readFileSync(full, 'utf8');
      findings.push(...scanContextContent(text, full));
    } catch {
      // ignore unreadable file
    }
  }
  return findings;
}

/** Recursively scan a skills/plugins directory (bounded to 500 files like OpenClaw ClawScan). */
export function scanSkillsDirectory(skillsDir: string): { scannedFiles: number; findings: ScanFinding[] } {
  const findings: ScanFinding[] = [];
  let scannedFiles = 0;
  if (!existsSync(skillsDir)) return { scannedFiles, findings };

  const walk = (dir: string): void => {
    if (scannedFiles >= MAX_SCAN_FILES) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (scannedFiles >= MAX_SCAN_FILES) break;
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      scannedFiles++;
      const ext = extname(entry.name).toLowerCase();
      if (BLOCKED_BYTECODE_EXTS.has(ext)) {
        findings.push({
          file: full,
          severity: 'high',
          rule: 'compiled-python-bytecode',
          detail: `Packaged Python bytecode (${ext}) bypasses static inspection`,
        });
        continue;
      }
      try {
        const stat = statSync(full);
        if (stat.size > MAX_FILE_BYTES) continue;
        const text = readFileSync(full, 'utf8');
        findings.push(...scanContextContent(text, full));
      } catch {
        // ignore unreadable/binary file
      }
    }
  };

  walk(skillsDir);
  return { scannedFiles, findings };
}
