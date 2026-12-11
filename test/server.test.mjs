import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { _internal } from '../server/index.mjs';

const silentLog = { warn() {} };
let gateway;
let gatewayUrl;
let plugin;
let base;
let tempDir;
let queries;

function json(response, status, body) {
  const data = JSON.stringify(body);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(data),
  });
  response.end(data);
}

function listen(server) {
  return new Promise((resolvePromise, reject) => {
    server.listen(0, '127.0.0.1', () => resolvePromise(server.address().port));
    server.once('error', reject);
  });
}

function close(server) {
  return new Promise((resolvePromise, reject) => {
    server.close((error) => (error ? reject(error) : resolvePromise()));
  });
}

function rawGet(port, path, headers = {}) {
  return new Promise((resolvePromise, reject) => {
    const req = request(
      { hostname: '127.0.0.1', port, path, method: 'GET', headers },
      (response) => {
        let body = '';
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          body += chunk;
        });
        response.on('end', () => {
          resolvePromise({ status: response.statusCode, headers: response.headers, body });
        });
      },
    );
    req.once('error', reject);
    req.end();
  });
}

before(async () => {
  queries = [];
  gateway = createServer((req, response) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (url.pathname === '/api/hello') {
      json(response, 200, { name: 'magpie', version: '0.1.test' });
      return;
    }
    if (url.pathname === '/v1/magpie/usage/requests') {
      queries.push(Object.fromEntries(url.searchParams));
      const limit = Number(url.searchParams.get('limit') || 50);
      const offset = Number(url.searchParams.get('offset') || 0);
      const total = 12;
      const count = Math.max(0, Math.min(limit, total - offset));
      const rows = Array.from({ length: count }, (_, index) => ({
        t: '2026-12-11T10:00:00+08:00',
        agent: 'codex',
        agentName: 'Codex',
        provider: 'mock-provider',
        providerName: 'Mock Provider',
        providerAccount: 'mock-account',
        model: 'mock-model',
        served: 'mock-served',
        in: 10,
        out: 20,
        cache_read: 30,
        cache_write: 0,
        reasoning: 1,
        ms: 1200,
        ttft_ms: 300,
        status: 200,
        cost: 0.01,
        priced: true,
        session: `session-${offset + index}`,
        error: 'a,b\n"c"',
      }));
      json(response, 200, {
        period: url.searchParams.get('period') || 'all',
        calls: total,
        errors: 0,
        total,
        offset,
        limit,
        rows,
        series: [],
        by: {},
        computers: [{ id: 'this', name: '' }],
        agents: [{ id: 'codex', name: 'Codex', icon: 'codex-color' }],
        providers: [{ id: 'mock-provider', name: 'Mock Provider' }],
        purposes: ['kind:routing'],
        accounts: [{ id: 'mock-account', providers: ['Mock Provider'] }],
        speeds: [],
        provider_speeds: [],
      });
      return;
    }
    json(response, 404, { error: { message: 'Not found' } });
  });
  const gatewayPort = await listen(gateway);
  gatewayUrl = `http://127.0.0.1:${gatewayPort}`;
  plugin = await _internal.createUsageServer({
    port: 0,
    gatewayUrl,
    bindTimeoutMs: 2000,
    log: silentLog,
  });
  base = `http://127.0.0.1:${plugin.port}`;
  tempDir = await mkdtemp(join(tmpdir(), 'usage-glance-'));
  await writeFile(join(tempDir, 'settings.json'), JSON.stringify({ port: 3555 }), 'utf8');
});

after(async () => {
  await plugin?.close();
  if (gateway) await close(gateway);
  if (tempDir) await rm(tempDir, { recursive: true, force: true });
});

test('gateway URL resolution follows env, option, settings, default order', async () => {
  assert.equal(
    await _internal.resolveGatewayUrl({
      configDir: tempDir,
      env: { MAGPIE_GATEWAY_URL: 'http://127.0.0.1:4000/' },
    }),
    'http://127.0.0.1:4000',
  );
  assert.equal(
    await _internal.resolveGatewayUrl({ configDir: tempDir, gatewayPort: 3999, env: {} }),
    'http://127.0.0.1:3999',
  );
  assert.equal(
    await _internal.resolveGatewayUrl({ configDir: tempDir, env: {} }),
    'http://127.0.0.1:3555',
  );
  assert.equal(
    await _internal.resolveGatewayUrl({
      configDir: join(tempDir, 'missing'),
      env: {},
    }),
    'http://127.0.0.1:3425',
  );
});

test('loopback host and origin checks reject remote callers', () => {
  assert.equal(_internal.isLocalHost('127.0.0.1:3492'), true);
  assert.equal(_internal.isLocalHost('localhost:3492'), true);
  assert.equal(_internal.isLocalHost('[::1]:3492'), true);
  assert.equal(_internal.isLocalHost('127.0.0.1.evil.example'), false);
  assert.equal(_internal.isLocalHost(''), false);
  assert.equal(_internal.isAllowedOrigin(''), true);
  assert.equal(_internal.isAllowedOrigin('null'), true);
  assert.equal(_internal.isAllowedOrigin('wails://wails'), true);
  assert.equal(_internal.isAllowedOrigin('tauri://localhost'), true);
  assert.equal(_internal.isAllowedOrigin('http://127.0.0.1:3492'), true);
  assert.equal(_internal.isAllowedOrigin('http://evil.example'), false);
});

