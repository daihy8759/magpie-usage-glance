(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.UG_CHARTS = api;
  if (root.window && root.window !== root) root.window.UG_CHARTS = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function formatApi() {
    return globalThis.UG_FORMAT || {};
  }

  function escapeXml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function num(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }

  function niceCeil(value) {
    if (!(value > 0)) return 1;
    const exponent = Math.pow(10, Math.floor(Math.log10(value)));
    const fraction = value / exponent;
    const nice =
      fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
    return nice * exponent;
  }

  function axisLabel(value, metric) {
    const F = formatApi();
    if (!(value > 0)) return '0';
    if (metric === 'cost') {
      return value >= 100
        ? `$${F.compactNumber ? F.compactNumber(value) : Math.round(value)}`
        : `$${value.toFixed(value < 1 ? 2 : 1)}`;
    }
    if (metric === 'ttft') return `${value >= 10 ? Math.round(value) : value.toFixed(1)}s`;
    if (metric === 'speed') return F.speedValue ? F.speedValue(value) : String(Math.round(value));
    if (metric === 'traffic') return F.formatBytes ? F.formatBytes(value) : String(value);
    if (metric === 'calls') return F.compactNumber ? F.compactNumber(value) : String(value);
    return F.compactNumber ? F.compactNumber(value) : String(value);
  }

  function renderEmpty(text, compact) {
    return `<div class="chart-empty${compact ? ' compact' : ''}">${escapeXml(text)}</div>`;
  }

  function renderTimeSeries(model) {
    const width = Math.max(300, Number(model && model.width) || 760);
    const height = Math.max(220, Number(model && model.height) || 300);
    const buckets = Array.isArray(model && model.buckets) ? model.buckets : [];
    const series = Array.isArray(model && model.series) ? model.series : [];
    const mode = model && model.mode === 'bar' ? 'bar' : 'line';
    const metric = model && model.metric ? model.metric : 'tokens';
    const highlight = model && model.highlight ? model.highlight : null;
    const zeroIsGap = metric === 'speed' || metric === 'ttft';
    if (buckets.length === 0 || series.length === 0) {
      return renderEmpty('当前筛选下暂无走势数据');
    }

    const pad = { top: 18, right: 16, bottom: 34, left: 58 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;
    const bottom = pad.top + plotH;
    const slot = plotW / buckets.length;
    const values = series.map((item) =>
      (Array.isArray(item.values) ? item.values : []).map((value) => num(value)),
    );
    let maxValue = 0;
    if (mode === 'bar') {
      for (let index = 0; index < buckets.length; index += 1) {
        let total = 0;
        for (const row of values) total += Math.max(0, row[index] || 0);
        maxValue = Math.max(maxValue, total);
      }
    } else {
      for (const row of values) {
        for (const value of row) maxValue = Math.max(maxValue, Math.max(0, value));
      }
    }
    const yMax = niceCeil(maxValue);
    const ticks = 4;

    const parts = [];
    parts.push(
      `<svg class="ug-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeXml(
        model && model.ariaLabel ? model.ariaLabel : '用量走势图',
      )}" data-metric="${escapeXml(metric)}" data-mode="${mode}">`,
    );
    parts.push('<g class="ug-gridlines">');
    for (let index = 0; index <= ticks; index += 1) {
      const value = (yMax * index) / ticks;
      const y = bottom - (value / yMax) * plotH;
      parts.push(
        `<line x1="${pad.left}" y1="${y.toFixed(2)}" x2="${width - pad.right}" y2="${y.toFixed(
          2,
        )}" stroke="var(--ug-grid)" stroke-width="1" />`,
      );
      parts.push(
        `<text x="${pad.left - 9}" y="${(y + 3.5).toFixed(2)}" text-anchor="end" class="ug-axis-label">${escapeXml(
          axisLabel(value, metric),
        )}</text>`,
      );
    }
    parts.push('</g>');

    if (mode === 'bar') {
      parts.push('<g class="ug-bars">');
      for (let index = 0; index < buckets.length; index += 1) {
        const barW = Math.max(1.5, slot * 0.62);
        const x = pad.left + slot * index + (slot - barW) / 2;
        let stack = 0;
        for (let seriesIndex = 0; seriesIndex < series.length; seriesIndex += 1) {
          const value = Math.max(0, values[seriesIndex][index] || 0);
          if (value <= 0) continue;
          const h = (value / yMax) * plotH;
          const y = bottom - stack - h;
          const item = series[seriesIndex];
          const opacity = highlight && item.id !== highlight ? 0.16 : 1;
          parts.push(
            `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${barW.toFixed(
              2,
            )}" height="${Math.max(0.6, h).toFixed(2)}" rx="1.2" fill="${escapeXml(
              item.color || 'var(--ug-c1)',
            )}" opacity="${opacity}" />`,
          );
          stack += h;
        }
      }
      parts.push('</g>');
    } else {
      parts.push('<g class="ug-lines">');
      for (let seriesIndex = 0; seriesIndex < series.length; seriesIndex += 1) {
        const item = series[seriesIndex];
        const row = values[seriesIndex];
        let line = '';
        let area = '';
        let open = false;
        let areaOpen = false;
        for (let index = 0; index < buckets.length; index += 1) {
          const value = Math.max(0, row[index] || 0);
          if (zeroIsGap && value <= 0) {
            open = false;
            areaOpen = false;
            continue;
          }
          const x = pad.left + slot * index + slot / 2;
          const y = bottom - (value / yMax) * plotH;
          line += `${open ? 'L' : 'M'}${x.toFixed(2)} ${y.toFixed(2)} `;
          if (!areaOpen) {
            area += `M${x.toFixed(2)} ${bottom.toFixed(2)} L${x.toFixed(2)} ${y.toFixed(2)} `;
            areaOpen = true;
          } else {
            area += `L${x.toFixed(2)} ${y.toFixed(2)} `;
          }
          open = true;
        }
        if (areaOpen) {
          const lastIndex = buckets.length - 1;
          const lastX = pad.left + slot * lastIndex + slot / 2;
          area += `L${lastX.toFixed(2)} ${bottom.toFixed(2)} Z`;
        }
        const opacity = highlight && item.id !== highlight ? 0.12 : 0.92;
        const strokeWidth = highlight && item.id === highlight ? 2.6 : 1.7;
        if (areaOpen && (series.length === 1 || (highlight && item.id === highlight))) {
          parts.push(
            `<path d="${area}" fill="${escapeXml(
              item.color || 'var(--ug-c1)',
            )}" opacity="${highlight ? 0.09 : 0.05}" />`,
          );
        }
        parts.push(
          `<path d="${line.trim()}" fill="none" stroke="${escapeXml(
            item.color || 'var(--ug-c1)',
          )}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}" />`,
        );
        if (series.length <= 2 || (highlight && item.id === highlight)) {
          for (let index = 0; index < buckets.length; index += 1) {
            const value = Math.max(0, row[index] || 0);
            if (zeroIsGap && value <= 0) continue;
            const x = pad.left + slot * index + slot / 2;
            const y = bottom - (value / yMax) * plotH;
            parts.push(
              `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${
                highlight && item.id === highlight ? 3 : 2
              }" fill="${escapeXml(item.color || 'var(--ug-c1)')}" opacity="${opacity}" />`,
            );
          }
        }
      }
      parts.push('</g>');
    }

    parts.push('<g class="ug-x-axis">');
    const maxTicks = Math.max(2, Math.floor(plotW / 84));
    const step = Math.max(1, Math.ceil(buckets.length / maxTicks));
    const labelIndexes = [];
    for (let index = 0; index < buckets.length; index += step) labelIndexes.push(index);
    const last = buckets.length - 1;
    if (labelIndexes[labelIndexes.length - 1] !== last && last - labelIndexes[labelIndexes.length - 1] > step * 0.55) {
      labelIndexes.push(last);
    }
    for (const index of labelIndexes) {
      const x = Math.min(
        width - pad.right,
        Math.max(pad.left, pad.left + slot * index + slot / 2),
      );
      parts.push(
        `<text x="${x.toFixed(2)}" y="${height - 12}" text-anchor="middle" class="ug-axis-label">${escapeXml(
          buckets[index] && buckets[index].label ? buckets[index].label : '',
        )}</text>`,
      );
    }
    parts.push('</g>');

    parts.push('<g class="ug-hits">');
    for (let index = 0; index < buckets.length; index += 1) {
      parts.push(
        `<rect class="ug-hit" data-index="${index}" x="${(pad.left + slot * index).toFixed(
          2,
        )}" y="${pad.top}" width="${Math.max(1, slot).toFixed(2)}" height="${plotH}" fill="transparent" />`,
      );
    }
    parts.push('</g>');
    parts.push('</svg>');
    return parts.join('');
  }

  function renderSpeedHistogram(stat, options) {
    const opts = options || {};
    const F = formatApi();
    const rates = stat && stat.rates;
    const bins = rates && rates.s && typeof rates.s === 'object' ? rates.s : null;
    if (!bins || Object.keys(bins).length === 0) return renderEmpty('暂无速度样本', true);

    const width = Math.max(280, Number(opts.width) || 520);
    const height = Math.max(140, Number(opts.height) || 184);
    const entries = Object.entries(bins)
      .map(([key, count]) => [Number(key), Number(count)])
      .filter(([key, count]) => Number.isFinite(key) && Number.isFinite(count) && count > 0)
      .sort((a, b) => a[0] - b[0]);
    if (entries.length === 0) return renderEmpty('暂无速度样本', true);

    const lo = F.quantileBinFromMap ? F.quantileBinFromMap(bins, 0.005) : entries[0][0];
    const hi = F.quantileBinFromMap
      ? F.quantileBinFromMap(bins, 0.995)
      : entries[entries.length - 1][0];
    const minBin = Number.isFinite(lo) ? lo : entries[0][0];
    const maxBin = Math.max(minBin + 8, Number.isFinite(hi) ? hi : entries[entries.length - 1][0]);
    const visible = entries.filter(([key]) => key >= minBin && key <= maxBin);
    const maxCount = visible.reduce((max, [, count]) => Math.max(max, count), 1);
    const pad = { top: 26, right: 10, bottom: 24, left: 10 };
    const plotW = width - pad.left - pad.right;
    const plotH = height - pad.top - pad.bottom;
    const bottom = pad.top + plotH;
    const xFor = (key) => pad.left + ((key - minBin) / (maxBin - minBin || 1)) * plotW;
    const barWidth = Math.max(1, plotW / (maxBin - minBin + 1) - 0.4);

    const parts = [];
    parts.push(
      `<svg class="ug-histogram" viewBox="0 0 ${width} ${height}" role="img" aria-label="输出速度分布，P50 ${escapeXml(
        F.speedValue ? F.speedValue(F.speedQuantile(rates, 0.5, stat) || 0) : '',
      )} token/秒">`,
    );
    parts.push(
      `<text x="${pad.left}" y="12" class="ug-axis-label">峰值 ${escapeXml(
        String(maxCount),
      )} 次</text>`,
    );
    parts.push('<g class="ug-hist-bars">');
    for (const [key, count] of visible) {
      const h = (count / maxCount) * plotH;
      const x = xFor(key) - barWidth / 2;
      const speedLabel = F.binToSpeed ? Math.round(F.binToSpeed(key)) : key;
      parts.push(
        `<rect x="${x.toFixed(2)}" y="${(bottom - h).toFixed(2)}" width="${barWidth.toFixed(
          2,
        )}" height="${Math.max(0.8, h).toFixed(2)}" rx="0.8" fill="var(--ug-c1)" opacity="0.48"><title>${escapeXml(
          `${speedLabel} token/秒 · ${count} 次`,
        )}</title></rect>`,
      );
    }
    parts.push('</g>');

    const points = visible
      .map(([key, count]) => {
        const x = xFor(key);
        const y = bottom - (count / maxCount) * plotH;
        return `${x.toFixed(2)},${y.toFixed(2)}`;
      })
      .join(' ');
    if (points) {
      parts.push(
        `<polyline points="${points}" fill="none" stroke="var(--ug-c1)" stroke-width="1.4" opacity="0.9" />`,
      );
    }

    const p50 = F.speedBinQuantile ? F.speedBinQuantile(rates, 0.5) : null;
    const p90 = F.speedBinQuantile ? F.speedBinQuantile(rates, 0.9) : null;
    const markers = [
      { key: p50, label: 'P50', color: 'var(--ug-c1)', anchor: 'start', dy: 0 },
      { key: p90, label: 'P90', color: 'var(--ug-c2)', anchor: 'end', dy: 0 },
    ];
    for (const marker of markers) {
      if (!Number.isFinite(marker.key)) continue;
      const x = Math.min(width - 2, Math.max(2, xFor(marker.key)));
      const value = F.binToSpeed ? F.binToSpeed(marker.key) : null;
      parts.push(
        `<line x1="${x.toFixed(2)}" y1="${pad.top - 4}" x2="${x.toFixed(
          2,
        )}" y2="${bottom}" stroke="${marker.color}" stroke-width="1.2" stroke-dasharray="3 3" opacity="0.9" />`,
      );
      parts.push(
        `<circle cx="${x.toFixed(2)}" cy="${pad.top - 4}" r="2.6" fill="${marker.color}" />`,
      );
      const dx = marker.anchor === 'end' ? -5 : 5;
      parts.push(
        `<text x="${(x + dx).toFixed(2)}" y="${pad.top - 8}" text-anchor="${marker.anchor}" class="ug-hist-marker" fill="${marker.color}">${escapeXml(
          `${marker.label} ${value == null ? '' : F.speedValue(value)}`,
        )}</text>`,
      );
    }

    const labels = [minBin, Math.round((minBin + maxBin) / 2), maxBin];
    for (let index = 0; index < labels.length; index += 1) {
      const key = labels[index];
      const x = Math.min(width - 2, Math.max(2, xFor(key)));
      const anchor = index === 0 ? 'start' : index === labels.length - 1 ? 'end' : 'middle';
      const value = F.binToSpeed ? Math.round(F.binToSpeed(key)) : key;
      parts.push(
        `<text x="${x.toFixed(2)}" y="${height - 6}" text-anchor="${anchor}" class="ug-axis-label">${escapeXml(
          `${value}`,
        )}</text>`,
      );
    }
    parts.push('</svg>');
    return parts.join('');
  }

  function renderSegmentedBar(items, options) {
    const opts = options || {};
    const list = Array.isArray(items) ? items : [];
    const total = list.reduce((sum, item) => sum + Math.max(0, num(item.value)), 0);
    const aria = escapeXml(opts.label || '构成比例');
    if (total <= 0) return `<div class="seg-track is-empty" role="img" aria-label="${aria}"></div>`;
    const pieces = list
      .filter((item) => num(item.value) > 0)
      .map((item) => {
        const share = Math.max(0, num(item.value)) / total;
        return `<span class="seg-piece" style="width:${(share * 100).toFixed(
          3,
        )}%;background:${escapeXml(item.color || 'var(--ug-c1)')}" title="${escapeXml(
          `${item.label || ''} · ${(share * 100).toFixed(1)}%`,
        )}"></span>`;
      })
      .join('');
    return `<div class="seg-track" role="img" aria-label="${aria}">${pieces}</div>`;
  }

  return {
    niceCeil,
    renderTimeSeries,
    renderSpeedHistogram,
    renderSegmentedBar,
  };
});
