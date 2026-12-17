import { characterAssetUrl } from './character/assets.js';

export const AVATAR_STYLES = ['notionists', 'lorelei', 'open-peeps', 'pixel-art', 'thumbs', 'voxel-bot'];

export function agentAvatar(a) {
  const [style, ...rest] = String(a.avatar || '').split(':');
  if (style === 'character' && /^[a-f0-9]{64}$/.test(rest[0]) && rest.length === 1) {
    return characterAssetUrl(a.id, 'still', rest[0]);
  }
  return AVATAR_STYLES.includes(style) && rest.length
    ? avatarUrl(style, rest.join(':'))
    : avatarUrl('notionists', a.name);
}

export function avatarUrl(style, seed) {
  return `api/conclavehub/avatar?style=${encodeURIComponent(style)}&seed=${encodeURIComponent(seed)}`;
}
