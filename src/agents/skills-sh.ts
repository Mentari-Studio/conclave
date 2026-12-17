import { posix } from 'node:path';
import { z } from 'zod';
import { AgentStoreError } from './agent-store.js';
import { parseSkill, SKILL_BODY_MAX, SUPPORT_FILE_PATTERN } from './skill-store.js';

const linkPattern =
  /^https:\/\/(?:www\.)?skills\.sh\/([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_-][a-z0-9._-]{0,99})\/([a-z0-9][a-z0-9-]{0,63})\/?$/i;
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const commitInfo = z.object({ sha, commit: z.object({ tree: z.object({ sha }) }) });
const treeInfo = z.object({
  truncated: z.boolean(),
  tree: z.array(z.object({ path: z.string(), type: z.string(), mode: z.string(), size: z.number().optional() })),
});

async function githubText(url: string, maxBytes: number, signal: AbortSignal): Promise<string> {
  const response = await fetch(url, { redirect: 'error', signal, headers: { 'User-Agent': 'ConclaveHub' } }).catch(
    () => {
      throw new AgentStoreError('Could not reach GitHub for this skill.', 'refused');
    }
  );
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    const limited = response.status === 429 || response.headers.get('x-ratelimit-remaining') === '0';
    throw new AgentStoreError(
      limited ? 'GitHub rate limit reached. Try again later.' : 'Could not read this public GitHub skill.',
      'refused'
    );
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > maxBytes)
        throw new AgentStoreError('The skill or repository exceeds the import size limit.', 'invalid');
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    if (error instanceof AgentStoreError) throw error;
    throw new AgentStoreError('GitHub did not return a complete UTF-8 response.', 'refused');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function repoPath(path: string): string {
  const segments = path.split('/');
  if (segments.some((part) => !part || part === '.' || part === '..'))
    throw new AgentStoreError('The repository returned an invalid skill path.', 'invalid');
  return segments.map(encodeURIComponent).join('/');
}

export async function readSkillsShLink(link: string): Promise<{ files: Record<string, string>; sourceUrl: string }> {
  const match = linkPattern.exec(link.trim());
  if (!match)
    throw new AgentStoreError('Use a Skills.sh link in the form https://skills.sh/owner/repo/skill.', 'invalid');
  const [, owner, repo, slug] = match;
  const api = `https://api.github.com/repos/${owner}/${repo}`;
  const signal = AbortSignal.timeout(15_000);
  const commit = commitInfo.parse(JSON.parse(await githubText(`${api}/commits/HEAD`, 512_000, signal)));
  const { tree, truncated } = treeInfo.parse(
    JSON.parse(await githubText(`${api}/git/trees/${commit.commit.tree.sha}?recursive=1`, 8_000_000, signal))
  );
  if (truncated) throw new AgentStoreError('The GitHub repository is too large to find the skill reliably.', 'refused');
  const raw = `https://raw.githubusercontent.com/${owner}/${repo}/${commit.sha}`;
  const matches = tree.filter(({ path }) => path.endsWith(`/${slug}/SKILL.md`) || path === `${slug}/SKILL.md`);
  if (!matches.length) {
    const root = tree.find(({ path, mode }) => path === 'SKILL.md' && /^100(?:644|755)$/.test(mode));
    if (root && parseSkill(await githubText(`${raw}/SKILL.md`, SKILL_BODY_MAX * 4, signal), '').meta.name === slug)
      matches.push(root);
  }
  if (matches.length !== 1)
    throw new AgentStoreError(
      matches.length
        ? 'Multiple skill folders match this link.'
        : 'No matching SKILL.md was found in the public repository.',
      'invalid'
    );
  const manifest = matches[0].path;
  const directory = posix.dirname(manifest);
  const prefix = directory === '.' ? '' : directory + '/';
  const entries = tree.filter(({ path, type }) => path.startsWith(prefix) && type !== 'tree');
  if (entries.length > 21) throw new AgentStoreError('A skill can contain at most 20 support files.', 'invalid');
  const paths = entries.map(({ path, mode, size }) => {
    const local = path.slice(prefix.length);
    if (!/^100(?:644|755)$/.test(mode) || (local !== 'SKILL.md' && !SUPPORT_FILE_PATTERN.test(local)))
      throw new AgentStoreError(`Unsupported skill file: ${local.slice(0, 120)}.`, 'invalid');
    if (size !== undefined && size > SKILL_BODY_MAX * 4)
      throw new AgentStoreError('A skill file exceeds the import size limit.', 'invalid');
    return { local, path: repoPath(path) };
  });
  const files = Object.fromEntries(
    await Promise.all(
      paths.map(async ({ local, path }) => [local, await githubText(`${raw}/${path}`, SKILL_BODY_MAX * 4, signal)])
    )
  );
  return { files, sourceUrl: `https://github.com/${owner}/${repo}/blob/${commit.sha}/${repoPath(manifest)}` };
}

export interface SkillHubItem {
  slug: string;
  name: string;
  summary: string;
  category: string;
  link: string;
  tags: string[];
}

