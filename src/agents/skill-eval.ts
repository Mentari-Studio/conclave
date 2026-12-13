/**
 * @fileoverview Deterministic Skill Evaluation & Auto-Distill helpers (Hermes self-improving skill loop).
 *
 * Evaluates a skill across 4 axes (0-100 score):
 *   1. Security (40 pts) — passes `scanSkillFiles()` with zero high/medium threat findings.
 *   2. Actionability (25 pts) — concrete steps/commands/checklists (`-`, `1.`, code blocks).
 *   3. Clarity & Metadata (20 pts) — concise description, clear headings, bounded size.
 *   4. Reusability (15 pts) — references/examples or verification guidance.
 */
import { scanSkillFiles, type SkillScanReport } from './skill-scanner.js';
import type { Skill } from './skill-store.js';

export interface SkillEvalResult {
  skill: string;
  score: number;
  grade: 'A' | 'B' | 'C' | 'D' | 'F';
  pass: boolean;
  security: SkillScanReport;
  checks: Array<{ id: string; label: string; passed: boolean; points: number; maxPoints: number; note?: string }>;
  suggestions: string[];
}

export function evaluateSkill(
  skill: Pick<Skill, 'name' | 'description' | 'body'>,
  refs: Record<string, string> = {}
): SkillEvalResult {
  const files: Record<string, string> = {
    'SKILL.md': `# ${skill.name}\n\n${skill.description}\n\n${skill.body}`,
    ...refs,
  };
  const security = scanSkillFiles(files);
  const body = skill.body.trim();
  const desc = skill.description.trim();

  const checks: SkillEvalResult['checks'] = [];
  const suggestions: string[] = [];

  // 1. Security (40 pts)
  const secPts = security.risk === 'low' ? 40 : security.risk === 'medium' ? 20 : 0;
  checks.push({
    id: 'security',
    label: 'Static security scan',
    passed: security.safe,
    points: secPts,
    maxPoints: 40,
    ...(security.findings.length ? { note: `${security.findings.length} finding(s) (${security.risk} risk)` } : {}),
  });
  if (!security.safe) {
    suggestions.push(`Resolve security findings: ${security.findings.map((f) => f.code).join(', ')}.`);
  }

  // 2. Actionability (25 pts): numbered/bulleted steps + concrete commands/code
  const hasSteps = /(?:^|\n)\s*(?:\d+\.|[-*])\s+\S/.test(body);
  const hasCodeOrCmd = /```|`[^`]{2,}`/.test(body);
  const actPts = (hasSteps ? 15 : 0) + (hasCodeOrCmd ? 10 : 0);
  checks.push({
    id: 'actionability',
    label: 'Actionable steps & commands',
    passed: actPts >= 15,
    points: actPts,
    maxPoints: 25,
  });
  if (!hasSteps)
    suggestions.push('Add ordered or bulleted execution steps so agents follow the procedure deterministically.');
  if (!hasCodeOrCmd) suggestions.push('Include concrete commands or code snippets in backticks.');

  // 3. Clarity & Structure (20 pts)
  const goodDesc = desc.length >= 16 && desc.length <= 280;
  const hasHeadings = /(?:^|\n)##?\s+\S/.test(body);
  const goodLen = body.length >= 80 && body.length <= 16_000;
  const clarPts = (goodDesc ? 8 : 2) + (hasHeadings ? 6 : 0) + (goodLen ? 6 : 2);
  checks.push({
    id: 'clarity',
    label: 'Description, headings & bounded length',
    passed: clarPts >= 14,
    points: clarPts,
    maxPoints: 20,
  });
  if (!goodDesc) suggestions.push('Keep the skill description clear and concise (16–280 characters).');
  if (!hasHeadings)
    suggestions.push('Organize sections with markdown headings (e.g. ## When to use, ## Steps, ## Verification).');

  // 4. Verification & Reusability (15 pts)
  const hasVerify = /\b(verif|test|check|assert|confirm|pitfall|avoid|edge case)\b/i.test(body);
  const hasRefs = Object.keys(refs).length > 0 || body.includes('```');
  const reusePts = (hasVerify ? 10 : 0) + (hasRefs ? 5 : 0);
  checks.push({
    id: 'verification',
    label: 'Verification criteria & examples',
    passed: reusePts >= 10,
    points: reusePts,
    maxPoints: 15,
  });
  if (!hasVerify) suggestions.push('Add a verification or pitfalls checklist so agents validate the outcome.');

  const score = checks.reduce((sum, c) => sum + c.points, 0);
  const grade: SkillEvalResult['grade'] =
    score >= 90 ? 'A' : score >= 80 ? 'B' : score >= 70 ? 'C' : score >= 55 ? 'D' : 'F';

  return {
    skill: skill.name,
    score,
    grade,
    pass: security.safe && score >= 70,
    security,
    checks,
    suggestions,
  };
}
