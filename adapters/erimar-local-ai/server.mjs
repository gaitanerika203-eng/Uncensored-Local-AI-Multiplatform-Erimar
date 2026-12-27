// SPDX-License-Identifier: Apache-2.0
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

const MAX_BODY_DEFAULT = 1024 * 1024;

function parseLoopbackBaseUrl(value) {
  const url = new URL(value);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (!['http:', 'https:'].includes(url.protocol) || !isLoopback || url.username || url.password) {
    throw new Error('ERIMAR_LOCAL_AI_BASE_URL must point to a loopback host (127.0.0.1, localhost or ::1).');
  }
  if (url.search || url.hash) throw new Error('ERIMAR_LOCAL_AI_BASE_URL must not contain query or fragment data.');
  url.pathname = url.pathname.replace(/\/+$/, '');
  if (!url.pathname.endsWith('/v1')) throw new Error('ERIMAR_LOCAL_AI_BASE_URL must end in /v1.');
  return url;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && timingSafeEqual(left, right);
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', chunk => {
      size += chunk.length;
      if (size > maxBytes) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) reject(Object.assign(new Error('Request body too large.'), { statusCode: 413 }));
      else resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff'
  });
  res.end(body);
}

export function loadConfig(env = process.env) {
  const token = env.ERIMAR_ADAPTER_TOKEN ?? '';
  if (token.length < 32) throw new Error('Set ERIMAR_ADAPTER_TOKEN to a random secret of at least 32 characters.');
  const allowedOrigins = (env.ERIMAR_ADAPTER_ALLOWED_ORIGINS ?? '')
    .split(',').map(x => x.trim()).filter(Boolean);
  for (const origin of allowedOrigins) {
    const parsed = new URL(origin);
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.origin !== origin) {
      throw new Error(`Invalid allowed CORS origin: ${origin}`);
    }
  }
  return {
    token,
    upstream: parseLoopbackBaseUrl(env.ERIMAR_LOCAL_AI_BASE_URL ?? 'http://127.0.0.1:4891/v1'),
    host: env.ERIMAR_ADAPTER_HOST ?? '127.0.0.1',
    port: Number(env.ERIMAR_ADAPTER_PORT ?? 4892),
    maxBodyBytes: Number(env.ERIMAR_ADAPTER_MAX_BODY_BYTES ?? MAX_BODY_DEFAULT),
    timeoutMs: Number(env.ERIMAR_ADAPTER_TIMEOUT_MS ?? 120000),
    allowedOrigins
  };
}

export function createAdapterServer(config) {
  if (!config || !config.token || !config.upstream) throw new Error('Adapter configuration is incomplete.');
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (origin && config.allowedOrigins.includes(origin)) {
      res.setHeader('access-control-allow-origin', origin);
      res.setHeader('vary', 'Origin');
      res.setHeader('access-control-allow-headers', 'authorization,content-type');
      res.setHeader('access-control-allow-methods', 'GET,POST,OPTIONS');
    } else if (origin) {
      sendJson(res, 403, { error: { message: 'Origin not allowed.', type: 'access_denied' } });
      return;
    }

    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'cache-control': 'no-store' });
      res.end();
      return;
    }

    const path = new URL(req.url ?? '/', 'http://adapter.local').pathname;
    if (req.method === 'GET' && path === '/healthz') {
      sendJson(res, 200, { status: 'ok', service: 'erimar-local-ai-adapter' });
      return;
    }

    const authorization = req.headers.authorization ?? '';
    const suppliedToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!safeEqual(suppliedToken, config.token)) {
      sendJson(res, 401, { error: { message: 'A valid bearer token is required.', type: 'authentication_error' } });
      return;
    }

    let method;
    if (req.method === 'GET' && path === '/v1/models') method = 'GET';
    else if (req.method === 'POST' && path === '/v1/chat/completions') method = 'POST';
    else {
      sendJson(res, 404, { error: { message: 'Route not found.', type: 'invalid_request_error' } });
      return;
    }

    try {
      let body;
      if (method === 'POST') {
        const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
        if (!contentType.startsWith('application/json')) {
          sendJson(res, 415, { error: { message: 'Content-Type must be application/json.', type: 'invalid_request_error' } });
          return;
        }
        const bytes = await readBody(req, config.maxBodyBytes);
        try { JSON.parse(bytes.toString('utf8')); }
        catch { sendJson(res, 400, { error: { message: 'Invalid JSON body.', type: 'invalid_request_error' } }); return; }
        body = bytes;
      }

      const upstreamUrl = new URL(`${config.upstream.pathname}${path.slice('/v1'.length) || '/'}`, config.upstream.origin);
      const upstream = await fetch(upstreamUrl, {
        method,
        headers: method === 'POST'
          ? { 'content-type': 'application/json', 'authorization': 'Bearer local', 'accept': 'application/json, text/event-stream' }
          : { 'authorization': 'Bearer local', 'accept': 'application/json' },
        body,
        signal: AbortSignal.timeout(config.timeoutMs)
      });

      const headers = {
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff'
      };
      const contentType = upstream.headers.get('content-type');
      if (contentType) headers['content-type'] = contentType;
      const cacheControl = upstream.headers.get('cache-control');
      if (cacheControl) headers['cache-control'] = cacheControl;
      res.writeHead(upstream.status, headers);
      if (upstream.body) Readable.fromWeb(upstream.body).pipe(res);
      else res.end();
    } catch (error) {
      if (res.headersSent) { res.destroy(); return; }
      const status = error?.statusCode === 413 ? 413 : 502;
      sendJson(res, status, {
        error: {
          message: status === 413 ? 'Request body exceeds the configured limit.' : 'Local AI upstream is unavailable or timed out.',
          type: 'upstream_error'
        }
      });
    }
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const config = loadConfig();
    const server = createAdapterServer(config);
    server.listen(config.port, config.host, () => {
      process.stdout.write(`ERIMAR Local AI adapter listening on http://${config.host}:${config.port}\n`);
    });
    const shutdown = () => server.close(() => process.exit(0));
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
}