test('query forwarding is allowlisted and normalized', () => {
  const query = _internal.filterUsageQuery(
    new URLSearchParams(
      'period=7d&agent=codex&failed=1&retried=0&limit=99999&offset=-1&evil=x&q=hello',
    ),
  );
  assert.equal(query.get('period'), '7d');
  assert.equal(query.get('agent'), 'codex');
  assert.equal(query.get('failed'), '1');
  assert.equal(query.get('retried'), null);
  assert.equal(query.get('limit'), '5000');
  assert.equal(query.get('offset'), null);
  assert.equal(query.get('evil'), null);
  assert.equal(query.get('q'), 'hello');
  assert.equal(
    _internal.filterUsageQuery(new URLSearchParams('period=forever')).get('period'),
    null,
  );
});

test('health reports the service and gateway version', async () => {
  const response = await fetch(`${base}/api/health`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.gatewayOk, true);
  assert.equal(body.gatewayVersion, '0.1.test');
  assert.equal(body.gatewayUrl, gatewayUrl);
  assert.equal(body.port, plugin.port);
});

test('usage proxy forwards only allowlisted filters', async () => {
  queries.length = 0;
  const response = await fetch(
    `${base}/api/usage?period=7d&agent=codex&failed=1&evil=1&limit=2&offset=4`,
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.rows.length, 2);
  assert.deepEqual(queries.at(-1), {
    period: '7d',
    agent: 'codex',
    failed: '1',
    limit: '2',
    offset: '4',
  });
});

test('root redirects into service mode and pages strip the bridge script', async () => {
  const redirect = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), 'page/index.html?service=1');

  const page = await fetch(`${base}/page/index.html?service=1`);
  assert.equal(page.status, 200);
  const csp = page.headers.get('content-security-policy') || '';
  assert.match(csp, new RegExp(`connect-src 'self' http://127\\.0\\.0\\.1:${plugin.port} http://localhost:${plugin.port}`));
  const html = await page.text();
  assert.equal(html.includes('_magpie/bridge.js'), false);
  assert.match(html, /format\.js/);
  assert.match(html, /charts\.js/);

  const css = await fetch(`${base}/page/style.css`);
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /text\/css/);
});

test('static paths cannot escape the page directory', async () => {
  const traversal = await rawGet(plugin.port, '/page/%2e%2e%2fserver%2findex.mjs');
  assert.equal(traversal.status, 404);
});

test('host, origin and method guards are enforced', async () => {
  const badHost = await rawGet(plugin.port, '/api/health', { host: 'evil.example' });
  assert.equal(badHost.status, 403);

  const badOrigin = await fetch(`${base}/api/health`, {
    headers: { origin: 'http://evil.example' },
  });
  assert.equal(badOrigin.status, 403);

  const nullOrigin = await fetch(`${base}/api/health`, {
    headers: { origin: 'null' },
  });
  assert.equal(nullOrigin.status, 200);

  const post = await fetch(`${base}/api/usage`, { method: 'POST' });
  assert.equal(post.status, 405);
});

test('CSV export paginates, adds a BOM and escapes RFC 4180 cells', async () => {
  queries.length = 0;
  const response = await fetch(`${base}/api/export.csv?period=today&limit=5`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/csv/);
  assert.equal(
    response.headers.get('content-disposition'),
    'attachment; filename="magpie-usage-today.csv"',
  );
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.deepEqual(Array.from(bytes.slice(0, 3)), [0xef, 0xbb, 0xbf]);
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes);
  assert.ok(text.startsWith('\uFEFF'));
  const lines = text.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
  assert.equal(lines.length, 13);
  assert.match(lines[0], /^time,agent,/);
  assert.ok(text.includes('"a,b\n""c"""'));
  assert.equal(queries.at(-1).limit, '500');
  assert.equal(queries.at(-1).offset, '0');
});

test('a dead gateway yields a healthy plugin with a clear 502', async () => {
  const dead = await _internal.createUsageServer({
    port: 0,
    gatewayUrl: 'http://127.0.0.1:1',
    bindTimeoutMs: 2000,
    log: silentLog,
  });
  try {
    const health = await fetch(`http://127.0.0.1:${dead.port}/api/health`);
    assert.equal(health.status, 200);
    const healthBody = await health.json();
    assert.equal(healthBody.ok, true);
    assert.equal(healthBody.gatewayOk, false);
    const usage = await fetch(`http://127.0.0.1:${dead.port}/api/usage?period=today`);
    assert.equal(usage.status, 502);
    const usageBody = await usage.json();
    assert.match(usageBody.error.message, /无法连接|网关|fetch|connect/i);
  } finally {
    await dead.close();
  }
});

test('listenWithRetry waits for a busy port to be released', async () => {
  const blocker = createServer((req, response) => response.end('blocker'));
  const port = await listen(blocker);
  const pending = _internal.listenWithRetry(
    () => createServer((req, response) => response.end('released')),
    port,
    { timeoutMs: 4000, log: silentLog },
  );
  setTimeout(() => {
    blocker.close();
  }, 260);
  const server = await pending;
  try {
    const result = await rawGet(server.address().port, '/');
    assert.equal(result.status, 200);
    assert.equal(result.body, 'released');
  } finally {
    await close(server);
  }
});
