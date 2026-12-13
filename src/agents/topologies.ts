/**
 * @fileoverview Reusable Team & Workflow Topologies (Orca-style presets).
 *
 * One-click starter squad structures bundling roles, org reporting edges, suggested verification
 * recipe, and model tier guidance so users don't hand-wire every workspace from scratch.
 */

export interface TopologyMember {
  slot: string;
  roleId: string;
  label: string;
  tier: 'premium' | 'local';
  reportsTo: 'human' | string;
}

export interface TeamTopology {
  id: string;
  name: string;
  tagline: string;
  bestFor: string;
  suggestedVerify: string;
  members: TopologyMember[];
}

export const TEAM_TOPOLOGIES: readonly TeamTopology[] = [
  {
    id: 'feature-squad',
    name: 'Feature Build Squad',
    tagline: 'Lead architect + parallel frontend & backend builders + dedicated reviewer',
    bestFor: 'Full-stack product slices with parallel git worktrees and task DAGs',
    suggestedVerify: 'npm test',
    members: [
      { slot: 'lead', roleId: 'lead', label: 'Tech Lead', tier: 'premium', reportsTo: 'human' },
      { slot: 'backend', roleId: 'backend', label: 'Backend Engineer', tier: 'local', reportsTo: 'lead' },
      { slot: 'frontend', roleId: 'frontend', label: 'Frontend Engineer', tier: 'local', reportsTo: 'lead' },
      { slot: 'reviewer', roleId: 'reviewer', label: 'QA & Reviewer', tier: 'premium', reportsTo: 'lead' },
    ],
  },
  {
    id: 'code-review-trio',
    name: 'Code Review Trio',
    tagline: 'Implementer + security/correctness reviewer + test verifier',
    bestFor: 'Hardening PRs, security audits, and bug fixes with strict verification gates',
    suggestedVerify: 'npm run lint && npm test',
    members: [
      { slot: 'lead', roleId: 'reviewer', label: 'Lead Reviewer', tier: 'premium', reportsTo: 'human' },
      { slot: 'builder', roleId: 'backend', label: 'Implementer', tier: 'local', reportsTo: 'lead' },
      { slot: 'qa', roleId: 'qa', label: 'Test Engineer', tier: 'local', reportsTo: 'lead' },
    ],
  },
  {
    id: 'research-and-spec',
    name: 'Research & Spec Team',
    tagline: 'Lead strategist + deep researcher + technical writer',
    bestFor: 'Architecture RFCs, competitive research, and roadmap planning',
    suggestedVerify: '',
    members: [
      { slot: 'lead', roleId: 'lead', label: 'Lead Architect', tier: 'premium', reportsTo: 'human' },
      { slot: 'researcher', roleId: 'researcher', label: 'Researcher', tier: 'local', reportsTo: 'lead' },
      { slot: 'writer', roleId: 'writer', label: 'Spec Writer', tier: 'local', reportsTo: 'lead' },
    ],
  },
  {
    id: 'bug-hunt-pair',
    name: 'Bug Hunt Pair',
    tagline: 'Senior debugger + fast patch worker',
    bestFor: 'Root-cause triage, reproduction tests, and surgical fixes',
    suggestedVerify: 'npm test',
    members: [
      { slot: 'lead', roleId: 'lead', label: 'Debugger Lead', tier: 'premium', reportsTo: 'human' },
      { slot: 'worker', roleId: 'backend', label: 'Patch Worker', tier: 'local', reportsTo: 'lead' },
    ],
  },
  {
    id: 'solo-copilot',
    name: 'Solo Senior Partner',
    tagline: 'One persistent generalist agent with memory, skills, and cron',
    bestFor: 'Personal projects, daily PA briefs, and low-overhead solo hacking',
    suggestedVerify: 'npm test',
    members: [{ slot: 'lead', roleId: 'lead', label: 'Partner Agent', tier: 'premium', reportsTo: 'human' }],
  },
];

export function listTopologies(): readonly TeamTopology[] {
  return TEAM_TOPOLOGIES;
}

export function getTopology(id: string): TeamTopology | undefined {
  return TEAM_TOPOLOGIES.find((t) => t.id === id);
}
