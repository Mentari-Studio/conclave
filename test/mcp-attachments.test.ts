import fs from 'node:fs/promises';
import os from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readAttachments } from '../src/mcp-server.js';

describe('post_message attachments (read on the agent machine)', () => {
  it('sends a file and refuses credential files and missing paths', async () => {
    const dir = await fs.mkdtemp(join(os.tmpdir(), 'mcp-att-'));
    try {
      await fs.writeFile(join(dir, 'report.pdf'), '%PDF-1.4\n');
      await fs.mkdir(join(dir, '.ssh'));
      await fs.writeFile(join(dir, '.ssh', 'id_rsa.txt'), 'secret');
      const [a] = await readAttachments([join(dir, 'report.pdf')]);
      expect(a.name).toBe('report.pdf');
      expect(Buffer.from(a.data, 'base64').toString()).toBe('%PDF-1.4\n');
      await expect(readAttachments([join(dir, '.ssh', 'id_rsa.txt')])).rejects.toThrow(/secrets/);
      await expect(readAttachments([join(dir, 'nope.pdf')])).rejects.toThrow(/does not exist/);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});
