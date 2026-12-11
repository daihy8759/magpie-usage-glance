import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = resolve(import.meta.dirname, '..');

function loadFormat() {
  const context = { window: {}, console };
  vm.createContext(context);
  vm.runInContext(readFileSync(resolve(ROOT, 'page/format.js'), 'utf8'), context, {
    filename: 'page/format.js',
  });
  assert.ok(context.window.UG_FORMAT, 'format.js did not define window.UG_FORMAT');
  return context.window.UG_FORMAT;
}

const F = loadFormat();

test('exact and compact numbers keep Chinese telemetry conventions', () => {
  assert.equal(F.exactNumber(1234567), '1,234,567');
  assert.equal(F.exactNumber(-9876), '-9,876');
  assert.equal(F.compactNumber(9999), '9,999');
  assert.equal(F.compactNumber(12345), '1.23万');
  assert.equal(F.compactNumber(100000), '10万');
  assert.equal(F.compactNumber(123456789), '1.23亿');
  assert.equal(F.compactNumber(12150219021), '121.5亿');
  assert.equal(F.compactNumber(1.2e12), '1.2万亿');
  assert.equal(F.compactNumber(null), '—');
});

test('currency, credits and percentages are display-safe', () => {
  assert.equal(F.currency(2092.78, 3), '$2,092.78+');
  assert.equal(F.currency(0.000661), '$0.0007');
  assert.equal(F.currency(0), '$0.00');
  assert.equal(F.currency(null), '—');
  assert.equal(F.formatCredits(2553.7), '2,553.7');
  assert.equal(F.percent(0.9234), '92.3%');
  assert.equal(F.percent(1, 0), '100%');
  assert.equal(F.percent(null), '—');
});

test('bytes, durations and TTFT use compact readable units', () => {
  assert.equal(F.formatBytes(0), '0 B');
  assert.equal(F.formatBytes(1500), '1.5 KB');
  assert.equal(F.formatBytes(1000 ** 3), '1 GB');
  assert.equal(F.formatBytes(47287077244), '47.3 GB');
  assert.equal(F.formatBytes(null), '—');
  assert.equal(F.duration(842), '842 ms');
  assert.equal(F.duration(3421), '3.42 秒');
  assert.equal(F.duration(65000), '1分 5秒');
  assert.equal(F.ttft(842), '842 ms');
  assert.equal(F.ttft(1420), '1.42 秒');
});

test('speed quantiles use the verified log-histogram formula', () => {
  const rates = { s: { 400: 1, 401: 1 } };
  assert.equal(F.speedBinQuantile(rates, 0.5), 400);
  assert.equal(F.speedBinQuantile(rates, 0.9), 401);
  assert.ok(
    Math.abs(F.speedQuantile(rates, 0.5) - Math.pow(1.02, 0.5)) < 1e-12,
    'P50 must map k=400 to 1.02^(k-400+0.5)',
  );
  assert.ok(
    Math.abs(F.speedQuantile(rates, 0.9) - Math.pow(1.02, 1.5)) < 1e-12,
    'P90 must map k=401 to 1.02^(k-400+0.5)',
  );
  assert.equal(F.speedBinQuantile({ s: { 400: 9, 401: 1 } }, 0.9), 400);
  assert.equal(F.speedBinQuantile({ s: {} }, 0.5), null);
});

test('speed fallbacks prefer decode timing, then a direct tps field', () => {
  assert.equal(F.speedQuantile(null, 0.5, { decode_out: 1000, decode_ms: 2000 }), 500);
  assert.equal(F.speedQuantile(null, 0.5, { tps: 321.5 }), 321.5);
  assert.equal(F.speedQuantile(null, 0.5, {}), null);
  assert.ok(
    Math.abs(F.floorSpeed({ f: { 500: 2 } }, 0.5) - Math.pow(1.02, 100.5)) < 1e-12,
  );
  assert.equal(F.floorSpeed(null, 0.5, { floor_out: 100, floor_ms: 1000 }), 100);
});

test('token, cache, success and cost helpers handle both items and rows', () => {
  assert.equal(F.tokenTotal({ tokens: 123 }), 123);
  assert.equal(
    F.tokenTotal({ in: 10, out: 20, cache_read: 30, cache_write: 40, reasoning: 50 }),
    100,
  );
  assert.equal(F.promptTotal({ input: 100, cache_read: 300, cache_write: 0 }), 400);
  assert.equal(F.cacheHitRate({ input: 100, cache_read: 300, cache_write: 0 }), 0.75);
  assert.equal(F.cacheHitRate({ input: 0, cache_read: 0, cache_write: 0 }), null);
  assert.equal(F.successRate({ calls: 10, errors: 2 }), 0.8);
  assert.equal(F.failureRate({ calls: 10, errors: 2 }), 0.2);
  assert.equal(F.successRate({ calls: 0 }), null);
  assert.equal(F.costPerMillion({ cost: 1, input: 1_000_000 }), 1);
});

test('payload composition separates images, tools, system and conversation', () => {
  const payload = F.payloadBreakdown({
    up_measured: 100,
    up_images: 10,
    up_tools: 20,
    up_system: 30,
  });
  assert.equal(payload.total, 100);
  assert.deepEqual(
    Array.from(payload.items, (item) => [item.key, item.bytes, item.ratio]),
    [
      ['images', 10, 0.1],
      ['tools', 20, 0.2],
      ['system', 30, 0.3],
      ['other', 40, 0.4],
    ],
  );
  const fallback = F.payloadBreakdown({ up_bytes: 8, up_images: 2 });
  assert.equal(fallback.total, 8);
  assert.equal(fallback.items[3].bytes, 6);
});

test('purpose labels and control-character sanitation are friendly', () => {
  assert.equal(F.purposeLabel('kind:routing'), '路由分类');
  assert.equal(F.purposeLabel('kind:thread_title'), '会话标题');
  assert.equal(F.purposeLabel('kind:foo_bar'), 'foo bar');
  assert.equal(F.purposeLabel('unmarked'), '未标记');
  assert.equal(F.sanitizeDisplay('\x7f\x7fhello\x01 world'), 'hello world');
  assert.equal(F.sanitizeDisplay('\x7f', '未命名账号'), '未命名账号');
});

test('CSV escaping follows RFC 4180', () => {
  assert.equal(F.escapeCsv('plain'), 'plain');
  assert.equal(F.escapeCsv('a,b'), '"a,b"');
  assert.equal(F.escapeCsv('a"b'), '"a""b"');
  assert.equal(F.escapeCsv('line\nbreak'), '"line\nbreak"');
  assert.equal(F.escapeCsv(null), '');
  assert.equal(F.escapeCsvRow([1, 'a,b', 'x"y']), '1,"a,b","x""y"');
});
