(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.UG_FORMAT = api;
  if (root.window && root.window !== root) root.window.UG_FORMAT = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const PURPOSE_LABELS = {
    'kind:routing': '路由分类',
    'kind:thread_title': '会话标题',
    'kind:thread_description': '会话描述',
    'kind:guardian': '安全审查',
    'kind:mcp': 'MCP 工具',
    'kind:web_search': '联网搜索',
    'kind:compact': '上下文压缩',
    'kind:collab_spawn': '子 Agent',
    'kind:ambient_suggestions': '建议提示',
    'kind:commit_message': '提交信息',
    'kind:provider_test': '供应商测试',
    'kind:model_list': '模型列表',
    'kind:api_detect': '接口探测',
    'kind:connection_check': '连接检测',
    'kind:pr_content': 'PR 内容',
    'kind:branch_name': '分支名',
    'kind:auto_mode_check': '自动模式检测',
    'kind:system': '系统调用',
    unmarked: '未标记',
  };

  const PERIOD_LABELS = {
    today: '今日',
    '7d': '7 天',
    '30d': '30 天',
    all: '全部',
  };

  function number(value) {
    if (value == null || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  function trimDecimal(text) {
    return String(text).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
  }

  function groupedFixed(value, digits) {
    const parsed = number(value);
    if (parsed == null) return '—';
    const negative = parsed < 0;
    const fixed = Math.abs(parsed).toFixed(digits);
    const parts = fixed.split('.');
    const whole = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    const fraction = parts[1] ? `.${parts[1]}` : '';
    return `${negative ? '-' : ''}${whole}${fraction}`;
  }

  function exactNumber(value) {
    return groupedFixed(value, 0);
  }

  function compactNumber(value) {
    const parsed = number(value);
    if (parsed == null) return '—';
    const sign = parsed < 0 ? '-' : '';
    const abs = Math.abs(parsed);
    if (abs < 10000) return `${sign}${groupedFixed(abs, 0)}`;
    const units = [
      [1e12, '万亿'],
      [1e8, '亿'],
      [1e4, '万'],
    ];
    for (const [scale, suffix] of units) {
      if (abs >= scale) {
        const scaled = abs / scale;
        const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
        return `${sign}${trimDecimal(scaled.toFixed(digits))}${suffix}`;
      }
    }
    return `${sign}${groupedFixed(abs, 0)}`;
  }

  function currency(value, unpricedCount) {
    const parsed = number(value);
    if (parsed == null) return '—';
    const abs = Math.abs(parsed);
    const digits = abs > 0 && abs < 0.01 ? 4 : 2;
    const plus = Number(unpricedCount) > 0 ? '+' : '';
    return `${parsed < 0 ? '-' : ''}$${groupedFixed(abs, digits)}${plus}`;
  }

  function formatCredits(value) {
    const parsed = number(value);
    if (parsed == null) return '—';
    const digits = Math.abs(parsed) >= 100 ? 1 : 2;
    return trimDecimal(groupedFixed(parsed, digits));
  }

  function percent(ratio, digits) {
    const parsed = number(ratio);
    if (parsed == null) return '—';
    const places = Number.isInteger(digits) ? digits : 1;
    return `${trimDecimal((parsed * 100).toFixed(places))}%`;
  }

  function formatBytes(value) {
    const parsed = number(value);
    if (parsed == null) return '—';
    const sign = parsed < 0 ? '-' : '';
    let amount = Math.abs(parsed);
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
    let index = 0;
    while (amount >= 1024 && index < units.length - 1) {
      amount /= 1024;
      index += 1;
    }
    const digits = index === 0 ? 0 : amount >= 100 ? 0 : amount >= 10 ? 1 : 2;
    return `${sign}${trimDecimal(amount.toFixed(digits))} ${units[index]}`;
  }

  function duration(ms) {
    const parsed = number(ms);
    if (parsed == null) return '—';
    if (parsed < 1000) return `${Math.round(parsed)} ms`;
    if (parsed < 60000) {
      const digits = parsed < 10000 ? 2 : 1;
      return `${trimDecimal((parsed / 1000).toFixed(digits))} 秒`;
    }
    let minutes = Math.floor(parsed / 60000);
    let seconds = Math.round((parsed % 60000) / 1000);
    if (seconds === 60) {
      minutes += 1;
      seconds = 0;
    }
    return `${minutes}分 ${seconds}秒`;
  }

  function ttft(ms) {
    const parsed = number(ms);
    if (parsed == null) return '—';
    if (parsed < 1000) return `${Math.round(parsed)} ms`;
    return `${trimDecimal((parsed / 1000).toFixed(2))} 秒`;
  }

  function speed(tps) {
    const parsed = number(tps);
    if (parsed == null) return '—';
    const digits = Math.abs(parsed) >= 100 ? 0 : Math.abs(parsed) >= 10 ? 1 : 2;
    return `${trimDecimal(groupedFixed(parsed, digits))} token/秒`;
  }

  function speedValue(tps) {
    const parsed = number(tps);
    if (parsed == null) return '—';
    const digits = Math.abs(parsed) >= 100 ? 0 : Math.abs(parsed) >= 10 ? 1 : 2;
    return trimDecimal(groupedFixed(parsed, digits));
  }

  function binMap(rates, key) {
    if (!rates || typeof rates !== 'object') return null;
    if (rates[key] && typeof rates[key] === 'object') return rates[key];
    if (key === 's') {
      const keys = Object.keys(rates);
      if (keys.length > 0 && keys.every((item) => /^\d+$/.test(item))) return rates;
    }
    return null;
  }

  function quantileBinFromMap(bins, p) {
    if (!bins || typeof bins !== 'object') return null;
    const entries = Object.entries(bins)
      .map(([key, count]) => [Number(key), Number(count)])
      .filter(([key, count]) => Number.isFinite(key) && Number.isFinite(count) && count > 0)
      .sort((a, b) => a[0] - b[0]);
    if (entries.length === 0) return null;
    const total = entries.reduce((sum, [, count]) => sum + count, 0);
    const target = total * Math.min(1, Math.max(0, Number(p) || 0));
    let cumulative = 0;
    for (const [key, count] of entries) {
      cumulative += count;
      if (cumulative + 1e-9 >= target) return key;
    }
    return entries[entries.length - 1][0];
  }

  function speedBinQuantile(rates, p) {
    return quantileBinFromMap(binMap(rates, 's'), p);
  }

  function floorBinQuantile(rates, p) {
    return quantileBinFromMap(binMap(rates, 'f'), p);
  }

  function binToSpeed(bin) {
    const parsed = number(bin);
    if (parsed == null) return null;
    return Math.pow(1.02, parsed - 400 + 0.5);
  }

  function speedQuantile(rates, p, stat) {
    const bin = speedBinQuantile(rates, p);
    if (bin != null) return binToSpeed(bin);
    const decodeMs = number(stat && stat.decode_ms);
    const decodeOut = number(stat && stat.decode_out);
    if (decodeMs != null && decodeMs > 0 && decodeOut != null) {
      return decodeOut / (decodeMs / 1000);
    }
    const direct = number(stat && stat.tps);
    if (direct != null && direct > 0) return direct;
    return null;
  }

  function floorSpeed(rates, p, stat) {
    const bin = floorBinQuantile(rates, p);
    if (bin != null) return binToSpeed(bin);
    const floorMs = number(stat && stat.floor_ms);
    const floorOut = number(stat && stat.floor_out);
    if (floorMs != null && floorMs > 0 && floorOut != null) {
      return floorOut / (floorMs / 1000);
    }
    return null;
  }

  function tokenTotal(stat) {
    if (!stat) return 0;
    const provided = number(stat.tokens);
    if (provided != null) return provided;
    const input = number(stat.input ?? stat.in) || 0;
    const output = number(stat.output ?? stat.out) || 0;
    const cacheRead = number(stat.cache_read) || 0;
    const cacheWrite = number(stat.cache_write) || 0;
    const reasoning = number(stat.reasoning) || 0;
    return input + output + cacheRead + cacheWrite + reasoning;
  }

  function promptTotal(stat) {
    if (!stat) return 0;
    return (
      (number(stat.input ?? stat.in) || 0) +
      (number(stat.cache_read) || 0) +
      (number(stat.cache_write) || 0)
    );
  }

  function cacheHitRate(stat) {
    if (!stat) return null;
    const denominator = promptTotal(stat);
    if (denominator <= 0) return null;
    return (number(stat.cache_read) || 0) / denominator;
  }

  function successRate(stat) {
    if (!stat) return null;
    const calls = number(stat.calls) || 0;
    if (calls <= 0) return null;
    const errors = number(stat.errors) || 0;
    return Math.max(0, calls - errors) / calls;
  }

  function failureRate(stat) {
    if (!stat) return null;
    const calls = number(stat.calls) || 0;
    if (calls <= 0) return null;
    return (number(stat.errors) || 0) / calls;
  }

  function costPerMillion(stat) {
    if (!stat) return null;
    const tokens = tokenTotal(stat);
    const cost = number(stat.cost);
    if (tokens <= 0 || cost == null) return null;
    return cost / (tokens / 1e6);
  }

  function payloadBreakdown(stat) {
    const measured = number(stat && stat.up_measured);
    const uploaded = number(stat && stat.up_bytes);
    const total = measured != null && measured > 0 ? measured : uploaded != null ? uploaded : 0;
    const images = number(stat && stat.up_images) || 0;
    const tools = number(stat && stat.up_tools) || 0;
    const system = number(stat && stat.up_system) || 0;
    const known = images + tools + system;
    const other = Math.max(0, total - known);
    const denominator = Math.max(total, known) || 1;
    return {
      total,
      items: [
        {
          key: 'images',
          label: '图片',
          bytes: images,
          ratio: images / denominator,
          color: 'var(--ug-c1)',
        },
        {
          key: 'tools',
          label: '工具定义',
          bytes: tools,
          ratio: tools / denominator,
          color: 'var(--ug-c2)',
        },
        {
          key: 'system',
          label: '系统提示',
          bytes: system,
          ratio: system / denominator,
          color: 'var(--ug-c3)',
        },
        {
          key: 'other',
          label: '对话正文',
          bytes: other,
          ratio: other / denominator,
          color: 'var(--ug-c4)',
        },
      ],
    };
  }

  function purposeLabel(id) {
    if (!id) return '未标记';
    if (PURPOSE_LABELS[id]) return PURPOSE_LABELS[id];
    if (String(id).startsWith('kind:')) {
      return String(id).slice(5).replace(/_/g, ' ');
    }
    return String(id);
  }

  function periodLabel(period) {
    return PERIOD_LABELS[period] || String(period || '—');
  }

  function sanitizeDisplay(value, fallback) {
    const text = String(value == null ? '' : value)
      .replace(/[\u0000-\u001f\u007f-\u009f]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    return text || (fallback == null ? '' : fallback);
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeCsv(value) {
    if (value == null) return '';
    const text = String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  function escapeCsvRow(values) {
    return values.map(escapeCsv).join(',');
  }

  return {
    PURPOSE_LABELS,
    PERIOD_LABELS,
    groupedFixed,
    exactNumber,
    compactNumber,
    currency,
    formatCredits,
    percent,
    formatBytes,
    duration,
    ttft,
    speed,
    speedValue,
    quantileBinFromMap,
    speedBinQuantile,
    floorBinQuantile,
    binToSpeed,
    speedQuantile,
    floorSpeed,
    tokenTotal,
    promptTotal,
    cacheHitRate,
    successRate,
    failureRate,
    costPerMillion,
    payloadBreakdown,
    purposeLabel,
    periodLabel,
    sanitizeDisplay,
    escapeHtml,
    escapeCsv,
    escapeCsvRow,
  };
});
