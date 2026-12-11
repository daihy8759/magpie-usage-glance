(function () {
  'use strict';

  const F = window.UG_FORMAT;
  const C = window.UG_CHARTS;
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
  const params = new URLSearchParams(globalThis.location?.search || '');
  const SERVICE_PAGE = params.get('service') === '1';
  const DEFAULT_PORT = 3492;
  const VALID_VIEWS = ['overview', 'rankings', 'requests'];
  const VALID_PERIODS = ['today', '7d', '30d', 'all'];
  const SORT_LABELS = {
    tokens: 'Token',
    calls: '请求',
    cost: '费用',
    cache: '缓存命中',
    speed: '速度',
    ttft: '首字',
    failure: '失败率',
    traffic: '流量',
  };
  const FILTER_SELECTS = {
    computer: '#filter-computer',
    agent: '#filter-agent',
    purpose: '#filter-purpose',
    provider: '#filter-provider',
    model: '#filter-model',
    account: '#filter-account',
  };

  if (!F || !C) {
    document.body.innerHTML =
      '<div style="padding:48px;font:14px/1.6 system-ui;color:#7b7468">页面脚本缺失。请确认 format.js 与 charts.js 已正确加载。</div>';
    return;
  }

  const hostBridge = globalThis.magpie || null;
  const state = {
    view: 'overview',
    period: '30d',
    theme: 'system',
    hostDark: null,
    options: {},
    summary: null,
    summaryAt: null,
    summaryLoading: false,
    summaryError: null,
    fallbackMode: false,
    health: null,
    filters: {
      computer: '',
      agent: '',
      purpose: '',
      provider: '',
      model: '',
      account: '',
      status: '',
      q: '',
    },
    overview: {
      metric: 'tokens',
      mode: 'line',
      dimension: 'model',
      highlight: null,
      hoverHighlight: null,
    },
    rankings: {
      dimension: 'model',
      sort: 'tokens',
      dir: 'desc',
      q: '',
    },
    requests: {
      offset: 0,
      limit: 50,
      data: null,
      loading: false,
      error: null,
      seq: 0,
      abort: null,
    },
    chartModel: null,
    summarySeq: 0,
    summaryAbort: null,
    searchTimer: null,
    rankingTimer: null,
    resizeTimer: null,
    toastTimer: null,
    saveTimer: null,
    lastFocused: null,
  };

  function esc(value) {
    return F.escapeHtml(value);
  }

  function safe(value, fallback) {
    return F.sanitizeDisplay(value, fallback);
  }

  function num(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isLocalPage() {
    const host = String(globalThis.location?.hostname || '')
      .toLowerCase()
      .replace(/^\[|\]$/g, '');
    return (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.localhost')
    );
  }

  function apiBase() {
    if (SERVICE_PAGE) return `${globalThis.location.origin}/`;
    const configured = hostBridge?.service;
    if (configured) {
      try {
        const url = new URL(configured, globalThis.location.href);
        if (!url.pathname.endsWith('/')) url.pathname += '/';
        return url.href;
      } catch {
        return null;
      }
    }
    if (isLocalPage()) {
      const port = Number(state.options.port) || DEFAULT_PORT;
      return `http://127.0.0.1:${port}/`;
    }
    return null;
  }

  function apiUrl(path) {
    const base = apiBase();
    if (!base) return null;
    return new URL(String(path).replace(/^\/+/, ''), base).href;
  }

  async function fetchJson(path, { signal } = {}) {
    if (state.fallbackMode) throw new Error('当前宿主未提供本地数据服务');
    const url = apiUrl(path);
    if (!url) throw new Error('当前环境未连接数据服务');
    const response = await fetch(url, {
      cache: 'no-store',
      credentials: 'omit',
      headers: { accept: 'application/json' },
      signal,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(payload?.error?.message || `数据服务 HTTP ${response.status}`);
    }
    if (!payload || typeof payload !== 'object') {
      throw new Error('数据服务返回了非 JSON 数据');
    }
    return payload;
  }

  async function redirectToService() {
    if (!hostBridge || SERVICE_PAGE) return false;
    let ready = null;
    try {
      ready = await Promise.race([
        Promise.resolve(hostBridge.ready).catch(() => null),
        delay(1500).then(() => null),
      ]);
    } catch {
      ready = null;
    }
    let options = {};
    try {
      options =
        (await Promise.race([
          Promise.resolve(hostBridge.options?.get?.()).catch(() => null),
          delay(800).then(() => null),
        ])) || {};
    } catch {
      options = {};
    }
    const configuredPort = Number(options.port);
    const port =
      Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort < 65536
        ? configuredPort
        : DEFAULT_PORT;

    const serviceUrl = hostBridge.service || `http://127.0.0.1:${port}/`;

    let base;
    try {
      base = new URL(serviceUrl, globalThis.location.href);
    } catch {
      return false;
    }
    if (!base.pathname.endsWith('/')) base.pathname += '/';
    const target = new URL('page/index.html', base);
    target.searchParams.set('service', '1');
    const dark =
      ready && typeof ready.dark === 'boolean'
        ? ready.dark
        : hostBridge.theme && typeof hostBridge.theme.dark === 'boolean'
          ? hostBridge.theme.dark
          : null;
    if (dark != null) target.searchParams.set('theme', dark ? 'dark' : 'light');
    if (VALID_PERIODS.includes(options.defaultPeriod)) {
      target.searchParams.set('period', options.defaultPeriod);
    }
    if (globalThis.location?.hash) target.hash = globalThis.location.hash;
    globalThis.location.replace(target.href);
    return true;
  }

  async function loadOptions() {
    let options = {};
    if (hostBridge?.options?.get) {
      try {
        options =
          (await Promise.race([
            Promise.resolve(hostBridge.options.get()).catch(() => null),
            delay(800).then(() => null),
          ])) || {};
      } catch {
        options = {};
      }
    }
    if (!options || Object.keys(options).length === 0) {
      try {
        const raw = globalThis.localStorage?.getItem('ug.options');
        if (raw) options = JSON.parse(raw) || {};
      } catch {
        options = {};
      }
    }
    state.options = {
      theme: 'system',
      port: DEFAULT_PORT,
      gatewayPort: 0,
      defaultPeriod: '30d',
      ...(options || {}),
    };
  }

  function saveOptions(patch) {
    state.options = { ...state.options, ...patch };
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(async () => {
      const payload = { ...state.options };
      try {
        if (hostBridge?.options?.set) await hostBridge.options.set(payload);
      } catch {
        // Older hosts may not accept the full option object.
      }
      try {
        globalThis.localStorage?.setItem('ug.options', JSON.stringify(payload));
      } catch {
        // Storage is optional in the sandbox.
      }
    }, 1200);
  }

  function resolvedTheme() {
    if (state.theme === 'light' || state.theme === 'dark') return state.theme;
    if (typeof state.hostDark === 'boolean') return state.hostDark ? 'dark' : 'light';
    try {
      return globalThis.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    } catch {
      return 'light';
    }
  }

  function applyTheme() {
    document.documentElement.dataset.ugTheme = resolvedTheme();
    const button = $('#theme-toggle');
    if (!button) return;
    const dark = resolvedTheme() === 'dark';
    const label = dark ? '切换到浅色主题' : '切换到深色主题';
    button.setAttribute('aria-label', label);
    button.setAttribute('title', label);
  }

  function toggleTheme() {
    state.theme = resolvedTheme() === 'dark' ? 'light' : 'dark';
    applyTheme();
    saveOptions({ theme: state.theme });
    if (state.summary) {
      renderChart();
      renderInsights();
    }
  }

  function buildQuery() {
    const query = new URLSearchParams();
    query.set('period', state.period);
    for (const key of ['computer', 'agent', 'purpose', 'provider', 'model', 'account']) {
      if (state.filters[key]) query.set(key, state.filters[key]);
    }
    if (state.filters.status === 'failed') query.set('failed', '1');
    if (state.filters.status === 'retried') query.set('retried', '1');
    const text = state.filters.q.trim();
    if (text) query.set('q', text);
    return query;
  }

  function updateExportLink() {
    const link = $('#export-button');
    if (!link) return;
    const url = apiUrl(`/api/export.csv?${buildQuery().toString()}`);
    if (!url || state.fallbackMode) {
      link.setAttribute('aria-disabled', 'true');
      link.href = '#';
      link.title = '导出需要本地数据服务';
      return;
    }
    link.removeAttribute('aria-disabled');
    link.href = url;
    link.setAttribute('download', `magpie-usage-${state.period}.csv`);
    link.title = '导出当前筛选的 CSV';
  }

  function setBusy(busy) {
    $('#refresh-button')?.classList.toggle('is-busy', Boolean(busy));
  }

  function formatClock(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
    const pad = (value) => String(value).padStart(2, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function formatTimestamp(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value || '—');
    const pad = (item) => String(item).padStart(2, '0');
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(
      date.getMinutes(),
    )}:${pad(date.getSeconds())}`;
  }

  function updateGatewayState() {
    const element = $('#gateway-state');
    if (!element) return;
    const label = element.querySelector('span');
    element.classList.remove('is-ok', 'is-bad');
    element.removeAttribute('title');
    if (state.fallbackMode) {
      label.textContent = '宿主只读';
      element.title = '当前宿主未提供本地数据服务，使用 usage:summary 读取';
      return;
    }
    if (state.summaryError) {
      element.classList.add('is-bad');
      label.textContent = '连接失败';
      element.title = state.summaryError.message || '无法连接本地数据服务';
      return;
    }
    if (state.health?.gatewayOk) {
      element.classList.add('is-ok');
      label.textContent = '网关在线';
      element.title = [state.health.gatewayUrl, state.health.gatewayVersion]
        .filter(Boolean)
        .join(' · ');
      return;
    }
    if (state.health) {
      element.classList.add('is-bad');
      label.textContent = '网关离线';
      element.title = state.health.gatewayUrl || '无法连接 Magpie 网关';
      return;
    }
    label.textContent = '连接中';
  }

  function updateStatus() {
    updateGatewayState();
    const stamp = $('#updated-at');
    if (stamp) {
      stamp.textContent = state.summaryAt
        ? `更新于 ${formatClock(state.summaryAt)}`
        : state.summaryLoading
          ? '读取中…'
          : '尚未更新';
    }
  }

  function showBanner(message, warn) {
    const banner = $('#connection-banner');
    if (!banner) return;
    $('#banner-text').textContent = message;
    banner.classList.toggle('is-warn', Boolean(warn));
    banner.hidden = false;
  }

  function hideBanner() {
    const banner = $('#connection-banner');
    if (banner) banner.hidden = true;
  }

  async function loadHealth() {
    if (state.fallbackMode) {
      state.health = null;
      updateStatus();
      return;
    }
    try {
      state.health = await fetchJson('/api/health');
    } catch {
      state.health = { ok: false, gatewayOk: false };
    }
    updateStatus();
  }

  function renderSkeleton() {
    const card = `
      <div class="skeleton-card">
        <div class="skeleton skeleton-line w40"></div>
        <div class="skeleton skeleton-figure"></div>
        <div class="skeleton skeleton-line w75"></div>
        <div class="skeleton skeleton-line w60"></div>
      </div>`;
    $('#kpi-strip').innerHTML = Array.from({ length: 5 }, () => card).join('');
    $('#overview-chart').innerHTML =
      '<div class="skeleton-panel" style="min-height:322px"><div class="skeleton skeleton-line w40"></div><div class="skeleton" style="height:250px;margin-top:14px"></div></div>';
    $('#overview-breakdown').innerHTML = Array.from(
      { length: 6 },
      () =>
        '<div style="padding:6px 4px"><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-line w60"></div></div>',
    ).join('');
    $('#insight-grid').innerHTML = Array.from(
      { length: 3 },
      () =>
        '<div class="skeleton-panel" style="min-height:226px"><div class="skeleton skeleton-line w40"></div><div class="skeleton skeleton-line w75"></div><div class="skeleton" style="height:110px;margin-top:16px"></div></div>',
    ).join('');
    $('#rankings-body').innerHTML =
      '<div class="skeleton-panel" style="min-height:320px"><div class="skeleton skeleton-line w40"></div><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-line w75"></div></div>';
    $('#requests-body').innerHTML =
      '<div class="skeleton-panel" style="min-height:320px"><div class="skeleton skeleton-line w40"></div><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-line w75"></div></div>';
  }

  function renderEmptyAll() {
    const message =
      state.summaryError?.message ||
      (state.fallbackMode
        ? '当前宿主未提供 usage:summary，请升级 Magpie 或在浏览器中运行 npm run serve。'
        : '正在连接 Magpie 本地服务…');
    $('#kpi-strip').innerHTML = `
      <div class="empty-state" style="grid-column:1/-1">
        <strong>暂时读不到用量数据</strong>
        <p>${esc(message)}</p>
        <button class="action-button" type="button" data-action="retry">重试</button>
      </div>`;
    $('#overview-chart').innerHTML = '<div class="chart-empty">暂无走势数据</div>';
    $('#overview-breakdown').innerHTML = '';
    $('#insight-grid').innerHTML = '';
    $('#rankings-body').innerHTML = '';
    $('#requests-body').innerHTML = '';
    $('#ranking-count').textContent = '—';
    $('#request-meta').textContent = '—';
  }

  function populateSelect(select, allLabel, entries, current) {
    if (!select) return;
    const options = [`<option value="">${esc(allLabel)}</option>`];
    let found = false;
    for (const entry of entries) {
      const value = String(entry.value);
      if (value === current) found = true;
      options.push(`<option value="${esc(value)}">${esc(entry.label)}</option>`);
    }
    if (current && !found) {
      options.push(`<option value="${esc(current)}">${esc(current)}</option>`);
    }
    select.innerHTML = options.join('');
    select.value = current || '';
  }

  function syncFilterControls() {
    const summary = state.summary;
    if (!summary) {
      updateFilterChips();
      return;
    }
    const computers = Array.isArray(summary.computers) ? [...summary.computers] : [];
    if (!computers.some((item) => item.id === 'this')) computers.unshift({ id: 'this', name: '' });
    populateSelect(
      $('#filter-computer'),
      '全部电脑',
      computers.map((item) => ({
        value: item.id,
        label:
          item.id === 'this' && !safe(item.name)
            ? '本机'
            : safe(item.name, safe(item.id, '未知电脑')),
      })),
      state.filters.computer,
    );
    populateSelect(
      $('#filter-agent'),
      '全部 Agent',
      (summary.agents || []).map((item) => ({
        value: item.id,
        label: safe(item.name, safe(item.id, '未知 Agent')),
      })),
      state.filters.agent,
    );
    populateSelect(
      $('#filter-purpose'),
      '全部用途',
      (summary.purposes || []).map((id) => ({ value: id, label: F.purposeLabel(id) })),
      state.filters.purpose,
    );
    populateSelect(
      $('#filter-provider'),
      '全部供应商',
      (summary.providers || []).map((item) => ({
        value: item.id,
        label: safe(item.name, safe(item.id, '未知供应商')),
      })),
      state.filters.provider,
    );
    populateSelect(
      $('#filter-model'),
      '全部模型',
      (summary.by?.model || []).map((item) => ({
        value: item.id,
        label: safe(item.name, safe(item.id, '未知模型')),
      })),
      state.filters.model,
    );
    const accounts = (summary.accounts || []).filter(
      (item) => safe(item.id) || safe(item.name),
    );
    populateSelect(
      $('#filter-account'),
      '全部账号',
      accounts.map((item) => ({
        value: item.id,
        label: safe(item.name || item.id, '未命名账号'),
      })),
      state.filters.account,
    );
    $$('[data-status]').forEach((button) => {
      button.classList.toggle('is-active', (button.dataset.status || '') === state.filters.status);
    });
    updateFilterChips();
  }

  function dictionaryLabel(kind, id) {
    const summary = state.summary;
    if (!summary) return id;
    if (kind === 'computer') {
      const item = (summary.computers || []).find((entry) => entry.id === id);
      if (id === 'this' && !safe(item?.name)) return '本机';
      return safe(item?.name, safe(id, '未知电脑'));
    }
    if (kind === 'agent') {
      const item = (summary.agents || []).find((entry) => entry.id === id);
      return safe(item?.name, safe(id, '未知 Agent'));
    }
    if (kind === 'purpose') return F.purposeLabel(id);
    if (kind === 'provider') {
      const item = (summary.providers || []).find((entry) => entry.id === id);
      return safe(item?.name, safe(id, '未知供应商'));
    }
    if (kind === 'model') {
      const item = (summary.by?.model || []).find((entry) => entry.id === id);
      return safe(item?.name, safe(id, '未知模型'));
    }
    if (kind === 'account') {
      const item = (summary.accounts || []).find((entry) => entry.id === id);
      return safe(item?.name || item?.id, '未命名账号');
    }
    return id;
  }

  function updateFilterChips() {
    const chips = [];
    for (const key of ['computer', 'agent', 'purpose', 'provider', 'model', 'account']) {
      const value = state.filters[key];
      if (!value) continue;
      const label = dictionaryLabel(key, value);
      const prefix =
        key === 'computer'
          ? '电脑'
          : key === 'agent'
            ? 'Agent'
            : key === 'purpose'
              ? '用途'
              : key === 'provider'
                ? '供应商'
                : key === 'model'
                  ? '模型'
                  : '账号';
      chips.push(
        `<span class="chip"><span class="chip-label">${esc(prefix)}: ${esc(
          label,
        )}</span><button type="button" data-clear-filter="${key}" aria-label="移除${esc(
          prefix,
        )}筛选">×</button></span>`,
      );
    }
    if (state.filters.status) {
      const label = state.filters.status === 'failed' ? '失败' : '重试后成功';
      chips.push(
        `<span class="chip"><span class="chip-label">状态: ${label}</span><button type="button" data-clear-filter="status" aria-label="移除状态筛选">×</button></span>`,
      );
    }
    if (state.filters.q.trim()) {
      chips.push(
        `<span class="chip"><span class="chip-label">搜索: “${esc(
          state.filters.q.trim(),
        )}”</span><button type="button" data-clear-filter="q" aria-label="移除搜索">×</button></span>`,
      );
    }
    const container = $('#filter-chips');
    if (!container) return;
    container.innerHTML = chips.length
      ? `${chips.join('')}<button class="reset-button" type="button" data-action="reset-filters">重置筛选</button>`
      : '<span class="filter-hint">筛选会同时作用于总览、排行与请求明细</span>';
  }

  function updatePeriodButtons() {
    $$('[data-period]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.period === state.period);
    });
  }

  function setPeriod(period) {
    if (!VALID_PERIODS.includes(period) || state.period === period) return;
    state.period = period;
    updatePeriodButtons();
    saveOptions({ defaultPeriod: period });
    refreshAll();
  }

  function setFilters(patch) {
    Object.assign(state.filters, patch);
    state.requests.offset = 0;
    state.requests.data = null;
    state.requests.error = null;
    syncFilterControls();
    refreshAll();
  }

  function resetFilters() {
    state.filters = {
      computer: '',
      agent: '',
      purpose: '',
      provider: '',
      model: '',
      account: '',
      status: '',
      q: '',
    };
    const search = $('#filter-search');
    if (search) search.value = '';
    state.requests.offset = 0;
    state.requests.data = null;
    syncFilterControls();
    refreshAll();
  }

  function applyItemFilter(dimension, id) {
    if (!dimension || !id || id === '__other' || id === '__total') return;
    if (dimension === 'modelAt') {
      const slash = id.indexOf('/');
      if (slash > 0) {
        setFilters({ provider: id.slice(0, slash), model: id.slice(slash + 1) });
      } else {
        setFilters({ q: id });
      }
      return;
    }
    if (['model', 'provider', 'agent'].includes(dimension)) {
      setFilters({ [dimension]: id });
    }
  }

  async function fetchSummaryPayload(signal) {
    if (state.fallbackMode) {
      if (typeof hostBridge?.read !== 'function') {
        throw new Error('当前宿主未提供 usage:summary 读取权限');
      }
      const payload = await hostBridge.read('usage:summary', { period: state.period });
      const summary = payload?.summary || payload?.data || payload;
      if (!summary || typeof summary !== 'object') {
        throw new Error('usage:summary 没有返回可用数据');
      }
      return summary;
    }
    const query = buildQuery();
    query.set('limit', '1');
    return fetchJson(`/api/usage?${query.toString()}`, { signal });
  }

  async function loadSummary() {
    const seq = ++state.summarySeq;
    state.summaryAbort?.abort();
    const controller = new AbortController();
    state.summaryAbort = controller;
    state.summaryLoading = true;
    state.summaryError = null;
    setBusy(true);
    if (!state.summary) renderSkeleton();
    updateStatus();
    try {
      const data = await fetchSummaryPayload(controller.signal);
      if (seq !== state.summarySeq) return;
      state.summary = data;
      state.summaryAt = new Date();
      state.summaryError = null;
      state.health = { ...(state.health || {}), ok: true, gatewayOk: true };
      hideBanner();
      syncFilterControls();
      renderAll();
    } catch (error) {
      if (error?.name === 'AbortError' || seq !== state.summarySeq) return;
      state.summaryError = error instanceof Error ? error : new Error(String(error));
      showBanner(state.summaryError.message || '加载用量失败', false);
      if (!state.summary) {
        renderEmptyAll();
      } else {
        renderAll();
      }
    } finally {
      if (seq === state.summarySeq) {
        state.summaryLoading = false;
        setBusy(false);
        updateStatus();
      }
    }
  }

  function refreshAll() {
    state.requests.offset = 0;
    state.requests.data = null;
    state.requests.error = null;
    updateExportLink();
    loadSummary();
    if (state.view === 'requests') loadRequests();
  }

  function metricUnit(metric) {
    if (metric === 'cost') return '费用';
    if (metric === 'calls') return '请求';
    if (metric === 'speed') return 'token/秒';
    if (metric === 'ttft') return '首字耗时';
    if (metric === 'traffic') return '流量';
    return 'Token';
  }

  function formatMetricValue(value, metric, exact) {
    if (value == null || !Number.isFinite(Number(value))) return '—';
    const parsed = Number(value);
    if (metric === 'cost') return F.currency(parsed, 0);
    if (metric === 'calls') return exact ? F.exactNumber(parsed) : F.compactNumber(parsed);
    if (metric === 'speed') return F.speedValue(parsed);
    if (metric === 'ttft') return F.ttft(parsed * 1000);
    if (metric === 'traffic') return F.formatBytes(parsed);
    return exact ? F.exactNumber(parsed) : F.compactNumber(parsed);
  }

  function itemMetric(item, metric) {
    if (!item) return 0;
    if (metric === 'tokens') return F.tokenTotal(item);
    if (metric === 'cost') return num(item.cost);
    if (metric === 'calls') return num(item.calls);
    if (metric === 'speed') return F.speedQuantile(item.rates, 0.5, item) || 0;
    if (metric === 'ttft') {
      return num(item.timed) > 0 ? num(item.ttft_ms) / num(item.timed) / 1000 : 0;
    }
    if (metric === 'traffic') return num(item.up_bytes) + num(item.down_bytes);
    return 0;
  }

  function bucketMetric(stat, metric) {
    if (!stat) return 0;
    if (metric === 'tokens') return F.tokenTotal(stat);
    if (metric === 'cost') return num(stat.cost);
    if (metric === 'calls') return num(stat.calls);
    if (metric === 'speed') return F.speedQuantile(stat.rates, 0.5, stat) || 0;
    if (metric === 'ttft') {
      return num(stat.timed) > 0 ? num(stat.ttft_ms) / num(stat.timed) / 1000 : 0;
    }
    if (metric === 'traffic') return num(stat.up_bytes) + num(stat.down_bytes);
    return 0;
  }

  function bucketTotal(bucket, metric) {
    if (!bucket) return 0;
    if (metric === 'tokens') return F.tokenTotal(bucket);
    if (metric === 'cost') return num(bucket.cost);
    if (metric === 'calls') return num(bucket.calls);
    if (metric === 'speed') return F.speedQuantile(bucket.rates, 0.5, bucket) || 0;
    if (metric === 'ttft') {
      return num(bucket.timed) > 0 ? num(bucket.ttft_ms) / num(bucket.timed) / 1000 : 0;
    }
    if (metric === 'traffic') return num(bucket.up_bytes) + num(bucket.down_bytes);
    return 0;
  }

  function displayName(item, id) {
    return safe(item?.name || id, safe(id, '未知条目'));
  }

  function buildChartModel() {
    const summary = state.summary;
    const dimension = state.overview.dimension;
    const metric = state.overview.metric;
    const forced = metric === 'speed' || metric === 'ttft';
    const mode = forced ? 'line' : state.overview.mode;
    const buckets = Array.isArray(summary?.series) ? summary.series : [];
    const byItems = Array.isArray(summary?.by?.[dimension]) ? summary.by[dimension] : [];
    const itemMap = new Map(byItems.map((item) => [String(item.id), item]));
    const ids = new Set();
    for (const item of byItems) ids.add(String(item.id));
    for (const bucket of buckets) {
      for (const id of Object.keys(bucket.by?.[dimension] || {})) ids.add(id);
    }

    const scored = Array.from(ids).map((id) => {
      const item = itemMap.get(id);
      const value = item
        ? itemMetric(item, metric)
        : buckets.reduce(
            (sum, bucket) => sum + bucketMetric(bucket.by?.[dimension]?.[id], metric),
            0,
          );
      const calls = item
        ? num(item.calls)
        : buckets.reduce(
            (sum, bucket) => sum + num(bucket.by?.[dimension]?.[id]?.calls),
            0,
          );
      return { id, item, value, calls };
    });
    const direction = metric === 'ttft' ? 1 : -1;
    scored.sort((left, right) => {
      const delta = (left.value - right.value) * direction;
      return delta || right.calls - left.calls;
    });

    const top = scored.slice(0, 7);
    const rest = scored.slice(7);
    const series = top.map((entry, index) => ({
      id: entry.id,
      name: displayName(entry.item, entry.id),
      color: `var(--ug-c${index + 1})`,
      values: buckets.map((bucket) =>
        bucketMetric(bucket.by?.[dimension]?.[entry.id], metric),
      ),
    }));
    const breakdown = top.map((entry, index) => ({
      ...entry,
      name: displayName(entry.item, entry.id),
      color: `var(--ug-c${index + 1})`,
    }));

    if (rest.length && !forced) {
      const otherValues = buckets.map((bucket, bucketIndex) => {
        const topSum = series.reduce(
          (sum, item) => sum + Math.max(0, num(item.values[bucketIndex])),
          0,
        );
        const totalValue = bucketTotal(bucket, metric);
        return Math.max(0, totalValue - topSum);
      });
      series.push({
        id: '__other',
        name: '其他',
        color: 'var(--ug-c8)',
        values: otherValues,
      });
      breakdown.push({
        id: '__other',
        name: '其他',
        color: 'var(--ug-c8)',
        value: rest.reduce((sum, entry) => sum + entry.value, 0),
        calls: rest.reduce((sum, entry) => sum + entry.calls, 0),
        isOther: true,
        count: rest.length,
      });
    }

    if (series.length === 0) {
      series.push({
        id: '__total',
        name: '总计',
        color: 'var(--ug-c1)',
        values: buckets.map((bucket) => bucketTotal(bucket, metric)),
      });
      breakdown.push({
        id: '__total',
        name: '总计',
        color: 'var(--ug-c1)',
        value: itemMetric(summary, metric),
        calls: num(summary?.calls),
      });
    }

    return {
      buckets,
      series,
      breakdown,
      metric,
      mode,
      totals: buckets.map((bucket) => bucketTotal(bucket, metric)),
      highlight: state.overview.hoverHighlight || state.overview.highlight,
      ariaLabel: `${metricUnit(metric)}用量走势`,
    };
  }

  function updateChartControls() {
    const metric = state.overview.metric;
    const forced = metric === 'speed' || metric === 'ttft';
    const effectiveMode = forced ? 'line' : state.overview.mode;
    $$('#metric-pills [data-metric]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.metric === metric);
    });
    $$('#mode-toggle [data-mode]').forEach((button) => {
      const isBar = button.dataset.mode === 'bar';
      button.classList.toggle('is-active', button.dataset.mode === effectiveMode);
      button.disabled = forced && isBar;
      button.title = forced && isBar ? '速度与首字耗时使用趋势线更有意义' : '';
    });
    const dimension = $('#dimension-select');
    if (dimension) dimension.value = state.overview.dimension;
  }

  function renderChart(model = buildChartModel()) {
    const container = $('#overview-chart');
    if (!container) return;
    const width = Math.max(320, Math.round((container.clientWidth || 760) - 22));
    const chartModel = { ...model, width, height: 300 };
    state.chartModel = chartModel;
    container.innerHTML = C.renderTimeSeries(chartModel);
  }

  function renderBreakdown(model = state.chartModel || buildChartModel()) {
    const container = $('#overview-breakdown');
    if (!container) return;
    const items = Array.isArray(model?.breakdown) ? model.breakdown : [];
    if (items.length === 0) {
      container.innerHTML = '<div class="chart-empty compact">暂无拆分数据</div>';
      return;
    }
    const additive = ['tokens', 'cost', 'calls', 'traffic'].includes(model.metric);
    const total = items.reduce((sum, item) => sum + Math.max(0, num(item.value)), 0) || 1;
    const totalCalls = items.reduce((sum, item) => sum + Math.max(0, num(item.calls)), 0) || 1;
    const max = Math.max(...items.map((item) => Math.abs(num(item.value))), 1);
    const highlight = state.overview.highlight;
    container.innerHTML = items
      .map((item) => {
        const share = additive ? num(item.value) / total : num(item.calls) / totalCalls;
        const width = Math.max(0, Math.min(100, (Math.abs(num(item.value)) / max) * 100));
        const active = highlight === item.id;
        const dimmed = Boolean(highlight) && !active;
        const meta = item.isOther
          ? `其余 ${item.count} 项 · ${F.exactNumber(item.calls)} 请求`
          : `${F.percent(share)} · ${F.exactNumber(item.calls)} 请求`;
        const filter =
          item.isOther || item.id === '__total'
            ? '<span></span>'
            : `<button class="breakdown-filter" type="button" data-filter-dim="${esc(
                state.overview.dimension,
              )}" data-filter-id="${esc(item.id)}" aria-label="按 ${esc(item.name)} 筛选">
                <svg aria-hidden="true" viewBox="0 0 14 14"><path d="M2 3h10L8.5 8v3.5L5.5 10V8L2 3Z"></path></svg>
              </button>`;
        return `<div class="breakdown-row${active ? ' is-active' : ''}${
          dimmed ? ' is-dim' : ''
        }" data-highlight-id="${esc(item.id)}" style="--row-color:${esc(
          item.color,
        )}" tabindex="0">
          <span class="swatch"></span>
          <span class="breakdown-name" title="${esc(item.name)}">${esc(item.name)}</span>
          <span class="breakdown-value">${esc(
            formatMetricValue(item.value, model.metric),
          )}</span>
          ${filter}
          <span class="breakdown-meta">${esc(meta)}</span>
          <span class="mini-bar"><i style="width:${width.toFixed(2)}%"></i></span>
        </div>`;
      })
      .join('');
  }

  function renderKpis() {
    const summary = state.summary;
    if (!summary) return;
    const calls = num(summary.calls);
    const errors = num(summary.errors);
    const retried = num(summary.retried);
    const canceled = num(summary.canceled);
    const unpriced = num(summary.unpriced);
    const credits = num(summary.credits);
    const timed = num(summary.timed);
    const decodeN =
      num(summary.decode_n) ||
      Object.values(summary.rates?.s || {}).reduce((sum, count) => sum + num(count), 0);
    const input = num(summary.input);
    const output = num(summary.output);
    const cacheRead = num(summary.cache_read);
    const cacheWrite = num(summary.cache_write);
    const reasoning = num(summary.reasoning);
    const totalTokens = F.tokenTotal(summary);
    const segments = [
      { label: '输入', value: input, color: 'var(--ug-c1)' },
      { label: '输出', value: output, color: 'var(--ug-c2)' },
      { label: '缓存', value: cacheRead + cacheWrite, color: 'var(--ug-c3)' },
    ];
    const segmentTotal = segments.reduce((sum, item) => sum + Math.max(0, item.value), 0) || 1;
    const hit = F.cacheHitRate(summary);
    const p50 = F.speedQuantile(summary.rates, 0.5, summary);
    const p90 = F.speedQuantile(summary.rates, 0.9, summary);
    const floor = F.floorSpeed(summary.rates, 0.5, summary);
    const floorN = num(summary.floor_n);
    const avgTtft = timed > 0 ? num(summary.ttft_ms) / timed : null;
    const perMillion = F.costPerMillion(summary);

    $('#kpi-strip').innerHTML = `
      <article class="kpi-card" style="--kpi-accent:var(--ug-c1)">
        <div class="kpi-head"><span class="kpi-label">Token</span><span class="kpi-note">总量</span></div>
        <div class="kpi-value" title="精确值：${esc(F.exactNumber(totalTokens))} Token">${esc(
          F.compactNumber(totalTokens),
        )}</div>
        <div class="kpi-sub">
          ${segments
            .map(
              (item) =>
                `<span><b>${item.label}</b> ${esc(F.compactNumber(item.value))}</span>`,
            )
            .join('')}
          ${reasoning > 0 ? `<span>含思考 ${esc(F.compactNumber(reasoning))}</span>` : ''}
        </div>
        <div class="mini-stack" aria-hidden="true">
          ${segments
            .map(
              (item) =>
                `<i style="width:${((Math.max(0, item.value) / segmentTotal) * 100).toFixed(
                  2,
                )}%;background:${item.color}"></i>`,
            )
            .join('')}
        </div>
      </article>

      <article class="kpi-card" style="--kpi-accent:var(--ug-c3)">
        <div class="kpi-head"><span class="kpi-label">请求</span><span class="kpi-note">${esc(
          F.percent(F.successRate(summary)),
        )} 成功</span></div>
        <div class="kpi-value" title="精确值：${esc(F.exactNumber(calls))} 次">${esc(
          F.compactNumber(calls),
        )}</div>
        <div class="kpi-sub">
          <button class="link-button" type="button" data-action="failed">${esc(
            F.exactNumber(errors),
          )} 次失败</button>
          <button class="link-button" type="button" data-action="retried">${esc(
            F.exactNumber(retried),
          )} 次重试后成功</button>
          <span>${esc(F.exactNumber(canceled))} 次已取消</span>
        </div>
        <div class="kpi-foot">↑ ${esc(F.formatBytes(summary.up_bytes))} · ↓ ${esc(
          F.formatBytes(summary.down_bytes),
        )}</div>
      </article>

      <article class="kpi-card" style="--kpi-accent:var(--ug-accent)">
        <div class="kpi-head"><span class="kpi-label">费用</span><span class="kpi-note">USD</span></div>
        <div class="kpi-value kpi-emerald" title="未计价 ${esc(
          F.exactNumber(unpriced),
        )} 次">${esc(F.currency(summary.cost, unpriced))}</div>
        <div class="kpi-sub">
          <span>${esc(F.exactNumber(unpriced))} 次调用未计价</span>
          ${credits > 0 ? `<span>${esc(F.formatCredits(credits))} 积分</span>` : ''}
        </div>
        <div class="kpi-foot">${esc(
          perMillion == null ? '—' : `${F.currency(perMillion, 0)} / 1M tok`,
        )}</div>
      </article>

      <article class="kpi-card" style="--kpi-accent:var(--ug-c6)">
        <div class="kpi-head"><span class="kpi-label">缓存命中率</span><span class="kpi-note">读取 / 提示</span></div>
        <div class="kpi-value">${esc(F.percent(hit, 2))}</div>
        <div class="progress" aria-hidden="true"><i style="width:${((hit || 0) * 100).toFixed(
          2,
        )}%"></i></div>
        <div class="kpi-foot">${esc(F.compactNumber(cacheRead))} 缓存读取 / ${esc(
          F.compactNumber(F.promptTotal(summary)),
        )} 总提示</div>
      </article>

      <article class="kpi-card" style="--kpi-accent:var(--ug-c2)">
        <div class="kpi-head"><span class="kpi-label">输出速度</span><span class="kpi-note">P50</span></div>
        <div class="kpi-value">${esc(F.speedValue(p50))}<small>token/秒</small></div>
        <div class="kpi-sub">
          <span>${esc(F.exactNumber(decodeN))} 次计时</span>
          <span class="badge">P90 ${esc(F.speedValue(p90))}</span>
        </div>
        <div class="kpi-foot">首字平均 ${esc(F.ttft(avgTtft))} · ${esc(
          F.exactNumber(timed),
        )} 次计时${
          floorN > 0
            ? `<br>≥${esc(F.speedValue(floor))} token/秒 · ${esc(F.exactNumber(floorN))} 次回复`
            : ''
        }</div>
      </article>`;
  }

  function renderInsights() {
    const summary = state.summary;
    const grid = $('#insight-grid');
    if (!summary || !grid) return;
    const sources = [
      { key: 'through', label: '经过 Magpie', color: 'var(--ug-c1)' },
      { key: 'direct', label: '本地会话直连', color: 'var(--ug-c2)' },
      { key: 'reported', label: '上报', color: 'var(--ug-c3)' },
    ].map((item) => {
      const stat = summary[item.key] || {};
      return {
        ...item,
        calls: num(stat.calls),
        tokens: F.tokenTotal(stat),
        cost: num(stat.cost),
        unpriced: num(stat.unpriced),
      };
    });
    const totalCalls = sources.reduce((sum, item) => sum + item.calls, 0) || 1;
    const payload = F.payloadBreakdown(summary);
    const p50 = F.speedQuantile(summary.rates, 0.5, summary);
    const p90 = F.speedQuantile(summary.rates, 0.9, summary);
    const speeds = [...(summary.speeds || [])]
      .sort((left, right) => num(right.tps) - num(left.tps))
      .slice(0, 4);
    const gridWidth = grid.clientWidth || 960;
    const histWidth = Math.max(260, Math.round(gridWidth / 3) - 36);

    grid.innerHTML = `
      <article class="panel insight-card">
        <div class="insight-head">
          <h3 class="insight-title">调用来源</h3>
          <span class="insight-total">${esc(F.exactNumber(totalCalls))} 请求</span>
        </div>
        <div class="source-list">
          ${sources
            .map(
              (item) => `<div class="source-row" style="--row-color:${item.color}">
                <span class="swatch"></span>
                <span class="source-name">${esc(item.label)}</span>
                <span class="source-value">${esc(F.exactNumber(item.calls))} 次</span>
                <span class="source-meta">${esc(F.compactNumber(item.tokens))} Token · ${esc(
                  F.currency(item.cost, item.unpriced),
                )} · ${esc(F.percent(item.calls / totalCalls))}</span>
              </div>`,
            )
            .join('')}
        </div>
        ${C.renderSegmentedBar(
          sources.map((item) => ({ value: item.calls, color: item.color, label: item.label })),
          { label: '调用来源构成' },
        )}
        <div class="legend">
          ${sources
            .map(
              (item) =>
                `<div class="legend-row"><span class="swatch" style="--row-color:${item.color}"></span><span>${esc(
                  item.label,
                )}</span><b>${esc(F.percent(item.calls / totalCalls))}</b></div>`,
            )
            .join('')}
        </div>
      </article>

      <article class="panel insight-card">
        <div class="insight-head">
          <h3 class="insight-title">上行流量构成</h3>
          <span class="insight-total">↑ ${esc(F.formatBytes(summary.up_bytes))} · ↓ ${esc(
            F.formatBytes(summary.down_bytes),
          )}</span>
        </div>
        ${C.renderSegmentedBar(
          payload.items.map((item) => ({
            value: item.bytes,
            color: item.color,
            label: item.label,
          })),
          { label: '上行流量构成' },
        )}
        <div class="legend">
          ${payload.items
            .map(
              (item) => `<div class="legend-row">
                <span class="swatch" style="--row-color:${item.color}"></span>
                <span>${esc(item.label)}</span>
                <b>${esc(F.formatBytes(item.bytes))} · ${esc(F.percent(item.ratio))}</b>
              </div>`,
            )
            .join('')}
        </div>
        <div class="kpi-foot">按上行实测字节拆分，总计 ${esc(
          F.formatBytes(payload.total),
        )}</div>
      </article>

      <article class="panel insight-card">
        <div class="insight-head">
          <h3 class="insight-title">速度分布 &amp; 极速榜</h3>
          <span class="insight-total">P50 ${esc(F.speedValue(p50))} · P90 ${esc(
            F.speedValue(p90),
          )}</span>
        </div>
        <div class="hist-wrap">${C.renderSpeedHistogram(summary, {
          width: histWidth,
          height: 168,
        })}</div>
        <div class="speed-list">
          ${
            speeds.length
              ? speeds
                  .map(
                    (item, index) => `<div class="speed-row">
                      <span class="speed-rank">${String(index + 1).padStart(2, '0')}</span>
                      <span class="speed-name" title="${esc(item.model || item.name || '')}">${esc(
                        safe(item.name || item.model, '未知模型'),
                      )}</span>
                      <span class="speed-value">${esc(F.speedValue(item.tps))}</span>
                    </div>`,
                  )
                  .join('')
              : '<span class="filter-hint">暂无测速样本</span>'
          }
        </div>
      </article>`;
  }

  function renderAll() {
    if (!state.summary) {
      renderEmptyAll();
      return;
    }
    renderKpis();
    const model = buildChartModel();
    renderChart(model);
    renderBreakdown(model);
    renderInsights();
    renderRankings();
    if (state.view === 'requests') renderRequests();
    updateChartControls();
    updateFilterChips();
    updateExportLink();
    updateStatus();
  }

  function sortValue(item, key) {
    if (key === 'tokens') return F.tokenTotal(item);
    if (key === 'calls') return num(item.calls);
    if (key === 'cost') return num(item.cost);
    if (key === 'cache') return F.cacheHitRate(item) ?? -1;
    if (key === 'speed') return F.speedQuantile(item.rates, 0.5, item) ?? -1;
    if (key === 'ttft') {
      return num(item.timed) > 0 ? num(item.ttft_ms) / num(item.timed) : Number.POSITIVE_INFINITY;
    }
    if (key === 'failure') return F.failureRate(item) ?? 0;
    if (key === 'traffic') return num(item.up_bytes) + num(item.down_bytes);
    return 0;
  }

  function sortHeader(key, label) {
    const active = state.rankings.sort === key;
    const arrow = active ? (state.rankings.dir === 'asc' ? '▲' : '▼') : '↕';
    return `<th class="num"><button class="sort${active ? ' is-active' : ''}" type="button" data-sort="${key}">${label}<span class="arrow">${arrow}</span></button></th>`;
  }

  function renderRankings() {
    const body = $('#rankings-body');
    if (!body) return;
    $$('#ranking-dims [data-dimension]').forEach((button) => {
      button.classList.toggle('is-active', button.dataset.dimension === state.rankings.dimension);
    });
    if (!state.summary) {
      body.innerHTML =
        '<div class="empty-state"><strong>暂无排行数据</strong><p>等待用量数据加载。</p></div>';
      $('#ranking-count').textContent = '—';
      return;
    }
    if (state.rankings.dimension === 'speeds') {
      renderSpeedRankings();
      return;
    }
    const dimension = state.rankings.dimension;
    const query = state.rankings.q.trim().toLowerCase();
    const items = (state.summary.by?.[dimension] || []).filter((item) => {
      if (!query) return true;
      return `${safe(item.name)} ${safe(item.id)}`.toLowerCase().includes(query);
    });
    items.sort((left, right) => {
      const delta = sortValue(left, state.rankings.sort) - sortValue(right, state.rankings.sort);
      return state.rankings.dir === 'asc' ? delta : -delta;
    });
    $('#ranking-count').textContent = `${F.exactNumber(items.length)} 项 · 按 ${
      SORT_LABELS[state.rankings.sort] || 'Token'
    } 排序`;
    if (items.length === 0) {
      body.innerHTML =
        '<div class="empty-state"><strong>没有匹配的条目</strong><p>换一个关键词或清空筛选后再看。</p></div>';
      return;
    }
    const maxTokens = Math.max(...items.map((item) => F.tokenTotal(item)), 1);
    body.innerHTML = `
      <div class="table-panel">
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th class="rank-number">#</th>
                <th>名称</th>
                ${sortHeader('tokens', 'Token')}
                ${sortHeader('calls', '请求')}
                ${sortHeader('cost', '费用')}
                ${sortHeader('cache', '缓存命中')}
                ${sortHeader('speed', '速度')}
                ${sortHeader('ttft', '首字')}
                ${sortHeader('failure', '失败率')}
                ${sortHeader('traffic', '流量')}
                <th></th>
              </tr>
            </thead>
            <tbody>
              ${items
                .map((item, index) => {
                  const tokens = F.tokenTotal(item);
                  const width = Math.max(0, Math.min(100, (tokens / maxTokens) * 100));
                  const speed = F.speedQuantile(item.rates, 0.5, item);
                  const ttft = num(item.timed) > 0 ? num(item.ttft_ms) / num(item.timed) : null;
                  return `<tr class="rank-row" data-rank-row="1" data-rank-dim="${esc(
                    dimension,
                  )}" data-rank-id="${esc(item.id)}" tabindex="0">
                    <td class="rank-number">${index + 1}</td>
                    <td class="name-cell">
                      <span class="name-main" title="${esc(safe(item.name, item.id))}">${esc(
                        safe(item.name, safe(item.id, '未知条目')),
                      )}</span>
                      <span class="name-sub" title="${esc(item.id)}">${esc(item.id)}</span>
                    </td>
                    <td class="num" title="精确值：${esc(F.exactNumber(tokens))}">
                      ${esc(F.compactNumber(tokens))}
                      <span class="inline-bar"><i style="width:${width.toFixed(2)}%"></i></span>
                    </td>
                    <td class="num">${esc(F.exactNumber(item.calls))}</td>
                    <td class="num">${esc(F.currency(item.cost, item.unpriced))}</td>
                    <td class="num">${esc(F.percent(F.cacheHitRate(item)))}</td>
                    <td class="num">${esc(F.speedValue(speed))}</td>
                    <td class="num">${esc(F.ttft(ttft))}</td>
                    <td class="num">${esc(F.percent(F.failureRate(item)))}</td>
                    <td class="num">${esc(
                      F.formatBytes(num(item.up_bytes) + num(item.down_bytes)),
                    )}</td>
                    <td><button class="row-filter" type="button" data-rank-filter="1" data-rank-dim="${esc(
                      dimension,
                    )}" data-rank-id="${esc(item.id)}">筛选</button></td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function renderSpeedRankings() {
    const body = $('#rankings-body');
    if (!body) return;
    const query = state.rankings.q.trim().toLowerCase();
    const speeds = [...(state.summary.speeds || [])]
      .filter(
        (item) =>
          !query ||
          `${safe(item.name)} ${safe(item.model)}`.toLowerCase().includes(query),
      )
      .sort((left, right) => num(right.tps) - num(left.tps));
    const providerSpeeds = [...(state.summary.provider_speeds || [])]
      .filter(
        (item) =>
          !query ||
          `${safe(item.name)} ${safe(item.model)} ${safe(item.provider_name)} ${safe(
            item.provider,
          )}`
            .toLowerCase()
            .includes(query),
      )
      .sort((left, right) => num(right.tps) - num(left.tps));
    $('#ranking-count').textContent = `${F.exactNumber(speeds.length)} 个模型 · ${F.exactNumber(
      providerSpeeds.length,
    )} 个供应商`;
    if (speeds.length === 0 && providerSpeeds.length === 0) {
      body.innerHTML =
        '<div class="empty-state"><strong>暂无测速样本</strong><p>当前筛选范围内还没有足够的速度样本。</p></div>';
      return;
    }
    const maxSpeed = Math.max(
      ...speeds.map((item) => num(item.tps)),
      ...providerSpeeds.map((item) => num(item.tps)),
      1,
    );
    const speedBar = (value) =>
      `<span class="speed-bar"><i style="width:${Math.max(
        0,
        Math.min(100, (num(value) / maxSpeed) * 100),
      ).toFixed(2)}%"></i></span>`;
    body.innerHTML = `
      <div class="table-panel speed-table">
        <div class="sub-table-head"><h3>模型测速</h3><span>按 P50 输出速度排序</span></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th class="rank-number">#</th><th>模型</th><th class="num">请求</th><th class="num">输出速度</th><th class="num">样本</th><th class="num">首字</th></tr></thead>
            <tbody>
              ${speeds
                .map(
                  (item, index) => `<tr>
                    <td class="rank-number">${index + 1}</td>
                    <td class="name-cell"><span class="name-main">${esc(
                      safe(item.name || item.model, '未知模型'),
                    )}</span><span class="name-sub">${esc(item.model || '')}</span></td>
                    <td class="num">${esc(F.exactNumber(item.requests))}</td>
                    <td class="num">${esc(F.speedValue(item.tps))}${speedBar(item.tps)}</td>
                    <td class="num">${esc(F.exactNumber(item.tps_n))}</td>
                    <td class="num">${esc(F.ttft(item.ttft_ms))}</td>
                  </tr>`,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>
      <div class="table-panel speed-table">
        <div class="sub-table-head"><h3>供应商测速</h3><span>同一模型在不同供应商下的表现</span></div>
        <div class="table-wrap">
          <table>
            <thead><tr><th class="rank-number">#</th><th>模型</th><th>供应商</th><th class="num">请求</th><th class="num">输出速度</th><th class="num">尝试 / 失败</th><th class="num">首字</th></tr></thead>
            <tbody>
              ${providerSpeeds
                .map(
                  (item, index) => `<tr>
                    <td class="rank-number">${index + 1}</td>
                    <td class="name-cell"><span class="name-main">${esc(
                      safe(item.name || item.model, '未知模型'),
                    )}</span><span class="name-sub">${esc(item.model || '')}</span></td>
                    <td>${esc(safe(item.provider_name || item.provider, '未知供应商'))}</td>
                    <td class="num">${esc(F.exactNumber(item.requests))}</td>
                    <td class="num">${esc(F.speedValue(item.tps))}${speedBar(item.tps)}</td>
                    <td class="num">${esc(F.exactNumber(item.tries ?? item.requests))} / ${esc(
                      F.exactNumber(item.failed),
                    )}</td>
                    <td class="num">${esc(F.ttft(item.ttft_ms))}</td>
                  </tr>`,
                )
                .join('')}
            </tbody>
          </table>
        </div>
      </div>`;
  }

  function statusMarkup(row) {
    const status = Number(row.status);
    const failed = status >= 400 || Boolean(row.err || row.error || row.err_type);
    if (status === 499 || row.canceled) {
      return '<span class="status-pill canceled">499 已取消</span>';
    }
    if (failed) {
      const title = row.error || (typeof row.err === 'string' ? row.err : '') || row.err_type || '';
      return `<span class="status-pill failed" title="${esc(title)}">失败</span>`;
    }
    const retry = num(row.tries) > 1;
    return `<span class="status-pill ok">${esc(status || 200)}</span>${
      retry ? '<span class="badge retry">重试</span>' : ''
    }`;
  }

  async function loadRequests() {
    if (state.fallbackMode) {
      state.requests.data = { rows: [], total: 0, offset: 0 };
      state.requests.error = new Error('当前宿主未提供请求日志，请使用本地服务模式');
      state.requests.loading = false;
      renderRequests();
      return;
    }
    const seq = ++state.requests.seq;
    state.requests.abort?.abort();
    const controller = new AbortController();
    state.requests.abort = controller;
    state.requests.loading = true;
    state.requests.error = null;
    renderRequests();
    const query = buildQuery();
    query.set('limit', String(state.requests.limit));
    query.set('offset', String(state.requests.offset));
    try {
      const data = await fetchJson(`/api/usage?${query.toString()}`, {
        signal: controller.signal,
      });
      if (seq !== state.requests.seq) return;
      state.requests.data = data;
      state.requests.offset = num(data.offset);
    } catch (error) {
      if (error?.name === 'AbortError' || seq !== state.requests.seq) return;
      state.requests.error = error instanceof Error ? error : new Error(String(error));
    } finally {
      if (seq === state.requests.seq) {
        state.requests.loading = false;
        renderRequests();
      }
    }
  }

  function renderRequests() {
    const body = $('#requests-body');
    const meta = $('#request-meta');
    if (!body) return;
    const requestState = state.requests;
    const rows = Array.isArray(requestState.data?.rows) ? requestState.data.rows : [];
    if (!requestState.data && !requestState.error) {
      if (meta) meta.textContent = '加载中…';
      body.innerHTML =
        '<div class="table-panel" style="padding:14px"><div class="skeleton skeleton-line w40"></div><div class="skeleton skeleton-line"></div><div class="skeleton skeleton-line w75"></div><div class="skeleton skeleton-line w60"></div></div>';
      return;
    }
    if (requestState.error && rows.length === 0) {
      if (meta) meta.textContent = '—';
      body.innerHTML = `<div class="empty-state"><strong>请求日志读取失败</strong><p>${esc(
        requestState.error.message,
      )}</p><button class="action-button" type="button" data-action="retry-requests">重试</button></div>`;
      return;
    }
    const total = num(requestState.data?.total) || rows.length;
    const offset = num(requestState.data?.offset) || requestState.offset;
    const from = rows.length ? offset + 1 : 0;
    const to = offset + rows.length;
    if (meta) {
      meta.textContent = `共 ${F.exactNumber(total)} 条 · ${F.exactNumber(from)}–${F.exactNumber(
        to,
      )}`;
    }
    const errorBanner = requestState.error
      ? `<div class="banner is-warn"><span class="banner-dot" aria-hidden="true"></span><span>${esc(
          requestState.error.message,
        )}</span></div>`
      : '';
    if (rows.length === 0) {
      body.innerHTML = `${errorBanner}<div class="empty-state"><strong>当前筛选下没有请求</strong><p>换一个时间范围或清空筛选后再看。</p></div>`;
      return;
    }
    body.innerHTML = `${errorBanner}
      <div class="table-panel">
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>时间</th>
                <th>状态</th>
                <th>Agent</th>
                <th>模型</th>
                <th>供应商 / 账号</th>
                <th class="num">Token</th>
                <th class="num">费用</th>
                <th class="num">首字</th>
                <th class="num">耗时</th>
              </tr>
            </thead>
            <tbody>
              ${rows
                .map((row, index) => {
                  const totalTokens = F.tokenTotal(row);
                  const asked = row.model || '';
                  const served = row.served || '';
                  const different = Boolean(asked && served && asked !== served);
                  const modelName = row.model_name || served || asked || '—';
                  const provider = row.providerName || row.provider || '—';
                  const account = safe(row.providerAccount);
                  const cost = row.cost == null ? null : num(row.cost);
                  return `<tr class="request-row" data-row-index="${index}" tabindex="0">
                    <td title="${esc(row.t || '')}">${esc(formatTimestamp(row.t))}</td>
                    <td><span class="status-stack">${statusMarkup(row)}</span></td>
                    <td>${esc(safe(row.agentName || row.agent, '—'))}</td>
                    <td class="name-cell">
                      <div class="model-line">
                        <span class="name-main">${esc(modelName)}</span>
                        ${different ? `<span class="badge">${esc(asked)} → ${esc(served)}</span>` : ''}
                        ${row.effort ? `<span class="badge">${esc(row.effort)}</span>` : ''}
                      </div>
                    </td>
                    <td class="name-cell">
                      <span class="name-main">${esc(safe(provider, '—'))}</span>
                      ${account ? `<span class="name-sub">${esc(account)}</span>` : ''}
                    </td>
                    <td class="num" title="精确值：${esc(F.exactNumber(totalTokens))}">
                      ${esc(F.compactNumber(totalTokens))}
                      <span class="name-sub">${esc(F.compactNumber(row.in))} / ${esc(
                        F.compactNumber(row.out),
                      )}</span>
                    </td>
                    <td class="num">${esc(
                      cost == null ? '—' : F.currency(cost, row.priced === false ? 1 : 0),
                    )}</td>
                    <td class="num">${esc(F.ttft(row.ttft_ms))}</td>
                    <td class="num">${esc(F.duration(row.ms))}</td>
                  </tr>`;
                })
                .join('')}
            </tbody>
          </table>
        </div>
        <div class="pagination">
          <span class="pages">第 ${Math.floor(offset / requestState.limit) + 1} / ${Math.max(
            1,
            Math.ceil(total / requestState.limit),
          )} 页 · 每页 ${requestState.limit} 条</span>
          <div class="page-buttons">
            <button type="button" data-page="prev" ${offset <= 0 ? 'disabled' : ''}>上一页</button>
            <button type="button" data-page="next" ${
              offset + rows.length >= total ? 'disabled' : ''
            }>下一页</button>
          </div>
        </div>
      </div>`;
  }

  function detailRow(label, value, code) {
    const text = value == null || value === '' ? '—' : value;
    return `<div class="detail-row"><span>${esc(label)}</span>${
      code ? `<code>${esc(text)}</code>` : `<span>${esc(text)}</span>`
    }</div>`;
  }

  function openRequest(row) {
    if (!row) return;
    state.lastFocused = document.activeElement;
    const session = row.session || '';
    const totalTokens = F.tokenTotal(row);
    const errorText = [row.err_type, typeof row.err === 'string' ? row.err : '', row.error]
      .filter(Boolean)
      .join('\n');
    $('#modal-content').innerHTML = `
      <h2 id="modal-title">${esc(row.model_name || row.served || row.model || '请求详情')}</h2>
      <div class="modal-sub">
        ${statusMarkup(row)}
        <span>${esc(formatTimestamp(row.t))}</span>
        <span>${esc(safe(row.agentName || row.agent, '—'))}</span>
        ${session ? `<code>${esc(session)}</code><button class="copy-button" type="button" data-copy-text="${esc(
          session,
        )}">复制会话</button>` : ''}
      </div>
      <div class="detail-grid">
        <section class="detail-section">
          <h3>Token</h3>
          ${detailRow('输入', F.exactNumber(row.in))}
          ${detailRow('输出', F.exactNumber(row.out))}
          ${detailRow('缓存读取', F.exactNumber(row.cache_read))}
          ${detailRow('缓存写入', F.exactNumber(row.cache_write))}
          ${detailRow('推理', F.exactNumber(row.reasoning))}
          ${detailRow('合计', F.exactNumber(totalTokens))}
        </section>
        <section class="detail-section">
          <h3>延迟</h3>
          ${detailRow('总耗时', F.duration(row.ms))}
          ${detailRow('首字耗时', F.ttft(row.ttft_ms))}
          ${detailRow('首个正文', F.ttft(row.first_text_ms))}
          ${detailRow('首个推理', F.ttft(row.first_reasoning_ms))}
          ${detailRow('遮罩', F.duration(row.masking_ms))}
          ${detailRow('流转', F.duration(row.flow_ms))}
        </section>
        <section class="detail-section wide">
          <h3>路由</h3>
          ${detailRow('Agent', safe(row.agentName || row.agent, '—'))}
          ${detailRow('供应商', safe(row.providerName || row.provider, '—'))}
          ${detailRow('账号', safe(row.providerAccount, '—'))}
          ${detailRow('主机', row.host || '—')}
          ${detailRow('请求模型', row.req || row.model || '—', true)}
          ${detailRow('实际模型', row.served || row.model || '—', true)}
          ${detailRow('切换', row.swapped || '—', true)}
          ${detailRow('推理强度', row.effort || '—')}
          ${detailRow('服务层级', row.tier_served || '—')}
          ${detailRow('端点', row.ep || '—', true)}
          ${detailRow('来源', row.source || '—')}
          ${detailRow('停止原因', row.stop || '—')}
          ${detailRow('尝试', row.tries == null ? '—' : F.exactNumber(row.tries))}
          ${detailRow('转交', row.handed_on || '—', true)}
          ${detailRow('响应 ID', row.response_id || '—', true)}
        </section>
        <section class="detail-section">
          <h3>费用与流量</h3>
          ${detailRow('费用', row.cost == null ? '—' : F.currency(row.cost, row.priced === false ? 1 : 0))}
          ${detailRow('定价', row.priced === false ? '未定价' : row.priced === true ? '已定价' : '—')}
          ${detailRow('Credits', row.credits == null ? '—' : F.formatCredits(row.credits))}
          ${detailRow('上行', F.formatBytes(row.up_bytes))}
          ${detailRow('下行', F.formatBytes(row.down_bytes))}
        </section>
        <section class="detail-section">
          <h3>会话</h3>
          ${detailRow('会话 ID', session || '—', true)}
          ${detailRow('原生会话', row.native_session || '—', true)}
          ${detailRow('用途', row.kind ? F.purposeLabel(row.kind) : '—')}
          ${detailRow('状态', row.status == null ? '—' : String(row.status))}
          ${detailRow('错误类型', row.err_type || '—')}
        </section>
      </div>
      ${errorText ? `<div class="error-block">${esc(errorText)}</div>` : ''}`;
    const modal = $('#modal');
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
    requestAnimationFrame(() => $('.modal-close')?.focus());
  }

  function closeModal() {
    const modal = $('#modal');
    if (!modal || modal.hidden) return;
    modal.hidden = true;
    document.body.style.overflow = '';
    if (state.lastFocused && typeof state.lastFocused.focus === 'function') {
      state.lastFocused.focus();
    }
    state.lastFocused = null;
  }

  function showToast(message) {
    const toast = $('#toast');
    if (!toast) return;
    clearTimeout(state.toastTimer);
    toast.textContent = message;
    toast.hidden = false;
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    state.toastTimer = setTimeout(() => {
      toast.classList.remove('is-visible');
      setTimeout(() => {
        toast.hidden = true;
      }, 190);
    }, 2200);
  }

  async function copyText(text) {
    if (!text) return;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        showToast('已复制');
        return;
      }
    } catch {
      // Fall through to the selection-based copy path.
    }
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand('copy');
      area.remove();
      showToast(ok ? '已复制' : '复制失败');
    } catch {
      showToast('复制失败');
    }
  }

  function hideTooltip() {
    const tooltip = $('#chart-tooltip');
    if (tooltip) tooltip.hidden = true;
  }

  function showChartTooltip(index, clientX, clientY) {
    const model = state.chartModel;
    const tooltip = $('#chart-tooltip');
    if (!model || !tooltip || !Number.isInteger(index)) return;
    const bucket = model.buckets[index];
    if (!bucket) return;
    const top = model.series
      .map((item) => ({
        name: item.name,
        color: item.color,
        value: num(item.values?.[index]),
      }))
      .filter((item) => item.value > 0)
      .sort((left, right) => right.value - left.value)
      .slice(0, 4);
    tooltip.innerHTML = `
      <div class="tt-title">${esc(bucket.label || formatTimestamp(bucket.time))}</div>
      <div class="tt-total">${esc(
        formatMetricValue(model.totals?.[index], model.metric),
      )} <span style="color:var(--ug-muted);font-size:9.5px">${esc(
        metricUnit(model.metric),
      )}</span></div>
      ${top
        .map(
          (item) => `<div class="tt-row"><span class="swatch" style="--row-color:${esc(
            item.color,
          )}"></span><span>${esc(item.name)}</span><b>${esc(
            formatMetricValue(item.value, model.metric),
          )}</b></div>`,
        )
        .join('')}`;
    tooltip.hidden = false;
    const rect = tooltip.getBoundingClientRect();
    let left = clientX + 14;
    let topPosition = clientY - 12;
    if (left + rect.width > globalThis.innerWidth - 8) {
      left = clientX - rect.width - 14;
    }
    if (topPosition + rect.height > globalThis.innerHeight - 8) {
      topPosition = globalThis.innerHeight - rect.height - 8;
    }
    tooltip.style.left = `${Math.max(8, left)}px`;
    tooltip.style.top = `${Math.max(8, topPosition)}px`;
  }

  function toggleHighlight(id) {
    if (!id) return;
    state.overview.hoverHighlight = null;
    state.overview.highlight = state.overview.highlight === id ? null : id;
    if (state.summary) {
      const model = buildChartModel();
      renderChart(model);
      renderBreakdown(model);
    }
  }

  function setView(view, options = {}) {
    const next = VALID_VIEWS.includes(view) ? view : 'overview';
    state.view = next;
    $$('[data-view]').forEach((button) => {
      const active = button.dataset.view === next;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    $$('.view').forEach((section) => {
      section.hidden = section.id !== `view-${next}`;
    });
    if (!options.skipLoad && next === 'requests' && !state.requests.data) loadRequests();
    if (!options.skipHash) {
      try {
        globalThis.history.replaceState(
          null,
          '',
          `${globalThis.location.pathname}${globalThis.location.search}#${next}`,
        );
      } catch {
        // Sandboxed frames may reject history changes.
      }
    }
    if (next === 'overview' && state.summary) {
      requestAnimationFrame(() => {
        const model = buildChartModel();
        renderChart(model);
        renderBreakdown(model);
        renderInsights();
      });
    }
  }

  function handleAction(action) {
    if (action === 'failed') setFilters({ status: 'failed' });
    if (action === 'retried') setFilters({ status: 'retried' });
    if (action === 'reset-filters') resetFilters();
    if (action === 'retry') {
      hideBanner();
      loadHealth();
      refreshAll();
    }
    if (action === 'retry-requests') loadRequests();
  }

  function bindEvents() {
    $('#refresh-button')?.addEventListener('click', () => {
      hideBanner();
      refreshAll();
    });
    $('#theme-toggle')?.addEventListener('click', toggleTheme);
    $('#export-button')?.addEventListener('click', (event) => {
      if (event.currentTarget.getAttribute('aria-disabled') === 'true') {
        event.preventDefault();
        showToast('导出需要本地数据服务');
      }
    });
    $('#banner-retry')?.addEventListener('click', () => {
      hideBanner();
      loadHealth();
      refreshAll();
    });

    for (const [key, selector] of Object.entries(FILTER_SELECTS)) {
      $(selector)?.addEventListener('change', (event) => {
        setFilters({ [key]: event.target.value });
      });
    }

    const search = $('#filter-search');
    search?.addEventListener('input', (event) => {
      clearTimeout(state.searchTimer);
      const value = event.target.value;
      state.searchTimer = setTimeout(() => setFilters({ q: value.trim() }), 300);
    });
    search?.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        clearTimeout(state.searchTimer);
        setFilters({ q: event.target.value.trim() });
      }
      if (event.key === 'Escape') {
        event.target.blur();
      }
    });

    $('#ranking-search')?.addEventListener('input', (event) => {
      clearTimeout(state.rankingTimer);
      const value = event.target.value;
      state.rankingTimer = setTimeout(() => {
        state.rankings.q = value;
        renderRankings();
      }, 150);
    });

    $('#dimension-select')?.addEventListener('change', (event) => {
      state.overview.dimension = event.target.value;
      state.overview.highlight = null;
      state.overview.hoverHighlight = null;
      if (state.summary) {
        const model = buildChartModel();
        renderChart(model);
        renderBreakdown(model);
      }
    });

    const chart = $('#overview-chart');
    chart?.addEventListener('pointermove', (event) => {
      const hit = event.target.closest?.('.ug-hit');
      if (!hit) {
        hideTooltip();
        return;
      }
      showChartTooltip(Number(hit.dataset.index), event.clientX, event.clientY);
    });
    chart?.addEventListener('pointerleave', hideTooltip);

    const breakdown = $('#overview-breakdown');
    breakdown?.addEventListener('pointerover', (event) => {
      const row = event.target.closest?.('[data-highlight-id]');
      if (!row) return;
      const id = row.dataset.highlightId;
      if (!id || state.overview.hoverHighlight === id) return;
      state.overview.hoverHighlight = id;
      if (state.summary) renderChart(buildChartModel());
    });
    breakdown?.addEventListener('pointerleave', () => {
      if (!state.overview.hoverHighlight) return;
      state.overview.hoverHighlight = null;
      if (state.summary) renderChart(buildChartModel());
    });

    globalThis.addEventListener?.('resize', () => {
      clearTimeout(state.resizeTimer);
      state.resizeTimer = setTimeout(() => {
        if (state.summary) {
          const model = buildChartModel();
          renderChart(model);
          renderBreakdown(model);
          renderInsights();
        }
      }, 160);
    });

    document.addEventListener('click', (event) => {
      const target = event.target;
      const close = target.closest?.('[data-close-modal]');
      if (close) {
        closeModal();
        return;
      }
      const copy = target.closest?.('[data-copy-text]');
      if (copy) {
        copyText(copy.getAttribute('data-copy-text') || '');
        return;
      }
      const filterButton = target.closest?.('[data-filter-dim]');
      if (filterButton) {
        applyItemFilter(filterButton.dataset.filterDim, filterButton.dataset.filterId);
        return;
      }
      const rankFilter = target.closest?.('[data-rank-filter]');
      if (rankFilter) {
        applyItemFilter(rankFilter.dataset.rankDim, rankFilter.dataset.rankId);
        return;
      }
      const rankRow = target.closest?.('[data-rank-row]');
      if (rankRow) {
        applyItemFilter(rankRow.dataset.rankDim, rankRow.dataset.rankId);
        return;
      }
      const action = target.closest?.('[data-action]');
      if (action) {
        handleAction(action.dataset.action);
        return;
      }
      const view = target.closest?.('[data-view]');
      if (view) {
        setView(view.dataset.view);
        return;
      }
      const viewLink = target.closest?.('[data-view-link]');
      if (viewLink) {
        event.preventDefault();
        setView(viewLink.dataset.viewLink);
        return;
      }
      const period = target.closest?.('[data-period]');
      if (period) {
        setPeriod(period.dataset.period);
        return;
      }
      const metric = target.closest?.('[data-metric]');
      if (metric) {
        state.overview.metric = metric.dataset.metric;
        state.overview.highlight = null;
        state.overview.hoverHighlight = null;
        if (state.summary) {
          const model = buildChartModel();
          renderChart(model);
          renderBreakdown(model);
          updateChartControls();
        }
        return;
      }
      const mode = target.closest?.('[data-mode]');
      if (mode) {
        state.overview.mode = mode.dataset.mode;
        state.overview.hoverHighlight = null;
        if (state.summary) {
          const model = buildChartModel();
          renderChart(model);
          renderBreakdown(model);
          updateChartControls();
        }
        return;
      }
      const dimension = target.closest?.('[data-dimension]');
      if (dimension) {
        state.rankings.dimension = dimension.dataset.dimension;
        renderRankings();
        return;
      }
      const status = target.closest?.('[data-status]');
      if (status) {
        setFilters({ status: status.dataset.status || '' });
        return;
      }
      const clear = target.closest?.('[data-clear-filter]');
      if (clear) {
        const key = clear.dataset.clearFilter;
        if (key === 'q') {
          const input = $('#filter-search');
          if (input) input.value = '';
        }
        setFilters({ [key]: '' });
        return;
      }
      const sort = target.closest?.('[data-sort]');
      if (sort) {
        const key = sort.dataset.sort;
        if (state.rankings.sort === key) {
          state.rankings.dir = state.rankings.dir === 'desc' ? 'asc' : 'desc';
        } else {
          state.rankings.sort = key;
          state.rankings.dir = key === 'ttft' || key === 'failure' ? 'asc' : 'desc';
        }
        renderRankings();
        return;
      }
      const page = target.closest?.('[data-page]');
      if (page) {
        const total = num(state.requests.data?.total);
        if (page.dataset.page === 'prev') {
          state.requests.offset = Math.max(0, state.requests.offset - state.requests.limit);
        } else {
          const next = state.requests.offset + state.requests.limit;
          if (total && next >= total) return;
          state.requests.offset = next;
        }
        loadRequests();
        return;
      }
      const row = target.closest?.('[data-row-index]');
      if (row) {
        const index = Number(row.dataset.rowIndex);
        const request = state.requests.data?.rows?.[index];
        if (request) openRequest(request);
        return;
      }
      const highlight = target.closest?.('[data-highlight-id]');
      if (highlight) {
        toggleHighlight(highlight.dataset.highlightId);
      }
    });

    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        if (!$('#modal')?.hidden) {
          closeModal();
          return;
        }
        if (document.activeElement === search) search.blur();
        return;
      }
      if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const tag = String(document.activeElement?.tagName || '').toLowerCase();
        const typing =
          tag === 'input' ||
          tag === 'textarea' ||
          tag === 'select' ||
          document.activeElement?.isContentEditable;
        if (!typing) {
          event.preventDefault();
          search?.focus();
          search?.select?.();
        }
      }
      if (
        event.key === 'Enter' &&
        document.activeElement?.matches?.('[data-rank-row]')
      ) {
        const row = document.activeElement;
        applyItemFilter(row.dataset.rankDim, row.dataset.rankId);
      }
    });

    if (hostBridge?.onTheme) {
      try {
        hostBridge.onTheme((payload) => {
          if (typeof payload?.dark === 'boolean') {
            state.hostDark = payload.dark;
            if (state.theme === 'system') applyTheme();
            if (state.summary) {
              renderChart();
              renderInsights();
            }
          }
        });
      } catch {
        // Older hosts may not expose onTheme.
      }
    }
    try {
      globalThis.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
        if (state.theme === 'system') {
          applyTheme();
          if (state.summary) {
            renderChart();
            renderInsights();
          }
        }
      });
    } catch {
      // matchMedia is optional.
    }
  }

  async function boot() {
    const requestedTheme = params.get('theme');
    if (requestedTheme === 'light' || requestedTheme === 'dark' || requestedTheme === 'system') {
      state.theme = requestedTheme;
    }
    if (!SERVICE_PAGE) {
      const redirected = await redirectToService();
      if (redirected) return;
    }
    await loadOptions();
    if (requestedTheme === 'light' || requestedTheme === 'dark' || requestedTheme === 'system') {
      state.theme = requestedTheme;
    } else if (['light', 'dark', 'system'].includes(state.options.theme)) {
      state.theme = state.options.theme;
    }
    const configuredPeriod = params.get('period') || state.options.defaultPeriod;
    if (VALID_PERIODS.includes(configuredPeriod)) state.period = configuredPeriod;
    const hashView = String(globalThis.location?.hash || '').replace(/^#/, '');
    if (VALID_VIEWS.includes(hashView)) state.view = hashView;

    applyTheme();
    bindEvents();
    updatePeriodButtons();
    setView(state.view, { skipLoad: true, skipHash: true });
    renderSkeleton();
    updateExportLink();
    updateStatus();
    await Promise.all([loadHealth(), loadSummary()]);
    if (state.view === 'requests') loadRequests();
  }

  boot().catch((error) => {
    state.summaryError = error instanceof Error ? error : new Error(String(error));
    renderEmptyAll();
    showBanner(state.summaryError.message || '页面初始化失败', false);
    updateStatus();
  });
})();
