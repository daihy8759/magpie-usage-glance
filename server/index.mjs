import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_PORT = 3492;
const DEFAULT_GATEWAY_PORT = 3425;
const BIND_TIMEOUT_MS = 18_000;
const BIND_MAX_DELAY_MS = 1500;
const GATEWAY_TIMEOUT_MS = 12_000;
const CSV_MAX_ROWS = 5000;
const CSV_PAGE_SIZE = 500;
const PAGE_DIR = resolve(fileURLToPath(new URL('../page/', import.meta.url)));
const ALLOWED_QUERY = new Set([
  'period',
  'computer',
  'agent',
  'purpose',
  'provider',
  'model',
  'account',
  'failed',
  'retried',
  'q',
  'limit',
  'offset',
]);
const VALID_PERIODS = new Set(['today', '7d', '30d', 'all']);
const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const CSV_COLUMNS = [
  ['t', 'time'],
  ['agent', 'agent'],
  ['agentName', 'agent_name'],
  ['provider', 'provider'],
  ['providerName', 'provider_name'],
  ['providerAccount', 'account'],
  ['host', 'host'],
  ['model', 'requested_model'],
  ['served', 'served_model'],
  ['req', 'request'],
  ['effort', 'effort'],
  ['in', 'input_tokens'],
  ['out', 'output_tokens'],
  ['cache_read', 'cache_read'],
  ['cache_write', 'cache_write'],
  ['reasoning', 'reasoning'],
  ['ms', 'duration_ms'],
  ['ttft_ms', 'ttft_ms'],
  ['status', 'status'],
  ['err_type', 'error_type'],
  ['error', 'error'],
  ['tries', 'tries'],
  ['handed_on', 'handed_on'],
  ['cost', 'cost_usd'],
  ['priced', 'priced'],
  ['credits', 'credits'],
  ['session', 'session'],
  ['kind', 'purpose'],
  ['ep', 'endpoint'],
  ['source', 'source'],
  ['stop', 'stop_reason'],
  ['tier_served', 'tier_served'],
  ['up_bytes', 'up_bytes'],
  ['down_bytes', 'down_bytes'],
];

function isLocalHost(host) {
  const name = String(host || '')
    .toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/^\[|\]$/g, '');
  return name === '127.0.0.1' || name === 'localhost' || name === '::1';
}

function isAllowedOrigin(origin) {
  if (!origin || origin === 'null') return true;
  try {
    const url = new URL(origin);
    if (url.protocol === 'wails:' || url.protocol === 'tauri:') return true;
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.localhost')
    );
  } catch {
    return false;
  }
}

function corsHeaders(origin) {
  const headers = {
    vary: 'Origin',
    'access-control-allow-methods': 'GET, OPTIONS',
    'access-control-allow-headers': 'accept, content-type',
  };
  if (origin) headers['access-control-allow-origin'] = origin;
  return headers;
}

function sendJson(response, status, body, headers = {}, extra = {}) {
  const data = JSON.stringify(body);
  response.writeHead(status, {
    ...headers,
    ...extra,
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(data),
  });
  response.end(data);
}

function sleep(milliseconds) {
  return new Promise((resolvePromise) => {
    setTimeout(resolvePromise, milliseconds);
  });
}

async function listenWithRetry(create, port, { timeoutMs = BIND_TIMEOUT_MS, log = console } = {}) {
  const deadline = Date.now() + Math.max(0, timeoutMs);
  let delay = 200;
  let nextLog = 0;
  for (;;) {
    const server = create();
    try {
      await new Promise((resolvePromise, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => {
          server.off('error', reject);
          resolvePromise();
        });
      });
      return server;
    } catch (error) {
      try {
        server.close?.();
      } catch {
        // The failed server never listened, so there is nothing to release.
      }
      if (error?.code !== 'EADDRINUSE') throw error;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        const message = `端口 ${port} 被其他程序占用，请关闭占用它的程序或在插件设置里换一个端口`;
        throw Object.assign(new Error(message, { cause: error }), { code: 'EADDRINUSE' });
      }
      if (Date.now() >= nextLog) {
        nextLog = Date.now() + 4000;
        log?.warn?.(`[usage-glance] 端口 ${port} 尚未释放，等待上一个宿主退出`);
      }
      await sleep(Math.min(delay, remaining));
      delay = Math.min(delay * 2, BIND_MAX_DELAY_MS);
    }
  }
}

