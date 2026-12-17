/**
 * @fileoverview Private Team Skill Registry & Org Policy Scanner stub (ConclaveHub Pro feature).
 *
 * Full implementation lives in `conclavehub-pro/src/agents/team-skills.ts` (`team-skills`).
 */
import { AgentStoreError } from './agent-store.js';
import type { SkillRiskLevel, SkillScanFinding } from './skill-scanner.js';

export interface TeamSkillRecord {
  id: string;
  name: string;
  summary: string;
  body: string;
  status: 'draft' | 'approved' | 'pinned' | 'quarantined';
  risk: SkillRiskLevel;
  findings: SkillScanFinding[];
  createdBy: string;
  approvedBy?: string;
  createdAt: number;
  updatedAt: number;
}

const proRequired = () => new AgentStoreError('Team Skill Registry requires ConclaveHub Pro', 'forbidden');

export function listTeamSkills(): TeamSkillRecord[] {
  throw proRequired();
}

export function createTeamSkill(_input: unknown, _by: string): TeamSkillRecord {
  throw proRequired();
}

export function setTeamSkillStatus(_id: string, _status: TeamSkillRecord['status'], _by: string): TeamSkillRecord {
  throw proRequired();
}

export function deleteTeamSkill(_id: string): boolean {
  throw proRequired();
}

export async function syncTeamSkillsToAgents(): Promise<{ syncedAgents: number; skills: number }> {
  throw proRequired();
}
