/**
 * @fileoverview Built-in self-hosted Monaco Code Editor for Conclave workspaces (Orca IDE parity).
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
import { BASE } from './router.js';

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

export function WorkspaceCodeEditor({ ws }) {
  const [files, setFiles] = useState([]);
  const [sideTab, setSideTab] = useState('files'); // files | search | git | prs
  const [filter, setFilter] = useState('');
  const [newFilePath, setNewFilePath] = useState('');
  const [creatingFile, setCreatingFile] = useState(false);

  // Multi-tab state: [{ path, content, savedContent }]
  const [openTabs, setOpenTabs] = useState([]);
  const [activePath, setActivePath] = useState('');
  const [viewMode, setViewMode] = useState('edit'); // edit | diff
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
    const value = viewMode === 'edit' && editorRef.current ? editorRef.current.getValue() : content;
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
    if (editorRef.current && viewMode === 'edit') {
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
    if (viewMode !== 'edit' || !activePath || !containerRef.current) {
      if (viewMode !== 'edit') {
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
  }, [activePath, viewMode]);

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

  return html`<div class="stack">
    <div class="pg-row-between">
      <div class="v2-side-tabs" role="tablist" aria-label="Editor sidebar mode">
        ${[
          ['files', 'Files'],
          ['search', 'Search'],
          ['git', 'Git'],
          ['prs', 'PRs'],
        ].map(
          ([k, label]) =>
            html`<button
              key=${k}
              type="button"
              role="tab"
              aria-selected=${sideTab === k}
              class=${'btn small' + (sideTab === k ? ' on' : '')}
              onClick=${() => setSideTab(k)}
            >
              ${label}
            </button>`
        )}
      </div>
      <div class="pg-actions">
        ${activePath &&
        html`<span class="meta mono">${activePath}${dirty ? ' • unsaved' : ''}</span>
          <button type="button" class="btn small" onClick=${toggleDiffMode}>
            ${viewMode === 'diff' ? 'Edit view' : 'Diff vs HEAD'}
          </button>
          <button type="button" class="btn small" disabled=${!!action.busy} onClick=${sendSelectionToAgent}>
            Send to agent
          </button>
          <button type="button" class="btn small" disabled=${!!action.busy} onClick=${deleteActiveFile}>Delete</button>
          <button type="button" class="btn small primary" disabled=${!!action.busy || !dirty} onClick=${saveFile}>
            Save
          </button>`}
      </div>
    </div>

    ${openTabs.length > 0 &&
    html`<div class="v2-tab-strip" role="tablist" aria-label="Open files">
      ${openTabs.map(
        (tab) =>
          html`<div key=${tab.path} class=${'v2-tab-chip' + (tab.path === activePath ? ' active' : '')}>
            <button type="button" class="v2-tab-name mono" onClick=${() => setActivePath(tab.path)} title=${tab.path}>
              ${tab.path.split('/').pop()}${tab.content !== tab.savedContent ? ' •' : ''}
            </button>
            <button
              type="button"
              class="v2-tab-close"
              aria-label=${`Close ${tab.path}`}
              onClick=${() => closeTab(tab.path)}
            >
              ×
            </button>
          </div>`
      )}
    </div>`}

    <div class="v2-editor-shell">
      <div class="v2-editor-tree">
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
          ${visibleFiles.slice(0, 200).map(
            (f) =>
              html`<button
                key=${f.path}
                type="button"
                class=${'v2-tree-btn' + (activePath === f.path ? ' active' : '')}
                onClick=${() => openFile(f.path)}
              >
                <span class="mono">${f.path}</span>
                ${f.gitStatus && html`<span class="badge warn">${f.gitStatus}</span>`}
              </button>`
          )}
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
                html`<span class="meta"><strong>Staged (${gitState.staged.length})</strong></span>
                  ${gitState.staged.map(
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
      </div>

      <div class="v2-editor-pane">
        ${!activePath
          ? html`<p class="pg-none" style="padding:24px">
              Select a file from the workspace tree to edit with Monaco, compare Diff vs HEAD, or search with
              <code>Cmd+Shift+F</code>.
            </p>`
          : viewMode === 'diff'
            ? html`<div key="monaco-diff" ref=${diffContainerRef} class="v2-monaco-host"></div>`
            : monacoFailed
              ? html`<textarea
                  class="mono v2-editor-fallback"
                  value=${content}
                  onInput=${(e) => updateTabContent(activePath, e.currentTarget.value)}
                ></textarea>`
              : html`<div
                  key="monaco-edit"
                  ref=${containerRef}
                  class="v2-monaco-host"
                  data-ready=${monacoReady ? '1' : '0'}
                ></div>`}
      </div>
    </div>
    <${ActionStatus} action=${action} />
  </div>`;
}
