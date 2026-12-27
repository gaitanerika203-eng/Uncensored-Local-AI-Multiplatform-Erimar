// SPDX-License-Identifier: Apache-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createAdapterServer, loadConfig } from './server.mjs';

async function listen(server) {
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  return server.address().port;
}

async function close(server) {
  await new Promise(resolve => server.close(resolve));
}

test('requires a strong adapter token and loopback upstream', () => {
  assert.throws(() => loadConfig({ ERIMAR_ADAPTER_TOKEN: 'short' }), /at least 32 characters/);
  assert.throws(() => loadConfig({ ERIMAR_ADAPTER_TOKEN: 'x'.repeat(40), ERIMAR_LOCAL_AI_BASE_URL: 'http://example.com/v1' }), /loopback host/);
});

test('health is public, protected routes require bearer auth, and model requests proxy', async t => {
  const upstream = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/v1/models') return res.end(JSON.stringify({ object: 'list', data: [{ id: 'test-local' }] }));
    if (req.url === '/v1/chat/completions' && req.method === 'POST') {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', chunk => body += chunk);
      req.on('end', () => res.end(JSON.stringify({ forwarded: JSON.parse(body).messages[0].content })));
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
  const upstreamPort = await listen(upstream);
  const config = loadConfig({
    ERIMAR_ADAPTER_TOKEN: 't'.repeat(48),
    ERIMAR_LOCAL_AI_BASE_URL: `http://127.0.0.1:${upstreamPort}/v1`
  });
  const adapter = createAdapterServer({ ...config, port: 0 });
  const adapterPort = await listen(adapter);
  t.after(async () => { await close(adapter); await close(upstream); });

  const health = await fetch(`http://127.0.0.1:${adapterPort}/healthz`);
  assert.equal(health.status, 200);
  const denied = await fetch(`http://127.0.0.1:${adapterPort}/v1/models`);
  assert.equal(denied.status, 401);
  const allowed = await fetch(`http://127.0.0.1:${adapterPort}/v1/models`, {
    headers: { authorization: `Bearer ${config.token}` }
  });
  assert.equal(allowed.status, 200);
  assert.deepEqual(await allowed.json(), { object: 'list', data: [{ id: 'test-local' }] });
  const completion = await fetch(`http://127.0.0.1:${adapterPort}/v1/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${config.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'local', messages: [{ role: 'user', content: 'Hola ERIMAR' }] })
  });
  assert.equal(completion.status, 200);
  assert.deepEqual(await completion.json(), { forwarded: 'Hola ERIMAR' });
});
