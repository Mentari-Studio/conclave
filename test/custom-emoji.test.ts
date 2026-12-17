/** Custom emoji (Mattermost parity Phase 4): name rules, image bytes checked, list, delete. */
import { describe, it, expect, beforeEach } from 'vitest';
import { resetConclaveHubDbForTests } from '../src/agents/conclavehub-db.js';
import {
  addCustomEmoji,
  deleteCustomEmoji,
  hasCustomEmoji,
  listCustomEmoji,
  readCustomEmoji,
} from '../src/agents/custom-emoji.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

beforeEach(() => resetConclaveHubDbForTests());

describe('custom emoji', () => {
  it('stores a real image under a valid name and serves it back', () => {
    addCustomEmoji('party-parrot', 'p.PNG', PNG, 'owner', 5);
    expect(listCustomEmoji()).toEqual([{ name: 'party-parrot', creator: 'owner', createdAt: 5 }]);
    expect(readCustomEmoji('party-parrot')).toEqual({ mime: 'image/png', data: PNG });
    expect(hasCustomEmoji('party-parrot')).toBe(true);
    expect(() => addCustomEmoji('party-parrot', 'p.png', PNG, 'owner')).toThrow(/already exists/);
    expect(deleteCustomEmoji('party-parrot')).toBe(true);
    expect(deleteCustomEmoji('party-parrot')).toBe(false);
  });

  it('refuses bad names, spoofed bytes, other formats and big files', () => {
    expect(() => addCustomEmoji('Bad Name', 'p.png', PNG, 'o')).toThrow(/Name/);
    expect(() => addCustomEmoji('svg', 'x.svg', Buffer.from('<svg onload=alert(1)>  '), 'o')).toThrow(/PNG/);
    expect(() => addCustomEmoji('fake', 'x.png', Buffer.from('<html>not an image'), 'o')).toThrow(/PNG/);
    expect(() => addCustomEmoji('big', 'x.png', Buffer.concat([PNG, Buffer.alloc(512 * 1024)]), 'o')).toThrow(/512/);
    expect(listCustomEmoji()).toEqual([]);
  });
});
