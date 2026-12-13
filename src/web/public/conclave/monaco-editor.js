/**
 * @fileoverview Built-in Monaco Code Editor panel for Conclave workspaces.
 *
 * Self-hosts Monaco from `${BASE}vendor/monaco/vs` (zero external CDN), pairs with
 * `/api/workspaces/:id/files` and `/api/workspaces/:id/file-content`, displays Git
 * change badges, supports Cmd/Ctrl+S saving, and sends highlighted snippets straight
 * to the workspace's agent in `#general`.
 */
import { html, useEffect, useRef, useState } from './vendor/htm-preact-standalone-3.1.1.js';
import { api, errorText } from './api.js';
import { ActionStatus, actionRequest, usePageAction } from './page-controls.js';
import { BASE } from './router.js';

const enc = encodeURIComponent;

function languageForPath(path) {
  const ext = String(path || '')
    .split('.')
    .pop()
    ?.toLowerCase();
  const map = {
    ts: 'typescript',
    tsx: 'typescript',
    mts: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    json: 'json',
    md: 'markdown',
    css: 'css',
    scss: 'scss',
    html: 'html',
    htm: 'html',
    py: 'python',
    rs: 'rust',
    go: 'go',
    sh: 'shell',
    bash: 'shell',
    yml: 'yaml',
    yaml: 'yaml',
    sql: 'sql',
    xml: 'xml',
    dockerfile: 'dockerfile',
  };
  return map[ext] || 'plaintext';
}

let monacoLoadPromise = null;
function loadMonaco() {
  if (typeof window === 'undefined') return Promise.resolve(null);
  if (window.monaco?.editor) return Promise.resolve(window.monaco);
  if (monacoLoadPromise) return monacoLoadPromise;
  monacoLoadPromise = new Promise((resolve) => {
    const baseVs = `${BASE}vendor/monaco/vs`;
    const finish = () => {
      if (typeof window.require !== 'function') {
        resolve(null);
        return;
      }
      window.MonacoEnvironment = {
        getWorkerUrl: () =>
          `data:text/javascript;charset=utf-8,${encodeURIComponent(
            `self.MonacoEnvironment={baseUrl:'${location.origin}${baseVs}/'};importScripts('${location.origin}${baseVs}/base/worker/workerMain.js');`
          )}`,
      };
      window.require.config({ paths: { vs: baseVs } });
      window.require(
        ['vs/editor/editor.main'],
        () => resolve(window.monaco || null),
        () => resolve(null)
      );
    };
    if (typeof window.require === 'function') {
      finish();
      return;
    }
    const script = document.createElement('script');
    script.src = `${baseVs}/loader.js`;
    script.async = true;
    script.onload = finish;
    script.onerror = () => resolve(null);
    document.head.appendChild(script);
  });
  return monacoLoadPromise;
}

