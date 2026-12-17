/**
 * @fileoverview Built-in self-hosted Monaco Code Editor for ConclaveHub workspaces (Orca IDE parity).
 *
 * Features:
 * - Multi-tab open files strip with dirty indicators and unsaved-close confirmation
 * - Side-by-side Monaco Diff Editor (HEAD vs working copy)
 * - 4-tab sidebar: Files (with create/delete), Search (Cmd+Shift+F ripgrep), Git (stage/unstage/commit), PRs (gh CLI)
 * - Send selected code snippet directly to #general mentioning workspace lead
 */
import { html, useEffect, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { uiConfirm } from './modal.js';
import { ActionStatus, actionRequest, usePageAction } from './page-controls.js';
import { BASE, navigate } from './router.js';

const enc = encodeURIComponent;

const EXT_LANG = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  json: 'json',
  css: 'css',
  scss: 'scss',
  html: 'html',
  htm: 'html',
  md: 'markdown',
  py: 'python',
  rs: 'rust',
  go: 'go',
  sh: 'shell',
  bash: 'shell',
  zsh: 'shell',
  yml: 'yaml',
  yaml: 'yaml',
  sql: 'sql',
  xml: 'xml',
  svg: 'xml',
  kt: 'kotlin',
  java: 'java',
  c: 'c',
  h: 'c',
  cpp: 'cpp',
  hpp: 'cpp',
  dockerfile: 'dockerfile',
};

function languageForPath(relPath) {
  const lower = String(relPath || '').toLowerCase();
  const base = lower.split('/').pop() || '';
  if (base === 'dockerfile' || base.endsWith('.dockerfile')) return 'dockerfile';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return 'plaintext';
  return EXT_LANG[base.slice(dot + 1)] || 'plaintext';
}

// Explorer icons after VS Code's Seti theme: a short coloured glyph per file type, a folder for folders.
const ICONS = [
  [/^(dockerfile|.*\.dockerfile)$/, '🐳', 'cobalt'],
  [/^\.git(ignore|attributes|modules)$/, 'git', 'error'],
  [/^package(-lock)?\.json$/, 'npm', 'error'],
  [/\.(ts|tsx|mts|cts)$/, 'TS', 'cobalt'],
  [/\.(js|jsx|mjs|cjs)$/, 'JS', 'amber'],
  [/\.json5?$/, '{}', 'amber'],
  [/\.(md|markdown|mdx)$/, 'M↓', 'info'],
  [/\.(css|scss|sass|less)$/, '#', 'violet'],
  [/\.html?$/, '<>', 'error'],
  [/\.py$/, 'py', 'cobalt'],
  [/\.(go|rs|java|c|h|cpp|hpp|rb|php|kt|swift)$/, '{ }', 'teal'],
  [/\.(sh|bash|zsh|fish)$/, '$', 'ok'],
  [/\.(ya?ml|toml|ini|env|conf|lock)$|^\.env/, '⚙', 'muted'],
  [/\.(png|jpe?g|gif|webp|svg|ico|avif)$/, '▣', 'violet'],
  [/^(license|licence)(\..*)?$/, '§', 'amber'],
];
export function fileIcon(name) {
  const lower = name.toLowerCase();
  const hit = ICONS.find(([re]) => re.test(lower));
  return hit ? { glyph: hit[1], tone: hit[2] } : { glyph: '≡', tone: 'muted' };
}

let monacoLoadPromise = null;
function loadMonaco() {
  if (window.monaco?.editor) return Promise.resolve(window.monaco);
  if (monacoLoadPromise) return monacoLoadPromise;
  monacoLoadPromise = new Promise((resolve) => {
    const vsBase = `${BASE}vendor/monaco/vs`;
    const finish = () => {
      if (!window.require) {
        resolve(null);
        return;
      }
      window.require.config({ paths: { vs: vsBase } });
      window.require(
        ['vs/editor/editor.main'],
        () => resolve(window.monaco ?? null),
        () => resolve(null)
      );
    };
    if (window.require) {
      finish();
      return;
    }
    const script = document.createElement('script');
    script.src = `${vsBase}/loader.js`;
    script.async = true;
    script.onload = finish;
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });
  return monacoLoadPromise;
}