/** Curated starter catalog for the in-app Skill Hub browser (agentskills.io / skills.sh compatible). */
export const SKILL_HUB_CATALOG: readonly SkillHubItem[] = [
  {
    slug: 'find-skills',
    name: 'Find Skills',
    summary: 'Discover and evaluate community agent skills matching a workflow.',
    category: 'Meta',
    link: 'https://skills.sh/vercel-labs/skills/find-skills',
    tags: ['discovery', 'skills', 'registry'],
  },
  {
    slug: 'web-design-guidelines',
    name: 'Web Design Guidelines',
    summary: 'Audit frontend UI for accessibility, hierarchy, and web best practices.',
    category: 'Frontend',
    link: 'https://skills.sh/vercel-labs/agent-skills/web-design-guidelines',
    tags: ['ui', 'css', 'accessibility', 'audit'],
  },
  {
    slug: 'react-best-practices',
    name: 'React Best Practices',
    summary: 'Performance, state, and rendering guidelines for modern React apps.',
    category: 'Frontend',
    link: 'https://skills.sh/vercel-labs/agent-skills/vercel-react-best-practices',
    tags: ['react', 'frontend', 'performance'],
  },
  {
    slug: 'systematic-debugging',
    name: 'Systematic Debugging',
    summary: 'Root-cause reproduction, hypothesis ranking, and minimal regression fixes.',
    category: 'Engineering',
    link: 'https://skills.sh/obra/superpowers/systematic-debugging',
    tags: ['debug', 'triage', 'testing'],
  },
  {
    slug: 'test-driven-development',
    name: 'Test-Driven Development',
    summary: 'Write failing tests first, implement minimal pass, refactor safely.',
    category: 'Engineering',
    link: 'https://skills.sh/obra/superpowers/test-driven-development',
    tags: ['tdd', 'tests', 'quality'],
  },
  {
    slug: 'verification-before-completion',
    name: 'Verification Before Completion',
    summary: 'Run fresh verification commands and cite concrete evidence before claiming done.',
    category: 'Quality',
    link: 'https://skills.sh/obra/superpowers/verification-before-completion',
    tags: ['verify', 'ci', 'evidence'],
  },
];

export function searchSkillHub(query = ''): SkillHubItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...SKILL_HUB_CATALOG];
  const toks = q.split(/\s+/).filter(Boolean);
  return SKILL_HUB_CATALOG.filter((item) => {
    const hay = `${item.name} ${item.slug} ${item.summary} ${item.category} ${item.tags.join(' ')}`.toLowerCase();
    return toks.every((t) => hay.includes(t));
  });
}

const LIVE_HUB_CACHE = new Map<string, { at: number; items: SkillHubItem[] }>();
const LIVE_HUB_TTL_MS = 15 * 60_000;

/** Live remote Skill Hub search (`skills.sh` API) merged with the curated offline starter catalog. */
export async function searchSkillHubLive(query = '', fetchImpl: typeof fetch = fetch): Promise<SkillHubItem[]> {
  const local = searchSkillHub(query);
  const key = query.trim().toLowerCase();
  const cached = LIVE_HUB_CACHE.get(key);
  if (cached && Date.now() - cached.at < LIVE_HUB_TTL_MS) return cached.items;
  try {
    const url = `https://skills.sh/api/search?q=${encodeURIComponent(key || 'coding')}`;
    const res = await fetchImpl(url, {
      headers: { accept: 'application/json', 'user-agent': 'ConclaveHub' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return local;
    const raw = (await res.json()) as {
      skills?: Array<{
        slug?: string;
        name?: string;
        description?: string;
        category?: string;
        url?: string;
        tags?: string[];
      }>;
      items?: Array<{
        slug?: string;
        name?: string;
        description?: string;
        category?: string;
        url?: string;
        tags?: string[];
      }>;
    };
    const remoteList = Array.isArray(raw.skills) ? raw.skills : Array.isArray(raw.items) ? raw.items : [];
    const seen = new Set(local.map((x) => x.link));
    const merged: SkillHubItem[] = [...local];
    for (const r of remoteList.slice(0, 20)) {
      const link = typeof r.url === 'string' && linkPattern.test(r.url) ? r.url : '';
      if (!link || seen.has(link)) continue;
      seen.add(link);
      merged.push({
        slug: String(r.slug || r.name || 'skill').slice(0, 64),
        name: String(r.name || r.slug || 'Community Skill').slice(0, 80),
        summary: String(r.description || 'Community skill from skills.sh').slice(0, 220),
        category: String(r.category || 'Community').slice(0, 32),
        link,
        tags: Array.isArray(r.tags) ? r.tags.map((t) => String(t).slice(0, 24)).slice(0, 6) : ['community'],
      });
    }
    LIVE_HUB_CACHE.set(key, { at: Date.now(), items: merged });
    return merged;
  } catch {
    return local;
  }
}

/** Checks if a skill imported from a public GitHub/skills.sh source has a newer commit upstream. */
export async function checkSkillUpstreamUpdate(
  sourceUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<{ hasUpdate: boolean; currentSha?: string; latestSha?: string }> {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/blob\/([0-9a-f]{40})\//.exec(sourceUrl.trim());
  if (!m) return { hasUpdate: false };
  const [, owner, repo, currentSha] = m;
  try {
    const res = await fetchImpl(`https://api.github.com/repos/${owner}/${repo}/commits/HEAD`, {
      headers: { 'user-agent': 'ConclaveHub' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { hasUpdate: false, currentSha };
    const json = (await res.json()) as { sha?: string };
    const latestSha = typeof json.sha === 'string' ? json.sha : undefined;
    return { hasUpdate: !!latestSha && latestSha !== currentSha, currentSha, latestSha };
  } catch {
    return { hasUpdate: false, currentSha };
  }
}
