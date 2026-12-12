import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

const ROOT = resolve(import.meta.dirname, '..');
const APP_SOURCE = readFileSync(resolve(ROOT, 'page/app.js'), 'utf8');

function makeClassList() {
  const names = new Set();
  return {
    add(...values) { for (const value of values) names.add(value); },
    remove(...values) { for (const value of values) names.delete(value); },
    contains(value) { return names.has(value); },
    toggle(value, force) {
      const active = force == null ? !names.has(value) : Boolean(force);
      if (active) names.add(value);
      else names.delete(value);
      return active;
    },
  };
}

function makeElement({ id = '', dataset = {} } = {}) {
  return {
    id, dataset: { ...dataset }, attributes: {}, classList: makeClassList(), style: {},
    hidden: false, textContent: '', innerHTML: '', title: '', href: '', download: '',
    addEventListener() {},
    setAttribute(name, value) { this.attributes[name] = String(value); },
    removeAttribute(name) { delete this.attributes[name]; },
    getAttribute(name) { return this.attributes[name] ?? null; },
    querySelector() { return makeElement(); },
    querySelectorAll() { return []; },
    closest() { return null; },
    focus() {}, blur() {}, appendChild() {}, remove() {},
  };
}

function tick() {
  return new Promise((resolveTick) => setImmediate(resolveTick));
}

function createPage({ search = '', magpie = null, storedOptions = null } = {}) {
  const listeners = {};
  const periodButtons = ['today', '7d', '30d', 'all'].map((period) =>
    makeElement({ dataset: { period } }),
  );
  const viewButtons = ['overview', 'rankings', 'requests'].map((view) =>
    makeElement({ dataset: { view } }),
  );
  const views = ['overview', 'rankings', 'requests'].map((view) =>
    makeElement({ id: `view-${view}` }),
  );
  const singles = new Map();
  const fetchCalls = [];
  const location = {
    search, hash: '', href: `http://127.0.0.1:3592/page/index.html${search}`,
    pathname: '/page/index.html', origin: 'http://127.0.0.1:3592', hostname: '127.0.0.1',
    replaced: null,
    replace(url) { this.replaced = url; },
  };
  const document = {
    body: makeElement(), documentElement: makeElement(),
    querySelector(selector) {
      if (!singles.has(selector)) singles.set(selector, makeElement());
      return singles.get(selector);
    },
    querySelectorAll(selector) {
      if (selector === '[data-period]') return periodButtons;
      if (selector === '[data-view]') return viewButtons;
      if (selector === '.view') return views;
      return [];
    },
    addEventListener(type, handler) { listeners[type] = handler; },
    createElement() { return makeElement(); },
  };
  const context = {
    window: { UG_FORMAT: {}, UG_CHARTS: {} }, console, document, location,
    localStorage: {
      getItem(key) { return key === 'ug.options' ? storedOptions : null; },
      setItem() {}, removeItem() {},
    },
    fetch(input) {
      fetchCalls.push(String(input));
      return new Promise(() => {});
    },
    setTimeout() { return 0; }, clearTimeout() {}, URL, URLSearchParams, AbortController, magpie,
  };
  vm.createContext(context);
  vm.runInContext(APP_SOURCE, context, { filename: 'page/app.js' });
  return {
    location, document, fetchCalls, periodButtons, listeners,
    activePeriods() {
      return periodButtons.filter((button) => button.classList.contains('is-active'))
        .map((button) => button.dataset.period);
    },
  };
}

function makeMagpie(options) {
  return {
    ready: Promise.resolve({ dark: false }), theme: { dark: false },
    service: 'http://127.0.0.1:3592/', options: { get: async () => options },
  };
}

test('plugin redirect ignores a stored defaultPeriod but keeps an explicit URL period', async () => {
  const implicit = createPage({ magpie: makeMagpie({ port: 3592, defaultPeriod: '30d' }) });
  await tick();
  assert.ok(implicit.location.replaced, 'plugin page did not redirect to the service');
  const implicitTarget = new URL(implicit.location.replaced);
  assert.equal(implicitTarget.searchParams.get('service'), '1');
  assert.equal(implicitTarget.searchParams.get('period'), null);

  const explicit = createPage({
    search: '?period=7d', magpie: makeMagpie({ port: 3592, defaultPeriod: '30d' }),
  });
  await tick();
  assert.equal(new URL(explicit.location.replaced).searchParams.get('period'), '7d');
});

test('service page starts at today even when localStorage holds defaultPeriod 30d', async () => {
  const page = createPage({
    search: '?service=1', storedOptions: JSON.stringify({ theme: 'dark', defaultPeriod: '30d' }),
  });
  await tick();
  const usage = page.fetchCalls.find((url) => url.includes('/api/usage?'));
  assert.ok(usage, 'page did not request usage data');
  assert.equal(new URL(usage).searchParams.get('period'), 'today');
  assert.deepEqual(page.activePeriods(), ['today']);
  assert.equal(page.document.documentElement.dataset.ugTheme, 'dark');
});

test('explicit URL period overrides a stored defaultPeriod on the service page', async () => {
  const page = createPage({
    search: '?service=1&period=7d',
    storedOptions: JSON.stringify({ theme: 'system', defaultPeriod: '30d' }),
  });
  await tick();
  const usage = page.fetchCalls.find((url) => url.includes('/api/usage?'));
  assert.ok(usage, 'page did not request usage data');
  assert.equal(new URL(usage).searchParams.get('period'), '7d');
  assert.deepEqual(page.activePeriods(), ['7d']);
});

test('manual period selection still applies within the current page', async () => {
  const page = createPage({
    search: '?service=1', storedOptions: JSON.stringify({ theme: 'system', defaultPeriod: '30d' }),
  });
  await tick();
  const button = page.periodButtons.find((item) => item.dataset.period === '7d');
  page.listeners.click({
    target: { closest(selector) { return selector === '[data-period]' ? button : null; } },
  });
  await tick();
  assert.deepEqual(page.activePeriods(), ['7d']);
  const usageCalls = page.fetchCalls.filter((url) => url.includes('/api/usage?'));
  assert.ok(usageCalls.length >= 2, 'manual selection did not refresh usage data');
  assert.equal(new URL(usageCalls.at(-1)).searchParams.get('period'), '7d');
});