// Explorer rows as VS Code draws them: folders first, then files, each level sorted by name. A folder's
// children are listed only while it is open (all of them while a filter is typed).
export function explorerRows(files, openDirs, expandAll = false) {
  const root = { dirs: new Map(), files: [] };
  for (const f of files) {
    const parts = f.path.split('/');
    let node = root;
    for (let i = 0; i < parts.length - 1; i++) {
      const key = parts.slice(0, i + 1).join('/');
      if (!node.dirs.has(key)) node.dirs.set(key, { name: parts[i], dirs: new Map(), files: [] });
      node = node.dirs.get(key);
    }
    node.files.push(f);
  }
  const rows = [];
  const walk = (node, depth) => {
    for (const [path, d] of [...node.dirs].sort((a, b) => a[1].name.localeCompare(b[1].name))) {
      const open = expandAll || openDirs.has(path);
      rows.push({ dir: true, path, name: d.name, depth, open });
      if (open) walk(d, depth + 1);
    }
    for (const f of [...node.files].sort((a, b) => a.path.localeCompare(b.path)))
      rows.push({ dir: false, path: f.path, name: f.path.split('/').pop(), depth, gitStatus: f.gitStatus });
  };
  walk(root, 0);
  return rows;
}

function Icon({ name, dir, open }) {
  if (dir)
    return html`<svg class="code-ico folder" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path d=${open ? 'M3 7V5h7l2 2h9v3H6l-3 9z M3 19l3-9h17l-3 9z' : 'M3 5h7l2 2h9v12H3z'} />
    </svg>`;
  const { glyph, tone } = fileIcon(name);
  return html`<span class=${'code-ico i-' + tone} aria-hidden="true">${glyph}</span>`;
}