export function WorkspaceCodeEditor({ ws }) {
  const [files, setFiles] = useState([]);
  const [filter, setFilter] = useState('');
  const [activePath, setActivePath] = useState('');
  const [content, setContent] = useState('');
  const [savedContent, setSavedContent] = useState('');
  const [monacoReady, setMonacoReady] = useState(false);
  const [monacoFailed, setMonacoFailed] = useState(false);
  const containerRef = useRef(null);
  const editorRef = useRef(null);
  const action = usePageAction();

  const dirty = activePath !== '' && content !== savedContent;

  const loadFiles = async () => {
    if (!ws?.id) return;
    const r = await api(`api/workspaces/${enc(ws.id)}/code/files`);
    if (r.ok) setFiles(Array.isArray(r.json?.data?.entries) ? r.json.data.entries : []);
  };

  useEffect(() => {
    void loadFiles();
  }, [ws?.id]);

  const openFile = async (relPath) => {
    const r = await api(`api/workspaces/${enc(ws.id)}/code/file-content?path=${enc(relPath)}`);
    if (!r.ok) {
      action.fail(errorText(r, 'Could not open file.'));
      return;
    }
    const text = String(r.json?.data?.content ?? '');
    setActivePath(relPath);
    setContent(text);
    setSavedContent(text);
    if (editorRef.current && window.monaco) {
      const model = editorRef.current.getModel();
      if (model) {
        window.monaco.editor.setModelLanguage(model, languageForPath(relPath));
        if (model.getValue() !== text) model.setValue(text);
      }
    }
  };

  const saveFile = () => {
    if (!activePath) return;
    const value = editorRef.current ? editorRef.current.getValue() : content;
    void action.run(`Saving ${activePath}…`, async () => {
      await actionRequest(
        `api/workspaces/${enc(ws.id)}/code/file-content`,
        { method: 'PUT', body: { path: activePath, content: value } },
        'Could not save file.'
      );
      setContent(value);
      setSavedContent(value);
      await loadFiles();
      return `Saved ${activePath}.`;
    });
  };

  const saveRef = useRef(null);
  saveRef.current = saveFile;

  const sendSelectionToAgent = () => {
    if (!activePath) return;
    let snippet = '';
    let rangeLabel = '';
    if (editorRef.current) {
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

  useEffect(() => {
    if (!activePath || !containerRef.current) return;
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
          setContent(ed.getValue());
        });
        ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
          saveRef.current?.();
        });
        editorRef.current = ed;
      }
      setMonacoReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [activePath]);

  useEffect(
    () => () => {
      editorRef.current?.dispose?.();
      editorRef.current = null;
    },
    []
  );

  const q = filter.trim().toLowerCase();
  const visibleFiles = files.filter((f) => f.kind === 'file' && (!q || f.path.toLowerCase().includes(q)));

  return html`<div class="stack">
    <div class="pg-row-between">
      <div class="pg-actions">
        <input
          aria-label="Filter workspace files"
          placeholder="Filter files (src/, .ts, .json)…"
          value=${filter}
          onInput=${(e) => setFilter(e.currentTarget.value)}
        />
        <button type="button" class="btn small" onClick=${loadFiles}>Refresh</button>
      </div>
      <div class="pg-actions">
        ${activePath && html`<span class="meta mono">${activePath}${dirty ? ' • unsaved' : ''}</span>`}
        <button
          type="button"
          class="btn small"
          disabled=${!activePath || !!action.busy}
          onClick=${sendSelectionToAgent}
        >
          Send selection to agent
        </button>
        <button type="button" class="btn small primary" disabled=${!dirty || !!action.busy} onClick=${saveFile}>
          Save
        </button>
      </div>
    </div>
    <${ActionStatus} action=${action} />
    <div class="v2-editor-shell">
      <ul class="v2-editor-tree" aria-label="Workspace files">
        ${visibleFiles.length === 0
          ? html`<li class="meta">No matching files.</li>`
          : visibleFiles.slice(0, 200).map(
              (f) =>
                html`<li key=${f.path}>
                  <button
                    type="button"
                    class=${'v2-tree-btn' + (activePath === f.path ? ' active' : '')}
                    onClick=${() => openFile(f.path)}
                  >
                    <span class="mono">${f.path}</span>
                    ${f.gitStatus && html`<span class="badge">${f.gitStatus}</span>`}
                  </button>
                </li>`
            )}
      </ul>
      <div class="v2-editor-pane">
        ${!activePath
          ? html`<p class="pg-none">Select a file from the left tree to edit with Monaco (Cmd/Ctrl+S saves).</p>`
          : monacoFailed
            ? html`<textarea
                class="mono v2-editor-fallback"
                aria-label="Code editor"
                value=${content}
                onInput=${(e) => setContent(e.currentTarget.value)}
              />`
            : html`<div
                ref=${containerRef}
                class="v2-monaco-host"
                aria-label=${monacoReady ? `Monaco editor: ${activePath}` : 'Loading Monaco editor'}
              />`}
      </div>
    </div>
  </div>`;
}
