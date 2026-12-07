/**
 * @fileoverview Lightweight pure-Node PPTX slide text extractor (ZIP + XML via `node:zlib`).
 * Used by the chat DocViewer to preview `.pptx` attachments without external binaries or packages.
 */
import { inflateRawSync } from 'node:zlib';

export interface PptxSlide {
  num: number;
  lines: string[];
}

const MAX_PPTX_BYTES = 20 * 1024 * 1024;
const MAX_SLIDES = 200;

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function readZipSlides(buf: Buffer): Array<{ num: number; xml: string }> {
  // Locate End of Central Directory (EOCD: 0x06054b50) near end of buffer.
  let eocd = -1;
  const minOff = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= minOff; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return [];

  const cdOffset = buf.readUInt32LE(eocd + 16);
  const cdCount = buf.readUInt16LE(eocd + 10);
  const slides: Array<{ num: number; xml: string }> = [];
  let pos = cdOffset;

  for (let i = 0; i < cdCount && pos + 46 <= buf.length; i++) {
    if (buf.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const localOff = buf.readUInt32LE(pos + 42);
    const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
    pos += 46 + nameLen + extraLen + commentLen;

    const m = /^ppt\/slides\/slide(\d+)\.xml$/.exec(name);
    if (!m || localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50) continue;
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    if (dataStart + compSize > buf.length) continue;

    const raw = buf.subarray(dataStart, dataStart + compSize);
    const xmlBuf = method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null;
    if (xmlBuf) slides.push({ num: Number(m[1]), xml: xmlBuf.toString('utf8') });
    if (slides.length >= MAX_SLIDES) break;
  }
  return slides.sort((a, b) => a.num - b.num);
}

/** Extract ordered slides and paragraph lines from a `.pptx` buffer. */
export function extractPptxSlides(buf: Buffer): PptxSlide[] {
  if (buf.length > MAX_PPTX_BYTES) throw new Error('PPTX exceeds 20 MB preview limit');
  return readZipSlides(buf).map(({ num, xml }) => {
    const lines: string[] = [];
    for (const p of xml.match(/<a:p\b[\s\S]*?<\/a:p>/g) ?? []) {
      const runs = [...p.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>/g)].map((r) => decodeXmlEntities(r[1]));
      const line = runs.join('').trim();
      if (line) lines.push(line);
    }
    return { num, lines };
  });
}
