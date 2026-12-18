import { createHash } from 'node:crypto';

const MAX_DEPTH = 32;
const MAX_NODES = 20_000;

export function parseStrictJson(text, { maxBytes = 64 * 1024 } = {}) {
  if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > maxBytes) throw new TypeError('JSON body exceeds the permitted size');
  let i = 0; let nodes = 0;
  const ws = () => { while (/[\u0009\u000a\u000d\u0020]/.test(text[i] ?? '\0')) i++; };
  const fail = () => { throw new SyntaxError('Malformed JSON input'); };
  const string = () => {
    const start = i;
    if (text[i++] !== '"') fail();
    while (i < text.length) {
      const c = text[i++];
      if (c === '"') {
        let value;
        try { value = JSON.parse(text.slice(start, i)); } catch { fail(); }
        assertUnicode(value);
        return value;
      }
      if (c === '\\') {
        if (i >= text.length) fail();
        const escape = text[i++];
        if (escape === 'u') {
          if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i, i + 4))) fail();
          i += 4;
        } else if (!'"\\/bfnrt'.includes(escape)) fail();
      } else if (c.charCodeAt(0) < 0x20) fail();
    }
    return fail();
  };
  const value = depth => {
    ws();
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) fail();
    const c = text[i];
    if (c === '"') return string();
    if (c === '{') {
      i++; ws(); const result = Object.create(null); const keys = new Set();
      if (text[i] === '}') { i++; return result; }
      while (i < text.length) {
        ws(); if (text[i] !== '"') fail();
        const key = string();
        if (keys.has(key)) throw new SyntaxError('Duplicate JSON member rejected');
        keys.add(key); ws(); if (text[i++] !== ':') fail();
        result[key] = value(depth + 1); ws();
        if (text[i] === '}') { i++; return result; }
        if (text[i++] !== ',') fail();
      }
      return fail();
    }
    if (c === '[') {
      i++; ws(); const result = [];
      if (text[i] === ']') { i++; return result; }
      while (i < text.length) {
        result.push(value(depth + 1)); ws();
        if (text[i] === ']') { i++; return result; }
        if (text[i++] !== ',') fail();
      }
      return fail();
    }
    for (const [literal, parsed] of [['true', true], ['false', false], ['null', null]]) {
      if (text.startsWith(literal, i)) { i += literal.length; return parsed; }
    }
    const number = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i));
    if (number) { i += number[0].length; return Number(number[0]); }
    return fail();
  };
  const result = value(0); ws();
  if (i !== text.length) fail();
  return result;
}

export function decodeUtf8Strict(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new SyntaxError('Invalid UTF-8 input'); }
}

function assertUnicode(value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) throw new TypeError('Invalid Unicode scalar value');
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) throw new TypeError('Invalid Unicode scalar value');
  }
}

export function canonicalize(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') {
    if (typeof value === 'string') assertUnicode(value);
    return JSON.stringify(value);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('Non-finite JSON number rejected');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalize).join(',') + ']';
  if (typeof value === 'object' && (Object.getPrototypeOf(value) === null || Object.getPrototypeOf(value) === Object.prototype)) {
    const keys = Object.keys(value).sort();
    keys.forEach(assertUnicode);
    return '{' + keys.map(key => JSON.stringify(key) + ':' + canonicalize(value[key])).join(',') + '}';
  }
  throw new TypeError('Unsupported canonical JSON value');
}

export function sha256Canonical(value) {
  return createHash('sha256').update(canonicalize(value), 'utf8').digest('hex');
}
export function withoutRequestHash(request) {
  const clone = Object.assign(Object.create(null), request);
  delete clone.requestSha256;
  return clone;
}
export function requestSha256(request) { return sha256Canonical(withoutRequestHash(request)); }
