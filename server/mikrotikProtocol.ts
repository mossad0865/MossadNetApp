import crypto from 'node:crypto';

export interface RouterOSSentence {
  type: '!done' | '!re' | '!trap' | '!fatal' | string;
  attrs: Record<string, string>;
}

/**
 * Encodes a word length according to the official MikroTik RouterOS API specification.
 */
export function encodeWordLength(len: number): Buffer {
  if (len < 0) throw new RangeError('Word length cannot be negative');
  if (len < 0x80) {
    return Buffer.from([len]);
  }
  if (len < 0x4000) {
    const v = len | 0x8000;
    return Buffer.from([(v >> 8) & 0xff, v & 0xff]);
  }
  if (len < 0x200000) {
    const v = len | 0xc00000;
    return Buffer.from([(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff]);
  }
  if (len < 0x10000000) {
    const v = len | 0xe0000000;
    return Buffer.from([(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
  }
  const buf = Buffer.alloc(5);
  buf[0] = 0xf0;
  buf.writeUInt32BE(len >>> 0, 1);
  return buf;
}

/**
 * Decodes a RouterOS API word length starting at `offset`.
 * Returns `null` if more bytes are needed.
 */
export function decodeWordLength(
  buf: Buffer,
  offset = 0
): { length: number; bytesRead: number } | null {
  if (offset >= buf.length) return null;
  const b0 = buf[offset];

  if ((b0 & 0x80) === 0x00) {
    return { length: b0, bytesRead: 1 };
  }
  if ((b0 & 0xc0) === 0x80) {
    if (offset + 2 > buf.length) return null;
    const len = ((b0 & ~0xc0) << 8) + buf[offset + 1];
    return { length: len, bytesRead: 2 };
  }
  if ((b0 & 0xe0) === 0xc0) {
    if (offset + 3 > buf.length) return null;
    const len = ((b0 & ~0xe0) << 16) + (buf[offset + 1] << 8) + buf[offset + 2];
    return { length: len, bytesRead: 3 };
  }
  if ((b0 & 0xf0) === 0xe0) {
    if (offset + 4 > buf.length) return null;
    const len =
      ((b0 & ~0xf0) << 24) +
      (buf[offset + 1] << 16) +
      (buf[offset + 2] << 8) +
      buf[offset + 3];
    return { length: len >>> 0, bytesRead: 4 };
  }
  if (b0 === 0xf0) {
    if (offset + 5 > buf.length) return null;
    return { length: buf.readUInt32BE(offset + 1), bytesRead: 5 };
  }
  throw new Error(`Invalid RouterOS length prefix byte: 0x${b0.toString(16)}`);
}

/**
 * Encodes an array of RouterOS API words into a complete binary sentence (terminated with 0x00).
 */
export function encodeSentence(words: string[]): Buffer {
  const chunks: Buffer[] = [];
  for (const w of words) {
    const wordBuf = Buffer.from(w, 'utf8');
    chunks.push(encodeWordLength(wordBuf.length));
    chunks.push(wordBuf);
  }
  chunks.push(Buffer.from([0x00]));
  return Buffer.concat(chunks);
}

/**
 * Incremental parser for incoming RouterOS binary API stream chunks.
 */
export class SentenceStreamParser {
  private buffer: Buffer = Buffer.alloc(0);
  private currentWords: string[] = [];

  push(chunk: Buffer): RouterOSSentence[] {
    this.buffer = this.buffer.length > 0 ? Buffer.concat([this.buffer, chunk]) : chunk;
    const completed: RouterOSSentence[] = [];
    let offset = 0;

    while (offset < this.buffer.length) {
      const lenInfo = decodeWordLength(this.buffer, offset);
      if (!lenInfo) break;

      const wordEnd = offset + lenInfo.bytesRead + lenInfo.length;
      if (wordEnd > this.buffer.length) break;

      if (lenInfo.length === 0) {
        if (this.currentWords.length > 0) {
          completed.push(parseWordsToSentence(this.currentWords));
          this.currentWords = [];
        }
      } else {
        const word = this.buffer
          .subarray(offset + lenInfo.bytesRead, wordEnd)
          .toString('utf8');
        this.currentWords.push(word);
      }

      offset = wordEnd;
    }

    if (offset > 0) {
      this.buffer = this.buffer.subarray(offset);
    }

    return completed;
  }
}

export function parseWordsToSentence(words: string[]): RouterOSSentence {
  const type = words[0] ?? '';
  const attrs: Record<string, string> = {};
  for (let i = 1; i < words.length; i++) {
    const w = words[i];
    if (w.startsWith('=')) {
      const idx = w.indexOf('=', 1);
      if (idx > 1) {
        attrs[w.slice(1, idx)] = w.slice(idx + 1);
      } else {
        attrs[w.slice(1)] = '';
      }
    } else if (w.startsWith('.tag=')) {
      attrs['.tag'] = w.slice(5);
    }
  }
  return { type, attrs };
}

/**
 * Computes legacy pre-RouterOS 6.43 MD5 challenge-response login string (`00` + hex digest).
 */
export function computeLegacyMd5Response(password: string, challengeHex: string): string {
  const challengeBytes = Buffer.from(challengeHex, 'hex');
  const hash = crypto
    .createHash('md5')
    .update(Buffer.from([0x00]))
    .update(Buffer.from(password, 'utf8'))
    .update(challengeBytes)
    .digest('hex');
  return `00${hash}`;
}

export function parseRosBool(val: unknown): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'string') {
    const v = val.toLowerCase();
    return v === 'true' || v === 'yes' || v === '1';
  }
  return Boolean(val);
}

export function parseRosNumber(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string') {
    const m = /-?\d+(\.\d+)?/.exec(val);
    if (m) {
      const n = Number(m[0]);
      if (Number.isFinite(n)) return n;
    }
  }
  return fallback;
}