export function WorkspaceCodeEditor({ ws, renderMarkdown }) {
  const [openDirs, setOpenDirs] = useState(() => new Set());
  const toggleDir = (path) =>
    setOpenDirs((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  const [files, setFiles] = useState([]);
  const [sideTab, setSideTab] = useState('files'); // files | search | git | prs
  // As in VS Code, the active activity button folds the side panel away; on a phone it floats over the
  // editor and folds once a file is opened.
  const narrow = () => matchMedia('(max-width: 768px)').matches;
  const [sideOpen, setSideOpen] = useState(true);
  const [filter, setFilter] = useState('');
  const [newFilePath, setNewFilePath] = useState('');
  const [creatingFile, setCreatingFile] = useState(false);

  // Multi-tab state: [{ path, content, savedContent }]
  const [openTabs, setOpenTabs] = useState([]);
  const [activePath, setActivePath] = useState('');
  // A file opened from search, git or a tab reveals itself in the tree.
  useEffect(() => {
    const parts = activePath.split('/').slice(0, -1);
    if (parts.length)
      setOpenDirs((prev) => new Set([...prev, ...parts.map((_, i) => parts.slice(0, i + 1).join('/'))]));
  }, [activePath]);
  const [viewMode, setViewMode] = useState('edit'); // edit | diff
  // Markdown opens rendered, like VS Code's preview; the toggle shows its source in the editor.
  const [mdSource, setMdSource] = useState(false);
  const isMd = languageForPath(activePath) === 'markdown' && !!renderMarkdown;
  const mode = viewMode === 'diff' ? 'diff' : isMd && !mdSource ? 'preview' : 'edit';
  const [diffHead, setDiffHead] = useState('');

  // Search / Git / PRs state
  const [searchQ, setSearchQ] = useState('');
  const [searchMatches, setSearchMatches] = useState([]);
  const [gitState, setGitState] = useState(null);
  const [commitMsg, setCommitMsg] = useState('');
  const [prState, setPrState] = useState(null);
  const [prTitle, setPrTitle] = useState('');
  const [prBody, setPrBody] = useState('');

  const [monacoReady, setMonacoReady] = useState(false);
  const [monacoFailed, setMonacoFailed] = useState(false);
  const editorRef = useRef(null);
  const diffEditorRef = useRef(null);
  const containerRef = useRef(null);
  const diffContainerRef = useRef(null);
  const pendingLineRef = useRef(null);
  const action = usePageAction();

  const activeTab = openTabs.find((t) => t.path === activePath) ?? null;
  const content = activeTab?.content ?? '';
  const dirty = !!activeTab && activeTab.content !== activeTab.savedContent;

  const updateTabContent = (path, nextVal) => {
    setOpenTabs((prev) => prev.map((t) => (t.path === path ? { ...t, content: nextVal } : t)));
  };

  const loadFiles = async () => {
    if (!ws?.id) return;
    const r = await api(`api/workspaces/${enc(ws.id)}/code/files`);
    if (r.ok) setFiles(Array.isArray(r.json?.data?.entries) ? r.json.data.entries : []);
  };

  const loadGit = async () => {
    if (!ws?.id) return;
    const r = await api(`api/workspaces/${enc(ws.id)}/code/git/status`);
    if (r.ok) setGitState(r.json?.data ?? null);
  };

  const isHtml = /\.html?$/i.test(activePath);

  const loadPrs = async () => {
    if (!ws?.id) return;
    const r = await api(`api/workspaces/${enc(ws.id)}/code/prs`);
    if (r.ok) setPrState(r.json?.data ?? null);
  };

  useEffect(() => {
    void loadFiles();
    const qs = new URLSearchParams(location.search);
    const reqFile = qs.get('file');
    const reqLine = Number(qs.get('line') || 0);
    if (reqFile && ws?.id) {
      void openFile(reqFile, Number.isFinite(reqLine) && reqLine > 0 ? reqLine : undefined);
    }
  }, [ws?.id]);

  useEffect(() => {
    if (sideTab === 'git') void loadGit();
    if (sideTab === 'prs') void loadPrs();
  }, [sideTab, ws?.id]);

  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSideTab('search');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const openFile = async (relPath, jumpLine = null) => {
    if (narrow()) setSideOpen(false);
    const existing = openTabs.find((t) => t.path === relPath);
    if (existing) {
      setActivePath(relPath);
      if (jumpLine) pendingLineRef.current = jumpLine;
      return;
    }
    const r = await api(`api/workspaces/${enc(ws.id)}/code/file-content?path=${enc(relPath)}`);
    if (!r.ok) {
      action.run('Open file', () => {
        throw new Error(errorText(r, 'Could not open file.'));
      });
      return;
    }
    const text = String(r.json?.data?.content ?? '');
    setOpenTabs((prev) => [...prev, { path: relPath, content: text, savedContent: text }]);
    setActivePath(relPath);
    if (jumpLine) pendingLineRef.current = jumpLine;
  };

  const closeTab = async (relPath) => {
    const tab = openTabs.find((t) => t.path === relPath);
    if (tab && tab.content !== tab.savedContent && !(await uiConfirm(`Close ${relPath} with unsaved changes?`))) return;
    setOpenTabs((prev) => {
      const next = prev.filter((t) => t.path !== relPath);
      if (activePath === relPath) setActivePath(next[next.length - 1]?.path ?? '');
      return next;
    });
  };

  const saveFile = () => {
    if (!activePath) return;
    const value = mode === 'edit' && editorRef.current ? editorRef.current.getValue() : content;
    const targetPath = activePath;
    void action.run(`Saving ${targetPath}…`, async () => {
      await actionRequest(
        `api/workspaces/${enc(ws.id)}/code/file-content`,
        { method: 'PUT', body: { path: targetPath, content: value } },
        'Could not save file.'
      );
      setOpenTabs((prev) =>
        prev.map((t) => (t.path === targetPath ? { ...t, content: value, savedContent: value } : t))
      );
      await loadFiles();
      if (sideTab === 'git') await loadGit();
      return `Saved ${targetPath}.`;
    });
  };

  const saveRef = useRef(null);
  saveRef.current = saveFile;
  const activePathRef = useRef('');
  activePathRef.current = activePath;

  const createFile = (e) => {
    e.preventDefault();
    const rel = newFilePath.trim();
    if (!rel) return;
    void action.run(`Creating ${rel}…`, async () => {
      await actionRequest(
        `api/workspaces/${enc(ws.id)}/code/file`,
        { method: 'POST', body: { path: rel, content: '' } },
        'Could not create file.'
      );
      setNewFilePath('');
      setCreatingFile(false);
      await loadFiles();
      await openFile(rel);
      return `Created ${rel}.`;
    });
  };

  const deleteActiveFile = async () => {
    if (!activePath || !(await uiConfirm(`Delete ${activePath} from disk?`))) return;
    const targetPath = activePath;
    void action.run(`Deleting ${targetPath}…`, async () => {
      await actionRequest(
        `api/workspaces/${enc(ws.id)}/code/file?path=${enc(targetPath)}`,
        { method: 'DELETE' },
        'Could not delete file.'
      );
      setOpenTabs((prev) => {
        const next = prev.filter((t) => t.path !== targetPath);
        setActivePath(next[next.length - 1]?.path ?? '');
        return next;
      });
      await loadFiles();
      return `Deleted ${targetPath}.`;
    });
  };

  const runSearch = (e) => {
    e.preventDefault();
    if (searchQ.trim().length < 2) return;
    void action.run('Searching workspace…', async () => {
      const r = await actionRequest(
        `api/workspaces/${enc(ws.id)}/code/search?q=${enc(searchQ.trim())}`,
        undefined,
        'Search failed.'
      );
      const list = Array.isArray(r.json?.data?.matches) ? r.json.data.matches : [];
      setSearchMatches(list);
      return `Found ${list.length} match(es).`;
    });
  };

  const toggleDiffMode = async () => {
    if (viewMode === 'diff') {
      setViewMode('edit');
      return;
    }
    if (!activePath) return;
    const r = await api(`api/workspaces/${enc(ws.id)}/code/git-diff?path=${enc(activePath)}`);
    setDiffHead(r.ok ? String(r.json?.data?.original ?? '') : '');
    setViewMode('diff');
  };

  const sendSelectionToAgent = () => {
    if (!activePath) return;
    let snippet = '';
    let rangeLabel = '';
    if (editorRef.current && mode === 'edit') {
      const sel = editorRef.current.getSelection();
      const model = editorRef.current.getModel();
      if (sel && model && !sel.isEmpty()) {
        snippet = model.getValueInRange(sel);
        rangeLabel = `:${sel.startLineNumber}-${sel.endLineNumber}`;
      } else if (model) {
        snippet = model.getValue().slice(0, 1500);
      }
    } else {
      snippet = content.slice(0, 1500);
    }
    if (!snippet.trim()) return;
    void action.run('Sending code selection to agent…', async () => {
      const leadMention = ws.lead ? `@${ws.lead} ` : '';
      const lang = languageForPath(activePath);
      const text = `${leadMention}Code context from \`${activePath}${rangeLabel}\`:\n\`\`\`${lang}\n${snippet.slice(0, 3000)}\n\`\`\``;
      await actionRequest(
        `api/workspaces/${enc(ws.id)}/channels/general/messages`,
        { method: 'POST', body: { text } },
        'Could not post code snippet.'
      );
      return `Sent ${activePath}${rangeLabel} to #general.`;
    });
  };

  // Mount/update main Monaco edit instance
  useEffect(() => {
    if (mode !== 'edit' || !activePath || !containerRef.current) {
      if (mode !== 'edit') {
        editorRef.current?.dispose?.();
        editorRef.current = null;
      }
      return;
    }
    let cancelled = false;
    void loadMonaco().then((monaco) => {
      if (cancelled || !containerRef.current) return;
      if (!monaco?.editor) {
        setMonacoFailed(true);
        return;
      }
      if (!editorRef.current) {
        const isDark = document.documentElement.dataset.theme === 'dark';
        const ed = monaco.editor.create(containerRef.current, {
          value: content,
          language: languageForPath(activePath),
          theme: isDark ? 'vs-dark' : 'vs',
          automaticLayout: true,
          minimap: { enabled: false },
          fontSize: 13,
          lineNumbers: 'on',
          scrollBeyondLastLine: false,
          wordWrap: 'on',
        });
        ed.onDidChangeModelContent(() => {
          const curPath = activePathRef.current;
          if (curPath) updateTabContent(curPath, ed.getValue());
        });
        ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
          saveRef.current?.();
        });
        editorRef.current = ed;
      } else {
        const model = editorRef.current.getModel();
        if (model) {
          monaco.editor.setModelLanguage(model, languageForPath(activePath));
          if (model.getValue() !== content) model.setValue(content);
        }
      }
      if (pendingLineRef.current) {
        const ln = pendingLineRef.current;
        pendingLineRef.current = null;
        editorRef.current.revealLineInCenter(ln);
        editorRef.current.setPosition({ lineNumber: ln, column: 1 });
      }
      setMonacoReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [activePath, mode]);

  // Mount/update Monaco side-by-side Diff Editor
  useEffect(() => {
    if (viewMode !== 'diff' || !activePath || !diffContainerRef.current) {
      diffEditorRef.current?.dispose?.();
      diffEditorRef.current = null;
      return;
    }
    let cancelled = false;
    void loadMonaco().then((monaco) => {
      if (cancelled || !diffContainerRef.current || !monaco?.editor) return;
      diffEditorRef.current?.dispose?.();
      const isDark = document.documentElement.dataset.theme === 'dark';
      const diffEd = monaco.editor.createDiffEditor(diffContainerRef.current, {
        theme: isDark ? 'vs-dark' : 'vs',
        automaticLayout: true,
        readOnly: true,
        renderSideBySide: true,
        fontSize: 13,
      });
      const lang = languageForPath(activePath);
      diffEd.setModel({
        original: monaco.editor.createModel(diffHead, lang),
        modified: monaco.editor.createModel(content, lang),
      });
      diffEditorRef.current = diffEd;
    });
    return () => {
      cancelled = true;
      diffEditorRef.current?.dispose?.();
      diffEditorRef.current = null;
    };
  }, [viewMode, activePath, diffHead]);

  useEffect(
    () => () => {
      editorRef.current?.dispose?.();
      editorRef.current = null;
      diffEditorRef.current?.dispose?.();
      diffEditorRef.current = null;
    },
    []
  );

  const q = filter.trim().toLowerCase();
  const visibleFiles = files.filter((f) => f.kind === 'file' && (!q || f.path.toLowerCase().includes(q)));

  const stagePaths = (paths, all = false) =>
    action.run('Staging…', async () => {
      await actionRequest(`api/workspaces/${enc(ws.id)}/code/git/stage`, {
        method: 'POST',
        body: all ? { all: true } : { paths },
      });
      await loadGit();
      await loadFiles();
      return all ? 'Staged all changes.' : `Staged ${paths.join(', ')}.`;
    });

  const unstagePaths = (paths) =>
    action.run('Unstaging…', async () => {
      await actionRequest(`api/workspaces/${enc(ws.id)}/code/git/unstage`, { method: 'POST', body: { paths } });
      await loadGit();
      return `Unstaged ${paths.join(', ')}.`;
    });

  const commitChanges = (e) => {
    e.preventDefault();
    if (!commitMsg.trim()) return;
    void action.run('Committing…', async () => {
      const r = await actionRequest(
        `api/workspaces/${enc(ws.id)}/code/git/commit`,
        { method: 'POST', body: { message: commitMsg.trim() } },
        'Stage files before committing.'
      );
      setCommitMsg('');
      await loadGit();
      await loadFiles();
      return r.json?.data?.output?.split('\n')[0] || 'Commit created.';
    });
  };

  const createPr = (e) => {
    e.preventDefault();
    if (!prTitle.trim()) return;
    void action.run('Creating PR…', async () => {
      const r = await actionRequest(
        `api/workspaces/${enc(ws.id)}/code/prs`,
        { method: 'POST', body: { title: prTitle.trim(), body: prBody.trim() } },
        'Ensure branch is pushed and gh CLI is logged in.'
      );
      setPrTitle('');
      setPrBody('');
      await loadPrs();
      return `PR created: ${r.json?.data?.url || 'done'}`;
    });
  };

  const SIDE = [
    ['files', 'Explorer', 'M4 4h6l2 2h8v14H4z'],
    ['search', 'Search', 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-5-5'],
    [
      'git',
      'Source control',
      'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
    ],
    ['prs', 'Pull requests', 'M6 3v18M18 21V9a3 3 0 0 0-3-3h-4M13 3l-3 3 3 3'],
  ];
  // VS Code's layout: activity bar, side panel, tabs over the editor with a breadcrumb, status bar.
  return html`<div class=${sideOpen ? 'code-ws' : 'code-ws side-closed'}>
    <nav class="code-activity" role="tablist" aria-label="Editor sidebar" aria-orientation="vertical">
      ${SIDE.map(
        ([k, label, d]) =>
          html`<button
            key=${k}
            type="button"
            role="tab"
            aria-selected=${sideTab === k}
            title=${label}
            aria-label=${label}
            class=${sideTab === k && sideOpen ? 'on' : ''}
            onClick=${() => (sideTab === k ? setSideOpen(!sideOpen) : (setSideTab(k), setSideOpen(true)))}
          >
            <svg
              width="22"
              height="22"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="1.7"
              aria-hidden="true"
            >
              <path d=${d} />
            </svg>
          </button>`
      )}
    </nav>

    <aside class="code-side">
      <h2 class="code-side-h">${SIDE.find(([k]) => k === sideTab)?.[1]}</h2>

      ${sideTab === 'files' &&
      html`<div class="stack" style="padding:4px">
          <div class="pg-actions">
            <input
              class="grow"
              aria-label="Filter workspace files"
              placeholder="Filter files…"
              value=${filter}
              onInput=${(e) => setFilter(e.currentTarget.value)}
            />
            <button type="button" class="btn small" onClick=${() => setCreatingFile((v) => !v)}>+ New</button>
          </div>
          ${creatingFile &&
          html`<form class="pg-actions" onSubmit=${createFile}>
            <input
              class="grow mono"
              aria-label="New file path"
              placeholder="src/helper.ts"
              value=${newFilePath}
              onInput=${(e) => setNewFilePath(e.currentTarget.value)}
              required
            />
            <button type="submit" class="btn small">Create</button>
          </form>`}
        </div>
        <div class="code-tree" role="tree" aria-label="Workspace files">
          ${explorerRows(visibleFiles, openDirs, !!q)
            .slice(0, 500)
            .map(
              (r) =>
                html`<button
                  key=${r.path}
                  type="button"
                  role="treeitem"
                  aria-expanded=${r.dir ? r.open : undefined}
                  class=${'code-node' + (r.dir ? ' dir' : '') + (activePath === r.path ? ' active' : '')}
                  style=${`--depth:${r.depth}`}
                  title=${r.path}
                  onClick=${() => (r.dir ? toggleDir(r.path) : openFile(r.path))}
                >
                  <span class="code-chev" aria-hidden="true">${r.dir ? (r.open ? '▾' : '▸') : ''}</span>
                  <${Icon} name=${r.name} dir=${r.dir} open=${r.open} />
                  <span class="code-file">${r.name}</span>
                  ${r.gitStatus && html`<span class="code-git">${r.gitStatus}</span>`}
                </button>`
            )}
        </div>
        ${visibleFiles.length === 0 && html`<span class="meta" style="padding:8px">No matching files.</span>`}`}
      ${sideTab === 'search' &&
      html`<div class="stack" style="padding:4px">
        <form class="pg-actions" onSubmit=${runSearch}>
          <input
            class="grow"
            aria-label="Workspace text search"
            placeholder="Search text (Cmd+Shift+F)…"
            value=${searchQ}
            onInput=${(e) => setSearchQ(e.currentTarget.value)}
          />
          <button type="submit" class="btn small">Find</button>
        </form>
        ${searchMatches.map(
          (m, i) =>
            html`<button
              key=${`${m.path}:${m.line}:${i}`}
              type="button"
              class="v2-tree-btn"
              onClick=${() => openFile(m.path, m.line)}
            >
              <span class="mono" title=${m.preview}>${m.path}:${m.line} — ${m.preview}</span>
            </button>`
        )}
        ${searchMatches.length === 0 && html`<span class="meta">Enter 2+ chars to search workspace files.</span>`}
      </div>`}
      ${sideTab === 'git' &&
      html`<div class="stack" style="padding:4px">
        ${!gitState?.isGitRepo
          ? html`<span class="meta">This workspace folder is not a Git repository.</span>`
          : html`<div class="pg-row-between">
                <span class="badge mono">${gitState.branch}</span>
                <button type="button" class="btn small" onClick=${() => stagePaths([], true)}>Stage all</button>
              </div>
              <form class="stack" onSubmit=${commitChanges}>
                <input
                  aria-label="Commit message"
                  placeholder="feat: commit message…"
                  value=${commitMsg}
                  onInput=${(e) => setCommitMsg(e.currentTarget.value)}
                  required
                />
                <button type="submit" class="btn small" disabled=${!!action.busy || !commitMsg.trim()}>
                  Commit staged
                </button>
              </form>
              ${gitState.staged?.length > 0 &&
              html`<span class="meta"><strong>Staged (${gitState.staged.length})</strong></span> ${gitState.staged.map(
                  (f) =>
                    html`<div key=${'s:' + f.path} class="pg-row-between">
                      <button type="button" class="v2-tree-btn" onClick=${() => openFile(f.path)}>
                        <span class="mono">${f.path}</span>
                      </button>
                      <button type="button" class="btn small" onClick=${() => unstagePaths([f.path])}>-</button>
                    </div>`
                )}`}
              ${gitState.unstaged?.length > 0 &&
              html`<span class="meta"><strong>Modified (${gitState.unstaged.length})</strong></span>
                ${gitState.unstaged.map(
                  (f) =>
                    html`<div key=${'u:' + f.path} class="pg-row-between">
                      <button type="button" class="v2-tree-btn" onClick=${() => openFile(f.path)}>
                        <span class="mono">${f.path}</span>
                      </button>
                      <button type="button" class="btn small" onClick=${() => stagePaths([f.path])}>+</button>
                    </div>`
                )}`}
              ${gitState.untracked?.length > 0 &&
              html`<span class="meta"><strong>Untracked (${gitState.untracked.length})</strong></span>
                ${gitState.untracked.map(
                  (p) =>
                    html`<div key=${'n:' + p} class="pg-row-between">
                      <button type="button" class="v2-tree-btn" onClick=${() => openFile(p)}>
                        <span class="mono">${p}</span>
                      </button>
                      <button type="button" class="btn small" onClick=${() => stagePaths([p])}>+</button>
                    </div>`
                )}`}`}
      </div>`}
      ${sideTab === 'prs' &&
      html`<div class="stack" style="padding:4px">
        ${!prState
          ? html`<span class="meta">Loading pull requests…</span>`
          : !prState.available
            ? html`<span class="meta">${prState.reason || 'GitHub CLI (`gh`) unavailable.'}</span>`
            : html`<form class="stack" onSubmit=${createPr}>
                  <input
                    aria-label="Pull request title"
                    placeholder="New PR title…"
                    value=${prTitle}
                    onInput=${(e) => setPrTitle(e.currentTarget.value)}
                    required
                  />
                  <textarea
                    rows="2"
                    aria-label="Pull request body"
                    placeholder="Summary…"
                    value=${prBody}
                    onInput=${(e) => setPrBody(e.currentTarget.value)}
                  ></textarea>
                  <button type="submit" class="btn small" disabled=${!!action.busy || !prTitle.trim()}>
                    Create PR
                  </button>
                </form>
                ${(prState.prs ?? []).map(
                  (pr) =>
                    html`<a
                      key=${pr.number}
                      class="v2-tree-btn"
                      href=${pr.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <span class="mono">#${pr.number} ${pr.title}</span>
                      <span class="badge">${pr.state}</span>
                    </a>`
                )}
                ${(prState.prs ?? []).length === 0 && html`<span class="meta">No open pull requests.</span>`}`}
      </div>`}
    </aside>

    <section class="code-main">
      ${openTabs.length > 0 &&
      html`<div class="code-tabs" role="tablist" aria-label="Open files">
        ${openTabs.map(
          (tab) =>
            html`<div key=${tab.path} class=${'code-tab' + (tab.path === activePath ? ' on' : '')}>
              <button type="button" class="code-tab-name" onClick=${() => setActivePath(tab.path)} title=${tab.path}>
                <${Icon} name=${tab.path.split('/').pop()} />${tab.path.split('/').pop()}${tab.content !==
                tab.savedContent
                  ? html`<i class="code-dot" aria-label="unsaved"></i>`
                  : ''}
              </button>
              <button
                type="button"
                class="code-tab-x"
                aria-label=${`Close ${tab.path}`}
                onClick=${() => closeTab(tab.path)}
              >
                ×
              </button>
            </div>`
        )}
      </div>`}
      ${activePath &&
      html`<div class="code-crumbs">
        <span class="code-path mono">${activePath.split('/').join(' › ')}</span>
        <span class="code-actions">
          ${isHtml &&
          html`<button
            type="button"
            class="btn small md-toggle"
            onClick=${() => navigate(`/w/${enc(ws.id)}/preview?file=${enc(activePath)}`)}
          >
            Preview
          </button>`}
          ${isMd &&
          viewMode !== 'diff' &&
          html`<button type="button" class="btn small md-toggle" onClick=${() => setMdSource(!mdSource)}>
            ${mdSource ? 'Preview' : 'Edit source'}
          </button>`}
          <button type="button" class="btn small" onClick=${toggleDiffMode}>
            ${viewMode === 'diff' ? 'Edit view' : 'Diff vs HEAD'}
          </button>
          <button type="button" class="btn small" disabled=${!!action.busy} onClick=${sendSelectionToAgent}>
            Send to agent
          </button>
          <button type="button" class="btn small" disabled=${!!action.busy} onClick=${deleteActiveFile}>Delete</button>
          <button type="button" class="btn small primary" disabled=${!!action.busy || !dirty} onClick=${saveFile}>
            Save
          </button>
        </span>
      </div>`}
      <div class="code-editor">
        ${!activePath
          ? html`<p class="code-empty">
              Open a file from the Explorer. <kbd>Cmd/Ctrl+S</kbd> saves; select code and use
              <strong>Send to agent</strong> to hand it to your agent.
            </p>`
          : mode === 'diff'
            ? html`<div key="monaco-diff" ref=${diffContainerRef} class="code-host"></div>`
            : mode === 'preview'
              ? html`<div class="code-host code-md">${renderMarkdown(content)}</div>`
              : monacoFailed
                ? html`<textarea
                    class="mono code-host code-fallback"
                    value=${content}
                    onInput=${(e) => updateTabContent(activePath, e.currentTarget.value)}
                  ></textarea>`
                : html`<div
                    key="monaco-edit"
                    ref=${containerRef}
                    class="code-host"
                    data-ready=${monacoReady ? '1' : '0'}
                  ></div>`}
      </div>
    </section>

    <footer class="code-status">
      ${gitState?.branch && html`<span class="mono">${gitState.branch}</span>`}
      <span class="grow"><${ActionStatus} action=${action} /></span>
      ${activePath && html`<span>${dirty ? 'Unsaved' : 'Saved'}</span><span>${languageForPath(activePath)}</span>`}
    </footer>
  </div>`;
}
