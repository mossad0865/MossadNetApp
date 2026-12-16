'use strict';

const http = require('node:http');
const https = require('node:https');
const zlib = require('node:zlib');

class SimpleHeaders {
  constructor(init) {
    this._map = new Map();
    if (!init) return;
    if (init instanceof SimpleHeaders) {
      for (const [k, v] of init._map.entries()) this._map.set(k, v);
      return;
    }
    if (Array.isArray(init)) {
      for (const [k, v] of init) this.set(k, v);
      return;
    }
    for (const [k, v] of Object.entries(init)) {
      if (v !== undefined) this.set(k, v);
    }
  }
  get(name) {
    const v = this._map.get(String(name).toLowerCase());
    return v === undefined ? null : v;
  }
  has(name) {
    return this._map.has(String(name).toLowerCase());
  }
  set(name, value) {
    const val = Array.isArray(value) ? value.join(', ') : String(value);
    this._map.set(String(name).toLowerCase(), val);
  }
  forEach(cb) {
    for (const [k, v] of this._map.entries()) cb(v, k, this);
  }
  entries() {
    return this._map.entries();
  }
  [Symbol.iterator]() {
    return this._map.entries();
  }
}

function node16Fetch(input, init = {}, redirectDepth = 0) {
  return new Promise((resolve, reject) => {
    const urlStr = typeof input === 'string' ? input : input && input.url ? input.url : String(input);
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch (err) {
      reject(err);
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const method = String(init.method || 'GET').toUpperCase();
    const headersObj = {};
    const inHeaders = new SimpleHeaders(init.headers);
    for (const [k, v] of inHeaders.entries()) {
      headersObj[k] = v;
    }

    let bodyBuf = null;
    if (init.body !== undefined && init.body !== null) {
      if (Buffer.isBuffer(init.body)) {
        bodyBuf = init.body;
      } else if (typeof init.body === 'string') {
        bodyBuf = Buffer.from(init.body, 'utf8');
      } else if (init.body instanceof Uint8Array) {
        bodyBuf = Buffer.from(init.body);
      } else if (init.body instanceof URLSearchParams) {
        bodyBuf = Buffer.from(init.body.toString(), 'utf8');
        if (!headersObj['content-type']) {
          headersObj['content-type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
        }
      } else {
        bodyBuf = Buffer.from(String(init.body), 'utf8');
      }
      if (!headersObj['content-length']) {
        headersObj['content-length'] = String(bodyBuf.length);
      }
    }

    const signal = init.signal;
    if (signal && signal.aborted) {
      const abortErr = new Error('The operation was aborted.');
      abortErr.name = 'AbortError';
      reject(abortErr);
      return;
    }

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        method,
        headers: headersObj,
        rejectUnauthorized: false,
      },
      (res) => {
        const status = res.statusCode || 0;
        const redirectMode = init.redirect || 'follow';
        const location = res.headers.location;
        if (
          redirectMode === 'follow' &&
          location &&
          status >= 300 &&
          status < 400 &&
          redirectDepth < 8
        ) {
          res.resume();
          const nextUrl = new URL(location, parsed).toString();
          const nextMethod = status === 307 || status === 308 ? method : 'GET';
          const nextInit = {
            ...init,
            method: nextMethod,
            body: nextMethod === 'GET' ? undefined : init.body,
          };
          node16Fetch(nextUrl, nextInit, redirectDepth + 1).then(resolve, reject);
          return;
        }

        const chunks = [];
        let stream = res;
        const enc = String(res.headers['content-encoding'] || '').toLowerCase();
        if (enc === 'gzip') {
          stream = res.pipe(zlib.createGunzip());
        } else if (enc === 'deflate') {
          stream = res.pipe(zlib.createInflate());
        } else if (enc === 'br' && typeof zlib.createBrotliDecompress === 'function') {
          stream = res.pipe(zlib.createBrotliDecompress());
        }

        stream.on('data', (chunk) => chunks.push(chunk));
        stream.on('error', reject);
        stream.on('end', () => {
          const buf = Buffer.concat(chunks);
          const resHeaders = new SimpleHeaders(res.headers);
          resolve({
            ok: status >= 200 && status < 300,
            status,
            statusText: res.statusMessage || '',
            url: parsed.toString(),
            headers: resHeaders,
            async text() {
              return buf.toString('utf8');
            },
            async json() {
              return JSON.parse(buf.toString('utf8'));
            },
            async arrayBuffer() {
              return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
            },
          });
        });
      }
    );

    const onAbort = () => {
      req.destroy();
      const abortErr = new Error('The operation was aborted.');
      abortErr.name = 'AbortError';
      reject(abortErr);
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      req.once('close', () => signal.removeEventListener('abort', onAbort));
    }

    req.on('error', (err) => {
      if (signal && signal.aborted) return;
      reject(err);
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

function installNode16FetchPolyfill(force = false) {
  if (force || typeof globalThis.fetch !== 'function') {
    globalThis.fetch = node16Fetch;
  }
  if (force || typeof globalThis.Headers !== 'function') {
    globalThis.Headers = SimpleHeaders;
  }
  return node16Fetch;
}

module.exports = {
  SimpleHeaders,
  node16Fetch,
  installNode16FetchPolyfill,
};
