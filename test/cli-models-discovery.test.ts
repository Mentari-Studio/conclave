import { describe, it, expect, beforeEach } from 'vitest';
import {
  clearCliModelsCacheForTests,
  parseAgyModelsOutput,
  parseClaudeModelCatalog,
  parseCodexModelsCache,
  parseGeminiModelsSource,
  parseOpenCodeModelsOutput,
} from '../src/web/cli-models-discovery.js';
import { WebServer } from '../src/web/server.js';

describe('cli-models-discovery', () => {
  beforeEach(() => {
    clearCliModelsCacheForTests();
  });

  it('parses Claude Code *-cc.json and published-*.json catalogs', () => {
    const ccJson = JSON.stringify({
      version: 2,
      catalog: {
        config: {
          models: [
            { id: 'claude-opus-5-5', name: 'Opus 5.5', section: 'main' },
            { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', section: 'main' },
            { id: 'claude-haiku-4-5-20251001', name: 'Haiku 4.5', section: 'overflow' },
          ],
        },
      },
    });
    const parsed = parseClaudeModelCatalog(ccJson);
    expect(parsed).toEqual([
      { id: 'claude-opus-5-5', label: 'Opus 5.5 (claude-opus-5-5)', group: 'Main' },
      { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5 (claude-sonnet-5-5)', group: 'Main' },
      { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5 (claude-haiku-4-5-20251001)', group: 'More models' },
    ]);

    const publishedInner = JSON.stringify({
      surfaces: {
        cc: {
          model_selector_state: [
            {
              models: [{ id: 'claude-fable-5-2', name: 'Fable 5.2', section: 'main' }],
            },
          ],
        },
      },
    });
    const publishedJson = JSON.stringify({
      documentBytes: Buffer.from(publishedInner, 'utf-8').toString('base64'),
    });
    expect(parseClaudeModelCatalog(publishedJson)).toEqual([
      { id: 'claude-fable-5-2', label: 'Fable 5.2 (claude-fable-5-2)', group: 'Main' },
    ]);
  });

  it('parses Codex models_cache.json skipping hidden models', () => {
    const raw = JSON.stringify({
      models: [
        { slug: 'gpt-6.3-astra', display_name: 'GPT-6.3-Astra', visibility: 'list' },
        { slug: 'gpt-reserve', display_name: 'GPT-Reserve', visibility: 'hide' },
        { slug: 'gpt-6.1-terra', display_name: 'GPT-6.1 Terra', visibility: 'list' },
      ],
    });
    expect(parseCodexModelsCache(raw)).toEqual([
      { id: 'gpt-6.3-astra', label: 'gpt-6.3-astra' },
      { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra (gpt-6.1-terra)' },
    ]);
  });

  it('parses agy models tab-separated output and groups by family', () => {
    const stdout = [
      'Fetching available models...',
      'gemini-4-neon-high\tGemini 4 Neon (High)',
      'claude-opus-5-5-high\tClaude Opus 5.5 (High)',
      'gpt-oss-120b\tGPT-OSS 120B',
    ].join('\n');
    expect(parseAgyModelsOutput(stdout)).toEqual([
      { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High) (gemini-4-neon-high)', group: 'Gemini' },
      { id: 'claude-opus-5-5-high', label: 'Claude Opus 5.5 (High) (claude-opus-5-5-high)', group: 'Claude' },
      { id: 'gpt-oss-120b', label: 'GPT-OSS 120B (gpt-oss-120b)', group: 'OpenAI' },
    ]);
  });

  it('parses opencode models grouped by provider prefix', () => {
    const stdout = [
      'opencode/big-pickle',
      'opencode/deepseek-v4.1-flash-free',
      'huggingface/deepseek-ai/DeepSeek-V4',
    ].join('\n');
    expect(parseOpenCodeModelsOutput(stdout)).toEqual([
      { id: 'opencode/big-pickle', label: 'opencode/big-pickle', group: 'opencode' },
      { id: 'opencode/deepseek-v4.1-flash-free', label: 'opencode/deepseek-v4.1-flash-free', group: 'opencode' },
      {
        id: 'huggingface/deepseek-ai/DeepSeek-V4',
        label: 'huggingface/deepseek-ai/DeepSeek-V4',
        group: 'huggingface',
      },
    ]);
  });

  it('extracts VALID_GEMINI_MODELS and aliases from Gemini CLI bundle JS', () => {
    const snippet = `
      var PREVIEW_GEMINI_MODEL = "gemini-3-pro-preview";
      var DEFAULT_GEMINI_MODEL = "gemini-2.5-pro";
      var PREVIEW_GEMINI_FLASH_LITE_MODEL = "none";
      var GEMMA_4_31B_IT_MODEL = "gemma-4-31b-it";
      var VALID_GEMINI_MODELS = /* @__PURE__ */ new Set([
        PREVIEW_GEMINI_MODEL,
        DEFAULT_GEMINI_MODEL,
        PREVIEW_GEMINI_FLASH_LITE_MODEL,
        GEMMA_4_31B_IT_MODEL
      ]);
      var GEMINI_MODEL_ALIAS_AUTO = "auto";
      var GEMINI_MODEL_ALIAS_PRO = "pro";
    `;
    expect(parseGeminiModelsSource(snippet)).toEqual([
      { id: 'gemini-3-pro-preview', label: 'gemini-3-pro-preview', group: 'Gemini CLI' },
      { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro', group: 'Gemini CLI' },
      { id: 'gemma-4-31b-it', label: 'gemma-4-31b-it', group: 'Gemini CLI' },
      { id: 'auto', label: 'auto (alias)', group: 'Aliases' },
      { id: 'pro', label: 'pro (alias)', group: 'Aliases' },
    ]);
  });

  it('serves GET /api/clis/models and GET /api/clis/:id/models', async () => {
    const server = new WebServer(0, false, true);
    await server.start();
    const base = `http://127.0.0.1:${server.boundPort}`;
    try {
      const batch = await fetch(`${base}/api/clis/models?ids=claude,codex,unknown-cli`);
      expect(batch.status).toBe(200);
      const batchJson = (await batch.json()) as {
        success: boolean;
        data: Record<string, { cliId: string; models: unknown[]; source: string }>;
      };
      expect(batchJson.success).toBe(true);
      expect(batchJson.data['unknown-cli']).toMatchObject({ cliId: 'unknown-cli', models: [], source: 'unavailable' });

      const single = await fetch(`${base}/api/clis/unknown-cli/models`);
      expect(single.status).toBe(200);
      const singleJson = (await single.json()) as { success: boolean; data: { cliId: string; models: unknown[] } };
      expect(singleJson.success).toBe(true);
      expect(singleJson.data.cliId).toBe('unknown-cli');
      expect(singleJson.data.models).toEqual([]);
    } finally {
      await server.stop();
    }
  });
});