function normalizeGatewayUrl(raw) {
  const url = new URL(String(raw));
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('网关地址必须是 http(s) URL');
  }
  url.search = '';
  url.hash = '';
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${pathname}`;
}

async function settingsPort(configDir) {
  try {
    const settings = JSON.parse(await readFile(join(configDir, 'settings.json'), 'utf8'));
    const port = Number(settings?.port);
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : null;
  } catch {
    return null;
  }
}

async function resolveGatewayUrl({ gatewayPort, configDir, env = process.env } = {}) {
  const override = String(env?.MAGPIE_GATEWAY_URL || '').trim();
  if (override) {
    try {
      return normalizeGatewayUrl(override);
    } catch {
      // An invalid development override should not break the plugin.
    }
  }
  const configured = Number(gatewayPort);
  const fromOptions =
    Number.isInteger(configured) && configured > 0 && configured < 65536 ? configured : null;
  const fromSettings = configDir ? await settingsPort(configDir) : null;
  return `http://127.0.0.1:${fromOptions || fromSettings || DEFAULT_GATEWAY_PORT}`;
}

function filterUsageQuery(searchParams) {
  const filtered = new URLSearchParams();
  for (const key of ALLOWED_QUERY) {
    const raw = searchParams.get(key);
    if (raw == null) continue;
    const value = String(raw).trim();
    if (!value) continue;
    if (key === 'period') {
      if (VALID_PERIODS.has(value)) filtered.set(key, value);
      continue;
    }
    if (key === 'failed' || key === 'retried') {
      if (value === '1') filtered.set(key, '1');
      continue;
    }
    if (key === 'limit') {
      const limit = Number(value);
      if (Number.isInteger(limit) && limit > 0) {
        filtered.set(key, String(Math.min(limit, CSV_MAX_ROWS)));
      }
      continue;
    }
    if (key === 'offset') {
      const offset = Number(value);
      if (Number.isInteger(offset) && offset >= 0) filtered.set(key, String(offset));
      continue;
    }
    filtered.set(key, value.slice(0, 300));
  }
  return filtered;
}

async function fetchGatewayJson(gatewayUrl, path, { timeout = GATEWAY_TIMEOUT_MS } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const response = await fetch(`${gatewayUrl}${path}`, {
      cache: 'no-store',
      credentials: 'omit',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    const text = await response.text();
    let payload = null;
    try {
      payload = text ? JSON.parse(text) : null;
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const message =
        payload?.error?.message || payload?.message || `Magpie 网关 HTTP ${response.status}`;
      throw new Error(message);
    }
    if (!payload || typeof payload !== 'object') {
      throw new Error('Magpie 网关返回了非 JSON 数据');
    }
    return payload;
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new Error('Magpie 网关请求超时');
    }
    if (error instanceof TypeError) {
      throw new Error('无法连接 Magpie 网关，请确认 Magpie 正在运行');
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function gatewayHealth(gatewayUrl) {
  try {
    const payload = await fetchGatewayJson(gatewayUrl, '/api/hello', { timeout: 3000 });
    return {
      ok: payload?.name === 'magpie' || Boolean(payload?.version),
      version: typeof payload?.version === 'string' ? payload.version : null,
    };
  } catch {
    return { ok: false, version: null };
  }
}

function htmlHeaders(headers, port) {
  const own = port ? ` http://127.0.0.1:${port} http://localhost:${port}` : '';
  return {
    ...headers,
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-cache',
    'x-content-type-options': 'nosniff',
    'content-security-policy':
      `default-src 'none'; img-src 'self'${own} data:; style-src 'self'${own} 'unsafe-inline'; script-src 'self'${own}; connect-src 'self'${own}; base-uri 'none'; form-action 'none'`,
  };
}

async function sendPage(pathname, response, headers, port) {
  let relative;
  try {
    relative = decodeURIComponent(pathname.slice('/page/'.length)) || 'index.html';
  } catch {
    sendJson(response, 400, { error: { message: 'Bad path' } }, headers);
    return;
  }
  if (relative.includes('\0')) {
    sendJson(response, 404, { error: { message: 'Not found' } }, headers);
    return;
  }
  const file = resolve(PAGE_DIR, relative);
  if (file !== PAGE_DIR && !file.startsWith(PAGE_DIR + sep)) {
    sendJson(response, 404, { error: { message: 'Not found' } }, headers);
    return;
  }
  try {
    let body = await readFile(file);
    if (file.endsWith('.html')) {
      const stripped = body
        .toString('utf8')
        .replace(/<script\s+src=["']_magpie\/bridge\.js["']\s*><\/script>\s*/gi, '');
      response.writeHead(200, {
        ...htmlHeaders(headers, port),
        'content-length': Buffer.byteLength(stripped),
      });
      response.end(stripped);
      return;
    }
    response.writeHead(200, {
      ...headers,
      'content-type': MIME_TYPES[extname(file).toLowerCase()] || 'application/octet-stream',
      'cache-control': 'no-cache',
      'content-length': body.length,
      'x-content-type-options': 'nosniff',
    });
    response.end(body);
  } catch {
    sendJson(response, 404, { error: { message: 'Not found' } }, headers);
  }
}

function csvEscape(value) {
  if (value == null) return '';
  const text = String(value);
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

function csvCell(row, key) {
  const value = row?.[key];
  if (value == null) return '';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'object') return JSON.stringify(value);
  return value;
}

async function sendCsv(response, gatewayUrl, query, headers) {
  const period = query.get('period') || 'all';
  const safePeriod = /^[a-z0-9_-]+$/i.test(period) ? period : 'all';
  const rows = [];
  let offset = 0;
  let total = 0;
  while (rows.length < CSV_MAX_ROWS) {
    const pageQuery = new URLSearchParams(query);
    pageQuery.set('limit', String(Math.min(CSV_PAGE_SIZE, CSV_MAX_ROWS - rows.length)));
    pageQuery.set('offset', String(offset));
    const payload = await fetchGatewayJson(
      gatewayUrl,
      `/v1/magpie/usage/requests?${pageQuery.toString()}`,
    );
    total = Number(payload?.total) || total;
    const batch = Array.isArray(payload?.rows) ? payload.rows : [];
    rows.push(...batch);
    offset += batch.length;
    if (batch.length === 0 || batch.length < Number(pageQuery.get('limit'))) break;
    if (total > 0 && offset >= total) break;
  }

  const header = CSV_COLUMNS.map(([, label]) => csvEscape(label)).join(',');
  const lines = rows.map((row) =>
    CSV_COLUMNS.map(([key]) => csvEscape(csvCell(row, key))).join(','),
  );
  const body = `\uFEFF${[header, ...lines].join('\r\n')}\r\n`;
  response.writeHead(200, {
    ...headers,
    'content-type': 'text/csv; charset=utf-8',
    'content-disposition': `attachment; filename="magpie-usage-${safePeriod}.csv"`,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'content-length': Buffer.byteLength(body),
  });
  response.end(body);
}

async function createUsageServer({
  port = DEFAULT_PORT,
  gatewayUrl = `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}`,
  bindTimeoutMs = BIND_TIMEOUT_MS,
  log = console,
} = {}) {
  const normalizedGateway = normalizeGatewayUrl(gatewayUrl);

  async function handle(request, response) {
    const origin = request.headers.origin || '';
    const headers = corsHeaders(origin);

    if (!isLocalHost(request.headers.host)) {
      sendJson(response, 403, { error: { message: 'Forbidden host' } }, headers);
      return;
    }
    if (origin && !isAllowedOrigin(origin)) {
      sendJson(response, 403, { error: { message: 'Forbidden origin' } }, headers);
      return;
    }
    if (request.method === 'OPTIONS') {
      response.writeHead(204, headers);
      response.end();
      return;
    }
    if (request.method !== 'GET') {
      sendJson(response, 405, { error: { message: 'Method not allowed' } }, headers);
      return;
    }

    const url = new URL(request.url || '/', 'http://127.0.0.1');
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    try {
      if (pathname === '/') {
        response.writeHead(302, { ...headers, location: 'page/index.html?service=1' });
        response.end();
        return;
      }

      if (pathname.startsWith('/page/')) {
        await sendPage(pathname, response, headers, server.address()?.port ?? port);
        return;
      }

      if (pathname === '/health' || pathname === '/api/health') {
        const gateway = await gatewayHealth(normalizedGateway);
        sendJson(
          response,
          200,
          {
            ok: true,
            gatewayUrl: normalizedGateway,
            gatewayOk: gateway.ok,
            gatewayVersion: gateway.version,
            port: server.address()?.port ?? port,
          },
          headers,
        );
        return;
      }

      if (pathname === '/api/usage') {
        const query = filterUsageQuery(url.searchParams);
        const payload = await fetchGatewayJson(
          normalizedGateway,
          `/v1/magpie/usage/requests?${query.toString()}`,
        );
        sendJson(response, 200, payload, headers, { 'x-usage-gateway': normalizedGateway });
        return;
      }

      if (pathname === '/api/export.csv') {
        const query = filterUsageQuery(url.searchParams);
        await sendCsv(response, normalizedGateway, query, headers);
        return;
      }

      sendJson(response, 404, { error: { message: 'Not found' } }, headers);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      log?.warn?.(`[usage-glance] ${message}`);
      sendJson(
        response,
        502,
        {
          error: {
            message,
            gatewayUrl: normalizedGateway,
          },
        },
        headers,
      );
    }
  }

  const server = await listenWithRetry(() => createServer(handle), port, {
    timeoutMs: bindTimeoutMs,
    log,
  });
  server.on('error', (error) => log?.warn?.(`[usage-glance] ${error.message}`));
  const address = server.address();
  return {
    port: typeof address === 'object' && address ? address.port : port,
    gatewayUrl: normalizedGateway,
    async close() {
      await new Promise((resolvePromise, reject) => {
        server.close((error) => (error ? reject(error) : resolvePromise()));
      });
    },
  };
}

let active = null;

export default {
  id: 'magpie-usage-glance',
  async server(input = {}, options = {}) {
    if (active) {
      await active;
      return {};
    }
    const configuredPort = Number(options?.port ?? DEFAULT_PORT);
    const port =
      Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort < 65536
        ? configuredPort
        : DEFAULT_PORT;
    const configDir =
      input.directory ||
      join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'magpie');
    const gatewayUrl = await resolveGatewayUrl({
      gatewayPort: options?.gatewayPort,
      configDir,
    });
    active = createUsageServer({ port, gatewayUrl });
    try {
      const instance = await active;
      console.log(
        `[usage-glance] ready on http://127.0.0.1:${instance.port}/ (gateway ${instance.gatewayUrl})`,
      );
    } catch (error) {
      active = null;
      throw error;
    }
    return {};
  },
};

export const _internal = {
  DEFAULT_PORT,
  DEFAULT_GATEWAY_PORT,
  BIND_TIMEOUT_MS,
  CSV_MAX_ROWS,
  CSV_PAGE_SIZE,
  ALLOWED_QUERY,
  PAGE_DIR,
  isLocalHost,
  isAllowedOrigin,
  filterUsageQuery,
  resolveGatewayUrl,
  normalizeGatewayUrl,
  csvEscape,
  createUsageServer,
  listenWithRetry,
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const configDir = join(
    process.env.XDG_CONFIG_HOME || join(homedir(), '.config'),
    'magpie',
  );
  const gatewayUrl = await resolveGatewayUrl({ configDir });
  const configuredPort = Number(process.env.PORT || DEFAULT_PORT);
  const port =
    Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort < 65536
      ? configuredPort
      : DEFAULT_PORT;
  const instance = await createUsageServer({ port, gatewayUrl, bindTimeoutMs: 5000 });
  console.log(
    `Usage Glance: http://127.0.0.1:${instance.port}/page/index.html?service=1 (gateway ${instance.gatewayUrl})`,
  );
}
